import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import {
  getAllBrandConfigs, getAllBrandRecords, createBrand, CURRENCY_CODES, FALLBACK_BRAND_CONFIG,
  MANAGEMENT_SERVICE_CLIENTS,
  type BrandRecord, type ForecastModel, type BrandSalesVocabulary,
} from '@/app/lib/brand';
import { CLIENT_SLUG_RE, CLIENT_FORECAST_MODELS, sanitizeStringArray, parseCurrency, parseSalesVocabulary } from '@/lib/admin-client-input';
import { bootstrapNewClientWorkspace } from '@/lib/client-onboarding';

// Issue #196 — the actual "add a client" surface on top of issue #195's
// Mongo-backed brand registry. Super-admin-only, session-based (a human
// clicking around /admin/clients), same requireSuperAdminSession gate as
// every other /api/admin/* route a human uses.

const SLUG_RE = CLIENT_SLUG_RE;
const FORECAST_MODELS: ForecastModel[] = CLIENT_FORECAST_MODELS;

export async function GET(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  // Persisted records carry createdAt/createdBy/updatedAt. When the registry
  // collection is empty the built-in fallback list is shown read-only
  // (`persisted: false`) because there is nothing to edit or delete yet.
  const builtinSlugs = Object.keys(FALLBACK_BRAND_CONFIG);
  const records = await getAllBrandRecords();
  if (records.length > 0) {
    const brands = records.sort((a, b) => a.slug.localeCompare(b.slug));
    const existingSlugs = new Set(brands.map((b) => b.slug));
    const missingBuiltins = builtinSlugs.filter((s) => !existingSlugs.has(s));
    return NextResponse.json({ brands, persisted: true, missingBuiltins });
  }
  const all = await getAllBrandConfigs();
  const brands = Object.entries(all)
    .map(([slug, config]) => ({ slug, ...config }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  return NextResponse.json({ brands, persisted: false, missingBuiltins: builtinSlugs });
}

export async function POST(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));

  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug)) {
    return NextResponse.json({ error: 'slug must be 2-32 lowercase letters, numbers, or hyphens, starting with a letter' }, { status: 400 });
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label) {
    return NextResponse.json({ error: 'label is required' }, { status: 400 });
  }

  const currency = parseCurrency(body.currency);
  if (!currency) {
    return NextResponse.json({ error: `currency must be one of: ${CURRENCY_CODES.join(', ')}` }, { status: 400 });
  }

  const forecastModel: ForecastModel = FORECAST_MODELS.includes(body.forecastModel)
    ? body.forecastModel
    : 'dealSizeBand';

  // Own slug always included, whatever else the admin adds/removes — the
  // unique multikey index on `aliases` (app/lib/brand.ts's ensureBrandIndexes)
  // depends on every brand's own slug being present in its own aliases array.
  const aliases = Array.from(new Set([slug, ...sanitizeStringArray(body.aliases)]));
  const ownNameTerms = Array.from(new Set([slug, ...sanitizeStringArray(body.ownNameTerms)]));

  const fromEmail = typeof body.fromEmail === 'string' && body.fromEmail.trim() ? body.fromEmail.trim() : undefined;

  const validMgmt = new Set(MANAGEMENT_SERVICE_CLIENTS.map((c) => c.value));
  let connectedManagementService: string | undefined;
  if (typeof body.connectedManagementService === 'string' && body.connectedManagementService.trim()) {
    const mgmt = body.connectedManagementService.trim().toLowerCase();
    if (!validMgmt.has(mgmt)) {
      return NextResponse.json({ error: `Unsupported management service "${mgmt}"` }, { status: 400 });
    }
    connectedManagementService = mgmt;
  }
  const needsEnrichment = typeof body.needsEnrichment === 'boolean' ? body.needsEnrichment : true;
  const needsLeadGeneration = connectedManagementService
    ? false
    : (typeof body.needsLeadGeneration === 'boolean' ? body.needsLeadGeneration : true);

  const salesVocabulary: BrandSalesVocabulary | undefined = parseSalesVocabulary(body.salesVocabulary);

  // Fast, friendly pre-check — the unique index below is the real
  // correctness guarantee under concurrent submissions (TOCTOU), this just
  // avoids a raw driver error for the common, non-racing case.
  const existing = await getAllBrandConfigs();
  if (existing[slug]) {
    return NextResponse.json({ error: `A brand with slug "${slug}" already exists` }, { status: 409 });
  }
  for (const [existingSlug, config] of Object.entries(existing)) {
    const collidingAlias = config.aliases.find((a) => aliases.includes(a));
    if (collidingAlias) {
      return NextResponse.json({ error: `Alias "${collidingAlias}" already belongs to brand "${existingSlug}"` }, { status: 409 });
    }
  }

  const now = new Date().toISOString();
  const record: BrandRecord = {
    slug,
    label,
    dbCollection: `${slug}_leads`,
    apiPrefix: '/api/leads',
    currency,
    aliases,
    ownNameTerms,
    forecastModel,
    ...(salesVocabulary ? { salesVocabulary } : {}),
    ...(fromEmail ? { fromEmail } : {}),
    needsLeadGeneration,
    needsEnrichment,
    ...(connectedManagementService ? { connectedManagementService } : {}),
    createdAt: now,
    createdBy: claimsOrResponse.email || 'unknown',
    updatedAt: now,
  };

  try {
    await createBrand(record);
  } catch (err: any) {
    if (err?.code === 11000 || /E11000/.test(String(err?.message))) {
      return NextResponse.json({ error: 'Slug or alias already in use (a concurrent request created it first)' }, { status: 409 });
    }
    console.error('[API:admin/clients] POST error:', err);
    return NextResponse.json({ error: 'Failed to create brand' }, { status: 500 });
  }

  // Provision initial company_settings, creator admin orgAccess, and starter
  // discovery/enrichment prompts so the new workspace is usable immediately (issue 368).
  try {
    const client = await clientPromise;
    await bootstrapNewClientWorkspace(client.db(), {
      slug,
      label,
      currency,
      creatorEmail: claimsOrResponse.email,
      now,
    });
  } catch (bootstrapErr) {
    console.error('[API:admin/clients] workspace bootstrap warning:', bootstrapErr);
  }

  return NextResponse.json({ brand: record }, { status: 201 });
}
