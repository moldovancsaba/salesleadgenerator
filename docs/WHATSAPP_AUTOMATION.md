# Automated WhatsApp Sequence Channel & Webhook Routing

## Overview

Sales Haho supports two WhatsApp execution modes on sequence steps (`channel: 'whatsapp'`):
1. **Manual `wa.me` Draft Task (`deliveryMode: 'manual_wame'`, default):** Queues a pre-filled `wa.me` task on Today and Lead Detail with zero external API credentials required.
2. **Automated WhatsApp Business API (`deliveryMode: 'auto_send'`):** Dispatches messages programmatically via **Meta WhatsApp Business Cloud API (Graph v21.0)** or **Twilio WhatsApp API** (`lib/whatsapp-automation.ts`), configured per workspace in **Sales Settings → Integrations → WhatsApp Business**.

---

## Eligibility & Anti-Spam Safety Gates

Before any automated WhatsApp sequence step is sent (`checkWhatsAppSendEligibility`), all four checks must pass:
1. **Valid E.164 Phone:** Recipient contact phone or organization phone normalizes to `+E164`.
2. **Opt-Out Shield:** Lead has not sent `STOP` / `UNSUBSCRIBE` (`whatsappOptedOut !== true`) and primary email is not in `suppression_list`.
3. **Explicit Opt-In or Active 24h Window:** Lead either carries an affirmative marketing/WhatsApp opt-in (`leadHasMarketingPromoOptIn` / `whatsappOptIn === true`) or sent an inbound WhatsApp message within the last 24 hours (`lastInboundWhatsAppAt`). Cold leads without opt-in automatically downgrade to a safe manual `wa.me` task instead of sending unsolicited automated WhatsApp messages.
4. **Meta Template Requirement:** Outside an active 24-hour customer reply window, Meta Cloud API requires an approved `whatsappTemplateName` (and `whatsappLanguage`, e.g. `en_US`).

---

## Signed Webhook Receiver (`/api/webhooks/whatsapp`)

- **Handshake (`GET /api/webhooks/whatsapp?brand=<brand>`):** Verifies `hub.mode=subscribe` and `hub.verify_token` against `WHATSAPP_WEBHOOK_VERIFY_TOKEN` or the workspace's encrypted `webhookVerifyToken`, echoing raw `hub.challenge`.
- **Meta Cloud Events (`POST`, `application/json`):** Verifies `X-Hub-Signature-256` (`sha256=<hex>`) over raw request bytes with `crypto.timingSafeEqual`.
- **Twilio Events (`POST`, `application/x-www-form-urlencoded`):** Verifies `X-Twilio-Signature` (Base64 HMAC-SHA1 over full URL + sorted form parameters) with `crypto.timingSafeEqual`.
- **Idempotency & Sequence Routing:** Deduplicates provider message/status IDs in `whatsapp_webhook_events`, updates `outreach_logs` delivery states (`sent`, `delivered`, `read`, `failed`), honors `STOP` opt-outs immediately, logs inbound replies in `activityLog`, opens the 24-hour conversational window, and invokes `applyInboundReplyToLeadSequence` (`replyChannel: 'whatsapp'`) to branch or stop active sequences and continue on WhatsApp.
