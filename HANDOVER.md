# HANDOVER — Sales Lead Generator (`v2.4.432`)

**Date:** 2026-12-18  
**Owner:** `moldovancsaba` (`moldovancsaba@gmail.com`)  
**Repository:** `https://github.com/moldovancsaba/salesleadgenerator`  
**Canonical Production URL:** `https://sales.haho.ai` (Legacy alias: `https://salesleadgenerator.vercel.app`)  
**Live Issue Status:** `roadmap.md` (repo root)

---

## 1. System Summary

Sales Lead Generator (Sales Haho) is a multi-tenant Next.js 16 App Router B2B sales workspace and execution platform operating across runtime-registered client workspaces (`sport-listing`, `seyu`, `dvsc`, `racket-land`, `vegas`, `egm`, plus any workspace created or slug-renamed in `/admin/clients` with instant auto-slug onboarding, non-destructive slug renaming that preserves `dbCollection` and cascades workspace records, automatic `company_settings`/`sso_user_access`/`prompts` provisioning, 1-tap built-in registry sync, and full user access & deletion lifecycle management in `/admin/users`).

### Core Production Capabilities (`v2.4.432`)
- **Daily Execution (`/today/[brand]`):** Native outreach action queue, editable sequence Approval Drafts, manual `wa.me` tasks, personal unread mailbox summary tile, and connected **Asana** assigned open to-dos.
- **3-Pane Communication Center (`/inbox/[brand]`):** Strict per-user mailbox isolation (`From`/`To` participant MongoDB pushdown), paginated chronological **Google / Gmail** and **Microsoft 365 / Outlook** sync, `sendAs` alias & custom Outlook signatures, CRM Lead badges, and **Gmail Drafts, Outlook Drafts, + external Meeting-Assistant webhook drafts** (`POST /api/webhooks/meeting-assistant`) with deduplication and mandatory human review before dispatch.
- **Pipeline, Contacts & Accounts (`/sales/[brand]`, `/contacts/[brand]`, `/accounts/[brand]`):** Container-first Kanban drag-and-drop, bulk sequence enrollment, un-capped server-paginated Contacts directory, per-person landing-page consent tracking, and multi-CRM CSV/TSV Import/Export (Apollo, HubSpot, Salesforce, Pipedrive, Google Sheets).
- **Visual Sequences & Omnichannel Outreach (`/outreach/cadences/[brand]`, `/documents/[brand]`):** Connected visual sequence builder with Decision Gates (reply vs timeout branching), incomplete-branch activation guard, Document Library binary attachments (RFC 2046 `multipart/mixed` Gmail MIME + Resend), assigned-rep Google mailbox sequence sending, and **Meta WhatsApp Business Cloud / Twilio WhatsApp** opt-in messaging with signed inbound reply routing (`/api/webhooks/whatsapp`).
- **CRM & Workspace Integrations (`/salessettings/[client]/integrations`):** Google Calendar, Gmail, Google Contacts, Calendly, **Apollo.io** (`x-api-key` health/entitlements + search/import), **Pipedrive CRM** (`x-api-token` idempotent Org/Person/Deal/Activity sync wired to Kanban stage moves & outreach), **WhatsApp Business**, and copy-ready **Meeting-Assistant Follow-Up Draft Webhook** endpoint URLs.
- **Autonomous Operations, Self-Alerting & Mobile Cockpit (`/admin/operations`, `/api/health`, `/api/admin/health-alert-tick`, `vercel.json`):** 6 staggered hourly crons (`5`, `15`, `25`, `35`, `45`, `55 * * * *`) + 2 weekly Monday crons (`06:00`, `07:00 UTC`), all with `maxDuration = 300`, explicit `cron_heartbeats` + Gmail sync cursor staleness checks, automatic Resend degradation/recovery alerts to `SSO_SUPER_ADMIN_EMAILS` with a 6-hour deduplication cooldown (`system_health_alerts`), and a mobile-first Super-Admin Operations Cockpit (`/admin/operations`) for 1-tap cron runs, test alerts, and live environment readiness inspection.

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
- `CRON_SECRET`, `INTEGRATION_CREDENTIALS_ENCRYPTION_KEY`, `RESEND_API_KEY`, `GOOGLE_OAUTH_*`, and `MEETING_ASSISTANT_WEBHOOK_SECRET` are provisioned in Vercel Production (live readiness badges visible on `/admin/operations`).
- Set `MICROSOFT_OAUTH_CLIENT_ID` and `MICROSOFT_OAUTH_CLIENT_SECRET` (plus optional `MICROSOFT_OAUTH_REDIRECT_URI=https://sales.haho.ai/api/integrations/oauth/callback`; defaults automatically from `APP_URL`) in Vercel Production from a Microsoft Entra ID (Azure AD) App Registration to activate live **"Connect with Microsoft"** buttons for Microsoft 365 / Outlook clients (`#388`). Until set, the UI displays an honest `"Microsoft OAuth Setup Required"` disabled state (Rule 7).
- Built-in hourly health & cron degradation email alerting (`/api/admin/health-alert-tick` at `55 * * * *`) automatically emails `SSO_SUPER_ADMIN_EMAILS` via Resend on degradation or recovery; an external uptime monitor against `GET https://sales.haho.ai/api/health` remains optional defense-in-depth.
- Set `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL`, and `GOOGLE_WALLET_PRIVATE_KEY` only if enabling native Android Google Wallet passes (`#345`; Apple Wallet `.pkpass` and universal SVG QR badges work without it).

### Routine Maintenance Cadence
- **Per Fix / Deliverable:** Ship as one atomic issue + commit on `main` passing the CI quality gate and updating docs/`roadmap.md` in the same commit.
- **Monthly 15-Minute Check:** Run `npm outdated` and `npm audit --omit=dev` (note: `passkit-generator@3.7.0` carries a known upstream transitive `joi@^17` advisory with no semver-forward release yet), inspect `/api/health` and `/api/admin/research-telemetry`, and review dead-letter webhooks if any.
