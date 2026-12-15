import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import {
  getAllBrandRecords, updateBrand, deleteBrand, countBrandLeads,
  MANAGEMENT_SERVICE_CLIENTS,
  type BrandUpdate, type ForecastModel,
} from '@/app/lib/brand';
import {
  CLIENT_FORECAST_MODELS, sanitizeStringArray, parseCurrency, parseSalesVocabulary,
} from '@/lib/admin-client-input';
import { validateAndRenameClientSlug } from '@/lib/client-slug-rename';

// Issue 363 & issue 370 — update (including safe slug rename) and delete for
// the client registry. Super-admin only. The lead `dbCollection` name remains
// strictly immutable on the BrandRecord so renaming a client's URL/workspace
// slug never orphans or copies lead documents.

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const { slug: rawSlug } = await params;
  const slug = decodeURIComponent(rawSlug).trim().toLowerCase();
  const records = await getAllBrandRecords();
  const current = records.find((r) => r.slug === slug);
  if (!current) {
    return NextResponse.json({ error: `Client "${slug}" not found` }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  const requestedNewSlug =
    body.newSlug !== undefined
      ? (typeof body.newSlug === 'string' ? body.newSlug.trim().toLowerCase() : '')
      : undefined;
  const isRenamingSlug = requestedNewSlug !== undefined && requestedNewSlug !== slug;
  const effectiveSlug = isRenamingSlug ? requestedNewSlug : slug;

  const update: BrandUpdate = {};

  if (body.label !== undefined) {
    const label = typeof body.label === 'string' ? body.label.trim() : '';
    if (!label) return NextResponse.json({ error: 'label is required' }, { status: 400 });
    update.label = label;
  }
  if (body.currency !== undefined) {
    const currency = parseCurrency(body.currency);
    if (!currency) return NextResponse.json({ error: 'currency is not a supported code' }, { status: 400 });
    update.currency = currency;
  }
  if (body.forecastModel !== undefined) {
    if (!CLIENT_FORECAST_MODELS.includes(body.forecastModel)) {
      return NextResponse.json({ error: 'forecastModel must be dealSizeBand or custom' }, { status: 400 });
    }
    update.forecastModel = body.forecastModel as ForecastModel;
  }
  if (body.aliases !== undefined && !isRenamingSlug) {
    const aliases = Array.from(new Set([slug, ...sanitizeStringArray(body.aliases)]));
    for (const other of records) {
      if (other.slug === slug) continue;
      const collision = other.aliases.find((a) => aliases.includes(a)) || (aliases.includes(other.slug) ? other.slug : undefined);
      if (collision) {
        return NextResponse.json({ error: `Alias "${collision}" already belongs to client "${other.slug}"` }, { status: 409 });
      }
    }
    update.aliases = aliases;
  }
  if (body.ownNameTerms !== undefined) {
    update.ownNameTerms = Array.from(new Set([effectiveSlug, ...sanitizeStringArray(body.ownNameTerms)]));
  }
  if (body.salesVocabulary !== undefined) {
    update.salesVocabulary = parseSalesVocabulary(body.salesVocabulary);
  }
  if (body.fromEmail !== undefined) {
    update.fromEmail = typeof body.fromEmail === 'string' && body.fromEmail.trim() ? body.fromEmail.trim() : undefined;
  }
  if (body.connectedManagementService !== undefined) {
    const rawMgmt = typeof body.connectedManagementService === 'string' ? body.connectedManagementService.trim().toLowerCase() : '';
    if (rawMgmt) {
      const validMgmt = new Set(MANAGEMENT_SERVICE_CLIENTS.map((c) => c.value));
      if (!validMgmt.has(rawMgmt)) {
        return NextResponse.json({ error: `Unsupported management service "${rawMgmt}"` }, { status: 400 });
      }
      update.connectedManagementService = rawMgmt;
      update.needsLeadGeneration = false;
    } else {
      update.connectedManagementService = undefined;
    }
  }
  if (body.needsEnrichment !== undefined) {
    update.needsEnrichment = Boolean(body.needsEnrichment);
  }
  if (body.needsLeadGeneration !== undefined) {
    const effectiveMgmt =
      body.connectedManagementService !== undefined
        ? update.connectedManagementService
        : current.connectedManagementService;
    update.needsLeadGeneration = effectiveMgmt ? false : Boolean(body.needsLeadGeneration);
  }

  try {
    if (isRenamingSlug) {
      const client = await clientPromise;
      const renameResult = await validateAndRenameClientSlug(client.db(), {
        current,
        allRecords: records,
        rawNewSlug: body.newSlug,
        rawAliases: body.aliases,
        update,
      });
      if (!renameResult.ok) {
        return NextResponse.json({ error: renameResult.error }, { status: renameResult.status });
      }
      const refreshed = (await getAllBrandRecords()).find((r) => r.slug === renameResult.newSlug);
      return NextResponse.json({ brand: refreshed, renamedFrom: slug });
    }

    await updateBrand(slug, update);
  } catch (err: any) {
    if (err?.code === 11000 || /E11000/.test(String(err?.message))) {
      return NextResponse.json({ error: 'Slug or alias already in use by another client' }, { status: 409 });
    }
    console.error('[API:admin/clients/[slug]] PATCH error:', err);
    return NextResponse.json({ error: 'Failed to update client' }, { status: 500 });
  }

  const refreshed = (await getAllBrandRecords()).find((r) => r.slug === slug);
  return NextResponse.json({ brand: refreshed });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const { slug: rawSlug } = await params;
  const slug = decodeURIComponent(rawSlug).trim().toLowerCase();
  const records = await getAllBrandRecords();
  const current = records.find((r) => r.slug === slug);
  if (!current) {
    return NextResponse.json({ error: `Client "${slug}" not found` }, { status: 404 });
  }
  // An empty registry silently falls back to the built-in client list, so the
  // last client can never be removed from here.
  if (records.length <= 1) {
    return NextResponse.json({ error: 'The last remaining client cannot be deleted' }, { status: 409 });
  }
  if ((await countBrandLeads(current.dbCollection)) > 0) {
    return NextResponse.json(
      { error: `Client "${slug}" still has leads in ${current.dbCollection}; move or remove them first` },
      { status: 409 }
    );
  }

  await deleteBrand(slug);
  return NextResponse.json({ ok: true });
}
