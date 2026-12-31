import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand, getBrandConfig } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { isCronRequest } from '@/lib/api-auth';
import { getTenantId } from '@/lib/tenant';
import { dispatchSubscriberBroadcast } from '@/lib/subscriber-broadcast';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      brand?: unknown;
      broadcastKey?: unknown;
      subject?: unknown;
      greetingPrefix?: unknown;
      bodyText?: unknown;
      ctaLabel?: unknown;
      ctaUrl?: unknown;
      campaignFilter?: unknown;
      lang?: unknown;
      dryRun?: unknown;
      limit?: unknown;
    };

    const rawBrand = typeof body.brand === 'string' ? body.brand.trim() : '';
    const broadcastKey = typeof body.broadcastKey === 'string' ? body.broadcastKey.trim().slice(0, 120) : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 250) : '';
    const bodyText = typeof body.bodyText === 'string' ? body.bodyText.trim().slice(0, 20000) : '';

    if (!rawBrand || !broadcastKey || !subject || !bodyText) {
      return NextResponse.json(
        { error: 'brand, broadcastKey, subject, and bodyText are required' },
        { status: 400 }
      );
    }

    const brand = await resolveBrand(rawBrand);
    if (!brand) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    if (!isCronRequest(request)) {
      const authError = await requireBrandAccessApi(request, brand);
      if (authError) return authError;
    }

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database is not configured' }, { status: 503 });
    }

    const brandConfig = await getBrandConfig(brand);
    if (!brandConfig) {
      return NextResponse.json({ error: 'Brand configuration not found' }, { status: 404 });
    }

    let ctaUrl: string | undefined;
    if (typeof body.ctaUrl === 'string' && body.ctaUrl.trim()) {
      try {
        const parsed = new URL(body.ctaUrl.trim());
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          ctaUrl = parsed.toString();
        }
      } catch {
        return NextResponse.json({ error: 'ctaUrl must be a valid http(s) URL' }, { status: 400 });
      }
    }

    const lang = body.lang === 'hu' || body.lang === 'en' ? body.lang : undefined;
    const client = await clientPromise;
    const result = await dispatchSubscriberBroadcast(client.db(), {
      brand,
      brandLabel: brandConfig.label,
      dbCollection: brandConfig.dbCollection,
      fromEmail: brandConfig.fromEmail,
      tenantId: getTenantId(request),
      broadcastKey,
      subject,
      greetingPrefix: typeof body.greetingPrefix === 'string' ? body.greetingPrefix : undefined,
      bodyText,
      ctaLabel: typeof body.ctaLabel === 'string' ? body.ctaLabel.trim().slice(0, 120) : undefined,
      ctaUrl,
      campaignFilter: typeof body.campaignFilter === 'string' ? body.campaignFilter : undefined,
      lang,
      dryRun: body.dryRun === true,
      limit: typeof body.limit === 'number' ? body.limit : undefined,
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[API:outreach/broadcast] POST error:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to dispatch subscriber broadcast' },
      { status: 500 }
    );
  }
}
