import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

let mongod: MongoMemoryServer;
let seedSeyuPOST: typeof import('../../app/api/admin/seed-seyu-sales-settings/route').POST;
let settingsGET: typeof import('../../app/api/sales-settings/[brand]/route').GET;
let productsGET: typeof import('../../app/api/products/[brand]/route').GET;
let battlecardsGET: typeof import('../../app/api/battlecards/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  seedSeyuPOST = (await import('../../app/api/admin/seed-seyu-sales-settings/route')).POST;
  settingsGET = (await import('../../app/api/sales-settings/[brand]/route')).GET;
  productsGET = (await import('../../app/api/products/[brand]/route')).GET;
  battlecardsGET = (await import('../../app/api/battlecards/route')).GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

describe('POST /api/admin/seed-seyu-sales-settings — real Mongo round trip (issue 375)', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const unauthReq = new NextRequest('http://localhost/api/admin/seed-seyu-sales-settings', {
      method: 'POST',
    });
    const res = await seedSeyuPOST(unauthReq);
    expect(res.status).toBe(401);
  });

  it('upgrades Seyu sales settings, syncs 5 EUR catalog products, retires legacy SelfieCAM row, updates brands/prompts/battlecards, and preserves operator fields idempotently', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const db = (await clientPromise).db();

    await db.collection('brands').insertOne({
      slug: 'seyu',
      label: 'Seyu',
      dbCollection: 'seyu_leads',
      apiPrefix: '/api/leads',
      currency: 'EUR',
      aliases: ['seyu', 'seyusales'],
      ownNameTerms: ['seyu', 'fan selfie'],
      forecastModel: 'custom',
      salesVocabulary: {
        customerTypes: ['sports_clubs', 'federations', 'schools', 'academies', 'event_organisers'],
        buyerRoles: [],
      },
      createdAt: '2026-11-01T00:00:00.000Z',
      createdBy: 'owner@example.com',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });

    await db.collection('company_settings').insertOne({
      brand: 'seyu',
      tenantId: 'default',
      companyName: 'Seyu Solutions Ltd',
      contactPerson: 'Team Lead Example',
      assignedUserIds: ['user-rep-1', 'user-rep-2'],
      defaultDealOwnerEmail: 'rep1@example.com',
      website: 'https://seyuselfies.com/en/',
      mainIndustry: 'Sport',
      customerTypes: ['sponsors', 'brands', 'event_organisers', 'sports_clubs', 'federations'],
      products: [
        {
          id: 'product-0-legacy',
          name: 'SelfieCAM and digital fan engagement tools',
          description: 'Legacy single row',
          pricingModels: ['custom_quotation'],
          pricing: { customQuotationTypicalValue: 10000 },
        },
      ],
      salesCycle: '6_12_months',
    });

    await db.collection('products').insertOne({
      id: 'prod-legacy-selfiecam',
      brand: 'seyu',
      tenantId: 'default',
      name: 'SelfieCAM and digital fan engagement tools',
      description: 'Legacy catalog item',
      unitPrice: 10000,
      currency: 'EUR',
      pricingModel: 'custom_quotation',
      active: true,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    });

    const firstRes = await seedSeyuPOST(
      buildApiRequest('/api/admin/seed-seyu-sales-settings', { method: 'POST' })
    );
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.json();
    expect(firstBody.ok).toBe(true);
    expect(firstBody.brandUpdated).toBe(true);
    expect(firstBody.preservedAssignedUsersCount).toBe(2);
    expect(firstBody.preservedContactPerson).toBe(true);
    expect(firstBody.catalogSync.created).toBe(5);
    expect(firstBody.catalogSync.deactivatedLegacy).toBe(1);
    expect(firstBody.battlecardsSeeded).toBe(3);

    // Verify GET /api/sales-settings/seyu
    const settingsRes = await settingsGET(
      buildApiRequest('/api/sales-settings/seyu?tenantId=default'),
      { params: Promise.resolve({ brand: 'seyu' }) }
    );
    expect(settingsRes.status).toBe(200);
    const settingsData = await settingsRes.json();
    expect(settingsData.settings.mainIndustry).toBe('Professional Sports & Live Events');
    expect(settingsData.settings.contactPerson).toBe('Team Lead Example');
    expect(settingsData.settings.assignedUserIds).toEqual(['user-rep-1', 'user-rep-2']);
    expect(settingsData.settings.defaultDealOwnerEmail).toBe('rep1@example.com');
    expect(settingsData.settings.products).toHaveLength(5);
    expect(settingsData.settings.products[0].name).toBe('Fan Engagement & Sponsorship Activation');

    // Verify GET /api/products/seyu (5 active EUR products + retired legacy SelfieCAM marked active: false)
    const productsRes = await productsGET(
      buildApiRequest('/api/products/seyu'),
      { params: Promise.resolve({ brand: 'seyu' }) }
    );
    expect(productsRes.status).toBe(200);
    const productsData = await productsRes.json();
    const activeProducts = productsData.products.filter((p: any) => p.active);
    expect(activeProducts).toHaveLength(5);
    expect(activeProducts.map((p: any) => p.name)).not.toContain(
      'SelfieCAM and digital fan engagement tools'
    );
    const retiredProduct = productsData.products.find(
      (p: any) => p.name === 'SelfieCAM and digital fan engagement tools'
    );
    expect(retiredProduct?.active).toBe(false);

    // Verify brands record vocabulary narrowed & flags enabled
    const brandDoc = await db.collection('brands').findOne({ slug: 'seyu' });
    expect(brandDoc?.salesVocabulary).toEqual({
      customerTypes: ['sports_clubs', 'federations', 'event_organisers'],
      buyerRoles: [],
    });
    expect(brandDoc?.needsLeadGeneration).toBe(true);
    expect(brandDoc?.needsEnrichment).toBe(true);

    // Verify battlecards & prompts
    const bcRes = await battlecardsGET(buildApiRequest('/api/battlecards?brand=seyu'));
    expect(bcRes.status).toBe(200);
    const bcData = await bcRes.json();
    expect(bcData.battlecards).toHaveLength(3);

    const promptDocs = await db.collection('prompts').find({ brand: 'seyu' }).toArray();
    expect(promptDocs.length).toBe(4);

    // Second run is strictly idempotent
    const secondRes = await seedSeyuPOST(
      buildApiRequest('/api/admin/seed-seyu-sales-settings', { method: 'POST' })
    );
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody.battlecardsSeeded).toBe(0);
    expect(secondBody.catalogSync.created).toBe(0);
    expect(secondBody.catalogSync.updated).toBe(5);
  });
});
