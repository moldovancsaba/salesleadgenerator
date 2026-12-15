import { NextRequest, NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId, tenantFilter } from '@/lib/tenant';
import { buildInitialActiveCadence } from '@/lib/cadences';

export const dynamic = 'force-dynamic';

const MAX_BATCH_ENROLL = 100;

/**
 * POST /api/cadences/enroll-batch
 * Enrolls multiple selected leads into a sequence template atomically (#360 / backlog #15).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const body = await request.json().catch(() => ({}));
    const rawBrand = body.brand || new URL(request.url).searchParams.get('brand') || 'sport-listing';
    const brand = await resolveBrand(rawBrand);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    const cadenceId = typeof body.cadenceId === 'string' ? body.cadenceId.trim() : '';
    if (!cadenceId || !ObjectId.isValid(cadenceId)) {
      return NextResponse.json({ error: 'Valid cadenceId is required' }, { status: 400 });
    }

    const rawLeadIds: unknown[] = Array.isArray(body.leadIds) ? body.leadIds : [];
    const leadIds = Array.from(new Set(rawLeadIds.map((id) => String(id).trim()).filter(Boolean)));
    if (leadIds.length === 0) {
      return NextResponse.json({ error: 'leadIds must be a non-empty array' }, { status: 400 });
    }
    if (leadIds.length > MAX_BATCH_ENROLL) {
      return NextResponse.json(
        { error: `leadIds exceeds the ${MAX_BATCH_ENROLL}-lead limit per batch` },
        { status: 400 }
      );
    }

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const tenantId = typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : getTenantId(request);
    const client = await clientPromise;
    const db = client.db();
    const config = (await getBrandConfig(brand))!;

    const cadenceDoc = await db
      .collection('cadences')
      .findOne({ _id: new ObjectId(cadenceId), brand, ...tenantFilter(tenantId) });
    if (!cadenceDoc) {
      return NextResponse.json({ error: 'Cadence not found' }, { status: 404 });
    }

    const now = new Date();
    const results: Array<{ leadId: string; status: 'enrolled' | 'skipped'; reason?: string }> = [];
    let enrolled = 0;
    let skipped = 0;

    for (const rawId of leadIds) {
      if (!ObjectId.isValid(rawId)) {
        skipped++;
        results.push({ leadId: rawId, status: 'skipped', reason: 'invalid_id' });
        continue;
      }

      const activeCadence = buildInitialActiveCadence(
        { id: cadenceDoc._id.toString(), steps: cadenceDoc.steps || [] },
        now
      );
      if (!activeCadence) {
        return NextResponse.json({ error: 'Cadence has no steps' }, { status: 400 });
      }

      const updated = await db.collection(config.dbCollection).findOneAndUpdate(
        {
          _id: new ObjectId(rawId),
          ...tenantFilter(tenantId),
          activeCadence: null,
          kanbanColumn: { $ne: 'LOST' },
        },
        {
          $set: {
            activeCadence,
            updatedAt: now,
          },
        },
        { returnDocument: 'after' }
      );

      if (updated) {
        enrolled++;
        results.push({ leadId: rawId, status: 'enrolled' });
      } else {
        skipped++;
        results.push({ leadId: rawId, status: 'skipped', reason: 'already_enrolled_or_ineligible' });
      }
    }

    return NextResponse.json({
      ok: true,
      cadenceId,
      total: leadIds.length,
      enrolled,
      skipped,
      results,
    });
  } catch (error: any) {
    console.error('[API:cadences/enroll-batch] POST error:', error);
    return NextResponse.json({ error: 'Failed to batch-enroll leads' }, { status: 500 });
  }
}
