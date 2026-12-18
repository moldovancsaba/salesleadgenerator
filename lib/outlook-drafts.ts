import type { Db } from 'mongodb';
import {
  listActiveUserConnections,
  getUserConnection,
  getPreferredUserMailConnection,
  getValidCredential,
} from '../app/lib/integration-store';
import { fetchWithRetry } from './integration-http';
import { cleanHtmlBody, cleanMessageSnippet, isInternalOrSystemEmail } from './email-contact-extractor';
import { buildRfc2822Message } from './gmail-send';
import { buildOutlookExternalId, sendOutlookMimeMessage } from './outlook-send';
import { appendSignatureToBody, resolveSignatureForSender } from './gmail-signature';
import { ACTIVITY_LOG_COLLECTION, ensureActivityLogIndexes, truncateBody } from '../app/lib/activity-log-store';
import { getBrandConfig } from '../app/lib/brand';
import { markExternalAssistantDraftSent } from './meeting-assistant-drafts';
import {
  GMAIL_DRAFT_DISPATCHES_COLLECTION,
  ensureGmailDraftIndexes,
  parseHeaderEmails,
  type GmailDraftItem,
  type SendGmailDraftParams,
} from './gmail-drafts';

const GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0/me';
const MAX_DRAFTS_PER_CONNECTION = 25;

type GraphDraftRecipient = {
  emailAddress?: {
    name?: string;
    address?: string;
  };
};

function extractRecipientAddresses(list: GraphDraftRecipient[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    const addr = (item?.emailAddress?.address || '').trim().toLowerCase();
    if (addr && addr.includes('@') && !out.includes(addr)) {
      out.push(addr);
    }
  }
  return out;
}

export async function listUserOutlookDrafts(
  db: Db,
  brand: string,
  tenantId: string,
  userContext: { userId?: string; userEmail?: string }
): Promise<{ connected: boolean; drafts: GmailDraftItem[]; errors?: string[] }> {
  if (!userContext.userId) {
    return { connected: false, drafts: [] };
  }

  await ensureGmailDraftIndexes(db);
  const connections = await listActiveUserConnections(db, userContext.userId, 'outlook');
  if (connections.length === 0) {
    return { connected: false, drafts: [] };
  }

  const dispatchedDocs = await db
    .collection(GMAIL_DRAFT_DISPATCHES_COLLECTION)
    .find({ connectionId: { $in: connections.map((c) => c.id) } }, { projection: { connectionId: 1, draftId: 1 } })
    .toArray()
    .catch(() => []);
  const sentDraftKeys = new Set(dispatchedDocs.map((d: any) => `${d.connectionId}:${d.draftId}`));

  const rawDrafts: GmailDraftItem[] = [];
  const errors: string[] = [];

  for (const conn of connections) {
    let token: string;
    try {
      token = await getValidCredential(db, conn);
    } catch (err: any) {
      errors.push(err?.message || 'token_unavailable');
      continue;
    }

    const url = new URL(`${GRAPH_API_BASE}/mailFolders/drafts/messages`);
    url.searchParams.set('$top', String(MAX_DRAFTS_PER_CONNECTION));
    url.searchParams.set('$orderby', 'lastModifiedDateTime desc');
    url.searchParams.set(
      '$select',
      'id,conversationId,internetMessageId,subject,bodyPreview,body,from,toRecipients,ccRecipients,lastModifiedDateTime,isDraft'
    );

    const listRes = await fetchWithRetry(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!listRes.ok) {
      errors.push(`outlook_drafts_list_${listRes.status}`);
      continue;
    }

    const listBody = await listRes.json().catch(() => ({}));
    const items: any[] = Array.isArray(listBody?.value) ? listBody.value : [];

    for (const msg of items) {
      if (!msg?.id || sentDraftKeys.has(`${conn.id}:${msg.id}`)) continue;

      const to = extractRecipientAddresses(msg.toRecipients);
      const cc = extractRecipientAddresses(msg.ccRecipients);
      const subject = typeof msg.subject === 'string' ? msg.subject.trim() : '';
      const rawContent = typeof msg.body?.content === 'string' ? msg.body.content : '';
      const bodyText =
        (msg.body?.contentType || '').toLowerCase() === 'html'
          ? cleanHtmlBody(rawContent).trim()
          : (rawContent || msg.bodyPreview || '').trim();
      const fromEmail = (
        msg.from?.emailAddress?.address ||
        conn.userEmail ||
        conn.providerAccountLabel ||
        ''
      )
        .trim()
        .toLowerCase();
      const updatedMs = msg.lastModifiedDateTime ? new Date(msg.lastModifiedDateTime).getTime() : Number.NaN;
      const updatedAt = !Number.isNaN(updatedMs) ? new Date(updatedMs).toISOString() : new Date().toISOString();

      rawDrafts.push({
        draftId: String(msg.id),
        messageId: String(msg.id),
        ...(msg.conversationId ? { threadId: String(msg.conversationId) } : {}),
        connectionId: conn.id,
        senderEmail: fromEmail,
        to,
        cc,
        subject: subject || '(No subject)',
        bodyText,
        snippet: cleanMessageSnippet(bodyText || msg.bodyPreview || '', 140),
        updatedAt,
        ...(msg.internetMessageId ? { rfcMessageId: String(msg.internetMessageId) } : {}),
        isCrmLead: false,
        sourceProvider: 'outlook',
      });
    }
  }

  if (rawDrafts.length === 0) {
    return {
      connected: true,
      drafts: [],
      ...(errors.length > 0 ? { errors } : {}),
    };
  }

  // Batch-match recipients against workspace CRM leads and existing Inbox threads
  const candidateEmails = new Set<string>();
  const candidateThreadIds = new Set<string>();
  for (const d of rawDrafts) {
    for (const addr of [...d.to, ...d.cc]) {
      if (addr && !isInternalOrSystemEmail(addr, { brand })) {
        candidateEmails.add(addr);
      }
    }
    if (d.threadId) candidateThreadIds.add(d.threadId);
  }

  const brandConfig = await getBrandConfig(brand).catch(() => null);
  const leadsColName = brandConfig?.dbCollection || 'leads';

  const [leadDocs, existingThreadDocs] = await Promise.all([
    candidateEmails.size > 0
      ? db
          .collection(leadsColName)
          .find(
            {
              ...(tenantId ? { tenantId } : {}),
              $or: [
                { contactEmails: { $in: Array.from(candidateEmails) } },
                { 'contacts.email': { $in: Array.from(candidateEmails) } },
              ],
            },
            { projection: { _id: 1, id: 1, entity_name: 1, name: 1, contacts: 1, contactEmails: 1 } }
          )
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
    candidateThreadIds.size > 0
      ? db
          .collection(ACTIVITY_LOG_COLLECTION)
          .find(
            {
              brand,
              ...(tenantId ? { tenantId } : {}),
              threadId: { $in: Array.from(candidateThreadIds) },
            },
            { projection: { threadId: 1, leadId: 1 } }
          )
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  const leadByEmail = new Map<string, { leadId: string; leadName: string; contactName?: string; contactEmail: string }>();
  for (const lead of leadDocs) {
    const leadId = lead._id ? lead._id.toString() : String(lead.id || '');
    const leadName = lead.entity_name || lead.name || 'CRM Lead';
    if (Array.isArray(lead.contacts)) {
      for (const c of lead.contacts) {
        const cEmail = typeof c?.email === 'string' ? c.email.trim().toLowerCase() : '';
        if (cEmail && !leadByEmail.has(cEmail)) {
          leadByEmail.set(cEmail, {
            leadId,
            leadName,
            contactName: c.name || undefined,
            contactEmail: cEmail,
          });
        }
      }
    }
    if (Array.isArray(lead.contactEmails)) {
      for (const ce of lead.contactEmails) {
        const norm = typeof ce === 'string' ? ce.trim().toLowerCase() : '';
        if (norm && !leadByEmail.has(norm)) {
          leadByEmail.set(norm, { leadId, leadName, contactEmail: norm });
        }
      }
    }
  }

  const knownInboxThreads = new Set<string>(
    existingThreadDocs.map((t: any) => String(t.threadId || '')).filter(Boolean)
  );

  for (const draft of rawDrafts) {
    const externalRecipients = [...draft.to, ...draft.cc].filter((e) => !isInternalOrSystemEmail(e, { brand }));
    for (const email of externalRecipients) {
      const matched = leadByEmail.get(email);
      if (matched) {
        draft.matchedLeadId = matched.leadId;
        draft.matchedLeadName = matched.leadName;
        draft.matchedContactName = matched.contactName;
        draft.matchedContactEmail = matched.contactEmail;
        draft.isCrmLead = true;
        break;
      }
    }
    if (draft.threadId && knownInboxThreads.has(draft.threadId)) {
      draft.matchedThreadId = draft.threadId;
    }
  }

  return {
    connected: true,
    drafts: rawDrafts,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

export async function sendUserOutlookDraft(
  db: Db,
  brand: string,
  tenantId: string,
  params: SendGmailDraftParams,
  userContext: { userId?: string; userEmail?: string; userName?: string }
): Promise<{
  ok: boolean;
  sentMessageId?: string;
  threadId?: string;
  leadId?: string | null;
  provider?: 'outlook';
  error?: string;
}> {
  if (!userContext.userId) {
    return { ok: false, error: 'Not authenticated' };
  }
  const draftId = (params.draftId || '').trim();
  const connectionId = (params.connectionId || '').trim();
  if (!draftId || !connectionId) {
    return { ok: false, error: 'draftId and connectionId are required' };
  }

  const toList = (Array.isArray(params.to) ? params.to : parseHeaderEmails(params.to))
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));
  const ccList = (Array.isArray(params.cc) ? params.cc : parseHeaderEmails(params.cc))
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes('@'));

  if (toList.length === 0) {
    return { ok: false, error: 'At least one valid recipient email address is required' };
  }
  const subject = (params.subject || '').trim();
  if (!subject) {
    return { ok: false, error: 'Subject is required' };
  }
  const rawBody = (params.body || '').trim();
  if (!rawBody) {
    return { ok: false, error: 'Message body cannot be empty' };
  }

  await ensureGmailDraftIndexes(db);
  const alreadyDispatched = await db
    .collection(GMAIL_DRAFT_DISPATCHES_COLLECTION)
    .findOne({ connectionId, draftId });
  if (alreadyDispatched) {
    return {
      ok: true,
      sentMessageId: alreadyDispatched.sentMessageId,
      threadId: alreadyDispatched.threadId,
      leadId: alreadyDispatched.leadId ?? null,
      provider: 'outlook',
    };
  }

  const isExternalOnlyDraft = draftId.startsWith('ext:') || connectionId === 'external_assistant';
  const connection = isExternalOnlyDraft
    ? await getPreferredUserMailConnection(db, userContext.userId, params.senderEmail || userContext.userEmail)
    : await getUserConnection(db, userContext.userId, 'outlook', connectionId);
  if (!connection || connection.status !== 'active' || connection.provider !== 'outlook') {
    return {
      ok: false,
      error: 'Selected Microsoft Outlook connection is not active — connect Microsoft in My Account to send this draft',
    };
  }

  let accessToken: string;
  try {
    accessToken = await getValidCredential(db, connection);
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Outlook credentials unavailable' };
  }

  const senderIdentity = resolveSignatureForSender(connection, params.senderEmail || connection.userEmail);
  const fromAddress =
    senderIdentity.fromEmail || params.senderEmail || connection.userEmail || userContext.userEmail || 'me';
  const deliveredBody =
    params.includeSignature !== false && senderIdentity.signatureText
      ? appendSignatureToBody(rawBody, senderIdentity.signatureText)
      : rawBody;

  const { messageText, messageId: generatedRfcId } = buildRfc2822Message({
    from: { name: senderIdentity.displayName || userContext.userName, email: fromAddress },
    to: { email: toList[0] },
    subject,
    bodyText: deliveredBody,
    inReplyTo: params.inReplyTo,
    references: params.references,
  });

  let finalMime = messageText;
  if (toList.length > 1 || ccList.length > 0) {
    const lines = messageText.split('\r\n');
    const toIdx = lines.findIndex((l) => l.startsWith('To: '));
    if (toIdx >= 0 && toList.length > 1) {
      lines[toIdx] = `To: ${toList.join(', ')}`;
    }
    if (ccList.length > 0 && toIdx >= 0) {
      lines.splice(toIdx + 1, 0, `Cc: ${ccList.join(', ')}`);
    }
    finalMime = lines.join('\r\n');
  }

  let sentMessageId = '';
  const resolvedThreadId = params.threadId;

  try {
    const outlookResult = await sendOutlookMimeMessage({
      accessToken,
      rawMime: finalMime,
      rfcMessageId: generatedRfcId,
      threadId: params.threadId,
    });
    sentMessageId = outlookResult.id;

    // Remove the sent draft from Outlook's Drafts folder so it is not left unsent in the mailbox
    if (!isExternalOnlyDraft) {
      await fetchWithRetry(`${GRAPH_API_BASE}/messages/${encodeURIComponent(draftId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      }).catch(() => {});
    }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Failed to send draft through Microsoft Outlook' };
  }

  let leadId: string | null = params.matchedLeadId?.trim() || null;
  if (!leadId) {
    const brandConfig = await getBrandConfig(brand).catch(() => null);
    const leadsCol = brandConfig?.dbCollection || 'leads';
    const externalRecipients = [...toList, ...ccList].filter((e) => !isInternalOrSystemEmail(e, { brand }));
    if (externalRecipients.length > 0) {
      const matchedLead = await db
        .collection(leadsCol)
        .findOne(
          {
            ...(tenantId ? { tenantId } : {}),
            $or: [
              { contactEmails: { $in: externalRecipients } },
              { 'contacts.email': { $in: externalRecipients } },
            ],
          },
          { projection: { _id: 1, id: 1 } }
        )
        .catch(() => null);
      if (matchedLead) {
        leadId = matchedLead._id ? matchedLead._id.toString() : String(matchedLead.id || '');
      }
    }
  }

  const now = new Date();
  const externalId = buildOutlookExternalId(generatedRfcId);

  await ensureActivityLogIndexes(db);
  await db
    .collection(ACTIVITY_LOG_COLLECTION)
    .insertOne({
      leadId,
      tenantId,
      brand,
      type: 'email-outbound',
      direction: 'outbound',
      fromAddress,
      toAddresses: toList,
      ...(ccList.length > 0 ? { ccAddresses: ccList } : {}),
      subject,
      bodyExcerpt: truncateBody(deliveredBody),
      matchedContactKey: null,
      source: 'manual',
      externalId,
      ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
      rfcMessageId: generatedRfcId,
      ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
      ...(params.references ? { references: params.references } : {}),
      userId: userContext.userId,
      userEmail: connection.userEmail || userContext.userEmail,
      connectionId: connection.id,
      ...(leadId ? { isCrmMatched: true } : {}),
      createdAt: now,
    })
    .catch((err: any) => {
      if (err?.code !== 11000) {
        console.error('[outlook-drafts] activityLog write error:', err);
      }
    });

  if (leadId) {
    await db
      .collection('outreach_logs')
      .insertOne({
        tenantId,
        leadId,
        brand,
        to: toList[0],
        channel: 'email',
        subject,
        body: deliveredBody,
        routingAllowed: true,
        routingReason: null,
        sendAttempted: true,
        gmailMessageId: sentMessageId,
        gmailThreadId: resolvedThreadId,
        rfcMessageId: generatedRfcId,
        ...(params.inReplyTo ? { inReplyTo: params.inReplyTo } : {}),
        ...(params.references ? { references: params.references } : {}),
        source: 'outlook',
        from: fromAddress,
        senderUserId: userContext.userId,
        sentAutomatically: false,
        activityLogWritten: true,
        createdAt: now,
      })
      .catch(() => {});
  }

  await db
    .collection(GMAIL_DRAFT_DISPATCHES_COLLECTION)
    .updateOne(
      { connectionId, draftId },
      {
        $set: {
          brand,
          tenantId,
          userId: userContext.userId,
          sentMessageId,
          threadId: resolvedThreadId,
          leadId,
          sentAt: now.toISOString(),
        },
      },
      { upsert: true }
    )
    .catch(() => {});

  const resolvedExternalDraftId =
    params.externalDraftId || (draftId.startsWith('ext:') ? draftId.slice(4) : undefined);
  if (resolvedExternalDraftId) {
    await markExternalAssistantDraftSent(db, {
      brand,
      externalDraftId: resolvedExternalDraftId,
      sentMessageId,
      now,
    });
  }

  return {
    ok: true,
    sentMessageId,
    threadId: resolvedThreadId,
    leadId,
    provider: 'outlook',
  };
}
