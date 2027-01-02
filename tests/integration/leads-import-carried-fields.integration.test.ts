import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

// Issue #436 — the lead import persists the input's deals[] and
// extraFields bag on the created lead, verbatim: a deal value in HUF
// with the sender's own note must read back exactly as sent (the in-app
// deal sanitizer would coerce the currency and drop the note), and a
// lead imported without either field keeps today's document shape.

let mongod: MongoMemoryServer;
let importPOST: typeof import('../../app/api/leads/import/route').POST;
let leadsGET: typeof import('../../app/api/leads/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  importPOST = (await import('../../app/api/leads/import/route')).POST;
  leadsGET = (await import('../../app/api/leads/route')).GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

function req(url: string, body?: unknown) {
  return buildApiRequest(url, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function getLead(entityName: string) {
  const res = await leadsGET(req('/api/leads?brand=seyu'));
  expect(res.status).toBe(200);
  const payload = await res.json();
  const leads = payload.leads || payload.data || [];
  return leads.find((l: any) => l.entity_name === entityName);
}

describe('leads import carried fields (issue #436)', () => {
  it('deals and extraFields arrive on the created lead and in the GET response, unchanged', async () => {
    const deals = [{ value: 4500000, currency: 'HUF', label: 'Webshop rebuild', note: 'per signed quote' }];
    const extraFields = { sourceSystem: 'business2027', opportunityId: 'DRV-01' };
    const res = await importPOST(req('/api/leads/import', {
      brand: 'seyu',
      leads: [{ entity_name: 'Carried Fields Kft', country: 'Hungary', contacts: [], deals, extraFields }],
    }));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(1);

    const lead = await getLead('Carried Fields Kft');
    expect(lead).toBeTruthy();
    // Every source field reads back unchanged; the deal also carries the
    // stable application identity the import assigned it (it arrived
    // without an id, and deal actions address deals by id).
    expect(lead.deals).toHaveLength(1);
    expect(lead.deals[0]).toMatchObject(deals[0]);
    expect(lead.deals[0].id).toMatch(/^deal_import_[a-f0-9]{16}$/);
    expect(lead.extraFields).toEqual(extraFields);
  });

  it('without input, the created lead keeps the previous shape', async () => {
    const res = await importPOST(req('/api/leads/import', {
      brand: 'seyu',
      leads: [{ entity_name: 'Plain Import Kft', country: 'Hungary', contacts: [] }],
    }));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(1);

    const lead = await getLead('Plain Import Kft');
    expect(lead).toBeTruthy();
    expect(lead.deals).toEqual([]);
    expect(lead.extraFields).toBeUndefined();
  });

  it('an update-policy re-import never overwrites stored deals with an empty list', async () => {
    const deals = [{ value: 900000, currency: 'HUF', label: 'Phase two' }];
    const first = await importPOST(req('/api/leads/import', {
      brand: 'seyu',
      leads: [{ entity_name: 'Update Guard Kft', country: 'Hungary', contacts: [], deals }],
    }));
    expect((await first.json()).created).toBe(1);

    const second = await importPOST(req('/api/leads/import', {
      brand: 'seyu',
      deduplicationPolicy: 'update',
      leads: [{ entity_name: 'Update Guard Kft', country: 'Hungary', contacts: [] }],
    }));
    expect(second.status).toBe(200);
    expect((await second.json()).updated).toBe(1);

    const lead = await getLead('Update Guard Kft');
    expect(lead.deals).toHaveLength(1);
    expect(lead.deals[0]).toMatchObject(deals[0]);
  });
});
