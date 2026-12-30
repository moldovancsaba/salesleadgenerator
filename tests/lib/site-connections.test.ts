import { createHash } from 'crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  REDIRECT_URI, SITES, connectionAllows, connectionStatuses, connectedToken, disconnect, finishConnection,
  racketLandAuth, recordUse, startConnection,
} from '../../lib/site-connections';

// A small in-memory stand-in for the two collections: only the operations the module uses.
function fakeDb() {
  const data: Record<string, Map<string, any>> = {};
  const coll = (name: string) => {
    data[name] ??= new Map();
    const rows = data[name];
    const matches = (doc: any, filter: any) => Object.entries(filter).every(([k, v]) => (doc?.[k] ?? null) === v);
    return {
      createIndex: async () => 'ok',
      insertOne: async (doc: any) => { rows.set(doc._id, structuredClone(doc)); return { insertedId: doc._id }; },
      findOne: async (filter: any) => { for (const d of rows.values()) if (matches(d, filter)) return structuredClone(d); return null; },
      find: () => ({ toArray: async () => [...rows.values()].map((d) => structuredClone(d)) }),
      findOneAndUpdate: async (filter: any, update: any) => {
        for (const d of rows.values()) if (matches(d, filter)) { const before = structuredClone(d); Object.assign(d, update.$set); return before; }
        return null;
      },
      updateOne: async (filter: any, update: any, opts: any = {}) => {
        let doc = [...rows.values()].find((d) => matches(d, filter));
        if (!doc && opts.upsert) { doc = { ...filter }; rows.set(filter._id, doc); }
        if (!doc) return { matchedCount: 0 };
        Object.assign(doc, update.$set ?? {});
        for (const k of Object.keys(update.$unset ?? {})) delete doc[k];
        return { matchedCount: 1 };
      },
    };
  };
  return { db: { collection: coll } as any, data };
}

const site = SITES[0];
const NOW = new Date('2026-12-28T15:00:00.000Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ENV_KEY = 'INTEGRATION_CREDENTIALS_ENCRYPTION_KEY';

describe('connected sites (issue 415)', () => {
  let db: any;
  let data: Record<string, Map<string, any>>;
  beforeEach(() => {
    process.env[ENV_KEY] = Buffer.alloc(32, 7).toString('base64');
    ({ db, data } = fakeDb());
  });

  async function connect(token = 'mc_secret_key_value') {
    const url = new URL(await startConnection(db, site, 'owner@example.test', NOW));
    const state = url.searchParams.get('state')!;
    const calls: any[] = [];
    const fetchFn = (async (address: string, init: any) => {
      calls.push({ address, body: new URLSearchParams(init.body) });
      return new Response(JSON.stringify({ access_token: token, token_type: 'Bearer', scope: 'management:catalog.read management:ingest.write' }), { status: 200 });
    }) as any;
    const result = await finishConnection(db, { state, code: 'mcc_code', error: '' }, 'owner@example.test', fetchFn, later(1000));
    return { url, state, calls, result };
  }

  it('sends the admin to the Allow page with the registered return address and a PKCE challenge', async () => {
    const { url, calls, result } = await connect();
    expect(`${url.origin}${url.pathname}`).toBe(site.authorizeUrl);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('scope')).toBe('management:catalog.read management:ingest.write management:listing.correct');
    expect(result).toEqual({ ok: true, site: 'racket-land' });
    const verifier = calls[0].body.get('code_verifier');
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(calls[0].address).toBe(site.tokenUrl);
    expect(calls[0].body.get('grant_type')).toBe('authorization_code');
  });

  it('stores the key encrypted and uses it before the environment key', async () => {
    await connect('mc_secret_key_value');
    expect(JSON.stringify([...data.site_connections.values()])).not.toContain('mc_secret_key_value');
    expect(await connectedToken(db, 'racket-land')).toBe('mc_secret_key_value');
    const auth = await racketLandAuth(db, { RACKET_LAND_API_KEY: 'old' } as any);
    expect(auth).toEqual({ headers: { authorization: 'Bearer mc_secret_key_value' }, source: 'connection' });
    const statuses = await connectionStatuses(db, {} as any);
    expect(statuses[0].state).toBe('connected');
    // The stand-in site granted the two older permissions only, as a connection made before issue #411 has.
    expect(statuses[0].needsAllow).toBe(true);
    expect(await connectionAllows(db, 'racket-land', 'management:ingest.write')).toBe(true);
    expect(await connectionAllows(db, 'racket-land', 'management:listing.correct')).toBe(false);
    expect(JSON.stringify(statuses)).not.toContain('mc_secret');
  });

  it('falls back to the environment key, then to nothing', async () => {
    expect(await racketLandAuth(db, { RACKET_LAND_API_KEY: ' old ' } as any)).toEqual({ headers: { 'x-api-key': 'old' }, source: 'environment' });
    expect(await racketLandAuth(db, {} as any)).toEqual({ headers: {}, source: 'none' });
  });

  it('a state is used once, by the admin who started, within ten minutes', async () => {
    const { state } = await connect();
    expect(await finishConnection(db, { state, code: 'x', error: '' }, 'owner@example.test', fetch, later(2000))).toEqual({ ok: false, reason: 'expired' });
    const url = new URL(await startConnection(db, site, 'owner@example.test', NOW));
    const s2 = url.searchParams.get('state')!;
    expect(await finishConnection(db, { state: s2, code: 'x', error: '' }, 'someone@example.test', fetch, later(1000))).toEqual({ ok: false, reason: 'other_admin' });
    const s3 = new URL(await startConnection(db, site, 'owner@example.test', NOW)).searchParams.get('state')!;
    expect(await finishConnection(db, { state: s3, code: 'x', error: '' }, 'owner@example.test', fetch, later(11 * 60 * 1000))).toEqual({ ok: false, reason: 'expired' });
    const s4 = new URL(await startConnection(db, site, 'owner@example.test', NOW)).searchParams.get('state')!;
    expect(await finishConnection(db, { state: s4, code: '', error: 'access_denied' }, 'owner@example.test', fetch, later(1000))).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('a site that refuses the code, or answers without a key, stores nothing', async () => {
    const s = new URL(await startConnection(db, site, 'owner@example.test', NOW)).searchParams.get('state')!;
    const refuse = (async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })) as any;
    expect(await finishConnection(db, { state: s, code: 'x', error: '' }, 'owner@example.test', refuse, later(1000))).toEqual({ ok: false, reason: 'refused' });
    expect(await connectedToken(db, 'racket-land')).toBeNull();
  });

  it('a key the site stops accepting shows as not working; disconnect hands it back and forgets it', async () => {
    await connect();
    await recordUse(db, 'racket-land', false, 'racket.land answered 401: unauthorized', later(5000));
    expect((await connectionStatuses(db, {} as any))[0].state).toBe('not_working');
    const sent: any[] = [];
    const fetchFn = (async (address: string, init: any) => { sent.push({ address, body: new URLSearchParams(init.body) }); return new Response('{}', { status: 200 }); }) as any;
    expect(await disconnect(db, site, 'owner@example.test', fetchFn, later(6000))).toEqual({ revokedAtSite: true });
    expect(sent[0].address).toBe(site.revokeUrl);
    expect(sent[0].body.get('token')).toBe('mc_secret_key_value');
    expect(await connectedToken(db, 'racket-land')).toBeNull();
    expect((await connectionStatuses(db, {} as any))[0].state).toBe('not_connected');
  });

  it('refuses to start without the encryption key', async () => {
    delete process.env[ENV_KEY];
    await expect(startConnection(db, site, 'owner@example.test', NOW)).rejects.toThrow(/INTEGRATION_CREDENTIALS_ENCRYPTION_KEY/);
  });
});
