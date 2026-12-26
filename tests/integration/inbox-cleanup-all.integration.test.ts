import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

const requireSuperAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let POST: typeof import('../../app/api/admin/inbox-cleanup-all/route').POST;

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

function req(body: unknown) {
  return new NextRequest('http://localhost/api/admin/inbox-cleanup-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  mongod = await startTestMongo();
  POST = (await import('../../app/api/admin/inbox-cleanup-all/route')).POST;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  requireSuperAdminSessionMock.mockReset();
  requireSuperAdminSessionMock.mockResolvedValue({ sub: 'root', email: 'root@seyuselfies.com' });
  const d = await db();
  await d.collection('activityLog').deleteMany({});
});

describe('POST /api/admin/inbox-cleanup-all (issue 396)', () => {
  it('rejects a caller who is not a super admin', async () => {
    requireSuperAdminSessionMock.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }));
    expect((await POST(req({}))).status).toBe(403);
  });

  it('previews by default across workspaces with a per-mailbox breakdown, then deletes only unrelated synced mail', async () => {
    const d = await db();
    const { getBrandConfig } = await import('../../app/lib/brand');
    const seyu = await getBrandConfig('seyu' as any);
    await d.collection(seyu!.dbCollection).insertOne({
      entity_name: 'FC Example',
      url: 'https://fcexample.org',
      contacts: [{ name: 'Maria', email: 'maria@fcexample.org' }],
      contactEmails: ['maria@fcexample.org'],
    });

    const base = { tenantId: 'default', type: 'email-inbound', direction: 'inbound', createdAt: new Date() };
    await d.collection('activityLog').insertMany([
      { ...base, brand: 'seyu', externalId: 'a:1', source: 'gmail-sync', fromAddress: 'maria@fcexample.org', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, brand: 'seyu', externalId: 'a:2', source: 'gmail-sync', fromAddress: 'noreply@fcexample.org', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, brand: 'seyu', externalId: 'a:3', source: 'outlook-sync', fromAddress: 'news@vendor.com', toAddresses: ['other@seyuselfies.com'], userEmail: 'other@seyuselfies.com' },
      { ...base, brand: 'dvsc', externalId: 'a:4', source: 'gmail-sync', fromAddress: 'promo@shop.io', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, brand: 'dvsc', externalId: 'a:5', source: 'cadence', fromAddress: 'rep@seyuselfies.com', toAddresses: ['x@unknown.org'], type: 'email-outbound', direction: 'outbound' },
    ]);

    const dry = await (await POST(req({}))).json();
    expect(dry.dryRun).toBe(true);
    expect(dry.totals).toMatchObject({ scanned: 4, kept: 1, unrelated: 3, deleted: 0 });
    const seyuRes = dry.results.find((r: any) => r.brand === 'seyu');
    expect(seyuRes.mailboxes).toEqual(
      expect.arrayContaining([
        { mailbox: 'rep@seyuselfies.com', scanned: 2, unrelated: 1 },
        { mailbox: 'other@seyuselfies.com', scanned: 1, unrelated: 1 },
      ])
    );
    expect(await d.collection('activityLog').countDocuments({})).toBe(5);

    const real = await (await POST(req({ dryRun: false }))).json();
    expect(real.totals).toMatchObject({ unrelated: 3, deleted: 3 });
    const left = (await d.collection('activityLog').find({}).toArray()).map((r: any) => r.externalId).sort();
    expect(left).toEqual(['a:1', 'a:5']);
  });
});
