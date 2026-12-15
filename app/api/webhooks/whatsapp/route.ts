import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import {
  extractEventsFromMetaPayload,
  getActiveWhatsAppCredentials,
  normalizeWhatsAppE164,
  processNormalizedWhatsAppEvents,
  verifyMetaWhatsAppSignature,
  verifyTwilioWhatsAppSignature,
  type NormalizedWhatsAppWebhookEvent,
} from '@/lib/whatsapp-automation';

export const dynamic = 'force-dynamic';

/**
 * GET /api/webhooks/whatsapp
 * Meta WhatsApp Cloud API webhook verification handshake (`hub.mode=subscribe`).
 * Returns raw `hub.challenge` plain text when `hub.verify_token` matches.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get('hub.mode');
  const verifyToken = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode !== 'subscribe' || !verifyToken || challenge === null) {
    return new Response('Forbidden', { status: 403 });
  }

  const envToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  if (envToken && verifyToken === envToken) {
    return new Response(challenge, {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const brand = await resolveBrand(searchParams.get('brand') || 'sport-listing');
  if (brand && isMongoConfigured()) {
    const client = await clientPromise;
    const creds = await getActiveWhatsAppCredentials(client.db(), brand);
    if (
      creds?.vendor === 'meta_cloud' &&
      creds.webhookVerifyToken &&
      verifyToken === creds.webhookVerifyToken
    ) {
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }

  return new Response('Forbidden', { status: 403 });
}

/**
 * POST /api/webhooks/whatsapp
 * Handles signed inbound WhatsApp replies and outbound delivery statuses for both
 * Meta WhatsApp Cloud API (`X-Hub-Signature-256`) and Twilio WhatsApp (`X-Twilio-Signature`).
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const brand = (await resolveBrand(searchParams.get('brand') || 'sport-listing')) || 'sport-listing';
  const tenantId = searchParams.get('tenantId') || 'default';
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  const rawBody = await request.text();

  const client = await clientPromise;
  const db = client.db();
  const storedCreds = await getActiveWhatsAppCredentials(db, brand, tenantId);

  // Branch A: Twilio form-urlencoded webhook (`X-Twilio-Signature`)
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const formParams = Object.fromEntries(new URLSearchParams(rawBody).entries());
    const twilioSig = request.headers.get('x-twilio-signature');
    const authToken =
      (storedCreds?.vendor === 'twilio' ? storedCreds.authToken : undefined) ||
      process.env.TWILIO_AUTH_TOKEN;

    const parsedReqUrl = new URL(request.url);
    const pathAndQuery = `${parsedReqUrl.pathname}${parsedReqUrl.search}`;
    const candidateUrls = new Set<string>([request.url]);
    const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
    const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host')?.trim();
    if (fwdHost) {
      candidateUrls.add(`${fwdProto}://${fwdHost}${pathAndQuery}`);
    }
    const configuredAppUrl = (process.env.APP_URL || process.env.NEXT_PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
    if (configuredAppUrl) {
      candidateUrls.add(`${configuredAppUrl}${pathAndQuery}`);
    }
    candidateUrls.add(`https://sales.haho.ai${pathAndQuery}`);

    const twilioVerified = Array.from(candidateUrls).some((urlCandidate) =>
      verifyTwilioWhatsAppSignature(urlCandidate, formParams, twilioSig, authToken)
    );
    if (!twilioVerified) {
      return NextResponse.json({ error: 'Invalid Twilio webhook signature' }, { status: 401 });
    }

    const messageSid = String(formParams.MessageSid || formParams.SmsSid || '').trim();
    const messageStatus = String(formParams.MessageStatus || formParams.SmsStatus || '').trim().toLowerCase();
    const fromRaw = String(formParams.From || '').trim();
    const bodyText = String(formParams.Body || '').trim();

    const events: NormalizedWhatsAppWebhookEvent[] = [];
    if (messageSid && (messageStatus === 'sent' || messageStatus === 'delivered' || messageStatus === 'read' || messageStatus === 'failed')) {
      events.push({
        kind: 'delivery_status',
        messageId: messageSid,
        status: messageStatus,
      });
    } else if (messageSid && fromRaw) {
      events.push({
        kind: 'inbound_message',
        messageId: messageSid,
        fromPhone: normalizeWhatsAppE164(fromRaw) || fromRaw,
        bodyText,
      });
    }

    await processNormalizedWhatsAppEvents(db, { brand, tenantId, events });
    return new Response('<Response></Response>', {
      status: 200,
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    });
  }

  // Branch B: Meta WhatsApp Business Cloud JSON webhook (`X-Hub-Signature-256`)
  const metaSig = request.headers.get('x-hub-signature-256');
  const appSecret =
    (storedCreds?.vendor === 'meta_cloud' ? storedCreds.appSecret : undefined) ||
    process.env.WHATSAPP_APP_SECRET;

  if (!verifyMetaWhatsAppSignature(rawBody, metaSig, appSecret)) {
    return NextResponse.json({ error: 'Invalid Meta webhook signature' }, { status: 401 });
  }

  let parsed: Record<string, any>;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const events = extractEventsFromMetaPayload(parsed);
  const summary = await processNormalizedWhatsAppEvents(db, { brand, tenantId, events });

  return NextResponse.json({ ok: true, ...summary });
}
