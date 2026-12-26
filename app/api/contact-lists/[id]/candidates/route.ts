import { NextResponse, type NextRequest } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId, tenantFilter } from '@/lib/tenant';
import { resolveSessionFromIdToken } from '@/lib/session';
import { emptyFitCriteria, sanitizeFitCriteria } from '@/app/lib/sales-settings';
import { getContactList, loadAllContactListRows } from '@/app/lib/contact-list-store';
import { matchContactListRows, type MatchTargetLead } from '@/lib/contact-list-match';
import { backtestFitCriteria, scoreContactFit } from '@/lib/contact-list-fit';
import { buildListImportProvenance } from '@/lib/contact-list-apply';
import { deriveContactEmails, normalizeContact } from '@/lib/contacts';

async function loadFitCriteria(db: any, brand: string, tenantId: string) {
  const doc = await db.collection('company_settings').findOne({ brand, tenantId });
  return doc?.fitCriteria ? sanitizeFitCriteria(doc.fitCriteria) : emptyFitCriteria();
}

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

    const config = await getBrandConfig(brand);
    if (!config) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const list = await getContactList(db, id, brand, tenantId);
    if (!list) {
      return NextResponse.json({ error: 'Contact list not found' }, { status: 404 });
    }

    const criteria = await loadFitCriteria(db, brand, tenantId);
    const rawRows = await loadAllContactListRows(db, list._id, brand, tenantId);
    const rawLeads = await db
      .collection(config.dbCollection)
      .find(tenantFilter(tenantId) as any, {
        projection: {
          entity_name: 1,
          url: 1,
          country: 1,
          industry: 1,
          sport_or_sector: 1,
          kanbanColumn: 1,
          contacts: 1,
        },
      })
      .toArray();

    const targets: MatchTargetLead[] = rawLeads.map((l: any) => ({
      _id: String(l._id),
      entity_name: String(l.entity_name || ''),
      url: l.url,
      country: l.country,
      kanbanColumn: l.kanbanColumn,
      contacts: Array.isArray(l.contacts) ? l.contacts : [],
    }));

    const { results } = matchContactListRows(rawRows, targets);
    const candidates = results
      .filter((r) => r.status === 'new')
      .map((r) => {
        const fit = scoreContactFit(r.normalized, criteria);
        return {
          rowIndex: r.rowIndex,
          name: r.normalized.name,
          email: r.normalized.email,
          phone: r.normalized.phone,
          linkedin: r.normalized.linkedin,
          title: r.normalized.title,
          company: r.normalized.company,
          companyWebsite: r.normalized.companyWebsite,
          companyDomain: r.normalized.companyDomain,
          country: r.normalized.country,
          industry: r.normalized.industry,
          score: fit.score,
          qualifiesForReview: fit.qualifiesForReview,
          excluded: fit.excluded,
          excludeReason: fit.excludeReason,
          reasons: fit.reasons,
        };
      })
      .sort((a, b) => b.score - a.score || a.rowIndex - b.rowIndex);

    const backtest = backtestFitCriteria(rawLeads as any[], criteria);

    return NextResponse.json({
      criteria,
      backtest,
      candidates,
      qualifyingCount: candidates.filter((c) => c.qualifiesForReview).length,
      excludedCount: candidates.filter((c) => c.excluded).length,
    });
  } catch (error) {
    console.error('[API:contact-lists/[id]/candidates] GET failed', error);
    return NextResponse.json({ error: 'Failed to score candidates' }, { status: 500 });
  }
}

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

    const config = await getBrandConfig(brand);
    if (!config) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    const rowIndices = Array.isArray(body.rowIndices)
      ? Array.from(new Set(body.rowIndices.filter((n: unknown): n is number => typeof n === 'number' && Number.isInteger(n))))
      : [];
    if (rowIndices.length === 0) {
      return NextResponse.json({ error: 'Select at least one candidate to approve' }, { status: 400 });
    }

    const tenantId = getTenantId(request);
    const db = (await getClientPromise()).db();
    const list = await getContactList(db, id, brand, tenantId);
    if (!list) {
      return NextResponse.json({ error: 'Contact list not found' }, { status: 404 });
    }

    const claims = await resolveSessionFromIdToken(
      request.cookies.get('sso_id_token')?.value,
      request.cookies.get('sso_refresh_token')?.value
    );
    const approvedBy = claims?.email || 'contact-list-review';
    const nowIso = new Date().toISOString();

    const leadsCol = db.collection(config.dbCollection);
    const rawRows = await loadAllContactListRows(db, list._id, brand, tenantId);
    const rawLeads = await leadsCol
      .find(tenantFilter(tenantId) as any, {
        projection: {
          entity_name: 1,
          url: 1,
          contacts: 1,
        },
      })
      .toArray();

    const targets: MatchTargetLead[] = rawLeads.map((l: any) => ({
      _id: String(l._id),
      entity_name: String(l.entity_name || ''),
      url: l.url,
      contacts: Array.isArray(l.contacts) ? l.contacts : [],
    }));

    const wanted = new Set(rowIndices);
    const { results } = matchContactListRows(rawRows, targets);
    const toCreate = results.filter((r) => wanted.has(r.rowIndex) && r.status === 'new');

    const createdLeadIds: string[] = [];
    let skippedExisting = rowIndices.length - toCreate.length;

    for (const r of toCreate) {
      const n = r.normalized;
      const entityName = n.company || n.companyDomain || n.name || n.email;
      if (!entityName) {
        skippedExisting += 1;
        continue;
      }

      const populatedFields = [
        n.name ? 'name' : '',
        n.firstName ? 'firstName' : '',
        n.lastName ? 'lastName' : '',
        n.email && !n.isRoleEmail ? 'email' : '',
        n.phone ? 'phone' : '',
        n.linkedin ? 'linkedin' : '',
        n.title ? 'title' : '',
        n.country ? 'country' : '',
      ].filter(Boolean);

      const contact = n.hasPersonIdentity
        ? normalizeContact(
            {
              name: n.name,
              firstName: n.firstName || undefined,
              lastName: n.lastName || undefined,
              email: n.isRoleEmail ? '' : n.email,
              phone: n.phone,
              linkedin: n.linkedin,
              title: n.title,
              role: n.role,
              country: n.country || undefined,
              fieldVerifications: buildListImportProvenance(populatedFields, nowIso, approvedBy),
            },
            { verify: false }
          )
        : null;

      const contacts = contact ? [contact] : [];
      const contactEmails = deriveContactEmails(contacts);
      const leadDoc = {
        entity_name: entityName,
        url: n.companyWebsite || '',
        companyLinkedin: n.companyLinkedin || undefined,
        companyPhone: n.companyPhone || undefined,
        country: n.country || undefined,
        sport_or_sector: n.industry || undefined,
        kanbanColumn: 'DISCOVERED',
        source: 'contact_list',
        sourceListId: list._id,
        brand,
        tenantId,
        contacts,
        contactEmails,
        fieldVerifications: buildListImportProvenance(
          ['entity_name', n.companyWebsite ? 'url' : '', n.country ? 'country' : ''].filter(Boolean),
          nowIso,
          approvedBy
        ),
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const insertRes = await leadsCol.insertOne(leadDoc);
      createdLeadIds.push(String(insertRes.insertedId));
    }

    return NextResponse.json({
      createdCount: createdLeadIds.length,
      skippedExisting,
      createdLeadIds,
    });
  } catch (error) {
    console.error('[API:contact-lists/[id]/candidates] POST failed', error);
    return NextResponse.json({ error: 'Failed to approve candidates' }, { status: 500 });
  }
}
