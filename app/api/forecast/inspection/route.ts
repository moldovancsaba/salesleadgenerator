import { NextResponse, type NextRequest } from 'next/server';
import clientPromise from '@/lib/mongodb';
import { resolveBrand, getBrandConfig } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId } from '@/lib/tenant';
import { readPipelineInspection } from '@/app/lib/pipeline-inspection-store';
import { INSPECTION_WINDOWS, type InspectionWindowDays } from '@/lib/pipeline-inspection';

export const dynamic = 'force-dynamic';

// Pipeline Inspection & Deal Movement Waterfall (issue #277).
// GET /api/forecast/inspection?brand=<brand>&days=7|14|30|90
export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const brand = await resolveBrand(url.searchParams.get('brand') || 'sport-listing');
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    const rawDays = Number(url.searchParams.get('days') || '30');
    const windowDays: InspectionWindowDays = INSPECTION_WINDOWS.includes(rawDays as InspectionWindowDays)
      ? (rawDays as InspectionWindowDays)
      : 30;

    const tenantId = getTenantId(request);
    const brandConfig = await getBrandConfig(brand);
    if (!brandConfig) return NextResponse.json({ error: 'Brand config not found' }, { status: 404 });

    const client = await clientPromise;
    const db = client.db();

    const report = await readPipelineInspection(
      db, brandConfig.dbCollection, tenantId, windowDays, new Date(), brandConfig.currency || 'EUR'
    );

    return NextResponse.json({ inspection: report });
  } catch (error: any) {
    console.error('[GET /api/forecast/inspection] Error:', error);
    return NextResponse.json({ error: 'Failed to compute pipeline inspection' }, { status: 500 });
  }
}
