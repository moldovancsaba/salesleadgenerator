import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '../../../../../lib/mongodb';
import { getBrandConfig } from '../../../../lib/brand';
import { resolveBrandForInboundForm } from '../../../../../lib/inbound-form-slug';
import { checkAndRecordRateLimit } from '../../../../lib/scheduling-store';
import { buildFingerprint } from '../../../../../lib/fingerprint';
import { computeTicketSizeForLead } from '../../../../lib/ticket-size-store';
import { ACTIVITY_LOG_COLLECTION, ensureActivityLogIndexes, truncateBody } from '../../../../lib/activity-log-store';
import {
  validateInboundFormSubmission,
  buildInboundLeadRecord,
  buildRepeatSubmissionUpdate,
  hasMarketingPromoOptIn,
  resolveInboundKanbanColumn,
} from '../../../../../lib/inbound-lead-form';
import { checkInAdvancesColumn } from '../../../../../lib/hostess-scan';

export const dynamic = 'force-dynamic';

function clientIp(request: NextRequest): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ brand: string }> }
) {
  try {
    const { brand: brandParam } = await params;
    const brand = await resolveBrandForInboundForm(brandParam);
    if (!brand) {
      return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    }

    const config = await getBrandConfig(brand);
    if (!config) {
      return NextResponse.json({ error: 'Brand configuration not found' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const validation = validateInboundFormSubmission(body);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const { data: submission } = validation;

    // Silent success for honeypot-triggered bot submissions
    if (submission.honeypotTriggered) {
      return NextResponse.json({ submitted: true }, { status: 201 });
    }

    if (!isMongoConfigured()) {
      return NextResponse.json(
        { error: 'Lead capture service is temporarily unavailable' },
        { status: 503 }
      );
    }

    const client = await clientPromise;
    const db = client.db();
    const tenantId = 'default';

    const allowed = await checkAndRecordRateLimit(db, `${clientIp(request)}|${brand}|inbound-form`);
    if (!allowed) {
      return NextResponse.json(
        { error: 'Too many submissions — please try again in a few minutes' },
        { status: 429 }
      );
    }

    const fingerprint = buildFingerprint(
      submission.entityName,
      submission.websiteUrl,
      submission.region
    );

    const collection = db.collection(config.dbCollection);

    // Check if lead already exists by fingerprint or contact email
    const existing = await collection.findOne({
      $and: [
        { $or: [{ tenantId }, { tenantId: { $exists: false } }, { tenantId: 'default' }] },
        {
          $or: [
            { fingerprint },
            { contactEmails: submission.contactEmail },
          ],
        },
      ],
    });

    let leadId: string;
    const now = new Date();
    const nowIso = now.toISOString();

    if (existing) {
      leadId = existing._id.toString();
      const repeatUpdate = buildRepeatSubmissionUpdate({ existing, submission, now, nowIso });

      await collection.updateOne(
        { _id: existing._id },
        { $set: repeatUpdate }
      );

      if (hasMarketingPromoOptIn(submission) && checkInAdvancesColumn(existing.kanbanColumn, 'ENGAGED')) {
        let promoted = false;
        try {
          const { executeLeadAction } = await import('../../../../lib/lead-actions');
          const actionRes = await executeLeadAction({
            brand,
            tenantId,
            leadId,
            action: 'COLUMN_MOVE',
            payload: { kanbanColumn: 'ENGAGED', sortOrder: Date.now() },
            actorId: 'inbound-form',
            actorEmail: 'noreply@haho.ai',
          });
          promoted = actionRes.success;
        } catch {
          // Fallback below ensures column promotion still persists cleanly
        }
        if (!promoted) {
          await collection.updateOne(
            { _id: existing._id },
            {
              $set: {
                kanbanColumn: 'ENGAGED',
                manualLaneFloorColumn: 'ENGAGED',
                manualLaneOverrideAt: now,
                updatedAt: now,
              },
            }
          );
        }
      }
    } else {
      // Look up default deal owner from sales settings if configured (collection is sso_user_access, issue 389)
      let assignedTo: string | undefined;
      let assignedToEmail: string | undefined;
      try {
        const settingsDoc = await db.collection('company_settings').findOne({ brand, tenantId });
        const defaultOwnerEmail = settingsDoc?.defaultDealOwnerEmail;
        if (defaultOwnerEmail && typeof defaultOwnerEmail === 'string') {
          const cleanOwnerEmail = defaultOwnerEmail.trim().toLowerCase();
          const ownerUser = await db.collection('sso_user_access').findOne({
            email: { $regex: `^${cleanOwnerEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
          });
          if (ownerUser?.ssoUserId) {
            assignedTo = ownerUser.ssoUserId;
            assignedToEmail = typeof ownerUser.email === 'string' ? ownerUser.email.trim().toLowerCase() : cleanOwnerEmail;
          }
        }
      } catch {
        // Non-fatal
      }

      const ticketSizeEstimate = await computeTicketSizeForLead(db, brand, tenantId, {
        size: submission.organizationSize || undefined,
        region: submission.region,
      });

      const targetColumn = resolveInboundKanbanColumn(submission);
      const count = await collection.countDocuments({ kanbanColumn: targetColumn, tenantId });
      const newLead = buildInboundLeadRecord({
        submission,
        tenantId,
        fingerprint,
        sortOrder: count * 100,
        ticketSizeEstimate,
        assignedTo,
        now,
      });

      const insertResult = await collection.insertOne({
        ...newLead,
        ...(assignedToEmail ? { assignedToEmail } : {}),
      });
      leadId = insertResult.insertedId.toString();

      try {
        const { evaluateEventRules } = await import('../../../../lib/automation-store');
        await evaluateEventRules(db, brand, tenantId, 'lead_created', leadId, config.dbCollection);
      } catch (err) {
        console.error('[API:forms/submit] automation evaluation failed', err);
      }

      try {
        const { emitWebhookEvent } = await import('../../../../lib/webhook-store');
        await emitWebhookEvent(db, brand, 'lead.created', {
          leadId,
          tenantId,
          lead: { ...newLead, _id: leadId },
        });
      } catch (err) {
        console.error('[API:forms/submit] webhook emission failed', err);
      }
    }

    // Record inbound-form activity in activityLog
    try {
      await ensureActivityLogIndexes(db);
      await db.collection(ACTIVITY_LOG_COLLECTION).insertOne({
        leadId,
        tenantId,
        brand,
        type: 'note',
        direction: 'inbound',
        fromAddress: submission.contactEmail,
        subject: `Inbound Web Form: ${submission.entityName}`,
        bodyExcerpt: truncateBody(
          submission.message
            ? `${submission.contactName} (${submission.contactTitle}): ${submission.message}`
            : `Inbound inquiry submitted by ${submission.contactName} (${submission.contactEmail}).`
        ),
        matchedContactKey: submission.contactEmail,
        source: 'manual',
        createdAt: now,
      });
    } catch (err) {
      console.error('[API:forms/submit] activityLog write failed', err);
    }

    // Trigger branded confirmation email when the page has either a custom confirmation email enabled
    // or its attendee pass enabled. Lead-only pages with neither switched on send no email.
    if (submission.contactEmail) {
      try {
        const { sendLandingConfirmationEmail } = await import('../../../../../lib/landing-confirmation-email');
        type ConfirmationEmailCfg = import('../../../../../lib/landing-page-schema').LandingPageConfirmationEmailConfig;
        let campaignTitle: string | undefined;
        let venue: string | undefined;
        let eventDate: string | undefined;
        let passesEnabled = true;
        let confirmationEmail: ConfirmationEmailCfg | undefined;
        if (submission.campaign) {
          try {
            const landingStore = await import('../../../../../lib/landing-page-store');
            const { landingPassesEnabled } = await import('../../../../../lib/landing-page-schema');
            const page = await landingStore.getLandingPageBySlug(brand, submission.campaign);
            if (typeof landingStore.incrementLandingPageSubmission === 'function') {
              await landingStore.incrementLandingPageSubmission(brand, submission.campaign);
            }
            passesEnabled = landingPassesEnabled(page);
            confirmationEmail = page?.confirmationEmail;
            campaignTitle = page?.event?.name || page?.title || undefined;
            venue = page?.event?.venue;
            eventDate = page?.event?.date;
          } catch {
            // Non-fatal
          }
        }

        const customEmailEnabled = confirmationEmail?.enabled === true;
        if (customEmailEnabled || passesEnabled) {
          const emailOptions = {
            brand,
            brandLabel: config.label,
            campaign: submission.campaign,
            campaignTitle: campaignTitle || config.label || 'Event Entry Confirmation',
            recipientEmail: submission.contactEmail,
            recipientName: submission.contactName,
            phone: submission.contactPhone,
            country: submission.country,
            postCode: submission.postCode,
            venue,
            eventDate,
            fromEmail: config.fromEmail,
            confirmationEmail: customEmailEnabled ? confirmationEmail : undefined,
          };
          const emailResult = await sendLandingConfirmationEmail(emailOptions);
          if (!emailResult.sent) {
            console.error('[API:forms/submit] confirmation email not sent:', emailResult.error);
          } else {
            try {
              const loggedSubject =
                emailResult.subject ||
                (customEmailEnabled ? confirmationEmail?.subject : undefined) ||
                emailOptions.campaignTitle;
              await db.collection(ACTIVITY_LOG_COLLECTION).insertOne({
                leadId,
                tenantId,
                brand,
                type: 'email',
                direction: 'outbound',
                fromAddress: emailResult.fromAddress || config.fromEmail || `${brand}@haho.ai`,
                toAddresses: [submission.contactEmail],
                subject: loggedSubject,
                bodyExcerpt: truncateBody(
                  `Landing page confirmation email sent to ${submission.contactName} (${submission.contactEmail}).`
                ),
                matchedContactKey: submission.contactEmail.toLowerCase(),
                source: 'manual',
                createdAt: new Date(),
              });
            } catch {
              // Non-fatal
            }
          }
        }
      } catch (err) {
        console.error('[API:forms/submit] confirmation email dispatch failed:', err);
      }
    }

    return NextResponse.json(
      {
        submitted: true,
        leadId,
        deduplicated: Boolean(existing),
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[API:forms/submit] POST error:', error);
    return NextResponse.json({ error: error?.message || 'Failed to submit inquiry' }, { status: 500 });
  }
}
