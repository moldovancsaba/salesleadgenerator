import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { isRecipientSuppressed, suppressRecipient } from '@/lib/suppression';
import { maskUnsubscribeEmail, verifyUnsubscribeToken } from '@/lib/unsubscribe-token';

export const dynamic = 'force-dynamic';

async function extractTokenFromRequest(request: NextRequest): Promise<string> {
  const queryToken = (request.nextUrl.searchParams.get('token') || '').trim();
  if (queryToken) return queryToken;

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => ({}))) as { token?: unknown };
    return typeof body.token === 'string' ? body.token.trim() : '';
  }

  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    const val = form?.get('token');
    return typeof val === 'string' ? val.trim() : '';
  }

  return '';
}

/**
 * Scanner-safe token inspection for `/unsubscribe?token=...`.
 * Never mutates suppression state on GET so automated link-preview scanners cannot opt users out.
 */
export async function GET(request: NextRequest) {
  const token = (request.nextUrl.searchParams.get('token') || '').trim();
  const verified = verifyUnsubscribeToken(token);
  if (!verified.ok) {
    return NextResponse.json({ valid: false, error: verified.error }, { status: 400 });
  }

  const brandConfig = await getBrandConfig(verified.brand);
  let alreadyUnsubscribed = false;

  if (isMongoConfigured()) {
    try {
      const client = await clientPromise;
      const status = await isRecipientSuppressed(
        client.db(),
        verified.brand,
        verified.tenantId,
        verified.email
      );
      alreadyUnsubscribed = status.suppressed;
    } catch {
      // Non-fatal preview fallback
    }
  }

  return NextResponse.json({
    valid: true,
    brand: verified.brand,
    brandLabel: brandConfig?.label || verified.brand,
    maskedEmail: maskUnsubscribeEmail(verified.email),
    alreadyUnsubscribed,
  });
}

/**
 * Executes an opt-out from either the `/unsubscribe` confirmation button (JSON)
 * or an RFC 8058 Gmail/Yahoo/Apple Mail native header action (`List-Unsubscribe=One-Click`).
 */
export async function POST(request: NextRequest) {
  const token = await extractTokenFromRequest(request);
  const verified = verifyUnsubscribeToken(token);
  if (!verified.ok) {
    return NextResponse.json({ unsubscribed: false, error: verified.error }, { status: 400 });
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Unsubscribe service is temporarily unavailable' }, { status: 503 });
  }

  try {
    const client = await clientPromise;
    const db = client.db();

    await suppressRecipient(db, {
      brand: verified.brand,
      tenantId: verified.tenantId,
      target: verified.email,
      reason: 'unsubscribed',
    });

    // Also halt any active outreach cadence for matching leads in this brand's collection
    try {
      const brandConfig = await getBrandConfig(verified.brand);
      if (brandConfig?.dbCollection) {
        const nowIso = new Date().toISOString();
        await db.collection(brandConfig.dbCollection).updateMany(
          {
            contactEmails: verified.email,
            'activeCadence.status': 'active',
          },
          {
            $set: {
              'activeCadence.status': 'stopped',
              'activeCadence.stoppedReason': 'unsubscribed',
              'activeCadence.stoppedAt': nowIso,
            },
          }
        );
      }
    } catch (cadenceErr) {
      console.error('[API:unsubscribe] cadence stop warning:', cadenceErr);
    }

    return NextResponse.json({
      unsubscribed: true,
      brand: verified.brand,
      maskedEmail: maskUnsubscribeEmail(verified.email),
    });
  } catch (err: any) {
    console.error('[API:unsubscribe] POST error:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to process unsubscribe request' },
      { status: 500 }
    );
  }
}
