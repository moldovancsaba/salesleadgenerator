import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAllBrandConfigs } from '@/app/lib/brand';
import { getTenantId } from '@/lib/tenant';
import { runInboxCleanup, type InboxCleanupResult } from '@/app/lib/inbox-cleanup';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// Issue 396 — the same cleanup for every workspace in one call (super admin).
// dryRun defaults to true.
export async function POST(request: NextRequest) {
  const claimsOrRes = await requireSuperAdminSession(request);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));
  const dryRun = body?.dryRun !== false;
  const tenantId = getTenantId(request);
  const db = (await clientPromise).db();

  const results: InboxCleanupResult[] = [];
  const failures: Array<{ brand: string; error: string }> = [];
  for (const brand of Object.keys(await getAllBrandConfigs())) {
    try {
      const res = await runInboxCleanup(db, brand, tenantId, dryRun);
      if (res) results.push(res);
    } catch (error: any) {
      failures.push({ brand, error: error?.message || 'cleanup_failed' });
    }
  }

  return NextResponse.json({
    ok: failures.length === 0,
    dryRun,
    totals: {
      scanned: results.reduce((n, r) => n + r.scanned, 0),
      kept: results.reduce((n, r) => n + r.kept, 0),
      unrelated: results.reduce((n, r) => n + r.unrelated, 0),
      deleted: results.reduce((n, r) => n + r.deleted, 0),
    },
    results,
    failures,
  });
}
