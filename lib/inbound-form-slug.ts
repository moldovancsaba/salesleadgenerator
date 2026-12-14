import 'server-only';
import type { Db } from 'mongodb';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand, type Brand } from '@/app/lib/brand';
import {
  INBOUND_FORM_SLUG_RE,
  normalizeInboundFormSlugInput,
  effectiveInboundFormSlug,
} from '@/app/lib/sales-settings';

const COMPANY_SETTINGS_COLLECTION = 'company_settings';

export type InboundFormSlugValidationResult =
  | { ok: true; slug: string }
  | { ok: false; status: 400 | 409; error: string };

// Validates a candidate custom form slug for `brand`, rejecting malformed slugs
// (400), slugs reserved by another client workspace slug/alias (409), and slugs
// already claimed by another workspace's `company_settings.inboundFormSlug` (409)
// (issue 369).
export async function validateCustomInboundFormSlugForBrand(
  db: Db,
  brand: Brand,
  rawSlug: unknown
): Promise<InboundFormSlugValidationResult> {
  if (rawSlug === undefined || rawSlug === null) {
    return { ok: true, slug: '' };
  }
  const trimmed = typeof rawSlug === 'string' ? rawSlug.trim() : '';
  if (!trimmed) {
    return { ok: true, slug: '' };
  }

  const candidate = normalizeInboundFormSlugInput(trimmed).replace(/-+$/, '');
  if (!INBOUND_FORM_SLUG_RE.test(candidate)) {
    return {
      ok: false,
      status: 400,
      error: 'Form slug must be 2–64 lowercase letters, numbers, or hyphens (starting and ending with a letter or number)',
    };
  }

  // Setting the slug to the workspace's own canonical slug resets to default cleanly
  if (candidate === brand) {
    return { ok: true, slug: '' };
  }

  const reservedByBrand = await resolveBrand(candidate);
  if (reservedByBrand && reservedByBrand !== brand) {
    return {
      ok: false,
      status: 409,
      error: `Form slug "${candidate}" is reserved by client workspace "${reservedByBrand}"`,
    };
  }

  const existing = await db.collection(COMPANY_SETTINGS_COLLECTION).findOne(
    { brand: { $ne: brand }, inboundFormSlug: candidate },
    { projection: { brand: 1 } }
  );
  if (existing?.brand) {
    return {
      ok: false,
      status: 409,
      error: `Form slug "${candidate}" is already used by workspace "${existing.brand}"`,
    };
  }

  return { ok: true, slug: candidate };
}

// Resolves a `/forms/<slug>` or `/api/forms/<slug>/submit` route parameter to
// its canonical `Brand`: checks `resolveBrand(param)` first (since custom form
// slugs are guaranteed disjoint from brand slugs/aliases, avoiding an extra
// Mongo lookup on canonical `/api/forms/<brand>/submit` paths), and when not a
// brand slug/alias, resolves via `company_settings.inboundFormSlug` (issue 369).
export async function resolveBrandForInboundForm(
  rawParam: string | undefined | null
): Promise<Brand | null> {
  const param = String(rawParam || '').trim().toLowerCase();
  if (!param) return null;

  const directBrand = await resolveBrand(param);
  if (directBrand) return directBrand;

  if (isMongoConfigured()) {
    try {
      const client = await clientPromise;
      const db = client.db();
      const customMatch = await db.collection(COMPANY_SETTINGS_COLLECTION).findOne(
        { inboundFormSlug: param },
        { projection: { brand: 1 } }
      );
      if (customMatch?.brand && typeof customMatch.brand === 'string') {
        const verified = await resolveBrand(customMatch.brand);
        if (verified) return verified;
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function getEffectiveInboundFormSlugForBrand(
  brand: Brand,
  tenantId = 'default'
): Promise<string> {
  if (isMongoConfigured()) {
    try {
      const client = await clientPromise;
      const db = client.db();
      const doc = await db.collection(COMPANY_SETTINGS_COLLECTION).findOne(
        { brand, tenantId },
        { projection: { inboundFormSlug: 1 } }
      );
      return effectiveInboundFormSlug(brand, doc?.inboundFormSlug);
    } catch {
      return brand;
    }
  }
  return brand;
}
