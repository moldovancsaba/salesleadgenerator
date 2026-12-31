import type { Db } from 'mongodb';
import { Resend } from 'resend';
import { EVENT_PASS_COLORS } from '@/lib/theme/event-pass-colors';
import { buildConsentLedger, resolveContactConsents } from './lead-consents';
import { isMarketingPromoConsent } from './inbound-lead-form';
import { isRecipientSuppressed } from './suppression';
import { resolveLandingBaseUrl, resolveLandingFromAddress } from './landing-confirmation-email';
import { buildUnsubscribeLinks } from './unsubscribe-token';

export const SUBSCRIBER_BROADCAST_SENDS_COLLECTION = 'subscriber_broadcast_sends';

export interface OptedInSubscriber {
  email: string;
  name: string;
  leadId: string;
  campaign?: string;
}

export interface SubscriberBroadcastInput {
  brand: string;
  brandLabel?: string;
  dbCollection: string;
  fromEmail?: string;
  tenantId?: string;
  broadcastKey: string;
  subject: string;
  greetingPrefix?: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  campaignFilter?: string;
  lang?: 'hu' | 'en';
  dryRun?: boolean;
  limit?: number;
}

export interface SubscriberBroadcastResult {
  dryRun: boolean;
  broadcastKey: string;
  totalLeadsScanned: number;
  eligibleOptedIn: number;
  alreadySentSkipped: number;
  suppressedSkipped: number;
  attempted: number;
  sent: number;
  failed: number;
  sampleRecipients: string[];
  errors: string[];
}

function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractOptedInSubscribers(
  leads: ReadonlyArray<Record<string, any>>,
  campaignFilter?: string
): OptedInSubscriber[] {
  const cleanCampaign = (campaignFilter || '').trim().toLowerCase();
  const filteredLeads = cleanCampaign
    ? leads.filter((lead) => {
        if (typeof lead.campaign === 'string' && lead.campaign.trim().toLowerCase() === cleanCampaign) {
          return true;
        }
        if (Array.isArray(lead.submissionHistory)) {
          return lead.submissionHistory.some(
            (snap: any) =>
              snap && typeof snap.campaign === 'string' && snap.campaign.trim().toLowerCase() === cleanCampaign
          );
        }
        return false;
      })
    : leads;

  const ledger = buildConsentLedger(filteredLeads);
  const byEmail = new Map<string, OptedInSubscriber>();

  for (const lead of filteredLeads) {
    const leadId = lead._id ? String(lead._id) : '';
    const contacts = Array.isArray(lead.contacts) ? lead.contacts : [];
    for (const contact of contacts) {
      if (!contact || typeof contact !== 'object') continue;
      const email = typeof contact.email === 'string' ? contact.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) continue;

      const consents = resolveContactConsents(contact, ledger);
      const optedIn = consents.some((entry) => isMarketingPromoConsent(entry));
      if (!optedIn) continue;

      if (!byEmail.has(email)) {
        const rawName = typeof contact.name === 'string' ? contact.name.trim() : '';
        byEmail.set(email, {
          email,
          name: rawName || email.split('@')[0],
          leadId,
          campaign: typeof lead.campaign === 'string' ? lead.campaign : undefined,
        });
      }
    }
  }

  return Array.from(byEmail.values());
}

export function buildSubscriberBroadcastEmail(params: {
  brandLabel: string;
  recipientName: string;
  subject: string;
  greetingPrefix: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  unsubscribeUrl?: string;
  lang: 'hu' | 'en';
}): { html: string; text: string } {
  const greeting = `${params.greetingPrefix} ${params.recipientName},`;
  const paragraphs = params.bodyText
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const paragraphsHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin: 0 0 16px 0; font-size: 16px; line-height: 1.7; color: ${EVENT_PASS_COLORS.promoEmailInk};">${escapeHtml(
          p
        ).replace(/\n/g, '<br />')}</p>`
    )
    .join('\n');

  const ctaHtml =
    params.ctaUrl && params.ctaLabel
      ? `<div style="margin: 24px 0;"><a href="${escapeHtml(
          params.ctaUrl
        )}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 12px 22px; border-radius: 8px; background-color: ${
          EVENT_PASS_COLORS.promoEmailInk
        }; color: ${EVENT_PASS_COLORS.white}; font-weight: 700; font-size: 15px; text-decoration: none;">${escapeHtml(
          params.ctaLabel
        )}</a></div>`
      : '';

  const unsubLabel = params.lang === 'hu' ? 'Leiratkozás az értesítésekről' : 'Unsubscribe';
  const unsubHtml = params.unsubscribeUrl
    ? `<p style="margin: 8px 0 0 0;"><a href="${escapeHtml(
        params.unsubscribeUrl
      )}" style="color: ${EVENT_PASS_COLORS.textEmailMuted}; text-decoration: underline;">${unsubLabel}</a></p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="${params.lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(params.subject)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: ${EVENT_PASS_COLORS.text}; color: ${EVENT_PASS_COLORS.promoEmailInk}; font-family: Georgia, 'Times New Roman', serif;">
  <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: ${EVENT_PASS_COLORS.text}; width: 100%;">
    <tr>
      <td align="center" style="padding: 28px 16px;">
        <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 620px; background-color: ${EVENT_PASS_COLORS.white}; border: 1px solid ${EVENT_PASS_COLORS.scannerLabel}; border-radius: 12px; overflow: hidden;">
          <tr>
            <td style="padding: 32px 28px;">
              <p style="margin: 0 0 18px 0; font-size: 16px; line-height: 1.7; color: ${EVENT_PASS_COLORS.promoEmailInk};">${escapeHtml(
                greeting
              )}</p>
              ${paragraphsHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding: 18px 28px; border-top: 1px solid ${EVENT_PASS_COLORS.scannerLabel}; text-align: center; font-size: 12px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: ${EVENT_PASS_COLORS.textEmailMuted};">
              <strong>${escapeHtml(params.brandLabel)}</strong>
              ${unsubHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textParts = [
    greeting,
    '',
    ...paragraphs.flatMap((p) => [p, '']),
    ...(params.ctaUrl && params.ctaLabel ? [`${params.ctaLabel}: ${params.ctaUrl}`, ''] : []),
    `— ${params.brandLabel}`,
    ...(params.unsubscribeUrl ? [`${unsubLabel}: ${params.unsubscribeUrl}`] : []),
  ];

  return { html, text: textParts.join('\n') };
}

async function ensureBroadcastIndexes(db: Db): Promise<void> {
  try {
    await db
      .collection(SUBSCRIBER_BROADCAST_SENDS_COLLECTION)
      .createIndex({ brand: 1, tenantId: 1, broadcastKey: 1, email: 1 }, { unique: true });
  } catch {
    // Best-effort index creation
  }
}

export async function dispatchSubscriberBroadcast(
  db: Db,
  input: SubscriberBroadcastInput
): Promise<SubscriberBroadcastResult> {
  const tenantId = (input.tenantId || 'default').trim() || 'default';
  const dryRun = input.dryRun === true;
  const maxBatch = Math.max(1, Math.min(input.limit ?? 200, 1000));
  const lang: 'hu' | 'en' = input.lang || (input.brand === 'csakegymenet' ? 'hu' : 'en');
  const greetingPrefix = (input.greetingPrefix || (lang === 'hu' ? 'Szia' : 'Dear')).trim();
  const brandLabel = (input.brandLabel || input.brand).trim();

  await ensureBroadcastIndexes(db);

  const leads = await db
    .collection(input.dbCollection)
    .find(
      { $or: [{ tenantId }, { tenantId: 'default' }, { tenantId: { $exists: false } }] },
      {
        projection: {
          _id: 1,
          contacts: 1,
          consents: 1,
          extraFields: 1,
          submissionHistory: 1,
          general_contact: 1,
          campaign: 1,
          createdAt: 1,
        },
      }
    )
    .toArray();

  const candidates = extractOptedInSubscribers(leads, input.campaignFilter);
  const alreadyDocs = await db
    .collection(SUBSCRIBER_BROADCAST_SENDS_COLLECTION)
    .find(
      { brand: input.brand, tenantId, broadcastKey: input.broadcastKey },
      { projection: { email: 1 } }
    )
    .toArray();
  const alreadySentSet = new Set(
    alreadyDocs.map((d) => (typeof d.email === 'string' ? d.email.toLowerCase() : ''))
  );

  let alreadySentSkipped = 0;
  let suppressedSkipped = 0;
  const toSend: OptedInSubscriber[] = [];

  for (const sub of candidates) {
    if (alreadySentSet.has(sub.email)) {
      alreadySentSkipped++;
      continue;
    }
    const sup = await isRecipientSuppressed(db, input.brand, tenantId, sub.email);
    if (sup.suppressed) {
      suppressedSkipped++;
      continue;
    }
    toSend.push(sub);
  }

  const batch = toSend.slice(0, maxBatch);
  if (dryRun) {
    return {
      dryRun: true,
      broadcastKey: input.broadcastKey,
      totalLeadsScanned: leads.length,
      eligibleOptedIn: candidates.length,
      alreadySentSkipped,
      suppressedSkipped,
      attempted: 0,
      sent: 0,
      failed: 0,
      sampleRecipients: batch.slice(0, 10).map((b) => b.email),
      errors: [],
    };
  }

  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('RESEND_API_KEY is not configured');
  }

  const resend = new Resend(apiKey);
  const baseUrl = resolveLandingBaseUrl();
  const primaryFrom = resolveLandingFromAddress(input.brand, input.fromEmail);
  const fallbackFrom = resolveLandingFromAddress(input.brand);

  let sent = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const sub of batch) {
    const unsubLinks = buildUnsubscribeLinks(baseUrl, {
      brand: input.brand,
      email: sub.email,
      tenantId,
      lang,
    });
    const { html, text } = buildSubscriberBroadcastEmail({
      brandLabel,
      recipientName: sub.name,
      subject: input.subject,
      greetingPrefix,
      bodyText: input.bodyText,
      ctaLabel: input.ctaLabel,
      ctaUrl: input.ctaUrl,
      unsubscribeUrl: unsubLinks?.pageUrl,
      lang,
    });

    const idempotencyKey = `broadcast:${input.brand}:${input.broadcastKey}:${sub.email}`;
    const headers: Record<string, string> = {
      'Idempotency-Key': idempotencyKey,
      ...(unsubLinks ? unsubLinks.headers : {}),
    };

    try {
      let attempt = await resend.emails.send(
        {
          from: primaryFrom,
          to: sub.email,
          subject: input.subject,
          html,
          text,
          headers,
        },
        { idempotencyKey }
      );

      if (attempt.error && primaryFrom !== fallbackFrom) {
        const replyTo = input.fromEmail?.includes('@') ? input.fromEmail.trim() : undefined;
        attempt = await resend.emails.send(
          {
            from: fallbackFrom,
            to: sub.email,
            subject: input.subject,
            html,
            text,
            headers,
            ...(replyTo ? { replyTo } : {}),
          },
          { idempotencyKey: `${idempotencyKey}:fallback` }
        );
      }

      if (attempt.error) {
        failed++;
        errors.push(`${sub.email}: ${attempt.error.message || attempt.error.name}`);
      } else {
        sent++;
        await db.collection(SUBSCRIBER_BROADCAST_SENDS_COLLECTION).updateOne(
          { brand: input.brand, tenantId, broadcastKey: input.broadcastKey, email: sub.email },
          {
            $set: {
              brand: input.brand,
              tenantId,
              broadcastKey: input.broadcastKey,
              email: sub.email,
              leadId: sub.leadId,
              subject: input.subject,
              messageId: attempt.data?.id || null,
              sentAt: new Date().toISOString(),
            },
          },
          { upsert: true }
        );
      }
    } catch (err: any) {
      failed++;
      errors.push(`${sub.email}: ${err?.message || 'dispatch failed'}`);
    }
  }

  return {
    dryRun: false,
    broadcastKey: input.broadcastKey,
    totalLeadsScanned: leads.length,
    eligibleOptedIn: candidates.length,
    alreadySentSkipped,
    suppressedSkipped,
    attempted: batch.length,
    sent,
    failed,
    sampleRecipients: batch.slice(0, 10).map((b) => b.email),
    errors,
  };
}
