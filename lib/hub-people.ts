// People sharing inside an industry hub (issue #413, docs/HUBS.md "People sharing").
//
// Each hub organisation (lib/hub-organisations.ts) keeps one shared list of people, its golden
// record. Every hour:
//   1. collect: people on the leads of clients that share people are merged into the list of the
//      lead's hub organisation;
//   2. distribute: when a list changed, its people are merged into the leads of every sharing
//      client linked to that organisation.
//
// Shared: name, title, role, email, phone, LinkedIn, country, confirmation dates and where a
// value came from. Never shared: consents (given to one client), buying role, CRM status, owner,
// custom fields, notes, stages, deals. A client's own value always stays, unless a person
// confirmed a different value later (phone call, email, edit by a rep or admin); the hub fills
// blanks and adds missing people. A person a client deleted is not added back to that client.
// People on the hub's do-not-contact list (any reason, any member) are not shared.

import { createHash } from 'crypto';
import { ObjectId, type Db } from 'mongodb';
import { dedupeContacts, deriveContactEmails, findContactMatchIndex, normalizeContact, type NormalizedContact } from './contacts';
import { normalizeFieldVerifications, type FieldVerification } from './field-verifications';
import { HUB_ORGS_COLLECTION } from './hub-organisations';
import { hubBrands, loadHubExcludedBrands, loadHubs, pruneHubExcluded, type Hub } from './hubs';
import { normalizeSuppressionTarget, SUPPRESSION_COLLECTION } from './suppression';

const CURSORS = 'integration_cursors';

export const SHARED_FIELDS = ['name', 'firstName', 'lastName', 'title', 'role', 'email', 'secondaryEmail', 'phone', 'linkedin', 'country'] as const;
type SharedField = (typeof SHARED_FIELDS)[number];
const VERIFIABLE: SharedField[] = ['email', 'phone', 'linkedin', 'title', 'role'];
/** A person confirmed it: only these can replace a different value someone already has. */
const HUMAN_METHODS = new Set(['phone', 'email', 'user', 'admin']);
/** Public evidence keeps its method and URL when shared; everything else is shown as "Shared by a hub member". */
const PUBLIC_METHODS = new Set(['official', 'official_social', 'public', 'registration_system', 'ai_generated']);

export type HubPerson = Partial<Record<SharedField, string>> & {
  lastVerifiedAt?: string;
  fieldVerifications?: FieldVerification[];
  emailVerificationStatus?: NormalizedContact['emailVerificationStatus'];
  /** When the person joined the list; the date shown for a shared value with no other date. */
  addedAt?: string;
  /** `<brand>:<leadId>` of every lead that has had this person (own or shared). */
  sentTo?: string[];
  /**
   * Brand slugs this person's data was collected from (issue #432). Distribution quarantines a
   * person whose every source brand is hub-excluded, so exclusion also reaches contributions
   * stored before it was set. Absent on lists stored before provenance was kept; a collect pass
   * stamps it the next time the person's lead is read.
   */
  collectedFrom?: string[];
};

export type HubPeopleSummary = {
  scanned: number;
  collected: number;
  listUpdates: number;
  leadsUpdated: number;
  peopleAdded: number;
  stoppedEarly: boolean;
};

const lower = (v: string | undefined) => (v || '').trim().toLowerCase();
const sameValue = (f: SharedField, a?: string, b?: string) =>
  f === 'email' || f === 'secondaryEmail' || f === 'linkedin' ? lower(a) === lower(b) : (a || '').trim() === (b || '').trim();
const ms = (iso?: string) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** Clients whose people go into the hub: the home client and members that give people. */
export function sharingBrands(hub: Hub): string[] {
  return [hub.homeBrand, ...hub.members.filter((m) => m.sharePeople).map((m) => m.brand)];
}

/** Clients that get the hub's people: the home client and members that get people (issue #416). */
export function receivingBrands(hub: Hub): string[] {
  return [hub.homeBrand, ...hub.members.filter((m) => m.getPeople ?? m.sharePeople).map((m) => m.brand)];
}

/** The shareable part of one contact, or null when it names nobody. `hub` entries are echoes of the list and are dropped. */
export function toHubPerson(contact: unknown): HubPerson | null {
  if (!contact || typeof contact !== 'object') return null;
  const c = normalizeContact(contact as Record<string, any>);
  const p: HubPerson = {};
  for (const f of SHARED_FIELDS) {
    const v = c[f];
    if (typeof v === 'string' && v.trim()) p[f] = v.trim();
  }
  if (!p.name && !p.email && !p.phone) return null;
  if (c.lastVerifiedAt) p.lastVerifiedAt = c.lastVerifiedAt;
  const fv = (c.fieldVerifications || [])
    .filter((e) => e.method !== 'hub' && (SHARED_FIELDS as readonly string[]).includes(e.field))
    // Who confirmed it never leaves the client; a URL only for public evidence.
    .map((e) => ({ field: e.field, method: e.method, verifiedAt: e.verifiedAt, ...(PUBLIC_METHODS.has(e.method) && e.sourceUrl ? { sourceUrl: e.sourceUrl } : {}) }));
  if (fv.length > 0) p.fieldVerifications = normalizeFieldVerifications(fv);
  if (p.email && c.emailVerificationStatus) p.emailVerificationStatus = c.emailVerificationStatus;
  return p;
}

export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().filter((k) => (value as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Fingerprint of a lead's shareable people; the collect step skips a lead whose fingerprint is unchanged. */
export function peopleHash(contacts: unknown): string {
  const people = (Array.isArray(contacts) ? contacts : []).map((c) => toHubPerson(c)).filter((p): p is HubPerson => Boolean(p));
  const rows = people.map(stable).sort();
  return createHash('sha1').update(rows.join('\n')).digest('hex');
}

const contentOf = (people: HubPerson[]) => stable(people.map(({ sentTo: _sentTo, ...rest }) => rest));

export function entriesFor(p: HubPerson, f: string): FieldVerification[] {
  return (p.fieldVerifications || []).filter((e) => e.field === f);
}
function newest(entries: FieldVerification[], pick: (e: FieldVerification) => boolean = () => true): number {
  return entries.filter(pick).reduce((max, e) => Math.max(max, ms(e.verifiedAt)), 0);
}
export const human = (e: FieldVerification) => HUMAN_METHODS.has(e.method);
export const asPerson = (p: HubPerson) => normalizeContact(p as Record<string, any>);

/**
 * Merges one client's person into the list's person. The list's value stays unless the incoming
 * one was confirmed by a person later than anything the list holds for that field; blanks fill.
 */
export function mergeIntoListPerson(base: HubPerson, incoming: HubPerson): HubPerson {
  const out: HubPerson = { ...base };
  let entries = [...(base.fieldVerifications || [])];
  for (const f of SHARED_FIELDS) {
    const b = base[f];
    const i = incoming[f];
    if (!i) continue;
    const incomingEntries = entriesFor(incoming, f);
    if (!b || sameValue(f, b, i)) {
      if (!b) out[f] = i;
      entries.push(...incomingEntries);
      continue;
    }
    if (f === 'secondaryEmail') continue;
    if (newest(incomingEntries, human) > newest(entriesFor(base, f))) {
      out[f] = i;
      entries = entries.filter((e) => e.field !== f).concat(incomingEntries);
    }
  }
  const agree = VERIFIABLE.every((f) => !incoming[f] || sameValue(f, out[f], incoming[f]));
  if (agree && ms(incoming.lastVerifiedAt) > ms(out.lastVerifiedAt)) out.lastVerifiedAt = incoming.lastVerifiedAt;
  if (!out.emailVerificationStatus && incoming.emailVerificationStatus && sameValue('email', out.email, incoming.email)) {
    out.emailVerificationStatus = incoming.emailVerificationStatus;
  }
  out.fieldVerifications = entries.length > 0 ? normalizeFieldVerifications(entries) : undefined;
  if (!out.fieldVerifications) delete out.fieldVerifications;
  return out;
}

/** The list's entries for one field, as a client sees them: public evidence as is, anything else "Shared by a hub member". */
export function sharedEntries(p: HubPerson, f: string): FieldVerification[] {
  const own = entriesFor(p, f).map((e) =>
    PUBLIC_METHODS.has(e.method) ? e : { field: f, method: 'hub' as const, verifiedAt: e.verifiedAt });
  return own.length > 0 ? own : [{ field: f, method: 'hub', verifiedAt: p.lastVerifiedAt || p.addedAt || new Date(0).toISOString() }];
}

/** The contact distribution writes for a person a lead did not have; the repair (issue #414) recognises it by this shape. */
export function sharedCopyOf(p: HubPerson): NormalizedContact {
  const fresh: Record<string, any> = {};
  for (const f of SHARED_FIELDS) if (p[f]) fresh[f] = p[f];
  fresh.fieldVerifications = SHARED_FIELDS.filter((f) => p[f]).flatMap((f) => sharedEntries(p, f));
  if (p.lastVerifiedAt) fresh.lastVerifiedAt = p.lastVerifiedAt;
  if (p.emailVerificationStatus) fresh.emailVerificationStatus = p.emailVerificationStatus;
  return normalizeContact(fresh);
}

/** The time a client's own value for a field was last set or confirmed (its own entries, else the contact's confirmation date). */
function clientTime(c: NormalizedContact, f: string): number {
  const own = (c.fieldVerifications || []).filter((e) => e.field === f && e.method !== 'hub');
  return own.length > 0 ? newest(own) : ms(c.lastVerifiedAt);
}

/**
 * Merges the list's people into one lead's contacts. Returns the new contacts, whether they
 * changed, and the people the lead now has (for `sentTo`).
 */
export function shareIntoContacts(
  contacts: unknown,
  people: HubPerson[],
  leadKey: string
): { contacts: NormalizedContact[]; changed: boolean; received: number[]; added: number } {
  const before = dedupeContacts(Array.isArray(contacts) ? contacts : []);
  const list = before.map((c) => ({ ...c }));
  const received: number[] = [];
  let added = 0;
  people.forEach((p, index) => {
    const incoming = asPerson(p);
    if (!incoming.name && !incoming.email && !incoming.phone) return;
    const at = findContactMatchIndex(list, incoming);
    if (at === -1) {
      // Removed by this client after it had the person: do not add again.
      if ((p.sentTo || []).includes(leadKey)) return;
      list.push(sharedCopyOf(p));
      received.push(index);
      added += 1;
      return;
    }
    received.push(index);
    const ex = list[at];
    const next: Record<string, any> = { ...ex };
    let entries = [...(ex.fieldVerifications || [])];
    for (const f of SHARED_FIELDS) {
      const mine = ex[f] as string | undefined;
      const theirs = p[f];
      if (!theirs) continue;
      const shared = sharedEntries(p, f);
      if (!mine) {
        next[f] = theirs;
        entries.push(...shared);
        continue;
      }
      if (sameValue(f, mine, theirs)) {
        // Same value: a person's later confirmation elsewhere is shown here too.
        if (newest(entriesFor(p, f), human) > clientTime(ex, f)) entries.push(...shared.filter((e) => e.method === 'hub'));
        continue;
      }
      if (f === 'secondaryEmail') continue;
      if (newest(entriesFor(p, f), human) > clientTime(ex, f)) {
        next[f] = theirs;
        entries = entries.filter((e) => e.field !== f).concat(shared);
      }
    }
    const agree = VERIFIABLE.every((f) => !p[f] || sameValue(f, next[f], p[f]));
    if (agree && ms(p.lastVerifiedAt) > ms(ex.lastVerifiedAt)) next.lastVerifiedAt = p.lastVerifiedAt;
    if (!next.emailVerificationStatus && p.emailVerificationStatus && sameValue('email', next.email, p.email)) {
      next.emailVerificationStatus = p.emailVerificationStatus;
    }
    next.fieldVerifications = entries.length > 0 ? entries : undefined;
    list[at] = normalizeContact(next);
  });
  const after = dedupeContacts(list);
  return { contacts: after, changed: stable(after) !== stable(before), received, added };
}

function leadIdVariants(ids: string[]): unknown[] {
  const out: unknown[] = [];
  for (const id of ids) {
    out.push(id);
    if (/^[a-f0-9]{24}$/i.test(id)) out.push(new ObjectId(id));
  }
  return out;
}

/** Every brand value of the hub, aliases included (suppression entries may carry an alias). */
async function hubBrandValues(db: Db, hub: Hub): Promise<string[]> {
  const values = new Set(hubBrands(hub));
  try {
    const docs = await db.collection('brands').find({ slug: { $in: [...values] } }, { projection: { aliases: 1 } }).toArray();
    for (const d of docs) for (const a of Array.isArray(d.aliases) ? d.aliases : []) if (typeof a === 'string') values.add(a.toLowerCase());
  } catch {
    // Alias lookup is best-effort; the slugs still match.
  }
  return [...values];
}

/** Indexes of people on the hub's do-not-contact list (email, its domain, or phone; any reason, any member). */
async function suppressedPeople(db: Db, brandValues: string[], people: HubPerson[], nowIso: string): Promise<Set<number>> {
  const ors: Record<string, unknown>[] = [];
  const keysOf = people.map((p) => {
    const keys: string[] = [];
    for (const raw of [p.email, p.secondaryEmail, p.phone]) {
      if (!raw) continue;
      const t = normalizeSuppressionTarget(raw);
      if (t) keys.push(`${t.kind}|${t.target}`);
      if (t?.kind === 'email' && t.target.includes('@')) keys.push(`domain|${t.target.split('@')[1]}`);
    }
    return keys;
  });
  const unique = [...new Set(keysOf.flat())];
  if (unique.length === 0) return new Set();
  for (const key of unique) {
    const [kind, target] = key.split('|');
    ors.push({ kind, target });
  }
  const docs = await db.collection(SUPPRESSION_COLLECTION).find(
    {
      brand: { $in: brandValues },
      $or: ors,
      $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $exists: false } }, { expiresAt: { $gt: nowIso } }] }],
    },
    { projection: { kind: 1, target: 1 } }
  ).toArray();
  const hit = new Set(docs.map((d: any) => `${d.kind}|${d.target}`));
  const out = new Set<number>();
  keysOf.forEach((keys, i) => { if (keys.some((k) => hit.has(k))) out.add(i); });
  return out;
}

/**
 * Indexes of people distribution must not share because every client their data was collected
 * from is hub-excluded now (issue #432): exclusion reaches contributions already stored on the
 * list, not only future collection. The person stays on the list — clearing the exclusion makes
 * them shareable again. A person with no recorded source (lists stored before provenance was
 * kept) is not quarantined: nothing proves they came from an excluded client.
 */
export function quarantinedByExclusion(people: HubPerson[], excluded: Set<string>): Set<number> {
  const out = new Set<number>();
  if (excluded.size === 0) return out;
  people.forEach((p, i) => {
    const from = p.collectedFrom || [];
    if (from.length > 0 && from.every((b) => excluded.has(b))) out.add(i);
  });
  return out;
}

export type HubPeopleOptions = { collectUntil: number; distributeUntil: number; chunk?: number };

/** Issue 424: how often a collect pass reads every linked lead instead of only the changed ones. */
export const FULL_PEOPLE_PASS_EVERY_MS = 24 * 60 * 60 * 1000;

type PeopleCursor = {
  _id: string;
  after?: unknown;
  updatedAt?: string;
  passStartedAt?: string | null;
  passSince?: string | null;
  lastPassStartedAt?: string;
  lastFullAt?: string;
};

/**
 * The next collect pass: full (since = null) when there was no full pass in the last day,
 * otherwise only leads changed since the previous pass began.
 */
export function nextPeoplePass(saved: Partial<PeopleCursor> | null | undefined, now: number): { startedAt: string; since: string | null } {
  const startedAt = new Date(now).toISOString();
  const lastFull = saved?.lastFullAt ? Date.parse(saved.lastFullAt) : NaN;
  const full = !saved?.lastPassStartedAt || Number.isNaN(lastFull) || now - lastFull >= FULL_PEOPLE_PASS_EVERY_MS;
  return { startedAt, since: full ? null : saved!.lastPassStartedAt! };
}

/** One hourly pass over every hub: collect changed people, then distribute changed lists. */
export async function runHubPeopleTick(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  options: HubPeopleOptions
): Promise<HubPeopleSummary> {
  const summary: HubPeopleSummary = { scanned: 0, collected: 0, listUpdates: 0, leadsUpdated: 0, peopleAdded: 0, stoppedEarly: false };
  const chunk = options.chunk ?? 500;
  const orgs = db.collection(HUB_ORGS_COLLECTION);
  await orgs.createIndex({ hub: 1, peoplePending: 1 }, { sparse: true });
  // Issue #432 — hub-excluded brands take no part in sharing, either way.
  // Unreadable exclusion settings fail closed: nothing is shared this run.
  const { hubs } = await loadHubs(db);
  const excluded = await loadHubExcludedBrands(db);
  if (excluded === null) {
    summary.stoppedEarly = true;
    return summary;
  }
  const activeHubs = pruneHubExcluded(hubs, excluded);
  for (const hub of activeHubs) {
    const sharing = sharingBrands(hub);
    const receiving = new Set(receivingBrands(hub));
    const brandValues = await hubBrandValues(db, hub);
    // Collected from the clients that give; given to the clients that get (issue #416).
    const collections = new Map<string, string>();
    const receivers = new Map<string, string>();
    for (const brand of new Set([...sharing, ...receiving])) {
      const c = await collectionFor(brand);
      if (!c) continue;
      if (sharing.includes(brand)) collections.set(brand, c);
      if (receiving.has(brand)) receivers.set(brand, c);
    }
    const hashPath = `hubPeopleHash.${hub.slug}`;
    const sizePath = `hubPeopleSize.${hub.slug}`;
    const sizeNow = { $bsonSize: { c: '$contacts' } };

    // 1. Collect. Issue 424: a pass reads only the leads whose contacts may have changed
    // since the last pass began: the database compares the contacts' stored size (exact,
    // whoever wrote them) and `updatedAt`; once a day a full pass reads every lead.
    for (const [brand, collName] of collections) {
      const leads = db.collection(collName);
      const cursorId = `hub-people:${hub.slug}:${brand}`;
      const saved = await db.collection<PeopleCursor>(CURSORS).findOne({ _id: cursorId });
      let after: unknown = saved?.after ?? null;
      const pass = after !== null
        ? { startedAt: saved?.passStartedAt || new Date().toISOString(), since: saved?.passStartedAt ? saved.passSince ?? null : null }
        : nextPeoplePass(saved, Date.now());
      for (;;) {
        if (Date.now() > options.collectUntil) { summary.stoppedEarly = true; break; }
        const filter: Record<string, unknown> = { [`hubOrgIds.${hub.slug}`]: { $exists: true }, 'contacts.0': { $exists: true } };
        if (pass.since) {
          filter.$or = [
            { updatedAt: { $gte: pass.since } },
            { updatedAt: { $gte: new Date(pass.since) } },
            { $expr: { $ne: [sizeNow, `$${sizePath}`] } },
          ];
        }
        if (after !== null) filter._id = { $gt: after };
        const batch = await leads.find(filter, { projection: { _id: 1, contacts: 1, hubOrgIds: 1, hubPeopleHash: 1 } }).sort({ _id: 1 }).limit(chunk).toArray();
        summary.scanned += batch.length;
        const changed = batch.filter((l: any) => peopleHash(l.contacts) !== l.hubPeopleHash?.[hub.slug]);
        if (changed.length > 0) {
          const byOrg = new Map<string, { lead: any; people: HubPerson[] }[]>();
          const allPeople: HubPerson[] = [];
          const rows = changed.map((lead: any) => {
            const people = (Array.isArray(lead.contacts) ? lead.contacts : []).map((c: unknown) => toHubPerson(c)).filter((p: HubPerson | null): p is HubPerson => Boolean(p));
            allPeople.push(...people);
            return { lead, people };
          });
          const blocked = await suppressedPeople(db, brandValues, allPeople, new Date().toISOString());
          let offset = 0;
          for (const row of rows) {
            const kept = row.people.filter((_: HubPerson, i: number) => !blocked.has(offset + i));
            offset += row.people.length;
            const orgId = String(row.lead.hubOrgIds[hub.slug]);
            const list = byOrg.get(orgId) || [];
            list.push({ lead: row.lead, people: kept });
            byOrg.set(orgId, list);
          }
          const docs = await orgs.find({ hub: hub.slug, hubOrgId: { $in: [...byOrg.keys()] } }, { projection: { hubOrgId: 1, people: 1 } }).toArray();
          const nowIso = new Date().toISOString();
          const ops: any[] = [];
          for (const doc of docs) {
            const people: HubPerson[] = Array.isArray(doc.people) ? doc.people.map((p: HubPerson) => ({ ...p })) : [];
            const before = contentOf(people);
            const sentBefore = stable(people.map((p) => p.sentTo || []));
            for (const { lead, people: incoming } of byOrg.get(String(doc.hubOrgId)) || []) {
              const leadKey = `${brand}:${String(lead._id)}`;
              for (const person of incoming) {
                summary.collected += 1;
                const at = findContactMatchIndex(people.map(asPerson), asPerson(person));
                if (at === -1) {
                  people.push({ ...person, addedAt: nowIso, sentTo: [leadKey], collectedFrom: [brand] });
                  continue;
                }
                const merged = mergeIntoListPerson(people[at], person);
                merged.sentTo = [...new Set([...(people[at].sentTo || []), leadKey])];
                merged.collectedFrom = [...new Set([...(people[at].collectedFrom || []), brand])];
                people[at] = merged;
              }
            }
            const contentChanged = contentOf(people) !== before;
            if (!contentChanged && stable(people.map((p) => p.sentTo || [])) === sentBefore) continue;
            const set: Record<string, unknown> = { people, updatedAt: nowIso };
            if (contentChanged) {
              set.peopleChangedAt = nowIso;
              set.peoplePending = true;
              summary.listUpdates += 1;
            }
            ops.push({ updateOne: { filter: { hubOrgId: doc.hubOrgId }, update: { $set: set } } });
          }
          if (ops.length > 0) await orgs.bulkWrite(ops, { ordered: false });
          await leads.bulkWrite(
            changed.map((lead: any) => ({ updateOne: { filter: { _id: lead._id }, update: { $set: { [hashPath]: peopleHash(lead.contacts) } } } })),
            { ordered: false }
          );
        }
        if (batch.length > 0) {
          // The size the next pass compares against, computed by the database itself.
          await leads.updateMany(
            { _id: { $in: batch.map((l: any) => l._id) }, $expr: { $ne: [sizeNow, `$${sizePath}`] } },
            [{ $set: { [sizePath]: sizeNow } }]
          );
        }
        if (batch.length < chunk) { after = null; }
        else after = batch[batch.length - 1]._id;
        const mark: Partial<PeopleCursor> = { after, updatedAt: new Date().toISOString() };
        if (after === null) {
          mark.lastPassStartedAt = pass.startedAt;
          if (!pass.since) mark.lastFullAt = pass.startedAt;
          mark.passStartedAt = null;
          mark.passSince = null;
        } else {
          mark.passStartedAt = pass.startedAt;
          mark.passSince = pass.since;
        }
        await db.collection<PeopleCursor>(CURSORS).updateOne({ _id: cursorId }, { $set: mark }, { upsert: true });
        if (after === null) break;
      }
    }

    // 2. Distribute.
    for (;;) {
      if (Date.now() > options.distributeUntil) { summary.stoppedEarly = true; break; }
      const pending = await orgs.find({ hub: hub.slug, peoplePending: true }, { projection: { hubOrgId: 1, people: 1, members: 1, peopleChangedAt: 1 } }).limit(100).toArray();
      if (pending.length === 0) break;
      const nowIso = new Date().toISOString();
      const allPeople = pending.flatMap((o: any) => (Array.isArray(o.people) ? o.people : []) as HubPerson[]);
      const blockedFlat = await suppressedPeople(db, brandValues, allPeople, nowIso);
      // Issue #432 — people collected from a since-excluded client are quarantined by source.
      const quarantinedFlat = quarantinedByExclusion(allPeople, excluded);
      // Leads to load, per client.
      const wanted = new Map<string, Set<string>>();
      for (const o of pending) for (const m of Array.isArray(o.members) ? o.members : []) {
        if (!receivers.has(m.brand)) continue;
        const set = wanted.get(m.brand) || new Set<string>();
        set.add(String(m.leadId));
        wanted.set(m.brand, set);
      }
      const loaded = new Map<string, any>();
      for (const [brand, ids] of wanted) {
        const rows = await db.collection(receivers.get(brand)!).find({ _id: { $in: leadIdVariants([...ids]) as any[] } }, { projection: { _id: 1, contacts: 1 } }).toArray();
        for (const r of rows) loaded.set(`${brand}:${String(r._id)}`, r);
      }
      const leadOps = new Map<string, any[]>();
      const orgOps: any[] = [];
      let offset = 0;
      for (const o of pending) {
        const people: HubPerson[] = (Array.isArray(o.people) ? o.people : []).map((p: HubPerson) => ({ ...p }));
        const visible = people.map((p, i) => ({ p, i })).filter(({ i }) => !blockedFlat.has(offset + i) && !quarantinedFlat.has(offset + i));
        offset += people.length;
        for (const m of Array.isArray(o.members) ? o.members : []) {
          const key = `${m.brand}:${String(m.leadId)}`;
          const lead = loaded.get(key);
          if (!lead) continue;
          const res = shareIntoContacts(lead.contacts, visible.map((v) => v.p), key);
          for (const idx of res.received) {
            const target = people[visible[idx].i];
            if (!(target.sentTo || []).includes(key)) target.sentTo = [...(target.sentTo || []), key];
          }
          if (!res.changed) continue;
          summary.leadsUpdated += 1;
          summary.peopleAdded += res.added;
          const ops = leadOps.get(m.brand) || [];
          ops.push({ updateOne: { filter: { _id: lead._id }, update: { $set: {
            contacts: res.contacts,
            contactEmails: deriveContactEmails(res.contacts),
            [hashPath]: peopleHash(res.contacts),
            updatedAt: nowIso,
          } } } });
          leadOps.set(m.brand, ops);
        }
        // Done only if nothing changed the list meanwhile; otherwise it stays pending for the next round.
        orgOps.push({ updateOne: { filter: { hubOrgId: o.hubOrgId, peopleChangedAt: o.peopleChangedAt }, update: { $set: { people }, $unset: { peoplePending: '' } } } });
      }
      for (const [brand, ops] of leadOps) await db.collection(receivers.get(brand)!).bulkWrite(ops, { ordered: false });
      const res = await orgs.bulkWrite(orgOps, { ordered: false });
      // A list changed between read and write keeps its flag; leave it to the next run rather than spin.
      if (res.modifiedCount === 0) break;
    }
    if (summary.stoppedEarly) break;
  }
  return summary;
}
