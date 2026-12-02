import crypto from 'crypto';
import type { Db } from 'mongodb';
import { getBrandConfig, getAllBrandConfigs } from '@/app/lib/brand';
import { INTEGRATION_CONNECTIONS_COLLECTION } from '@/app/lib/integration-store';
import { ACTIVITY_LOG_COLLECTION, ensureActivityLogIndexes, truncateBody } from '@/app/lib/activity-log-store';
import { encryptCredentials, decryptCredentials } from './integration-crypto';
import { fetchWithRetry } from './integration-http';
import { isPhoneSuppressed, isRecipientSuppressed, suppressRecipient } from './suppression';
import { leadHasMarketingPromoOptIn } from './inbound-lead-form';
import { applyInboundReplyToLeadSequence } from './sequence-events';
import { tenantFilter } from './tenant';

export type WhatsAppFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type WhatsAppVendor = 'meta_cloud' | 'twilio';

export interface MetaWhatsAppCredentials {
  vendor: 'meta_cloud';
  accessToken: string;
  phoneNumberId: string;
  businessAccountId?: string;
  webhookVerifyToken?: string;
  appSecret?: string;
  displayPhoneNumber?: string;
}

export interface TwilioWhatsAppCredentials {
  vendor: 'twilio';
  accountSid: string;
  authToken: string;
  fromNumber: string; // E.164 e.g. +14155238886
}

export type StoredWhatsAppCredentials = MetaWhatsAppCredentials | TwilioWhatsAppCredentials;

export const WHATSAPP_WEBHOOK_EVENTS_COLLECTION = 'whatsapp_webhook_events';
const WEBHOOK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

let waEventIndexesEnsured = false;
async function ensureWhatsAppWebhookIndexes(db: Db): Promise<void> {
  if (waEventIndexesEnsured) return;
  try {
    const col = db.collection(WHATSAPP_WEBHOOK_EVENTS_COLLECTION);
    if (typeof col?.createIndex === 'function') {
      await col.createIndex({ eventKey: 1 }, { unique: true });
      await col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    }
    waEventIndexesEnsured = true;
  } catch {
    // Non-fatal in mock test DBs
  }
}

export function normalizeWhatsAppE164(rawPhone: string | undefined | null): string | null {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  const withoutPrefix = rawPhone.trim().replace(/^whatsapp:/i, '').trim();
  const digits = withoutPrefix.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

export function verifyMetaWhatsAppSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  appSecret: string | undefined
): boolean {
  if (!appSecret || !appSecret.trim() || !signatureHeader || !signatureHeader.trim()) {
    return false;
  }
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) return false;
  const sigHex = trimmed.slice(7);
  if (!/^[0-9a-fA-F]{64}$/.test(sigHex)) return false;

  const expectedHex = crypto
    .createHmac('sha256', appSecret.trim())
    .update(rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(sigHex, 'hex');
  const expBuf = Buffer.from(expectedHex, 'hex');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

/**
 * Verifies Twilio `X-Twilio-Signature` (Base64 HMAC-SHA1 over URL + alphabetically sorted POST key+value pairs).
 */
export function verifyTwilioWhatsAppSignature(
  fullWebhookUrl: string,
  params: Record<string, string>,
  signatureHeader: string | null | undefined,
  authToken: string | undefined
): boolean {
  if (!authToken || !authToken.trim() || !signatureHeader || !signatureHeader.trim()) {
    return false;
  }
  const sortedKeys = Object.keys(params).sort();
  let dataStr = fullWebhookUrl;
  for (const key of sortedKeys) {
    dataStr += key + (params[key] ?? '');
  }
  const expectedBase64 = crypto
    .createHmac('sha1', authToken.trim())
    .update(dataStr, 'utf8')
    .digest('base64');

  const sigBuf = Buffer.from(signatureHeader.trim(), 'utf8');
  const expBuf = Buffer.from(expectedBase64, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function verifyAndSaveWhatsAppConfig(
  db: Db,
  params: {
    brand: string;
    tenantId?: string;
    connectedBy: string;
    credentials: StoredWhatsAppCredentials;
    fetchFn?: WhatsAppFetchFn;
    now?: Date;
  }
): Promise<{ ok: true; providerAccountLabel: string } | { ok: false; error: string; status: number }> {
  const fetchFn = params.fetchFn ?? fetchWithRetry;
  const tenantId = params.tenantId || 'default';
  const nowIso = (params.now ?? new Date()).toISOString();
  let providerAccountLabel = '';
  let normalizedCreds: StoredWhatsAppCredentials = params.credentials;

  if (params.credentials.vendor === 'meta_cloud') {
    const { accessToken, phoneNumberId } = params.credentials;
    if (!accessToken.trim() || !phoneNumberId.trim()) {
      return { ok: false, error: 'Meta Cloud API requires accessToken and phoneNumberId', status: 400 };
    }
    let res: Response;
    try {
      res = await fetchFn(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId.trim())}?fields=id,display_phone_number,verified_name`,
        {
          headers: { Authorization: `Bearer ${accessToken.trim()}` },
        }
      );
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not reach Meta WhatsApp Cloud API', status: 422 };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.id) {
      return {
        ok: false,
        error: body?.error?.message || `Meta Cloud verification failed (HTTP ${res.status})`,
        status: 422,
      };
    }
    const displayNum = typeof body.display_phone_number === 'string' ? body.display_phone_number : phoneNumberId.trim();
    providerAccountLabel = `Meta Cloud (${body.verified_name || displayNum})`;
    normalizedCreds = {
      ...params.credentials,
      accessToken: accessToken.trim(),
      phoneNumberId: phoneNumberId.trim(),
      displayPhoneNumber: displayNum,
    };
  } else {
    const { accountSid, authToken, fromNumber } = params.credentials;
    const normFrom = normalizeWhatsAppE164(fromNumber);
    if (!accountSid.trim() || !authToken.trim() || !normFrom) {
      return {
        ok: false,
        error: 'Twilio WhatsApp requires accountSid, authToken, and valid E.164 fromNumber',
        status: 400,
      };
    }
    const basic = Buffer.from(`${accountSid.trim()}:${authToken.trim()}`).toString('base64');
    let res: Response;
    try {
      res = await fetchFn(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid.trim())}.json`,
        {
          headers: { Authorization: `Basic ${basic}` },
        }
      );
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Could not reach Twilio API', status: 422 };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.status === 'suspended' || body?.status === 'closed') {
      return {
        ok: false,
        error: body?.message || `Twilio verification failed (HTTP ${res.status})`,
        status: 422,
      };
    }
    providerAccountLabel = `Twilio WhatsApp (${normFrom})`;
    normalizedCreds = {
      vendor: 'twilio',
      accountSid: accountSid.trim(),
      authToken: authToken.trim(),
      fromNumber: normFrom,
    };
  }

  const encryptedCredentials = encryptCredentials(normalizedCreds as unknown as Record<string, unknown>);
  const id = `intconn_wa_${Date.now().toString(36)}`;

  await db.collection(INTEGRATION_CONNECTIONS_COLLECTION).updateOne(
    { brand: params.brand, tenantId, provider: 'whatsapp_business' },
    {
      $set: {
        authMethod: 'api_key',
        encryptedCredentials,
        providerAccountLabel,
        connectedBy: params.connectedBy,
        status: 'active',
        connectedAt: nowIso,
        lastVerifiedAt: nowIso,
        updatedAt: nowIso,
        revokedAt: null,
      },
      $setOnInsert: {
        id,
        brand: params.brand,
        tenantId,
        provider: 'whatsapp_business',
      },
      $unset: { lastSyncError: '' },
    },
    { upsert: true }
  );

  return { ok: true, providerAccountLabel };
}

export async function getActiveWhatsAppCredentials(
  db: Db,
  brand: string,
  tenantId: string = 'default'
): Promise<StoredWhatsAppCredentials | null> {
  let doc = await db.collection(INTEGRATION_CONNECTIONS_COLLECTION).findOne({
    brand,
    tenantId,
    provider: 'whatsapp_business',
    status: 'active',
  });
  if (!doc && tenantId !== 'default') {
    doc = await db.collection(INTEGRATION_CONNECTIONS_COLLECTION).findOne({
      brand,
      tenantId: 'default',
      provider: 'whatsapp_business',
      status: 'active',
    });
  }
  if (!doc?.encryptedCredentials) return null;
  try {
    const parsed = decryptCredentials<Record<string, any>>(doc.encryptedCredentials);
    if (parsed.vendor === 'meta_cloud' || parsed.vendor === 'twilio') {
      return parsed as StoredWhatsAppCredentials;
    }
  } catch {
    return null;
  }
  return null;
}

export interface WhatsAppEligibilityCheck {
  eligible: boolean;
  e164Phone?: string;
  within24hReplyWindow: boolean;
  reason?:
    | 'missing_or_invalid_phone'
    | 'opted_out'
    | 'missing_opt_in'
    | 'missing_meta_template_outside_24h';
}

/**
 * Verifies phone validity, opt-out suppression, explicit marketing opt-in (or active 24h customer
 * conversation window), and Meta template availability before automated WhatsApp dispatch (#353).
 */
export function checkWhatsAppSendEligibility(params: {
  lead: Record<string, any>;
  rawPhone?: string | null;
  vendor: WhatsAppVendor;
  whatsappTemplateName?: string | null;
  now?: Date;
}): WhatsAppEligibilityCheck {
  const now = params.now ?? new Date();
  const e164 = normalizeWhatsAppE164(params.rawPhone);
  if (!e164) {
    return { eligible: false, within24hReplyWindow: false, reason: 'missing_or_invalid_phone' };
  }

  if (params.lead.whatsappOptedOut === true) {
    return { eligible: false, e164Phone: e164, within24hReplyWindow: false, reason: 'opted_out' };
  }

  const lastInboundMs = params.lead.lastInboundWhatsAppAt
    ? new Date(params.lead.lastInboundWhatsAppAt).getTime()
    : 0;
  const within24h = Number.isFinite(lastInboundMs) && lastInboundMs > 0 && now.getTime() - lastInboundMs <= TWENTY_FOUR_HOURS_MS;

  const hasExplicitOptIn =
    within24h ||
    params.lead.whatsappOptIn === true ||
    params.lead.preferredReplyChannel === 'whatsapp' ||
    leadHasMarketingPromoOptIn(params.lead);

  if (!hasExplicitOptIn) {
    return { eligible: false, e164Phone: e164, within24hReplyWindow: false, reason: 'missing_opt_in' };
  }

  if (
    params.vendor === 'meta_cloud' &&
    !within24h &&
    !(params.whatsappTemplateName && params.whatsappTemplateName.trim())
  ) {
    return {
      eligible: false,
      e164Phone: e164,
      within24hReplyWindow: false,
      reason: 'missing_meta_template_outside_24h',
    };
  }

  return {
    eligible: true,
    e164Phone: e164,
    within24hReplyWindow: within24h,
  };
}

export async function dispatchAutomatedWhatsAppStep(
  db: Db,
  params: {
    brand: string;
    tenantId: string;
    lead: Record<string, any>;
    rawPhone?: string | null;
    bodyText: string;
    whatsappTemplateName?: string;
    whatsappLanguage?: string;
    templateParams?: string[];
    cadenceId?: string;
    stepIndex?: number;
    fetchFn?: WhatsAppFetchFn;
    now?: Date;
  }
): Promise<{
  sent: boolean;
  downgradeToManualWaMe?: boolean;
  whatsappMessageId?: string;
  reason?: string;
}> {
  const fetchFn = params.fetchFn ?? fetchWithRetry;
  const now = params.now ?? new Date();
  const creds = await getActiveWhatsAppCredentials(db, params.brand, params.tenantId);
  if (!creds) {
    return {
      sent: false,
      downgradeToManualWaMe: true,
      reason: 'whatsapp_provider_not_connected',
    };
  }

  const primaryEmail = Array.isArray(params.lead.contacts) && params.lead.contacts[0]?.email
    ? String(params.lead.contacts[0].email).trim().toLowerCase()
    : '';
  if (primaryEmail) {
    const supCheck = await isRecipientSuppressed(db, params.brand, params.tenantId, primaryEmail, now).catch(
      () => ({ suppressed: false })
    );
    if (supCheck.suppressed) {
      return { sent: false, reason: 'SEND_CANCELLED_SUPPRESSED' };
    }
  }

  if (params.rawPhone) {
    const phoneSupCheck = await isPhoneSuppressed(db, params.brand, params.tenantId, params.rawPhone, now).catch(
      () => ({ suppressed: false })
    );
    if (phoneSupCheck.suppressed) {
      return { sent: false, reason: 'SEND_CANCELLED_SUPPRESSED_WHATSAPP_STOP' };
    }
  }

  const eligibility = checkWhatsAppSendEligibility({
    lead: params.lead,
    rawPhone: params.rawPhone,
    vendor: creds.vendor,
    whatsappTemplateName: params.whatsappTemplateName,
    now,
  });

  if (!eligibility.eligible || !eligibility.e164Phone) {
    if (eligibility.reason === 'opted_out') {
      return { sent: false, reason: 'SEND_CANCELLED_SUPPRESSED_WHATSAPP_STOP' };
    }
    return {
      sent: false,
      downgradeToManualWaMe: eligibility.reason !== 'missing_or_invalid_phone',
      reason: eligibility.reason,
    };
  }

  const toDigits = eligibility.e164Phone.replace(/^\+/, '');
  let providerMsgId = '';

  if (creds.vendor === 'meta_cloud') {
    const useTemplate = Boolean(params.whatsappTemplateName?.trim() && !eligibility.within24hReplyWindow);
    const metaPayload: Record<string, any> = useTemplate
      ? {
          messaging_product: 'whatsapp',
          to: toDigits,
          type: 'template',
          template: {
            name: params.whatsappTemplateName!.trim(),
            language: { code: (params.whatsappLanguage || 'en_US').trim() },
            ...(params.templateParams && params.templateParams.length > 0
              ? {
                  components: [
                    {
                      type: 'body',
                      parameters: params.templateParams.map((text) => ({ type: 'text', text })),
                    },
                  ],
                }
              : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          to: toDigits,
          type: 'text',
          text: { body: params.bodyText },
        };

    let res: Response;
    try {
      res = await fetchFn(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(creds.phoneNumberId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${creds.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(metaPayload),
        }
      );
    } catch (err: any) {
      return { sent: false, reason: err?.message || 'Meta WhatsApp network error' };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.messages?.[0]?.id) {
      return {
        sent: false,
        reason: body?.error?.message || `Meta WhatsApp send failed (HTTP ${res.status})`,
      };
    }
    providerMsgId = String(body.messages[0].id);
  } else {
    const basic = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64');
    const form = new URLSearchParams({
      From: `whatsapp:${creds.fromNumber}`,
      To: `whatsapp:${eligibility.e164Phone}`,
      Body: params.bodyText,
    });
    let res: Response;
    try {
      res = await fetchFn(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form,
        }
      );
    } catch (err: any) {
      return { sent: false, reason: err?.message || 'Twilio WhatsApp network error' };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.sid) {
      return {
        sent: false,
        reason: body?.message || `Twilio WhatsApp send failed (HTTP ${res.status})`,
      };
    }
    providerMsgId = String(body.sid);
  }

  const leadId = params.lead._id ? params.lead._id.toString() : String(params.lead.id || '');
  await ensureActivityLogIndexes(db);
  await db
    .collection(ACTIVITY_LOG_COLLECTION)
    .insertOne({
      leadId,
      tenantId: params.tenantId,
      brand: params.brand,
      type: 'whatsapp',
      direction: 'outbound',
      toAddresses: [eligibility.e164Phone],
      subject: params.whatsappTemplateName
        ? `WhatsApp Template: ${params.whatsappTemplateName}`
        : 'Automated WhatsApp Sequence Message',
      bodyExcerpt: truncateBody(params.bodyText),
      externalId: `wa_out:${providerMsgId}`,
      source: 'cadence',
      createdAt: now,
    })
    .catch(() => {});

  await db
    .collection('outreach_logs')
    .insertOne({
      tenantId: params.tenantId,
      leadId,
      brand: params.brand,
      to: eligibility.e164Phone,
      channel: 'whatsapp',
      subject: params.whatsappTemplateName || 'WhatsApp Sequence Touch',
      body: params.bodyText,
      routingAllowed: true,
      sendAttempted: true,
      sentAutomatically: true,
      whatsappMessageId: providerMsgId,
      whatsappVendor: creds.vendor,
      cadenceId: params.cadenceId,
      stepIndex: params.stepIndex,
      deliveryStatus: 'sent',
      createdAt: now,
    })
    .catch(() => {});

  return {
    sent: true,
    whatsappMessageId: providerMsgId,
  };
}

async function claimWhatsAppWebhookEvent(db: Db, eventKey: string, now: Date): Promise<boolean> {
  await ensureWhatsAppWebhookIndexes(db);
  try {
    await db.collection(WHATSAPP_WEBHOOK_EVENTS_COLLECTION).insertOne({
      eventKey,
      receivedAt: now,
      expiresAt: new Date(now.getTime() + WEBHOOK_TTL_MS),
    });
    return true;
  } catch (err: any) {
    if (err?.code === 11000) return false;
    return true;
  }
}

async function findLeadByPhoneAcrossWorkspace(
  db: Db,
  brand: string,
  tenantId: string,
  e164Phone: string
): Promise<{ lead: Record<string, any>; colName: string } | null> {
  const digitsOnly = e164Phone.replace(/[^\d]/g, '');
  const brandCfg = await getBrandConfig(brand as any).catch(() => null);
  const allConfigs = brandCfg ? null : await getAllBrandConfigs();
  const candidates = brandCfg
    ? [brandCfg]
    : Array.isArray(allConfigs)
    ? allConfigs
    : Object.values(allConfigs || {});

  for (const cfg of candidates) {
    const lead = await db
      .collection(cfg.dbCollection)
      .findOne({
        $and: [
          tenantFilter(tenantId),
          {
            $or: [
              { 'contacts.phone': e164Phone },
              { 'contacts.phone': `+${digitsOnly}` },
              { 'contacts.phone': digitsOnly },
              { companyPhone: e164Phone },
              { companyPhone: `+${digitsOnly}` },
            ],
          },
        ],
      })
      .catch(() => null);
    if (lead) {
      return { lead, colName: cfg.dbCollection };
    }
  }
  return null;
}

export interface NormalizedWhatsAppWebhookEvent {
  kind: 'inbound_message' | 'delivery_status';
  messageId: string;
  fromPhone?: string;
  bodyText?: string;
  status?: 'sent' | 'delivered' | 'read' | 'failed';
}

export function extractEventsFromMetaPayload(payload: Record<string, any>): NormalizedWhatsAppWebhookEvent[] {
  const events: NormalizedWhatsAppWebhookEvent[] = [];
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const val = change?.value;
      if (!val || typeof val !== 'object') continue;
      if (Array.isArray(val.messages)) {
        for (const msg of val.messages) {
          if (!msg?.id || !msg?.from) continue;
          const textBody =
            msg.text?.body ||
            msg.button?.text ||
            msg.interactive?.button_reply?.title ||
            msg.interactive?.list_reply?.title ||
            '';
          events.push({
            kind: 'inbound_message',
            messageId: String(msg.id),
            fromPhone: normalizeWhatsAppE164(String(msg.from)) || String(msg.from),
            bodyText: String(textBody),
          });
        }
      }
      if (Array.isArray(val.statuses)) {
        for (const st of val.statuses) {
          if (!st?.id || !st?.status) continue;
          const s = String(st.status).toLowerCase();
          if (s === 'sent' || s === 'delivered' || s === 'read' || s === 'failed') {
            events.push({
              kind: 'delivery_status',
              messageId: String(st.id),
              status: s,
            });
          }
        }
      }
    }
  }
  return events;
}

export async function processNormalizedWhatsAppEvents(
  db: Db,
  params: {
    brand: string;
    tenantId?: string;
    events: NormalizedWhatsAppWebhookEvent[];
    now?: Date;
  }
): Promise<{
  processedMessages: number;
  processedStatuses: number;
  duplicatesSkipped: number;
  sequencesUpdated: number;
}> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const tenantId = params.tenantId || 'default';
  let processedMessages = 0;
  let processedStatuses = 0;
  let duplicatesSkipped = 0;
  let sequencesUpdated = 0;

  for (const ev of params.events) {
    if (ev.kind === 'delivery_status' && ev.status) {
      const eventKey = `wa_status:${ev.messageId}:${ev.status}`;
      const fresh = await claimWhatsAppWebhookEvent(db, eventKey, now);
      if (!fresh) {
        duplicatesSkipped++;
        continue;
      }
      const $set: Record<string, any> = {
        deliveryStatus: ev.status,
        updatedAt: now,
      };
      if (ev.status === 'delivered') $set.deliveredAt = now;
      if (ev.status === 'read') $set.openedAt = now;
      if (ev.status === 'failed') $set.failedAt = now;

      await db
        .collection('outreach_logs')
        .updateOne({ whatsappMessageId: ev.messageId }, { $set })
        .catch(() => {});
      processedStatuses++;
      continue;
    }

    if (ev.kind === 'inbound_message' && ev.fromPhone) {
      const eventKey = `wa_in:${ev.messageId}`;
      const fresh = await claimWhatsAppWebhookEvent(db, eventKey, now);
      if (!fresh) {
        duplicatesSkipped++;
        continue;
      }

      const normPhone = normalizeWhatsAppE164(ev.fromPhone);
      if (!normPhone) continue;

      const hit = await findLeadByPhoneAcrossWorkspace(db, params.brand, tenantId, normPhone);
      if (!hit) {
        processedMessages++;
        continue;
      }

      const leadId = hit.lead._id.toString();
      const bodyClean = (ev.bodyText || '').trim();
      const isOptOut = /^(stop|unsubscribe|opt\s*out|cancel)$/i.test(bodyClean);

      await ensureActivityLogIndexes(db);
      await db
        .collection(ACTIVITY_LOG_COLLECTION)
        .insertOne({
          leadId,
          tenantId,
          brand: params.brand,
          type: 'whatsapp',
          direction: 'inbound',
          fromAddress: normPhone,
          subject: isOptOut ? 'WhatsApp Opt-Out (STOP)' : 'Inbound WhatsApp Reply',
          bodyExcerpt: truncateBody(bodyClean || '(WhatsApp message)'),
          externalId: eventKey,
          isCrmMatched: true,
          source: 'webhook',
          createdAt: now,
        })
        .catch(() => {});

      if (isOptOut) {
        await suppressRecipient(db, {
          brand: params.brand,
          tenantId,
          target: normPhone,
          reason: 'unsubscribed',
          now,
        }).catch(() => {});
        await db.collection(hit.colName).updateOne(
          { _id: hit.lead._id },
          {
            $set: {
              whatsappOptedOut: true,
              activeCadence: null,
              nextActionDueAt: null,
              nextActionNote: 'WhatsApp STOP received — opted out of messaging',
              updatedAt: now,
            },
          }
        );
        processedMessages++;
        sequencesUpdated++;
        continue;
      }

      await db.collection(hit.colName).updateOne(
        { _id: hit.lead._id },
        {
          $set: {
            lastInboundWhatsAppAt: nowIso,
            whatsappOptIn: true,
            updatedAt: now,
          },
        }
      );

      const seqOutcome = await applyInboundReplyToLeadSequence(db, {
        brand: params.brand,
        tenantId,
        leadId,
        replyChannel: 'whatsapp',
        eventKey: `wa:${ev.messageId}`,
        now,
      });
      if (seqOutcome.applied) {
        sequencesUpdated++;
      }
      processedMessages++;
    }
  }

  return {
    processedMessages,
    processedStatuses,
    duplicatesSkipped,
    sequencesUpdated,
  };
}
