import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, type Db, type CommandStartedEvent } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue 426: the hourly mail sync read each brand's leads twice (known addresses, then the
// lead-domain filter) and the whole list of already-checked history addresses every hour.
// The proof is the commands the database actually received, counted by the driver's own
// command monitoring, not the code's options.

let mongod: MongoMemoryServer;
let client: MongoClient;
let db: Db;
let store: typeof import('../../app/lib/lead-mail-filter-store');
const commands: CommandStartedEvent[] = [];

const LEADS = 'one_read_leads';

function sent(name: string, collection: string): CommandStartedEvent[] {
  return commands.filter((c) => c.commandName === name && c.command[name] === collection);
}

beforeAll(async () => {
  mongod = await startTestMongo();
  client = new MongoClient(mongod.getUri(), { monitorCommands: true });
  client.on('commandStarted', (e) => commands.push(e));
  await client.connect();
  db = client.db('mail_sync_one_read');
  store = await import('../../app/lib/lead-mail-filter-store');

  const leads: any[] = [];
  for (let i = 0; i < 30; i++) {
    leads.push({
      tenantId: 'default',
      entity_name: `Club ${i}`,
      url: `https://www.club${i}.example.org/about`,
      contacts: [{ name: `Person ${i}`, email: `Coach${i}@club${i}.example.org` }],
    });
  }
  // One domain shared by four leads: too many to stand for one lead (MAX_LEADS_PER_DOMAIN).
  for (let i = 0; i < 4; i++) {
    leads.push({ entity_name: `Branch ${i}`, website: 'https://shared-host.example.com', contactEmails: [`branch${i}@shared-host.example.com`] });
  }
  leads.push({ entity_name: 'Free text', general_contact: 'Office: Anna <anna@freetext.example.net>, desk@freetext.example.net' });
  leads.push({ entity_name: 'No address', url: 'https://noaddress.example.org' });
  leads.push({ tenantId: 'other', entity_name: 'Other tenant', contacts: [{ email: 'hidden@other.example.org' }] });
  await db.collection(LEADS).insertMany(leads);
  await db.collection('outreach_logs').insertMany([
    { brand: 'seyu', tenantId: 'default', to: 'Board <board@outreach.example.org>', gmailThreadId: 'thread-1', createdAt: new Date() },
    { brand: 'seyu', tenantId: 'default', to: 'cfo@outreach.example.org', threadId: 'thread-2', createdAt: new Date() },
    { brand: 'other-brand', tenantId: 'default', to: 'nobody@elsewhere.example.org', gmailThreadId: 'thread-3', createdAt: new Date() },
  ]);
}, 60000);

afterAll(async () => {
  await client?.close();
  await stopTestMongo(mongod);
});

beforeEach(() => {
  commands.length = 0;
});

describe('mail sync reads each brand once per run (issue 426)', () => {
  it('gives exactly what the two separate reads give', async () => {
    const known = await store.collectKnownLeadEmails(db, 'seyu', 'default', LEADS);
    const filter = await store.buildLeadMailFilter(db, 'seyu', 'default', LEADS, known);
    const one = await store.loadLeadMailAddresses(db, 'seyu', 'default', LEADS);

    expect([...one.knownEmails].sort()).toEqual([...known].sort());
    expect(one.leadMailFilter).toBeDefined();
    expect([...one.leadMailFilter!.leadDomains].sort()).toEqual([...filter.leadDomains].sort());
    expect([...one.leadMailFilter!.sentThreadIds].sort()).toEqual([...filter.sentThreadIds].sort());
    expect(one.leadMailFilter!.knownEmails).toBe(one.knownEmails);

    // What the answer holds, so equal-but-empty answers cannot pass.
    expect(one.knownEmails.has('coach7@club7.example.org')).toBe(true);
    expect(one.knownEmails.has('anna@freetext.example.net')).toBe(true);
    expect(one.knownEmails.has('desk@freetext.example.net')).toBe(true);
    expect(one.knownEmails.has('board@outreach.example.org')).toBe(true);
    expect(one.knownEmails.has('hidden@other.example.org')).toBe(false);
    expect(one.knownEmails.has('nobody@elsewhere.example.org')).toBe(false);
    expect(one.leadMailFilter!.leadDomains.has('club7.example.org')).toBe(true);
    expect(one.leadMailFilter!.leadDomains.has('noaddress.example.org')).toBe(true);
    expect(one.leadMailFilter!.leadDomains.has('shared-host.example.com')).toBe(false);
    expect([...one.leadMailFilter!.sentThreadIds].sort()).toEqual(['thread-1', 'thread-2']);
  });

  it('reads the leads once and the outreach log once, and not at all again in the same run', async () => {
    const cache = new Map();
    await store.loadLeadMailAddresses(db, 'seyu', 'default', LEADS, cache);
    expect(sent('find', LEADS)).toHaveLength(1);
    expect(sent('find', 'outreach_logs')).toHaveLength(1);
    expect(sent('find', LEADS)[0].command.projection).toMatchObject({ _id: 0, 'contacts.email': 1, url: 1, website: 1 });

    commands.length = 0;
    await store.loadLeadMailAddresses(db, 'seyu', 'default', LEADS, cache);
    expect(sent('find', LEADS)).toHaveLength(0);
    expect(sent('find', 'outreach_logs')).toHaveLength(0);

    // The two separate reads it replaces.
    commands.length = 0;
    const known = await store.collectKnownLeadEmails(db, 'seyu', 'default', LEADS);
    await store.buildLeadMailFilter(db, 'seyu', 'default', LEADS, known);
    expect(sent('find', LEADS)).toHaveLength(2);
  });

  it('with the lead-only inbox filter off, reads only leads that hold an address and builds no filter', async () => {
    await db.collection('company_settings').insertOne({ brand: 'seyu', tenantId: 'default', inboxSettings: { onlyLeadCorrespondence: false } });
    try {
      const one = await store.loadLeadMailAddresses(db, 'seyu', 'default', LEADS);
      const known = await store.collectKnownLeadEmails(db, 'seyu', 'default', LEADS);
      expect(one.leadMailFilter).toBeUndefined();
      expect([...one.knownEmails].sort()).toEqual([...known].sort());
      const first = sent('find', LEADS)[0].command;
      expect(first.projection).not.toHaveProperty('url');
      expect(JSON.stringify(first.filter)).toContain('contacts.0');
    } finally {
      await db.collection('company_settings').deleteMany({ brand: 'seyu' });
    }
  });

  it('skips the checked-address list once every address of the same set was pulled', async () => {
    const known = new Set(Array.from({ length: 23 }, (_, i) => `person${i}@club.example.org`));
    const picked: string[] = [];
    for (let round = 0; round < 10; round++) {
      const batch = await store.nextHistoryBatch(db, 'conn-1', 'seyu', known);
      if (batch.length === 0) break;
      picked.push(...batch);
      await store.markHistoryAddressesChecked(db, 'conn-1', 'seyu', batch);
    }
    expect(picked.sort()).toEqual([...known].sort());

    commands.length = 0;
    expect(await store.nextHistoryBatch(db, 'conn-1', 'seyu', known)).toEqual([]);
    expect(sent('find', 'mail_history_checks')).toHaveLength(0);

    // A new address: the checked list is read again and only the new address is picked.
    known.add('newcomer@club.example.org');
    commands.length = 0;
    expect(await store.nextHistoryBatch(db, 'conn-1', 'seyu', known)).toEqual(['newcomer@club.example.org']);
    expect(sent('find', 'mail_history_checks')).toHaveLength(1);

    // Another connection keeps its own mark and its own checked list.
    expect((await store.nextHistoryBatch(db, 'conn-2', 'seyu', known)).length).toBe(10);
  });

  it('writes the checked addresses of one batch in one command', async () => {
    const batch = Array.from({ length: 10 }, (_, i) => `batch${i}@club.example.org`);
    await store.markHistoryAddressesChecked(db, 'conn-3', 'seyu', batch);
    expect(sent('update', 'mail_history_checks')).toHaveLength(1);
    expect(sent('update', 'mail_history_checks')[0].command.updates).toHaveLength(10);
    const checked = await store.loadCheckedHistoryAddresses(db, 'conn-3', 'seyu');
    expect([...checked].sort()).toEqual([...batch].sort());

    // Writing the same batch again adds nothing (one row per address).
    await store.markHistoryAddressesChecked(db, 'conn-3', 'seyu', batch);
    expect(await db.collection('mail_history_checks').countDocuments({ connectionId: 'conn-3' })).toBe(10);
  });
});
