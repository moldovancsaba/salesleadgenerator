import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { upsertContactListRows } from '@/app/lib/contact-list-store';
import type { RawContactListRow } from '@/lib/contact-list-match';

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
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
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

    const rows = Array.isArray(body.rows) ? (body.rows as RawContactListRow[]) : [];
    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const result = await upsertContactListRows(db, id, brand, tenantId, rows);
    if (!result.ok) {
      const status =
        result.code === 'not_found'
          ? 404
          : result.code === 'row_limit_exceeded'
          ? 413
          : 400;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({
      upsertedCount: result.upsertedCount,
      modifiedCount: result.modifiedCount,
      rowCount: result.rowCount,
    });
  } catch (error) {
    console.error('[API:contact-lists/[id]/rows] POST failed', error);
    return NextResponse.json({ error: 'Failed to stage contact list rows' }, { status: 500 });
  }
}
