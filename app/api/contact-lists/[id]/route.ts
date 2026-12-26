import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import {
  deleteContactList,
  getContactList,
  getContactListRows,
} from '@/app/lib/contact-list-store';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const { searchParams } = new URL(request.url);
    const rawBrand = searchParams.get('brand') || searchParams.get('board') || '';
    const brand = rawBrand ? await resolveBrand(rawBrand) : null;
    if (!brand) {
      return NextResponse.json({ error: 'Valid brand is required' }, { status: 400 });
    }
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;
    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const list = await getContactList(db, id, brand, tenantId);
    if (!list) {
      return NextResponse.json({ error: 'Contact list not found' }, { status: 404 });
    }

    const includeRows = searchParams.get('includeRows') === '1' || searchParams.get('includeRows') === 'true';
    if (!includeRows) {
      return NextResponse.json({ list });
    }

    const page = parseInt(searchParams.get('page') || '1', 10) || 1;
    const pageSize = parseInt(searchParams.get('pageSize') || '100', 10) || 100;
    const rowsPage = await getContactListRows(db, id, brand, tenantId, { page, pageSize });
    return NextResponse.json({ list, ...rowsPage });
  } catch (error) {
    console.error('[API:contact-lists/[id]] GET failed', error);
    return NextResponse.json({ error: 'Failed to load contact list' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const { searchParams } = new URL(request.url);
    const rawBrand = searchParams.get('brand') || searchParams.get('board') || '';
    const brand = rawBrand ? await resolveBrand(rawBrand) : null;
    if (!brand) {
      return NextResponse.json({ error: 'Valid brand is required' }, { status: 400 });
    }
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;
    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const deleted = await deleteContactList(db, id, brand, tenantId);
    if (!deleted) {
      return NextResponse.json({ error: 'Contact list not found' }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    console.error('[API:contact-lists/[id]] DELETE failed', error);
    return NextResponse.json({ error: 'Failed to delete contact list' }, { status: 500 });
  }
}
