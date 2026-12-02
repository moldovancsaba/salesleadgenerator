import { NextRequest, NextResponse } from 'next/server';
import { isAppleWalletConfigured, createAppleWalletPass, PassThemingOptions } from '@/lib/apple-wallet';
import { resolveBrand, getBrandConfig } from '@/app/lib/brand';
import { getLandingPageBySlug } from '@/lib/landing-page-store';
import { capPublicField, checkPublicIpRateLimit, extractClientIp } from '@/lib/public-rate-limit';

export const dynamic = 'force-dynamic';

interface PassRequestParams {
  name: string;
  eventName: string;
  email?: string;
  phone?: string;
  country?: string;
  postCode?: string;
  venue?: string;
  eventDate?: string;
  brandParam?: string;
  campaignParam?: string;
  brandLabel?: string;
}

async function handlePassGeneration(params: PassRequestParams) {
  const {
    name,
    eventName,
    email,
    phone,
    country,
    postCode,
    venue,
    eventDate,
    brandParam,
    campaignParam,
  } = params;

  let brandLabel = params.brandLabel;
  const themeOverride: PassThemingOptions = {
    brand: brandParam,
    brandLabel,
  };

  if (brandParam) {
    const resolvedBrand = await resolveBrand(brandParam);
    if (resolvedBrand) {
      const brandConfig = await getBrandConfig(resolvedBrand);
      if (brandConfig?.label && !brandLabel) {
        brandLabel = brandConfig.label;
        themeOverride.brandLabel = brandConfig.label;
      }

      // Pull design tokens from landing page config if campaign is supplied
      if (campaignParam) {
        const page = await getLandingPageBySlug(resolvedBrand, campaignParam);
        if (page) {
          themeOverride.brandLabel = page.title || brandLabel;
          if (page.design?.primaryColor) {
            themeOverride.labelColor = page.design.primaryColor;
          }
          if (page.design?.cardBackgroundColor) {
            themeOverride.backgroundColor = page.design.cardBackgroundColor;
          }
        }
      }
    }
  }

  if (!isAppleWalletConfigured()) {
    return NextResponse.json(
      {
        configured: false,
        error: 'Apple Wallet signing credentials not yet configured in environment.',
        instructions:
          'To enable automatic Apple Wallet pass generation, configure HAHO_PASS_TYPE_IDENTIFIER or APPLE_PASS_TYPE_IDENTIFIER in environment settings.',
      },
      { status: 501 }
    );
  }

  const passBuffer = await createAppleWalletPass(
    {
      name,
      eventName,
      email,
      phone,
      country,
      postCode,
      venue,
      eventDate,
      brandLabel: brandLabel || 'Haho.ai Events',
      ticketType: 'Official Event Entry Pass',
    },
    themeOverride
  );

  const safeFilename = `event-pass-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'attendee'}.pkpass`;

  return new NextResponse(passBuffer as any, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.apple.pkpass',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    const rl = checkPublicIpRateLimit('wallet_pass', extractClientIp(req), { maxRequests: 25, windowMs: 60_000 });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many pass requests — please retry shortly' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }
    const body = await req.json().catch(() => ({}));
    return await handlePassGeneration({
      name: capPublicField(String(body.name || ''), 120) || '',
      eventName: capPublicField(String(body.eventName || 'Official Event Pass'), 160) || 'Official Event Pass',
      email: body.email ? capPublicField(String(body.email), 160) : undefined,
      phone: body.phone ? capPublicField(String(body.phone), 40) : undefined,
      country: body.country ? capPublicField(String(body.country), 80) : undefined,
      postCode: body.postCode ? capPublicField(String(body.postCode), 32) : undefined,
      venue: body.venue ? capPublicField(String(body.venue), 160) : undefined,
      eventDate: body.eventDate ? capPublicField(String(body.eventDate), 80) : undefined,
      brandParam: body.brand ? capPublicField(String(body.brand), 64) : undefined,
      campaignParam: body.campaign ? capPublicField(String(body.campaign), 100) : undefined,
      brandLabel: body.brandLabel ? capPublicField(String(body.brandLabel), 120) : undefined,
    });
  } catch (err: any) {
    console.error('[wallet-pass-route] Error generating pass via POST:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to generate Apple Wallet pass' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    const rl = checkPublicIpRateLimit('wallet_pass', extractClientIp(req), { maxRequests: 25, windowMs: 60_000 });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many pass requests — please retry shortly' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
      );
    }
    const { searchParams } = new URL(req.url);
    return await handlePassGeneration({
      name: capPublicField(searchParams.get('name'), 120) || '',
      eventName: capPublicField(searchParams.get('eventName'), 160) || 'Official Event Pass',
      email: capPublicField(searchParams.get('email'), 160),
      phone: capPublicField(searchParams.get('phone'), 40),
      country: capPublicField(searchParams.get('country'), 80),
      postCode: capPublicField(searchParams.get('postCode'), 32),
      venue: capPublicField(searchParams.get('venue'), 160),
      eventDate: capPublicField(searchParams.get('eventDate'), 80),
      brandParam: capPublicField(searchParams.get('brand'), 64),
      campaignParam: capPublicField(searchParams.get('campaign'), 100),
      brandLabel: capPublicField(searchParams.get('brandLabel'), 120),
    });
  } catch (err: any) {
    console.error('[wallet-pass-route] Error generating pass via GET:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to generate Apple Wallet pass' },
      { status: 500 }
    );
  }
}
