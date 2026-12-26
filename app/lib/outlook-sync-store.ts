import { ObjectId, type Db } from 'mongodb';
import {
  getActiveConnectionByProvider,
  listAllActiveUserConnections,
  listActiveUserConnections,
  getUserConnection,
  getValidCredential,
  ConnectionRevokedError,
} from './integration-store';
import type { IntegrationConnection } from '../../lib/integration-connections';
import { fetchWithRetry } from '../../lib/integration-http';
import {
  buildFallbackHash,
  participantsIntersectKnownEmails,
  resolveGmailDirection,
  resolveCounterpartyEmail,
} from '../../lib/gmail-sync';
import { buildOutlookExternalId } from '../../lib/outlook-send';
import { matchReplyToLeads, findMatchedContact, generateContactSuggestion } from '../../lib/contact-reply-matching';
import { contactKey, normalizeEmail } from '../../lib/contacts';
import {
  ACTIVITY_LOG_COLLECTION,
  truncateBody,
  ensureActivityLogIndexes,
  type ActivityLogDocument,
} from './activity-log-store';
import { getBrandConfig, getAllBrandConfigs, resolveBrand, type Brand } from './brand';
import { tenantFilter } from '../../lib/tenant';
import { isMessageHistorical } from '../../lib/lead-timeline-filter';
import {
  extractContactsFromEmailMessage,
  cleanHtmlBody,
  isInternalOrSystemEmail,
} from '../../lib/email-contact-extractor';
import { mergeContactsIntoLead } from '../../lib/email-contact-merge';
import { getAccessibleBrands, isSuperAdminEmail } from '../../lib/sso-access';
import { isLeadRelatedMessage, type LeadMailFilter } from '../../lib/lead-mail-filter';
import { buildLeadMailFilter, isLeadMailFilterEnabled, loadCheckedHistoryAddresses, markHistoryAddressesChecked } from './lead-mail-filter-store';
import { buildOutlookHistorySearch, pickHistoryBatch } from '../../lib/lead-mail-history';
import {
  GMAIL_SYNC_CURSORS_COLLECTION,
  ensureGmailSyncCursorIndexes,
  type GmailSyncCursor,
  type GmailPollResult,
  type GmailAttachmentInfo,
} from './gmail-sync-store';

const FIRST_SYNC_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_MESSAGES_PER_POLL = 150;
const CROSS_SOURCE_MATCH_WINDOW_MS = 2 * 60 * 1000; // ±2 minutes
const GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0/me';

type GraphEmailRecipient = {
  emailAddress?: {
    name?: string;
    address?: string;
  };
};

type GraphMessageItem = {
  id: string;
  conversationId?: string;
  internetMessageId?: string;
  subject?: string;
  bodyPreview?: string;
  body?: {
    contentType?: string;
    content?: string;
  };
  from?: GraphEmailRecipient;
  toRecipients?: GraphEmailRecipient[];
  ccRecipients?: GraphEmailRecipient[];
  receivedDateTime?: string;
  sentDateTime?: string;
  isRead?: boolean;
  isDraft?: boolean;
  hasAttachments?: boolean;
};

async function fetchOutlookProfile(token: string): Promise<{ emailAddress: string } | null> {
  const res = await fetchWithRetry(`${GRAPH_API_BASE}?$select=id,displayName,mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const body = await res.json().catch(() => null);
  const email = (body?.mail || body?.userPrincipalName || '').trim().toLowerCase();
  return email && email.includes('@') ? { emailAddress: email } : null;
}

async function listOutlookMessages(
  token: string,
  sinceMs: number,
  historySearch?: string
): Promise<{ messages: GraphMessageItem[]; truncated: boolean; apiFailed: boolean }> {
  // Exchange Online Graph API requires $orderby properties to match $filter properties in order
  // to avoid ErrorInvalidUrlQueryFilter / InefficientFilter. Filtering strictly on receivedDateTime
  // with $orderby=receivedDateTime asc is natively indexed; drafts are skipped in memory below.
  const sinceIso = new Date(Math.max(0, sinceMs)).toISOString();
  const url = new URL(`${GRAPH_API_BASE}/messages`);
  if (historySearch) {
    // Issue #395: KQL participant search over the whole mailbox. Graph does not
    // allow $filter or $orderby together with $search.
    url.searchParams.set('$search', historySearch);
    url.searchParams.set('$top', '100');
  } else {
    url.searchParams.set('$filter', `receivedDateTime ge ${sinceIso}`);
    url.searchParams.set('$orderby', 'receivedDateTime asc');
    url.searchParams.set('$top', String(MAX_MESSAGES_PER_POLL));
  }
  url.searchParams.set(
    '$select',
    'id,conversationId,internetMessageId,subject,bodyPreview,body,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,hasAttachments'
  );

  const res = await fetchWithRetry(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    return { messages: [], truncated: false, apiFailed: true };
  }
  const body = await res.json().catch(() => ({}));
  const messages: GraphMessageItem[] = Array.isArray(body?.value) ? body.value : [];
  const truncated = Boolean(body?.['@odata.nextLink']);
  return { messages, truncated, apiFailed: false };
}

async function fetchOutlookAttachmentMeta(
  token: string,
  messageId: string
): Promise<GmailAttachmentInfo[]> {
  try {
    const url = `${GRAPH_API_BASE}/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`;
    const res = await fetchWithRetry(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return [];
    const body = await res.json().catch(() => ({}));
    const list: any[] = Array.isArray(body?.value) ? body.value : [];
    return list
      .filter((a) => a && typeof a.name === 'string' && a.name.trim() && !a.isInline)
      .map((a) => ({
        filename: String(a.name).trim(),
        mimeType: typeof a.contentType === 'string' && a.contentType ? a.contentType : 'application/octet-stream',
        ...(typeof a.size === 'number' ? { size: a.size } : {}),
        attachmentId: String(a.id || a.name),
      }));
  } catch {
    return [];
  }
}

function extractRecipientEmails(list: GraphEmailRecipient[] | undefined): string[] {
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

function extractGraphBodyText(msg: GraphMessageItem): string | undefined {
  const content = msg.body?.content;
  if (typeof content === 'string' && content.trim()) {
    if ((msg.body?.contentType || '').toLowerCase() === 'html') {
      return cleanHtmlBody(content);
    }
    return content.trim();
  }
  if (typeof msg.bodyPreview === 'string' && msg.bodyPreview.trim()) {
    return msg.bodyPreview.trim();
  }
  return undefined;
}

export async function pollSingleOutlookConnection(
  db: Db,
  connection: IntegrationConnection,
  brand: Brand,
  tenantId: string,
  brandConfig: NonNullable<Awaited<ReturnType<typeof getBrandConfig>>>,
  knownEmails: Set<string>,
  options: { leadMailFilter?: LeadMailFilter; historyAddresses?: string[] } = {}
): Promise<GmailPollResult> {
  await ensureGmailSyncCursorIndexes(db);
  await ensureActivityLogIndexes(db);

  const pollNowIso = new Date().toISOString();
  let token: string;
  try {
    token = await getValidCredential(db, connection);
  } catch (error) {
    const reason = error instanceof ConnectionRevokedError ? error.message : 'token_unavailable';
    await db
      .collection(GMAIL_SYNC_CURSORS_COLLECTION)
      .updateOne(
        { connectionId: connection.id, brand },
        {
          $set: {
            tenantId,
            ...(connection.userEmail ? { gmailAddress: connection.userEmail } : {}),
            lastPolledAt: pollNowIso,
            lastError: reason,
            updatedAt: pollNowIso,
          },
          $setOnInsert: {
            lastSyncedAt: new Date(Date.now() - FIRST_SYNC_WINDOW_MS).toISOString(),
          },
        },
        { upsert: true }
      )
      .catch(() => {});
    return { ingested: 0, skipped: 0, failure: reason };
  }

  const cursorDoc = (await db.collection(GMAIL_SYNC_CURSORS_COLLECTION).findOne({
    connectionId: connection.id,
    brand,
  })) as unknown as GmailSyncCursor | null;

  let mailboxAddress = connection.userEmail || cursorDoc?.gmailAddress;
  if (!mailboxAddress) {
    const profile = await fetchOutlookProfile(token);
    if (!profile?.emailAddress) {
      await db
        .collection(GMAIL_SYNC_CURSORS_COLLECTION)
        .updateOne(
          { connectionId: connection.id, brand },
          {
            $set: {
              tenantId,
              lastPolledAt: pollNowIso,
              lastError: 'profile_unavailable',
              updatedAt: pollNowIso,
            },
            $setOnInsert: {
              lastSyncedAt: new Date(Date.now() - FIRST_SYNC_WINDOW_MS).toISOString(),
            },
          },
          { upsert: true }
        )
        .catch(() => {});
      return { ingested: 0, skipped: 0, failure: 'profile_unavailable' };
    }
    mailboxAddress = profile.emailAddress;
  }

  const windowStartMs = cursorDoc?.lastSyncedAt
    ? new Date(cursorDoc.lastSyncedAt).getTime()
    : Date.now() - FIRST_SYNC_WINDOW_MS;

  const listed = await listOutlookMessages(
    token,
    windowStartMs,
    options.historyAddresses ? buildOutlookHistorySearch(options.historyAddresses) : undefined
  );
  if (listed.apiFailed && options.historyAddresses) {
    return { ingested: 0, skipped: 0, failure: 'outlook_history_list_failed' };
  }
  if (listed.apiFailed) {
    await db
      .collection(GMAIL_SYNC_CURSORS_COLLECTION)
      .updateOne(
        { connectionId: connection.id, brand },
        {
          $set: {
            tenantId,
            gmailAddress: mailboxAddress,
            lastPolledAt: pollNowIso,
            lastError: 'outlook_list_failed',
            updatedAt: pollNowIso,
          },
          $setOnInsert: {
            lastSyncedAt: new Date(windowStartMs).toISOString(),
          },
        },
        { upsert: true }
      )
      .catch(() => {});
    return { ingested: 0, skipped: 0, failure: 'outlook_list_failed' };
  }

  const isPersonalUserConnection = Boolean(connection.userId);
  let ingested = 0;
  let skipped = 0;
  let newestSeenMs = windowStartMs;

  for (const msg of listed.messages) {
    if (!msg?.id) {
      skipped++;
      continue;
    }

    const rawDate = msg.receivedDateTime || msg.sentDateTime;
    const parsedMs = rawDate ? new Date(rawDate).getTime() : Number.NaN;
    const resolvedMsgMs = !Number.isNaN(parsedMs) ? parsedMs : Date.now();
    const dateIso = new Date(resolvedMsgMs).toISOString();

    newestSeenMs = Math.max(newestSeenMs, resolvedMsgMs);

    if (msg.isDraft) {
      skipped++;
      continue;
    }

    const fromEmail = (msg.from?.emailAddress?.address || '').trim().toLowerCase();
    const toEmails = extractRecipientEmails(msg.toRecipients);
    const ccEmails = extractRecipientEmails(msg.ccRecipients);
    const subject = (msg.subject || '').trim();
    const participantEmails = [fromEmail, ...toEmails, ...ccEmails].filter(Boolean);

    if (
      participantEmails.length === 0 ||
      participantEmails.every((p) => isInternalOrSystemEmail(p, { brand }))
    ) {
      skipped++;
      continue;
    }

    const direction = resolveGmailDirection(fromEmail, mailboxAddress, brand);
    const isOutboundFromUser =
      Boolean(mailboxAddress) &&
      normalizeEmail(fromEmail) === normalizeEmail(mailboxAddress) &&
      direction === 'outbound';
    const matchesKnown = participantsIntersectKnownEmails(participantEmails, knownEmails);

    if (!isPersonalUserConnection && !matchesKnown && !isOutboundFromUser) {
      skipped++;
      continue;
    }

    // Issue #394: keep only mail tied to a registered lead or partner.
    if (
      options.leadMailFilter &&
      !isLeadRelatedMessage(
        options.leadMailFilter,
        { participants: participantEmails, threadId: msg.conversationId },
        { brand, ownMailboxes: [mailboxAddress, connection.userEmail || ''] }
      )
    ) {
      skipped++;
      continue;
    }

    const internetMessageId = (msg.internetMessageId || '').trim();
    const baseExternalId = internetMessageId
      ? buildOutlookExternalId(internetMessageId)
      : `outlook:no-message-id:${msg.id}`;
    const homeBrand = connection.brand || 'sport-listing';
    const externalId = brand === homeBrand ? baseExternalId : `${baseExternalId}#${brand}`;

    const existingByExternalId = await db.collection(ACTIVITY_LOG_COLLECTION).findOne({
      $or: [
        { externalId },
        ...(internetMessageId ? [{ brand, rfcMessageId: internetMessageId }] : []),
      ],
    });
    if (existingByExternalId) {
      skipped++;
      continue;
    }

    const fallbackHash = buildFallbackHash({
      from: fromEmail,
      toCc: [...toEmails, ...ccEmails],
      subject,
      dateIso,
    });
    const windowStart = new Date(new Date(dateIso).getTime() - CROSS_SOURCE_MATCH_WINDOW_MS);
    const windowEnd = new Date(new Date(dateIso).getTime() + CROSS_SOURCE_MATCH_WINDOW_MS);
    const existingByHash = await db.collection(ACTIVITY_LOG_COLLECTION).findOne({
      brand,
      source: { $in: ['inbound-webhook', 'gmail-sync', 'outlook-sync', 'manual', 'cadence'] },
      fallbackHash,
      createdAt: { $gte: windowStart, $lte: windowEnd },
    });
    if (existingByHash) {
      skipped++;
      continue;
    }

    const counterpartyEmail = resolveCounterpartyEmail(
      direction,
      fromEmail,
      [...toEmails, ...ccEmails],
      knownEmails,
      brand
    );

    const internalSender =
      fromEmail && isInternalOrSystemEmail(fromEmail, { brand }) ? normalizeEmail(fromEmail) : null;
    const docUserEmail = internalSender || connection.userEmail || mailboxAddress;
    const gmailUnread = typeof msg.isRead === 'boolean' ? !msg.isRead : undefined;
    const bodyText = extractGraphBodyText(msg);

    const doc: ActivityLogDocument = {
      leadId: null,
      tenantId,
      brand,
      type: direction === 'inbound' ? 'email-inbound' : 'email-outbound',
      direction,
      fromAddress: fromEmail || undefined,
      toAddresses: toEmails,
      ccAddresses: ccEmails,
      subject: subject || undefined,
      bodyExcerpt: truncateBody(bodyText),
      matchedContactKey: null,
      source: 'outlook-sync',
      externalId,
      fallbackHash,
      createdAt: new Date(dateIso),
      userId:
        internalSender && internalSender !== normalizeEmail(connection.userEmail || '')
          ? undefined
          : connection.userId,
      userEmail: docUserEmail,
      connectionId: connection.id,
      ...(typeof gmailUnread === 'boolean' ? { gmailUnread } : {}),
      ...(matchesKnown ? { isCrmMatched: true } : {}),
      ...(msg.conversationId ? { threadId: msg.conversationId } : {}),
      ...(internetMessageId ? { rfcMessageId: internetMessageId } : {}),
    };

    let matchedLeadId: string | null = null;
    if (counterpartyEmail) {
      const match = await matchReplyToLeads(db, brand, tenantId, counterpartyEmail);
      if (match.kind === 'single-match') {
        matchedLeadId = match.leadId;
        doc.leadId = match.leadId;
        doc.isCrmMatched = true;
        const contact = await findMatchedContact(db, brand, tenantId, match.leadId, counterpartyEmail);
        if (contact) doc.matchedContactKey = contactKey(contact);

        try {
          let leadObjId: ObjectId | null = null;
          try {
            leadObjId = new ObjectId(match.leadId);
          } catch {}
          if (leadObjId) {
            const leadDoc = await db.collection(brandConfig.dbCollection).findOne(
              { _id: leadObjId },
              { projection: { createdAt: 1 } }
            );
            if (leadDoc?.createdAt && isMessageHistorical(dateIso, leadDoc.createdAt)) {
              doc.isHistorical = true;
            }
          }
        } catch {
          // non-fatal
        }
      } else if (match.kind === 'multi-match') {
        doc.matchedLeadIds = match.leadIds;
        doc.isCrmMatched = true;
      }
    }

    if (msg.hasAttachments) {
      const attachments = await fetchOutlookAttachmentMeta(token, msg.id);
      if (attachments.length > 0) {
        doc.attachments = attachments;
      }
    }

    let insertedId: unknown;
    try {
      const result = await db.collection(ACTIVITY_LOG_COLLECTION).insertOne(doc as any);
      insertedId = result.insertedId;
    } catch (error: any) {
      if (error?.code === 11000) {
        skipped++;
        continue;
      }
      throw error;
    }
    ingested++;

    if (direction === 'inbound' && matchedLeadId) {
      if (counterpartyEmail) {
        try {
          await generateContactSuggestion(
            db,
            brand,
            tenantId,
            matchedLeadId,
            counterpartyEmail,
            bodyText,
            String(insertedId)
          );
        } catch (error) {
          console.error('[outlook-sync-store] contact-suggestion generation failed', error);
        }
      }

      try {
        const harvested = extractContactsFromEmailMessage(
          {
            from: fromEmail,
            to: toEmails,
            cc: ccEmails,
            body: bodyText,
          },
          { brand, internalEmails: [mailboxAddress] }
        );
        if (harvested.length > 0) {
          await mergeContactsIntoLead(db, brand, tenantId, matchedLeadId, harvested);
        }
      } catch (harvestErr) {
        console.error('[outlook-sync-store] contact harvesting failed', harvestErr);
      }

      if (!doc.isHistorical) {
        try {
          const { applyInboundReplyToLeadSequence } = await import('../../lib/sequence-events');
          await applyInboundReplyToLeadSequence(db, {
            brand,
            tenantId,
            leadId: matchedLeadId,
            replyChannel: 'email',
            eventKey: `outlook:${msg.id}`,
          });
        } catch (cancelError) {
          console.error('[outlook-sync-store] cadence reply handling failed', cancelError);
        }
      }
    }
  }

  // History pulls never move the forward-sync cursor.
  if (options.historyAddresses) return { ingested, skipped };

  const now = new Date().toISOString();
  const nextCursorMs = listed.truncated
    ? Math.max(newestSeenMs, windowStartMs)
    : Math.max(
        newestSeenMs,
        windowStartMs,
        listed.messages.length === 0 ? Date.now() - 60_000 : newestSeenMs
      );

  await db.collection(GMAIL_SYNC_CURSORS_COLLECTION).updateOne(
    { connectionId: connection.id, brand },
    {
      $set: {
        tenantId,
        gmailAddress: mailboxAddress,
        lastSyncedAt: new Date(nextCursorMs).toISOString(),
        lastPolledAt: now,
        lastSuccessAt: now,
        lastError: null,
        lastIngestedCount: ingested,
        lastSkippedCount: skipped,
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  return { ingested, skipped };
}

function parseAddressList(value: string | undefined): string[] {
  if (!value) return [];
  const emails: string[] = [];
  const regex =
    /(?:<([^\s<>@]+@[^\s<>@]+)>|([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    const addr = (match[1] || match[2] || '').trim().toLowerCase();
    if (addr && addr.includes('@') && !emails.includes(addr)) {
      emails.push(addr);
    }
  }
  return emails;
}

// Issue #395: full mail history (any date) for one batch of registered lead
// addresses not yet checked on this connection.
async function runOutlookHistoryBackfill(
  db: Db,
  connection: IntegrationConnection,
  brand: Brand,
  tenantId: string,
  brandConfig: NonNullable<Awaited<ReturnType<typeof getBrandConfig>>>,
  knownEmails: Set<string>,
  leadMailFilter?: LeadMailFilter
): Promise<GmailPollResult> {
  const checked = await loadCheckedHistoryAddresses(db, connection.id, brand);
  const batch = pickHistoryBatch(knownEmails, checked);
  if (batch.length === 0) return { ingested: 0, skipped: 0 };
  const res = await pollSingleOutlookConnection(db, connection, brand, tenantId, brandConfig, knownEmails, {
    historyAddresses: batch,
    leadMailFilter,
  });
  if (!res.failure) await markHistoryAddressesChecked(db, connection.id, brand, batch);
  return res;
}

async function collectKnownBrandEmails(
  db: Db,
  brand: Brand,
  tenantId: string,
  leadsCollectionName: string
): Promise<Set<string>> {
  const knownEmails = new Set<string>();
  const leadsCollection = db.collection(leadsCollectionName);
  const leadFilter = {
    $and: [
      tenantFilter(tenantId) as any,
      {
        $or: [
          { 'contactEmails.0': { $exists: true } },
          { 'contacts.0': { $exists: true } },
          { general_contact: { $exists: true, $ne: '' } },
          { decision_maker_contact: { $exists: true, $ne: '' } },
        ],
      },
    ],
  };
  const leadCursor = leadsCollection.find(leadFilter, {
    projection: { contactEmails: 1, contacts: 1, general_contact: 1, decision_maker_contact: 1 },
  });
  const docs = await (typeof leadCursor.limit === 'function'
    ? leadCursor.limit(20000).toArray()
    : leadCursor.toArray()
  ).catch(() => [] as any[]);

  for (const doc of docs) {
    if (Array.isArray(doc.contactEmails)) {
      for (const email of doc.contactEmails) {
        const norm = normalizeEmail(email);
        if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
      }
    }
    if (Array.isArray(doc.contacts)) {
      for (const c of doc.contacts) {
        if (c && c.email) {
          const norm = normalizeEmail(c.email);
          if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
        }
      }
    }
    for (const field of [doc.general_contact, doc.decision_maker_contact]) {
      if (typeof field === 'string' && field.includes('@')) {
        for (const e of parseAddressList(field)) {
          const norm = normalizeEmail(e);
          if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
        }
      }
    }
  }

  const outreachCursor = db
    .collection('outreach_logs')
    .find({ brand, ...(tenantId ? { tenantId } : {}) }, { projection: { to: 1 } });
  const outreachDocs = await (typeof outreachCursor.sort === 'function'
    ? outreachCursor.sort({ createdAt: -1 }).limit(5000).toArray()
    : outreachCursor.toArray()
  ).catch(() => [] as any[]);
  for (const o of outreachDocs) {
    for (const e of parseAddressList(o.to)) {
      const norm = normalizeEmail(e);
      if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
    }
  }

  return knownEmails;
}

async function resolveAllowedBrandsForUserConnection(
  db: Db,
  connection: IntegrationConnection,
  allBrands: string[]
): Promise<Set<string>> {
  const canonicalHome = connection.brand
    ? ((await resolveBrand(connection.brand)) || connection.brand)
    : 'sport-listing';
  if (!connection.userId) return new Set([canonicalHome]);
  if (connection.userEmail && isSuperAdminEmail(connection.userEmail)) return new Set(allBrands);
  try {
    const accessDoc = await db.collection('sso_user_access').findOne({ ssoUserId: connection.userId });
    if (accessDoc) {
      const email = typeof accessDoc.email === 'string' ? accessDoc.email : connection.userEmail;
      const brands = getAccessibleBrands(email, accessDoc.orgAccess, allBrands);
      if (brands.length > 0) return new Set(brands);
    }
  } catch {
    // fall back to home brand
  }
  return new Set([canonicalHome]);
}

export async function pollOutlookForBrand(
  db: Db,
  brand: Brand,
  tenantId: string
): Promise<GmailPollResult> {
  const canonicalBrand = ((await resolveBrand(brand)) || brand) as Brand;
  const brandConfig = await getBrandConfig(canonicalBrand);
  if (!brandConfig) return { ingested: 0, skipped: 0, failure: 'unknown_brand' };

  const allBrandKeys = Object.keys(await getAllBrandConfigs());
  const brandConn = await getActiveConnectionByProvider(db, canonicalBrand, tenantId, 'outlook');
  const userConns = await listAllActiveUserConnections(db, 'outlook');

  const connectionMap = new Map<string, IntegrationConnection>();
  if (brandConn) connectionMap.set(brandConn.id, brandConn);
  for (const c of userConns) {
    const allowed = await resolveAllowedBrandsForUserConnection(db, c, allBrandKeys);
    if (allowed.has(canonicalBrand)) {
      connectionMap.set(c.id, c);
    }
  }

  const connections = Array.from(connectionMap.values());
  if (connections.length === 0) return { ingested: 0, skipped: 0 };

  const knownEmails = await collectKnownBrandEmails(db, canonicalBrand, tenantId, brandConfig.dbCollection);
  const leadMailFilter = (await isLeadMailFilterEnabled(db, canonicalBrand, tenantId))
    ? await buildLeadMailFilter(db, canonicalBrand, tenantId, brandConfig.dbCollection, knownEmails)
    : undefined;

  let totalIngested = 0;
  let totalSkipped = 0;
  const failureReasons: string[] = [];

  for (const connection of connections) {
    try {
      const res = await pollSingleOutlookConnection(
        db,
        connection,
        canonicalBrand,
        tenantId,
        brandConfig,
        knownEmails,
        { leadMailFilter }
      );
      totalIngested += res.ingested;
      totalSkipped += res.skipped;
      if (res.failure) failureReasons.push(res.failure);
      try {
        const hist = await runOutlookHistoryBackfill(db, connection, canonicalBrand, tenantId, brandConfig, knownEmails, leadMailFilter);
        totalIngested += hist.ingested;
        totalSkipped += hist.skipped;
      } catch (histErr) {
        console.error('[outlook-sync-store] lead history backfill failed', histErr);
      }
    } catch (err: any) {
      failureReasons.push(err?.message || 'connection_poll_failed');
    }
  }

  return {
    ingested: totalIngested,
    skipped: totalSkipped,
    failure: failureReasons.length > 0 ? failureReasons.join('; ') : undefined,
  };
}

export async function pollUserOutlook(
  db: Db,
  userId: string,
  targetBrand?: string,
  targetConnectionId?: string
): Promise<GmailPollResult> {
  const connections = targetConnectionId
    ? [await getUserConnection(db, userId, 'outlook', targetConnectionId)].filter(
        (c): c is IntegrationConnection => Boolean(c && c.status === 'active')
      )
    : await listActiveUserConnections(db, userId, 'outlook');

  if (connections.length === 0) {
    return { ingested: 0, skipped: 0, failure: 'no_active_connection' };
  }

  const allBrandConfigs = await getAllBrandConfigs();
  const allBrandKeys = Object.keys(allBrandConfigs);
  const resolvedTargetBrand = targetBrand
    ? ((await resolveBrand(targetBrand)) || targetBrand)
    : undefined;

  let totalIngested = 0;
  let totalSkipped = 0;
  const failureReasons: string[] = [];

  for (const connection of connections) {
    const allowedBrands = await resolveAllowedBrandsForUserConnection(db, connection, allBrandKeys);
    const brandsToSync =
      resolvedTargetBrand && allBrandConfigs[resolvedTargetBrand]
        ? [resolvedTargetBrand]
        : Array.from(allowedBrands).filter((b) => Boolean(allBrandConfigs[b]));

    for (const b of brandsToSync) {
      const brandConfig = allBrandConfigs[b];
      if (!brandConfig) continue;

      const tenantId = connection.tenantId || 'default';
      const knownEmails = await collectKnownBrandEmails(db, b as Brand, tenantId, brandConfig.dbCollection);
      const leadMailFilter = (await isLeadMailFilterEnabled(db, b, tenantId))
        ? await buildLeadMailFilter(db, b, tenantId, brandConfig.dbCollection, knownEmails)
        : undefined;

      try {
        const res = await pollSingleOutlookConnection(
          db,
          connection,
          b as Brand,
          tenantId,
          brandConfig,
          knownEmails,
          { leadMailFilter }
        );
        totalIngested += res.ingested;
        totalSkipped += res.skipped;
        if (res.failure) failureReasons.push(res.failure);
        try {
          const hist = await runOutlookHistoryBackfill(db, connection, b as Brand, tenantId, brandConfig, knownEmails, leadMailFilter);
          totalIngested += hist.ingested;
          totalSkipped += hist.skipped;
        } catch (histErr) {
          console.error('[outlook-sync-store] lead history backfill failed', histErr);
        }
      } catch (err: any) {
        failureReasons.push(err?.message || 'connection_poll_failed');
      }
    }
  }

  return {
    ingested: totalIngested,
    skipped: totalSkipped,
    failure: failureReasons.length > 0 ? failureReasons.join('; ') : undefined,
  };
}
