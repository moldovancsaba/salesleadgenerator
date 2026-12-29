import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { Db, MongoClient } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue 423: the hourly mail sync reads each brand's lead list for addresses and the
// mailbox connections for tokens. The proof is the database's own profiler, which
// records how many bytes each reply sent (`responseLength`), not the code's options.

let mongod: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let store: typeof import('../../app/lib/lead-mail-filter-store');
let integrations: typeof import('../../app/lib/integration-store');

const LEADS = 'light_read_leads';
const NOTE = 'Met at the regional padel cup, wants a call about court booking. '.repeat(20);

async function bytesSentFor(collection: string, since: Date): Promise<number> {
  const rows = await db
    .collection('system.profile')
    .find({ ns: `${db.databaseName}.${collection}`, op: { $in: ['query', 'getmore'] }, ts: { $gte: since } })
    .toArray();
  return rows.reduce((sum, r: any) => sum + Number(r.responseLength || 0), 0);
}

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../lib/mongodb');
  client = await mod.getClientPromise();
  db = client.db('mail_sync_light_reads');
  store = await import('../../app/lib/lead-mail-filter-store');
  integrations = await import('../../app/lib/integration-store');

  const leads = [];
  for (let i = 0; i < 40; i++) {
    leads.push({
      tenantId: 'default',
      entity_name: `Club ${i}`,
      url: `https://club${i}.example.org`,
      contacts: [0, 1, 2, 3, 4].map((j) => ({
        name: `Person ${i}-${j}`,
        role: 'Board member',
        phone: '+36 1 234 5678',
        email: `p${j}@club${i}.example.org`,
        notes: NOTE,
      })),
    });
  }
  await db.collection(LEADS).insertMany(leads);
  await db.collection('integration_connections').insertOne({
    id: 'conn-1', brand: 'seyu', tenantId: 'default', provider: 'gmail', status: 'active',
    userId: 'user-1', accessToken: 'token', signatureSyncedAt: new Date().toISOString(),
    signatureHtml: '<p>' + 'Signature line. '.repeat(3000) + '</p>',
    signatureText: 'Signature line. '.repeat(3000),
    sendAsSignatures: { 'a@seyu.example': { signatureHtml: '<p>' + 'Alias. '.repeat(3000) + '</p>' } },
  });
  await db.command({ profile: 2 });
}, 60000);

afterAll(async () => {
  await client?.close();
  await stopTestMongo(mongod);
});

describe('mail sync reads only what it uses (issue 423)', () => {
  it('reads contact emails only, not the people on a lead', async () => {
    const wholeContacts = await db.collection(LEADS)
      .aggregate([{ $group: { _id: null, b: { $sum: { $bsonSize: { c: '$contacts' } } } } }])
      .toArray();
    const since = new Date();
    const known = await store.collectKnownLeadEmails(db, 'seyu', 'default', LEADS);
    const filter = await store.buildLeadMailFilter(db, 'seyu', 'default', LEADS, known);
    const sent = await bytesSentFor(LEADS, since);

    expect(known.size).toBe(200);
    expect(known.has('p3@club7.example.org')).toBe(true);
    expect(filter.leadDomains.has('club7.example.org')).toBe(true);
    // Two reads of 40 leads: emails and websites only. The people's details alone are
    // over 250 KB; what the database sent must be a small part of that.
    expect(wholeContacts[0].b).toBeGreaterThan(250_000);
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThan(wholeContacts[0].b / 10);
  });

  it('reads mailbox connections without their signatures for the sync', async () => {
    const since = new Date();
    const [conn] = await integrations.listAllActiveUserConnections(db, 'gmail', integrations.SYNC_READ);
    const byBrand = await integrations.getActiveConnectionByProvider(db, 'seyu', 'default', 'gmail', integrations.SYNC_READ);
    const sent = await bytesSentFor('integration_connections', since);

    expect(conn.id).toBe('conn-1');
    expect(byBrand?.id).toBe('conn-1');
    expect((conn as any).accessToken).toBe('token');
    expect(conn.signatureSyncedAt).toBeTruthy();
    expect((conn as any).signatureHtml).toBeUndefined();
    expect((conn as any).sendAsSignatures).toBeUndefined();
    expect(sent).toBeLessThan(5_000);

    // Without the option the whole document comes back, as every other caller expects.
    const [full] = await integrations.listAllActiveUserConnections(db, 'gmail');
    expect((full as any).signatureHtml.length).toBeGreaterThan(40_000);
  });
});
