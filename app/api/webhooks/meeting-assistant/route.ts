import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveBrand } from '@/app/lib/brand';
import { requireMachineKeyApi } from '@/lib/require-brand-access-api';
import {
  ingestMeetingAssistantDraft,
  verifyWebhookHmacSha256,
} from '@/lib/meeting-assistant-drafts';

export const dynamic = 'force-dynamic';

/**
 * POST /api/webhooks/meeting-assistant
 * Direct webhook / API ingestion endpoint for external meeting-assistant follow-up drafts (#352).
 *
 * Authentication (fail-closed):
 * 1. HMAC-SHA256 header (`x-assistant-signature` or `x-webhook-signature`: `sha256=<hex>`)
 *    verified against `MEETING_ASSISTANT_WEBHOOK_SECRET`, OR
 * 2. Scoped workspace machine API key (`x-api-key` / `Authorization: Bearer ...`).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const rawBody = await request.text();
    let payload: Record<string, any>;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
    }

    const rawBrand =
      payload?.brand ||
      new URL(request.url).searchParams.get('brand') || 'sport-listing';
    const brand = await resolveBrand(rawBrand);
    if (!brand) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    const sigHeader =
      request.headers.get('x-assistant-signature') ||
      request.headers.get('x-webhook-signature');
    const webhookSecret = process.env.MEETING_ASSISTANT_WEBHOOK_SECRET;
    const hmacAuthenticated = verifyWebhookHmacSha256(rawBody, sigHeader, webhookSecret);

    if (!hmacAuthenticated) {
      const apiKeyErr = await requireMachineKeyApi(request, brand);
      if (apiKeyErr) return apiKeyErr;
    }

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    const client = await clientPromise;
    const result = await ingestMeetingAssistantDraft(client.db(), {
      brand,
      tenantId: typeof payload.tenantId === 'string' ? payload.tenantId : 'default',
      provider: typeof payload.provider === 'string' ? payload.provider : 'meeting_assistant',
      externalDraftId: String(payload.externalDraftId || payload.draftId || payload.id || ''),
      gmailDraftId: typeof payload.gmailDraftId === 'string' ? payload.gmailDraftId : undefined,
      rfcMessageId: typeof payload.rfcMessageId === 'string' ? payload.rfcMessageId : undefined,
      threadId: typeof payload.threadId === 'string' ? payload.threadId : undefined,
      inReplyTo: typeof payload.inReplyTo === 'string' ? payload.inReplyTo : undefined,
      references: typeof payload.references === 'string' ? payload.references : undefined,
      senderEmail: String(payload.senderEmail || payload.from || ''),
      to: payload.to,
      cc: payload.cc,
      subject: String(payload.subject || ''),
      bodyText: typeof payload.bodyText === 'string' ? payload.bodyText : payload.body,
      bodyHtml: typeof payload.bodyHtml === 'string' ? payload.bodyHtml : undefined,
      meetingTitle: typeof payload.meetingTitle === 'string' ? payload.meetingTitle : undefined,
      meetingEndedAt: typeof payload.meetingEndedAt === 'string' ? payload.meetingEndedAt : undefined,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json(
      {
        ok: true,
        deduplicatedUpdate: result.deduplicatedUpdate,
        draft: {
          externalDraftId: result.draft.externalDraftId,
          provider: result.draft.provider,
          senderEmail: result.draft.senderEmail,
          to: result.draft.to,
          subject: result.draft.subject,
          matchedLeadId: result.draft.matchedLeadId ?? null,
          matchedThreadId: result.draft.matchedThreadId ?? null,
          status: result.draft.status,
        },
      },
      { status: result.deduplicatedUpdate ? 200 : 201 }
    );
  } catch (error: any) {
    console.error('[API:webhooks/meeting-assistant] POST error:', error);
    return NextResponse.json({ error: 'Failed to ingest meeting assistant draft' }, { status: 500 });
  }
}
