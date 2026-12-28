import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

const requireSuperAdminSessionMock = vi.fn();
vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

let mongod: MongoMemoryServer;
let openclawAlignPOST: typeof import('../../app/api/admin/openclaw-align/route').POST;
let boardsGET: typeof import('../../app/api/boards/route').GET;
let leadsGET: typeof import('../../app/api/leads/route').GET;

beforeAll(async () => {
  process.env.CRON_SECRET = 'test-cron-secret-openclaw-align';
  mongod = await startTestMongo();
  openclawAlignPOST = (await import('../../app/api/admin/openclaw-align/route')).POST;
  boardsGET = (await import('../../app/api/boards/route')).GET;
  leadsGET = (await import('../../app/api/leads/route')).GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(() => {
  requireSuperAdminSessionMock.mockReset();
  requireSuperAdminSessionMock.mockResolvedValue(
    NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  );
});

describe('POST /api/admin/openclaw-align (issue 374)', () => {
  it('rejects unauthenticated requests and rejects x-api-key callers (preserving issue 210 key-minting boundary)', async () => {
    const noAuth = await openclawAlignPOST(
      new NextRequest('http://localhost/api/admin/openclaw-align', { method: 'POST' })
    );
    expect(noAuth.status).toBe(401);

    const apiKeyReq = buildApiRequest('/api/admin/openclaw-align', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mintKeysFor: ['dvsc'] }),
    });
    const viaApiKey = await openclawAlignPOST(apiKeyReq);
    expect(viaApiKey.status).toBe(401);
  });

  it('aligns live BrandRecord OpenClaw flags across workspaces and mints working scoped read-write keys via CRON_SECRET', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();

    await db.collection('brands').deleteMany({});
    await db.collection('brands').insertMany([
      {
        slug: 'sport-listing',
        label: 'Sport Listing',
        dbCollection: 'leads',
        apiPrefix: '/api/leads',
        currency: 'USD',
        aliases: ['sport-listing', 'cogmap'],
        ownNameTerms: ['sport-listing'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        slug: 'racket-land',
        label: 'Racket.land',
        dbCollection: 'padel_africa_leads',
        apiPrefix: '/api/leads',
        currency: 'EUR',
        aliases: ['racket-land'],
        ownNameTerms: ['racket.land'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        slug: 'vegas',
        label: 'Vegas',
        dbCollection: 'vegas_leads',
        apiPrefix: '/api/leads',
        currency: 'EUR',
        aliases: ['vegas'],
        ownNameTerms: ['vegas'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        slug: 'dvsc',
        label: 'DVSC',
        dbCollection: 'dvsc_leads',
        apiPrefix: '/api/leads',
        currency: 'EUR',
        aliases: ['dvsc'],
        ownNameTerms: ['dvsc'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-10-29T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-10-29T00:00:00.000Z',
        needsLeadGeneration: true,
        needsEnrichment: true,
      },
      {
        slug: 'bozsik',
        label: 'bozsik',
        dbCollection: 'bozsik_leads',
        apiPrefix: '/api/leads',
        currency: 'EUR',
        aliases: ['bozsik'],
        ownNameTerms: ['bozsik'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-12-14T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-14T00:00:00.000Z',
      },
    ]);

    const res = await openclawAlignPOST(
      new NextRequest('http://localhost/api/admin/openclaw-align', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-cron-secret-openclaw-align',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ mintKeysFor: ['bozsik', 'racket-land'] }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.updatedBrands).toEqual(
      expect.arrayContaining(['sport-listing', 'racket-land', 'vegas', 'bozsik'])
    );
    expect(body.mintedKeys.bozsik.rawKey).toMatch(/^slg_/);
    expect(body.mintedKeys['racket-land'].rawKey).toMatch(/^slg_/);

    // Verify GET /api/boards reflects aligned flags and accepts the minted scoped key
    const boardsRes = await boardsGET(
      new NextRequest('http://localhost/api/boards', {
        headers: { 'x-api-key': body.mintedKeys.bozsik.rawKey },
      })
    );
    expect(boardsRes.status).toBe(200);
    const boardsData = await boardsRes.json();
    const bySlug = Object.fromEntries(boardsData.boards.map((b: any) => [b.brand, b]));

    expect(bySlug['sport-listing'].needsLeadGeneration).toBe(true);
    expect(bySlug['sport-listing'].needsEnrichment).toBe(true);
    expect(bySlug.bozsik.needsLeadGeneration).toBe(true);
    expect(bySlug.bozsik.needsEnrichment).toBe(true);

    const alignedBozsikBrand = await db.collection('brands').findOne({ slug: 'bozsik' });
    expect(alignedBozsikBrand?.salesVocabulary?.customerTypes).toEqual(
      expect.arrayContaining(['sports_clubs', 'federations', 'schools', 'academies', 'event_organisers'])
    );
    expect(bySlug['racket-land'].connectedManagementService).toBe('racket-land');
    expect(bySlug['racket-land'].needsLeadGeneration).toBe(false);
    expect(bySlug['racket-land'].needsEnrichment).toBe(true);
    expect(bySlug.vegas.needsLeadGeneration).toBe(false);
    expect(bySlug.vegas.needsEnrichment).toBe(false);
    expect(bySlug.dvsc.needsLeadGeneration).toBe(false);
    expect(bySlug.dvsc.needsEnrichment).toBe(false);

    // Verify minted bozsik key accesses bozsik leads (200) and is rejected on vegas (403)
    const bozsikLeadsRes = await leadsGET(
      new NextRequest('http://localhost/api/leads?brand=bozsik&limit=1', {
        headers: { 'x-api-key': body.mintedKeys.bozsik.rawKey },
      })
    );
    expect(bozsikLeadsRes.status).toBe(200);

    const wrongBrandRes = await leadsGET(
      new NextRequest('http://localhost/api/leads?brand=vegas&limit=1', {
        headers: { 'x-api-key': body.mintedKeys.bozsik.rawKey },
      })
    );
    expect(wrongBrandRes.status).toBe(403);
  });
});
