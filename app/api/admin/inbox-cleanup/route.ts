import { NextRequest, NextResponse } from 'next/server';
import { requireBrandAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { getTenantId } from '@/lib/tenant';
import { runInboxCleanup } from '@/app/lib/inbox-cleanup';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Issue 394 — one workspace. dryRun defaults to true: nothing is deleted until
// the caller sends `dryRun: false`. See app/lib/inbox-cleanup.ts for the rules.
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const brand = await resolveBrand(typeof body?.brand === 'string' ? body.brand : undefined);
  if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  const claimsOrRes = await requireBrandAdminSession(request, brand);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const db = (await clientPromise).db();
  const result = await runInboxCleanup(db, brand, getTenantId(request), body?.dryRun !== false);
  if (!result) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  return NextResponse.json({ ok: true, ...result });
}
