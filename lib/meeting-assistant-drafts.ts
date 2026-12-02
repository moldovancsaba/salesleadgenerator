import crypto from 'crypto';
import type { Db } from 'mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { ACTIVITY_LOG_COLLECTION } from '@/app/lib/activity-log-store';
import { cleanHtmlBody, cleanMessageSnippet, isInternalOrSystemEmail } from './email-contact-extractor';
import { resolveLinkedUserIdentities } from './sso-access';
import { tenantFilter } from './tenant';
import type { GmailDraftItem } from './gmail-drafts';

export const EXTERNAL_ASSISTANT_DRAFTS_COLLECTION = 'external_assistant_drafts';

export interface ExternalAssistantDraftRecord {
  brand: string;
  tenantId: string;
  externalDraftId: string;
  provider: string;
  gmailDraftId?: string;
  rfcMessageId?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  senderEmail: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
  snippet: string;
  meetingTitle?: string;
  meetingEndedAt?: string;
  matchedLeadId?: string;
  matchedLeadName?: string;
  matchedContactName?: string;
  matchedContactEmail?: string;
  matchedThreadId?: string;
  isCrmLead: boolean;
  status: 'pending' | 'sent' | 'dismissed';
  sentMessageId?: string;
  sentAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IngestMeetingAssistantDraftInput {
  brand: string;
  tenantId?: string;
  provider?: string;
  externalDraftId: string;
  gmailDraftId?: string;
  rfcMessageId?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  senderEmail: string;
  to: string | string[];
  cc?: string | string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  meetingTitle?: string;
  meetingEndedAt?: string;
  now?: Date;
}

let assistantDraftIndexesEnsured = false;
export async function ensureExternalAssistantDraftIndexes(db: Db): Promise<void> {
  if (assistantDraftIndexesEnsured) return;
  try {
    const col = db.collection(EXTERNAL_ASSISTANT_DRAFTS_COLLECTION);
    if (typeof col?.createIndex === 'function') {
      await col.createIndex(
        { brand: 1, tenantId: 1, externalDraftId: 1 },
        { unique: true }
      );
      await col.createIndex({ brand: 1, senderEmail: 1, status: 1 });
    }
    assistantDraftIndexesEnsured = true;
  } catch {
    // Non-fatal in mock test DBs
  }
}

export function verifyWebhookHmacSha256(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  secret: string | undefined
): boolean {
  if (!secret || !secret.trim() || !signatureHeader || !signatureHeader.trim()) {
    return false;
  }
  const trimmed = signatureHeader.trim();
  const hexSig = trimmed.startsWith('sha256=') ? trimmed.slice(7) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(hexSig)) return false;

  const expectedHex = crypto
    .createHmac('sha256', secret.trim())
    .update(rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(hexSig, 'hex');
  const expBuf = Buffer.from(expectedHex, 'hex');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

function normalizeEmailList(input: string | string[] | undefined): string[] {
  if (!input) return [];
  const rawItems = Array.isArray(input) ? input : String(input).split(/[,;]/);
  const out: string[] = [];
  for (const item of rawItems) {
    const match = /<([^<>@\s]+@[^<>@\s]+)>/.exec(item);
    const addr = (match ? match[1] : item).trim().toLowerCase();
    if (addr && addr.includes('@') && !out.includes(addr)) {
      out.push(addr);
    }
  }
  return out;
}

export async function ingestMeetingAssistantDraft(
  db: Db,
  input: IngestMeetingAssistantDraftInput
): Promise<{ ok: true; draft: ExternalAssistantDraftRecord; deduplicatedUpdate: boolean } | { ok: false; error: string }> {
  const externalDraftId = (input.externalDraftId || '').trim().slice(0, 200);
  if (!externalDraftId) {
    return { ok: false, error: 'externalDraftId is required' };
  }

  const senderList = normalizeEmailList(input.senderEmail);
  const senderEmail = senderList[0] || '';
  if (!senderEmail) {
    return { ok: false, error: 'Valid senderEmail is required' };
  }

  const to = normalizeEmailList(input.to);
  if (to.length === 0) {
    return { ok: false, error: 'At least one valid recipient email address in "to" is required' };
  }
  const cc = normalizeEmailList(input.cc);

  const subject = (input.subject || '').trim().slice(0, 300);
  if (!subject) {
    return { ok: false, error: 'subject is required' };
  }

  const resolvedBody =
    typeof input.bodyText === 'string' && input.bodyText.trim()
      ? input.bodyText.trim()
      : typeof input.bodyHtml === 'string' && input.bodyHtml.trim()
      ? cleanHtmlBody(input.bodyHtml).trim()
      : '';
  if (!resolvedBody) {
    return { ok: false, error: 'bodyText or bodyHtml is required' };
  }

  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const tenantId = (input.tenantId || 'default').trim() || 'default';
  const provider = (input.provider || 'meeting_assistant').trim().toLowerCase().slice(0, 60);

  await ensureExternalAssistantDraftIndexes(db);

  // Match external recipients to workspace CRM lead & existing Inbox thread
  const externalRecipients = [...to, ...cc].filter((e) => !isInternalOrSystemEmail(e, { brand: input.brand }));
  const brandConfig = await getBrandConfig(input.brand as any).catch(() => null);
  const leadsCol = brandConfig?.dbCollection || 'leads';

  let matchedLeadId: string | undefined;
  let matchedLeadName: string | undefined;
  let matchedContactName: string | undefined;
  let matchedContactEmail: string | undefined;

  if (externalRecipients.length > 0) {
    const leadDoc = await db
      .collection(leadsCol)
      .findOne({
        $or: [
          { contactEmails: { $in: externalRecipients } },
          { 'contacts.email': { $in: externalRecipients } },
        ],
      })
      .catch(() => null);

    if (leadDoc) {
      matchedLeadId = leadDoc._id ? leadDoc._id.toString() : String(leadDoc.id || '');
      matchedLeadName = leadDoc.entity_name || leadDoc.name || 'CRM Lead';
      matchedContactEmail = externalRecipients[0];
      if (Array.isArray(leadDoc.contacts)) {
        const c = leadDoc.contacts.find(
          (item: any) => typeof item?.email === 'string' && externalRecipients.includes(item.email.trim().toLowerCase())
        );
        if (c) {
          matchedContactName = c.name || undefined;
          matchedContactEmail = c.email.trim().toLowerCase();
        }
      }
    }
  }

  let matchedThreadId: string | undefined;
  if (input.threadId?.trim()) {
    const threadHit = await db
      .collection(ACTIVITY_LOG_COLLECTION)
      .findOne({ brand: input.brand, threadId: input.threadId.trim() })
      .catch(() => null);
    if (threadHit) {
      matchedThreadId = input.threadId.trim();
    }
  } else if (input.inReplyTo?.trim()) {
    const replyHit = await db
      .collection(ACTIVITY_LOG_COLLECTION)
      .findOne({ brand: input.brand, rfcMessageId: input.inReplyTo.trim() })
      .catch(() => null);
    if (replyHit?.threadId) {
      matchedThreadId = String(replyHit.threadId);
    }
  }

  const existing = await db
    .collection(EXTERNAL_ASSISTANT_DRAFTS_COLLECTION)
    .findOne({ brand: input.brand, tenantId, externalDraftId });

  if (existing && existing.status === 'sent') {
    return {
      ok: true,
      draft: existing as unknown as ExternalAssistantDraftRecord,
      deduplicatedUpdate: true,
    };
  }

  const record: ExternalAssistantDraftRecord = {
    brand: input.brand,
    tenantId,
    externalDraftId,
    provider,
    ...(input.gmailDraftId?.trim() ? { gmailDraftId: input.gmailDraftId.trim() } : {}),
    ...(input.rfcMessageId?.trim() ? { rfcMessageId: input.rfcMessageId.trim() } : {}),
    ...(input.threadId?.trim() ? { threadId: input.threadId.trim() } : {}),
    ...(input.inReplyTo?.trim() ? { inReplyTo: input.inReplyTo.trim() } : {}),
    ...(input.references?.trim() ? { references: input.references.trim() } : {}),
    senderEmail,
    to,
    cc,
    subject,
    bodyText: resolvedBody,
    snippet: cleanMessageSnippet(resolvedBody, 140),
    ...(input.meetingTitle?.trim() ? { meetingTitle: input.meetingTitle.trim().slice(0, 200) } : {}),
    ...(input.meetingEndedAt?.trim() ? { meetingEndedAt: input.meetingEndedAt.trim() } : {}),
    ...(matchedLeadId ? { matchedLeadId } : {}),
    ...(matchedLeadName ? { matchedLeadName } : {}),
    ...(matchedContactName ? { matchedContactName } : {}),
    ...(matchedContactEmail ? { matchedContactEmail } : {}),
    ...(matchedThreadId ? { matchedThreadId } : {}),
    isCrmLead: Boolean(matchedLeadId),
    status: 'pending',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  await db.collection(EXTERNAL_ASSISTANT_DRAFTS_COLLECTION).updateOne(
    { brand: input.brand, tenantId, externalDraftId },
    { $set: record },
    { upsert: true }
  );

  return {
    ok: true,
    draft: record,
    deduplicatedUpdate: Boolean(existing),
  };
}

export async function listPendingExternalAssistantDraftsForUser(
  db: Db,
  brand: string,
  tenantId: string,
  userContext: { userId?: string; userEmail?: string; senderEmails?: string[] }
): Promise<ExternalAssistantDraftRecord[]> {
  const allowedEmails = new Set<string>();
  if (userContext.userEmail) allowedEmails.add(userContext.userEmail.trim().toLowerCase());
  for (const e of userContext.senderEmails || []) {
    if (e) allowedEmails.add(e.trim().toLowerCase());
  }
  if (userContext.userId) {
    try {
      const linked = await resolveLinkedUserIdentities(db, userContext.userId);
      for (const e of linked.emails) {
        if (e) allowedEmails.add(e.trim().toLowerCase());
      }
    } catch {
      // Non-fatal
    }
  }
  if (allowedEmails.size === 0) return [];

  const cursor = db.collection(EXTERNAL_ASSISTANT_DRAFTS_COLLECTION).find({
    brand,
    ...tenantFilter(tenantId),
    senderEmail: { $in: Array.from(allowedEmails) },
    status: 'pending',
  });
  const docs =
    typeof cursor.sort === 'function'
      ? await cursor.sort({ updatedAt: -1 }).toArray().catch(() => [])
      : await cursor.toArray().catch(() => []);
  return docs as unknown as ExternalAssistantDraftRecord[];
}

function normalizeSubjectKey(subject: string): string {
  return subject.trim().toLowerCase().replace(/^re:\s*/i, '').replace(/\s+/g, ' ');
}

/**
 * Merges webhook-ingested meeting-assistant drafts with live Gmail Drafts without duplicates (#352).
 * When a draft appears in both Gmail Drafts and `external_assistant_drafts` (matched by `gmailDraftId`,
 * `rfcMessageId`, or `(primaryRecipient, normalizedSubject)`), keeps the Gmail-backed draft item and
 * enriches it with `sourceProvider` and `meetingTitle`.
 */
export function mergeExternalAndGmailDrafts(
  gmailDrafts: GmailDraftItem[],
  externalDrafts: ExternalAssistantDraftRecord[],
  defaultConnectionId?: string
): GmailDraftItem[] {
  const merged = gmailDrafts.map((d) => ({ ...d }));

  for (const ext of externalDrafts) {
    const extPrimaryTo = ext.to[0]?.toLowerCase() || '';
    const extSubj = normalizeSubjectKey(ext.subject);

    const matchIdx = merged.findIndex((g) => {
      if (ext.gmailDraftId && g.draftId === ext.gmailDraftId) return true;
      if (ext.rfcMessageId && g.rfcMessageId && g.rfcMessageId === ext.rfcMessageId) return true;
      const gPrimaryTo = g.to[0]?.toLowerCase() || '';
      if (extPrimaryTo && gPrimaryTo === extPrimaryTo && normalizeSubjectKey(g.subject) === extSubj) {
        return true;
      }
      return false;
    });

    if (matchIdx >= 0) {
      merged[matchIdx] = {
        ...merged[matchIdx],
        sourceProvider: ext.provider,
        externalDraftId: ext.externalDraftId,
        meetingTitle: ext.meetingTitle || merged[matchIdx].meetingTitle,
        matchedLeadId: merged[matchIdx].matchedLeadId || ext.matchedLeadId,
        matchedLeadName: merged[matchIdx].matchedLeadName || ext.matchedLeadName,
        matchedContactName: merged[matchIdx].matchedContactName || ext.matchedContactName,
        matchedContactEmail: merged[matchIdx].matchedContactEmail || ext.matchedContactEmail,
        matchedThreadId: merged[matchIdx].matchedThreadId || ext.matchedThreadId,
        isCrmLead: merged[matchIdx].isCrmLead || ext.isCrmLead,
      };
      continue;
    }

    merged.push({
      draftId: `ext:${ext.externalDraftId}`,
      messageId: ext.rfcMessageId || `ext_msg:${ext.externalDraftId}`,
      ...(ext.threadId ? { threadId: ext.threadId } : {}),
      connectionId: defaultConnectionId || 'external_assistant',
      senderEmail: ext.senderEmail,
      to: ext.to,
      cc: ext.cc,
      subject: ext.subject,
      bodyText: ext.bodyText,
      snippet: ext.snippet,
      updatedAt: ext.updatedAt,
      ...(ext.inReplyTo ? { inReplyTo: ext.inReplyTo } : {}),
      ...(ext.references ? { references: ext.references } : {}),
      ...(ext.rfcMessageId ? { rfcMessageId: ext.rfcMessageId } : {}),
      ...(ext.matchedLeadId ? { matchedLeadId: ext.matchedLeadId } : {}),
      ...(ext.matchedLeadName ? { matchedLeadName: ext.matchedLeadName } : {}),
      ...(ext.matchedContactName ? { matchedContactName: ext.matchedContactName } : {}),
      ...(ext.matchedContactEmail ? { matchedContactEmail: ext.matchedContactEmail } : {}),
      ...(ext.matchedThreadId ? { matchedThreadId: ext.matchedThreadId } : {}),
      isCrmLead: ext.isCrmLead,
      sourceProvider: ext.provider,
      externalDraftId: ext.externalDraftId,
      ...(ext.meetingTitle ? { meetingTitle: ext.meetingTitle } : {}),
    });
  }

  return merged.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export async function markExternalAssistantDraftSent(
  db: Db,
  params: {
    brand: string;
    externalDraftId: string;
    sentMessageId: string;
    now?: Date;
  }
): Promise<void> {
  const cleanId = params.externalDraftId.replace(/^ext:/, '');
  if (!cleanId) return;
  const nowIso = (params.now ?? new Date()).toISOString();
  await db
    .collection(EXTERNAL_ASSISTANT_DRAFTS_COLLECTION)
    .updateOne(
      { brand: params.brand, externalDraftId: cleanId },
      {
        $set: {
          status: 'sent',
          sentMessageId: params.sentMessageId,
          sentAt: nowIso,
          updatedAt: nowIso,
        },
      }
    )
    .catch(() => {});
}
