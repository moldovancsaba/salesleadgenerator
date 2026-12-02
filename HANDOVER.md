# HANDOVER — Sales Lead Generator (`v2.4.402`)

**Date:** 2026-12-02  
**Owner:** `moldovancsaba` (`moldovancsaba@gmail.com`)  
**Repository:** `https://github.com/moldovancsaba/salesleadgenerator`  
**Canonical Production URL:** `https://sales.haho.ai` (Legacy alias: `https://salesleadgenerator.vercel.app`)  
**Live Issue Status:** `roadmap.md` (repo root)

---

## 1. System Summary

Sales Lead Generator (Sales Haho) is a multi-tenant Next.js 16 App Router B2B sales workspace and execution platform operating across runtime-registered client workspaces (`cogmap`, `seyu`, `dvsc`, `racket-land`, `vegas`, `egm`, plus any workspace created in `/admin/clients`).

### Core Production Capabilities (`v2.4.402`)
- **Daily Execution (`/today/[brand]`):** Native outreach action queue, editable sequence Approval Drafts, manual `wa.me` tasks, personal unread Gmail summary tile, and connected **Asana** assigned open to-dos.
- **3-Pane Communication Center (`/inbox/[brand]`):** Strict per-user mailbox isolation (`From`/`To` participant MongoDB pushdown), paginated chronological Gmail sync, `sendAs` alias signatures, CRM Lead badges, and **Gmail Drafts + external Meeting-Assistant webhook drafts** (`POST /api/webhooks/meeting-assistant`) with deduplication and mandatory human review before Google dispatch.
- **Pipeline, Contacts & Accounts (`/sales/[brand]`, `/contacts/[brand]`, `/accounts/[brand]`):** Container-first Kanban drag-and-drop, bulk sequence enrollment, un-capped server-paginated Contacts directory, per-person landing-page consent tracking, and multi-CRM CSV/TSV Import/Export (Apollo, HubSpot, Salesforce, Pipedrive, Google Sheets).
- **Visual Sequences & Omnichannel Outreach (`/outreach/cadences/[brand]`, `/documents/[brand]`):** Connected visual sequence builder with Decision Gates (reply vs timeout branching), incomplete-branch activation guard, Document Library binary attachments (RFC 2046 `multipart/mixed` Gmail MIME + Resend), assigned-rep Google mailbox sequence sending, and **Meta WhatsApp Business Cloud / Twilio WhatsApp** opt-in messaging with signed inbound reply routing (`/api/webhooks/whatsapp`).
- **CRM & Workspace Integrations (`/salessettings/[client]/integrations`):** Google Calendar, Gmail, Google Contacts, Calendly, **Apollo.io** (`x-api-key` health/entitlements + search/import), **Pipedrive CRM** (`x-api-token` idempotent Org/Person/Deal/Activity sync wired to Kanban stage moves & outreach), and **WhatsApp Business**.
- **Autonomous Operations & Health (`/api/health`, `/api/admin/cron-status`, `vercel.json`):** 5 staggered hourly crons (`5`, `15`, `25`, `35`, `45 * * * *`) + 2 weekly Monday crons (`06:00`, `07:00 UTC`), all with `maxDuration = 300` and explicit `cron_heartbeats` + Gmail sync cursor staleness reporting in `/api/health`.

---

## 2. Dual-Level Elephant Goldfish Model (EGM)

1. **Level 1 — Development Governance (This Repository):**
   - **Rule 10 (Strict):** Coding sessions never perform manual lead research or content enrichment.
   - **Automated CI Gate (`.github/workflows/ci.yml`):** Every push to `main`/`dev`/`preview` and PR runs `diff -q AGENTS.md CLAUDE.md`, `npx tsc --noEmit`, `npm run lint -- --max-warnings=0`, `npm run audit:gds-style`, `npm run test:smoke`, `npx vitest run`, and `npm run vercel-build`.
   - **Client/Server Import Guard (`eslint.config.mjs`):** ESLint blocks client components from importing runtime values from Node/Mongo server-only modules.
2. **Level 2 — Operational Runtime (OpenClaw & `researchandenrich`):**
   - Authenticates exclusively with **per-brand scoped machine API keys** (`slg_...`, minted at `/admin/api-keys`) via `PUT /api/leads/[id]?brand=<brand>`, recording run intervals in `/api/admin/research-telemetry` and stamping `actorType: 'AGENT'` in `outcomelogs`. Full contract in `docs/egm_handover.md`.

---

## 3. Run, Verify & Deploy

```bash
npm ci
npx tsc --noEmit
npm run lint
npm run audit:gds-style
npm run test:smoke
npx vitest run
npm run test:integration
npm run vercel-build
```

Pushing to `main` deploys automatically to Vercel Production (`https://sales.haho.ai`).

---

## 4. Steady-State Maintenance & Owner Environment Checklist

### One-Time Production Environment Checklist (Vercel Settings)
- Confirm `CRON_SECRET`, `INTEGRATION_CREDENTIALS_ENCRYPTION_KEY`, `RESEND_API_KEY`, and `GOOGLE_OAUTH_*` are set (see `.env.example` for full inventory).
- Set `MEETING_ASSISTANT_WEBHOOK_SECRET` when enabling external meeting-assistant webhook push (`POST /api/webhooks/meeting-assistant`).
- Set `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_WALLET_PRIVATE_KEY` when ready to close `#345` (the sole remaining owner-credential backlog item).
- Point an external uptime monitor (e.g. BetterStack / UptimeRobot) at `GET https://sales.haho.ai/api/health` — it returns `"status": "degraded"` whenever DB latency exceeds 2s, any scheduled cron misses its window, or an active Gmail sync cursor goes stale (>2.5h).

### Routine Maintenance Cadence
- **Per Fix / Deliverable:** Ship as one atomic issue + commit on `main` passing the CI quality gate and updating docs/`roadmap.md` in the same commit.
- **Monthly 15-Minute Check:** Run `npm outdated` and `npm audit --omit=dev` (note: `passkit-generator@3.7.0` carries a known upstream transitive `joi@^17` advisory with no semver-forward release yet), inspect `/api/health` and `/api/admin/research-telemetry`, and review dead-letter webhooks if any.
