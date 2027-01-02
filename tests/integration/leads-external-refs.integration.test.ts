import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { NextRequest } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

// Issue #431 — externalRefs round trip: an imported lead carries its
// Business2027 identifiers as structured data and can be found again by
// exactly one of them via GET /api/leads?externalRef=<system>:<id>.

let mongod: MongoMemoryServer;
let importPOST: typeof import('../../app/api/leads/import/route').POST;
let leadsGET: typeof import('../../app/api/leads/route').GET;
let leadsPOST: typeof import('../../app/api/leads/route').POST;
let leadsPATCH: typeof import('../../app/api/leads/route').PATCH;

beforeAll(async () => {
  mongod = await startTestMongo();
  importPOST = (await import('../../app/api/leads/import/route')).POST;
  const leadsRoute = await import('../../app/api/leads/route');
  leadsGET = leadsRoute.GET;
  leadsPOST = leadsRoute.POST;
  leadsPATCH = leadsRoute.PATCH;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

function req(url: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  return buildApiRequest(url, init);
}

const jsonPost = (body: unknown) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

describe('externalRefs (issue #431)', () => {
  it('import persists externalRefs and the lead is findable by one exact ref', async () => {
    const res = await importPOST(req('/api/leads/import', jsonPost({
      brand: 'seyu',
      leads: [{
        entity_name: 'Ref Carrier Kft',
        country: 'Hungary',
        contacts: [],
        externalRefs: [
          { system: 'business2027', externalId: 'EM-900' },
          { system: 'business2027', externalId: 'c-900' },
        ],
      }, {
        entity_name: 'No Ref Kft',
        country: 'Hungary',
        contacts: [],
      }],
    })));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(2);

    const found = await leadsGET(req('/api/leads?brand=seyu&externalRef=business2027:EM-900'));
    expect(found.status).toBe(200);
    const payload = await found.json();
    const leads = payload.leads || payload.data || [];
    expect(leads).toHaveLength(1);
    expect(leads[0].entity_name).toBe('Ref Carrier Kft');
    expect(leads[0].externalRefs).toEqual([
      { system: 'business2027', externalId: 'EM-900' },
      { system: 'business2027', externalId: 'c-900' },
    ]);
  });

  it('a ref nobody carries returns an empty list, and a malformed parameter is a 400', async () => {
    const none = await leadsGET(req('/api/leads?brand=seyu&externalRef=business2027:EM-404'));
    expect(none.status).toBe(200);
    const payload = await none.json();
    expect(payload.leads || payload.data || []).toHaveLength(0);

    const bad = await leadsGET(req('/api/leads?brand=seyu&externalRef=nocolon'));
    expect(bad.status).toBe(400);
  });

  it('POST /api/leads persists externalRefs on the insert document', async () => {
    const res = await leadsPOST(req('/api/leads?brand=seyu', jsonPost({
      entity_name: 'Posted Ref Kft',
      country: 'Hungary',
      contacts: [{ name: 'Ref Person', email: 'ref@posted.example.com' }],
      externalRefs: [{ system: 'business2027', externalId: 'EM-901' }],
    })));
    expect(res.status).toBe(201);

    const found = await leadsGET(req('/api/leads?brand=seyu&externalRef=business2027:EM-901'));
    expect(found.status).toBe(200);
    const leads = (await found.json()).leads || [];
    expect(leads).toHaveLength(1);
    expect(leads[0].entity_name).toBe('Posted Ref Kft');
  });

  it('PATCH /api/leads action MODIFY persists externalRefs, and a MODIFY without them keeps them', async () => {
    const clientPromise = (await import('../../lib/mongodb')).default;
    const client = await clientPromise;
    const db = client.db();
    const seeded = await db.collection('seyu_leads').insertOne({
      entity_name: 'Modify Ref Kft',
      tenantId: 'default',
      kanbanColumn: 'DISCOVERED',
      ice: { impact: 5, confidence: 5, ease: 5 },
      contacts: [],
      fingerprint: 'modify-ref-fingerprint',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const id = seeded.insertedId.toString();

    const patch = (body: Record<string, unknown>) => leadsPATCH(req(`/api/leads?brand=seyu&tenantId=default&id=${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...body }),
    }));

    const setRes = await patch({ action: 'MODIFY', externalRefs: [{ system: 'business2027', externalId: 'EM-902' }] });
    expect(setRes.status).toBe(200);
    expect((await setRes.json()).lead.externalRefs).toEqual([{ system: 'business2027', externalId: 'EM-902' }]);

    const keepRes = await patch({ action: 'MODIFY', notes: 'unrelated edit' });
    expect(keepRes.status).toBe(200);
    expect((await keepRes.json()).lead.externalRefs).toEqual([{ system: 'business2027', externalId: 'EM-902' }]);
  });

  it('an externalRef lookup returns every carrier, even under one shared fingerprint', async () => {
    const lead = {
      entity_name: 'Twin Ref Kft',
      url: 'https://twin-ref.example.com',
      country: 'Hungary',
      contacts: [],
      externalRefs: [{ system: 'business2027', externalId: 'EM-903' }],
    };
    const res = await importPOST(req('/api/leads/import', jsonPost({
      brand: 'seyu',
      deduplicationPolicy: 'create_all',
      leads: [lead, lead],
    })));
    expect(res.status).toBe(200);
    expect((await res.json()).created).toBe(2);

    const found = await leadsGET(req('/api/leads?brand=seyu&externalRef=business2027:EM-903'));
    expect(found.status).toBe(200);
    const payload = await found.json();
    // Both duplicates stay visible — the collision is the signal, so the
    // fingerprint folding must not collapse them into one.
    expect(payload.leads || []).toHaveLength(2);
    expect(payload.total).toBe(2);
  });

  it('the light list can project externalRefs via fields=', async () => {
    const res = await leadsGET(req('/api/leads?brand=seyu&externalRef=business2027:c-900&fields=entity_name,externalRefs'));
    expect(res.status).toBe(200);
    const payload = await res.json();
    const leads = payload.leads || payload.data || [];
    expect(leads).toHaveLength(1);
    expect(leads[0].externalRefs).toEqual([
      { system: 'business2027', externalId: 'EM-900' },
      { system: 'business2027', externalId: 'c-900' },
    ]);
  });
});
