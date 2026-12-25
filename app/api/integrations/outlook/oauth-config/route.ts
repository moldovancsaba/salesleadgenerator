import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import { requireBrandAdminSession, requireSuperAdminSession } from '@/lib/session';
import { resolveBrand } from '@/app/lib/brand';
import { isSuperAdminEmail } from '@/lib/sso-access';
import {
  deleteMicrosoftOAuthAppConfig,
  getPublicMicrosoftOAuthStatus,
  upsertMicrosoftOAuthAppConfig,
  validateMicrosoftOAuthAppInput,
  verifyMicrosoftAuthorityOpenIdConfig,
} from '@/app/lib/microsoft-oauth-config';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawBrand = searchParams.get('brand') || undefined;
  const brand = rawBrand ? await resolveBrand(rawBrand) : null;

  if (rawBrand && !brand) {
    return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
  }

  const claimsOrRes = brand
    ? await requireBrandAdminSession(request, brand)
    : await requireSuperAdminSession(request);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const client = await clientPromise;
  const db = client.db();
  const reqOrigin = new URL(request.url).origin;
  const isSuper = isSuperAdminEmail(claimsOrRes.email);

  const status = await getPublicMicrosoftOAuthStatus(db, {
    brand,
    fallbackOrigin: reqOrigin,
    canManageBrand: Boolean(brand),
    canManagePlatform: isSuper,
  });

  return NextResponse.json({ ok: true, microsoftOAuth: status });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const scope: 'platform' | 'brand' = body?.scope === 'platform' ? 'platform' : 'brand';
  const rawBrand = typeof body?.brand === 'string' ? body.brand.trim() : '';
  const brand = scope === 'brand' ? await resolveBrand(rawBrand || undefined) : null;

  if (scope === 'brand' && !brand) {
    return NextResponse.json({ error: 'Valid workspace brand is required for workspace scope.' }, { status: 400 });
  }

  const claimsOrRes =
    scope === 'platform'
      ? await requireSuperAdminSession(request)
      : await requireBrandAdminSession(request, brand!);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isIntegrationEncryptionConfigured()) {
    return NextResponse.json(
      { error: 'Credential encryption is not configured on the server (INTEGRATION_CREDENTIALS_ENCRYPTION_KEY).' },
      { status: 503 }
    );
  }
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const client = await clientPromise;
  const db = client.db();
  const reqOrigin = new URL(request.url).origin;

  const existingStatus = await getPublicMicrosoftOAuthStatus(db, {
    brand: scope === 'brand' ? brand : null,
    fallbackOrigin: reqOrigin,
  });
  const alreadyHasSecretForScope =
    scope === 'brand' ? existingStatus.hasBrandOverride : existingStatus.hasPlatformConfig;

  const validation = validateMicrosoftOAuthAppInput({
    clientId: typeof body?.clientId === 'string' ? body.clientId : '',
    clientSecret: typeof body?.clientSecret === 'string' ? body.clientSecret : '',
    requireSecret: !alreadyHasSecretForScope,
    authorityTenant: typeof body?.authorityTenant === 'string' ? body.authorityTenant : undefined,
    redirectUri: typeof body?.redirectUri === 'string' ? body.redirectUri : undefined,
  });

  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const discoveryCheck = await verifyMicrosoftAuthorityOpenIdConfig(validation.authorityTenant);
  if (!discoveryCheck.ok) {
    return NextResponse.json({ error: discoveryCheck.error }, { status: 422 });
  }

  await upsertMicrosoftOAuthAppConfig(db, {
    scope,
    brand: scope === 'brand' ? brand : null,
    clientId: validation.clientId,
    clientSecret: validation.clientSecret,
    authorityTenant: validation.authorityTenant,
    redirectUri: validation.redirectUri,
    updatedBy: claimsOrRes.sub,
    updatedByEmail: claimsOrRes.email,
  });

  const isSuper = isSuperAdminEmail(claimsOrRes.email);
  const updated = await getPublicMicrosoftOAuthStatus(db, {
    brand: scope === 'brand' ? brand : (rawBrand ? await resolveBrand(rawBrand) : null),
    fallbackOrigin: reqOrigin,
    canManageBrand: true,
    canManagePlatform: isSuper,
  });

  return NextResponse.json({ ok: true, microsoftOAuth: updated });
}

export async function DELETE(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const body = await request.json().catch(() => ({}));
  const scopeRaw = searchParams.get('scope') || body?.scope;
  const scope: 'platform' | 'brand' = scopeRaw === 'platform' ? 'platform' : 'brand';
  const rawBrand = searchParams.get('brand') || (typeof body?.brand === 'string' ? body.brand : '');
  const brand = scope === 'brand' ? await resolveBrand(rawBrand || undefined) : null;

  if (scope === 'brand' && !brand) {
    return NextResponse.json({ error: 'Valid workspace brand is required for workspace scope.' }, { status: 400 });
  }

  const claimsOrRes =
    scope === 'platform'
      ? await requireSuperAdminSession(request)
      : await requireBrandAdminSession(request, brand!);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const client = await clientPromise;
  const db = client.db();
  const deleted = await deleteMicrosoftOAuthAppConfig(db, {
    scope,
    brand: scope === 'brand' ? brand : null,
  });

  const reqOrigin = new URL(request.url).origin;
  const isSuper = isSuperAdminEmail(claimsOrRes.email);
  const updated = await getPublicMicrosoftOAuthStatus(db, {
    brand: scope === 'brand' ? brand : (rawBrand ? await resolveBrand(rawBrand) : null),
    fallbackOrigin: reqOrigin,
    canManageBrand: true,
    canManagePlatform: isSuper,
  });

  return NextResponse.json({ ok: true, deleted, microsoftOAuth: updated });
}
