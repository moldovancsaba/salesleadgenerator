// Repair after the first people-sharing run (issue #414, docs/HUBS.md "Repair after issue #414").
//
// On 2026-12-28 at 12:50 UTC, people sharing (#413) ran on hub organisations that had joined unrelated
// organisations through one shared website host. Each member lead received the other members' people. This
// repair undoes that run on every organisation that has a people list, then clears the hub's organisations and
// links, so linking can start again under the fixed rules. It runs inside the hourly hub job, keeps its place in
// `integration_cursors` (`hub-repair-414`), and is safe to rerun. In count-only mode it writes nothing.
//
// On a lead, for the people the lead received (`sentTo` holds the lead's key):
//  - A contact made only of received people's data is removed: every value equals a received person's, every
//    field with a value has a source, every source is one the hub writes for those people, and it holds no data
//    only a client adds (consents, buying role, CRM status, owner, custom fields). People the lead itself gave
//    first (`sentTo[0]`) do not count here. A client's own contact identical to a copy, sources and dates
//    included, would also match; the log and the backup keep what is needed to put it back.
//  - On any other contact, per field with a "Shared by a hub member" source:
//      * the contact has sources of its own for the field: its value is its own, so only the hub's later
//        confirmation sources are removed;
//      * it has none, its value equals a received person's, and no person confirmed that person's value:
//        the hub filled a blank, so the value and its sources are removed;
//      * otherwise the hub may have filled a blank or replaced the value after a person's confirmation; the
//        contact is left as it is (kept, counted), so it still shows as shared by a hub member.
//    A field whose only sources are public evidence is never changed: a blank the hub filled that way cannot be
//    told apart from the client's own value with the same evidence. Such fields are counted (an upper bound).
// Before any write, `hub_organisations` is copied to `hub_organisations_before_repair_414`, and every changed
// lead gets a row in `hub_repair_414_log` (what was removed and cleared), so the repair can be checked or undone.

import type { Db } from 'mongodb';
import { ObjectId } from 'mongodb';
import {
  contactKey, dedupeContacts, deriveContactEmails, findContactMatchIndex, normalizeContact, normalizeLinkedinKey,
  type NormalizedContact,
} from './contacts';
import type { FieldVerification } from './field-verifications';
import { HUB_ORGS_COLLECTION } from './hub-organisations';
import { asPerson, entriesFor, human, SHARED_FIELDS, sharedEntries, type HubPerson } from './hub-people';
import { hubBrands, loadHubs } from './hubs';

export const REPAIR_ID = 'hub-repair-414';
export const REPAIR_BACKUP = 'hub_organisations_before_repair_414';
export const REPAIR_LOG = 'hub_repair_414_log';
const CURSORS = 'integration_cursors';

export type RepairCounts = {
  organisations: number;
  leadsChanged: number;
  contactsRemoved: number;
  fieldsCleared: number;
  confirmationsRemoved: number;
  keptAsShared: number;
  possiblePublicFills: number;
  linksCleared: number;
};
export type RepairSummary = RepairCounts & { apply: boolean; phase: 'contacts' | 'reset' | 'done'; stoppedEarly: boolean };
const ZERO: RepairCounts = { organisations: 0, leadsChanged: 0, contactsRemoved: 0, fieldsCleared: 0, confirmationsRemoved: 0, keptAsShared: 0, possiblePublicFills: 0, linksCleared: 0 };

const lower = (v: unknown) => String(v ?? '').trim().toLowerCase();
const time = (iso?: string) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : 0; };
const entryKey = (e: Partial<FieldVerification>) => `${e.field}|${e.method}|${time(e.verifiedAt)}|${(e as any).sourceUrl || ''}`;

function hasClientOnlyData(c: NormalizedContact): boolean {
  return Boolean(
    (c.buyingRole && c.buyingRole !== 'unknown')
    || (c.crmStatus && c.crmStatus !== 'prospect')
    || c.ownerUserId
    || c.departmentOverride
    || (c.customFields && Object.keys(c.customFields).length > 0)
    || (Array.isArray(c.consents) && c.consents.length > 0)
  );
}

/** Sources the hub writes for one field of these people. */
function sharedKeys(people: HubPerson[], f: string): Set<string> {
  return new Set(people.filter((p) => p[f as keyof HubPerson]).flatMap((p) => sharedEntries(p, f)).map(entryKey));
}

/** True when every value and source on the contact came from people the lead received. */
export function isComposedOfCopies(c: NormalizedContact, received: HubPerson[]): boolean {
  if (received.length === 0 || hasClientOnlyData(c)) return false;
  const entries = c.fieldVerifications || [];
  const fieldsWithValue = SHARED_FIELDS.filter((f) => (c as any)[f]);
  for (const f of fieldsWithValue) {
    if (!received.some((p) => p[f] && lower(p[f]) === lower((c as any)[f]))) return false;
    const mine = entries.filter((e) => e.field === f);
    if (mine.length === 0) return false;
    const allowed = sharedKeys(received, f);
    if (!mine.every((e) => allowed.has(entryKey(e)))) return false;
  }
  if (!entries.every((e) => (fieldsWithValue as readonly string[]).includes(e.field))) return false;
  if (c.lastVerifiedAt && !received.some((p) => time(p.lastVerifiedAt) === time(c.lastVerifiedAt))) return false;
  return true;
}

/** Keys under which two contacts can match (linkedin, email, name with phone or email, name); empty parts give no key. */
function lookupKeys(c: NormalizedContact): string[] {
  const keys: string[] = [];
  const li = normalizeLinkedinKey(c.linkedin);
  if (li) keys.push(`l:${li}`);
  if (c.email) keys.push(`e:${lower(c.email)}`);
  const ck = contactKey(c);
  if (ck) keys.push(`k:${ck}`);
  if (c.name) keys.push(`n:${lower(c.name)}`);
  return keys;
}

type Indexed = { people: HubPerson[]; norm: NormalizedContact[]; sent: Set<string>[]; byKey: Map<string, number[]> };

function indexPeople(people: HubPerson[]): Indexed {
  const norm = people.map(asPerson);
  const byKey = new Map<string, number[]>();
  const add = (k: string, i: number) => { const l = byKey.get(k) || []; l.push(i); byKey.set(k, l); };
  norm.forEach((p, i) => { for (const k of lookupKeys(p)) add(k, i); if (p.secondaryEmail) add(`e:${lower(p.secondaryEmail)}`, i); });
  return { people, norm, sent: people.map((p) => new Set(p.sentTo || [])), byKey };
}

/** People of the list that match a contact (the same rule sharing used), among those this lead had. */
function matchingPeople(ix: Indexed, c: NormalizedContact, leadKey: string): number[] {
  const cand = new Set<number>();
  for (const k of lookupKeys(c)) for (const i of ix.byKey.get(k) || []) cand.add(i);
  return [...cand].filter((i) => ix.sent[i].has(leadKey) && findContactMatchIndex([ix.norm[i]], c) === 0);
}

export type LeadRepair = {
  contacts: NormalizedContact[];
  changed: boolean;
  removed: string[];
  cleared: { contact: string; field: string; value: string }[];
  confirmationsRemoved: number;
  keptAsShared: number;
  possiblePublicFills: number;
};

/** Undoes the run on one lead's contacts against its organisation's people list. */
export function repairLeadContacts(contacts: unknown, ix: Indexed, leadKey: string): LeadRepair {
  const before = dedupeContacts(Array.isArray(contacts) ? contacts : []);
  const out: NormalizedContact[] = [];
  const res: LeadRepair = { contacts: [], changed: false, removed: [], cleared: [], confirmationsRemoved: 0, keptAsShared: 0, possiblePublicFills: 0 };
  for (const c of before) {
    const idx = matchingPeople(ix, c, leadKey);
    if (idx.length === 0) { out.push(c); continue; }
    const received = idx.map((i) => ix.people[i]);
    const receivedNotGiven = idx.filter((i) => (ix.people[i].sentTo || [])[0] !== leadKey).map((i) => ix.people[i]);
    if (isComposedOfCopies(c, receivedNotGiven)) { res.removed.push(c.email || c.name || c.phone); continue; }
    const next: Record<string, any> = { ...c };
    let entries = [...(c.fieldVerifications || [])];
    for (const f of SHARED_FIELDS) {
      const mine = entries.filter((e) => e.field === f);
      if (!mine.some((e) => e.method === 'hub')) {
        // Public sources only: a blank the hub filled from public evidence looks the same as the client's own
        // value with the same evidence. Counted (an upper bound), never changed.
        const sharedHere = sharedKeys(received, f);
        if (mine.length > 0 && next[f] && mine.every((e) => sharedHere.has(entryKey(e)))
          && received.some((p) => p[f] && lower(p[f]) === lower(next[f]) && (p.sentTo || [])[0] !== leadKey)) res.possiblePublicFills += 1;
        continue;
      }
      const shared = sharedKeys(received, f);
      const own = mine.filter((e) => !shared.has(entryKey(e)));
      if (own.length > 0) {
        const drop = mine.filter((e) => e.method === 'hub' && shared.has(entryKey(e)));
        if (drop.length > 0) {
          entries = entries.filter((e) => !(e.field === f && e.method === 'hub' && shared.has(entryKey(e))));
          res.confirmationsRemoved += drop.length;
        }
        continue;
      }
      const value = next[f] as string | undefined;
      const from = received.filter((p) => p[f] && lower(p[f]) === lower(value));
      if (value && from.length > 0 && !from.some((p) => entriesFor(p, f).some(human))) {
        res.cleared.push({ contact: c.email || c.name || c.phone, field: f, value });
        next[f] = '';
        entries = entries.filter((e) => !(e.field === f && shared.has(entryKey(e))));
        if (f === 'email' && next.emailVerificationStatus && from.some((p) => p.emailVerificationStatus === next.emailVerificationStatus)) {
          delete next.emailVerificationStatus;
        }
      } else {
        res.keptAsShared += 1;
      }
    }
    next.fieldVerifications = entries.length > 0 ? entries : undefined;
    const fixed = normalizeContact(next);
    if (!fixed.name && !fixed.email && !fixed.phone && !fixed.linkedin) { res.removed.push(c.email || c.name || c.phone); continue; }
    out.push(fixed);
  }
  res.contacts = dedupeContacts(out);
  res.changed = res.removed.length > 0 || res.cleared.length > 0 || res.confirmationsRemoved > 0;
  return res;
}

function leadIdVariants(ids: string[]): unknown[] {
  const out: unknown[] = [];
  for (const id of ids) {
    out.push(id);
    if (/^[a-f0-9]{24}$/i.test(id)) out.push(new ObjectId(id));
  }
  return out;
}

type RepairState = { _id: string; phase?: RepairSummary['phase']; after?: unknown; backedUp?: boolean; totals?: RepairCounts; updatedAt?: string };

/**
 * One step of the repair. With `apply` false it counts what it would do and writes nothing; with `apply` true it
 * backs up, repairs, and resets, keeping its place between runs until `phase` is `done`.
 */
export async function runHubRepair414(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  options: { until: number; apply: boolean; chunk?: number }
): Promise<RepairSummary> {
  const cursors = db.collection<RepairState>(CURSORS);
  const state = options.apply ? await cursors.findOne({ _id: REPAIR_ID }) : null;
  const totals: RepairCounts = { ...ZERO, ...(state?.totals || {}) };
  let phase: RepairSummary['phase'] = state?.phase || 'contacts';
  let after: unknown = state?.after ?? null;
  let stoppedEarly = false;
  const done = (): RepairSummary => ({ apply: options.apply, phase, ...totals, stoppedEarly });
  if (phase === 'done') return done();
  const save = async (extra: Partial<RepairState> = {}) => {
    if (!options.apply) return;
    await cursors.updateOne({ _id: REPAIR_ID }, { $set: { phase, after, totals, updatedAt: new Date().toISOString(), ...extra } }, { upsert: true });
  };

  const orgs = db.collection(HUB_ORGS_COLLECTION);
  if (options.apply && !state?.backedUp) {
    await orgs.aggregate([{ $match: {} }, { $out: REPAIR_BACKUP }]).toArray();
    await save({ backedUp: true });
  }
  const chunk = options.chunk ?? 50;
  const collections = new Map<string, string | null>();
  const collOf = async (brand: string) => {
    if (!collections.has(brand)) collections.set(brand, await collectionFor(brand));
    return collections.get(brand) || null;
  };

  if (phase === 'contacts') {
    for (;;) {
      if (Date.now() > options.until) { stoppedEarly = true; break; }
      const filter: Record<string, unknown> = { 'people.0': { $exists: true } };
      if (after !== null) filter._id = { $gt: after };
      const batch = await orgs.find(filter, { projection: { _id: 1, hubOrgId: 1, people: 1, members: 1 } }).sort({ _id: 1 }).limit(chunk).toArray();
      if (batch.length === 0) { phase = 'reset'; after = null; break; }
      const wanted = new Map<string, Set<string>>();
      for (const o of batch) for (const m of Array.isArray(o.members) ? o.members : []) {
        const set = wanted.get(m.brand) || new Set<string>();
        set.add(String(m.leadId));
        wanted.set(m.brand, set);
      }
      const loaded = new Map<string, any>();
      for (const [brand, ids] of wanted) {
        const coll = await collOf(brand);
        if (!coll) continue;
        const rows = await db.collection(coll).find({ _id: { $in: leadIdVariants([...ids]) as any[] } }, { projection: { _id: 1, contacts: 1 } }).toArray();
        for (const r of rows) loaded.set(`${brand}:${String(r._id)}`, r);
      }
      const nowIso = new Date().toISOString();
      const leadOps = new Map<string, any[]>();
      const logRows: any[] = [];
      for (const o of batch) {
        const ix = indexPeople(Array.isArray(o.people) ? o.people : []);
        for (const m of Array.isArray(o.members) ? o.members : []) {
          const key = `${m.brand}:${String(m.leadId)}`;
          const lead = loaded.get(key);
          if (!lead) continue;
          const r = repairLeadContacts(lead.contacts, ix, key);
          totals.contactsRemoved += r.removed.length;
          totals.fieldsCleared += r.cleared.length;
          totals.confirmationsRemoved += r.confirmationsRemoved;
          totals.keptAsShared += r.keptAsShared;
          totals.possiblePublicFills += r.possiblePublicFills;
          if (!r.changed) continue;
          totals.leadsChanged += 1;
          const ops = leadOps.get(m.brand) || [];
          ops.push({ updateOne: { filter: { _id: lead._id }, update: { $set: { contacts: r.contacts, contactEmails: deriveContactEmails(r.contacts), updatedAt: nowIso } } } });
          leadOps.set(m.brand, ops);
          logRows.push({ insertOne: { document: { lead: key, hubOrgId: o.hubOrgId, removed: r.removed, cleared: r.cleared, confirmationsRemoved: r.confirmationsRemoved, at: nowIso } } });
        }
      }
      if (options.apply) {
        if (logRows.length > 0) await db.collection(REPAIR_LOG).bulkWrite(logRows, { ordered: false });
        for (const [brand, ops] of leadOps) await db.collection((await collOf(brand))!).bulkWrite(ops, { ordered: false });
      }
      totals.organisations += batch.length;
      after = batch[batch.length - 1]._id;
      await save();
    }
    await save();
  }

  if (phase === 'reset' && !stoppedEarly) {
    const { hubs } = await loadHubs(db);
    for (const hub of hubs) {
      for (const brand of hubBrands(hub)) {
        const coll = await collOf(brand);
        if (!coll) continue;
        const filter = { $or: [{ [`hubOrgIds.${hub.slug}`]: { $exists: true } }, { [`hubPeopleHash.${hub.slug}`]: { $exists: true } }] };
        if (options.apply) {
          const r = await db.collection(coll).updateMany(filter, { $unset: { [`hubOrgIds.${hub.slug}`]: '', [`hubPeopleHash.${hub.slug}`]: '' } });
          totals.linksCleared += r.modifiedCount ?? 0;
        } else {
          totals.linksCleared += await db.collection(coll).countDocuments(filter);
        }
      }
      if (options.apply) {
        await orgs.deleteMany({ hub: hub.slug });
        await cursors.deleteMany({ _id: { $regex: `^hub-people:${hub.slug}:` } } as any);
      }
    }
    phase = 'done';
    await save();
  }
  return done();
}
