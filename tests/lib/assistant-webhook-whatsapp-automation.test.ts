import crypto from 'crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  verifyWebhookHmacSha256,
  ingestMeetingAssistantDraft,
  listPendingExternalAssistantDraftsForUser,
  mergeExternalAndGmailDrafts,
  markExternalAssistantDraftSent,
  EXTERNAL_ASSISTANT_DRAFTS_COLLECTION,
} from '@/lib/meeting-assistant-drafts';
import {
  normalizeWhatsAppE164,
  verifyMetaWhatsAppSignature,
  verifyTwilioWhatsAppSignature,
  verifyAndSaveWhatsAppConfig,
  checkWhatsAppSendEligibility,
  dispatchAutomatedWhatsAppStep,
  extractEventsFromMetaPayload,
  processNormalizedWhatsAppEvents,
  WHATSAPP_WEBHOOK_EVENTS_COLLECTION,
} from '@/lib/whatsapp-automation';
import { INTEGRATION_CONNECTIONS_COLLECTION } from '@/app/lib/integration-store';
import { ACTIVITY_LOG_COLLECTION } from '@/app/lib/activity-log-store';
import type { GmailDraftItem } from '@/lib/gmail-drafts';

function buildInMemoryMongo() {
  const store: Record<string, any[]> = {};

  function getCol(name: string) {
    if (!store[name]) store[name] = [];
    return store[name];
  }

  function matches(doc: any, filter: any): boolean {
    if (!filter || typeof filter !== 'object') return true;
    for (const [k, v] of Object.entries(filter)) {
      if (k === '$or' && Array.isArray(v)) {
        if (!v.some((clause) => matches(doc, clause))) return false;
        continue;
      }
      if (k === '$and' && Array.isArray(v)) {
        if (!v.every((clause) => matches(doc, clause))) return false;
        continue;
      }
      const parts = k.split('.');
      let cur: any = doc;
      for (const p of parts) {
        if (Array.isArray(cur)) {
          cur = cur.map((item) => item?.[p]);
        } else {
          cur = cur?.[p];
        }
      }
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof ObjectId) && !(v instanceof Date)) {
        const cond = v as Record<string, any>;
        if ('$in' in cond && Array.isArray(cond.$in)) {
          if (Array.isArray(cur)) {
            if (!cur.some((x) => cond.$in.includes(x))) return false;
          } else if (!cond.$in.includes(cur)) {
            return false;
          }
          continue;
        }
        if ('$ne' in cond) {
          if (cur === cond.$ne) return false;
          continue;
        }
        if ('$exists' in cond) {
          if (Boolean(cur !== undefined) !== Boolean(cond.$exists)) return false;
          continue;
        }
      }
      if (cur instanceof ObjectId && v instanceof ObjectId) {
        if (!cur.equals(v)) return false;
        continue;
      }
      if (Array.isArray(cur)) {
        if (!cur.includes(v)) return false;
        continue;
      }
      if (cur !== v) return false;
    }
    return true;
  }

  function applySet(target: any, patch: Record<string, any>) {
    for (const [k, val] of Object.entries(patch)) {
      const parts = k.split('.');
      if (parts.length === 1) {
        target[k] = val;
      } else {
        let cur = target;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
          cur = cur[parts[i]];
        }
        cur[parts[parts.length - 1]] = val;
      }
    }
  }

  const db = {
    store,
    collection(name: string) {
      const col = getCol(name);
      return {
        createIndex: vi.fn().mockResolvedValue('ok'),
        async findOne(filter: any) {
          return col.find((d) => matches(d, filter)) || null;
        },
        find(filter: any) {
          const items = col.filter((d) => matches(d, filter));
          return {
            sort() {
              return {
                async toArray() {
                  return [...items];
                },
              };
            },
            async toArray() {
              return [...items];
            },
          };
        },
        async insertOne(doc: any) {
          if (name === WHATSAPP_WEBHOOK_EVENTS_COLLECTION && doc.eventKey) {
            if (col.some((x) => x.eventKey === doc.eventKey)) {
              const dupErr: any = new Error('Duplicate eventKey');
              dupErr.code = 11000;
              throw dupErr;
            }
          }
          const copy = { _id: doc._id || new ObjectId(), ...doc };
          col.push(copy);
          return { insertedId: copy._id };
        },
        async updateOne(filter: any, update: any, opts?: { upsert?: boolean }) {
          const idx = col.findIndex((d) => matches(d, filter));
          if (idx >= 0) {
            if (update.$set) applySet(col[idx], update.$set);
            if (update.$unset) {
              for (const k of Object.keys(update.$unset)) delete col[idx][k];
            }
            return { matchedCount: 1, modifiedCount: 1 };
          }
          if (opts?.upsert) {
            const fresh: any = { _id: new ObjectId() };
            if (update.$setOnInsert) applySet(fresh, update.$setOnInsert);
            if (update.$set) applySet(fresh, update.$set);
            col.push(fresh);
            return { matchedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        },
      };
    },
  };

  return db;
}

describe('meeting-assistant webhook draft sync and deduplication (issue 352)', () => {
  it('verifies HMAC-SHA256 webhook signatures and rejects forged payloads', () => {
    const secret = 'whsec_test_assistant_secret_key';
    const rawBody = JSON.stringify({ externalDraftId: 'fyxer_101', subject: 'Recap' });
    const validSig =
      'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyWebhookHmacSha256(rawBody, validSig, secret)).toBe(true);
    expect(verifyWebhookHmacSha256(rawBody + ' ', validSig, secret)).toBe(false);
    expect(verifyWebhookHmacSha256(rawBody, validSig, 'wrong_secret')).toBe(false);
    expect(verifyWebhookHmacSha256(rawBody, null, secret)).toBe(false);
  });

  it('matches CRM lead & thread, enforces sender isolation, deduplicates Gmail mirrors, and marks sent', async () => {
    const mockDb = buildInMemoryMongo();
    const leadId = new ObjectId();
    mockDb.store.leads = [
      {
        _id: leadId,
        entity_name: 'FC Rapid Academy',
        contactEmails: ['director@fcrapid.example'],
        contacts: [{ name: 'Elena Director', email: 'director@fcrapid.example' }],
      },
    ];
    mockDb.store[ACTIVITY_LOG_COLLECTION] = [
      {
        brand: 'cogmap',
        threadId: 'thread_abc_99',
        rfcMessageId: '<orig-99@fcrapid.example>',
      },
    ];

    const res = await ingestMeetingAssistantDraft(mockDb as any, {
      brand: 'cogmap',
      provider: 'fyxer',
      externalDraftId: 'fyxer_draft_1',
      senderEmail: 'Rep One <rep1@workspace.example>',
      to: 'Elena Director <director@fcrapid.example>',
      subject: 'Re: Partnership next steps',
      bodyHtml: '<p>Hi Elena, great speaking today!</p>',
      inReplyTo: '<orig-99@fcrapid.example>',
      meetingTitle: 'Discovery Call — FC Rapid',
      now: new Date('2026-12-01T10:00:00Z'),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.draft.isCrmLead).toBe(true);
    expect(res.draft.matchedLeadId).toBe(leadId.toString());
    expect(res.draft.matchedLeadName).toBe('FC Rapid Academy');
    expect(res.draft.matchedThreadId).toBe('thread_abc_99');

    // Rep 2 cannot see Rep 1's assistant draft (mailbox isolation)
    const rep2Drafts = await listPendingExternalAssistantDraftsForUser(mockDb as any, 'cogmap', 'default', {
      userEmail: 'rep2@workspace.example',
    });
    expect(rep2Drafts).toHaveLength(0);

    // Rep 1 sees their pending draft
    const rep1Drafts = await listPendingExternalAssistantDraftsForUser(mockDb as any, 'cogmap', 'default', {
      userEmail: 'rep1@workspace.example',
    });
    expect(rep1Drafts).toHaveLength(1);

    // When the same draft ALSO exists in Gmail Drafts, mergeExternalAndGmailDrafts deduplicates into 1 item
    const liveGmailDrafts: GmailDraftItem[] = [
      {
        draftId: 'r_gmail_777',
        messageId: 'm_gmail_777',
        connectionId: 'conn_1',
        senderEmail: 'rep1@workspace.example',
        to: ['director@fcrapid.example'],
        cc: [],
        subject: 'Partnership next steps',
        bodyText: 'Hi Elena, great speaking today!',
        snippet: 'Hi Elena, great speaking today!',
        updatedAt: '2026-12-01T10:01:00Z',
        isCrmLead: true,
      },
    ];
    const mergedMirrored = mergeExternalAndGmailDrafts(liveGmailDrafts, rep1Drafts, 'conn_1');
    expect(mergedMirrored).toHaveLength(1);
    expect(mergedMirrored[0].draftId).toBe('r_gmail_777');
    expect(mergedMirrored[0].sourceProvider).toBe('fyxer');
    expect(mergedMirrored[0].meetingTitle).toBe('Discovery Call — FC Rapid');

    // When Gmail Drafts is empty (webhook-only assistant), it surfaces as ext:<id>
    const mergedWebhookOnly = mergeExternalAndGmailDrafts([], rep1Drafts, 'conn_1');
    expect(mergedWebhookOnly).toHaveLength(1);
    expect(mergedWebhookOnly[0].draftId).toBe('ext:fyxer_draft_1');

    // Once sent, markExternalAssistantDraftSent marks it sent and suppresses webhook replay re-opening
    await markExternalAssistantDraftSent(mockDb as any, {
      brand: 'cogmap',
      externalDraftId: 'ext:fyxer_draft_1',
      sentMessageId: 'gmail_sent_msg_555',
    });
    const afterSend = await listPendingExternalAssistantDraftsForUser(mockDb as any, 'cogmap', 'default', {
      userEmail: 'rep1@workspace.example',
    });
    expect(afterSend).toHaveLength(0);
    expect(mockDb.store[EXTERNAL_ASSISTANT_DRAFTS_COLLECTION][0].status).toBe('sent');
  });
});

describe('automated WhatsApp Cloud and Twilio channel with reply routing (issue 353)', () => {
  beforeEach(() => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
  });

  it('normalizes E.164 numbers and verifies Meta X-Hub-Signature-256 & Twilio X-Twilio-Signature', () => {
    expect(normalizeWhatsAppE164('whatsapp:+36 30 555 1234')).toBe('+36305551234');
    expect(normalizeWhatsAppE164('123')).toBeNull();

    const metaSecret = 'meta_app_secret_xyz';
    const metaBody = '{"object":"whatsapp_business_account"}';
    const metaSig =
      'sha256=' + crypto.createHmac('sha256', metaSecret).update(metaBody).digest('hex');
    expect(verifyMetaWhatsAppSignature(metaBody, metaSig, metaSecret)).toBe(true);
    expect(verifyMetaWhatsAppSignature(metaBody, 'sha256=' + '0'.repeat(64), metaSecret)).toBe(false);

    const twilioToken = 'twilio_auth_token_abc';
    const webhookUrl = 'https://sales.haho.ai/api/webhooks/whatsapp?brand=cogmap';
    const twilioParams = {
      Body: 'Yes let us talk',
      From: 'whatsapp:+36305551234',
      MessageSid: 'SM999888777',
    };
    const expectedData =
      webhookUrl + 'BodyYes let us talkFromwhatsapp:+36305551234MessageSidSM999888777';
    const twilioSig = crypto.createHmac('sha1', twilioToken).update(expectedData, 'utf8').digest('base64');
    expect(verifyTwilioWhatsAppSignature(webhookUrl, twilioParams, twilioSig, twilioToken)).toBe(true);
    expect(verifyTwilioWhatsAppSignature(webhookUrl, twilioParams, 'bad_sig', twilioToken)).toBe(false);
  });

  it('enforces opt-in & Meta 24h template rules, downgrades cold leads safely, and dispatches Meta Cloud messages', async () => {
    const mockDb = buildInMemoryMongo();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('?fields=id,display_phone_number')) {
        return new Response(
          JSON.stringify({
            id: '10987654321',
            display_phone_number: '+1 555-010-9999',
            verified_name: 'Haho Sports',
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/10987654321/messages')) {
        return new Response(
          JSON.stringify({ messages: [{ id: 'wamid.HBgLMzYzMDU1NTEyMzQ=' }] }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const saved = await verifyAndSaveWhatsAppConfig(mockDb as any, {
      brand: 'cogmap',
      connectedBy: 'admin_1',
      credentials: {
        vendor: 'meta_cloud',
        accessToken: 'EAAB_test_token',
        phoneNumberId: '10987654321',
        appSecret: 'meta_secret',
        webhookVerifyToken: 'verify_tok',
      },
      fetchFn: fetchMock,
    });
    expect(saved.ok).toBe(true);
    expect(mockDb.store[INTEGRATION_CONNECTIONS_COLLECTION]).toHaveLength(1);

    // 1) Cold lead without opt-in -> ineligible, safely downgrades to manual wa.me task
    const coldLead = { _id: new ObjectId(), entity_name: 'Cold Club', contacts: [{ name: 'Alex' }] };
    const coldRes = await dispatchAutomatedWhatsAppStep(mockDb as any, {
      brand: 'cogmap',
      tenantId: 'default',
      lead: coldLead,
      rawPhone: '+36305551234',
      bodyText: 'Hi Alex',
      whatsappTemplateName: 'intro_v1',
      fetchFn: fetchMock,
    });
    expect(coldRes.sent).toBe(false);
    expect(coldRes.downgradeToManualWaMe).toBe(true);
    expect(coldRes.reason).toBe('missing_opt_in');

    // 2) Opted-in lead outside 24h WITHOUT Meta template -> downgrades safely
    const optedInNoTemplate = checkWhatsAppSendEligibility({
      lead: { whatsappOptIn: true },
      rawPhone: '+36305551234',
      vendor: 'meta_cloud',
    });
    expect(optedInNoTemplate.eligible).toBe(false);
    expect(optedInNoTemplate.reason).toBe('missing_meta_template_outside_24h');

    // 3) Opted-in lead WITH approved Meta template -> sends via Graph API and writes logs
    const optedInLead = {
      _id: new ObjectId(),
      entity_name: 'Opted-In Club',
      whatsappOptIn: true,
      contacts: [{ name: 'Bela', email: 'bela@optedin.example' }],
    };
    const sendRes = await dispatchAutomatedWhatsAppStep(mockDb as any, {
      brand: 'cogmap',
      tenantId: 'default',
      lead: optedInLead,
      rawPhone: '+36305551234',
      bodyText: 'Hi Bela, following up!',
      whatsappTemplateName: 'follow_up_v1',
      whatsappLanguage: 'en_US',
      templateParams: ['Bela', 'Opted-In Club'],
      cadenceId: 'cad_1',
      stepIndex: 0,
      fetchFn: fetchMock,
    });
    expect(sendRes.sent).toBe(true);
    expect(sendRes.whatsappMessageId).toBe('wamid.HBgLMzYzMDU1NTEyMzQ=');
    expect(mockDb.store.outreach_logs).toHaveLength(1);
    expect(mockDb.store.outreach_logs[0].deliveryStatus).toBe('sent');
  });

  it('processes inbound WhatsApp webhooks idempotently: updates receipts, routes replies to branch sequence, and honors STOP', async () => {
    const mockDb = buildInMemoryMongo();
    const leadId = new ObjectId();
    const cadenceObjId = new ObjectId();
    mockDb.store.cadences = [
      {
        _id: cadenceObjId,
        id: cadenceObjId.toString(),
        brand: 'cogmap',
        tenantId: 'default',
        name: 'Email then WhatsApp Branch',
        enabled: true,
        steps: [
          {
            id: 'step_wait_gate',
            nodeType: 'decision',
            channel: 'decision',
            waitDaysAfterPrevious: 2,
            onReplyStepId: 'step_reply_followup',
            onTimeoutStepId: 'stop',
          },
          {
            id: 'step_reply_followup',
            channel: 'whatsapp',
            deliveryMode: 'auto_send',
            waitDaysAfterPrevious: 0,
            reminderNote: 'Great to hear from you!',
          },
        ],
      },
    ];
    mockDb.store.leads = [
      {
        _id: leadId,
        tenantId: 'default',
        entity_name: 'Debrecen Youth FC',
        contacts: [{ name: 'Csaba', phone: '+36307778899' }],
        activeCadence: {
          cadenceId: cadenceObjId.toString(),
          currentStepIndex: 0,
          stepDueAt: '2026-12-03T10:00:00.000Z',
          enrolledAt: '2026-12-01T10:00:00.000Z',
          stateVersion: 1,
          status: 'active',
        },
      },
    ];
    mockDb.store.outreach_logs = [
      {
        whatsappMessageId: 'wamid.OUT_1',
        deliveryStatus: 'sent',
      },
    ];

    const metaWebhookPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: 'wamid.OUT_1', status: 'read' }],
                messages: [
                  {
                    id: 'wamid.IN_REPLY_1',
                    from: '36307778899',
                    text: { body: 'Sounds promising, send details here on WhatsApp!' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const events = extractEventsFromMetaPayload(metaWebhookPayload);
    expect(events).toHaveLength(2);

    const outcome = await processNormalizedWhatsAppEvents(mockDb as any, {
      brand: 'cogmap',
      tenantId: 'default',
      events,
      now: new Date('2026-12-01T12:00:00.000Z'),
    });
    expect(outcome.processedStatuses).toBe(1);
    expect(outcome.processedMessages).toBe(1);
    expect(outcome.sequencesUpdated).toBe(1);
    expect(mockDb.store.outreach_logs[0].deliveryStatus).toBe('read');

    // Lead's active sequence transitioned to step 1 ('step_reply_followup') with preferredReplyChannel = 'whatsapp'
    const updatedLead = mockDb.store.leads[0];
    expect(updatedLead.whatsappOptIn).toBe(true);
    expect(updatedLead.activeCadence.currentStepIndex).toBe(1);
    expect(updatedLead.activeCadence.preferredReplyChannel).toBe('whatsapp');

    // Replaying the exact same webhook events is deduplicated
    const replay = await processNormalizedWhatsAppEvents(mockDb as any, {
      brand: 'cogmap',
      tenantId: 'default',
      events,
      now: new Date('2026-12-01T12:01:00.000Z'),
    });
    expect(replay.duplicatesSkipped).toBe(2);
    expect(replay.sequencesUpdated).toBe(0);

    // Sending STOP opts out the lead and cancels activeCadence immediately
    const stopOutcome = await processNormalizedWhatsAppEvents(mockDb as any, {
      brand: 'cogmap',
      tenantId: 'default',
      events: [
        {
          kind: 'inbound_message',
          messageId: 'wamid.IN_STOP_2',
          fromPhone: '+36307778899',
          bodyText: 'STOP',
        },
      ],
      now: new Date('2026-12-01T12:05:00.000Z'),
    });
    expect(stopOutcome.processedMessages).toBe(1);
    expect(mockDb.store.leads[0].whatsappOptedOut).toBe(true);
    expect(mockDb.store.leads[0].activeCadence).toBeNull();
  });
});
