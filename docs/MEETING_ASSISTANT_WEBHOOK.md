# External Meeting-Assistant Draft Webhook & API Integration

## Overview

In addition to polling Gmail Drafts (`lib/gmail-drafts.ts`), Sales Haho accepts direct push webhooks and API writes from external meeting and inbox assistants at `POST /api/webhooks/meeting-assistant` (`lib/meeting-assistant-drafts.ts`).

---

## Authentication

Every request to `POST /api/webhooks/meeting-assistant` is fail-closed and requires either:
1. **HMAC-SHA256 Webhook Signature:** `X-Assistant-Signature: sha256=<hex>` (or `X-Webhook-Signature`) computed over the raw JSON request body using `MEETING_ASSISTANT_WEBHOOK_SECRET`, or
2. **Workspace Machine API Key:** `x-api-key: <key>` or `Authorization: Bearer <key>` authorized for the target `brand`.

---

## Payload Contract

```json
{
  "brand": "cogmap",
  "provider": "fyxer",
  "externalDraftId": "draft_ext_9812",
  "gmailDraftId": "r-8172638172",
  "threadId": "192f8a1b2c3d",
  "senderEmail": "rep@company.com",
  "to": ["prospect@club.example.com"],
  "cc": [],
  "subject": "Great speaking today — next steps",
  "bodyText": "Hi Alex,\n\nThanks for taking the time today...",
  "meetingTitle": "Discovery Call — Club Example"
}
```

---

## Attribution, Deduplication & Human-Approved Dispatch

1. **Sender Isolation:** Drafts are visible in `/inbox/[brand]` (`Gmail Drafts` stream and inline thread banner) strictly to the authenticated owner of `senderEmail` (or linked mailbox aliases).
2. **CRM Lead & Thread Matching:** External recipients are matched against workspace `leads` (`matchedLeadId`, `isCrmLead`) and existing `activityLog` conversation threads (`matchedThreadId`, `inReplyTo`).
3. **Deduplication Against Gmail Drafts:** When a meeting assistant writes a follow-up to **both** Gmail Drafts and `POST /api/webhooks/meeting-assistant`, `mergeExternalAndGmailDrafts` collapses them into a single Inbox draft item by matching `gmailDraftId`, `rfcMessageId`, or `(primaryRecipient, normalizedSubject)`.
4. **Approval Before Send:** Ingested drafts are never sent automatically; a rep reviews, optionally edits, and clicks **Send** in Inbox (`POST /api/inbox/[brand]/drafts`), dispatching through Google and marking both `gmail_draft_dispatches` and `external_assistant_drafts` (`status: 'sent'`) so each follow-up is recorded once.
