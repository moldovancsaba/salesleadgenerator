import { describe, it, expect } from 'vitest';
import { dedupeContacts } from '../../lib/contacts';
import { HUB_ORGS_COLLECTION } from '../../lib/hub-organisations';
import { runHubPeopleTick, stable } from '../../lib/hub-people';
import { REPAIR_BACKUP, REPAIR_ID, REPAIR_LOG, runHubRepair414 } from '../../lib/hub-repair-414';

// In-memory stand-in for the driver calls the people job and the repair make.
function get(doc: any, path: string): any {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
}
function cmp(a: any, b: any): number {
  const x = String(a); const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
function matches(doc: any, filter: any): boolean {
  return Object.entries(filter || {}).every(([k, v]: [string, any]) => {
    if (k === '$or') return v.some((f: any) => matches(doc, f));
    if (k === '$and') return v.every((f: any) => matches(doc, f));
    // A server-side expression (issue 424's contacts size check) counts as "may have changed".
    if (k === '$expr') return true;
    const val = get(doc, k);
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some((o) => o.startsWith('$'))) {
      if ('$exists' in v) return v.$exists ? val !== undefined : val === undefined;
      if ('$in' in v) return v.$in.some((x: any) => String(x) === String(val));
      if ('$gt' in v) return val !== undefined && val !== null && cmp(val, v.$gt) > 0;
      if ('$regex' in v) return new RegExp(v.$regex).test(String(val));
      return false;
    }
    if (v === null) return val === null || val === undefined;
    return String(val) === String(v) && (typeof v !== 'boolean' || val === v);
  });
}
function setPath(doc: any, path: string, value: any) {
  const parts = path.split('.');
  let o = doc;
  for (const p of parts.slice(0, -1)) o = o[p] = o[p] && typeof o[p] === 'object' ? o[p] : {};
  o[parts[parts.length - 1]] = value;
}
function unsetPath(doc: any, path: string) {
  const parts = path.split('.');
  const parent = parts.slice(0, -1).reduce((o, k) => (o == null ? undefined : o[k]), doc);
  if (parent) delete parent[parts[parts.length - 1]];
}
function makeDb(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  const writes: Record<string, number> = {};
  const db: any = {
    store, writes,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = () => store[name];
      const update = (doc: any, u: any) => {
        for (const [k, v] of Object.entries(u.$set || {})) setPath(doc, k, v === undefined ? null : JSON.parse(JSON.stringify(v)));
        for (const k of Object.keys(u.$unset || {})) unsetPath(doc, k);
      };
      const bump = () => { writes[name] = (writes[name] || 0) + 1; };
      return {
        createIndex: async () => 'ok',
        find: (filter: any = {}) => {
          let rows = docs().filter((d) => matches(d, filter));
          const cursor: any = {
            sort: (s: any) => { const [k, dir] = Object.entries(s)[0] as [string, number]; rows = [...rows].sort((a, b) => cmp(get(a, k), get(b, k)) * dir); return cursor; },
            limit: (n: number) => { rows = rows.slice(0, n); return cursor; },
            toArray: async () => JSON.parse(JSON.stringify(rows)),
          };
          return cursor;
        },
        findOne: async (filter: any) => docs().find((d) => matches(d, filter)) ?? null,
        countDocuments: async (filter: any) => docs().filter((d) => matches(d, filter)).length,
        updateOne: async (filter: any, u: any, opts?: any) => {
          const doc = docs().find((d) => matches(d, filter));
          bump();
          if (doc) { update(doc, u); return { modifiedCount: 1 }; }
          if (opts?.upsert) { const fresh: any = { ...filter }; update(fresh, u); docs().push(fresh); }
          return { modifiedCount: 0 };
        },
        updateMany: async (filter: any, u: any) => {
          const hit = docs().filter((d) => matches(d, filter));
          hit.forEach((d) => update(d, u));
          if (hit.length) bump();
          return { modifiedCount: hit.length };
        },
        deleteMany: async (filter: any) => {
          const before = docs().length;
          store[name] = docs().filter((d) => !matches(d, filter));
          if (store[name].length !== before) bump();
          return { deletedCount: before - store[name].length };
        },
        aggregate: (pipeline: any[]) => ({
          toArray: async () => {
            const out = pipeline.find((st) => st.$out)?.$out;
            if (out) { store[out] = JSON.parse(JSON.stringify(docs())); writes[out] = (writes[out] || 0) + 1; }
            return [];
          },
        }),
        bulkWrite: async (ops: any[]) => {
          let modifiedCount = 0;
          for (const op of ops) {
            if (op.insertOne) { docs().push(JSON.parse(JSON.stringify(op.insertOne.document))); bump(); continue; }
            const doc = docs().find((d) => matches(d, op.updateOne.filter));
            if (doc) { update(doc, op.updateOne.update); modifiedCount += 1; bump(); }
          }
          return { modifiedCount };
        },
      };
    },
  };
  return db;
}

const FAR = { collectUntil: Date.now() + 60_000, distributeUntil: Date.now() + 60_000 };
const collectionFor = async (brand: string) => ({ seyu: 'seyu_leads', bozsik: 'bozsik_leads', 'racket-land': 'rl_leads', 'sport-listing': 'leads' } as Record<string, string>)[brand] ?? null;

const ann = {
  name: 'Ann Court', email: 'ann@club.example', phone: '+3611111111', title: 'Club Manager',
  buyingRole: 'champion', crmStatus: 'customer', ownerUserId: 'rep-7',
  consents: [{ purpose: 'marketing', granted: true, at: '2026-12-01T00:00:00.000Z' }],
  lastVerifiedAt: '2026-12-10T10:00:00.000Z',
  fieldVerifications: [{ field: 'phone', method: 'phone', verifiedAt: '2026-12-10T10:00:00.000Z', verifiedBy: 'rep-7' }],
};
const info = { email: 'info@other.example', fieldVerifications: [{ field: 'email', method: 'official', verifiedAt: '2026-12-02T00:00:00.000Z', sourceUrl: 'https://other.example/contact' }] };
const secretary = { name: 'Secretary' };
const secretaryWithEmail = { name: 'Secretary', email: 'sec@third.example', title: 'Club Secretary' };
const cara = { name: 'Cara Desk', email: 'cara@listing.example', phone: '+3622222222', linkedin: 'https://www.linkedin.com/in/cara-desk' };

/** Unrelated organisations joined into one, as the faulty linking did. */
function joinedSeed() {
  return {
    leads: [{ _id: 'l1', hubOrgIds: { sport: 'org_big' }, contacts: [cara] }],
    seyu_leads: [
      { _id: 's1', hubOrgIds: { sport: 'org_big' }, contacts: [ann] },
      { _id: 's2', hubOrgIds: { sport: 'org_big' }, contacts: [secretary] },
    ],
    bozsik_leads: [
      { _id: 'b1', hubOrgIds: { sport: 'org_big' }, contacts: [info] },
      { _id: 'b2', hubOrgIds: { sport: 'org_big' }, contacts: [] },
      { _id: 'b3', hubOrgIds: { sport: 'org_big' }, contacts: [secretaryWithEmail] },
    ],
    [HUB_ORGS_COLLECTION]: [{
      hubOrgId: 'org_big', hub: 'sport', keys: ['domain:shared-host.example'],
      members: [
        { brand: 'sport-listing', leadId: 'l1' }, { brand: 'seyu', leadId: 's1' }, { brand: 'seyu', leadId: 's2' },
        { brand: 'bozsik', leadId: 'b1' }, { brand: 'bozsik', leadId: 'b2' }, { brand: 'bozsik', leadId: 'b3' },
      ],
      people: [],
    }],
  };
}
const leadsOf = (db: any) => ({
  l1: db.store.leads[0].contacts, s1: db.store.seyu_leads[0].contacts, s2: db.store.seyu_leads[1].contacts,
  b1: db.store.bozsik_leads[0].contacts, b2: db.store.bozsik_leads[1].contacts, b3: db.store.bozsik_leads[2].contacts,
});
const norm = (contacts: any[]) => stable(dedupeContacts(contacts));

async function damaged() {
  const db = makeDb(joinedSeed());
  const before = Object.fromEntries(Object.entries(leadsOf(db)).map(([k, v]) => [k, norm(v as any[])]));
  const run = await runHubPeopleTick(db, collectionFor, FAR);
  expect(run.peopleAdded).toBeGreaterThan(10);
  return { db, before };
}

describe('repair after the first people-sharing run (issue 414)', () => {
  it('puts every lead back as it was before the run, then clears the links', async () => {
    const { db, before } = await damaged();
    expect(leadsOf(db).b2.length).toBeGreaterThanOrEqual(3);
    const summary = await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: true });
    expect(summary).toMatchObject({ apply: true, phase: 'done', organisations: 1, stoppedEarly: false });
    const after = leadsOf(db);
    for (const key of Object.keys(before)) expect(norm((after as any)[key]), key).toBe(before[key]);
    // Own data stays: Ann on Seyu keeps buying role, CRM status and owner.
    expect(after.s1[0]).toMatchObject({ buyingRole: 'champion', crmStatus: 'customer', ownerUserId: 'rep-7' });
    // The name-only Secretary got another organisation's email and title filled in; both are gone again.
    expect(after.s2).toHaveLength(1);
    expect(after.s2[0].email).toBe('');
    expect(after.s2[0].title).toBe('');
    // Links and organisations are cleared; the backup and the log keep what was there and what changed.
    expect(db.store[HUB_ORGS_COLLECTION]).toHaveLength(0);
    expect(db.store[REPAIR_BACKUP]).toHaveLength(1);
    expect(db.store[REPAIR_BACKUP][0].people.length).toBeGreaterThan(3);
    expect(db.store.seyu_leads.every((l: any) => l.hubOrgIds?.sport === undefined && l.hubPeopleHash?.sport === undefined)).toBe(true);
    expect(db.store[REPAIR_LOG].length).toBe(summary.leadsChanged);
    expect(db.store[REPAIR_LOG].find((r: any) => r.lead === 'seyu:s2').cleared.map((c: any) => c.field).sort()).toEqual(['email', 'title']);
    expect(summary.contactsRemoved).toBeGreaterThan(10);
  });

  it('count-only mode reports the same numbers and writes nothing', async () => {
    const { db } = await damaged();
    const snapshot = JSON.stringify(db.store);
    const counted = await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: false });
    expect(JSON.stringify(db.store)).toBe(snapshot);
    const { db: db2 } = await damaged();
    const applied = await runHubRepair414(db2, collectionFor, { until: Date.now() + 60_000, apply: true });
    const { apply: _a, linksCleared: _l1, ...countedRest } = counted;
    const { apply: _b, linksCleared: _l2, ...appliedRest } = applied;
    expect(countedRest).toEqual(appliedRest);
    expect(counted.linksCleared).toBe(applied.linksCleared);
  });

  it('a second run changes nothing', async () => {
    const { db } = await damaged();
    await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: true });
    const snapshot = JSON.stringify(db.store);
    const again = await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: true });
    expect(again.phase).toBe('done');
    expect(JSON.stringify(db.store)).toBe(snapshot);
  });

  it('stops at its time mark and carries on from there in the next run', async () => {
    const { db, before } = await damaged();
    const first = await runHubRepair414(db, collectionFor, { until: Date.now() - 1, apply: true });
    expect(first).toMatchObject({ phase: 'contacts', organisations: 0, stoppedEarly: true });
    expect(db.store[REPAIR_BACKUP]).toHaveLength(1);
    const second = await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: true });
    expect(second.phase).toBe('done');
    const after = leadsOf(db);
    for (const key of Object.keys(before)) expect(norm((after as any)[key]), key).toBe(before[key]);
    expect(db.store.integration_cursors.find((c: any) => c._id === REPAIR_ID).phase).toBe('done');
  });

  it("keeps a client's own value when a person confirmed the shared one, and leaves it marked as shared", async () => {
    const seed = joinedSeed();
    // Bozsik's own Ann lacks a phone; Seyu's Ann has one a rep confirmed by phone.
    seed.bozsik_leads[1].contacts = [{ name: 'Ann Court', email: 'ann@club.example' }] as any;
    const db = makeDb(seed);
    await runHubPeopleTick(db, collectionFor, FAR);
    const summary = await runHubRepair414(db, collectionFor, { until: Date.now() + 60_000, apply: true });
    const b2Ann = db.store.bozsik_leads[1].contacts.find((c: any) => c.email === 'ann@club.example');
    expect(b2Ann.phone).toBe('+3611111111');
    expect(b2Ann.fieldVerifications).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'phone', method: 'hub' })]));
    expect(summary.keptAsShared).toBeGreaterThanOrEqual(1);
  });
});
