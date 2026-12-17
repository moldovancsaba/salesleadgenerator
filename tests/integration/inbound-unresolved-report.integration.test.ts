import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';
import { buildApiRequest } from './helpers/api-request';
import { NextRequest } from 'next/server';

let mongod: MongoMemoryServer;
let reportGET: typeof import('../../app/api/admin/inbound-unresolved/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  reportGET = (await import('../../app/api/admin/inbound-unresolved/route')).GET;
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  const client = await clientPromise;
  return client.db();
}

const COLLECTIONS = ['activityLog', 'leads', 'padel_africa_leads', 'outreach_logs'];

async function snapshot() {
  const database = await db();
  const out: Record<string, string> = {};
  for (const name of COLLECTIONS) {
    out[name] = JSON.stringify(await database.collection(name).find({}).sort({ _id: 1 }).toArray());
  }
  out.indexes = JSON.stringify(await database.collection('leads').indexes());
  return out;
}

function unresolvedRow(fields: Record<string, unknown>) {
  return {
    leadId: null, tenantId: 'default', brand: 'unresolved', type: 'email-inbound', direction: 'inbound',
    ccAddresses: [], source: 'inbound-webhook', ...fields,
  };
}

describe('GET /api/admin/inbound-unresolved (issue 380)', () => {
  let replyLeadId = '';

  it('401s without a valid x-api-key', async () => {
    const res = await reportGET(new NextRequest('http://localhost/api/admin/inbound-unresolved'));
    expect(res.status).toBe(401);
  });

  it('400s on a since value that is not a date', async () => {
    const res = await reportGET(buildApiRequest('/api/admin/inbound-unresolved?since=yesterday'));
    expect(res.status).toBe(400);
  });

  it('reports an empty result when nothing is stored as unresolved', async () => {
    const res = await reportGET(buildApiRequest('/api/admin/inbound-unresolved'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ since: null, total: 0, examined: 0, truncated: false, resolvable: 0, notResolvable: 0, byBrand: {}, stored: [] });
  });

  it('attributes stored rows through brand aliases and links single-lead replies', async () => {
    const database = await db();
    const replyLead = await database.collection('leads').insertOne({
      entity_name: 'Reply Club', brand: 'sport-listing', tenantId: 'default',
      contactEmails: ['reply@club.example'],
      activeCadence: { cadenceId: 'c1', currentStepIndex: 1 },
    });
    replyLeadId = replyLead.insertedId.toString();
    await database.collection('leads').insertMany([
      { entity_name: 'Shared A', brand: 'sport-listing', tenantId: 'default', contactEmails: ['agency@shared.example'] },
      { entity_name: 'Shared B', brand: 'sport-listing', tenantId: 'default', contactEmails: ['agency@shared.example'] },
      { entity_name: 'Bcc Club', brand: 'sport-listing', tenantId: 'default', contactEmails: ['bcc-target@club.example'] },
    ]);
    await database.collection('padel_africa_leads').insertOne({
      entity_name: 'Padel Venue', brand: 'racket-land', tenantId: 'default', contactEmails: ['owner@venue.example'],
    });

    await database.collection('activityLog').insertMany([
      // Two replies from one lead contact to the address used before the rename.
      unresolvedRow({ fromAddress: 'Reply Person <Reply@Club.example>', toAddresses: ['cogmap@haho.ai'], createdAt: new Date('2026-12-15T10:00:00Z') }),
      unresolvedRow({ fromAddress: 'reply@club.example', toAddresses: ['cogmap@haho.ai'], createdAt: new Date('2026-12-16T09:00:00Z') }),
      // A sender who is a contact on two leads: counted, linked to neither.
      unresolvedRow({ fromAddress: 'agency@shared.example', toAddresses: ['cogmap@leads.haho.ai'], createdAt: new Date('2026-12-16T11:00:00Z') }),
      // A sender nobody knows.
      unresolvedRow({ fromAddress: 'stranger@nowhere.example', toAddresses: ['cogmap@haho.ai'], createdAt: new Date('2026-12-16T12:00:00Z') }),
      // The other renamed brand, reached through Cc.
      unresolvedRow({ fromAddress: 'owner@venue.example', toAddresses: ['rep@agency.example'], ccAddresses: ['padel-africa@haho.ai'], createdAt: new Date('2026-12-01T08:00:00Z') }),
      // No stored recipient belongs to a brand: a rep's send captured through Bcc.
      unresolvedRow({ fromAddress: 'rep@agency.example', toAddresses: ['bcc-target@club.example'], createdAt: new Date('2026-12-16T13:00:00Z') }),
      // No stored recipient belongs to a brand and nobody is a lead contact.
      unresolvedRow({ fromAddress: 'spam@nowhere.example', toAddresses: ['random@haho.ai'], createdAt: new Date('2026-12-17T07:00:00Z') }),
      // Not counted: resolved at the time, or written by another source.
      { ...unresolvedRow({ fromAddress: 'reply@club.example', toAddresses: ['sport-listing@haho.ai'], createdAt: new Date('2026-12-17T08:00:00Z') }), brand: 'sport-listing' },
      { ...unresolvedRow({ fromAddress: 'reply@club.example', toAddresses: ['cogmap@haho.ai'], createdAt: new Date('2026-12-17T08:00:00Z') }), source: 'gmail-sync' },
    ]);

    await database.collection('outreach_logs').insertMany([
      // Automatic sends to the replying lead: one before the first reply, two after.
      { leadId: replyLeadId, brand: 'sport-listing', tenantId: 'default', sentAutomatically: true, sendAttempted: true, createdAt: new Date('2026-12-14T09:00:00Z') },
      { leadId: replyLeadId, brand: 'sport-listing', tenantId: 'default', sentAutomatically: true, sendAttempted: true, createdAt: new Date('2026-12-15T12:00:00Z') },
      { leadId: replyLeadId, brand: 'sport-listing', tenantId: 'default', sentAutomatically: true, sendAttempted: true, createdAt: new Date('2026-12-17T06:00:00Z') },
      // Not counted: a manual send, and an automatic one that was never attempted.
      { leadId: replyLeadId, brand: 'sport-listing', tenantId: 'default', sentAutomatically: false, sendAttempted: true, createdAt: new Date('2026-12-16T06:00:00Z') },
      { leadId: replyLeadId, brand: 'sport-listing', tenantId: 'default', sentAutomatically: true, sendAttempted: false, createdAt: new Date('2026-12-16T07:00:00Z') },
    ]);

    const before = await snapshot();
    const res = await reportGET(buildApiRequest('/api/admin/inbound-unresolved'));
    expect(res.status).toBe(200);
    const body = await res.json();
    const after = await snapshot();

    expect(after).toEqual(before);

    expect(body).toMatchObject({ brand: null, total: 7, examined: 7, truncated: false, resolvable: 5, resolvableToOtherBrands: 0, notResolvable: 2 });
    expect(body.notResolvableByDay).toEqual({ '2026-12-16': 1, '2026-12-17': 1 });
    expect(body.notResolvableWithLeadContact).toEqual({ 'sport-listing': { senderIsContact: 0, recipientIsContact: 1 } });

    const sportListing = body.byBrand['sport-listing'];
    expect(sportListing).toMatchObject({
      rows: 4,
      firstAt: '2026-12-15T10:00:00.000Z',
      lastAt: '2026-12-16T12:00:00.000Z',
      byDay: { '2026-12-15': 1, '2026-12-16': 3 },
      byAddress: { 'cogmap@haho.ai': 3, 'cogmap@leads.haho.ai': 1 },
      fromSingleLeadContact: 2,
      fromSeveralLeadsContact: 1,
      fromUnknownSender: 1,
    });
    expect(sportListing.leads).toEqual([
      {
        leadId: replyLeadId,
        entityName: 'Reply Club',
        rows: 2,
        firstAt: '2026-12-15T10:00:00.000Z',
        lastAt: '2026-12-16T09:00:00.000Z',
        activeCadence: true,
        automatedSendsAfterFirstRow: 2,
      },
    ]);

    const racketLand = body.byBrand['racket-land'];
    expect(racketLand).toMatchObject({ rows: 1, byAddress: { 'padel-africa@haho.ai': 1 }, fromSingleLeadContact: 1 });
    expect(racketLand.leads).toHaveLength(1);
    expect(racketLand.leads[0]).toMatchObject({ entityName: 'Padel Venue', activeCadence: false, automatedSendsAfterFirstRow: 0 });

    // Control figures: what the window holds as stored email activity.
    expect(body.stored).toEqual([
      { brand: 'sport-listing', source: 'inbound-webhook', type: 'email-inbound', rows: 1, firstAt: '2026-12-17T08:00:00.000Z', lastAt: '2026-12-17T08:00:00.000Z' },
      { brand: 'unresolved', source: 'gmail-sync', type: 'email-inbound', rows: 1, firstAt: '2026-12-17T08:00:00.000Z', lastAt: '2026-12-17T08:00:00.000Z' },
      { brand: 'unresolved', source: 'inbound-webhook', type: 'email-inbound', rows: 7, firstAt: '2026-12-01T08:00:00.000Z', lastAt: '2026-12-17T07:00:00.000Z' },
    ]);

    // The response carries no sender address.
    expect(JSON.stringify(body)).not.toContain('club.example');
    expect(JSON.stringify(body)).not.toContain('nowhere.example');
  });

  it('limits the window with since and reports truncation with limit', async () => {
    const sinceRes = await reportGET(buildApiRequest('/api/admin/inbound-unresolved?since=2026-12-15T00:00:00Z'));
    const sinceBody = await sinceRes.json();
    expect(sinceBody.since).toBe('2026-12-15T00:00:00.000Z');
    expect(sinceBody.total).toBe(6);
    expect(sinceBody.byBrand['racket-land']).toBeUndefined();

    const limitRes = await reportGET(buildApiRequest('/api/admin/inbound-unresolved?limit=2'));
    const limitBody = await limitRes.json();
    expect(limitBody).toMatchObject({ total: 7, examined: 2, truncated: true });
  });

  describe('limited to one brand', () => {
    let sportListingKey = '';

    beforeAll(async () => {
      const { createApiKey } = await import('../../app/lib/api-key-store');
      sportListingKey = (await createApiKey(await db(), { name: 'sport-listing-reader', brand: 'sport-listing', scopes: ['read'] }, 'test')).rawKey;
    });

    function scopedReq(path: string, key: string) {
      return new NextRequest(`http://localhost${path}`, { headers: { 'x-api-key': key } });
    }

    it('400s on a brand that does not exist, and 401s without a key', async () => {
      expect((await reportGET(buildApiRequest('/api/admin/inbound-unresolved?brand=not-a-real-brand'))).status).toBe(400);
      expect((await reportGET(new NextRequest('http://localhost/api/admin/inbound-unresolved?brand=sport-listing'))).status).toBe(401);
    });

    it("gives a brand's scoped key that brand's part only", async () => {
      // Requested through the previous slug: the alias resolves to the brand the key is scoped to.
      const res = await reportGET(scopedReq('/api/admin/inbound-unresolved?brand=cogmap', sportListingKey));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ brand: 'sport-listing', total: 7, resolvable: 4, resolvableToOtherBrands: 1, notResolvable: 2 });
      expect(Object.keys(body.byBrand)).toEqual(['sport-listing']);
      expect(body.byBrand['sport-listing'].leads).toHaveLength(1);
      expect(body.notResolvableWithLeadContact).toEqual({ 'sport-listing': { senderIsContact: 0, recipientIsContact: 1 } });
      expect(body.stored).toEqual([
        { brand: 'sport-listing', source: 'inbound-webhook', type: 'email-inbound', rows: 1, firstAt: '2026-12-17T08:00:00.000Z', lastAt: '2026-12-17T08:00:00.000Z' },
      ]);
      expect(JSON.stringify(body)).not.toContain('Padel Venue');
      expect(JSON.stringify(body)).not.toContain('padel-africa');
    });

    it("refuses a brand's scoped key for another brand and for the all-brand report", async () => {
      expect((await reportGET(scopedReq('/api/admin/inbound-unresolved?brand=racket-land', sportListingKey))).status).toBe(403);
      expect((await reportGET(scopedReq('/api/admin/inbound-unresolved', sportListingKey))).status).toBe(401);
    });

    it('gives the shared admin key a single brand when asked', async () => {
      const res = await reportGET(buildApiRequest('/api/admin/inbound-unresolved?brand=racket-land'));
      const body = await res.json();
      expect(body).toMatchObject({ brand: 'racket-land', resolvable: 1, resolvableToOtherBrands: 4 });
      expect(Object.keys(body.byBrand)).toEqual(['racket-land']);
      expect(body.notResolvableWithLeadContact).toEqual({});
    });
  });
});
