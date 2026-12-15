import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// requireSuperAdminSession does real SSO JWT verification against a live
// JWKS endpoint — a real signed token can't be fabricated in this sandbox
// (no private key), the same documented constraint as
// admin-session-auth.integration.test.ts. Mocked here (a clean dependency
// boundary, not a forged token) so this file can exercise the real create
// business logic — slug/alias validation and the uniqueness guard are the
// highest-risk part of issue #196 and deserve real DB-backed coverage, not
// just a 401 check, matching the precedent already established in
// duplicate-review-merge.integration.test.ts.
const requireSuperAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let GET: typeof import('../../app/api/admin/clients/route').GET;
let POST: typeof import('../../app/api/admin/clients/route').POST;
let PATCH: typeof import('../../app/api/admin/clients/[slug]/route').PATCH;
let DELETE: typeof import('../../app/api/admin/clients/[slug]/route').DELETE;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/admin/clients/route');
  GET = mod.GET;
  POST = mod.POST;
  const slugMod = await import('../../app/api/admin/clients/[slug]/route');
  PATCH = slugMod.PATCH;
  DELETE = slugMod.DELETE;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  requireSuperAdminSessionMock.mockReset();
  requireSuperAdminSessionMock.mockResolvedValue({ sub: 'test-admin', email: 'admin@test.example.com' });
  const clientPromise = (await import('../../lib/mongodb')).default;
  const client = await clientPromise;
  await client.db().collection('brands').deleteMany({});
});

function req(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(`http://localhost${url}`, init);
}

function postBody(body: Record<string, unknown>) {
  return req('/api/admin/clients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('auth gate', () => {
  it('GET rejects a request the session check itself rejects (401)', async () => {
    requireSuperAdminSessionMock.mockResolvedValueOnce(NextResponse.json({ error: 'Not authenticated' }, { status: 401 }));
    const res = await GET(req('/api/admin/clients'));
    expect(res.status).toBe(401);
  });

  it('POST rejects a request the session check itself rejects (403, non-super-admin)', async () => {
    requireSuperAdminSessionMock.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }));
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    expect(res.status).toBe(403);
  });
});

describe('GET /api/admin/clients — list', () => {
  it('returns the six fallback brands when the collection is empty', async () => {
    const res = await GET(req('/api/admin/clients'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.brands.map((b: any) => b.slug).sort()).toEqual(['dvsc', 'egm', 'racket-land', 'seyu', 'sport-listing', 'vegas']);
  });

  it('reflects a newly created brand', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const res = await GET(req('/api/admin/clients'));
    const body = await res.json();
    expect(body.brands.map((b: any) => b.slug)).toEqual(['testco']);
  });
});

describe('POST /api/admin/clients — validation', () => {
  it('rejects a missing/invalid slug', async () => {
    const res = await POST(postBody({ slug: '', label: 'TestCo', currency: 'USD' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/slug/i);
  });

  it('rejects a slug starting with a digit or containing invalid characters', async () => {
    const res1 = await POST(postBody({ slug: '1testco', label: 'TestCo', currency: 'USD' }));
    expect(res1.status).toBe(400);
    const res2 = await POST(postBody({ slug: 'test_co', label: 'TestCo', currency: 'USD' }));
    expect(res2.status).toBe(400);
  });

  it('rejects a missing label', async () => {
    const res = await POST(postBody({ slug: 'testco', label: '', currency: 'USD' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/label/i);
  });

  it('rejects an unrecognized currency', async () => {
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'GBP' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/currency/i);
  });
});

describe('POST /api/admin/clients — successful create', () => {
  it('creates a brand with sane derived defaults', async () => {
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.brand.slug).toBe('testco');
    expect(body.brand.dbCollection).toBe('testco_leads');
    expect(body.brand.apiPrefix).toBe('/api/leads');
    expect(body.brand.forecastModel).toBe('dealSizeBand');
    expect(body.brand.aliases).toEqual(['testco']);
    expect(body.brand.ownNameTerms).toEqual(['testco']);
    expect(body.brand.createdBy).toBe('admin@test.example.com');
  });

  it('never lets the client set apiPrefix directly — always /api/leads regardless of what is sent', async () => {
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD', apiPrefix: '/api/something-else' }));
    const body = await res.json();
    expect(body.brand.apiPrefix).toBe('/api/leads');
  });

  it('merges an explicit alias list with the slug itself', async () => {
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD', aliases: ['testcosales'] }));
    const body = await res.json();
    expect(body.brand.aliases.sort()).toEqual(['testco', 'testcosales']);
  });

  it('accepts an optional fromEmail and salesVocabulary', async () => {
    const res = await POST(postBody({
      slug: 'testco', label: 'TestCo', currency: 'EUR',
      fromEmail: 'Sales <sales@testco.example>',
      salesVocabulary: { customerTypes: ['sponsors'], buyerRoles: ['ceo'] },
    }));
    const body = await res.json();
    expect(body.brand.fromEmail).toBe('Sales <sales@testco.example>');
    expect(body.brand.salesVocabulary).toEqual({ customerTypes: ['sponsors'], buyerRoles: ['ceo'] });
  });
});

describe('POST /api/admin/clients — uniqueness', () => {
  it('rejects a duplicate slug with 409', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const res = await POST(postBody({ slug: 'testco', label: 'TestCo Two', currency: 'EUR' }));
    expect(res.status).toBe(409);
  });

  it('rejects an alias colliding with an existing brand\'s slug, with 409', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const res = await POST(postBody({ slug: 'other', label: 'Other', currency: 'USD', aliases: ['testco'] }));
    expect(res.status).toBe(409);
  });

  it('rejects an alias colliding with an existing brand\'s own alias, with 409', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD', aliases: ['testcosales'] }));
    const res = await POST(postBody({ slug: 'other', label: 'Other', currency: 'USD', aliases: ['testcosales'] }));
    expect(res.status).toBe(409);
  });
});

const slugCtx = (slug: string) => ({ params: Promise.resolve({ slug }) });
function patchBody(slug: string, body: Record<string, unknown>) {
  return PATCH(req(`/api/admin/clients/${slug}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), slugCtx(slug));
}
function del(slug: string) {
  return DELETE(req(`/api/admin/clients/${slug}`, { method: 'DELETE' }), slugCtx(slug));
}

describe('GET /api/admin/clients — persisted records (issue 363)', () => {
  it('flags the built-in list as not persisted and returns createdAt for stored clients', async () => {
    const empty = await (await GET(req('/api/admin/clients'))).json();
    expect(empty.persisted).toBe(false);

    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const body = await (await GET(req('/api/admin/clients'))).json();
    expect(body.persisted).toBe(true);
    expect(Number.isNaN(new Date(body.brands[0].createdAt).getTime())).toBe(false);
    expect(body.brands[0].createdBy).toBe('admin@test.example.com');
  });
});

describe('PATCH /api/admin/clients/[slug] — update (issue 363)', () => {
  it('rejects non-super-admin sessions', async () => {
    requireSuperAdminSessionMock.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }));
    const res = await patchBody('testco', { label: 'X' });
    expect(res.status).toBe(403);
  });

  it('404s for an unknown client', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const res = await patchBody('ghost', { label: 'X' });
    expect(res.status).toBe(404);
  });

  it('updates label/currency/aliases, keeps slug in aliases, and bumps updatedAt', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const res = await patchBody('testco', { label: 'TestCo Renamed', currency: 'EUR', aliases: ['testcosales'], fromEmail: 'Sales <s@testco.example>' });
    expect(res.status).toBe(200);
    const { brand } = await res.json();
    expect(brand.label).toBe('TestCo Renamed');
    expect(brand.currency).toBe('EUR');
    expect(brand.aliases.sort()).toEqual(['testco', 'testcosales']);
    expect(brand.dbCollection).toBe('testco_leads');
    expect(brand.fromEmail).toBe('Sales <s@testco.example>');

    const cleared = await (await patchBody('testco', { fromEmail: '' })).json();
    expect(cleared.brand.fromEmail).toBeUndefined();
  });

  it('rejects an empty label, bad currency, and an alias owned by another client', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    await POST(postBody({ slug: 'other', label: 'Other', currency: 'USD', aliases: ['othersales'] }));
    expect((await patchBody('testco', { label: ' ' })).status).toBe(400);
    expect((await patchBody('testco', { currency: 'GBP' })).status).toBe(400);
    expect((await patchBody('testco', { aliases: ['othersales'] })).status).toBe(409);
    expect((await patchBody('testco', { aliases: ['other'] })).status).toBe(409);
  });

  it('never changes slug or collection even if sent', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    const { brand } = await (await patchBody('testco', { slug: 'hijack', dbCollection: 'leads', label: 'Same' })).json();
    expect(brand.slug).toBe('testco');
    expect(brand.dbCollection).toBe('testco_leads');
  });

  it('renames slug cleanly via explicit newSlug while keeping dbCollection intact, retaining old slug alias, and cascading brand data (issue 370)', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    await POST(postBody({ slug: 'other', label: 'Other', currency: 'EUR', aliases: ['othersales'] }));

    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();
    await db.collection('testco_leads').deleteMany({});
    await db.collection('testco_leads').insertOne({ entity_name: 'Preserved Lead FC' });
    await db.collection('sso_user_access').deleteMany({});
    await db.collection('sso_user_access').insertOne({
      ssoUserId: 'u-rename',
      email: 'rep@testco.example',
      orgAccess: { testco: 'admin' },
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    // Reject collision with another brand's alias
    expect((await patchBody('testco', { newSlug: 'othersales' })).status).toBe(409);
    // Reject malformed newSlug
    expect((await patchBody('testco', { newSlug: 'x' })).status).toBe(400);

    const renameRes = await patchBody('testco', {
      newSlug: 'testco-global',
      label: 'TestCo Global',
      dbCollection: 'hijack_leads',
    });
    expect(renameRes.status).toBe(200);
    const renameBody = await renameRes.json();
    expect(renameBody.renamedFrom).toBe('testco');
    expect(renameBody.brand.slug).toBe('testco-global');
    expect(renameBody.brand.label).toBe('TestCo Global');
    // dbCollection stays strictly immutable so existing leads remain attached
    expect(renameBody.brand.dbCollection).toBe('testco_leads');
    expect(renameBody.brand.aliases).toContain('testco-global');
    expect(renameBody.brand.aliases).toContain('testco');

    const { resolveBrand } = await import('../../app/lib/brand');
    expect(await resolveBrand('testco-global')).toBe('testco-global');
    expect(await resolveBrand('testco')).toBe('testco-global');

    const migratedSettings = await db.collection('company_settings').findOne({ brand: 'testco-global' });
    expect(migratedSettings).toBeTruthy();

    const migratedPrompts = await db.collection('prompts').find({ brand: 'testco-global', tenantId: 'testco-global' }).toArray();
    expect(migratedPrompts).toHaveLength(2);

    const migratedUser = await db.collection('sso_user_access').findOne({ ssoUserId: 'u-rename' });
    expect(migratedUser?.orgAccess?.['testco-global']).toBe('admin');
    expect(migratedUser?.orgAccess?.testco).toBeUndefined();

    expect(await db.collection('testco_leads').countDocuments({})).toBe(1);
    await db.collection('testco_leads').deleteMany({});
  });
});

describe('DELETE /api/admin/clients/[slug] — guarded delete (issue 363)', () => {
  it('rejects non-super-admin sessions', async () => {
    requireSuperAdminSessionMock.mockResolvedValueOnce(NextResponse.json({ error: 'Not authenticated' }, { status: 401 }));
    expect((await del('testco')).status).toBe(401);
  });

  it('refuses to delete the last remaining client', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    expect((await del('testco')).status).toBe(409);
  });

  it('refuses to delete a client that still has leads, then deletes once empty', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    await POST(postBody({ slug: 'other', label: 'Other', currency: 'USD' }));
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();
    await db.collection('testco_leads').insertOne({ entity_name: 'Acme FC' });

    const blocked = await del('testco');
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error).toMatch(/leads/i);

    await db.collection('testco_leads').deleteMany({});
    expect((await del('testco')).status).toBe(200);
    const body = await (await GET(req('/api/admin/clients'))).json();
    expect(body.brands.map((b: any) => b.slug)).toEqual(['other']);
  });

  it('404s for an unknown client', async () => {
    await POST(postBody({ slug: 'testco', label: 'TestCo', currency: 'USD' }));
    expect((await del('ghost')).status).toBe(404);
  });
});

describe('workspace bootstrap and built-in sync (issue 368)', () => {
  it('bootstraps company_settings, sso_user_access admin role, and starter prompts on POST /api/admin/clients', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();
    await db.collection('company_settings').deleteMany({});
    await db.collection('prompts').deleteMany({});
    await db.collection('sso_user_access').deleteMany({});
    await db.collection('sso_user_access').insertOne({
      ssoUserId: 'admin-sub',
      email: 'admin@test.example.com',
      orgAccess: {},
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    const res = await POST(postBody({ slug: 'newclient', label: 'New Client', currency: 'EUR' }));
    expect(res.status).toBe(201);

    const settings = await db.collection('company_settings').findOne({ brand: 'newclient', tenantId: 'default' });
    expect(settings?.companyName).toBe('New Client');
    expect(settings?.revenueTarget?.currency).toBe('EUR');

    const userAccess = await db.collection('sso_user_access').findOne({ ssoUserId: 'admin-sub' });
    expect(userAccess?.orgAccess?.newclient).toBe('admin');

    const prompts = await db.collection('prompts').find({ brand: 'newclient', tenantId: 'newclient' }).toArray();
    expect(prompts.map((p) => p.type).sort()).toEqual(['discovery', 'enrichment']);
  });

  it('idempotently seeds missing built-in clients via POST /api/admin/clients/sync-builtin', async () => {
    const { POST: syncPOST } = await import('../../app/api/admin/clients/sync-builtin/route');
    await POST(postBody({ slug: 'customco', label: 'CustomCo', currency: 'USD' }));

    const syncRes = await syncPOST(req('/api/admin/clients/sync-builtin', { method: 'POST' }));
    expect(syncRes.status).toBe(200);
    const body = await syncRes.json();
    expect(body.ok).toBe(true);
    expect(body.seededSlugs.sort()).toEqual(['dvsc', 'egm', 'racket-land', 'seyu', 'sport-listing', 'vegas']);
    expect(body.brands.map((b: any) => b.slug)).toContain('customco');
    expect(body.brands.map((b: any) => b.slug)).toContain('egm');
  });
});
