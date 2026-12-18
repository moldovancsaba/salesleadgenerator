import { NextResponse, type NextRequest } from 'next/server';
import { ObjectId } from 'mongodb';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig, resolveBrand, type Brand } from '@/app/lib/brand';
import { requireBrandAccessApi } from '@/lib/require-brand-access-api';
import { getTenantId, tenantFilter } from '@/lib/tenant';
import { resolveSessionFromIdToken } from '@/lib/session';
import { getUserConnection, getPreferredUserMailConnection } from '@/app/lib/integration-store';
import { isResendSendConfigured, sendManualEmail, type LeadForSend } from '@/lib/outreach-send';
import { completeTaskStep, type ActiveCadence } from '@/lib/cadences';
import { syncLeadWithPipedrive } from '@/lib/pipedrive-sync';

export const dynamic = 'force-dynamic';

async function getBrand(request: Request): Promise<Brand | null> {
  const url = new URL(request.url);
  const brandParam = url.searchParams.get('brand') || url.searchParams.get('board') || 'sport-listing';
  return resolveBrand(brandParam);
}

/**
 * POST /api/leads/[id]/cadence/approve-draft
 * Approves (with optional subject/body edits) and sends a pending semi-automatic
 * sequence draft step, then advances the lead's sequence enrollment (#360 / backlog #15).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const brand = await getBrand(request);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });

    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
    }

    let leadObjectId: ObjectId;
    try {
      leadObjectId = new ObjectId(id.trim());
    } catch {
      return NextResponse.json({ error: 'Invalid lead id' }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const tenantId = getTenantId(request);
    const config = (await getBrandConfig(brand))!;
    const client = await clientPromise;
    const db = client.db();

    const lead = await db
      .collection(config.dbCollection)
      .findOne({ _id: leadObjectId, ...tenantFilter(tenantId) });
    if (!lead) {
      return NextResponse.json({ error: 'Lead not found' }, { status: 404 });
    }

    const active = lead.activeCadence as ActiveCadence | null | undefined;
    if (!active || !active.waitingForTask || !active.approvalRequired || !active.approvalDraft) {
      return NextResponse.json(
        { error: 'Lead does not have a pending approval-required sequence draft' },
        { status: 400 }
      );
    }

    const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
    const senderUserId = claims?.sub;
    const senderName = claims?.name;
    const senderEmail =
      typeof body.senderEmail === 'string' && body.senderEmail.trim()
        ? body.senderEmail.trim()
        : claims?.email;

    let hasActiveMailbox = false;
    if (senderUserId) {
      const userConn =
        typeof getPreferredUserMailConnection === 'function'
          ? (await getPreferredUserMailConnection(db, senderUserId, senderEmail)) ??
            (await getUserConnection(db, senderUserId, 'gmail', senderEmail))
          : await getUserConnection(db, senderUserId, 'gmail', senderEmail);
      hasActiveMailbox = userConn?.status === 'active';
    }
    if (!hasActiveMailbox && !isResendSendConfigured()) {
      return NextResponse.json(
        { error: 'Email sending is not configured for this environment' },
        { status: 503 }
      );
    }

    const finalSubject =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim()
        : active.approvalDraft.subject;
    const finalBody =
      typeof body.body === 'string' && body.body.trim()
        ? body.body.trim()
        : active.approvalDraft.body;

    if (!finalSubject || !finalBody) {
      return NextResponse.json({ error: 'Draft subject and body are required' }, { status: 400 });
    }

    const cadenceDoc = await db
      .collection('cadences')
      .findOne({ _id: new ObjectId(active.cadenceId), brand, ...tenantFilter(tenantId) });
    if (!cadenceDoc) {
      await db.collection(config.dbCollection).updateOne(
        { _id: leadObjectId },
        { $set: { activeCadence: null, nextActionDueAt: null, nextActionNote: null, updatedAt: new Date() } }
      );
      return NextResponse.json({ error: 'Cadence template not found' }, { status: 404 });
    }

    const currentStep = (cadenceDoc.steps || [])[active.currentStepIndex];
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : `cadence-approve-${id}-${active.cadenceId}-${active.currentStepIndex}-${active.stateVersion ?? 0}`;

    const leadForSend: LeadForSend = {
      _id: id,
      entity_name: lead.entity_name,
      contacts: Array.isArray(lead.contacts) ? lead.contacts : [],
      url: lead.url,
      industry: lead.industry,
      sport_or_sector: lead.sport_or_sector,
    };

    const sendRes = await sendManualEmail(
      db,
      leadForSend,
      {
        id: active.approvalDraft.templateId || 'sequence-approval-draft',
        name: 'Sequence approval draft',
        channel: 'email',
        industry: '',
        subject: finalSubject,
        body: finalBody,
        variables: [],
      },
      {
        brand,
        tenantId,
        idempotencyKey,
        documentIds: currentStep?.documentIds,
        senderUserId,
        senderName,
        senderEmail,
        targetContactEmail: active.approvalDraft.toEmail,
        targetContactName: active.approvalDraft.contactName,
        includeSignature: true,
        replyInThread: true,
      }
    );

    if (!sendRes.sent) {
      return NextResponse.json(
        { error: sendRes.reason || 'Failed to send approved sequence draft', sent: false },
        { status: 422 }
      );
    }

    const now = new Date();
    const nextActive = completeTaskStep(
      { id: cadenceDoc._id.toString(), steps: cadenceDoc.steps || [] },
      active,
      now
    );

    await db.collection(config.dbCollection).updateOne(
      {
        _id: leadObjectId,
        'activeCadence.currentStepIndex': active.currentStepIndex,
      },
      {
        $set: {
          activeCadence: nextActive,
          nextActionDueAt: null,
          nextActionNote: null,
          lastSequenceChannelResult: {
            channel: 'email',
            mode: 'approval_draft',
            status: 'sent',
            at: now.toISOString(),
          },
          updatedAt: now,
        },
      }
    );

    await syncLeadWithPipedrive(db, {
      brand,
      tenantId,
      leadId: id,
      activityEvent: {
        eventKey: `cadence:${active.cadenceId}:step:${active.currentStepIndex}`,
        subject: `Sent approved sequence email: ${finalSubject}`,
        activityType: 'email',
        dueDate: active.taskDueAt || active.stepDueAt,
        done: true,
        note: finalBody.slice(0, 500),
      },
      now,
    }).catch(() => {});

    return NextResponse.json({
      ok: true,
      sent: true,
      outreachLogId: sendRes.outreachLogId,
      gmailMessageId: sendRes.gmailMessageId,
      resendEmailId: sendRes.resendEmailId,
      activeCadence: nextActive,
      completed: !nextActive,
    });
  } catch (error: any) {
    console.error('[API:leads/[id]/cadence/approve-draft] POST error:', error);
    return NextResponse.json({ error: 'Failed to approve and send sequence draft' }, { status: 500 });
  }
}
