import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { errors as joseErrors } from 'jose';
import type { SsoIdTokenClaims, SsoTokenResponse } from './sso';
import { refreshTokens, verifyIdToken } from './sso';
import { isSuperAdminEmail, getUserAccess, getAccessibleBrands, getRoleForBrand } from './sso-access';
import { isMongoConfigured, getClientPromise } from './mongodb';
import { getAllBrandConfigs } from '@/app/lib/brand';
import { recordLegacyKeyUse } from './legacy-key-usage';

export const SSO_SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days
const REFRESH_GRACE_WINDOW_MS = 15_000;

export type RefreshedSsoSession = {
  tokens: SsoTokenResponse;
  claims: SsoIdTokenClaims;
};

type CookieSetterTarget = {
  set: (
    name: string,
    value: string,
    options: {
      httpOnly: boolean;
      secure: boolean;
      sameSite: 'lax';
      path: string;
      maxAge: number;
    },
  ) => unknown;
};

export function setSsoSessionCookies(target: CookieSetterTarget, tokens: SsoTokenResponse): void {
  const secureCookie = process.env.NODE_ENV === 'production';
  const baseOpts = {
    httpOnly: true,
    secure: secureCookie,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SSO_SESSION_COOKIE_MAX_AGE,
  };
  target.set('sso_access_token', tokens.access_token, baseOpts);
  target.set('sso_id_token', tokens.id_token, baseOpts);
  if (tokens.refresh_token) {
    target.set('sso_refresh_token', tokens.refresh_token, baseOpts);
  }
}

const inflightRefreshes = new Map<string, Promise<RefreshedSsoSession | null>>();
const recentRefreshes = new Map<string, { value: RefreshedSsoSession; expiresAt: number }>();

export function clearSessionRefreshCacheForTests(): void {
  inflightRefreshes.clear();
  recentRefreshes.clear();
}

export async function refreshSessionTokensDeduplicated(refreshToken: string): Promise<RefreshedSsoSession | null> {
  const now = Date.now();
  const cached = recentRefreshes.get(refreshToken);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }
  if (cached) {
    recentRefreshes.delete(refreshToken);
  }

  const existing = inflightRefreshes.get(refreshToken);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<RefreshedSsoSession | null> => {
    try {
      const tokens = await refreshTokens(refreshToken);
      const claims = await verifyIdToken(tokens.id_token);
      const result: RefreshedSsoSession = { tokens, claims };
      recentRefreshes.set(refreshToken, {
        value: result,
        expiresAt: Date.now() + REFRESH_GRACE_WINDOW_MS,
      });
      return result;
    } catch {
      return null;
    } finally {
      inflightRefreshes.delete(refreshToken);
    }
  })();

  inflightRefreshes.set(refreshToken, task);
  return task;
}

async function readRefreshTokenFromRequestScope(): Promise<string | undefined> {
  try {
    const cookieStore = await cookies();
    return cookieStore.get('sso_refresh_token')?.value;
  } catch {
    return undefined;
  }
}

async function tryPersistRefreshedCookiesInRequestScope(tokens: SsoTokenResponse): Promise<void> {
  try {
    const cookieStore = await cookies();
    setSsoSessionCookies(cookieStore, tokens);
  } catch {
    // Expected during Server Component render or standalone unit tests outside a mutable Route Handler cookie store.
  }
}

// Shared core so Route Handlers (NextRequest.cookies) and Server Components
// (next/headers cookies()) verify identically and seamlessly recover expired or
// maxAge-evicted sso_id_token cookies whenever a valid 30-day sso_refresh_token
// is available (issue 382). Malformed or signature-invalid JWTs fail closed
// immediately without attempting a refresh.
export async function resolveSessionFromIdToken(
  idToken: string | undefined,
  explicitRefreshToken?: string | undefined,
): Promise<SsoIdTokenClaims | null> {
  if (idToken) {
    try {
      return await verifyIdToken(idToken);
    } catch (error) {
      if (!(error instanceof joseErrors.JWTExpired)) {
        return null;
      }
    }
  }

  const refreshToken =
    explicitRefreshToken !== undefined
      ? explicitRefreshToken
      : await readRefreshTokenFromRequestScope();

  if (!refreshToken) return null;

  const refreshed = await refreshSessionTokensDeduplicated(refreshToken);
  if (!refreshed) return null;

  await tryPersistRefreshedCookiesInRequestScope(refreshed.tokens);
  return refreshed.claims;
}

// Session-based auth for the human admin UI (app/api/admin/users/*) —
// deliberately separate from lib/api-auth.ts's requireApiKey, which is the
// machine-to-machine scheme for the external research agent's writes and
// has no concept of "who is this person." Returns the verified claims on
// success, or the NextResponse to return immediately on failure.
export async function requireSuperAdminSession(request: NextRequest): Promise<SsoIdTokenClaims | NextResponse> {
  const idToken = request.cookies.get('sso_id_token')?.value;
  const refreshToken = request.cookies.get('sso_refresh_token')?.value;
  const claims = await resolveSessionFromIdToken(idToken, refreshToken);
  if (!claims) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  if (!isSuperAdminEmail(claims.email)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  return claims;
}

// Workspace-scoped admin gate (client delivery 20): a super admin, or a user
// whose own role for exactly this brand is 'admin'. Used by the research
// prompt and duplicate-review routes so a client's designated admin can run
// their own workspace without platform-wide rights. A brand-admin of one
// workspace never passes for another, and an ordinary 'user' role never passes.
// Accepts either a resolved brand string or a lazy resolver (for reviewId-
// indexed routes) so session verification (401) always fires before any DB read.
export async function requireBrandAdminSession(
  request: NextRequest,
  brandOrResolver: string | (() => Promise<string | NextResponse>),
): Promise<SsoIdTokenClaims | NextResponse> {
  const idToken = request.cookies.get('sso_id_token')?.value;
  const refreshToken = request.cookies.get('sso_refresh_token')?.value;
  const claims = await resolveSessionFromIdToken(idToken, refreshToken);
  if (!claims) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  const resolvedBrand = typeof brandOrResolver === 'function' ? await brandOrResolver() : brandOrResolver;
  if (resolvedBrand instanceof NextResponse) return resolvedBrand;
  if (isSuperAdminEmail(claims.email)) return claims;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Access control not configured' }, { status: 503 });
  }
  const client = await getClientPromise();
  const record = await getUserAccess(client.db(), claims.sub);
  if (getRoleForBrand(claims.email, record?.orgAccess, resolvedBrand) !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  return claims;
}

// x-api-key OR an authenticated session that has access to at least one
// brand (issue 229; before that any verified login passed), with no
// specific-brand or admin check —
// for global (not brand-scoped) config that any brand-authorized user may
// write, distinct from requireSuperAdminSession (admin-only) above and
// lib/require-brand-access-api.ts's requireBrandAccessApi (brand-scoped).
// Issue 192: PUT /api/settings is called from app/forecast/[brand]/
// forecast-client.tsx by any brand-authorized user (saveWeights,
// handleCalibrationModeChange) — not an admin-only flow — so
// requireSuperAdminSession would wrongly 403 a legitimate in-app caller.
// Local hasValidApiKey rather than lib/api-auth.ts's requireApiKey: that
// helper fails open when SLG_API_KEY is unset, which would silently defeat
// the session check below on this combined-auth path (same reasoning as
// requireBrandAccessApi's own local copy of this check).
function hasValidApiKey(request: NextRequest): boolean {
  const configuredKey = process.env.SLG_API_KEY || '';
  if (!configuredKey) return false;
  return request.headers.get('x-api-key') === configuredKey;
}

export async function requireApiKeyOrSession(request: NextRequest): Promise<NextResponse | null> {
  if (hasValidApiKey(request)) {
    recordLegacyKeyUse(request);
    return null;
  }

  const idToken = request.cookies.get('sso_id_token')?.value;
  const refreshToken = request.cookies.get('sso_refresh_token')?.value;
  const claims = await resolveSessionFromIdToken(idToken, refreshToken);
  if (!claims || !claims.email) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  // Issue 229: a verified login alone is not enough — the SSO server lets
  // anyone sign in, and a user nobody has granted a brand to landed on the
  // welcome page but could still write global scoring config. The session
  // must now reach at least one brand (super admins always do).
  if (isSuperAdminEmail(claims.email)) return null;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Access control not configured' }, { status: 503 });
  }
  const client = await getClientPromise();
  const record = await getUserAccess(client.db(), claims.sub);
  const brands = getAccessibleBrands(claims.email, record?.orgAccess, Object.keys(await getAllBrandConfigs()));
  if (brands.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return null;
}
