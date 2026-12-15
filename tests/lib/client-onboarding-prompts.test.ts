import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockCollections = new Map<string, any[]>();

function getMockCollection(name: string) {
  if (!mockCollections.has(name)) {
    mockCollections.set(name, []);
  }
  const rows = mockCollections.get(name)!;
  return {
    createIndex: vi.fn().mockResolvedValue('ok'),
    find: vi.fn((query: Record<string, any> = {}) => ({
      toArray: vi.fn(async () => {
        if (Object.keys(query).length === 0) return [...rows];
        return rows.filter((r) =>
          Object.entries(query).every(([k, v]) => r[k] === v)
        );
      }),
    })),
    findOne: vi.fn(async (query: Record<string, any>) => {
      return (
        rows.find((r) =>
          Object.entries(query).every(([k, v]) => r[k] === v)
        ) || null
      );
    }),
    insertOne: vi.fn(async (doc: any) => {
      rows.push({ ...doc });
      return { insertedId: doc.slug || 'id' };
    }),
    updateOne: vi.fn(async (filter: Record<string, any>, update: any, opts?: { upsert?: boolean }) => {
      const existing = rows.find((r) =>
        Object.entries(filter).every(([k, v]) => r[k] === v)
      );
      if (existing) {
        if (update.$set) Object.assign(existing, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
      }
      if (opts?.upsert) {
        const created = {
          ...filter,
          ...(update.$setOnInsert || {}),
          ...(update.$set || {}),
        };
        rows.push(created);
        return { matchedCount: 0, upsertedCount: 1 };
      }
      return { matchedCount: 0, modifiedCount: 0 };
    }),
    updateMany: vi.fn(async (filter: any, update: any) => {
      let modified = 0;
      for (const row of rows) {
        const orList = filter.$or as Array<Record<string, any>> | undefined;
        const matches = orList
          ? orList.some((clause) =>
              Object.entries(clause).every(([k, v]) =>
                Array.isArray(row[k]) ? row[k].includes(v) : row[k] === v
              )
            )
          : true;
        if (matches && update.$set) {
          for (const [key, val] of Object.entries(update.$set)) {
            if (key.startsWith('orgAccess.')) {
              const slug = key.slice('orgAccess.'.length);
              row.orgAccess = { ...(row.orgAccess || {}), [slug]: val };
            } else {
              row[key] = val;
            }
          }
          modified++;
        }
      }
      return { modifiedCount: modified };
    }),
  };
}

const mockDb = {
  collection: vi.fn((name: string) => getMockCollection(name)),
};

vi.mock('@/lib/mongodb', () => ({
  default: Promise.resolve({ db: () => mockDb }),
  isMongoConfigured: () => true,
}));

vi.mock('@/lib/session', () => ({
  requireBrandAdminSession: vi.fn().mockResolvedValue({
    sub: 'admin-1',
    email: 'owner@example.com',
  }),
}));

vi.mock('@/lib/sso-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sso-access')>();
  return {
    ...actual,
    isSuperAdminEmail: () => true,
  };
});

vi.mock('@/app/lib/brand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/lib/brand')>();
  return {
    ...actual,
    resolveBrand: vi.fn(async (b: string) => b || 'cogmap'),
  };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    mkdirSync: vi.fn(() => {
      const err: any = new Error('EROFS: read-only file system');
      err.code = 'EROFS';
      throw err;
    }),
    writeFileSync: vi.fn(() => {
      const err: any = new Error('EROFS: read-only file system');
      err.code = 'EROFS';
      throw err;
    }),
  };
});

import {
  bootstrapNewClientWorkspace,
  syncBuiltinClientsToRegistry,
} from '@/lib/client-onboarding';

describe('client onboarding & serverless prompt persistence (issue 368)', () => {
  const prevMongoUri = process.env.MONGODB_URI;

  beforeEach(() => {
    mockCollections.clear();
    process.env.MONGODB_URI = 'mongodb://localhost:27017/test';
  });

  afterEach(() => {
    process.env.MONGODB_URI = prevMongoUri;
  });

  it('provisions company_settings, creator admin orgAccess, and starter prompts without overwriting customized records', async () => {
    mockCollections.set('sso_user_access', [
      { ssoUserId: 'u1', email: 'owner@example.com', orgAccess: { cogmap: 'admin' } },
    ]);

    await bootstrapNewClientWorkspace(mockDb as any, {
      slug: 'acme-sports',
      label: 'Acme Sports',
      currency: 'EUR',
      creatorEmail: 'owner@example.com',
      now: '2026-12-13T16:00:00.000Z',
    });

    const settings = mockCollections.get('company_settings') || [];
    expect(settings).toHaveLength(1);
    expect(settings[0].brand).toBe('acme-sports');
    expect(settings[0].companyName).toBe('Acme Sports');
    expect(settings[0].revenueTarget.currency).toBe('EUR');

    const sso = mockCollections.get('sso_user_access') || [];
    expect(sso[0].orgAccess['acme-sports']).toBe('admin');

    const prompts = mockCollections.get('prompts') || [];
    expect(prompts).toHaveLength(2);
    expect(prompts.map((p) => p.type).sort()).toEqual(['discovery', 'enrichment']);
  });

  it('syncs missing built-in workspaces and backfills missing createdAt timestamps idempotently', async () => {
    mockCollections.set('brands', [
      {
        slug: 'sport-listing',
        label: 'Sport Listing Custom',
        dbCollection: 'leads',
        apiPrefix: '/api/leads',
        currency: 'USD',
        aliases: ['sport-listing', 'cogmap', 'cogmapsales'],
        ownNameTerms: ['sport listing'],
        forecastModel: 'dealSizeBand',
        // createdAt intentionally missing to test legacy backfill
      },
    ]);

    const res = await syncBuiltinClientsToRegistry(
      mockDb as any,
      'owner@example.com',
      '2026-12-13T16:05:00.000Z'
    );

    expect(res.backfilledTimestamps).toBe(1);
    expect(res.skippedSlugs).toContain('sport-listing');
    expect(res.seededSlugs).toContain('egm');

    const brands = mockCollections.get('brands') || [];
    const sportListing = brands.find((b) => b.slug === 'sport-listing');
    expect(sportListing.label).toBe('Sport Listing Custom');
    expect(sportListing.createdAt).toBe('2026-12-13T16:05:00.000Z');
  });

  it('succeeds on PUT /api/prompts when MongoDB succeeds even if serverless disk throws EROFS, and returns 200 default on GET', async () => {
    const promptsRoute = await import('@/app/api/prompts/route');

    const getEmpty = await promptsRoute.GET(
      new NextRequest('http://localhost/api/prompts?brand=newco&tenantId=newco&type=discovery')
    );
    expect(getEmpty.status).toBe(200);
    const emptyBody = await getEmpty.json();
    expect(emptyBody.prompt).toBe('');
    expect(emptyBody.source).toBe('default');

    const putRes = await promptsRoute.PUT(
      new NextRequest('http://localhost/api/prompts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'newco',
          tenantId: 'newco',
          type: 'discovery',
          content: '# Updated Prompt',
        }),
      })
    );
    expect(putRes.status).toBe(200);
    const putBody = await putRes.json();
    expect(putBody.ok).toBe(true);
    expect(putBody.source).toBe('mongodb');
  });
});
