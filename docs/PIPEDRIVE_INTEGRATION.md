# Pipedrive CRM Integration Specification

## Overview

Sales Haho connects to Pipedrive CRM per workspace via **Sales Settings → Integrations → Pipedrive CRM** (`provider: 'pipedrive'`), authenticating with a workspace Pipedrive Personal API Token (`x-api-token`) verified live against `GET https://api.pipedrive.com/v1/users/me` before AES-256-GCM encrypted persistence.

---

## Field Ownership Contract

| Domain | Authoritative System | Synchronized Fields & Rules |
|---|---|---|
| **CRM Record Identifiers** | **Pipedrive** | `orgId` (`/v1/organizations`), `personId` (`/v1/persons`), `dealId` (`/v1/deals`), `companyDomain`, and `syncedActivityMap[eventKey]` (`/v1/activities`). Stored on `lead.pipedriveSync`. |
| **Organization Firmographics** | **Sales Haho → Pipedrive** | `entity_name` → Organization `name`; `[address, cityName, country]` → Organization `address`. Exact-match search (`/v1/organizations/search?exact_match=true`) runs before creation to avoid duplicate organizations. |
| **Primary Contact** | **Sales Haho → Pipedrive** | `contacts[0].name`, `contacts[0].email` (`work`), and `contacts[0].phone` (`work`) linked to `org_id`. Matched by email/name (`/v1/persons/search`) before creation. |
| **Deal Status & Value** | **Sales Haho → Pipedrive** | `kanbanColumn` maps to Pipedrive Deal `status` (`WON` → `'won'`, `LOST` → `'lost'`, all active pipeline stages → `'open'`); deal value resolves from `deals[0].value`, `ticketSizeEstimate.expected`, or `estimated_annual_revenue_usd` with workspace `currency`. |
| **Outreach Activities & Replies** | **Sales Haho → Pipedrive** | Due sequence tasks, manual follow-ups, approved email drafts, and inbound customer replies create or update Pipedrive Activities (`call`, `email`, `task`) with `due_date`, `subject`, `note`, and `done` (`0` or `1`). |

---

## Idempotency & Replay Safety

Every synchronized outreach touch or reply carries a deterministic `eventKey`:
- Sequence step due / completed: `cadence:<cadenceId>:step:<stepIndex>`
- Scheduled follow-up: `followup:<YYYY-MM-DD>`
- Approved draft dispatch: `approve:<leadId>:<cadenceId>:<stepIndex>`
- Inbound customer reply: `reply:<eventKey>`

`syncLeadWithPipedrive` (`lib/pipedrive-sync.ts`) checks `lead.pipedriveSync.syncedActivityMap[eventKey]` before calling Pipedrive:
- **First execution:** Calls `POST /v1/activities` and records `syncedActivityMap[eventKey] = activity.id`.
- **Replay or completion update:** Calls `PUT /v1/activities/{existingId}` (for example flipping `done: 0` → `done: 1` when a rep completes the step or a customer replies), guaranteeing **at most one Pipedrive activity per event**.

---

## Failure Visibility & Retry

Pipedrive synchronization never blocks local Sales Haho writes. If Pipedrive is unreachable, rate-limited, or rejects a token:
1. `lead.pipedriveSync.status` is set to `'failed'` with `lastError` and `pendingRetryPayload` preserved.
2. **Lead Detail (`app/detail.tsx`)** displays a **Pipedrive Sync Failed** badge, the exact error message, and a 1-click **Retry Pipedrive Sync** button (`POST /api/leads/[id]/pipedrive-sync`).
3. Workspace admins can also trigger batch synchronization across active pipeline leads via **Sales Settings → Integrations → Sync Pipeline to Pipedrive** (`POST /api/integrations/pipedrive/sync`).
