import { NextRequest, NextResponse } from 'next/server';
import { requireBrandAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand } from '@/app/lib/brand';
import { getTenantId } from '@/lib/tenant';
import { isLeadRelatedMessage } from '@/lib/lead-mail-filter';
import { buildLeadMailFilter } from '@/app/lib/lead-mail-filter-store';
import { ACTIVITY_LOG_COLLECTION } from '@/app/lib/activity-log-store';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const SYNC_SOURCES = ['gmail-sync', 'outlook-sync'];

function addresses(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === 'string' && value) return value.split(/[;,]/).map((v) => v.trim());
  return [];
}

// Issue #394 — removes already-synced mailbox mail that no registered lead or
// partner is part of. Only rows written by the Gmail/Outlook sync are ever
// touched (never cadence, manual, webhook or WhatsApp rows), and a row linked
// to a lead is always kept. dryRun defaults to true: nothing is deleted until
// the caller sends `dryRun: false`.
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const brand = await resolveBrand(typeof body?.brand === 'string' ? body.brand : undefined);
  if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  const claimsOrRes = await requireBrandAdminSession(request, brand);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }
  const config = await getBrandConfig(brand);
  if (!config) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  const dryRun = body?.dryRun !== false;
  const tenantId = getTenantId(request);
  const db = (await clientPromise).db();

  const filter = await buildLeadMailFilter(db, brand, tenantId, config.dbCollection, new Set<string>());
  // Exact contact addresses live on the leads themselves.
  const leadCursor = db.collection(config.dbCollection).find(
    {},
    { projection: { contactEmails: 1, contacts: 1, general_contact: 1, decision_maker_contact: 1 } }
  );
  for (const doc of (await leadCursor.toArray()) as any[]) {
    const emails: string[] = [
      ...(Array.isArray(doc.contactEmails) ? doc.contactEmails : []),
      ...(Array.isArray(doc.contacts) ? doc.contacts.map((c: any) => c?.email).filter(Boolean) : []),
      ...[doc.general_contact, doc.decision_maker_contact]
        .filter((v) => typeof v === 'string' && v.includes('@'))
        .flatMap((v: string) => v.split(/[;,]/).map((s) => s.trim())),
    ];
    for (const e of emails) {
      const norm = String(e).toLowerCase().trim();
      if (norm.includes('@')) filter.knownEmails.add(norm);
    }
  }

  const rows = await db
    .collection(ACTIVITY_LOG_COLLECTION)
    .find(
      { brand, ...(tenantId ? { tenantId } : {}), source: { $in: SYNC_SOURCES } },
      { projection: { leadId: 1, matchedLeadIds: 1, fromAddress: 1, toAddresses: 1, ccAddresses: 1, threadId: 1, userEmail: 1 } }
    )
    .toArray();

  const removeIds: unknown[] = [];
  let kept = 0;
  for (const row of rows as any[]) {
    const linked = Boolean(row.leadId) || (Array.isArray(row.matchedLeadIds) && row.matchedLeadIds.length > 0);
    const related =
      linked ||
      isLeadRelatedMessage(
        filter,
        {
          participants: [row.fromAddress, ...addresses(row.toAddresses), ...addresses(row.ccAddresses)].filter(Boolean),
          threadId: row.threadId,
        },
        { brand, ownMailboxes: row.userEmail ? [row.userEmail] : [] }
      );
    if (related) kept++;
    else removeIds.push(row._id);
  }

  let deleted = 0;
  if (!dryRun && removeIds.length > 0) {
    const res = await db.collection(ACTIVITY_LOG_COLLECTION).deleteMany({ _id: { $in: removeIds as any[] } });
    deleted = res.deletedCount || 0;
  }

  return NextResponse.json({
    ok: true,
    brand,
    dryRun,
    scanned: rows.length,
    kept,
    unrelated: removeIds.length,
    deleted,
  });
}
