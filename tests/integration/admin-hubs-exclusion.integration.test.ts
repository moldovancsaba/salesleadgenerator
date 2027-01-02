import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue #432 — the admin hubs API refuses a hub that names a hub-excluded
// client (its own config carries hubExcluded) as home or member, and
// accepts the same hub without it. requireSuperAdminSession is mocked at
// the same dependency boundary as admin-clients.integration.test.ts.

const requireSuperAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let PUT: typeof import('../../app/api/admin/hubs/route').PUT;
let GET: typeof import('../../app/api/admin/hubs/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/admin/hubs/route');
  PUT = mod.PUT;
  GET = mod.GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  requireSuperAdminSessionMock.mockReset();
  requireSuperAdminSessionMock.mockResolvedValue({ sub: 'test-admin', email: 'admin@test.example.com' });
  const clientPromise = (await import('../../lib/mongodb')).default;
  const client = await clientPromise;
  const db = client.db();
  await db.collection('brands').deleteMany({});
  await db.collection('hubs').deleteMany({});
  await db.collection('brands').insertMany([
    { slug: 'home-one', label: 'Home One', dbCollection: 'home_one_leads', aliases: [], ownNameTerms: [], currency: 'EUR', forecastModel: 'standard' },
    { slug: 'member-one', label: 'Member One', dbCollection: 'member_one_leads', aliases: [], ownNameTerms: [], currency: 'EUR', forecastModel: 'standard' },
    { slug: 'zmb', label: 'ZMB', dbCollection: 'zmb_leads', aliases: [], ownNameTerms: [], currency: 'EUR', forecastModel: 'standard', hubExcluded: true },
  ]);
});

function putHub(body: Record<string, unknown>) {
  return PUT(new NextRequest('http://localhost/api/admin/hubs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

const hubBody = (homeBrand: string, members: string[]) => ({
  slug: 'sport', name: 'Sport hub', industry: 'sport', homeBrand,
  members: members.map((brand) => ({ brand })), sharedTerms: [],
});

describe('admin hubs hub-exclusion (issue #432)', () => {
  it('rejects a hub with the excluded client as a member', async () => {
    const res = await putHub(hubBody('home-one', ['member-one', 'zmb']));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('zmb');
  });

  it('rejects a hub with the excluded client as home', async () => {
    const res = await putHub(hubBody('zmb', ['member-one']));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('zmb');
  });

  it('accepts the same hub without the excluded client, and GET marks the client hubExcluded', async () => {
    const res = await putHub(hubBody('home-one', ['member-one']));
    expect(res.status).toBe(200);

    const get = await GET(new NextRequest('http://localhost/api/admin/hubs'));
    expect(get.status).toBe(200);
    const payload = await get.json();
    const zmb = (payload.clients || []).find((c: any) => c.slug === 'zmb');
    expect(zmb?.hubExcluded).toBe(true);
    const home = (payload.clients || []).find((c: any) => c.slug === 'home-one');
    expect(home?.hubExcluded).toBeUndefined();
  });
});
