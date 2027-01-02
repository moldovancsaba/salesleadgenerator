import { describe, it, expect } from 'vitest';
import { HUB_ORGS_COLLECTION } from '../../lib/hub-organisations';
import { quarantinedByExclusion, runHubPeopleTick, toHubPerson, peopleHash, sharingBrands } from '../../lib/hub-people';
import { DEFAULT_HUBS } from '../../lib/hubs';

// In-memory stand-in for the few driver calls the hub people job makes.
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
function makeDb(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = { ...seed };
  const writes: Record<string, number> = {};
  const db: any = {
    store, writes,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = store[name];
      const update = (doc: any, u: any) => {
        for (const [k, v] of Object.entries(u.$set || {})) setPath(doc, k, JSON.parse(JSON.stringify(v)));
        for (const k of Object.keys(u.$unset || {})) delete doc[k];
      };
      return {
        createIndex: async () => 'ok',
        find: (filter: any = {}) => {
          let rows = docs.filter((d) => matches(d, filter));
          const cursor: any = {
            sort: (s: any) => { const [k, dir] = Object.entries(s)[0] as [string, number]; rows = [...rows].sort((a, b) => cmp(get(a, k), get(b, k)) * dir); return cursor; },
            limit: (n: number) => { rows = rows.slice(0, n); return cursor; },
            toArray: async () => JSON.parse(JSON.stringify(rows)),
          };
          return cursor;
        },
        findOne: async (filter: any) => docs.find((d) => matches(d, filter)) ?? null,
        updateOne: async (filter: any, u: any, opts?: any) => {
          const doc = docs.find((d) => matches(d, filter));
          if (doc) { update(doc, u); return { modifiedCount: 1 }; }
          if (opts?.upsert) { const fresh: any = { ...filter }; update(fresh, u); docs.push(fresh); }
          return { modifiedCount: 0 };
        },
        updateMany: async () => ({ modifiedCount: 0 }),
        bulkWrite: async (ops: any[]) => {
          let modifiedCount = 0;
          for (const op of ops) {
            const doc = docs.find((d) => matches(d, op.updateOne.filter));
            if (doc) { update(doc, op.updateOne.update); modifiedCount += 1; writes[name] = (writes[name] || 0) + 1; }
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
const org = (people: any[] = []) => ({
  hubOrgId: 'org_1', hub: 'sport', keys: ['domain:club.example'],
  members: [{ brand: 'seyu', leadId: 's1' }, { brand: 'bozsik', leadId: 'b1' }], people,
});
const ann = {
  name: 'Ann Court', email: 'ann@club.example', phone: '+3611111111', title: 'Club Manager',
  buyingRole: 'champion', crmStatus: 'customer', ownerUserId: 'rep-7', customFields: { deal: 'x' },
  consents: [{ purpose: 'marketing', granted: true, at: '2026-12-01T00:00:00.000Z' }],
  lastVerifiedAt: '2026-12-10T10:00:00.000Z',
  fieldVerifications: [{ field: 'phone', method: 'phone', verifiedAt: '2026-12-10T10:00:00.000Z', verifiedBy: 'rep-7' }],
};

describe('hub people sharing (issue 413)', () => {
  it('sharing clients are the home client and members with "Shares people" on', () => {
    expect(sharingBrands({ ...DEFAULT_HUBS[0], members: DEFAULT_HUBS[0].members.map((m) => ({ ...m, sharePeople: m.brand !== 'bozsik' })) }))
      .toEqual(['sport-listing', 'seyu', 'racket-land']);
  });

  it('the shareable part never carries consents, buying role, CRM status, owner, custom fields or who confirmed it', () => {
    const p = toHubPerson(ann)!;
    expect(p).toMatchObject({ name: 'Ann Court', email: 'ann@club.example', phone: '+3611111111', title: 'Club Manager' });
    for (const k of ['consents', 'buyingRole', 'crmStatus', 'ownerUserId', 'customFields', 'isDecisionMaker']) expect(p).not.toHaveProperty(k);
    expect(p.fieldVerifications).toEqual([{ field: 'phone', method: 'phone', verifiedAt: '2026-12-10T10:00:00.000Z' }]);
  });

  it("a person on Seyu's lead reaches Bozsik's lead for the same club, shown as shared by a hub member", async () => {
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [{ name: 'Bob Coach', email: 'bob@club.example' }] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    const summary = await runHubPeopleTick(db, collectionFor, FAR);
    expect(summary).toMatchObject({ listUpdates: 2, leadsUpdated: 2, peopleAdded: 2 });
    const bozsik = db.store.bozsik_leads[0];
    const shared = bozsik.contacts.find((c: any) => c.email === 'ann@club.example');
    expect(shared).toMatchObject({ name: 'Ann Court', phone: '+3611111111', title: 'Club Manager', buyingRole: 'unknown', lastVerifiedAt: '2026-12-10T10:00:00.000Z' });
    expect(shared.consents).toBeUndefined();
    expect(shared.crmStatus).toBe('prospect');
    expect(shared.fieldVerifications).toEqual(expect.arrayContaining([{ field: 'phone', method: 'hub', verifiedAt: '2026-12-10T10:00:00.000Z' }]));
    expect(JSON.stringify(shared)).not.toContain('rep-7');
    expect(bozsik.contactEmails).toEqual(expect.arrayContaining(['ann@club.example', 'bob@club.example']));
    // Seyu gets Bozsik's person back, and keeps everything of its own.
    const seyu = db.store.seyu_leads[0];
    expect(seyu.contacts.find((c: any) => c.email === 'bob@club.example')).toBeTruthy();
    expect(seyu.contacts.find((c: any) => c.email === 'ann@club.example')).toMatchObject({ buyingRole: 'champion', crmStatus: 'customer', ownerUserId: 'rep-7' });
    expect(db.store[HUB_ORGS_COLLECTION][0].peoplePending).toBeUndefined();
  });

  it('a second run with nothing new writes nothing', async () => {
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    const writesAfterFirst = JSON.stringify(db.writes);
    const second = await runHubPeopleTick(db, collectionFor, FAR);
    expect(second).toMatchObject({ collected: 0, listUpdates: 0, leadsUpdated: 0 });
    expect(JSON.stringify(db.writes)).toBe(writesAfterFirst);
  });

  it("a client's own different value stays, unless a person confirmed the other value later", async () => {
    const own = { name: 'Ann Court', email: 'ann@club.example', phone: '+3699999999', lastVerifiedAt: '2026-12-01T00:00:00.000Z' };
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [{ ...ann, fieldVerifications: [] , lastVerifiedAt: '2026-11-01T00:00:00.000Z' }] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [own] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts[0].phone).toBe('+3699999999');

    // Seyu's rep confirms the old number by phone after Bozsik's date: it replaces Bozsik's value.
    db.store.seyu_leads[0].contacts = [ann];
    await runHubPeopleTick(db, collectionFor, FAR);
    const bozsikAnn = db.store.bozsik_leads[0].contacts[0];
    expect(bozsikAnn.phone).toBe('+3611111111');
    expect(bozsikAnn.fieldVerifications).toEqual(expect.arrayContaining([{ field: 'phone', method: 'hub', verifiedAt: '2026-12-10T10:00:00.000Z' }]));
  });

  it('a person a client deleted is not added back to that client', async () => {
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts).toHaveLength(1);
    db.store.bozsik_leads[0].contacts = [];
    // Another change on Seyu's side makes the list share again.
    db.store.seyu_leads[0].contacts = [ann, { name: 'Cid Desk', email: 'cid@club.example' }];
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts.map((c: any) => c.email)).toEqual(['cid@club.example']);
  });

  it('a member with gives and gets off neither gives nor gets', async () => {
    const hub = { ...DEFAULT_HUBS[0], members: DEFAULT_HUBS[0].members.map((m) => ({ ...m, sharePeople: m.brand !== 'bozsik', getPeople: m.brand !== 'bozsik' })) };
    const db = makeDb({
      hubs: [hub],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [{ name: 'Bob Coach', email: 'bob@club.example' }] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts).toHaveLength(1);
    expect(db.store.seyu_leads[0].contacts.map((c: any) => c.email)).toEqual(['ann@club.example']);
  });

  it('a member that gets but does not give receives the hub\'s people and gives none (issue 416)', async () => {
    const hub = { ...DEFAULT_HUBS[0], members: DEFAULT_HUBS[0].members.map((m) => ({ ...m, sharePeople: m.brand !== 'bozsik', getPeople: true })) };
    const db = makeDb({
      hubs: [hub],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [{ name: 'Bob Coach', email: 'bob@club.example' }] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts.map((c: any) => c.email).sort()).toEqual(['ann@club.example', 'bob@club.example']);
    expect(db.store.seyu_leads[0].contacts.map((c: any) => c.email)).toEqual(['ann@club.example']);
  });

  it('a member that gives but does not get adds its people and receives none (issue 416)', async () => {
    const hub = { ...DEFAULT_HUBS[0], members: DEFAULT_HUBS[0].members.map((m) => ({ ...m, sharePeople: true, getPeople: m.brand !== 'bozsik' })) };
    const db = makeDb({
      hubs: [hub],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [{ name: 'Bob Coach', email: 'bob@club.example' }] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts.map((c: any) => c.email)).toEqual(['bob@club.example']);
    expect(db.store.seyu_leads[0].contacts.map((c: any) => c.email).sort()).toEqual(['ann@club.example', 'bob@club.example']);
  });

  it('a person on the do-not-contact list of any hub member is not shared', async () => {
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      bozsik_leads: [{ _id: 'b1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      [HUB_ORGS_COLLECTION]: [org()],
      suppressed_recipients: [{ brand: 'racket-land', kind: 'email', target: 'ann@club.example', reason: 'unsubscribed' }],
    });
    await runHubPeopleTick(db, collectionFor, FAR);
    expect(db.store.bozsik_leads[0].contacts).toEqual([]);
  });

  it('the fingerprint ignores order and changes when a shared field changes', () => {
    const a = { name: 'Ann Court', email: 'ann@club.example' };
    const b = { name: 'Bob Coach', email: 'bob@club.example' };
    expect(peopleHash([a, b])).toBe(peopleHash([b, a]));
    expect(peopleHash([a, b])).not.toBe(peopleHash([a, { ...b, phone: '+3612345678' }]));
    expect(peopleHash([a])).toBe(peopleHash([{ ...a, crmStatus: 'customer', consents: [] }]));
  });

  it('collecting stops at its time mark and keeps its place', async () => {
    const db = makeDb({
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [ann] }],
      [HUB_ORGS_COLLECTION]: [org()],
    });
    const summary = await runHubPeopleTick(db, collectionFor, { collectUntil: Date.now() - 1, distributeUntil: Date.now() - 1 });
    expect(summary).toMatchObject({ scanned: 0, stoppedEarly: true });
  });
});

describe('hub exclusion reaches stored people (issue 432, review round)', () => {
  const memberRow = (brand: string) => ({
    brand, sendLeads: true, receiveLeads: true, sharePeople: true, getPeople: true, giveLeads: true, getLeadSports: [] as string[],
  });
  const hubWithZmb = {
    slug: 'sport', name: 'Sport hub', industry: 'sport', homeBrand: 'sport-listing',
    members: [memberRow('seyu'), memberRow('zmb')], sharedTerms: [] as string[],
  };
  const orgWithMembers = (people: any[]) => ({
    hubOrgId: 'org_1', hub: 'sport', keys: ['domain:club.example'],
    members: [{ brand: 'seyu', leadId: 's1' }, { brand: 'zmb', leadId: 'z1' }],
    people, peoplePending: true, peopleChangedAt: '2026-12-20T00:00:00.000Z',
  });
  const collectionForZmb = async (brand: string) => (
    { seyu: 'seyu_leads', zmb: 'zmb_leads', 'sport-listing': 'leads' } as Record<string, string>
  )[brand] ?? null;

  it('quarantinedByExclusion holds back only people whose every source is excluded', () => {
    const people = [
      { name: 'A', collectedFrom: ['zmb'] },
      { name: 'B', collectedFrom: ['zmb', 'seyu'] },
      { name: 'C', collectedFrom: ['seyu'] },
      { name: 'D' },
      { name: 'E', collectedFrom: [] },
    ] as any[];
    expect([...quarantinedByExclusion(people, new Set(['zmb']))]).toEqual([0]);
    expect(quarantinedByExclusion(people, new Set()).size).toBe(0);
    expect(quarantinedByExclusion(people, new Set(['other'])).size).toBe(0);
  });

  it('collect stamps the source brand on the stored person', async () => {
    const db = makeDb({
      hubs: [hubWithZmb],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      zmb_leads: [{ _id: 'z1', hubOrgIds: { sport: 'org_1' }, contacts: [{ name: 'Zed Zmb', email: 'zed@zmb.example' }] }],
      [HUB_ORGS_COLLECTION]: [orgWithMembers([])],
    });
    await runHubPeopleTick(db, collectionForZmb, FAR);
    const stored = db.store[HUB_ORGS_COLLECTION][0].people;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ email: 'zed@zmb.example', collectedFrom: ['zmb'] });
    expect(db.store.seyu_leads[0].contacts.map((c: any) => c.email)).toEqual(['zed@zmb.example']);
  });

  it('a person collected from a since-excluded client is not distributed; the others still are', async () => {
    const db = makeDb({
      brands: [{ slug: 'zmb', hubExcluded: true }],
      hubs: [hubWithZmb],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      zmb_leads: [{ _id: 'z1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      [HUB_ORGS_COLLECTION]: [orgWithMembers([
        { name: 'Zed Zmb', email: 'zed@zmb.example', collectedFrom: ['zmb'], sentTo: ['zmb:z1'] },
        { name: 'Ann Court', email: 'ann@club.example', collectedFrom: ['seyu'], sentTo: ['seyu:s9'] },
        { name: 'Old Timer', email: 'old@club.example' },
      ])],
    });
    const summary = await runHubPeopleTick(db, collectionForZmb, FAR);
    expect(db.store.seyu_leads[0].contacts.map((c: any) => c.email).sort())
      .toEqual(['ann@club.example', 'old@club.example']);
    expect(summary.peopleAdded).toBe(2);
    // The quarantined person stays on the list: clearing the exclusion makes them shareable again.
    expect(db.store[HUB_ORGS_COLLECTION][0].people.map((p: any) => p.email).sort())
      .toEqual(['ann@club.example', 'old@club.example', 'zed@zmb.example']);
  });

  it('the people tick shares nothing when the exclusion settings cannot be read', async () => {
    const db = makeDb({
      hubs: [hubWithZmb],
      seyu_leads: [{ _id: 's1', hubOrgIds: { sport: 'org_1' }, contacts: [] }],
      [HUB_ORGS_COLLECTION]: [orgWithMembers([
        { name: 'Ann Court', email: 'ann@club.example', collectedFrom: ['seyu'], sentTo: ['seyu:s9'] },
      ])],
    });
    const realCollection = db.collection.bind(db);
    db.collection = (name: string) => (name === 'brands'
      ? { find: () => { throw new Error('brand store unreadable'); } }
      : realCollection(name));
    const summary = await runHubPeopleTick(db, collectionForZmb, FAR);
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.collected).toBe(0);
    expect(summary.leadsUpdated).toBe(0);
    expect(db.store.seyu_leads[0].contacts).toEqual([]);
  });
});
