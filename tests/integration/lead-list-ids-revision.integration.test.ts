import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

// Issue 425: a reader that keeps a copy of whole leads asks for each lead's
// `revision` and reads again, by `ids`, only the leads whose revision changed.

let mongod: MongoMemoryServer;
let GET: typeof import('../../app/api/leads/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/leads/route');
  GET = mod.GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

async function db() {
  const client = await (await import('../../lib/mongodb')).default;
  return client.db();
}

async function leadsCollection(brand: string) {
  const { getBrandConfig } = await import('../../app/lib/brand');
  return (await db()).collection((await getBrandConfig(brand as any))!.dbCollection);
}

async function create(brand: string, name: string): Promise<string> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const now = new Date();
  const res = await (await leadsCollection(brand)).insertOne({
    entity_name: name,
    url: `https://${slug}.example.com`,
    fingerprint: `fp-${slug}`,
    country: 'US',
    kanbanColumn: 'DISCOVERED',
    contacts: [{ name: 'Desk Person', email: `desk@${slug}.example.com`, isDecisionMaker: true }],
    createdAt: now,
    updatedAt: now,
  } as any);
  return String(res.insertedId);
}

async function list(query: string) {
  const res = await GET(buildApiRequest(`/api/leads?brand=cogmap&${query}`));
  return { status: res.status, body: await res.json() };
}

async function revisions(): Promise<Record<string, string>> {
  const { body } = await list('fields=revision&limit=1000');
  return Object.fromEntries(body.leads.map((l: any) => [l._id, l.revision]));
}

describe('GET /api/leads revision and ids (issue 425)', () => {
  it('marks every change of the stored lead and reads exactly the leads asked for', async () => {
    const a = await create('cogmap', 'Revision Alpha FC');
    const b = await create('cogmap', 'Revision Bravo FC');
    const c = await create('cogmap', 'Revision Charlie FC');
    const other = await create('dvsc', 'Other Brand FC');

    const first = await revisions();
    expect(Object.keys(first).sort()).toEqual([a, b, c].sort());
    for (const r of Object.values(first)) expect(r).toMatch(/^-?\d+$/);
    const { body: light } = await list('fields=revision&limit=1000');
    expect(Object.keys(light.leads[0]).sort()).toEqual(['_id', 'revision']);

    // Reading changes nothing.
    expect(await revisions()).toEqual(first);

    // A write that does not move updatedAt still changes the revision, even
    // when the document keeps its size.
    const leads = await leadsCollection('cogmap');
    const { ObjectId } = await import('mongodb');
    const stored = await leads.findOne({ _id: new ObjectId(b) });
    const sizeBefore = JSON.stringify(stored).length;
    await leads.updateOne({ _id: new ObjectId(b) }, {
      $set: { 'contacts.0.email': 'xxxx@revision-bravo-fc.example.com', updatedAt: stored!.updatedAt },
    });
    expect(JSON.stringify(await leads.findOne({ _id: new ObjectId(b) })).length).toBe(sizeBefore);
    const second = await revisions();
    expect(second[a]).toBe(first[a]);
    expect(second[c]).toBe(first[c]);
    expect(second[b]).not.toBe(first[b]);

    // Exactly the leads asked for, whole, without the omitted fields.
    await leads.updateOne({ _id: new ObjectId(c) }, { $set: { scoreProfile: { total: 3 } } });
    const { status, body } = await list(`ids=${b},${c}&omit=scoreProfile`);
    expect(status).toBe(200);
    expect(body.leads.map((l: any) => l._id).sort()).toEqual([b, c].sort());
    const bravo = body.leads.find((l: any) => l._id === b);
    expect(bravo.contacts[0].email).toBe('xxxx@revision-bravo-fc.example.com');
    expect(bravo.entity_name).toBe('Revision Bravo FC');
    expect('scoreProfile' in body.leads.find((l: any) => l._id === c)).toBe(false);

    // Another client's lead is never read through this client.
    expect((await list(`ids=${other}`)).body.leads).toEqual([]);
    // A lead that is gone is simply absent.
    expect((await list(`ids=${'0'.repeat(24)},${a}`)).body.leads.map((l: any) => l._id)).toEqual([a]);
  });

  it('returns both records of a repeated fingerprint when both are asked for', async () => {
    const leads = await leadsCollection('cogmap');
    const now = new Date();
    const ins = await leads.insertMany([
      { entity_name: 'Twin FC', fingerprint: 'fp-twin', createdAt: now, updatedAt: now, kanbanColumn: 'DISCOVERED', contacts: [] },
      { entity_name: 'Twin FC', fingerprint: 'fp-twin', createdAt: new Date(now.getTime() - 1000), updatedAt: now, kanbanColumn: 'DISCOVERED', contacts: [] },
    ] as any[]);
    const [x, y] = Object.values(ins.insertedIds).map(String);
    const folded = (await list('fields=entity_name&limit=1000')).body.leads.filter((l: any) => l.entity_name === 'Twin FC');
    expect(folded.map((l: any) => l._id)).toEqual([x]);
    const exact = (await list(`ids=${x},${y}`)).body.leads;
    expect(exact.map((l: any) => l._id).sort()).toEqual([x, y].sort());
  });

  it('refuses a malformed request', async () => {
    const tooMany = Array.from({ length: 201 }, (_, i) => i.toString(16).padStart(24, '0')).join(',');
    for (const [query, words] of [
      ['ids=', 'ids is empty'],
      ['ids=abc', '"abc" is not a lead id'],
      [`ids=${tooMany}`, 'at most 200'],
      [`ids=${'a'.repeat(24)}&cursor=1|${'a'.repeat(24)}`, 'ids and cursor'],
    ] as const) {
      const { status, body } = await list(query);
      expect(status).toBe(400);
      expect(body.error).toContain(words);
    }
  });
});
