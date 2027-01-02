import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';
import type { NextRequest } from 'next/server';

// Issue #438 (D9) — tenant-resolution consistency between the lead
// import's write side and every read side, checked end to end.
//
// The write side (app/api/leads/import/route.ts) stamps each lead with
// `body.tenantId || getTenantId(request) || 'default'`. The read sides
// resolve the tenant only through lib/tenant.ts's getTenantId (query
// parameter, 'default' when absent) plus tenantFilter: the API list, and
// the sales board, which always asks for tenantId=default
// (app/sales/[brand]/sales-page-client.tsx). API keys — legacy or scoped
// — are brand-scoped and carry no tenant, so machine and session reads
// resolve the tenant identically; only the credential differs.
//
// The zmb brand does not exist yet, so the check runs on the cogmap
// fallback brand, exactly as issue #438's dependency note allows. The
// brand does not participate in tenant resolution (the collection is
// per-brand, the tenant filter is applied inside it), so the result
// carries over to zmb unchanged.

let mongod: MongoMemoryServer;
let importPOST: typeof import('../../app/api/leads/import/route').POST;
let GET: typeof import('../../app/api/leads/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  importPOST = (await import('../../app/api/leads/import/route')).POST;
  GET = (await import('../../app/api/leads/route')).GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

function req(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return buildApiRequest(url, init);
}

async function importLeads(body: Record<string, unknown>, query = '') {
  const res = await importPOST(req(`/api/leads/import?brand=cogmap${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ brand: 'cogmap', ...body }),
  }));
  expect(res.status).toBe(200);
  return res.json();
}

function leadInput(entityName: string) {
  const slug = entityName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  return {
    entity_name: entityName,
    url: `https://${slug}.example.com`,
    country: 'HU',
    contacts: [{ name: 'Tenant Contact', email: `tenant@${slug}.example.com` }],
  };
}

async function storedLead(entityName: string) {
  const clientPromise = (await import('../../lib/mongodb')).default;
  const client = await clientPromise;
  const db = client.db();
  return db.collection('leads').findOne({ entity_name: entityName });
}

async function listNames(query: string) {
  const res = await GET(req(`/api/leads?brand=cogmap${query}`));
  expect(res.status).toBe(200);
  const body = await res.json();
  return body.leads.map((lead: any) => lead.entity_name) as string[];
}

describe('import write / read tenant consistency (issue #438)', () => {
  it('the move-in shape (explicit tenantId default) is stored as default and read back on every default read path', async () => {
    // The prepared Business2027 move-in package sends exactly this shape:
    // brand + tenantId 'default' + the google_sheets preset.
    const result = await importLeads({
      tenantId: 'default',
      preset: 'google_sheets',
      deduplicationPolicy: 'skip',
      leads: [leadInput('Tenant Move-In Kft')],
    });
    expect(result.created).toBe(1);

    const stored = await storedLead('Tenant Move-In Kft');
    expect(stored?.tenantId).toBe('default');

    // API read without a tenant parameter (getTenantId's own default).
    expect(await listNames('')).toContain('Tenant Move-In Kft');
    // The sales board's exact read: tenantId=default.
    expect(await listNames('&tenantId=default')).toContain('Tenant Move-In Kft');
    // The board's cursor-paginated follow-up reads share the same filter.
    const cursor = `${new Date(stored!.createdAt).getTime() + 1000}|${stored!._id.toString()}`;
    expect(await listNames(`&tenantId=default&cursor=${encodeURIComponent(cursor)}`)).toContain('Tenant Move-In Kft');
  });

  it('an import with no tenant anywhere lands in default and is visible on the default read paths', async () => {
    const result = await importLeads({ leads: [leadInput('Tenant Untagged Kft')] });
    expect(result.created).toBe(1);
    expect((await storedLead('Tenant Untagged Kft'))?.tenantId).toBe('default');
    expect(await listNames('')).toContain('Tenant Untagged Kft');
    expect(await listNames('&tenantId=default')).toContain('Tenant Untagged Kft');
  });

  it('a non-default import tenant is stored verbatim and reads back only under that same tenant', async () => {
    const result = await importLeads({ tenantId: 'd9-other-tenant', leads: [leadInput('Tenant Other Kft')] });
    expect(result.created).toBe(1);
    expect((await storedLead('Tenant Other Kft'))?.tenantId).toBe('d9-other-tenant');

    expect(await listNames('&tenantId=d9-other-tenant')).toContain('Tenant Other Kft');
    // Tenant separation is exact: the board's default read does not see
    // it. Board visibility therefore requires the import to run under
    // tenantId 'default' (or none) — the condition the move-in package
    // already meets.
    expect(await listNames('&tenantId=default')).not.toContain('Tenant Other Kft');
    expect(await listNames('')).not.toContain('Tenant Other Kft');
  });
});
