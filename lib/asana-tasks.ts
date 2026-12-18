import type { Db } from 'mongodb';
import { encryptCredentials, decryptCredentials, type EncryptedBlob } from './integration-crypto';
import { fetchWithRetry } from './integration-http';
import { resolveLinkedUserIdentities } from './sso-access';
import type { TodayAsanaSummary, TodayAsanaTask } from './today';

export type AsanaFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export const USER_ASANA_CONNECTIONS_COLLECTION = 'user_asana_connections';

const ASANA_API_BASE = 'https://app.asana.com/api/1.0';
const ASANA_AUTHORIZE_URL = 'https://app.asana.com/-/oauth_authorize';
const ASANA_TOKEN_URL = 'https://app.asana.com/-/oauth_token';

export interface AsanaWorkspaceRef {
  gid: string;
  name: string;
}

export interface UserAsanaConnectionRecord {
  ssoUserId: string;
  authMethod: 'pat' | 'oauth2';
  encryptedCredentials: EncryptedBlob;
  accessTokenExpiresAt?: string;
  asanaUserGid: string;
  asanaUserName?: string;
  asanaUserEmail?: string;
  workspaces: AsanaWorkspaceRef[];
  status: 'active' | 'expired' | 'revoked' | 'error';
  lastVerifiedAt: string;
  lastSyncedAt?: string;
  lastError?: string | null;
  updatedAt: string;
}

export type SafeUserAsanaConnection = Omit<UserAsanaConnectionRecord, 'encryptedCredentials'>;

let asanaIndexesEnsured = false;
async function ensureAsanaIndexes(db: Db): Promise<void> {
  if (asanaIndexesEnsured) return;
  try {
    await db
      .collection(USER_ASANA_CONNECTIONS_COLLECTION)
      .createIndex({ ssoUserId: 1 }, { unique: true });
    asanaIndexesEnsured = true;
  } catch {
    // Non-fatal in mock test DBs
  }
}

export function isAsanaOAuthConfigured(): boolean {
  return Boolean(
    process.env.ASANA_CLIENT_ID?.trim() &&
      process.env.ASANA_CLIENT_SECRET?.trim()
  );
}

export function buildAsanaAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(ASANA_AUTHORIZE_URL);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', params.state);
  return url.toString();
}

function toSafeAsanaConnection(doc: Record<string, any>): SafeUserAsanaConnection {
  const { encryptedCredentials: _enc, _id, ...rest } = doc;
  void _enc;
  void _id;
  return rest as SafeUserAsanaConnection;
}

async function findLinkedAsanaConnectionDoc(
  db: Db,
  ssoUserId: string,
  includeRevoked = false
): Promise<Record<string, any> | null> {
  const direct = await db
    .collection(USER_ASANA_CONNECTIONS_COLLECTION)
    .findOne({ ssoUserId, ...(includeRevoked ? {} : { status: { $ne: 'revoked' } }) });
  if (direct) return direct as Record<string, any>;

  const linked = await resolveLinkedUserIdentities(db, ssoUserId).catch(() => ({
    userIds: [ssoUserId],
    emails: [] as string[],
  }));
  if (linked.userIds.length <= 1 && linked.emails.length === 0) return null;

  const fallback = await db
    .collection(USER_ASANA_CONNECTIONS_COLLECTION)
    .findOne({
      ...(includeRevoked ? {} : { status: { $ne: 'revoked' } }),
      $or: [
        { ssoUserId: { $in: linked.userIds } },
        ...(linked.emails.length > 0 ? [{ asanaUserEmail: { $in: linked.emails } }] : []),
      ],
    });
  return (fallback as Record<string, any> | null) ?? null;
}

export async function getSafeUserAsanaConnection(
  db: Db,
  ssoUserId: string
): Promise<SafeUserAsanaConnection | null> {
  const doc = await findLinkedAsanaConnectionDoc(db, ssoUserId, false);
  if (!doc) return null;
  return toSafeAsanaConnection(doc);
}

export async function disconnectUserAsana(db: Db, ssoUserId: string): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const doc = await findLinkedAsanaConnectionDoc(db, ssoUserId, false);
  const targetUserId = typeof doc?.ssoUserId === 'string' ? doc.ssoUserId : ssoUserId;
  const res = await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
    { ssoUserId: targetUserId },
    {
      $set: {
        status: 'revoked',
        updatedAt: nowIso,
      },
    }
  );
  return (res?.matchedCount ?? res?.modifiedCount ?? 0) > 0;
}

async function fetchAsanaMe(
  accessToken: string,
  fetchFn: AsanaFetchFn
): Promise<
  | {
      ok: true;
      gid: string;
      name?: string;
      email?: string;
      workspaces: AsanaWorkspaceRef[];
    }
  | { ok: false; status: number; error: string }
> {
  let res: Response;
  try {
    res = await fetchFn(
      `${ASANA_API_BASE}/users/me?opt_fields=name,email,workspaces.name`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      }
    );
  } catch (err: any) {
    return { ok: false, status: 0, error: err?.message || 'Could not reach Asana API' };
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.data?.gid) {
    const msg =
      body?.errors?.[0]?.message ||
      body?.error ||
      `Asana verification failed (HTTP ${res.status})`;
    return { ok: false, status: res.status, error: String(msg) };
  }

  const data = body.data;
  const workspaces: AsanaWorkspaceRef[] = Array.isArray(data.workspaces)
    ? data.workspaces
        .filter((w: any) => w?.gid)
        .map((w: any) => ({
          gid: String(w.gid),
          name: typeof w.name === 'string' && w.name.trim() ? w.name.trim() : 'Workspace',
        }))
    : [];

  return {
    ok: true,
    gid: String(data.gid),
    name: typeof data.name === 'string' ? data.name : undefined,
    email: typeof data.email === 'string' ? data.email : undefined,
    workspaces,
  };
}

export async function verifyAndSaveAsanaPat(
  db: Db,
  params: {
    ssoUserId: string;
    token: string;
    fetchFn?: AsanaFetchFn;
    now?: Date;
  }
): Promise<{ ok: true; connection: SafeUserAsanaConnection } | { ok: false; error: string; status: number }> {
  const fetchFn = params.fetchFn ?? fetchWithRetry;
  const cleanToken = params.token.trim();
  if (!cleanToken) {
    return { ok: false, error: 'Asana Personal Access Token is required', status: 400 };
  }

  const me = await fetchAsanaMe(cleanToken, fetchFn);
  if (!me.ok) {
    return { ok: false, error: me.error, status: 422 };
  }

  await ensureAsanaIndexes(db);
  const nowIso = (params.now ?? new Date()).toISOString();
  const encryptedCredentials = encryptCredentials({ accessToken: cleanToken });

  const record: UserAsanaConnectionRecord = {
    ssoUserId: params.ssoUserId,
    authMethod: 'pat',
    encryptedCredentials,
    asanaUserGid: me.gid,
    asanaUserName: me.name,
    asanaUserEmail: me.email,
    workspaces: me.workspaces,
    status: 'active',
    lastVerifiedAt: nowIso,
    lastError: null,
    updatedAt: nowIso,
  };

  await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
    { ssoUserId: params.ssoUserId },
    { $set: record },
    { upsert: true }
  );

  return { ok: true, connection: toSafeAsanaConnection(record) };
}

export async function exchangeAsanaOAuthCodeAndSave(
  db: Db,
  params: {
    ssoUserId: string;
    code: string;
    redirectUri: string;
    fetchFn?: AsanaFetchFn;
    now?: Date;
  }
): Promise<{ ok: true; connection: SafeUserAsanaConnection } | { ok: false; error: string }> {
  const fetchFn = params.fetchFn ?? fetchWithRetry;
  const clientId = process.env.ASANA_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.ASANA_CLIENT_SECRET?.trim() || '';
  if (!clientId || !clientSecret) {
    return { ok: false, error: 'Asana OAuth client credentials are not configured' };
  }

  let tokenRes: Response;
  try {
    tokenRes = await fetchFn(ASANA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: params.redirectUri,
        code: params.code,
      }),
    });
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Could not reach Asana OAuth token endpoint' };
  }

  const tokenBody = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenBody?.access_token) {
    return {
      ok: false,
      error: tokenBody?.error_description || tokenBody?.error || `Token exchange failed (${tokenRes.status})`,
    };
  }

  const me = await fetchAsanaMe(String(tokenBody.access_token), fetchFn);
  if (!me.ok) {
    return { ok: false, error: me.error };
  }

  await ensureAsanaIndexes(db);
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresInSec = Number(tokenBody.expires_in) || 3600;
  const accessTokenExpiresAt = new Date(now.getTime() + expiresInSec * 1000).toISOString();
  const encryptedCredentials = encryptCredentials({
    accessToken: String(tokenBody.access_token),
    refreshToken: typeof tokenBody.refresh_token === 'string' ? tokenBody.refresh_token : undefined,
  });

  const record: UserAsanaConnectionRecord = {
    ssoUserId: params.ssoUserId,
    authMethod: 'oauth2',
    encryptedCredentials,
    accessTokenExpiresAt,
    asanaUserGid: me.gid,
    asanaUserName: me.name,
    asanaUserEmail: me.email,
    workspaces: me.workspaces,
    status: 'active',
    lastVerifiedAt: nowIso,
    lastError: null,
    updatedAt: nowIso,
  };

  await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
    { ssoUserId: params.ssoUserId },
    { $set: record },
    { upsert: true }
  );

  return { ok: true, connection: toSafeAsanaConnection(record) };
}

async function resolveActiveAsanaAccessToken(
  db: Db,
  conn: UserAsanaConnectionRecord,
  fetchFn: AsanaFetchFn,
  now: Date
): Promise<{ ok: true; accessToken: string } | { ok: false; expired: boolean; error: string }> {
  let creds: { accessToken: string; refreshToken?: string };
  try {
    creds = decryptCredentials<{ accessToken: string; refreshToken?: string }>(
      conn.encryptedCredentials
    );
  } catch {
    return { ok: false, expired: true, error: 'Stored Asana credential could not be decrypted' };
  }

  if (conn.authMethod === 'pat') {
    return { ok: true, accessToken: creds.accessToken };
  }

  const expMs = conn.accessTokenExpiresAt ? new Date(conn.accessTokenExpiresAt).getTime() : 0;
  if (expMs > now.getTime() + 60_000) {
    return { ok: true, accessToken: creds.accessToken };
  }

  const clientId = process.env.ASANA_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.ASANA_CLIENT_SECRET?.trim() || '';
  if (!creds.refreshToken || !clientId || !clientSecret) {
    return { ok: false, expired: true, error: 'Asana session expired — please reconnect' };
  }

  let res: Response;
  try {
    res = await fetchFn(ASANA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: creds.refreshToken,
      }),
    });
  } catch (err: any) {
    return { ok: false, expired: false, error: err?.message || 'Could not refresh Asana OAuth token' };
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.access_token) {
    return {
      ok: false,
      expired: res.status === 400 || res.status === 401,
      error: body?.error_description || body?.error || 'Asana OAuth token expired',
    };
  }

  const expiresInSec = Number(body.expires_in) || 3600;
  const newExpIso = new Date(now.getTime() + expiresInSec * 1000).toISOString();
  const newEncrypted = encryptCredentials({
    accessToken: String(body.access_token),
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : creds.refreshToken,
  });

  await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
    { ssoUserId: conn.ssoUserId },
    {
      $set: {
        encryptedCredentials: newEncrypted,
        accessTokenExpiresAt: newExpIso,
        status: 'active',
        lastError: null,
        updatedAt: now.toISOString(),
      },
    }
  );

  return { ok: true, accessToken: String(body.access_token) };
}

/**
 * Fetches open assigned Asana tasks across the user's connected Asana workspaces (read-only v1, #04).
 * Deduplicates tasks by Asana `gid`, excludes completed tasks so completions/reassignments disappear
 * immediately on refresh, and distinguishes `connected`, `disconnected`, `expired`, and `error` states.
 */
export async function fetchUserAssignedAsanaTasks(
  db: Db,
  ssoUserId: string | undefined,
  options?: {
    todayDateStr?: string;
    fetchFn?: AsanaFetchFn;
    now?: Date;
    limit?: number;
  }
): Promise<TodayAsanaSummary> {
  const oauthConfigured = isAsanaOAuthConfigured();
  if (!ssoUserId) {
    return {
      state: 'disconnected',
      oauthConfigured,
      tasks: [],
    };
  }

  const rawConn = await findLinkedAsanaConnectionDoc(db, ssoUserId, false);

  if (!rawConn || rawConn.status === 'revoked') {
    return {
      state: 'disconnected',
      oauthConfigured,
      tasks: [],
    };
  }

  const conn = rawConn as unknown as UserAsanaConnectionRecord;
  const connectedAccount = conn.asanaUserEmail || conn.asanaUserName || 'Asana Account';
  const fetchFn = options?.fetchFn ?? fetchWithRetry;
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const todayDateStr = options?.todayDateStr || nowIso.slice(0, 10);
  const maxTasks = options?.limit ?? 50;

  const tokenResult = await resolveActiveAsanaAccessToken(db, conn, fetchFn, now);
  if (!tokenResult.ok) {
    const nextStatus = tokenResult.expired ? 'expired' : 'error';
    await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
      { ssoUserId },
      {
        $set: {
          status: nextStatus,
          lastError: tokenResult.error,
          updatedAt: nowIso,
        },
      }
    );
    return {
      state: nextStatus,
      oauthConfigured,
      connectedAccount,
      lastSyncedAt: conn.lastSyncedAt || null,
      lastError: tokenResult.error,
      tasks: [],
    };
  }

  const accessToken = tokenResult.accessToken;
  let workspaces: AsanaWorkspaceRef[] = Array.isArray(conn.workspaces) ? conn.workspaces : [];
  if (workspaces.length === 0) {
    const me = await fetchAsanaMe(accessToken, fetchFn);
    if (!me.ok) {
      const nextStatus = me.status === 401 || me.status === 403 ? 'expired' : 'error';
      await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
        { ssoUserId },
        {
          $set: {
            status: nextStatus,
            lastError: me.error,
            updatedAt: nowIso,
          },
        }
      );
      return {
        state: nextStatus,
        oauthConfigured,
        connectedAccount,
        lastSyncedAt: conn.lastSyncedAt || null,
        lastError: me.error,
        tasks: [],
      };
    }
    workspaces = me.workspaces;
  }

  const byGid = new Map<string, TodayAsanaTask>();

  for (const ws of workspaces) {
    const url = new URL(`${ASANA_API_BASE}/tasks`);
    url.searchParams.set('assignee', 'me');
    url.searchParams.set('workspace', ws.gid);
    url.searchParams.set('completed_since', 'now');
    url.searchParams.set(
      'opt_fields',
      'name,completed,due_on,due_at,permalink_url,projects.name'
    );

    let res: Response;
    try {
      res = await fetchFn(url.toString(), {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
    } catch (err: any) {
      const errMsg = err?.message || 'Could not reach Asana tasks API';
      await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
        { ssoUserId },
        { $set: { status: 'error', lastError: errMsg, updatedAt: nowIso } }
      );
      return {
        state: 'error',
        oauthConfigured,
        connectedAccount,
        lastSyncedAt: conn.lastSyncedAt || null,
        lastError: errMsg,
        tasks: [],
      };
    }

    if (res.status === 401 || res.status === 403) {
      const errBody = await res.json().catch(() => ({}));
      const errMsg =
        errBody?.errors?.[0]?.message || 'Asana access token expired or revoked — please reconnect';
      await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
        { ssoUserId },
        { $set: { status: 'expired', lastError: errMsg, updatedAt: nowIso } }
      );
      return {
        state: 'expired',
        oauthConfigured,
        connectedAccount,
        lastSyncedAt: conn.lastSyncedAt || null,
        lastError: errMsg,
        tasks: [],
      };
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const errMsg =
        errBody?.errors?.[0]?.message || `Asana returned HTTP ${res.status}`;
      await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
        { ssoUserId },
        { $set: { status: 'error', lastError: errMsg, updatedAt: nowIso } }
      );
      return {
        state: 'error',
        oauthConfigured,
        connectedAccount,
        lastSyncedAt: conn.lastSyncedAt || null,
        lastError: errMsg,
        tasks: [],
      };
    }

    const body = await res.json().catch(() => ({}));
    const rawTasks: any[] = Array.isArray(body?.data) ? body.data : [];

    for (const raw of rawTasks) {
      if (!raw || !raw.gid || raw.completed === true) continue;
      const gid = String(raw.gid);
      if (byGid.has(gid)) continue;

      const dueOn =
        typeof raw.due_on === 'string' && raw.due_on.trim()
          ? raw.due_on.trim()
          : typeof raw.due_at === 'string' && raw.due_at.trim()
          ? raw.due_at.trim().slice(0, 10)
          : null;
      const dueAt =
        typeof raw.due_at === 'string' && raw.due_at.trim()
          ? raw.due_at.trim()
          : null;
      const projectNames = Array.isArray(raw.projects)
        ? raw.projects
            .map((p: any) => (typeof p?.name === 'string' ? p.name.trim() : ''))
            .filter(Boolean)
        : [];
      const permalinkUrl =
        typeof raw.permalink_url === 'string' && raw.permalink_url.trim()
          ? raw.permalink_url.trim()
          : `https://app.asana.com/0/0/${encodeURIComponent(gid)}`;

      byGid.set(gid, {
        gid,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Untitled Asana task',
        dueOn,
        dueAt,
        isOverdue: Boolean(dueOn && dueOn < todayDateStr),
        isDueToday: Boolean(dueOn && dueOn === todayDateStr),
        permalinkUrl,
        workspaceName: ws.name,
        projectNames,
      });
    }
  }

  const sorted = Array.from(byGid.values())
    .sort((a, b) => {
      if (a.dueOn && b.dueOn && a.dueOn !== b.dueOn) {
        return a.dueOn.localeCompare(b.dueOn);
      }
      if (a.dueOn && !b.dueOn) return -1;
      if (!a.dueOn && b.dueOn) return 1;
      return a.name.localeCompare(b.name);
    })
    .slice(0, maxTasks);

  await db.collection(USER_ASANA_CONNECTIONS_COLLECTION).updateOne(
    { ssoUserId },
    {
      $set: {
        status: 'active',
        lastSyncedAt: nowIso,
        lastError: null,
        updatedAt: nowIso,
      },
    }
  );

  return {
    state: 'connected',
    oauthConfigured,
    connectedAccount,
    lastSyncedAt: nowIso,
    lastError: null,
    tasks: sorted,
  };
}
