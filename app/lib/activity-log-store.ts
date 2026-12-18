import type { Db } from 'mongodb'
import { deriveEmailStatus, getCancelReasonLabel, isHumanReply } from '@/lib/email-engagement'

export const ACTIVITY_LOG_COLLECTION = 'activityLog'

// Issue #140 — the first genuinely unified per-lead activity/conversation
// timeline this app has ever had. Deliberately a NEW, separate collection
// rather than embedded on the lead document: email bodies can be large and
// this is expected to grow fast, and every existing GET /api/leads response
// already has enough payload without also carrying full timeline history for
// a board view that never renders it.
//
// Issue #141 (the inbound-email webhook, app/api/webhooks/inbound-email/
// route.ts) is the first real writer to this collection — it now writes on
// every inbound-classified event.
// Issue #200 — 'call' is the first manually-triggered writer to this
// collection (every prior writer was the inbound-email webhook, #141).
// Issue #216 — 'gmail-sync' is the second automated writer, alongside
// 'inbound-webhook'; both can be active for the same brand simultaneously
// (see app/lib/gmail-sync-store.ts's own cross-source dedup guard).
// Issue #207 — 'meeting-scheduled'/'calendar-sync' record a real booked
// Google Calendar event, written by app/lib/scheduling-store.ts's
// bookSlot().
export type ActivityEntryType = 'email-outbound' | 'email-inbound' | 'note' | 'system' | 'call' | 'meeting-scheduled' | 'whatsapp' | 'imessage' | 'sms'
export type ActivitySource = 'inbound-webhook' | 'manual' | 'outreach-log' | 'gmail-sync' | 'outlook-sync' | 'calendar-sync'

// Closed set, chosen to cover the outcomes a rep needs to distinguish for
// reportable call analytics — mirrors app/types.ts's DeclineReason as this
// codebase's existing closed-enum-for-a-manually-chosen-outcome convention.
export type CallDisposition =
  | 'connected' | 'voicemail' | 'no-answer' | 'busy' | 'wrong-number' | 'not-interested'

export const CALL_DISPOSITIONS: CallDisposition[] = [
  'connected', 'voicemail', 'no-answer', 'busy', 'wrong-number', 'not-interested',
]

export function isValidCallDisposition(value: unknown): value is CallDisposition {
  return typeof value === 'string' && (CALL_DISPOSITIONS as string[]).includes(value)
}

export type ActivityEntry = {
  id: string
  leadId: string
  type: ActivityEntryType
  direction: 'outbound' | 'inbound' | null
  fromAddress?: string
  toAddresses?: string[]
  ccAddresses?: string[]
  subject?: string
  bodyExcerpt?: string
  matchedContactKey?: string | null
  // Issue #142 — populated only when the same sender email matched more
  // than one lead's contactEmails[] (e.g. an agency contact listed on
  // multiple leads). leadId stays '' in this case, same as the unmatched
  // (zero-match) case — this is the signal that distinguishes "genuinely
  // unmatched" from "matched, but ambiguously" for manual triage.
  matchedLeadIds?: string[]
  source: ActivitySource
  createdAt: string
  // Issue #200 — call-specific fields, present only when type === 'call'.
  callDisposition?: CallDisposition
  callDurationMinutes?: number
  loggedBy?: string
  // Deal association (predecessor CRM roadmap §CRM line 20)
  dealId?: string
  dealLabel?: string
  // Issue #207 — meeting-specific fields, present only when
  // type === 'meeting-scheduled'.
  meetingStartAt?: string
  meetingEndAt?: string
  meetingProvider?: 'google'
  meetingEventId?: string
  meetingBookedByEmail?: string
  meetingUrl?: string
  // Vega CRM Phase 6 / Handoff 07 — canonical email status and cancel label
  emailStatus?: string
  cancelReasonLabel?: string
  replyClass?: string
  openCount?: number
  clickCount?: number
  isHistorical?: boolean
  // Mailbox & user attribution (Issue 268 / 357)
  userId?: string
  userEmail?: string
  connectionId?: string
  gmailUnread?: boolean
  isCrmMatched?: boolean
  // Attachment metadata (Issue 272)
  gmailMessageId?: string
  attachments?: Array<{
    filename: string
    mimeType: string
    size?: number
    attachmentId?: string
    gmailMessageId?: string
    documentId?: string
  }>
}

// The write-side shape for a new activityLog document (issue #141, this
// collection's first real writer). `leadId` is nullable here — unlike
// ActivityEntry's read-side `leadId: string` (a display convenience, `''`
// when absent) — because a captured inbound-email event may not resolve to
// any known lead yet (no contactEmails[] cross-lead index exists until
// issue #142 ships). A null-leadId document is intentionally invisible to
// GET /api/leads/[id]/activity (which filters by a real leadId) rather than
// dropped — it stays queryable for future manual triage / reprocessing once
// #142's matching exists.
export type ActivityLogDocument = {
  leadId: string | null
  tenantId: string
  brand: string
  type: ActivityEntryType
  direction: 'outbound' | 'inbound' | null
  fromAddress?: string
  toAddresses?: string[]
  ccAddresses?: string[]
  subject?: string
  bodyExcerpt?: string
  matchedContactKey: string | null
  // Issue #142 — see ActivityEntry's own doc comment on this same field.
  matchedLeadIds?: string[]
  source: ActivitySource
  // The originating provider's own message identifier (Resend's email_id).
  // Only ever set by inbound-webhook writes — outreach-log-derived entries
  // aren't stored in this collection at all, they're only read/mapped from
  // outreach_logs. Backs the unique index that makes a webhook retry (an
  // expected, documented behavior for Resend and every other inbound-email
  // provider) a no-op instead of a duplicate.
  externalId?: string
  // Issue #216 — a content-derived hash (lib/gmail-sync.ts's
  // buildFallbackHash()), set only by gmail-sync writes. Lets Gmail sync
  // recognize "this physical email is already visible via the
  // inbound-webhook path" even though the two paths' externalId values
  // (Resend's email_id vs. Gmail's own message id) can never match each
  // other directly. Never exposed to the client — internal dedup bookkeeping
  // only, not part of ActivityEntry.
  fallbackHash?: string
  createdAt: Date
  // Issue #200 — call-specific fields, present only when type === 'call'.
  callDisposition?: CallDisposition
  callDurationMinutes?: number
  // claims.email from the authenticated session (lib/session.ts) — omitted
  // (never guessed) for the x-api-key/machine-caller path, which has no
  // per-user identity to attribute a manually-logged call to.
  loggedBy?: string
  dealId?: string
  dealLabel?: string
  // Issue #207 — meeting-specific fields, present only when
  // type === 'meeting-scheduled' (app/lib/scheduling-store.ts's bookSlot()).
  meetingStartAt?: string
  meetingEndAt?: string
  meetingProvider?: 'google'
  meetingEventId?: string
  meetingBookedByEmail?: string
  meetingUrl?: string
  replyClass?: string
  isHistorical?: boolean
  threadId?: string
  rfcMessageId?: string
  inReplyTo?: string
  references?: string
  // Mailbox & user attribution (Issue 268 / 357)
  userId?: string
  userEmail?: string
  connectionId?: string
  gmailUnread?: boolean
  isCrmMatched?: boolean
  // Attachment metadata (Issue 272)
  gmailMessageId?: string
  attachments?: Array<{
    filename: string
    mimeType: string
    size?: number
    attachmentId?: string
    gmailMessageId?: string
    documentId?: string
  }>
}

// Lazily ensures the documented indexes exist — same idempotent,
// call-on-every-request pattern as app/lib/forecast-snapshot.ts's
// ensureIndexes(), not verified against a live Atlas cluster from this
// sandbox (no MONGODB_URI here). The externalId index is sparse + unique:
// sparse because outreach-log-mapped entries never have one (they aren't
// stored in this collection), unique so a webhook retry's insert fails with
// a duplicate-key error the caller treats as "already processed," not a
// distinct index-per-write existence check.
let indexesEnsured = false
export async function ensureActivityLogIndexes(db: Db): Promise<void> {
  if (indexesEnsured) return
  try {
    const collection = db.collection(ACTIVITY_LOG_COLLECTION)
    if (typeof collection?.createIndex !== 'function') return
    await collection.createIndex({ leadId: 1, createdAt: -1 })
    await collection.createIndex({ externalId: 1 }, { unique: true, sparse: true })
    await collection.createIndex({ dealId: 1 }, { sparse: true })
    await collection.createIndex({ brand: 1, userEmail: 1, createdAt: -1 }, { sparse: true })
    await collection.createIndex({ brand: 1, userId: 1, createdAt: -1 }, { sparse: true })
    indexesEnsured = true
  } catch (error) {
    console.error('[activity-log-store] index creation failed', error)
  }
}

export function truncateBody(body: string | undefined | null, maxLength = 280): string | undefined {
  if (!body) return undefined
  const trimmed = body.trim()
  if (trimmed.length <= maxLength) return trimmed
  return `${trimmed.slice(0, maxLength)}…`
}

// outreach_logs (app/api/outreach-logs/route.ts) predates activityLog and has
// its own real consumers (the outreach compose modal's own send history) —
// it is not migrated or renamed, only read here and mapped into the same
// shape so it can render in one merged timeline alongside future
// activityLog entries.
export function mapOutreachLogToActivityEntry(log: any): ActivityEntry {
  const emailStatus = deriveEmailStatus({
    sentAt: log.createdAt,
    cancelledAt: log.cancelledAt,
    sendAttempted: log.sendAttempted,
    deliveryStatus: log.deliveryStatus,
    openCount: log.openCount,
    clickCount: log.clickCount,
    sendCancelledReason: log.routingReason,
  })
  const cancelReasonLabel = getCancelReasonLabel(log.routingReason) || undefined

  return {
    id: log._id.toString(),
    leadId: String(log.leadId || ''),
    type: 'email-outbound',
    direction: 'outbound',
    subject: log.subject || undefined,
    bodyExcerpt: truncateBody(log.body),
    matchedContactKey: null,
    source: 'outreach-log',
    createdAt: (log.createdAt instanceof Date ? log.createdAt : new Date(log.createdAt)).toISOString(),
    emailStatus,
    cancelReasonLabel,
    openCount: typeof log.openCount === 'number' ? log.openCount : undefined,
    clickCount: typeof log.clickCount === 'number' ? log.clickCount : undefined,
  }
}

export function mapActivityLogDoc(doc: any): ActivityEntry {
  return {
    id: doc._id.toString(),
    leadId: String(doc.leadId || ''),
    type: doc.type,
    direction: doc.direction ?? null,
    fromAddress: doc.fromAddress || undefined,
    toAddresses: Array.isArray(doc.toAddresses) ? doc.toAddresses : undefined,
    ccAddresses: Array.isArray(doc.ccAddresses) ? doc.ccAddresses : undefined,
    subject: doc.subject || undefined,
    bodyExcerpt: truncateBody(doc.bodyExcerpt),
    matchedContactKey: doc.matchedContactKey ?? null,
    matchedLeadIds: Array.isArray(doc.matchedLeadIds) ? doc.matchedLeadIds : undefined,
    source: doc.source,
    createdAt: (doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt)).toISOString(),
    callDisposition: isValidCallDisposition(doc.callDisposition) ? doc.callDisposition : undefined,
    callDurationMinutes: typeof doc.callDurationMinutes === 'number' ? doc.callDurationMinutes : undefined,
    loggedBy: typeof doc.loggedBy === 'string' ? doc.loggedBy : undefined,
    dealId: typeof doc.dealId === 'string' ? doc.dealId : undefined,
    dealLabel: typeof doc.dealLabel === 'string' ? doc.dealLabel : undefined,
    meetingStartAt: typeof doc.meetingStartAt === 'string' ? doc.meetingStartAt : undefined,
    meetingEndAt: typeof doc.meetingEndAt === 'string' ? doc.meetingEndAt : undefined,
    meetingProvider: doc.meetingProvider === 'google' ? 'google' : undefined,
    meetingEventId: typeof doc.meetingEventId === 'string' ? doc.meetingEventId : undefined,
    meetingBookedByEmail: typeof doc.meetingBookedByEmail === 'string' ? doc.meetingBookedByEmail : undefined,
    meetingUrl: typeof doc.meetingUrl === 'string' ? doc.meetingUrl : undefined,
    emailStatus: doc.type === 'email-inbound'
      ? (isHumanReply(doc.createdAt, doc.replyClass) ? 'replied' : 'sent')
      : (doc.type === 'email-outbound' ? 'sent' : undefined),
    replyClass: typeof doc.replyClass === 'string' ? doc.replyClass : undefined,
    isHistorical: doc.isHistorical === true ? true : undefined,
  }
}

// Pure merge: each input is assumed already sorted newest-first and capped
// at `limit` by its caller — taking the top `limit` of each source before
// merging is sufficient to produce a correct top-`limit` merged result (any
// entry in the true top-N of the union must already be in the top-N of its
// own source), so this never needs to see a source's full, unbounded history.
export function mergeActivityTimeline(sources: ActivityEntry[][], limit: number): ActivityEntry[] {
  return sources
    .flat()
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, limit)
}
