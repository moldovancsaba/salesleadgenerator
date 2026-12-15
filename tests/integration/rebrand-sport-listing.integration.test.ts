import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from '../integration/helpers/mongo-test-server';
import { buildApiRequest } from '../integration/helpers/api-request';

let mongod: MongoMemoryServer;
let POST: typeof import('../../app/api/admin/rebrand-sport-listing/route').POST;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/admin/rebrand-sport-listing/route');
  POST = mod.POST;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  const clientPromise = (await import('../../lib/mongodb')).default;
  const db = (await clientPromise).db();
  for (const coll of ['brands', 'company_settings', 'prompts', 'outreach_templates', 'sso_user_access', 'leads']) {
    await db.collection(coll).deleteMany({});
  }
});

describe('POST /api/admin/rebrand-sport-listing (issue 373)', () => {
  it('migrates cogmap to sport-listing idempotently across brands, company_settings, prompts, templates, and sso_user_access while preserving leads', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();

    await db.collection('brands').insertMany([
      {
        slug: 'cogmap',
        label: 'Sport Listing',
        dbCollection: 'leads',
        apiPrefix: '/api/leads',
        currency: 'USD',
        aliases: ['cogmap', 'cogmapsales'],
        ownNameTerms: ['cogmap'],
        forecastModel: 'dealSizeBand',
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        slug: 'seyu',
        label: 'Seyu',
        dbCollection: 'seyu_leads',
        apiPrefix: '/api/leads',
        currency: 'EUR',
        aliases: ['seyu', 'seyusales'],
        ownNameTerms: ['seyu'],
        forecastModel: 'custom',
        createdAt: '2026-12-01T00:00:00.000Z',
        createdBy: 'owner@example.com',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ]);

    await db.collection('leads').insertOne({ entity_name: 'Premier Academy FC' });
    await db.collection('company_settings').insertOne({
      brand: 'cogmap',
      tenantId: 'default',
      companyName: 'CogMap',
      inboundFormSlug: 'cogmap',
      notes: 'CogMap sales team notes',
    });
    await db.collection('prompts').insertOne({
      brand: 'cogmap',
      tenantId: 'cogmap',
      type: 'discovery',
      content: 'Find clubs for CogMap',
    });
    await db.collection('outreach_templates').insertOne({
      brand: 'cogmap',
      name: 'CogMap Intro',
      subject: 'Hello from CogMap',
      body: 'CogMap helps clubs grow.',
    });
    await db.collection('sso_user_access').insertOne({
      ssoUserId: 'u-1',
      email: 'rep@example.com',
      orgAccess: { cogmap: 'admin', seyu: 'user' },
    });

    const res1 = await POST(buildApiRequest('/api/admin/rebrand-sport-listing', { method: 'POST' }));
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.ok).toBe(true);
    expect(body1.migratedFromCogmap).toBe(true);
    expect(body1.companyNameUpdated).toBe(true);
    expect(body1.updatedTemplates).toBe(1);
    expect(body1.updatedPrompts).toBe(1);

    const brandDoc = await db.collection('brands').findOne({ slug: 'sport-listing' });
    expect(brandDoc?.label).toBe('Sport Listing');
    expect(brandDoc?.dbCollection).toBe('leads');
    expect(brandDoc?.aliases).toContain('sport-listing');
    expect(brandDoc?.aliases).toContain('cogmap');
    expect(await db.collection('brands').findOne({ slug: 'cogmap' })).toBeNull();

    const settingsDoc = await db.collection('company_settings').findOne({ brand: 'sport-listing' });
    expect(settingsDoc?.companyName).toBe('Sport Listing');
    expect(settingsDoc?.inboundFormSlug).toBe('');
    expect(settingsDoc?.notes).toBe('Sport Listing sales team notes');

    const promptDoc = await db.collection('prompts').findOne({ brand: 'sport-listing', tenantId: 'sport-listing' });
    expect(promptDoc?.content).toBe('Find clubs for Sport Listing');

    const tplDoc = await db.collection('outreach_templates').findOne({ brand: 'sport-listing' });
    expect(tplDoc?.name).toBe('Sport Listing Intro');
    expect(tplDoc?.body).toBe('Sport Listing helps clubs grow.');

    const ssoDoc = await db.collection('sso_user_access').findOne({ ssoUserId: 'u-1' });
    expect(ssoDoc?.orgAccess).toEqual({ 'sport-listing': 'admin', seyu: 'user' });
    expect(await db.collection('leads').countDocuments({})).toBe(1);

    // Repeat call is cleanly idempotent
    const res2 = await POST(buildApiRequest('/api/admin/rebrand-sport-listing', { method: 'POST' }));
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.ok).toBe(true);
    expect(body2.migratedFromCogmap).toBe(false);
  });
});
