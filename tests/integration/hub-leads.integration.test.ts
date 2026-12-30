import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { Db } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue 428: leads of hub members go up to the home client, fitting ones come back to members.

const API_KEY = 'hub-leads-test-key';
let mongod: MongoMemoryServer;
let db: Db;
let hubLeads: typeof import('../../lib/hub-leads');
let orgs: typeof import('../../lib/hub-organisations');

const COLLECTIONS: Record<string, string> = { 'sport-listing': 'leads', seyu: 'seyu_leads', 'racket-land': 'padel_africa_leads', bozsik: 'bozsik_leads' };
const collectionFor = async (brand: string) => COLLECTIONS[brand] ?? null;
const coll = async (brand: string) => db.collection((await collectionFor(brand))!);
const tick = (extra: object = {}) => hubLeads.runHubLeadsTick(db, collectionFor, { until: Date.now() + 60_000, ...extra });

const PRIVATE = {
  notes: 'Private note', deals: [{ id: 'd1', value: 900 }], tags: ['vip'], assignedTo: 'rep-1', ice: { impact: 9, confidence: 9, ease: 9 },
  value_proposition: 'Our own pitch', kanbanColumn: 'PROPOSAL', consents: [{ label: 'News' }], contacts: [{ name: 'Ann Court', email: 'ann@club.example' }],
};
const lead = (name: string, extra: object = {}) => ({
  entity_name: name, url: `https://${name.toLowerCase().replace(/\s/g, '')}.example`, address: `1 ${name} Street`, country: 'FR', region: 'FR',
  tenantId: 'default', createdAt: new Date(), updatedAt: new Date(), ...PRIVATE, ...extra,
});

beforeAll(async () => {
  process.env.SLG_API_KEY = API_KEY;
  mongod = await startTestMongo();
  db = (await (await import('../../lib/mongodb')).default).db();
  hubLeads = await import('../../lib/hub-leads');
  orgs = await import('../../lib/hub-organisations');
}, 60_000);
afterAll(async () => { await stopTestMongo(mongod); });
beforeEach(async () => {
  for (const brand of ['sport-listing', 'seyu', 'racket-land', 'bozsik']) await (await coll(brand)).deleteMany({});
  for (const name of ['hub_organisations', 'hubs', 'integration_cursors']) await db.collection(name).deleteMany({});
});

async function seed() {
  await (await coll('sport-listing')).insertOne(lead('Home Club', { sportCode: 'football' }));
  await (await coll('seyu')).insertMany([
    lead('Seyu Football', { sportCode: 'football' }),
    lead('Seyu Tennis', { classificationTags: ['#sport:tennis'] }),
    lead('Shared Club', { url: 'https://homeclub.example/' }),
  ]);
  await (await coll('racket-land')).insertMany([
    lead('Padel One', { sportCode: 'padel', externalSource: { source: 'padel-africa-directory', listingId: 'l1', listingVisible: true } }),
    lead('Padel Hidden', { sportCode: 'padel', externalSource: { source: 'padel-africa-directory', listingId: 'l2', listingVisible: false } }),
  ]);
  await orgs.runHubLinkTick(db, collectionFor);
}
const names = async (brand: string, filter: object = {}) =>
  (await (await coll(brand)).find(filter).toArray()).map((l) => l.entity_name).sort();

describe('hub leads (issue 428)', () => {
  it('gives the home client one lead per organisation it does not have, with facts only', async () => {
    await seed();
    const summary = await tick();
    expect(summary.copied['sport-listing']).toBe(3);
    expect(await names('sport-listing')).toEqual(['Home Club', 'Padel One', 'Seyu Football', 'Seyu Tennis']);
    const copy = (await (await coll('sport-listing')).findOne({ entity_name: 'Seyu Football' }))!;
    expect(copy).toMatchObject({ url: 'https://seyufootball.example', address: '1 Seyu Football Street', country: 'FR', sportCode: 'football', kanbanColumn: 'DISCOVERED', source: 'hub', contacts: [], deals: [], tags: [] });
    for (const field of ['notes', 'assignedTo', 'ice', 'value_proposition', 'consents', 'externalSource']) expect(copy).not.toHaveProperty(field);
    expect(JSON.stringify(copy)).not.toMatch(/seyu_leads|"seyu"|ann@club|Our own pitch|Private note/);
  });

  it('gives a member only the sports it chose, and a second run adds nothing', async () => {
    await seed();
    await tick();
    expect(await names('racket-land', { hubCopy: { $exists: true } })).toEqual(['Seyu Tennis']);
    expect(await names('seyu', { hubCopy: { $exists: true } })).toEqual([]);
    const again = await tick();
    expect(again.copied).toEqual({});
    const org = (await db.collection('hub_organisations').findOne({ names: 'Seyu Tennis' }))!;
    expect(org.members.map((m: any) => m.brand).sort()).toEqual(['racket-land', 'seyu', 'sport-listing']);
  });

  it('follows the Hubs page: no leads from a member that does not give them, other sports when chosen', async () => {
    const { DEFAULT_HUBS, normalizeHub } = await import('../../lib/hubs');
    const members = DEFAULT_HUBS[0].members.map((m) => ({ ...m, giveLeads: m.brand !== 'racket-land', getLeadSports: m.brand === 'bozsik' ? ['football'] : [] }));
    const saved = normalizeHub({ ...DEFAULT_HUBS[0], members });
    if (!('hub' in saved)) throw new Error(saved.error);
    await db.collection('hubs').insertOne({ ...saved.hub });
    await seed();
    await tick();
    expect(await names('sport-listing')).toEqual(['Home Club', 'Seyu Football', 'Seyu Tennis']);
    expect(await names('bozsik')).toEqual(['Home Club', 'Seyu Football']);
    expect(await names('racket-land')).toEqual(['Padel Hidden', 'Padel One']);
  });

  it('a hub saved before this keeps working: every member gives, Racket Land gets the racket sports', async () => {
    const { normalizeHub } = await import('../../lib/hubs');
    const res = normalizeHub({ slug: 'sport', name: 'Sport hub', industry: 'sport', homeBrand: 'sport-listing', members: [{ brand: 'racket-land' }, { brand: 'seyu' }] });
    if (!('hub' in res)) throw new Error(res.error);
    expect(res.hub.members.map((m) => [m.brand, m.giveLeads, m.getLeadSports.includes('padel')])).toEqual([['racket-land', true, true], ['seyu', true, false]]);
  });

  it('never brings back a copy the client deleted, and finishes a run that stopped half way', async () => {
    await seed();
    await tick();
    const home = await coll('sport-listing');
    await home.deleteOne({ entity_name: 'Seyu Football' });
    // As if the run stopped after writing this lead and before recording it.
    await db.collection('hub_organisations').updateOne({ names: 'Seyu Tennis' }, { $unset: { 'leadCopies.sport-listing': '' }, $pull: { members: { brand: 'sport-listing' } } as any });
    const again = await tick();
    expect(again.copied['sport-listing']).toBe(0);
    expect(await names('sport-listing')).toEqual(['Home Club', 'Padel One', 'Seyu Tennis']);
    const org = (await db.collection('hub_organisations').findOne({ names: 'Seyu Tennis' }))!;
    expect(org.leadCopies['sport-listing'].fromBrand).toBe('seyu');
  });

  it('brings changed facts to a copy nobody edited, and leaves an edited copy alone', async () => {
    await seed();
    await tick();
    const seyu = await coll('seyu');
    const home = await coll('sport-listing');
    expect((await tick({ refresh: true })).refreshed).toBe(0);
    await home.updateOne({ entity_name: 'Seyu Tennis' }, { $set: { address: 'Corrected by a rep' } });
    await seyu.updateMany({}, { $set: { address: 'New address' }, $unset: { region: '' } });
    await tick({ refresh: true });
    expect((await home.findOne({ entity_name: 'Seyu Football' }))!.address).toBe('New address');
    expect(await home.findOne({ entity_name: 'Seyu Football' })).not.toHaveProperty('region');
    expect((await home.findOne({ entity_name: 'Seyu Tennis' }))!.address).toBe('Corrected by a rep');
    expect((await tick({ refresh: true })).refreshed).toBe(0);
  });

  it('brings the people of the organisation through people sharing', async () => {
    await seed();
    const { runHubPeopleTick } = await import('../../lib/hub-people');
    const share = () => runHubPeopleTick(db, collectionFor, { collectUntil: Date.now() + 30_000, distributeUntil: Date.now() + 30_000 });
    await share();
    await tick();
    await share();
    const copy = (await (await coll('sport-listing')).findOne({ entity_name: 'Seyu Football' }))!;
    expect(copy.contacts).toHaveLength(1);
    expect(copy.contacts[0]).toMatchObject({ name: 'Ann Court', email: 'ann@club.example' });
    expect(copy.contacts[0].fieldVerifications.every((e: any) => e.method === 'hub')).toBe(true);
  });

  it('keeps untouched copies from jobs: key lists, deal sizes and stale-lead rules', async () => {
    await seed();
    await tick();
    const { NextRequest } = await import('next/server');
    const { GET } = await import('../../app/api/leads/route');
    const list = async (query = '') => (await (await GET(new NextRequest(`http://localhost/api/leads?brand=sport-listing${query}`, { headers: { 'x-api-key': API_KEY } }))).json());
    expect((await list()).leads.map((l: any) => l.entity_name)).toEqual(['Home Club']);
    expect((await list()).total).toBe(1);
    expect((await list('&fields=entity_name')).leads).toHaveLength(1);
    expect((await list('&hubCopies=include')).leads).toHaveLength(4);
    const home = await coll('sport-listing');
    const { backfillTicketSizeCollection } = await import('../../lib/backfill-ticket-size');
    expect((await backfillTicketSizeCollection(db, home.collectionName, 'sport-listing', 'default', 'USD', { apply: false })).scanned).toBe(1);
    const { WITHOUT_UNTOUCHED_COPIES } = await import('../../lib/hub-lead-copy');
    expect(await home.countDocuments({ ...WITHOUT_UNTOUCHED_COPIES, kanbanColumn: { $nin: ['WON', 'LOST'] } })).toBe(1);
    await home.updateOne({ entity_name: 'Seyu Tennis' }, { $set: { kanbanColumn: 'QUALIFIED' } });
    expect((await list()).leads).toHaveLength(2);
  });

  it('a published listing takes over the copy, and copies do not make a website shared', async () => {
    await seed();
    await tick();
    const { pullRacketLandChanges } = await import('../../lib/racket-land-change-feed');
    const racket = await coll('racket-land');
    const page = { listings: [{ id: 'new1', name: 'Seyu Tennis Club', website: 'https://seyutennis.example/', visible: true, updatedAt: '2026-12-30T10:00:00Z', venue: { address: { countryCode: 'FR' } } }], cursor: 'c1', more: false };
    const res = await pullRacketLandChanges(db, { collection: racket.collectionName, apiKey: 'k', fetchFn: (async () => new Response(JSON.stringify(page))) as any });
    expect(res).toMatchObject({ ok: true, inserted: 0, updated: 1 });
    const taken = await racket.find({ url: /seyutennis/ }).toArray();
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ entity_name: 'Seyu Tennis Club', externalSource: { listingId: 'new1', listingVisible: true } });
    expect(taken[0].hubCopy).toBeUndefined();
    expect(taken[0].ice.impact).toBeGreaterThan(0);
    const org = (await db.collection('hub_organisations').findOne({ names: 'Seyu Tennis' }))!;
    expect(org.keys).toContain('listing:padel-africa-directory:new1');
    expect(org.leadCopies['racket-land']).toBeUndefined();

    const { loadHubs } = await import('../../lib/hubs');
    const home = await coll('sport-listing');
    await home.insertOne({ entity_name: 'Second copy', url: 'https://seyufootball.example', hubCopy: { hub: 'sport', copiedAt: 'x' } });
    expect([...await orgs.sharedHostsOfHub(db, (await loadHubs(db)).hubs[0], collectionFor)]).not.toContain('seyufootball.example');
  });

  it('stops before the free database fills up', async () => {
    await seed();
    const summary = await tick({ storageLimitBytes: 1 });
    expect(summary).toMatchObject({ storageFull: true, copied: {} });
    expect(await names('sport-listing')).toEqual(['Home Club']);
  });
});
