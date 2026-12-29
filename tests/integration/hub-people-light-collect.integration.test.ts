import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { Db, MongoClient } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue 424: the hourly people pass reads only leads whose contacts may have changed.
// Measured with the database's own profiler (`responseLength`), on a real server, so the
// size check and the date check run as MongoDB runs them.

let mongod: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let people: typeof import('../../lib/hub-people');

const N = 30;
const NOTE = 'Met at the club open day; prefers a call after training on weekdays. '.repeat(15);
const FAR = () => ({ collectUntil: Date.now() + 60_000, distributeUntil: Date.now() + 60_000 });
const collectionFor = async (brand: string) =>
  ({ seyu: 'seyu_leads', bozsik: 'bozsik_leads' } as Record<string, string>)[brand] ?? null;
const pause = () => new Promise((r) => setTimeout(r, 10));

async function leadBytesSent(since: Date): Promise<number> {
  const rows = await db.collection('system.profile').find({
    ns: { $in: [`${db.databaseName}.seyu_leads`, `${db.databaseName}.bozsik_leads`] },
    op: { $in: ['query', 'getmore'] },
    ts: { $gte: since },
  }).toArray();
  return rows.reduce((sum, r: any) => sum + Number(r.responseLength || 0), 0);
}

async function run() {
  await pause();
  const since = new Date();
  const summary = await people.runHubPeopleTick(db, collectionFor, FAR());
  return { summary, bytes: await leadBytesSent(since) };
}

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../lib/mongodb');
  client = await mod.getClientPromise();
  db = client.db('hub_people_light');
  people = await import('../../lib/hub-people');

  const seyu = [];
  const bozsik = [];
  const orgs = [];
  for (let i = 0; i < N; i++) {
    seyu.push({
      _id: `s${i}` as any, hubOrgIds: { sport: `org_${i}` },
      contacts: [{ name: `Ann Court ${i}`, email: `ann@club${i}.example`, phone: '+3611111111', notes: NOTE }],
    });
    bozsik.push({
      _id: `b${i}` as any, hubOrgIds: { sport: `org_${i}` },
      contacts: [{ name: `Bob Coach ${i}`, email: `bob@club${i}.example`, notes: NOTE }],
    });
    orgs.push({
      hubOrgId: `org_${i}`, hub: 'sport', keys: [`domain:club${i}.example`],
      members: [{ brand: 'seyu', leadId: `s${i}` }, { brand: 'bozsik', leadId: `b${i}` }], people: [],
    });
  }
  await db.collection('seyu_leads').insertMany(seyu);
  await db.collection('bozsik_leads').insertMany(bozsik);
  await db.collection('hub_organisations').insertMany(orgs);
  await db.command({ profile: 2 });
}, 60000);

afterAll(async () => {
  await client?.close();
  await stopTestMongo(mongod);
});

describe('hub people pass reads only changed leads (issue 424)', () => {
  it('shares people, then sends no leads when nothing changed', async () => {
    const first = await run();
    expect(first.summary.scanned).toBe(2 * N);
    expect(first.summary.peopleAdded).toBe(2 * N);
    const b7 = await db.collection('bozsik_leads').findOne({ _id: 'b7' as any });
    expect(b7?.contacts.map((c: any) => c.email)).toContain('ann@club7.example');

    // The leads that just received people changed, so the next pass reads them once.
    const second = await run();
    expect(second.summary.scanned).toBe(2 * N);
    expect(second.summary.listUpdates).toBe(0);

    const quiet = await run();
    expect(quiet.summary.scanned).toBe(0);
    expect(quiet.bytes).toBeLessThan(2_000);
    expect(first.bytes).toBeGreaterThan(50_000);
  });

  it('a lead whose contacts changed is read and shared on the next pass, even with no updatedAt', async () => {
    await db.collection('seyu_leads').updateOne(
      { _id: 's3' as any },
      { $push: { contacts: { name: 'Cid Desk', email: 'cid@club3.example' } } as any }
    );
    const next = await run();
    expect(next.summary.scanned).toBe(1);
    const b3 = await db.collection('bozsik_leads').findOne({ _id: 'b3' as any });
    expect(b3?.contacts.map((c: any) => c.email)).toContain('cid@club3.example');
    await run();
    expect((await run()).summary.scanned).toBe(0);
  });

  it('a change that keeps the same size is read when updatedAt moved, otherwise by the daily full pass', async () => {
    await db.collection('seyu_leads').updateOne(
      { _id: 's5' as any },
      { $set: { 'contacts.0.phone': '+3622222222', updatedAt: new Date().toISOString() } }
    );
    expect((await run()).summary.scanned).toBe(1);
    await run();

    await db.collection('seyu_leads').updateOne({ _id: 's6' as any }, { $set: { 'contacts.0.phone': '+3633333333' } });
    expect((await run()).summary.scanned).toBe(0);

    // Last full pass more than a day ago: the next pass reads every linked lead.
    const dayAgo = new Date(Date.now() - people.FULL_PEOPLE_PASS_EVERY_MS - 60_000).toISOString();
    await db.collection('integration_cursors').updateMany({ _id: /^hub-people:sport:/ as any }, { $set: { lastFullAt: dayAgo } });
    const full = await run();
    expect(full.summary.scanned).toBe(2 * N);
    expect(full.summary.collected).toBeGreaterThan(0);
  });

  it('chooses a full pass with no history or after a day, otherwise changes since the last pass began', () => {
    const now = Date.parse('2026-12-29T21:00:00.000Z');
    expect(people.nextPeoplePass(null, now).since).toBeNull();
    expect(people.nextPeoplePass({ lastPassStartedAt: '2026-12-29T20:00:00.000Z' }, now).since).toBeNull();
    expect(people.nextPeoplePass({ lastPassStartedAt: '2026-12-29T20:00:00.000Z', lastFullAt: '2026-12-29T05:00:00.000Z' }, now).since)
      .toBe('2026-12-29T20:00:00.000Z');
    expect(people.nextPeoplePass({ lastPassStartedAt: '2026-12-29T20:00:00.000Z', lastFullAt: '2026-12-28T20:59:00.000Z' }, now).since)
      .toBeNull();
  });
});
