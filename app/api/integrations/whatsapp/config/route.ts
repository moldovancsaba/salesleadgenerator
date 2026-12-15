import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireBrandAccessSession } from '@/lib/require-brand-session';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import {
  getActiveWhatsAppCredentials,
  verifyAndSaveWhatsAppConfig,
  type StoredWhatsAppCredentials,
} from '@/lib/whatsapp-automation';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const brand = await resolveBrand(searchParams.get('brand') || 'sport-listing');
  if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  const claimsOrRes = await requireBrandAccessSession(request, brand);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const tenantId = searchParams.get('tenantId') || 'default';
  const client = await clientPromise;
  const creds = await getActiveWhatsAppCredentials(client.db(), brand, tenantId);

  if (!creds) {
    return NextResponse.json({ connected: false });
  }

  return NextResponse.json({
    connected: true,
    vendor: creds.vendor,
    summary:
      creds.vendor === 'meta_cloud'
        ? {
            phoneNumberId: creds.phoneNumberId,
            displayPhoneNumber: creds.displayPhoneNumber,
            hasWebhookVerifyToken: Boolean(creds.webhookVerifyToken),
            hasAppSecret: Boolean(creds.appSecret),
          }
        : {
            accountSid: creds.accountSid,
            fromNumber: creds.fromNumber,
          },
  });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const body = await request.json().catch(() => ({}));
  const brand = await resolveBrand(body.brand || 'sport-listing');
  if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

  const claimsOrRes = await requireBrandAccessSession(request, brand);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isIntegrationEncryptionConfigured()) {
    return NextResponse.json(
      { error: 'Integration credential encryption is not configured' },
      { status: 503 }
    );
  }
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const vendor = body.vendor === 'twilio' ? 'twilio' : 'meta_cloud';
  const credentials: StoredWhatsAppCredentials =
    vendor === 'meta_cloud'
      ? {
          vendor: 'meta_cloud',
          accessToken: String(body.accessToken || ''),
          phoneNumberId: String(body.phoneNumberId || ''),
          businessAccountId: typeof body.businessAccountId === 'string' ? body.businessAccountId.trim() : undefined,
          webhookVerifyToken: typeof body.webhookVerifyToken === 'string' ? body.webhookVerifyToken.trim() : undefined,
          appSecret: typeof body.appSecret === 'string' ? body.appSecret.trim() : undefined,
        }
      : {
          vendor: 'twilio',
          accountSid: String(body.accountSid || ''),
          authToken: String(body.authToken || ''),
          fromNumber: String(body.fromNumber || ''),
        };

  const tenantId = typeof body.tenantId === 'string' && body.tenantId.trim() ? body.tenantId.trim() : 'default';
  const client = await clientPromise;
  const saved = await verifyAndSaveWhatsAppConfig(client.db(), {
    brand,
    tenantId,
    connectedBy: claimsOrRes.sub,
    credentials,
  });

  if (!saved.ok) {
    return NextResponse.json({ error: saved.error }, { status: saved.status });
  }

  return NextResponse.json({
    ok: true,
    connected: true,
    providerAccountLabel: saved.providerAccountLabel,
  });
}
