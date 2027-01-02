import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';
import type { NextRequest } from 'next/server';

// Issue #433 — lastContactAt and externalPriority travel as Lead fields:
// the import writes the same values its notes provenance block states,
// PATCH can replace them through the same validators, and the lead list
// can be ordered by last contact without a missing date breaking the sort.

let mongod: MongoMemoryServer;
let importPOST: typeof import('../../app/api/leads/import/route').POST;
let GET: typeof import('../../app/api/leads/route').GET;
let PATCH: typeof import('../../app/api/leads/route').PATCH;

beforeAll(async () => {
  mongod = await startTestMongo();
  importPOST = (await import('../../app/api/leads/import/route')).POST;
  const leadsRoute = await import('../../app/api/leads/route');
  GET = leadsRoute.GET;
  PATCH = leadsRoute.PATCH;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

function req(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return buildApiRequest(url, init);
}

async function getLead(entityName: string) {
  const res = await GET(req('/api/leads?brand=cogmap&limit=5000'));
  expect(res.status).toBe(200);
  const body = await res.json();
  return body.leads.find((lead: any) => lead.entity_name === entityName);
}

async function seedLead(entityName: string, overrides: Record<string, unknown> = {}) {
  const clientPromise = (await import('../../lib/mongodb')).default;
  const client = await clientPromise;
  const db = client.db();
  const result = await db.collection('leads').insertOne({
    entity_name: entityName,
    fingerprint: `external-fields-${entityName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    tenantId: 'default',
    kanbanColumn: 'DISCOVERED',
    contacts: [],
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  });
  return result.insertedId.toString();
}

describe('POST /api/leads/import — carried external fields (issue #433)', () => {
  it('stores fields that match the notes provenance block', async () => {
    const notes = [
      'Business2027 provenance',
      'Last contact: 2026-12-22',
      'External priority: 82 (business2027-v1; coverage 0.85)',
    ].join('\n');
    const res = await importPOST(req('/api/leads/import?brand=cogmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brand: 'cogmap',
        leads: [{
          entity_name: 'External Fields Kft',
          url: 'https://external-fields.example.com',
          country: 'HU',
          contacts: [{ name: 'Field Contact', email: 'field@external-fields.example.com' }],
          notes,
          lastContactAt: '2026-12-22',
          externalPriority: { score: 82, model: 'business2027-v1', coverage: 0.85 },
        }],
      }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.created).toBe(1);

    const lead = await getLead('External Fields Kft');
    const notesDate = lead.notes.match(/Last contact: (\d{4}-\d{2}-\d{2})/)?.[1];
    const notesPriority = lead.notes.match(/External priority: (\d+) \(([^;]+); coverage ([0-9.]+)\)/);
    expect(lead.lastContactAt).toBe(`${notesDate}T00:00:00.000Z`);
    expect(lead.externalPriority).toEqual({
      score: Number(notesPriority?.[1]),
      model: notesPriority?.[2],
      coverage: Number(notesPriority?.[3]),
    });
  });

  it('does not store malformed carried fields', async () => {
    const res = await importPOST(req('/api/leads/import?brand=cogmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        brand: 'cogmap',
        leads: [{
          entity_name: 'Malformed Fields Kft',
          url: 'https://malformed-fields.example.com',
          country: 'HU',
          contacts: [{ name: 'Malformed Contact', email: 'malformed@malformed-fields.example.com' }],
          lastContactAt: 'not a date',
          externalPriority: { score: 82, coverage: 0.85 },
        }],
      }),
    }));
    expect(res.status).toBe(200);
    const lead = await getLead('Malformed Fields Kft');
    expect(lead.lastContactAt).toBeUndefined();
    expect(lead.externalPriority).toBeUndefined();
  });
});

describe('PATCH /api/leads — carried external fields (issue #433)', () => {
  it('replaces valid values and leaves stored values untouched for malformed ones', async () => {
    const id = await seedLead('Patch Fields Kft', {
      lastContactAt: '2026-12-01T00:00:00.000Z',
      externalPriority: { score: 40, model: 'business2027-v1', coverage: 0.5 },
    });

    const valid = await PATCH(req(`/api/leads?brand=cogmap&tenantId=default&id=${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        action: 'MODIFY',
        lastContactAt: '2026-12-28',
        externalPriority: { score: 91, model: 'business2027-v2', coverage: 0.9 },
      }),
    }));
    expect(valid.status).toBe(200);
    let lead = await getLead('Patch Fields Kft');
    expect(lead.lastContactAt).toBe('2026-12-28T00:00:00.000Z');
    expect(lead.externalPriority).toEqual({ score: 91, model: 'business2027-v2', coverage: 0.9 });

    const malformed = await PATCH(req(`/api/leads?brand=cogmap&tenantId=default&id=${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        action: 'MODIFY',
        lastContactAt: 'not a date',
        externalPriority: { score: 'high', model: 'business2027-v2', coverage: 0.9 },
      }),
    }));
    expect(malformed.status).toBe(200);
    lead = await getLead('Patch Fields Kft');
    expect(lead.lastContactAt).toBe('2026-12-28T00:00:00.000Z');
    expect(lead.externalPriority).toEqual({ score: 91, model: 'business2027-v2', coverage: 0.9 });
  });
});

describe('GET /api/leads?sortBy=lastContactAt (issue #433)', () => {
  it('orders dated leads in both directions and keeps a dateless lead last', async () => {
    await seedLead('Sort Older Kft', { lastContactAt: '2026-12-01T00:00:00.000Z' });
    await seedLead('Sort Newer Kft', { lastContactAt: '2026-12-22T00:00:00.000Z' });
    await seedLead('Sort Dateless Kft', {});

    const names = async (dir: string) => {
      const res = await GET(req(`/api/leads?brand=cogmap&sortBy=lastContactAt&sortDir=${dir}&limit=5000`));
      expect(res.status).toBe(200);
      const body = await res.json();
      return body.leads
        .map((lead: any) => lead.entity_name)
        .filter((name: string) => name.startsWith('Sort '));
    };

    expect(await names('desc')).toEqual(['Sort Newer Kft', 'Sort Older Kft', 'Sort Dateless Kft']);
    expect(await names('asc')).toEqual(['Sort Older Kft', 'Sort Newer Kft', 'Sort Dateless Kft']);
  });

  it('paginates the fully ordered list, so a dateless lead never lands on an early page', async () => {
    const tag = 'd3-sort-page';
    await seedLead('Page Older Kft', { tags: [tag], lastContactAt: '2026-12-01T00:00:00.000Z' });
    await seedLead('Page Newer Kft', { tags: [tag], lastContactAt: '2026-12-22T00:00:00.000Z' });
    await seedLead('Page Dateless Kft', { tags: [tag] });

    const page = async (dir: string, pageNumber: number) => {
      const res = await GET(req(`/api/leads?brand=cogmap&tags=${tag}&sortBy=lastContactAt&sortDir=${dir}&limit=1&page=${pageNumber}`));
      expect(res.status).toBe(200);
      const body = await res.json();
      return { names: body.leads.map((lead: any) => lead.entity_name), hasMore: body.hasMore };
    };

    expect(await page('asc', 1)).toEqual({ names: ['Page Older Kft'], hasMore: true });
    expect(await page('asc', 2)).toEqual({ names: ['Page Newer Kft'], hasMore: true });
    expect(await page('asc', 3)).toEqual({ names: ['Page Dateless Kft'], hasMore: false });
    expect(await page('desc', 1)).toEqual({ names: ['Page Newer Kft'], hasMore: true });
  });

  it('keeps the requested order on a light list without exposing the sort field', async () => {
    const res = await GET(req('/api/leads?brand=cogmap&tags=d3-sort-page&sortBy=lastContactAt&sortDir=asc&fields=entity_name&limit=5000'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.leads.map((lead: any) => lead.entity_name)).toEqual(['Page Older Kft', 'Page Newer Kft', 'Page Dateless Kft']);
    for (const lead of body.leads) {
      expect(Object.keys(lead).sort()).toEqual(['_id', 'entity_name']);
    }
  });
});
