import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getAllBrandRecords } from '@/app/lib/brand';
import { syncBuiltinClientsToRegistry } from '@/lib/client-onboarding';

export const dynamic = 'force-dynamic';

// Super-admin endpoint to idempotently persist any missing built-in workspaces
// (`FALLBACK_BRAND_CONFIG`) into the MongoDB `brands` registry and backfill
// missing `createdAt` audit timestamps on legacy migrated records (issue 368).
export async function POST(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  try {
    const client = await clientPromise;
    const result = await syncBuiltinClientsToRegistry(
      client.db(),
      claimsOrResponse.email || 'super-admin'
    );
    const brands = (await getAllBrandRecords()).sort((a, b) => a.slug.localeCompare(b.slug));
    return NextResponse.json({
      ok: true,
      ...result,
      brands,
    });
  } catch (err: any) {
    console.error('[API:admin/clients/sync-builtin] POST error:', err);
    return NextResponse.json({ error: 'Failed to sync built-in clients' }, { status: 500 });
  }
}
