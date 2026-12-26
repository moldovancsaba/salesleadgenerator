import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { resolveSessionFromIdToken } from '@/lib/session';
import {
  createContactList,
  listContactLists,
  type ContactListSourceType,
} from '@/app/lib/contact-list-store';

const VALID_SOURCE_TYPES = new Set<ContactListSourceType>([
  'csv',
  'tsv',
  'xlsx',
  'vcard',
  'google_contacts',
]);

async function resolveRequestBrand(request: NextRequest, bodyBrand?: unknown) {
  const { searchParams } = new URL(request.url);
  const raw =
    (typeof bodyBrand === 'string' && bodyBrand.trim()) ||
    searchParams.get('brand') ||
    searchParams.get('board') ||
    '';
  if (!raw) return null;
  return resolveBrand(raw);
}

export async function GET(request: NextRequest) {
  try {
    const brand = await resolveRequestBrand(request);
    if (!brand) {
      return NextResponse.json({ error: 'Valid brand is required' }, { status: 400 });
    }
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;
    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const { searchParams } = new URL(request.url);
    const limitParam = parseInt(searchParams.get('limit') || '50', 10);
    const limit = Number.isFinite(limitParam) ? limitParam : 50;
    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const lists = await listContactLists(db, brand, tenantId, limit);
    return NextResponse.json({ lists });
  } catch (error) {
    console.error('[API:contact-lists] GET failed', error);
    return NextResponse.json({ error: 'Failed to list contact lists' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    let body: Record<string, any> = {};
    try {
      body = (await request.json()) as Record<string, any>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const brand = await resolveRequestBrand(request, body.brand);
    if (!brand) {
      return NextResponse.json({ error: 'Valid brand is required' }, { status: 400 });
    }
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;
    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json({ error: 'List name is required' }, { status: 400 });
    }

    const sourceType: ContactListSourceType = VALID_SOURCE_TYPES.has(body.sourceType)
      ? body.sourceType
      : 'csv';

    const columnMapping: Record<string, string> | undefined =
      body.columnMapping && typeof body.columnMapping === 'object' && !Array.isArray(body.columnMapping)
        ? Object.fromEntries(
            Object.entries(body.columnMapping).filter(
              (entry): entry is [string, string] =>
                typeof entry[0] === 'string' && typeof entry[1] === 'string'
            )
          )
        : undefined;

    const claims = await resolveSessionFromIdToken(
      request.cookies.get('sso_id_token')?.value,
      request.cookies.get('sso_refresh_token')?.value
    );
    const createdBy = claims?.email || 'api';

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const list = await createContactList(db, {
      brand,
      tenantId,
      name,
      sourceType,
      columnMapping,
      createdBy,
    });
    return NextResponse.json({ list }, { status: 201 });
  } catch (error) {
    console.error('[API:contact-lists] POST failed', error);
    return NextResponse.json({ error: 'Failed to create contact list' }, { status: 500 });
  }
}
