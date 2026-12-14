import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

const requireSuperAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let DELETE: typeof import('../../app/api/admin/users/[userId]/route').DELETE;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/admin/users/[userId]/route');
  DELETE = mod.DELETE;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  process.env.SSO_SUPER_ADMIN_EMAILS = 'owner@test.example.com';
  requireSuperAdminSessionMock.mockReset();
  requireSuperAdminSessionMock.mockResolvedValue({
    sub: 'owner-sub',
    email: 'owner@test.example.com',
  });
  const clientPromise = (await import('../../lib/mongodb')).default;
  const db = (await clientPromise).db();
  for (const c of [
    'sso_user_access',
    'teams',
    'company_settings',
    'integration_connections',
    'gmailSyncCursors',
    'leads',
  ]) {
    await db.collection(c).deleteMany({});
  }
});

describe('DELETE /api/admin/users/[userId] — real MongoDB cleanup (issue 371)', () => {
  it('removes user from sso_user_access, pulls from teams & company_settings, deletes personal integrations, and unassigns leads', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();

    await db.collection('sso_user_access').insertMany([
      {
        ssoUserId: 'owner-sub',
        email: 'owner@test.example.com',
        orgAccess: {},
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        ssoUserId: 'rep-del',
        email: 'departed.rep@test.example.com',
        orgAccess: { cogmap: 'user' },
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ]);

    await db.collection('teams').insertOne({
      brand: 'cogmap',
      name: 'Alpha Squad',
      memberIds: ['rep-del', 'owner-sub'],
      managerIds: ['rep-del'],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    await db.collection('company_settings').insertOne({
      brand: 'cogmap',
      tenantId: 'default',
      assignedUserIds: ['rep-del', 'owner-sub'],
      defaultDealOwnerEmail: 'Departed.Rep@test.example.com',
    });

    await db.collection('integration_connections').insertMany([
      { id: 'conn-personal', brand: 'cogmap', provider: 'gmail', userId: 'rep-del', scopeType: 'user' },
      { id: 'conn-workspace', brand: 'cogmap', provider: 'pipedrive', scopeType: 'brand' },
    ]);
    await db.collection('gmailSyncCursors').insertOne({ connectionId: 'conn-personal', brand: 'cogmap' });
    await db.collection('leads').insertOne({ entity_name: 'Assigned Club FC', assignedTo: 'rep-del' });

    // Self-delete is blocked (409)
    const selfRes = await DELETE(
      new NextRequest('http://localhost/api/admin/users/owner-sub', { method: 'DELETE' }),
      { params: Promise.resolve({ userId: 'owner-sub' }) }
    );
    expect(selfRes.status).toBe(409);

    // Deleting rep-del succeeds and cleans up every reference in real MongoDB
    const res = await DELETE(
      new NextRequest('http://localhost/api/admin/users/rep-del', { method: 'DELETE' }),
      { params: Promise.resolve({ userId: 'rep-del' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.summary).toEqual({
      teamsUpdated: 1,
      integrationsRemoved: 1,
      leadsUnassigned: 1,
    });

    expect(await db.collection('sso_user_access').findOne({ ssoUserId: 'rep-del' })).toBeNull();
    const team = await db.collection('teams').findOne({ name: 'Alpha Squad' });
    expect(team?.memberIds).toEqual(['owner-sub']);
    expect(team?.managerIds).toEqual([]);

    const settings = await db.collection('company_settings').findOne({ brand: 'cogmap' });
    expect(settings?.assignedUserIds).toEqual(['owner-sub']);
    expect(settings?.defaultDealOwnerEmail).toBe('');

    expect(await db.collection('integration_connections').countDocuments({})).toBe(1);
    expect(await db.collection('gmailSyncCursors').countDocuments({})).toBe(0);

    const lead = await db.collection('leads').findOne({ entity_name: 'Assigned Club FC' });
    expect(lead?.assignedTo).toBeUndefined();
  });
});
