import { NextRequest, NextResponse } from 'next/server';
import { resolveSessionFromIdToken } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { listUserConnections, isGoogleOAuthConfigured } from '@/app/lib/integration-store';
import { getPublicMicrosoftOAuthStatus } from '@/app/lib/microsoft-oauth-config';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import { resolveBrand } from '@/app/lib/brand';
import { getRoleForBrand, getUserAccess, isSuperAdminEmail } from '@/lib/sso-access';

// Issue 247: Self-service endpoint for a logged-in rep to list their own
// personal integrations (Gmail & Microsoft Outlook connections).
export async function GET(request: NextRequest) {
  const claims = await resolveSessionFromIdToken(
    request.cookies.get('sso_id_token')?.value,
    request.cookies.get('sso_refresh_token')?.value
  );
  if (!claims) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const rawBrand = searchParams.get('brand') || undefined;
  const brand = rawBrand ? await resolveBrand(rawBrand) : null;

  const client = await clientPromise;
  const db = client.db();
  const reqOrigin = new URL(request.url).origin;

  const isSuper = isSuperAdminEmail(claims.email);
  let canManageBrand = isSuper;
  if (!isSuper && brand) {
    const accessRecord = await getUserAccess(db, claims.sub).catch(() => null);
    canManageBrand = getRoleForBrand(claims.email, accessRecord?.orgAccess, brand) === 'admin';
  }

  const [connections, microsoftOAuth] = await Promise.all([
    listUserConnections(db, claims.sub),
    getPublicMicrosoftOAuthStatus(db, {
      brand,
      fallbackOrigin: reqOrigin,
      canManageBrand: Boolean(brand) && canManageBrand,
      canManagePlatform: isSuper,
    }),
  ]);

  return NextResponse.json({
    connections,
    configured: {
      google: isGoogleOAuthConfigured(),
      microsoft: microsoftOAuth.configured,
      encryption: isIntegrationEncryptionConfigured(),
    },
    microsoftOAuth,
  });
}

export const dynamic = 'force-dynamic';
