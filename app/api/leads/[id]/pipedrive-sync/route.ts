import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { syncLeadWithPipedrive, type PipedriveActivityEventInput } from '@/lib/pipedrive-sync';

export const dynamic = 'force-dynamic';

/**
 * POST /api/leads/[id]/pipedrive-sync
 * Syncs or retries syncing a single lead, its primary contact, deal status/value,
 * and due/pending activity to Pipedrive (#17).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const { id } = await params;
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
    const activityEvent: PipedriveActivityEventInput | undefined =
      body.activityEvent && typeof body.activityEvent === 'object' && typeof body.activityEvent.eventKey === 'string'
        ? body.activityEvent
        : undefined;

    const client = await clientPromise;
    const result = await syncLeadWithPipedrive(client.db(), {
      brand,
      tenantId,
      leadId: id,
      activityEvent,
      useDefaultActivityFromLead: true,
    });

    if (result.skipped) {
      return NextResponse.json(
        {
          ok: false,
          skipped: true,
          error:
            result.reason === 'not_connected'
              ? 'Pipedrive CRM is not connected for this workspace yet. Connect it in Sales Settings → Integrations.'
              : `Could not sync lead (${result.reason})`,
        },
        { status: result.reason === 'not_connected' ? 409 : 404 }
      );
    }

    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: result.reason || 'Pipedrive sync failed',
          pipedriveSync: result.pipedriveSync,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      ok: true,
      pipedriveSync: result.pipedriveSync,
      activityAction: result.activityAction,
    });
  } catch (error: any) {
    console.error('[API:leads/[id]/pipedrive-sync] POST error:', error);
    return NextResponse.json({ error: 'Failed to sync lead with Pipedrive' }, { status: 500 });
  }
}
