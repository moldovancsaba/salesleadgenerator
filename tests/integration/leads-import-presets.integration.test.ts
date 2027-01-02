import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';

// Issue #434 — the business2027 import preset: leads imported with it
// carry source `business2027_import` and the automatic `business2027`
// tag, and the response tallies outcomes per `b2027-opp:` tag. Imports
// with any other preset behave exactly as before: generic
// `crm_import_<preset>` source, no extra tag, no tally in the response.

let mongod: MongoMemoryServer;
let importPOST: typeof import('../../app/api/leads/import/route').POST;

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

beforeAll(async () => {
  mongod = await startTestMongo();
  importPOST = (await import('../../app/api/leads/import/route')).POST;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

function importReq(body: unknown) {
  return buildApiRequest('/api/leads/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function findLead(entityName: string) {
  const database = await db();
  return database.collection('seyu_leads').findOne({ entity_name: entityName });
}

describe('leads import presets (issue #434)', () => {
  it('the default preset keeps its generic source and tags, and the response has no tally', async () => {
    const res = await importPOST(importReq({
      brand: 'seyu',
      leads: [{ entity_name: 'Sheets Import Kft', country: 'Hungary', contacts: [], tags: ['b2027-opp:EM-1'] }],
    }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.created).toBe(1);
    expect(payload.byOpportunity).toBeUndefined();

    const doc = await findLead('Sheets Import Kft');
    expect(doc).not.toBeNull();
    expect(doc!.source).toBe('crm_import_google_sheets');
    expect(doc!.tags).toEqual(expect.arrayContaining(['crm-import', 'source:google_sheets', 'b2027-opp:EM-1']));
    expect(doc!.tags).not.toContain('business2027');
  });

  it('the business2027 preset stamps its own source and tag, and tallies per opportunity', async () => {
    const res = await importPOST(importReq({
      brand: 'seyu',
      preset: 'business2027',
      leads: [
        { entity_name: 'Zmb One Kft', country: 'Hungary', contacts: [], tags: ['b2027-opp:EM2-099'] },
        { entity_name: 'Zmb Two Kft', country: 'Hungary', contacts: [], tags: ['b2027-opp:EM2-099'] },
        { entity_name: 'Zmb Three Kft', country: 'Hungary', contacts: [], tags: ['b2027-opp:WA-10'] },
        { entity_name: 'Zmb Untagged Kft', country: 'Hungary', contacts: [] },
        { country: 'Hungary', contacts: [], tags: ['b2027-opp:EM2-100'] },
      ],
    }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.total).toBe(5);
    expect(payload.created).toBe(4);
    expect(payload.errors).toHaveLength(1);
    expect(payload.byOpportunity).toEqual({
      'EM2-099': { created: 2, updated: 0, skipped: 0, errors: 0 },
      'WA-10': { created: 1, updated: 0, skipped: 0, errors: 0 },
      '(none)': { created: 1, updated: 0, skipped: 0, errors: 0 },
      'EM2-100': { created: 0, updated: 0, skipped: 0, errors: 1 },
    });

    for (const name of ['Zmb One Kft', 'Zmb Two Kft', 'Zmb Three Kft', 'Zmb Untagged Kft']) {
      const doc = await findLead(name);
      expect(doc).not.toBeNull();
      expect(doc!.source).toBe('business2027_import');
      expect(doc!.tags).toEqual(expect.arrayContaining(['business2027', 'source:business2027', 'crm-import']));
    }
  });

  it('a business2027 re-import with the update policy restamps the source and merges the tag', async () => {
    const res = await importPOST(importReq({
      brand: 'seyu',
      preset: 'business2027',
      deduplicationPolicy: 'update',
      leads: [{ entity_name: 'Sheets Import Kft', country: 'Hungary', contacts: [], tags: ['b2027-opp:EM-1'] }],
    }));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.updated).toBe(1);
    expect(payload.byOpportunity).toEqual({
      'EM-1': { created: 0, updated: 1, skipped: 0, errors: 0 },
    });

    const doc = await findLead('Sheets Import Kft');
    expect(doc!.source).toBe('business2027_import');
    expect(doc!.tags).toContain('business2027');
  });
});
