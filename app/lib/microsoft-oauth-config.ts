import type { Db } from 'mongodb';
import {
  decryptCredentials,
  encryptCredentials,
  isIntegrationEncryptionConfigured,
  type EncryptedBlob,
} from '@/lib/integration-crypto';
import {
  isValidMicrosoftAuthorityTenant,
  normalizeMicrosoftAuthorityTenant,
  type MicrosoftOAuthConfigSource,
  type MicrosoftOAuthPublicStatus,
} from '@/lib/integration-connections';
import { fetchWithRetry } from '@/lib/integration-http';

export const INTEGRATION_OAUTH_APPS_COLLECTION = 'integration_oauth_apps';

const UUID_FORMAT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StoredMicrosoftOAuthAppDoc = {
  provider: 'outlook';
  scope: 'platform' | 'brand';
  brand: string | null;
  clientId: string;
  encryptedSecret: EncryptedBlob;
  authorityTenant: string;
  redirectUri?: string;
  updatedBy: string;
  updatedByEmail?: string;
  updatedAt: string;
};

export type ResolvedMicrosoftOAuthConfig = {
  configured: boolean;
  source: MicrosoftOAuthConfigSource;
  clientId: string;
  clientSecret: string;
  authorityTenant: string;
  redirectUri: string;
  hasBrandOverride: boolean;
  hasPlatformConfig: boolean;
  hasEnvConfig: boolean;
};

export function isUuidFormat(value: string): boolean {
  return UUID_FORMAT_RE.test(value.trim());
}

export function maskOAuthClientId(clientId: string): string {
  const trimmed = clientId.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 12) return `${trimmed.slice(0, 4)}…`;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`;
}

export function resolveCanonicalMicrosoftRedirectUri(fallbackOrigin?: string): string {
  const explicit = (process.env.MICROSOFT_OAUTH_REDIRECT_URI || '').trim();
  if (explicit) return explicit;

  const prodVercelOrigin = (process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim();
  const normalizedVercelOrigin = prodVercelOrigin
    ? `https://${prodVercelOrigin.replace(/^https?:\/\//i, '').replace(/\/$/, '')}`
    : '';

  const baseOrigin = (
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    fallbackOrigin ||
    normalizedVercelOrigin ||
    'https://sales.haho.ai'
  )
    .trim()
    .replace(/\/$/, '');

  return `${baseOrigin}/api/integrations/oauth/callback`;
}

export function validateMicrosoftOAuthAppInput(input: {
  clientId: string;
  clientSecret?: string;
  requireSecret: boolean;
  authorityTenant?: string;
  redirectUri?: string;
}):
  | {
      ok: true;
      clientId: string;
      clientSecret?: string;
      authorityTenant: string;
      redirectUri?: string;
    }
  | { ok: false; error: string } {
  const clientId = (input.clientId || '').trim();
  if (!clientId) {
    return { ok: false, error: 'Application (client) ID is required.' };
  }
  if (!isUuidFormat(clientId)) {
    return {
      ok: false,
      error:
        'Application (client) ID must be a valid Microsoft Entra UUID (for example 11111111-2222-3333-4444-555555555555).',
    };
  }

  const rawSecret = typeof input.clientSecret === 'string' ? input.clientSecret.trim() : '';
  if (input.requireSecret && !rawSecret) {
    return { ok: false, error: 'Client Secret Value is required.' };
  }
  if (rawSecret) {
    if (isUuidFormat(rawSecret)) {
      return {
        ok: false,
        error:
          'Client Secret looks like an Azure Secret ID (UUID). In Microsoft Entra / Azure Portal -> Certificates & secrets, copy the Value column rather than Secret ID.',
      };
    }
    if (rawSecret.length < 10) {
      return {
        ok: false,
        error: 'Client Secret Value appears too short. Paste the full Value generated under Certificates & secrets.',
      };
    }
  }

  const authorityTenant = normalizeMicrosoftAuthorityTenant(input.authorityTenant);
  if (!isValidMicrosoftAuthorityTenant(authorityTenant)) {
    return {
      ok: false,
      error:
        'Directory (tenant) ID must be "common", "organizations", "consumers", a Microsoft Entra Tenant UUID, or a verified domain (e.g. company.onmicrosoft.com).',
    };
  }

  const rawRedirect = (input.redirectUri || '').trim();
  let redirectUri: string | undefined;
  if (rawRedirect) {
    try {
      const parsed = new URL(rawRedirect);
      const isHttps = parsed.protocol === 'https:';
      const isLocalHttp =
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
      if (!isHttps && !isLocalHttp) {
        return {
          ok: false,
          error: 'Redirect URI must use https:// (or http://localhost for local development).',
        };
      }
      redirectUri = parsed.toString();
    } catch {
      return { ok: false, error: 'Redirect URI must be a valid URL.' };
    }
  }

  return {
    ok: true,
    clientId,
    ...(rawSecret ? { clientSecret: rawSecret } : {}),
    authorityTenant,
    ...(redirectUri ? { redirectUri } : {}),
  };
}

export async function verifyMicrosoftAuthorityOpenIdConfig(
  authorityTenant: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const tenant = normalizeMicrosoftAuthorityTenant(authorityTenant);
  const discoveryUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/v2.0/.well-known/openid-configuration`;
  try {
    const res = await fetchWithRetry(discoveryUrl);
    if (!res.ok) {
      return {
        ok: false,
        error: `Microsoft Entra rejected Directory (tenant) ID "${tenant}" (HTTP ${res.status}). Check the Tenant UUID/domain or use "common".`,
      };
    }
    const body = await res.json().catch(() => ({}));
    if (!body || typeof body.authorization_endpoint !== 'string') {
      return {
        ok: false,
        error: `Microsoft OpenID metadata for "${tenant}" was invalid.`,
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Could not reach login.microsoftonline.com to verify Directory (tenant) ID.',
    };
  }
}

let oauthAppsIndexEnsured = false;
async function ensureOAuthAppsIndexes(db: Db): Promise<void> {
  if (oauthAppsIndexEnsured) return;
  try {
    const col = db.collection(INTEGRATION_OAUTH_APPS_COLLECTION);
    if (typeof col.createIndex === 'function') {
      await col.createIndex({ provider: 1, scope: 1, brand: 1 }, { unique: true });
      oauthAppsIndexEnsured = true;
    }
  } catch (err) {
    console.warn('[microsoft-oauth-config] index warning:', err);
  }
}

async function readStoredDoc(
  db: Db | null | undefined,
  scope: 'platform' | 'brand',
  brand: string | null
): Promise<{ doc: StoredMicrosoftOAuthAppDoc; clientSecret: string } | null> {
  if (!db || typeof db.collection !== 'function' || !isIntegrationEncryptionConfigured()) {
    return null;
  }
  try {
    const col = db.collection(INTEGRATION_OAUTH_APPS_COLLECTION);
    if (!col || typeof col.findOne !== 'function') return null;
    const raw = (await col.findOne({
      provider: 'outlook',
      scope,
      brand,
    })) as StoredMicrosoftOAuthAppDoc | null;
    if (!raw || !raw.clientId || !raw.encryptedSecret) return null;
    const decrypted = decryptCredentials<{ clientSecret: string }>(raw.encryptedSecret);
    if (!decrypted?.clientSecret) return null;
    return { doc: raw, clientSecret: decrypted.clientSecret.trim() };
  } catch {
    return null;
  }
}

export async function resolveMicrosoftOAuthConfig(
  db: Db | null | undefined,
  options?: { brand?: string | null; fallbackOrigin?: string }
): Promise<ResolvedMicrosoftOAuthConfig> {
  const brand = options?.brand ? options.brand.trim() : null;
  const defaultRedirect = resolveCanonicalMicrosoftRedirectUri(options?.fallbackOrigin);

  const envClientId = (process.env.MICROSOFT_OAUTH_CLIENT_ID || '').trim();
  const envClientSecret = (process.env.MICROSOFT_OAUTH_CLIENT_SECRET || '').trim();
  const envAuthorityTenant = normalizeMicrosoftAuthorityTenant(process.env.MICROSOFT_OAUTH_TENANT_ID);
  const hasEnvConfig = Boolean(envClientId && envClientSecret && defaultRedirect);

  const [brandEntry, platformEntry] = await Promise.all([
    brand ? readStoredDoc(db, 'brand', brand) : Promise.resolve(null),
    readStoredDoc(db, 'platform', null),
  ]);

  const hasBrandOverride = Boolean(brandEntry);
  const hasPlatformConfig = Boolean(platformEntry);

  if (brandEntry) {
    return {
      configured: true,
      source: 'brand_db',
      clientId: brandEntry.doc.clientId.trim(),
      clientSecret: brandEntry.clientSecret,
      authorityTenant: normalizeMicrosoftAuthorityTenant(brandEntry.doc.authorityTenant),
      redirectUri: (brandEntry.doc.redirectUri || '').trim() || defaultRedirect,
      hasBrandOverride,
      hasPlatformConfig,
      hasEnvConfig,
    };
  }

  if (platformEntry) {
    return {
      configured: true,
      source: 'platform_db',
      clientId: platformEntry.doc.clientId.trim(),
      clientSecret: platformEntry.clientSecret,
      authorityTenant: normalizeMicrosoftAuthorityTenant(platformEntry.doc.authorityTenant),
      redirectUri: (platformEntry.doc.redirectUri || '').trim() || defaultRedirect,
      hasBrandOverride,
      hasPlatformConfig,
      hasEnvConfig,
    };
  }

  if (hasEnvConfig) {
    return {
      configured: true,
      source: 'env',
      clientId: envClientId,
      clientSecret: envClientSecret,
      authorityTenant: envAuthorityTenant,
      redirectUri: defaultRedirect,
      hasBrandOverride,
      hasPlatformConfig,
      hasEnvConfig,
    };
  }

  return {
    configured: false,
    source: 'none',
    clientId: '',
    clientSecret: '',
    authorityTenant: envAuthorityTenant || 'common',
    redirectUri: defaultRedirect,
    hasBrandOverride,
    hasPlatformConfig,
    hasEnvConfig,
  };
}

export async function isMicrosoftOAuthReady(
  db: Db | null | undefined,
  options?: { brand?: string | null; fallbackOrigin?: string }
): Promise<boolean> {
  const cfg = await resolveMicrosoftOAuthConfig(db, options);
  return cfg.configured;
}

export async function getPublicMicrosoftOAuthStatus(
  db: Db | null | undefined,
  options?: {
    brand?: string | null;
    fallbackOrigin?: string;
    canManageBrand?: boolean;
    canManagePlatform?: boolean;
  }
): Promise<MicrosoftOAuthPublicStatus> {
  const cfg = await resolveMicrosoftOAuthConfig(db, {
    brand: options?.brand,
    fallbackOrigin: options?.fallbackOrigin,
  });
  return {
    configured: cfg.configured,
    source: cfg.source,
    clientId: cfg.source === 'brand_db' || cfg.source === 'platform_db' ? cfg.clientId : '',
    clientIdMasked: maskOAuthClientId(cfg.clientId),
    hasStoredSecret: cfg.source === 'brand_db' || cfg.source === 'platform_db',
    authorityTenant: cfg.authorityTenant,
    redirectUri: cfg.redirectUri,
    hasBrandOverride: cfg.hasBrandOverride,
    hasPlatformConfig: cfg.hasPlatformConfig,
    hasEnvConfig: cfg.hasEnvConfig,
    ...(typeof options?.canManageBrand === 'boolean' ? { canManageBrand: options.canManageBrand } : {}),
    ...(typeof options?.canManagePlatform === 'boolean'
      ? { canManagePlatform: options.canManagePlatform }
      : {}),
  };
}

export async function upsertMicrosoftOAuthAppConfig(
  db: Db,
  params: {
    scope: 'platform' | 'brand';
    brand?: string | null;
    clientId: string;
    clientSecret?: string;
    authorityTenant: string;
    redirectUri?: string;
    updatedBy: string;
    updatedByEmail?: string;
  }
): Promise<void> {
  await ensureOAuthAppsIndexes(db);
  const targetBrand = params.scope === 'brand' ? (params.brand || '').trim() : null;
  if (params.scope === 'brand' && !targetBrand) {
    throw new Error('Brand slug is required for workspace-scoped Microsoft OAuth configuration.');
  }

  let secretToStore = (params.clientSecret || '').trim();
  if (!secretToStore) {
    const existing = await readStoredDoc(db, params.scope, targetBrand);
    if (!existing?.clientSecret) {
      throw new Error('Client Secret Value is required when creating a new Microsoft OAuth configuration.');
    }
    secretToStore = existing.clientSecret;
  }

  const encryptedSecret = encryptCredentials({ clientSecret: secretToStore });
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = {
    clientId: params.clientId.trim(),
    encryptedSecret,
    authorityTenant: normalizeMicrosoftAuthorityTenant(params.authorityTenant),
    updatedBy: params.updatedBy,
    updatedAt: now,
  };
  if (params.updatedByEmail) $set.updatedByEmail = params.updatedByEmail;
  if (params.redirectUri && params.redirectUri.trim()) {
    $set.redirectUri = params.redirectUri.trim();
  }

  const updateDoc: Record<string, unknown> = {
    $set,
    $setOnInsert: {
      provider: 'outlook',
      scope: params.scope,
      brand: targetBrand,
    },
  };
  if (!params.redirectUri || !params.redirectUri.trim()) {
    updateDoc.$unset = { redirectUri: '' };
  }

  await db.collection(INTEGRATION_OAUTH_APPS_COLLECTION).updateOne(
    { provider: 'outlook', scope: params.scope, brand: targetBrand },
    updateDoc,
    { upsert: true }
  );
}

export async function deleteMicrosoftOAuthAppConfig(
  db: Db,
  params: { scope: 'platform' | 'brand'; brand?: string | null }
): Promise<boolean> {
  const targetBrand = params.scope === 'brand' ? (params.brand || '').trim() : null;
  const res = await db.collection(INTEGRATION_OAUTH_APPS_COLLECTION).deleteOne({
    provider: 'outlook',
    scope: params.scope,
    brand: targetBrand,
  });
  return res.deletedCount > 0;
}
