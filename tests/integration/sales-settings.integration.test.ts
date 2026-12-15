import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';
import type { NextRequest } from 'next/server';

let mongod: MongoMemoryServer;
let GET: typeof import('../../app/api/sales-settings/[brand]/route').GET;
let PUT: typeof import('../../app/api/sales-settings/[brand]/route').PUT;

beforeAll(async () => {
  mongod = await startTestMongo();
  const mod = await import('../../app/api/sales-settings/[brand]/route');
  GET = mod.GET;
  PUT = mod.PUT;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

// Issue #226: these routes now require a credential; the legacy key
// stands in for the browser session the real page uses.
function req(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return buildApiRequest(url, init);
}

describe('GET /api/sales-settings/[brand]', () => {
  it('returns emptySalesSettings with source "default" on first visit', async () => {
    const res = await GET(
      req('/api/sales-settings/cogmap?tenantId=default'),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe('default');
    expect(body.settings.brand).toBe('sport-listing');
    expect(body.settings.products).toEqual([]);
  });
});

describe('PUT then GET /api/sales-settings/[brand] — real round trip', () => {
  // This closes the exact gap disclosed when the feature first shipped: the
  // sandbox had no MONGODB_URI, so the real Mongo upsert-then-read-back path
  // was never actually exercised, only unit-tested at the sanitizer level.
  it('persists a submitted settings document and reads it back correctly', async () => {
    const payload = {
      companyName: 'Integration Test Co',
      mainIndustry: 'Sports Tech',
      customerTypes: ['sports_clubs', 'federations'],
      products: [
        {
          id: 'p1',
          name: 'Cognitive Assessment',
          description: 'Player evaluation suite',
          whyTheyBuy: 'Improves squad selection',
          typicalBuyer: ['coach'],
          typicalBuyerOther: '',
          customerSize: ['medium'],
          pricingModels: ['per_user'],
          pricing: { perUserPrice: '25', perUserMinimum: 10 },
          revenuePredictability: 'predictable',
        },
      ],
      dealSize: { small: '1000', medium: 5000, large: 15000 },
    };

    const putRes = await PUT(
      req('/api/sales-settings/cogmap?tenantId=default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(putRes.status).toBe(200);
    const putBody = await putRes.json();
    expect(putBody.source).toBe('mongodb');
    // Sanitizer coerces numeric-string prices to real numbers on write.
    expect(putBody.settings.products[0].pricing.perUserPrice).toBe(25);
    expect(putBody.settings.dealSize.small).toBe(1000);

    const getRes = await GET(
      req('/api/sales-settings/cogmap?tenantId=default'),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.source).toBe('mongodb');
    expect(getBody.settings.companyName).toBe('Integration Test Co');
    expect(getBody.settings.products[0].name).toBe('Cognitive Assessment');
    expect(getBody.settings.products[0].pricing.perUserPrice).toBe(25);
    expect(getBody.settings.customerTypes).toEqual(['sports_clubs', 'federations']);
  });

  // Issue #101: a settings doc saved before `customerTypes`/`products` (or any
  // other field) existed in the schema was returned by GET completely
  // unsanitized — `settings.customerTypes` came back `undefined`, and
  // `app/salessettings/[client]/sales-settings-client.tsx`'s
  // `settings.customerTypes.includes('other')` crashed the whole page with no
  // error boundary. Seeded directly (bypassing PUT's own sanitizer entirely)
  // to simulate exactly that legacy-document shape, not a payload PUT would
  // ever have produced itself.
  it('sanitizes a legacy doc missing newer schema fields instead of returning them undefined', async () => {
    // A distinct tenantId keeps this doc isolated from the round-trip test
    // above, which already wrote a real (fully-sanitized) doc under
    // {brand: 'cogmap', tenantId: 'default'} — reusing that key would let
    // findOne() return either doc depending on Mongo's natural order.
    const clientPromise = (await import('../../lib/mongodb')).default;
    const client = await clientPromise;
    const db = client.db();
    await db.collection('company_settings').insertOne({
      brand: 'sport-listing',
      tenantId: 'legacy-doc-test',
      companyName: 'Legacy Doc Co',
      // customerTypes, products, dealSize, upsell, etc. deliberately absent —
      // exactly what a doc written before these fields existed looks like.
    } as any);

    const res = await GET(
      req('/api/sales-settings/cogmap?tenantId=legacy-doc-test'),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe('mongodb');
    expect(body.settings.companyName).toBe('Legacy Doc Co');
    expect(body.settings.customerTypes).toEqual([]);
    expect(body.settings.products).toEqual([]);
    expect(body.settings.dealSize).toEqual({});
    expect(body.settings.upsell).toEqual({ commonAdditionalProducts: '' });
  });

  it('does not require an x-api-key header (the 2.4.21 auth fix)', async () => {
    // No x-api-key header sent at all, matching exactly what the browser
    // Save button sends — this is the real regression this route already
    // shipped a fix for; guard against it silently coming back.
    const res = await PUT(
      req('/api/sales-settings/seyu?tenantId=default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyName: 'No Auth Header Co' }),
      }),
      { params: Promise.resolve({ brand: 'seyu' }) }
    );
    expect(res.status).toBe(200);
  });

  it('saves custom inboundFormSlug, blocks cross-brand collisions, and accepts submissions at /api/forms/<custom-slug>/submit (issue 369)', async () => {
    const saveSlug = await PUT(
      req('/api/sales-settings/cogmap?tenantId=default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyName: 'CogMap', inboundFormSlug: 'request-cogmap-demo' }),
      }),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(saveSlug.status).toBe(200);
    expect((await saveSlug.json()).settings.inboundFormSlug).toBe('request-cogmap-demo');

    // Another brand cannot claim the same form slug
    const duplicateAcrossBrand = await PUT(
      req('/api/sales-settings/seyu?tenantId=default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyName: 'Seyu', inboundFormSlug: 'request-cogmap-demo' }),
      }),
      { params: Promise.resolve({ brand: 'seyu' }) }
    );
    expect(duplicateAcrossBrand.status).toBe(409);

    // Cannot claim another workspace's canonical brand slug
    const reservedBrandSlug = await PUT(
      req('/api/sales-settings/cogmap?tenantId=default', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyName: 'CogMap', inboundFormSlug: 'seyu' }),
      }),
      { params: Promise.resolve({ brand: 'cogmap' }) }
    );
    expect(reservedBrandSlug.status).toBe(409);

    // Submitting to the custom slug creates a real lead in cogmap's collection
    const { POST: submitForm } = await import('../../app/api/forms/[brand]/submit/route');
    const submitRes = await submitForm(
      req('/api/forms/request-cogmap-demo/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entityName: 'Custom Slug United FC',
          contactName: 'Jordan Lee',
          contactEmail: 'jordan@customslugfc.example',
          country: 'GB',
        }),
      }),
      { params: Promise.resolve({ brand: 'request-cogmap-demo' }) }
    );
    expect(submitRes.status).toBe(201);
    const submitBody = await submitRes.json();
    expect(submitBody.submitted).toBe(true);
  });
});
