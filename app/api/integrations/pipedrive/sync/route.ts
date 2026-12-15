import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId, tenantFilter } from '@/lib/tenant';
import { syncLeadWithPipedrive } from '@/lib/pipedrive-sync';

export const dynamic = 'force-dynamic';

/**
 * POST /api/integrations/pipedrive/sync
 * Batch-syncs active pipeline leads (`QUALIFIED`, `ENGAGED`, `PROPOSAL`, `WON`)
 * and any failed Pipedrive records in the workspace (#17).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await request.json().catch(() => ({}));
    const rawBrand = body.brand || new URL(request.url).searchParams.get('brand') || 'sport-listing';
    const brand = await resolveBrand(rawBrand);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const tenantId = typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : getTenantId(request);
    const limit = Math.max(1, Math.min(50, Number(body.limit) || 25));

    const client = await clientPromise;
    const db = client.db();
    const config = (await getBrandConfig(brand))!;

    const leads = await db
      .collection(config.dbCollection)
      .find({
        $and: [
          tenantFilter(tenantId),
          {
            $or: [
              { 'pipedriveSync.status': 'failed' },
              { kanbanColumn: { $in: ['QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON'] } },
            ],
          },
        ],
      })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .project({ _id: 1 })
      .toArray();

    let synced = 0;
    let failed = 0;
    for (const l of leads) {
      const res = await syncLeadWithPipedrive(db, {
        brand,
        tenantId,
        leadId: l._id.toString(),
        useDefaultActivityFromLead: true,
      });
      if (res.skipped && res.reason === 'not_connected') {
        return NextResponse.json(
          { error: 'Pipedrive CRM is not connected for this workspace' },
          { status: 409 }
        );
      }
      if (res.ok) synced++;
      else if (!res.skipped) failed++;
    }

    return NextResponse.json({
      ok: true,
      processed: leads.length,
      synced,
      failed,
    });
  } catch (error: any) {
    console.error('[API:integrations/pipedrive/sync] POST error:', error);
    return NextResponse.json({ error: 'Failed to batch-sync leads to Pipedrive' }, { status: 500 });
  }
}
