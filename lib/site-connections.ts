// Connected sites (issue #415): the sales app connects to a site such as racket.land from
// Admin → Hubs, with no key copied into Vercel. The owner clicks Connect, allows it on the site's
// admin (management issue 617), and the site's key comes back through the OAuth 2.0
// authorization-code grant with PKCE (RFC 6749 §4.1, RFC 7636). The key is stored here encrypted
// (lib/integration-crypto.ts); Disconnect hands it back (RFC 7009) and forgets it.

import { createHash, randomBytes } from 'crypto';
import type { Db } from 'mongodb';
import {
  decryptCredentials,
  encryptCredentials,
  isIntegrationEncryptionConfigured,
  type EncryptedBlob,
} from './integration-crypto';

export const SITE_CONNECTIONS_COLLECTION = 'site_connections';
export const SITE_CONNECTION_STATES_COLLECTION = 'site_connection_states';
/** This app's id on the site's list (management `src/lib/connectedApps/apps.ts`). */
export const APP_ID = 'sales-haho-ai';
/** Must equal, character for character, the return address the site has on its list. */
export const REDIRECT_URI = 'https://sales.haho.ai/api/admin/site-connections/callback';
const STATE_TTL_MS = 10 * 60 * 1000;

export interface SiteDefinition {
  id: string;
  name: string;
  /** The Allow page (the site's central admin). */
  authorizeUrl: string;
  /** The site's slug on that admin. */
  adminSite: string;
  tokenUrl: string;
  revokeUrl: string;
  scopes: string[];
  /** What the connection is for, in the words the Hubs page shows. */
  uses: string[];
}

export const SITES: SiteDefinition[] = [
  {
    id: 'racket-land',
    name: 'racket.land',
    authorizeUrl: 'https://management.doneisbetter.com/console/connect',
    adminSite: 'racket-land',
    tokenUrl: 'https://racket.land/api/machine/connect/token',
    revokeUrl: 'https://racket.land/api/machine/connect/revoke',
    scopes: ['management:catalog.read', 'management:ingest.write', 'management:listing.correct'],
    uses: [
      'Reads new and changed listings every hour and keeps the Racket Land leads up to date.',
      'Offers hub clubs that racket.land does not list yet, as cards for its checks.',
      'Corrects the website or phone of a listing when the venue itself confirmed it to a salesperson.',
    ],
  },
];

export function findSite(id: string): SiteDefinition | null {
  return SITES.find((s) => s.id === id) ?? null;
}

interface StateDoc {
  _id: string;
  site: string;
  verifier: string;
  actor: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface ConnectionDoc {
  _id: string;
  status: 'active' | 'disconnected';
  encryptedCredentials?: EncryptedBlob;
  scopes: string[];
  connectedBy: string;
  connectedAt: string;
  updatedAt: string;
  disconnectedBy?: string;
  disconnectedAt?: string;
  /** The last time a job used the connection: whether the site accepted the key. */
  lastUse?: { at: string; ok: boolean; error: string | null };
}

export type ConnectionState = 'connected' | 'not_working' | 'not_connected';

export interface ConnectionStatus {
  site: string;
  name: string;
  state: ConnectionState;
  uses: string[];
  connectedBy: string | null;
  connectedAt: string | null;
  lastUse: { at: string; ok: boolean; error: string | null } | null;
  /** Connected before the app asked for everything it asks for now: Connect again, then Allow, adds it. */
  needsAllow: boolean;
  /** Whether a key from the environment is still there as a fallback. */
  environmentKey: boolean;
}

function challengeFor(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** Starts a connection: remembers the state and PKCE verifier and returns the Allow page address. */
export async function startConnection(db: Db, site: SiteDefinition, actor: string, now: Date = new Date()): Promise<string> {
  if (!isIntegrationEncryptionConfigured()) throw new Error('INTEGRATION_CREDENTIALS_ENCRYPTION_KEY is not configured');
  const states = db.collection<StateDoc>(SITE_CONNECTION_STATES_COLLECTION);
  await states.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 }).catch(() => undefined);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  await states.insertOne({
    _id: state, site: site.id, verifier, actor, createdAt: now,
    expiresAt: new Date(now.getTime() + STATE_TTL_MS), usedAt: null,
  });
  const url = new URL(site.authorizeUrl);
  url.searchParams.set('app', APP_ID);
  url.searchParams.set('site', site.adminSite);
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challengeFor(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('scope', site.scopes.join(' '));
  return url.toString();
}

export type FinishResult = { ok: true; site: string } | { ok: false; reason: string };

/**
 * Finishes a connection on the way back from the Allow page. The state is claimed once and only by
 * the admin who started it; the code is traded at the site; the key is stored encrypted.
 */
export async function finishConnection(
  db: Db,
  input: { state: string; code: string; error: string },
  actor: string,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date()
): Promise<FinishResult> {
  const states = db.collection<StateDoc>(SITE_CONNECTION_STATES_COLLECTION);
  const claimed = input.state
    ? await states.findOneAndUpdate({ _id: input.state, usedAt: null }, { $set: { usedAt: now } })
    : null;
  if (!claimed || claimed.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'expired' };
  if (claimed.actor !== actor) return { ok: false, reason: 'other_admin' };
  if (input.error) return { ok: false, reason: input.error === 'access_denied' ? 'cancelled' : 'refused' };
  const site = findSite(claimed.site);
  if (!site || !input.code) return { ok: false, reason: 'refused' };

  let token = '';
  let scopes: string[] = site.scopes;
  try {
    const res = await fetchFn(site.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: APP_ID, code: input.code,
        redirect_uri: REDIRECT_URI, code_verifier: claimed.verifier,
      }).toString(),
      cache: 'no-store',
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: unknown; scope?: unknown };
    if (!res.ok || typeof body.access_token !== 'string' || !body.access_token.startsWith('mc_')) {
      return { ok: false, reason: 'refused' };
    }
    token = body.access_token;
    if (typeof body.scope === 'string' && body.scope.trim()) scopes = body.scope.trim().split(/\s+/);
  } catch {
    return { ok: false, reason: 'unreachable' };
  }

  const nowIso = now.toISOString();
  await db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION).updateOne(
    { _id: site.id },
    {
      $set: {
        status: 'active', encryptedCredentials: encryptCredentials({ token }), scopes,
        connectedBy: actor, connectedAt: nowIso, updatedAt: nowIso,
      },
      $unset: { disconnectedBy: '', disconnectedAt: '', lastUse: '' },
    },
    { upsert: true }
  );
  return { ok: true, site: site.id };
}

/** Hands the key back to the site and forgets it here. Forgets it even when the site cannot be reached. */
export async function disconnect(
  db: Db, site: SiteDefinition, actor: string, fetchFn: typeof fetch = fetch, now: Date = new Date()
): Promise<{ revokedAtSite: boolean }> {
  const connections = db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION);
  const doc = await connections.findOne({ _id: site.id });
  let revokedAtSite = false;
  const token = doc?.encryptedCredentials ? readToken(doc) : null;
  if (token) {
    try {
      const res = await fetchFn(site.revokeUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }).toString(),
        cache: 'no-store',
      });
      revokedAtSite = res.ok;
    } catch {
      revokedAtSite = false;
    }
  }
  const nowIso = now.toISOString();
  await connections.updateOne(
    { _id: site.id },
    { $set: { status: 'disconnected', disconnectedBy: actor, disconnectedAt: nowIso, updatedAt: nowIso }, $unset: { encryptedCredentials: '' } }
  );
  return { revokedAtSite };
}

function readToken(doc: ConnectionDoc): string | null {
  if (doc.status !== 'active' || !doc.encryptedCredentials) return null;
  try {
    const { token } = decryptCredentials<{ token?: string }>(doc.encryptedCredentials);
    return typeof token === 'string' && token ? token : null;
  } catch {
    return null;
  }
}

/** The site's stored key, or null when it is not connected (or the key cannot be read). */
export async function connectedToken(db: Db, siteId: string): Promise<string | null> {
  const doc = await db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION).findOne({ _id: siteId }).catch(() => null);
  return doc ? readToken(doc) : null;
}

/** Whether the site is connected and its admin allowed this. */
export async function connectionAllows(db: Db, siteId: string, scope: string): Promise<boolean> {
  const doc = await db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION).findOne({ _id: siteId });
  return doc?.status === 'active' && Boolean(doc.encryptedCredentials) && (doc.scopes ?? []).includes(scope);
}

export interface SiteAuth {
  headers: Record<string, string>;
  source: 'connection' | 'environment' | 'none';
}

/**
 * How a job proves itself to racket.land: the connected key first; the old environment key only
 * while no connection exists, so nothing stops while the change goes live.
 */
export async function racketLandAuth(db: Db, env: NodeJS.ProcessEnv = process.env): Promise<SiteAuth> {
  const token = await connectedToken(db, 'racket-land');
  if (token) return { headers: { authorization: `Bearer ${token}` }, source: 'connection' };
  const key = (env.RACKET_LAND_API_KEY ?? env.MANAGEMENT_INGEST_KEY ?? '').trim();
  if (key) return { headers: { 'x-api-key': key }, source: 'environment' };
  return { headers: {}, source: 'none' };
}

/** Records whether the site accepted the connected key on the last job run. */
export async function recordUse(db: Db, siteId: string, ok: boolean, error: string | null, now: Date = new Date()): Promise<void> {
  await db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION)
    .updateOne({ _id: siteId, status: 'active' }, { $set: { lastUse: { at: now.toISOString(), ok, error: error ? error.slice(0, 300) : null } } })
    .catch(() => undefined);
}

export async function connectionStatuses(db: Db, env: NodeJS.ProcessEnv = process.env): Promise<ConnectionStatus[]> {
  const docs = await db.collection<ConnectionDoc>(SITE_CONNECTIONS_COLLECTION).find({}).toArray().catch(() => [] as ConnectionDoc[]);
  return SITES.map((site) => {
    const doc = docs.find((d) => d._id === site.id);
    const active = doc?.status === 'active' && Boolean(doc.encryptedCredentials);
    const state: ConnectionState = !active ? 'not_connected' : doc?.lastUse && !doc.lastUse.ok ? 'not_working' : 'connected';
    return {
      site: site.id,
      name: site.name,
      state,
      uses: site.uses,
      connectedBy: active ? doc?.connectedBy ?? null : null,
      connectedAt: active ? doc?.connectedAt ?? null : null,
      lastUse: active ? doc?.lastUse ?? null : null,
      needsAllow: active && site.scopes.some((scope) => !(doc?.scopes ?? []).includes(scope)),
      environmentKey: site.id === 'racket-land' && Boolean((env.RACKET_LAND_API_KEY ?? env.MANAGEMENT_INGEST_KEY ?? '').trim()),
    };
  });
}
