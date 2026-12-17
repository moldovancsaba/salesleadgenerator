import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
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
    expect(body).toMatchObject({ since: null, total: 0, examined: 0, truncated: false, resolvable: 0, notResolvable: 0, byBrand: {}, stored: [], provider: null });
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
    expect(body.stored).toMatchObject([
      { brand: 'sport-listing', source: 'inbound-webhook', type: 'email-inbound', rows: 1, firstAt: '2026-12-17T08:00:00.000Z', lastAt: '2026-12-17T08:00:00.000Z' },
      { brand: 'unresolved', source: 'gmail-sync', type: 'email-inbound', rows: 1, firstAt: '2026-12-17T08:00:00.000Z', lastAt: '2026-12-17T08:00:00.000Z' },
      { brand: 'unresolved', source: 'inbound-webhook', type: 'email-inbound', rows: 7, firstAt: '2026-12-01T08:00:00.000Z', lastAt: '2026-12-17T07:00:00.000Z' },
    ]);
    // Rows without a provider message id carry no digest.
    expect(body.stored[0]).toMatchObject({ messages: 0, messageSetDigest: null, idSuffixes: {}, connections: 0, connectionSetDigest: null });
    expect(body.provider).toBeNull();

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
      expect(body.stored).toMatchObject([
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

  describe('message-set digest of stored groups', () => {
    function gmailRow(brand: string, externalId: string, connectionId: string) {
      return {
        leadId: null, tenantId: 'default', brand, type: 'email-inbound', direction: 'inbound', source: 'gmail-sync',
        fromAddress: 'writer@elsewhere.example', toAddresses: ['box@haho.ai'], ccAddresses: [],
        externalId, connectionId, createdAt: new Date('2026-12-10T10:00:00Z'),
      };
    }

    it('is equal for two brands that hold the same provider messages, and differs otherwise', async () => {
      const database = await db();
      await database.collection('activityLog').insertMany([
        gmailRow('seyu', 'gm-1', 'conn-seyu'), gmailRow('seyu', 'gm-2', 'conn-seyu'),
        // The same two messages under another brand, stored in the other order
        // and with the suffix Gmail sync adds outside the connection's own brand.
        gmailRow('dvsc', 'gm-2#dvsc', 'conn-seyu'), gmailRow('dvsc', 'gm-1#dvsc', 'conn-seyu'),
        // One message in common only, read through two connections.
        gmailRow('egm', 'gm-1', 'conn-egm-a'), gmailRow('egm', 'gm-3', 'conn-egm-b'),
        // The same two messages again, one stored before a brand rename (the
        // previous slug as suffix) and one after it.
        gmailRow('vegas', 'gm-1#padel-africa', 'conn-seyu'), gmailRow('vegas', 'gm-2#vegas', 'conn-seyu'),
      ]);

      const group = async (brand: string) => {
        const body = await (await reportGET(buildApiRequest(`/api/admin/inbound-unresolved?brand=${brand}`))).json();
        const groups = body.stored.filter((g: { source: string }) => g.source === 'gmail-sync');
        expect(groups).toHaveLength(1);
        return groups[0];
      };
      const [seyu, dvsc, egm, vegas] = [await group('seyu'), await group('dvsc'), await group('egm'), await group('vegas')];

      expect(seyu).toMatchObject({ brand: 'seyu', source: 'gmail-sync', rows: 2, messages: 2, connections: 1, idSuffixes: {} });
      expect(seyu.messageSetDigest).toMatch(/^[0-9a-f]{16}$/);
      expect(seyu.connectionSetDigest).toMatch(/^[0-9a-f]{16}$/);
      expect(dvsc.messageSetDigest).toBe(seyu.messageSetDigest);
      expect(dvsc.connectionSetDigest).toBe(seyu.connectionSetDigest);
      expect(dvsc.idSuffixes).toEqual({ dvsc: 2 });
      expect(egm).toMatchObject({ rows: 2, messages: 2, connections: 2 });
      expect(egm.messageSetDigest).not.toBe(seyu.messageSetDigest);
      expect(egm.connectionSetDigest).not.toBe(seyu.connectionSetDigest);
      // A suffix that is another brand's alias is still a known slug.
      expect(vegas.messageSetDigest).toBe(seyu.messageSetDigest);
      expect(vegas.idSuffixes).toEqual({ 'padel-africa': 1, vegas: 1 });
    });
  });

  describe("the mail provider's received list (provider=1)", () => {
    const savedKey = process.env.RESEND_API_KEY;
    const listCalls: string[] = [];

    afterEach(() => {
      vi.restoreAllMocks();
      listCalls.length = 0;
      if (savedKey === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = savedKey;
    });

    // Stands in for the provider at the SDK's own network boundary, as the
    // webhook's tests do.
    function mockReceivedList(pages: Record<string, { data: unknown[]; has_more: boolean }> | { errorStatus: number; message: string }) {
      process.env.RESEND_API_KEY = 're_test_placeholder_key';
      const original = global.fetch;
      vi.spyOn(global, 'fetch').mockImplementation(async (input: any, init?: any) => {
        const url = typeof input === 'string' ? input : input.url;
        if (!url.includes('/emails/receiving?')) return original(input, init);
        listCalls.push(url);
        if ('errorStatus' in pages) {
          return new Response(JSON.stringify({ name: 'restricted_api_key', message: pages.message, statusCode: pages.errorStatus }), { status: pages.errorStatus as number, headers: { 'content-type': 'application/json' } });
        }
        const after = new URL(url).searchParams.get('after') || '';
        const page = (pages as Record<string, { data: unknown[]; has_more: boolean }>)[after];
        return new Response(JSON.stringify({ object: 'list', ...page }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
    }

    function received(id: string, receivedFor: string, createdAt: string) {
      return { id, to: ['someone@elsewhere.example'], from: 'Writer <writer@elsewhere.example>', created_at: createdAt, subject: 'Hello', bcc: null, cc: null, reply_to: null, received_for: [receivedFor], message_id: `<${id}@mail>`, attachments: [] };
    }

    const twoPages = {
      '': { has_more: true, data: [
        received('rcv-1', 'cogmap@leads.haho.ai', '2026-12-16 09:13:42.674981+00'),
        received('rcv-2', 'padel-africa@leads.haho.ai', '2026-12-16 08:00:00.000000+00'),
      ] },
      'rcv-2': { has_more: false, data: [
        received('rcv-3', 'sport-listing@leads.haho.ai', '2026-12-10 07:00:00.000000+00'),
        received('rcv-4', 'random@leads.haho.ai', '2026-12-15 06:00:00.000000+00'),
      ] },
    };

    it('says the list was not checked when no provider key is configured', async () => {
      delete process.env.RESEND_API_KEY;
      const body = await (await reportGET(buildApiRequest('/api/admin/inbound-unresolved?provider=1'))).json();
      expect(body.provider).toMatchObject({ checked: false, error: 'RESEND_API_KEY_UNSET', listed: 0, examined: 0 });
    });

    it("says the list was not checked when the provider refuses the call, with the provider's reason", async () => {
      mockReceivedList({ errorStatus: 401, message: 'This API key is restricted to only send emails' });
      const body = await (await reportGET(buildApiRequest('/api/admin/inbound-unresolved?provider=1'))).json();
      expect(body.provider.checked).toBe(false);
      expect(body.provider.error).toContain('restricted to only send emails');
      expect(body.provider.byBrand).toEqual({});
    });

    it('pages through the list, attributes each message through aliases, and counts what the webhook never stored', async () => {
      const database = await db();
      await database.collection('activityLog').insertOne({
        leadId: null, tenantId: 'default', brand: 'sport-listing', type: 'email-inbound', direction: 'inbound',
        source: 'inbound-webhook', externalId: 'rcv-1', toAddresses: ['someone@elsewhere.example'], ccAddresses: [], createdAt: new Date('2026-12-16T09:13:43Z'),
      });
      mockReceivedList(twoPages);
      const before = await snapshot();
      const body = await (await reportGET(buildApiRequest('/api/admin/inbound-unresolved?provider=1'))).json();
      expect(await snapshot()).toEqual(before);

      expect(listCalls).toHaveLength(2);
      expect(listCalls[0]).toContain('limit=100');
      expect(listCalls[1]).toContain('after=rcv-2');
      expect(body.provider).toMatchObject({
        checked: true, error: null, listed: 4, examined: 4, truncated: false,
        firstAt: '2026-12-10T07:00:00.000Z', lastAt: '2026-12-16T09:13:42.674Z',
        receivedForOtherBrands: 0, receivedForNoBrand: 1, receivedForNoBrandNotStored: 1,
      });
      expect(body.provider.byBrand['sport-listing']).toEqual({
        received: 2, notStored: 1,
        firstAt: '2026-12-10T07:00:00.000Z', lastAt: '2026-12-16T09:13:42.674Z',
        byDay: { '2026-12-10': 1, '2026-12-16': 1 },
        byAddress: { 'cogmap@leads.haho.ai': 1, 'sport-listing@leads.haho.ai': 1 },
      });
      expect(body.provider.byBrand['racket-land']).toMatchObject({ received: 1, notStored: 1, byAddress: { 'padel-africa@leads.haho.ai': 1 } });
      expect(JSON.stringify(body.provider)).not.toContain('elsewhere.example');
    });

    it('limits the provider figures to one brand and to the since window', async () => {
      mockReceivedList(twoPages);
      const scoped = await (await reportGET(buildApiRequest('/api/admin/inbound-unresolved?provider=1&brand=racket-land'))).json();
      expect(Object.keys(scoped.provider.byBrand)).toEqual(['racket-land']);
      expect(scoped.provider).toMatchObject({ checked: true, examined: 4, receivedForOtherBrands: 2, receivedForNoBrand: 1 });

      const windowed = await (await reportGET(buildApiRequest('/api/admin/inbound-unresolved?provider=1&since=2026-12-15T00:00:00Z'))).json();
      expect(windowed.provider).toMatchObject({ listed: 4, examined: 3 });
      expect(windowed.provider.byBrand['sport-listing']).toMatchObject({ received: 1, notStored: 0 });
    });

    it('reports truncation when the provider has more pages than the report reads', async () => {
      const { buildInboundProviderReport } = await import('../../lib/inbound-unresolved-report');
      const registry = { 'sport-listing': { aliases: ['sport-listing', 'cogmap'], dbCollection: 'leads' } };
      let calls = 0;
      const endless = async () => { calls += 1; return { items: [{ id: `x-${calls}`, received_for: ['cogmap@leads.haho.ai'], created_at: '2026-12-16 10:00:00+00' }], hasMore: true }; };
      const report = await buildInboundProviderReport(await db(), registry, endless, { maxPages: 3 });
      expect(calls).toBe(3);
      expect(report).toMatchObject({ checked: true, listed: 3, truncated: true });
      expect(report.byBrand['sport-listing']).toMatchObject({ received: 3, notStored: 3 });
    });
  });
});
