import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { resolveSessionFromIdToken } from '@/lib/session';
import { revertContactList } from '@/app/lib/contact-list-apply-store';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    let body: Record<string, any> = {};
    try {
      body = (await request.json()) as Record<string, any>;
    } catch {
      body = {};
    }

    const { searchParams } = new URL(request.url);
    const rawBrand =
      (typeof body.brand === 'string' && body.brand.trim()) ||
      searchParams.get('brand') ||
      searchParams.get('board') ||
      '';
    const brand = rawBrand ? await resolveBrand(rawBrand) : null;
    if (!brand) {
      return NextResponse.json({ error: 'Valid brand is required' }, { status: 400 });
    }
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;
    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const config = await getBrandConfig(brand);
    if (!config) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    const claims = await resolveSessionFromIdToken(
      request.cookies.get('sso_id_token')?.value,
      request.cookies.get('sso_refresh_token')?.value
    );
    const revertedBy = claims?.email || 'api';

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const result = await revertContactList(db, {
      listId: id,
      brand,
      tenantId,
      leadsCollection: config.dbCollection,
      revertedBy,
    });

    if (!result.ok) {
      const status = result.code === 'not_found' ? 404 : 409;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({
      revertedFields: result.revertedFields,
      removedContacts: result.removedContacts,
      skippedFields: result.skippedFields,
    });
  } catch (error) {
    console.error('[API:contact-lists/[id]/revert] POST failed', error);
    return NextResponse.json({ error: 'Failed to revert contact list' }, { status: 500 });
  }
}
