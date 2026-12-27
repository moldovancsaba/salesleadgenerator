import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

let mongod: MongoMemoryServer;
let INTEGRATION_CONNECTIONS_COLLECTION: string;
let ensureIntegrationConnectionIndexes: typeof import('../../app/lib/integration-store').ensureIntegrationConnectionIndexes;
let upsertOAuthConnection: typeof import('../../app/lib/integration-store').upsertOAuthConnection;

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

beforeAll(async () => {
  process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  mongod = await startTestMongo();
  ({
    INTEGRATION_CONNECTIONS_COLLECTION,
    ensureIntegrationConnectionIndexes,
    upsertOAuthConnection,
  } = await import('../../app/lib/integration-store'));
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  const d = await db();
  await d.collection(INTEGRATION_CONNECTIONS_COLLECTION).drop().catch(() => {});
});

describe('multi-account Gmail integration indexes & upsert', () => {
  it('drops legacy brand_1_tenantId_1_provider_1_userId_1 index and allows connecting multiple Gmail accounts', async () => {
    const d = await db();
    const col = d.collection(INTEGRATION_CONNECTIONS_COLLECTION);

    // Simulate legacy broken unique index in production
    await col.createIndex(
      { brand: 1, tenantId: 1, provider: 1, userId: 1 },
      { name: 'brand_1_tenantId_1_provider_1_userId_1', unique: true }
    );

    await ensureIntegrationConnectionIndexes(d, true);

    const indexes = await col.indexes();
    expect(indexes.some((i) => i.name === 'brand_1_tenantId_1_provider_1_userId_1')).toBe(false);
    expect(indexes.some((i) => i.name === 'brand_tenant_provider_user_email_unique')).toBe(true);

    // Connect first Gmail account
    await upsertOAuthConnection(d, {
      brand: 'bozsik',
      tenantId: 'default',
      provider: 'gmail',
      accessToken: 'tok1',
      refreshToken: 'ref1',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      connectedBy: 'user-1',
      userId: 'user-1',
      userEmail: 'first@example.com',
      providerAccountLabel: 'first@example.com',
    });

    // Connect SECOND distinct Gmail account in the SAME brand + tenant + userId
    await upsertOAuthConnection(d, {
      brand: 'bozsik',
      tenantId: 'default',
      provider: 'gmail',
      accessToken: 'tok2',
      refreshToken: 'ref2',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      connectedBy: 'user-1',
      userId: 'user-1',
      userEmail: 'Second@Example.com',
      providerAccountLabel: 'Second@Example.com',
    });

    // Reconnect second account (lowercase normalized) -> updates in place
    await upsertOAuthConnection(d, {
      brand: 'bozsik',
      tenantId: 'default',
      provider: 'gmail',
      accessToken: 'tok2-new',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      connectedBy: 'user-1',
      userId: 'user-1',
      userEmail: 'second@example.com',
      providerAccountLabel: 'second@example.com',
    });

    const docs = await col.find({ userId: 'user-1', provider: 'gmail' }).toArray();
    expect(docs).toHaveLength(2);
    expect(docs.map((x: any) => x.userEmail).sort()).toEqual(['first@example.com', 'second@example.com']);
  });
});
