import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { Db } from 'mongodb';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

// Issue #411: a fact the venue confirmed, from the save on the lead to racket.land and back.
const COLL = 'padel_africa_leads';
const AUTH = { authorization: 'Bearer mc_test' };
let mongod: MongoMemoryServer;
let db: Db;
let act: typeof import('../../app/lib/lead-actions').executeLeadAction;
let send: typeof import('../../lib/racket-land-corrections').sendVenueCorrections;
let pull: typeof import('../../lib/racket-land-change-feed').pullRacketLandChanges;

beforeAll(async () => {
  mongod = await startTestMongo();
  db = (await (await import('../../lib/mongodb')).default).db();
  act = (await import('../../app/lib/lead-actions')).executeLeadAction;
  send = (await import('../../lib/racket-land-corrections')).sendVenueCorrections;
  pull = (await import('../../lib/racket-land-change-feed')).pullRacketLandChanges;
}, 60000);
afterAll(async () => { await stopTestMongo(mongod); });

const connect = (scopes: string[]) => db.collection('site_connections').replaceOne(
  { _id: 'racket-land' as any }, { status: 'active', encryptedCredentials: { any: 'blob' }, scopes }, { upsert: true });

let leadId = '';
beforeEach(async () => {
  await db.collection(COLL).deleteMany({});
  await connect(['management:catalog.read', 'management:ingest.write', 'management:listing.correct']);
  const { insertedId } = await db.collection(COLL).insertOne({
    entity_name: 'Padel Club', tenantId: 'default', kanbanColumn: 'CONTACTED', url: 'https://old.example/', country: 'HU',
    notes: 'private note', contacts: [{ name: 'A Person', email: 'person@club.example', phone: '+36301112222' }],
    ice: { impact: 5, confidence: 5, ease: 5 }, externalSource: { source: 'padel-africa-directory', listingId: 'l-a' },
  });
  leadId = insertedId.toString();
});
const modify = (payload: Record<string, unknown>, actor: string | undefined = 'sso-1', brand = 'racket-land') =>
  act({ leadId, action: 'MODIFY', brand, tenantId: 'default', payload, actorId: actor, actorEmail: actor && 'rep@example.test' } as any);
const lead = () => db.collection(COLL).findOne({}) as Promise<any>;
const confirmBoth = { url: 'https://new.example', companyPhone: '+36 1 987 6543', venueConfirmed: { fields: ['website', 'phone'], how: 'phone' } };

function site(answer: (body: any) => { status?: number; body?: any } | Error) {
  const calls: any[] = [];
  const fetchFn = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const a = answer(body);
    if (a instanceof Error) throw a;
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.body ?? {} };
  }) as any;
  return { fetchFn, calls };
}
const takes = (body: any) => ({ body: { applied: [body.website ? 'website' : 'phone'], refused: [] } });
const run = (fetchFn: any) => send(db, { collection: COLL, authHeaders: AUTH, baseUrl: 'https://racket.land', fetchFn });

describe('facts a venue confirmed → racket.land (issue 411)', () => {
  it('saves the confirmation and sends the listing, the value, how and when, and nothing personal', async () => {
    expect((await modify(confirmBoth)).success).toBe(true);
    expect(await lead()).toMatchObject({ url: 'https://new.example/', companyPhone: '+3619876543', venueConfirmation: { website: { state: 'waiting' }, phone: { state: 'waiting' } } });
    const { fetchFn, calls } = site(takes);
    expect(await run(fetchFn)).toMatchObject({ ok: true, allowed: true, sent: 2, refused: 0, waiting: 0 });
    expect(calls.map((c) => c.url)).toEqual(Array(2).fill('https://racket.land/api/machine/listing-corrections'));
    expect(Object.keys(calls[0].body).sort()).toEqual(['confirmedAt', 'how', 'listingId', 'website']);
    expect(Object.keys(calls[1].body).sort()).toEqual(['confirmedAt', 'how', 'listingId', 'phone']);
    expect(JSON.stringify(calls)).not.toMatch(/Person|person@|rep@|private|3630111/);
    expect(await lead()).toMatchObject({ venueConfirmation: { website: { state: 'sent' }, phone: { state: 'sent' } }, kanbanColumn: 'CONTACTED' });
    expect((await run(fetchFn)).sent).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it('a job cannot confirm anything, and nothing is saved', async () => {
    const asJob = await act({ leadId, action: 'MODIFY', brand: 'racket-land', tenantId: 'default', payload: confirmBoth } as any);
    expect(asJob).toMatchObject({ success: false, status: 403 });
    expect(await lead()).toMatchObject({ url: 'https://old.example/' });
    expect((await lead()).venueConfirmation).toBeUndefined();
  });

  it('sends nothing until the site allowed corrections', async () => {
    await modify(confirmBoth);
    await connect(['management:catalog.read', 'management:ingest.write']);
    const { fetchFn, calls } = site(takes);
    expect(await run(fetchFn)).toMatchObject({ ok: true, allowed: false, sent: 0 });
    expect(calls).toEqual([]);
    expect((await lead()).venueConfirmation.website.state).toBe('waiting');
  });

  it('keeps the reason of a refusal, and tries again after a conflict', async () => {
    await modify(confirmBoth);
    const first = site((b) => (b.website ? { body: { applied: [], refused: [{ field: 'website', reason: 'staff_verified' }] } } : { status: 409, body: { code: 'conflict' } }));
    expect(await run(first.fetchFn)).toMatchObject({ ok: true, sent: 0, refused: 1, waiting: 1 });
    expect((await lead()).venueConfirmation).toMatchObject({ website: { state: 'refused', reason: 'staff_verified' }, phone: { state: 'waiting' } });
    expect(await run(site(takes).fetchFn)).toMatchObject({ sent: 1 });
  });

  it('stops at a refused key or no answer, keeps the facts waiting and fails the run', async () => {
    await modify(confirmBoth);
    for (const answer of [{ status: 401, body: { error: 'unauthorized' } }, new Error('offline')]) {
      const { fetchFn, calls } = site(() => answer);
      expect(await run(fetchFn)).toMatchObject({ ok: false, sent: 0, waiting: 1 });
      expect(calls).toHaveLength(1);
    }
    expect((await lead()).venueConfirmation).toMatchObject({ website: { state: 'waiting' }, phone: { state: 'waiting' } });
  });

  it('a confirmation made while the earlier one is being sent still waits', async () => {
    await modify({ url: 'https://new.example', venueConfirmed: { fields: ['website'], how: 'phone' } });
    const fetchFn = (async (_url: string, init: any) => {
      await new Promise((r) => setTimeout(r, 5));
      await modify({ url: 'https://newer.example', venueConfirmed: { fields: ['website'], how: 'email' } });
      return { ok: true, status: 200, json: async () => takes(JSON.parse(init.body)).body };
    }) as any;
    await run(fetchFn);
    expect((await lead()).venueConfirmation.website).toMatchObject({ state: 'waiting', value: 'https://newer.example/' });
  });

  it('the hourly read of the site does not put the old website back while the new one waits', async () => {
    const row = { id: 'l-a', name: 'Padel Club', website: 'https://old.example', visible: true, updatedAt: 't', venue: { address: { countryCode: 'HU' } } };
    const feed = (async () => ({ ok: true, status: 200, json: async () => ({ listings: [row], cursor: 't|l-a', more: false }) })) as any;
    await modify(confirmBoth);
    await pull(db, { collection: COLL, authHeaders: AUTH, fetchFn: feed });
    expect((await lead()).url).toBe('https://new.example/');
    await run(site(takes).fetchFn);
    row.website = 'https://site.example';
    await pull(db, { collection: COLL, authHeaders: AUTH, fetchFn: feed });
    expect((await lead()).url).toBe('https://site.example');
  });
});
