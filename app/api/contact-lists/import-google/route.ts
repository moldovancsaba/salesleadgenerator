import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { resolveSessionFromIdToken } from '@/lib/session';
import { fetchAllGoogleContacts } from '@/app/lib/google-contacts-store';
import {
  createContactList,
  MAX_CONTACT_LIST_CHUNK_SIZE,
  upsertContactListRows,
} from '@/app/lib/contact-list-store';
import type { RawContactListRow } from '@/lib/contact-list-match';

export async function POST(request: NextRequest) {
  try {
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

    const claims = await resolveSessionFromIdToken(
      request.cookies.get('sso_id_token')?.value,
      request.cookies.get('sso_refresh_token')?.value
    );
    const userContext = claims ? { userId: claims.sub, userEmail: claims.email } : undefined;
    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();

    const fetched = await fetchAllGoogleContacts(db, brand, tenantId, userContext);
    if (!fetched.ok) {
      return NextResponse.json({ error: fetched.error }, { status: fetched.status });
    }

    const contacts = fetched.contacts ?? [];
    if (contacts.length === 0) {
      return NextResponse.json({ error: 'No contacts found in Google Contacts.' }, { status: 400 });
    }

    const name =
      (typeof body.name === 'string' && body.name.trim()) ||
      `Google Contacts (${new Date().toISOString().slice(0, 10)})`;

    const list = await createContactList(db, {
      brand,
      tenantId,
      name,
      sourceType: 'google_contacts',
      createdBy: claims?.email || 'google-contacts-sync',
    });

    const rows: RawContactListRow[] = contacts.map((c, rowIndex) => ({
      rowIndex,
      name: c.name,
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email,
      secondaryEmail: c.secondaryEmail,
      phone: c.phone,
      company: c.company,
      title: c.title,
      department: c.department,
      companyWebsite: c.companyWebsite,
      linkedin: c.linkedin,
      country: c.country,
    }));

    for (let i = 0; i < rows.length; i += MAX_CONTACT_LIST_CHUNK_SIZE) {
      const chunk = rows.slice(i, i + MAX_CONTACT_LIST_CHUNK_SIZE);
      const res = await upsertContactListRows(db, list._id, brand, tenantId, chunk);
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: 400 });
      }
    }

    return NextResponse.json({
      list: { ...list, rowCount: rows.length },
      rowCount: rows.length,
      pagesFetched: fetched.pagesFetched ?? 1,
      truncated: Boolean(fetched.truncated),
    }, { status: 201 });
  } catch (error) {
    console.error('[API:contact-lists/import-google] POST failed', error);
    return NextResponse.json({ error: 'Failed to import Google Contacts' }, { status: 500 });
  }
}
