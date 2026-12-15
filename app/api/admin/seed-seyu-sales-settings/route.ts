import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { requireCronOrApiKey } from '@/lib/api-auth';
import { requireSuperAdminSession } from '@/lib/session';
import { getTenantId } from '@/lib/tenant';
import { applySeyuSalesProfile } from '@/lib/seyu-sales-profile';

export const dynamic = 'force-dynamic';

// Idempotent admin maintenance route (issue 375) that applies Seyu's
// researched 5-product sales settings profile, narrowed B2B customer
// vocabulary, product catalog items, starter battlecards, and discovery /
// enrichment prompts while preserving live operator assignments.
export async function POST(request: NextRequest) {
  const cronOrApiError = requireCronOrApiKey(request);
  if (cronOrApiError) {
    const sessionOrError = await requireSuperAdminSession(request);
    if (sessionOrError instanceof NextResponse) {
      return cronOrApiError;
    }
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  try {
    const tenantId = getTenantId(request);
    const client = await clientPromise;
    const db = client.db();
    const result = await applySeyuSalesProfile(db, tenantId);
    const updatedSettings = await db
      .collection('company_settings')
      .findOne({ brand: 'seyu', tenantId });

    return NextResponse.json({
      ok: true,
      brand: 'seyu',
      tenantId,
      ...result,
      summary: {
        mainIndustry: updatedSettings?.mainIndustry,
        customerTypes: updatedSettings?.customerTypes,
        productNames: Array.isArray(updatedSettings?.products)
          ? updatedSettings.products.map((p: any) => p.name)
          : [],
      },
    });
  } catch (error: any) {
    console.error('[API:admin/seed-seyu-sales-settings] error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to apply Seyu sales settings profile' },
      { status: 500 }
    );
  }
}
