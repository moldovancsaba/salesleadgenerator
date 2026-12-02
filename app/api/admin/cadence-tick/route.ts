import { NextResponse } from 'next/server'
import { ObjectId } from 'mongodb'
import type { Db } from 'mongodb'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey, requireApiKey } from '../../../../lib/api-auth'
import { tenantFilter } from '../../../../lib/tenant'
import { getAllBrandConfigs } from '../../../lib/brand'
import { DEFAULT_OUTREACH_TEMPLATES } from '../../../lib/outreach/default-templates'
import type { OutreachTemplate } from '../../../lib/outreach/default-templates'
import {
  advanceActiveCadence,
  computeStepDueAt,
  resolveStepIndexById,
  resolveTimeoutBranchTransition,
  selectCadenceStepVariant,
} from '../../../../lib/cadences'
import type { CadenceStep, ActiveCadence } from '../../../../lib/cadences'
import { sendAutomatedEmail, isResendSendConfigured } from '../../../../lib/outreach-send'
import type { LeadForSend } from '../../../../lib/outreach-send'
import { buildPersonalizationContext, interpolateTemplate } from '../../../../lib/template-personalization'
import { buildWhatsAppUrl } from '../../../../lib/messaging-urls'
import { normalizeContact } from '../../../../lib/contacts'
import { syncTaskReminderToGoogleCalendar } from '../../../../lib/gcal-sync'
import {
  downtimeExceeded,
  getSchedulerState,
  recordHeartbeat,
  recordRecoverySummary,
  SlotBook,
  RECOVERY_MAX_SENDS_PER_HOUR,
  RECOVERY_MIN_GAP_SECONDS,
  DEFAULT_DAILY_CAP,
  DEFAULT_MIN_SPACING_SECONDS,
  type RecoverySummary,
} from '../../../../lib/scheduler-recovery'
import { isRecipientSuppressed } from '../../../../lib/suppression'
import { dispatchAutomatedWhatsAppStep } from '../../../../lib/whatsapp-automation'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Matches MAX_SCAN_SIZE (app/api/admin/duplicate-scan/route.ts) / MAX_BULK_SIZE
// (app/api/leads/bulk/route.ts)'s existing "cap a batch op, never silently
// drop the remainder" precedent — a lead past the cap simply gets picked up
// on tomorrow's tick, not lost. Applied per-brand (issue #151's own
// Architecture section caps it inside the per-brand loop), so a busy brand
// can't starve another's due leads within one run.
const MAX_CADENCE_SENDS_PER_TICK = 200
const TENANT_ID = 'default'

const REMINDER_NOTE_DEFAULTS: Record<'linkedin' | 'call' | 'whatsapp' | 'general', string> = {
  linkedin: 'LinkedIn touch due (cadence)',
  call: 'Call due (cadence)',
  whatsapp: 'WhatsApp follow-up due (cadence)',
  general: 'Task due (cadence)',
}

type TickSummary = {
  processed: number
  emailsSent: number
  whatsappSent?: number
  draftsCreated?: number
  branchesTaken?: number
  remindersSet: number
  cadencesCompleted: number
  emailStepsHeld: number
  recoveryMode?: boolean
  recoverySummary?: RecoverySummary
  failures: Array<{ leadId: string; brand: string; reason: string }>
}

// A cadence step's templateId may reference either a brand's own persisted
// `outreach_templates` document or one of the built-in DEFAULT_OUTREACH_TEMPLATES
// (never a real ObjectId) — same two-tier resolution GET /api/outreach-templates
// itself falls back through. Returns null (never throws) so a deleted/typo'd
// templateId surfaces as sendAutomatedEmail()'s own "template not found" path
// rather than crashing the tick.
async function resolveTemplate(db: Db, brand: string, templateId: string | undefined): Promise<OutreachTemplate | null> {
  if (!templateId) return null
  try {
    const doc = await db.collection('outreach_templates').findOne({ _id: new ObjectId(templateId), ...tenantFilter(TENANT_ID), brand })
    if (doc) {
      return {
        id: doc._id.toString(),
        name: doc.name,
        channel: doc.channel,
        industry: doc.industry,
        subject: doc.subject,
        body: doc.body,
        variables: doc.variables || [],
        tags: doc.tags || [],
      }
    }
  } catch {
    // Not a valid ObjectId — falls through to the default-template lookup
    // below rather than treating a built-in template id as an error.
  }
  return DEFAULT_OUTREACH_TEMPLATES.find((t) => t.id === templateId) || null
}

async function runCadenceTick(): Promise<TickSummary> {
  const client = await clientPromise
  const db = client.db()
  const now = new Date()
  const nowIso = now.toISOString()

  const schedulerState = await getSchedulerState(db)
  const isRecovery = downtimeExceeded(schedulerState?.lastHeartbeatAt, now)
  await recordHeartbeat(db, { mode: isRecovery ? 'recovery' : 'normal' })

  const recoverySummary: RecoverySummary = {
    startedAt: nowIso,
    downtimeSeconds: schedulerState?.lastHeartbeatAt
      ? Math.max(0, Math.round((now.getTime() - new Date(schedulerState.lastHeartbeatAt).getTime()) / 1000))
      : 0,
    candidatesFound: 0,
    cancelledReply: 0,
    cancelledSuppression: 0,
    heldPaused: 0,
    manualTasksMaterialized: 0,
    automatedRescheduled: 0,
    sameDayCount: 0,
    futureDayCount: 0,
  }

  const summary: TickSummary = {
    processed: 0,
    emailsSent: 0,
    remindersSet: 0,
    cadencesCompleted: 0,
    emailStepsHeld: 0,
    recoveryMode: isRecovery,
    failures: [],
  }

  // Derived from BRAND_CONFIG, never a hardcoded brand list (issue #147's
  // own fix for the same class of bug) — a future brand needs no change here.
  const allBrandConfigs = await getAllBrandConfigs()
  for (const brand of Object.keys(allBrandConfigs)) {
    const config = allBrandConfigs[brand]
    const leadsCollection = db.collection(config.dbCollection)

    // Pacing & limits: count sends already dispatched today for this brand
    const startOfDay = new Date(now)
    startOfDay.setUTCHours(0, 0, 0, 0)
    const sentToday = await db.collection('outreach_logs').countDocuments({
      brand,
      sentAutomatically: true,
      createdAt: { $gte: startOfDay.toISOString() },
    })
    let remainingTodayCap = Math.max(0, DEFAULT_DAILY_CAP - sentToday)

    // Pre-populate slot book with recent automated sends in the last 2 hours
    const recentCutoff = new Date(now.getTime() - 2 * 60 * 60 * 1000)
    const recentLogs = await db.collection('outreach_logs')
      .find({
        brand,
        sentAutomatically: true,
        createdAt: { $gte: recentCutoff.toISOString() },
      })
      .project({ createdAt: 1 })
      .toArray()
    const slotBook = new SlotBook(recentLogs.map((l: any) => l.createdAt))

    // Sorted oldest-due-first so the per-brand cap consistently favors the
    // most-overdue leads at the boundary, not an arbitrary cursor order
    // (issue #151's own edge case). ISO-8601 strings sort lexicographically
    // in the same order as chronologically, so a plain string sort is correct.
    const dueLeads = await leadsCollection
      .find({
        ...tenantFilter(TENANT_ID),
        'activeCadence.stepDueAt': { $lte: nowIso },
        'activeCadence.waitingForTask': { $ne: true },
      })
      .sort({ 'activeCadence.stepDueAt': 1 })
      .limit(MAX_CADENCE_SENDS_PER_TICK)
      .toArray()

    if (isRecovery) {
      recoverySummary.candidatesFound += dueLeads.length
    }

    for (const leadDoc of dueLeads) {
      summary.processed++
      const leadId = leadDoc._id.toString()
      const active = leadDoc.activeCadence as ActiveCadence

      // CRM Invariant 3: completion gating. If waiting for manual task, skip.
      if (active.waitingForTask) {
        continue
      }

      // CRM Invariant 1 & 2: recheck suppression and human reply before attempting send
      const primaryContact = Array.isArray(leadDoc.contacts)
        ? leadDoc.contacts.find((c: any) => c.isDecisionMaker) || leadDoc.contacts[0]
        : undefined
      const recipientEmail = primaryContact?.email || leadDoc.email

      let isSuppressed = false
      if (recipientEmail) {
        const supResult = await isRecipientSuppressed(db, brand, TENANT_ID, recipientEmail, now)
        isSuppressed = supResult.suppressed
      }
      if (isSuppressed) {
        await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null, updatedAt: now } })
        summary.failures.push({ leadId, brand, reason: 'cancelled_suppressed' })
        if (isRecovery) recoverySummary.cancelledSuppression++
        continue
      }

      if (leadDoc.status === 'REPLIED' || leadDoc.hasCustomerReplied === true) {
        await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null, updatedAt: now } })
        summary.failures.push({ leadId, brand, reason: 'cancelled_replied' })
        if (isRecovery) recoverySummary.cancelledReply++
        continue
      }

      let cadenceObjectId: ObjectId | null = null
      try {
        cadenceObjectId = new ObjectId(active.cadenceId)
      } catch {
        cadenceObjectId = null
      }

      const cadenceDoc = cadenceObjectId ? await db.collection('cadences').findOne({ _id: cadenceObjectId }) : null

      // Issue #149's own edge case, handled here rather than crashing the
      // whole run over one bad lead: a cadence template deleted while a lead
      // was actively enrolled on it. Clears the dangling enrollment and
      // moves on.
      if (!cadenceDoc) {
        await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null } })
        summary.failures.push({ leadId, brand, reason: 'cadence template not found' })
        continue
      }

      // An operator who disabled a cadence mid-flight should not have it
      // silently keep firing for leads already enrolled — cleared, not
      // skipped-forever (issue #151's own Acceptance Criteria).
      if (cadenceDoc.enabled !== true) {
        await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null } })
        summary.failures.push({ leadId, brand, reason: 'cadence disabled' })
        if (isRecovery) recoverySummary.heldPaused++
        continue
      }

      const steps: CadenceStep[] = cadenceDoc.steps || []
      let activeForExec: ActiveCadence = active
      let currentStep = steps[activeForExec.currentStepIndex]
      if (!currentStep) {
        await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null } })
        summary.failures.push({ leadId, brand, reason: 'step index out of range' })
        continue
      }

      const cadenceForAdvance = { id: cadenceDoc._id.toString(), steps }

      // Backlog #14: Decision node evaluation on timeout (no human reply arrived before stepDueAt).
      // Transitions to configured timeout fallback branch; if that fallback step has 0 wait days
      // (e.g. immediate WhatsApp fallback after silence), executes/materializes it in this same tick.
      if (currentStep.channel === 'decision' || currentStep.nodeType === 'decision') {
        const timeoutNext = resolveTimeoutBranchTransition(cadenceForAdvance, activeForExec, now)
        summary.branchesTaken = (summary.branchesTaken || 0) + 1
        if (!timeoutNext) {
          await leadsCollection.updateOne(
            { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
            {
              $set: {
                activeCadence: null,
                lastSequenceChannelResult: {
                  channel: 'decision',
                  status: 'timeout_stopped',
                  at: nowIso,
                },
                updatedAt: now,
              },
            }
          )
          summary.cadencesCompleted++
          continue
        }

        const branchedStep = steps[timeoutNext.currentStepIndex]
        if (!branchedStep || branchedStep.waitDaysAfterPrevious > 0) {
          await leadsCollection.updateOne(
            { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
            {
              $set: {
                activeCadence: timeoutNext,
                lastSequenceChannelResult: {
                  channel: 'decision',
                  status: 'timeout_branched',
                  at: nowIso,
                },
                updatedAt: now,
              },
            }
          )
          continue
        }

        activeForExec = timeoutNext
        currentStep = branchedStep
      }

      // Backlog #16: Reply-channel continuation — if the contact already replied on a specific
      // channel (`preferredReplyChannel`), route follow-up onto that active reply channel rather
      // than sending parallel cold follow-ups across multiple channels.
      const preferredReplyChannel =
        activeForExec.preferredReplyChannel ||
        (leadDoc.preferredReplyChannel as ActiveCadence['preferredReplyChannel'])
      const effectiveChannel =
        preferredReplyChannel === 'whatsapp' && currentStep.channel === 'email'
          ? 'whatsapp'
          : preferredReplyChannel === 'email' && currentStep.channel === 'whatsapp'
          ? 'email'
          : currentStep.channel
      const effectiveDeliveryMode =
        preferredReplyChannel === 'email' && currentStep.channel === 'whatsapp'
          ? 'approval_draft'
          : currentStep.deliveryMode || 'auto_send'

      if (effectiveChannel === 'email' && effectiveDeliveryMode === 'approval_draft') {
        // Backlog #15: Semi-automatic approval-required step creates an editable draft and waits.
        const template = await resolveTemplate(db, brand, currentStep.templateId)
        const normContact = primaryContact ? normalizeContact(primaryContact) : null
        const pCtx = buildPersonalizationContext({ lead: leadDoc, contact: normContact })
        const draftSubject = template?.subject
          ? interpolateTemplate(template.subject, pCtx)
          : currentStep.label || `Follow-up with ${leadDoc.entity_name || 'your team'}`
        const draftBody = template?.body
          ? interpolateTemplate(template.body, pCtx)
          : currentStep.reminderNote || ''

        const waitingApproval: ActiveCadence = {
          ...activeForExec,
          waitingForTask: true,
          approvalRequired: true,
          stepChannel: 'email',
          taskStepId: currentStep.id,
          taskDueAt: nowIso,
          reminderNote: `Review & approve sequence email draft: "${draftSubject}"`,
          approvalDraft: {
            subject: draftSubject,
            body: draftBody,
            toEmail: recipientEmail,
            contactName: primaryContact?.name,
            templateId: currentStep.templateId,
            createdAt: nowIso,
          },
          status: 'waiting_approval',
        }

        await leadsCollection.updateOne(
          { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
          {
            $set: {
              nextActionDueAt: nowIso,
              nextActionNote: waitingApproval.reminderNote,
              activeCadence: waitingApproval,
              lastSequenceChannelResult: {
                channel: 'email',
                mode: 'approval_draft',
                status: 'draft_ready',
                at: nowIso,
              },
              updatedAt: now,
            },
          }
        )
        summary.draftsCreated = (summary.draftsCreated || 0) + 1
        summary.remindersSet++
        continue
      }

      if (effectiveChannel === 'email') {
        // Critical Invariants 4 & 5: Check sending pacing, min-spacing, hourly recovery throttle, and daily cap
        const minGap = isRecovery ? RECOVERY_MIN_GAP_SECONDS : DEFAULT_MIN_SPACING_SECONDS
        const maxPerHour = isRecovery ? RECOVERY_MAX_SENDS_PER_HOUR : 60
        const policy = {
          now,
          minGapSeconds: minGap,
          maxPerHour,
          todayCap: remainingTodayCap,
          futureDayCap: DEFAULT_DAILY_CAP,
        }

        if (!slotBook.fits(now, policy)) {
          // Does not fit right now — redistribute to conservative future slot!
          const placement = slotBook.place(now, policy)
          if (placement.placed) {
            await leadsCollection.updateOne(
              { _id: leadDoc._id },
              { $set: { 'activeCadence.stepDueAt': placement.slot.toISOString(), 'activeCadence.status': 'active', updatedAt: now } }
            )
            if (isRecovery) {
              recoverySummary.automatedRescheduled++
              const isSameDay = placement.slot.getUTCDate() === now.getUTCDate()
              if (isSameDay) recoverySummary.sameDayCount++
              else recoverySummary.futureDayCount++
            }
          }
          continue
        }

        // Issue #224: with no RESEND_API_KEY every send is guaranteed to fail,
        // and the advance-on-failure rule below would silently walk every
        // enrolled lead through its email steps without sending anything.
        // Hold the step instead — no send attempt, no advance — so the
        // cadence resumes exactly where it was once sending is configured.
        if (!isResendSendConfigured()) {
          summary.emailStepsHeld++
          summary.failures.push({ leadId, brand, reason: 'email sending not configured (RESEND_API_KEY unset): step held, cadence not advanced' })
          continue
        }
        const selectedVariant = selectCadenceStepVariant(
          leadId,
          activeForExec.currentStepIndex,
          Boolean(currentStep.variantTemplateId)
        )
        const chosenTemplateId =
          selectedVariant === 'B' && currentStep.variantTemplateId
            ? currentStep.variantTemplateId
            : currentStep.templateId
        const template = await resolveTemplate(db, brand, chosenTemplateId)
        const leadForSend: LeadForSend = { ...leadDoc, _id: leadId }
        const result = await sendAutomatedEmail(db, leadForSend, template, {
          brand,
          tenantId: TENANT_ID,
          cadenceId: cadenceForAdvance.id,
          stepIndex: activeForExec.currentStepIndex,
          cadenceVariant: selectedVariant,
          documentIds: currentStep.documentIds,
        })
        if (result.sent) {
          summary.emailsSent++
          slotBook.occupy(now)
          remainingTodayCap = Math.max(0, remainingTodayCap - 1)
        } else {
          // CRM Invariant 2 & 4: If send was aborted because recipient replied or is suppressed,
          // stop the cadence immediately.
          if (
            result.reason?.startsWith('SEND_CANCELLED_REPLIED') ||
            result.reason?.startsWith('SEND_CANCELLED_SUPPRESSED')
          ) {
            await leadsCollection.updateOne({ _id: leadDoc._id }, { $set: { activeCadence: null, updatedAt: now } })
            summary.failures.push({ leadId, brand, reason: result.reason })
            continue
          }

          // CRM Invariant / Predecessor Handoff 10 (issue #241): Missing required merge variables
          // block the send (personalization_blocked). The cadence step is held rather than advanced,
          // so reps can enrich the missing contact data rather than skipping the step.
          if (result.reason?.startsWith('PERSONALIZATION_BLOCKED')) {
            await leadsCollection.updateOne(
              { _id: leadDoc._id },
              { $set: { 'activeCadence.status': 'blocked_personalization', updatedAt: now } }
            )
            summary.failures.push({ leadId, brand, reason: result.reason })
            continue
          }

          // CRM Invariant / Predecessor Handoff 11 (issue #243): Missing referenced documents
          // in the library block the send (blocked_attachment). The cadence step is held rather than advanced,
          // so reps or operators can restore the missing document rather than skipping the step.
          if (result.reason?.startsWith('ATTACHMENT_MISSING')) {
            await leadsCollection.updateOne(
              { _id: leadDoc._id },
              { $set: { 'activeCadence.status': 'blocked_attachment', updatedAt: now } }
            )
            summary.failures.push({ leadId, brand, reason: result.reason })
            continue
          }

          // Non-Goals: no retry-with-backoff within the same tick — a
          // routing/send failure still advances the cadence (logged here,
          // visible in Activity via outreach_logs), never blocks on retry.
          summary.failures.push({ leadId, brand, reason: result.reason || 'send failed' })
        }

        const nextActive = advanceActiveCadence(cadenceForAdvance, activeForExec, now)
        const deliveryStatus = {
          channel: 'email',
          mode: 'auto_send',
          status: result.sent ? 'sent' : 'failed',
          reason: result.reason,
          at: nowIso,
        }
        if (nextActive) {
          await leadsCollection.updateOne(
            { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
            { $set: { activeCadence: nextActive, lastSequenceChannelResult: deliveryStatus } }
          )
        } else {
          await leadsCollection.updateOne(
            { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
            { $set: { activeCadence: null, lastSequenceChannelResult: deliveryStatus } }
          )
          summary.cadencesCompleted++
        }
      } else if (effectiveChannel === 'whatsapp') {
        // Backlog #16 & #353: Automated WhatsApp Cloud/Twilio dispatch (when deliveryMode === 'auto_send'
        // and opt-in/template eligible) with safe fallback to manual `wa.me` tasks.
        const rawPhone = primaryContact?.phone || leadDoc.companyPhone || ''
        const template = await resolveTemplate(db, brand, currentStep.templateId)
        const normContact = primaryContact ? normalizeContact(primaryContact) : null
        const pCtx = buildPersonalizationContext({ lead: leadDoc, contact: normContact })
        const rawDraft =
          (template?.body ? interpolateTemplate(template.body, pCtx) : '') ||
          (currentStep.reminderNote ? interpolateTemplate(currentStep.reminderNote, pCtx) : '') ||
          `Hi ${normContact?.firstName || primaryContact?.name || 'there'}, following up regarding ${leadDoc.entity_name || 'our note'}.`

        let downgradedAutoReason: string | undefined
        if (currentStep.deliveryMode === 'auto_send') {
          const waRes = await dispatchAutomatedWhatsAppStep(db, {
            brand,
            tenantId: TENANT_ID,
            lead: leadDoc,
            rawPhone,
            bodyText: rawDraft,
            whatsappTemplateName: currentStep.whatsappTemplateName,
            whatsappLanguage: currentStep.whatsappLanguage,
            templateParams: [
              normContact?.firstName || primaryContact?.name || 'there',
              String(leadDoc.entity_name || ''),
            ],
            cadenceId: cadenceForAdvance.id,
            stepIndex: activeForExec.currentStepIndex,
            now,
          })

          if (waRes.sent) {
            summary.whatsappSent = (summary.whatsappSent || 0) + 1
            const nextActive = advanceActiveCadence(cadenceForAdvance, activeForExec, now)
            const waStatus = {
              channel: 'whatsapp',
              mode: 'auto_send',
              status: 'sent',
              whatsappMessageId: waRes.whatsappMessageId,
              at: nowIso,
            }
            if (nextActive) {
              await leadsCollection.updateOne(
                { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
                { $set: { activeCadence: nextActive, lastSequenceChannelResult: waStatus, updatedAt: now } }
              )
            } else {
              await leadsCollection.updateOne(
                { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
                { $set: { activeCadence: null, lastSequenceChannelResult: waStatus, updatedAt: now } }
              )
              summary.cadencesCompleted++
            }
            continue
          }

          if (waRes.reason?.startsWith('SEND_CANCELLED_SUPPRESSED')) {
            summary.failures.push({ leadId, brand, reason: waRes.reason })
            await leadsCollection.updateOne(
              { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
              {
                $set: {
                  activeCadence: null,
                  lastSequenceChannelResult: {
                    channel: 'whatsapp',
                    mode: 'auto_send',
                    status: 'suppressed',
                    reason: waRes.reason,
                    at: nowIso,
                  },
                  updatedAt: now,
                },
              }
            )
            continue
          }

          downgradedAutoReason = waRes.reason
        }

        const whatsappUrl = buildWhatsAppUrl(rawPhone, rawDraft)

        if (!whatsappUrl) {
          // Missing phone eligibility — take configured fallback branch if present,
          // otherwise materialize a visible fallback task on Today & Lead Detail.
          const fallbackIdx = resolveStepIndexById(
            cadenceForAdvance,
            currentStep.onMissingChannelStepId
          )
          if (fallbackIdx >= 0) {
            const fbStep = steps[fallbackIdx]
            const branchedActive: ActiveCadence = {
              ...activeForExec,
              currentStepIndex: fallbackIdx,
              stepDueAt: computeStepDueAt(fbStep.waitDaysAfterPrevious, now),
              waitingForTask: false,
              lastTransitionReason: 'missing_whatsapp_phone_fallback',
              stateVersion: (activeForExec.stateVersion ?? 0) + 1,
              status: 'active',
            }
            await leadsCollection.updateOne(
              { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
              {
                $set: {
                  activeCadence: branchedActive,
                  lastSequenceChannelResult: {
                    channel: 'whatsapp',
                    status: 'ineligible_branched_fallback',
                    at: nowIso,
                  },
                  updatedAt: now,
                },
              }
            )
            summary.branchesTaken = (summary.branchesTaken || 0) + 1
            continue
          }

          const fallbackNote =
            'WhatsApp fallback ineligible (missing phone number) — complete manual outreach on an available channel'
          const ineligibleWaiting: ActiveCadence = {
            ...activeForExec,
            waitingForTask: true,
            stepChannel: 'whatsapp',
            channelEligibilityIssue: 'missing_phone',
            whatsappDraftText: rawDraft,
            reminderNote: fallbackNote,
            taskStepId: currentStep.id,
            taskDueAt: nowIso,
            status: 'waiting_task',
          }
          await leadsCollection.updateOne(
            { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
            {
              $set: {
                nextActionDueAt: nowIso,
                nextActionNote: fallbackNote,
                activeCadence: ineligibleWaiting,
                lastSequenceChannelResult: {
                  channel: 'whatsapp',
                  status: 'ineligible_missing_phone',
                  at: nowIso,
                },
                updatedAt: now,
              },
            }
          )
          summary.remindersSet++
          continue
        }

        const waNote = currentStep.reminderNote || REMINDER_NOTE_DEFAULTS.whatsapp
        const waitingWhatsApp: ActiveCadence = {
          ...activeForExec,
          waitingForTask: true,
          stepChannel: 'whatsapp',
          whatsappUrl,
          whatsappDraftText: rawDraft,
          reminderNote: waNote,
          taskStepId: currentStep.id,
          taskDueAt: nowIso,
          status: 'waiting_task',
        }
        await leadsCollection.updateOne(
          { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
          {
            $set: {
              nextActionDueAt: nowIso,
              nextActionNote: waNote,
              activeCadence: waitingWhatsApp,
              lastSequenceChannelResult: {
                channel: 'whatsapp',
                status: 'task_ready',
                ...(downgradedAutoReason ? { downgradedFromAutoReason: downgradedAutoReason } : {}),
                at: nowIso,
              },
              updatedAt: now,
            },
          }
        )
        summary.remindersSet++
        if (isRecovery) {
          recoverySummary.manualTasksMaterialized++
        }
      } else {
        // linkedin/call/general — never calls Resend.
        // CRM Invariant 3: manual tasks pause the cadence (completion gating).
        // The cadence scheduler (cadence-tick) MUST NOT advance the step while waiting.
        // Overdue tasks stay waiting and do not auto-complete.
        const reminderNote = currentStep.reminderNote || (REMINDER_NOTE_DEFAULTS as Record<string, string>)[currentStep.channel] || 'Task due (cadence)'
        const waitingCadence: ActiveCadence = {
          ...activeForExec,
          waitingForTask: true,
          stepChannel: currentStep.channel,
          reminderNote,
          taskStepId: currentStep.id,
          taskDueAt: nowIso,
          status: 'waiting_task',
        }
        await leadsCollection.updateOne(
          { _id: leadDoc._id, 'activeCadence.currentStepIndex': active.currentStepIndex },
          {
            $set: {
              nextActionDueAt: nowIso,
              nextActionNote: reminderNote,
              activeCadence: waitingCadence,
              lastSequenceChannelResult: {
                channel: currentStep.channel,
                status: 'task_ready',
                at: nowIso,
              },
              updatedAt: now,
            },
          }
        )
        summary.remindersSet++
        if (isRecovery) {
          recoverySummary.manualTasksMaterialized++
        }

        // Predecessor Handoff 08 (issue #244): Google Calendar Task Reminders Sync
        // Asynchronously sync task reminder to Google Calendar (non-blocking, fail-safe).
        await syncTaskReminderToGoogleCalendar(db, {
          brand,
          tenantId: TENANT_ID,
          taskId: currentStep.id,
          title: reminderNote,
          dueAt: nowIso,
          channel: currentStep.channel,
          contactName: primaryContact?.name,
          contactEmail: primaryContact?.email,
          companyName: leadDoc.entity_name || leadDoc.company,
          instructions: currentStep.reminderNote,
          leadId,
        }).catch(() => {})
      }
    }
  }

  if (isRecovery) {
    recoverySummary.completedAt = new Date().toISOString()
    await recordRecoverySummary(db, recoverySummary)
    summary.recoverySummary = recoverySummary
  }
  await recordHeartbeat(db, { status: 'idle', lastSummary: summary })

  return summary
}

// GET is the Vercel Cron target (automatic `Authorization: Bearer
// $CRON_SECRET`) but also accepts the standard x-api-key admin auth for a
// manual re-trigger — same pattern as every other admin cron route in this
// app (GET /api/admin/forecast-snapshot, GET /api/admin/ticket-size-recalc).
// DECLINE/LOST auto-cancel is deliberately NOT handled here — it's
// immediate, in app/lib/lead-actions.ts and PUT /api/leads/[id] (issue
// #149's own review fix), not deferred to the next day's tick.
export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const summary = await runWithCronHeartbeat(client.db(), 'cadence-tick', () => runCadenceTick())
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/cadence-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run cadence tick' }, { status: 500 })
  }
}

// Manual trigger — key-guarded (x-api-key), identical behavior to GET's
// cron path, exposed separately so a manual re-run never needs to spoof a
// cron header.
export async function POST(request: Request) {
  const authError = requireApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const summary = await runCadenceTick()
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/cadence-tick] POST error:', error)
    return NextResponse.json({ error: 'Failed to run cadence tick' }, { status: 500 })
  }
}
