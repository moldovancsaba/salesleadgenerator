import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { MongoClient } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue 421: the app's own client must talk to the database compressed.
// The proof comes from the server's own counters (serverStatus
// network.compression), not from the client options.

let mongod: MongoMemoryServer;
let client: MongoClient;

type ZlibCounters = { compressor: { bytesIn: number }; decompressor: { bytesIn: number } };

async function zlibCounters(c: MongoClient): Promise<ZlibCounters> {
  const status = await c.db('admin').command({ serverStatus: 1 });
  const zlib = status?.network?.compression?.zlib;
  return {
    compressor: { bytesIn: Number(zlib?.compressor?.bytesIn ?? 0) },
    decompressor: { bytesIn: Number(zlib?.decompressor?.bytesIn ?? 0) },
  };
}

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../lib/mongodb');
  client = await mod.getClientPromise();
}, 60000);

afterAll(async () => {
  await client?.close();
  await stopTestMongo(mongod);
});

describe('database connection compression (issue 421)', () => {
  it('reads a lead through the app client with zlib on the wire', async () => {
    const leads = client.db('compression_test').collection('leads');
    const notes = 'Padel club with four courts, coaching and a pro shop. '.repeat(2000);
    await leads.insertOne({ entity_name: 'Test Club', notes });

    const before = await zlibCounters(client);
    const doc = await leads.findOne({ entity_name: 'Test Club' });
    const after = await zlibCounters(client);

    expect(doc?.notes).toBe(notes);
    // The server compressed its reply (about 110 KB of text).
    expect(after.compressor.bytesIn - before.compressor.bytesIn).toBeGreaterThan(100_000);
    // and decompressed the request it received.
    expect(after.decompressor.bytesIn).toBeGreaterThan(before.decompressor.bytesIn);
  });
});
