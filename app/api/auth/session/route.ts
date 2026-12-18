import { NextRequest, NextResponse } from 'next/server';
import { errors as joseErrors } from 'jose';
import { getPermission, verifyIdToken, type SsoIdTokenClaims } from '@/lib/sso';
import { refreshSessionTokensDeduplicated, setSsoSessionCookies } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAccessibleBrands, getUserAccess, isSuperAdminEmail } from '@/lib/sso-access';
import { getAllBrandConfigs } from '@/app/lib/brand';

// Read-only — never upserts (that only happens once, on login, in
// app/api/oauth/callback/route.ts). Called on every page's session check
// once AuthProvider is mounted, so no write per read.
async function buildSessionBody(claims: SsoIdTokenClaims, accessToken: string) {
  const permission = await getPermission(claims.sub, accessToken);

  // Issue #195 — resolved once here (this route already has DB access) and
  // threaded through: `allBrands` as the explicit parameter
  // getAccessibleBrands() now needs (keeps that function sync/DB-free, see
  // lib/sso-access.ts), and `brandLabels` so app/components/AppNav.tsx (a
  // Client Component, can't call the Mongo-backed brand accessors itself)
  // can render every configured brand's label without its own BRAND_CONFIG
  // import. Every brand's label ships regardless of the viewer's own
  // access — access is enforced elsewhere, this is purely "what is this
  // brand called," same visibility the old static BRAND_CONFIG import gave.
  const brandConfigs = await getAllBrandConfigs();
  const allBrands = Object.keys(brandConfigs);
  const brandLabels: Record<string, string> = {};
  for (const [slug, config] of Object.entries(brandConfigs)) brandLabels[slug] = config.label;

  let accessibleBrands: string[] = [];
  let hasSeenTour = false;
  let preferredStartScreen: string | null = null;
  let hideNeedsReplyByBrand: Record<string, boolean> = {};
  let orgRoles: Record<string, 'admin' | 'user'> = {};
  if (isMongoConfigured()) {
    const client = await clientPromise;
    const db = client.db();
    const record = await getUserAccess(db, claims.sub);
    accessibleBrands = getAccessibleBrands(claims.email, record?.orgAccess, allBrands);
    hasSeenTour = Boolean(record?.tourSeenAt);
    preferredStartScreen = record?.preferredStartScreen ?? null;
    hideNeedsReplyByBrand = record?.hideNeedsReplyByBrand ?? {};
    orgRoles = (record?.orgAccess as Record<string, 'admin' | 'user'>) ?? {};
  } else if (isSuperAdminEmail(claims.email)) {
    // No DB configured (local dev without MONGODB_URI) — a super admin
    // still needs to see something rather than an empty nav, since
    // orgAccess can't be read at all in that state.
    accessibleBrands = getAccessibleBrands(claims.email, undefined, allBrands);
  }

  return {
    user: { id: claims.sub, email: claims.email, name: claims.name, emailVerified: claims.email_verified },
    permission,
    accessibleBrands,
    brandLabels,
    orgRoles,
    isSuperAdmin: isSuperAdminEmail(claims.email),
    hasSeenTour,
    preferredStartScreen,
    hideNeedsReplyByBrand,
  };
}

const UNAUTHENTICATED_BODY = {
  user: null,
  permission: null,
  accessibleBrands: [],
  brandLabels: {},
  orgRoles: {},
  isSuperAdmin: false,
  hasSeenTour: false,
  preferredStartScreen: null,
  hideNeedsReplyByBrand: {},
};

export async function GET(request: NextRequest) {
  const idToken = request.cookies.get('sso_id_token')?.value;
  const accessToken = request.cookies.get('sso_access_token')?.value;
  const refreshToken = request.cookies.get('sso_refresh_token')?.value;

  if (!idToken && !refreshToken) {
    return NextResponse.json(UNAUTHENTICATED_BODY, { status: 401 });
  }

  let shouldAttemptRefresh = !idToken || !accessToken;
  if (idToken && accessToken) {
    try {
      const claims = await verifyIdToken(idToken);
      return NextResponse.json(await buildSessionBody(claims, accessToken));
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired && refreshToken) {
        shouldAttemptRefresh = true;
      } else {
        console.error('[api/auth/session] verification failed:', error);
      }
    }
  }

  if (shouldAttemptRefresh && refreshToken) {
    const refreshed = await refreshSessionTokensDeduplicated(refreshToken);
    if (refreshed) {
      try {
        const body = await buildSessionBody(refreshed.claims, refreshed.tokens.access_token);
        const response = NextResponse.json(body);
        setSsoSessionCookies(response.cookies, refreshed.tokens);
        return response;
      } catch (sessionError) {
        console.error('[api/auth/session] refreshed session build failed:', sessionError);
      }
    }
  }

  const response = NextResponse.json(UNAUTHENTICATED_BODY, { status: 401 });
  response.cookies.delete('sso_access_token');
  response.cookies.delete('sso_id_token');
  response.cookies.delete('sso_refresh_token');
  return response;
}
