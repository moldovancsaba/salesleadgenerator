import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// requireBrandAdminSession verifies a real SSO JWT, which cannot be minted in
// this sandbox; mocked at that boundary (same precedent as
// admin-clients.integration.test.ts) so the cleanup logic runs against a real DB.
const requireBrandAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireBrandAdminSession: (...args: any[]) => requireBrandAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let POST: typeof import('../../app/api/admin/inbox-cleanup/route').POST;

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

function req(body: unknown) {
  return new NextRequest('http://localhost/api/admin/inbox-cleanup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  mongod = await startTestMongo();
  POST = (await import('../../app/api/admin/inbox-cleanup/route')).POST;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  requireBrandAdminSessionMock.mockReset();
  requireBrandAdminSessionMock.mockResolvedValue({ sub: 'admin-1', email: 'admin@seyuselfies.com' });
  const d = await db();
  await d.collection('activityLog').deleteMany({});
  await d.collection('seyu_leads').deleteMany({});
  await d.collection('leads').deleteMany({});
  await d.collection('outreach_logs').deleteMany({});
});

describe('POST /api/admin/inbox-cleanup (issue 394)', () => {
  it('rejects a caller without workspace-admin rights', async () => {
    requireBrandAdminSessionMock.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }));
    const res = await POST(req({ brand: 'seyu' }));
    expect(res.status).toBe(403);
  });

  it('dry-run reports unrelated synced mail; a real run deletes only that', async () => {
    const d = await db();
    const { getBrandConfig } = await import('../../app/lib/brand');
    const config = await getBrandConfig('seyu' as any);
    const leads = d.collection(config!.dbCollection);
    await leads.insertOne({
      entity_name: 'FC Example',
      url: 'https://www.fcexample.org',
      contacts: [{ name: 'Maria', email: 'maria@fcexample.org' }],
      contactEmails: ['maria@fcexample.org'],
    });

    const base = { brand: 'seyu', tenantId: 'default', type: 'email-inbound', direction: 'inbound', createdAt: new Date() };
    await d.collection('activityLog').insertMany([
      { ...base, externalId: 'g:1', source: 'gmail-sync', fromAddress: 'maria@fcexample.org', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, externalId: 'g:2', source: 'gmail-sync', fromAddress: 'ceo@fcexample.org', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, externalId: 'g:3', source: 'gmail-sync', fromAddress: 'news@vendor.com', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, externalId: 'o:4', source: 'outlook-sync', fromAddress: 'friend@gmail.com', toAddresses: ['rep@seyuselfies.com'], userEmail: 'rep@seyuselfies.com' },
      { ...base, externalId: 'g:5', source: 'gmail-sync', fromAddress: 'someone@other.io', toAddresses: ['rep@seyuselfies.com'], leadId: 'lead-linked', userEmail: 'rep@seyuselfies.com' },
      { ...base, externalId: 'c:6', source: 'cadence', fromAddress: 'rep@seyuselfies.com', toAddresses: ['nobody@unknown.org'], type: 'email-outbound', direction: 'outbound' },
    ]);

    const dry = await (await POST(req({ brand: 'seyu' }))).json();
    expect(dry).toMatchObject({ ok: true, dryRun: true, scanned: 5, kept: 3, unrelated: 2, deleted: 0 });
    expect(await d.collection('activityLog').countDocuments({})).toBe(6);

    const real = await (await POST(req({ brand: 'seyu', dryRun: false }))).json();
    expect(real).toMatchObject({ dryRun: false, unrelated: 2, deleted: 2 });

    const left = (await d.collection('activityLog').find({}).toArray()).map((r: any) => r.externalId).sort();
    expect(left).toEqual(['c:6', 'g:1', 'g:2', 'g:5']);
  });
});
