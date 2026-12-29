# Stack and Dependencies — Sales Lead Generator

**Version:** 2.4.330

---

## Runtime

| Component | Version | Role |
|-----------|---------|------|
| Node.js | 24.x on Vercel | Runtime |
| Next.js | ^16.3.6 (was 15.5.21) | App framework and API routes — bumped in 2.4.26 and 2.4.296, see Dependency Audit below. Convention file is `proxy.ts` (was `middleware.ts` pre-16). `dev`/`build`/`vercel-build` npm scripts are pinned to `--webpack` (see Tooling table). |
| React | ^19.2.8 (was 18.3.0) | UI runtime — bumped in 2.4.25, see Dependency Audit below |
| TypeScript | ^6.0.3 | Type safety (bumped from 5.x in 2.4.24 — see Dependency Audit below) |

---

## Frontend

| Component | Version | Status | Role |
|-----------|---------|--------|------|
| Mantine (`@mantine/core`, `hooks`, `modals`, `notifications`) | 9.4.2 (was 7.17.8) | Active | Component library — bumped in 2.4.27, see Dependency Audit below |
| @tabler/icons-react | 3.45.0 | Active | Icons |
| @sovereignsquad/gds-admin, gds-core, gds-theme | ^6.8.0 (was 6.5.0) | Active | Private/scoped design-system components/theme published on npmjs — required for all UI/UX work per project policy. Provides `StatusBadge`, `LabelTag`, `CountBadge`, `MeaningBadge`, `SemanticButton`, `InlineAlert`, `BannerNotice`, and CSS token system (`--gds-border-card`, `--gds-bg-card`, `--gds-text-primary`). |
| @dnd-kit/core, sortable, utilities | ^6.3.1, ^10.0.0, ^3.2.2 | Active | Direct dependencies backing Kanban board drag-and-drop operations. |
| @mantine/dates | ^9.4.2 | Active | Date inputs in follow-up reminders and scheduling filters. |
| dayjs | ^1.11.21 | Active | Date formatting and manipulation peer dependency for Mantine dates. |
| driver.js | ^1.8.0 | Active | Onboarding tour spotlight walkthrough (`app/lib/tour/`). |
| jose | ^6.2.4 | Active | SSO integration: ID token JWT signature verification against DoneIsBetter SSO's live JWKS endpoint. |

There is no Framer Motion or Sonner dependency in this project — both were previously listed here in error; verified against `package.json`, neither package appears anywhere in it.

---

## Backend

| Component | Version | Status | Role |
|-----------|---------|--------|------|
| Mongoose | ^9.8.0 (was 8.24.1) | Ops-scripts only | Used only as a connection helper in standalone maintenance scripts. |
| mongodb driver | **direct dependency, `^6.20.0`** | Active | Raw `MongoClient` used in `lib/mongodb.ts` and every API route handler. zlib network compression since 2.4.477 (#421; built into the driver, no extra package). |
| MongoDB | Atlas hosted: cluster `sales`, Free tier, AWS Frankfurt (eu-central-1) | Active | Persistence. Free tier limits and how the app stays inside them: `docs/ARCHITECTURE.md` → Database use. |
| server-only | ^0.0.1 | Active | Server-side boundary guard ensuring database and secret handling code is never imported into Client Components. |
| dotenv | ^17.4.2 | Scripts-only | Used in `scripts/*.js` and `scripts/*.mjs`; not used in app code |
| Node `dns` (built-in) | Node runtime version | Active (2.4.50) | `lib/email-verification.ts`'s MX/A-record deliverability check (`dns.promises.Resolver`). |
| resend | ^6.18.1 | Active | Inbound-email provider SDK — verifies the `email.received` webhook's signature and fetches email bodies. |
| @react-pdf/renderer | ^4.9.0 | Active | Deals: Quote generation (`lib/quote-pdf.tsx`) rendering PDF buffers server-side. |
| @vercel/blob | ^2.8.0 | Active | Deals: Quote generation (`lib/blob-storage.ts`) private blob storage. |

---

## Tooling

| Component | Version | Status | Role |
|-----------|---------|--------|------|
| ESLint | ^9.39.5 | Active | Flat config (`eslint.config.mjs`). |
| eslint-config-next | ^16.3.6 (was 15.5.13) | Active | Next.js's recommended ESLint ruleset. |
| Vitest | ^4.1.11 | Active | Unit tests (`tests/lib/*.test.ts`, `vitest.config.ts`). |
| @vitest/coverage-v8 | ^4.1.11 | Active | Vitest test coverage reporting. |
| tsx | ^4.7.0 | Active | Runs smoke tests and database migration scripts. |
| @sovereignsquad/gds-compliance | ^6.8.0 | Active, clean | `npm run audit:gds-style` (GDS design-system compliance check). |
| @sovereignsquad/gds-eslint-config | ^6.8.0 | Active | GDS shared ESLint configuration. |
| mongodb-memory-server | ^11.2.0 | Active | Real in-process MongoDB for integration tests. |

---

## Hosting and Delivery

| Component | Notes |
|-----------|-------|
| Vercel | Production hosting, preview deployments. Functions run in fra1 (Frankfurt, next to the database) since 2.4.477 (#422); iad1 before. |
| Vercel Cron Jobs | **New in 2.4.41** (`vercel.json`, root of repo) — a weekly `GET /api/admin/forecast-snapshot` (Mondays 06:00 UTC), authorized via Vercel's automatic `Authorization: Bearer $CRON_SECRET` header against a new `CRON_SECRET` env var (`lib/api-auth.ts`'s `requireCronOrApiKey`/`isCronRequest`). Not used anywhere else in this repo prior to this — a genuinely new mechanism, not an extension of an existing scheduler, since a forecast snapshot is a deterministic aggregation with no LLM reasoning and belongs with the app's own hosting platform rather than OpenClaw (see below). **Requires `CRON_SECRET` to be set in the Vercel project's environment variables, or no scheduled run can ever succeed**: Vercel Cron sends only `Authorization: Bearer $CRON_SECRET` and cannot be configured to send `x-api-key`, so with the variable unset every scheduled invocation falls through to `requireApiKey()` and is rejected with 401. The `x-api-key` path is only for manual `POST` triggers. An earlier version of this row wrongly described that as a working "fallback"; issue #224 (2026-09-26) found every scheduled cron in production had been returning 401 for exactly this reason. Since 2.4.219 a rejected request that carries Vercel's `x-vercel-cron-schedule` header logs a `[api-auth] Vercel Cron invocation rejected` error line naming the cause. **2.4.56, issue #82** added a second weekly cron, `GET /api/admin/ticket-size-recalc` (Mondays 07:00 UTC, deliberately offset an hour from the forecast snapshot to avoid overlapping load) — same `requireCronOrApiKey` auth, reuses issue #81's `backfillTicketSizeCollection()` with `apply: true` for every brand, so a lead's `ticketSizeEstimate` never silently goes stale even if it's never individually re-saved. **Issue #124/#151** added a third, daily cron, `GET /api/admin/cadence-tick` (`0 8 * * *`, every day 08:00 UTC) — same `requireCronOrApiKey` auth, drives every enrolled lead through its sales cadence (see `docs/ARCHITECTURE.md`'s Cadences section). **Issue #201** added a fourth, daily cron, `GET /api/admin/automation-tick` (`0 9 * * *`) — evaluates `stale_no_activity` automation rules. **Issue #212** added a fifth, hourly cron, `GET /api/admin/reports-tick` (`0 * * * *`) — the finest-grained entry so far, needed to serve daily/weekly/monthly scheduled report delivery without a second scheduling mechanism; same `requireCronOrApiKey` auth as every other entry. **Issue #216** added a sixth, hourly cron, `GET /api/integrations/gmail/sync` (`0 * * * *`) — polls each brand's single connected Gmail inbox (via issue #217's connection hub) for messages from/to a known lead contact. Hourly was chosen over the issue's own suggested 15–30 minutes: this repo has no way to verify this project's real Vercel plan's minimum cron interval from this sandbox, and hourly is the finest granularity already proven to work here (issue #212's own `reports-tick` entry, shipped earlier) — a disclosed, reasoned simplification, not the issue's literal suggestion. **Issue #219** added a seventh, hourly cron, `GET /api/admin/webhook-delivery-tick` (`0 * * * *`) — the outbound-webhook delivery worker. Seven cron entries total in `vercel.json` as of this writing. |
| MongoDB Atlas | Managed database cluster |
| PWA | Web app manifest, standalone mode, minimal shell-only service worker (`public/sw.js`), CSS + JS zoom lock (`app/globals.css`, `app/components/PwaSetup.tsx`) — see `docs/ARCHITECTURE.md`'s "PWA and Zoom Lock" section |

---

## Agent and Scheduling

| Component | Role |
|-----------|------|
| OpenClaw agent | Research, enrichment, and kanban feedback learning — writes leads into this app's collections via its public API. Runs as its own separate app; its own runtime config (formerly this repo's `agent-runtime/` directory, removed in 2.4.63, issue #99) now lives entirely in that app, not here. |
| OpenClaw cron | Scheduled discovery and enrichment runs, triggered from the separate OpenClaw app above |
| Vercel Cron Jobs | Three scheduled jobs, none an agent/LLM task — deterministic aggregation/automation only: weekly forecast-snapshot capture (2.4.41), weekly ticket-size recalc (2.4.56), and the daily sales-cadence tick (issue #124/#151); see "Hosting and Delivery" above and `docs/ARCHITECTURE.md`'s "Forecast snapshot history" and Cadences sections |

---

## Auth and Middleware

| Component | Behavior | Evidence |
|-----------|----------|----------|
| CORS/security headers | Applied in `proxy.ts` (was `middleware.ts` pre-Next.js-16 — renamed in 2.4.26, Next 16's mandatory convention-file rename; content and behavior unchanged, only the exported function renamed `middleware` → `proxy`) for `/api/*` | `proxy.ts` |
| API key auth | `requireApiKey` in `lib/api-auth.ts` guards write/admin routes | `lib/api-auth.ts` |
| API key fail-open | If `SLG_API_KEY` is unset entirely, all requests are allowed through (documented, intentional trade-off for local/dev use) | `lib/api-auth.ts` |
| Read access | Public for listings and health | Route handlers |

**Note:** as of 2.2.0, when `SLG_API_KEY` *is* set, a request must send the exact matching `x-api-key` header — a missing header is rejected (401) identically to a wrong one. Earlier versions incorrectly allowed a missing header through even when a key was configured; this was fixed as a security patch.

**Two more env vars, both optional with a code default, missing from this doc until this audit pass:**
- `SLG_API_BASE` — overrides the base URL a standalone ops script (`scripts/taxonomy-sportcode-backfill.ts`) hits when it calls this app's own `GET`/`PUT /api/leads` over HTTPS rather than touching MongoDB directly. Defaults to `https://sales.haho.ai` if unset.
- `CONTACT_STALENESS_THRESHOLD_DAYS` — days before a contact is flagged stale in `lib/contact-freshness.ts`. Has a code default (see `README.md`'s env-var table, the canonical index for all env vars this app reads).

**SSO integration (2.4.71, issue #102, phase 1 — see `docs/ARCHITECTURE.md`'s "SSO Integration" section for the full writeup):** new env vars. **Still unset in Vercel production** as of this writing — real credentials exist (obtained 2026-07-26; see below) but setting them in Vercel requires manual dashboard access this session doesn't have, so production SSO login remains unconfigured (external client registration required in the first place — no self-service; email `sso@doneisbetter.com`):

| Env var | Purpose |
|---------|---------|
| `SSO_CLIENT_ID` | OAuth client ID, issued by DoneIsBetter SSO on manual approval |
| `SSO_CLIENT_SECRET` | OAuth client secret — backend-only, never exposed to the browser |
| `SSO_REDIRECT_URI` | Must exactly match (protocol + path) a URI registered with DoneIsBetter SSO. Real client registered 2026-07-26 with two redirect URIs (`/auth/callback` and `/api/oauth/callback`) — this app's actual callback route is `app/api/oauth/callback/route.ts`, so `SSO_REDIRECT_URI=https://sales.haho.ai/api/oauth/callback` |
| `SSO_BASE_URL` | Optional — defaults to `https://sso.doneisbetter.com` if unset |

`lib/sso.ts`'s `isSsoConfigured()` reports whether all three required vars are set; `/api/auth/login` returns `503` rather than crashing when they aren't. No existing page's access behavior changes as part of phase 1 — see the ARCHITECTURE.md section for the open scope questions blocking phase 2.

**Per-organization access control (2.4.73, issue #103, phase 2 — see `docs/ARCHITECTURE.md`'s "Per-Organization Access Control" section for the full writeup):** one more env var, and this one is load-bearing for the whole app, not just SSO login:

| Env var | Purpose |
|---------|---------|
| `SSO_SUPER_ADMIN_EMAILS` | Comma-separated list of emails (case-insensitive) with unconditional access to every brand and to `/admin/users`. **Must include the owner's email** (`moldovancsaba@gmail.com`) — every brand page now requires login, and only a super admin can grant anyone (including the owner) per-brand access via `/admin/users`. If this var is unset or wrong when phase 2 deploys, **nobody can access anything**, including the person who'd otherwise fix it — there is no other way to bootstrap the first grant. |

Real credentials (`SSO_CLIENT_ID`/`SSO_CLIENT_SECRET`) obtained 2026-07-26 and stored only in this sandbox's gitignored `.env.local` (confirmed still present there as of this 2026-07-27 audit) — **set locally, but not in Vercel**; setting all five vars (`SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_REDIRECT_URI`, `SSO_BASE_URL`, `SSO_SUPER_ADMIN_EMAILS`) in Vercel's Project → Environment Variables is a manual step for whoever has dashboard access — this session has no Vercel API/CLI credentials to do it programmatically (confirmed: `vercel whoami` requires an interactive browser login this headless environment can't complete).

**Inbound email webhook (2.4.143, issue #141 — see `docs/ARCHITECTURE.md`'s "Inbound email webhook" section for the full writeup):** two more env vars, neither set anywhere yet — this is the first sub-issue of #138's sales-support plan that requires real infra the owner has to provision, not just code:

| Env var | Purpose |
|---------|---------|
| `RESEND_API_KEY` | Resend account API key — authenticates the follow-up "fetch full email content" call (`resend.emails.receiving.get()`); obtained from a Resend account the owner needs to create |
| `RESEND_WEBHOOK_SECRET` | The signing secret Resend shows on a webhook's own details page after it's created in their dashboard — verifies every inbound POST actually came from Resend (`resend.webhooks.verify()`) |

`lib/resend-webhook.ts`'s `isResendConfigured()` reports whether both are set; `POST /api/webhooks/inbound-email` returns `503` (fails closed, confirmed live against a local dev server with both vars unset) rather than crashing or silently accepting unverifiable requests when they aren't.

**Status as of 2026-07-31**: the owner's real Resend account already had `haho.ai` added and verified for sending (predates this feature). Real, verified live findings from this account (via its own API, not assumed):
- `haho.ai` already carries live Google Workspace MX records (confirmed via a public DNS lookup) — real company email is in active use on this domain. Resend's own receiving docs confirm MX is domain-wide, not scoped to one address (`you will receive emails for any address at that domain`).
- **Superseded same-day**: `receiving` was initially enabled on the root `haho.ai` domain itself (the owner had first confirmed proceeding on the root domain, understanding the tradeoff), then reverted (`capabilities.receiving: disabled`) once a better option was found — Google Workspace's own "Default routing" admin feature supports genuine dual delivery, scoped to one specific address, with "Add more recipients" to also deliver a copy externally (verified against Google's own Workspace support docs, not assumed). This means the dedicated inbound address never needed to live on the root domain at all.
- **Current setup**: a new Resend domain, `leads.haho.ai`, added and its `receiving` capability enabled — completely independent of `haho.ai`'s own MX records (a subdomain's MX is unrelated to its parent domain's), zero effect on existing Google Workspace mail. Required DNS record, not yet added: `MX leads.haho.ai -> inbound-smtp.us-east-1.amazonaws.com` (priority `10`).
- A webhook was created (`POST /webhooks`) for `email.received`, pointed at `https://sales.haho.ai/api/webhooks/inbound-email`, and its signing secret captured — this is account-wide (not domain-scoped), so it needs no changes for the domain switch above.
- Both real credentials (`RESEND_API_KEY`, the webhook's `RESEND_WEBHOOK_SECRET`) are stored only in this sandbox's gitignored `.env.local` — **not set in Vercel**. A locally-signed test request against the real production secret was verified end-to-end (passed signature verification, failed only on this sandbox's separately-documented "no reachable MongoDB" limitation) — confirming the credential itself is live and correct.
- **Intended full setup**: rather than reps directly BCCing `cogmap@leads.haho.ai`/`seyu@leads.haho.ai` per outreach, the owner wants a Google Workspace "Default routing" rule on an already-existing real Google Workspace address to automatically deliver a copy of every message to the matching `@leads.haho.ai` address — mail keeps arriving in Gmail exactly as it does today, a copy also flows into this system with zero per-message effort from the rep. Which existing address(es) this applies to is still pending owner input.

**What remains, and what only the owner (or whoever holds DNS/Google Workspace Admin access) can do — this session has no access to either:**
1. Add the `leads.haho.ai` DNS record above wherever `haho.ai`'s DNS is managed.
2. Set `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET` in Vercel's Project → Environment Variables.
3. In Google Workspace Admin console (Apps → Google Workspace → Gmail → Routing → Add Rule → Inbound, scoped to a single recipient address), add a rule that delivers a copy of mail sent to the chosen real address to the matching `@leads.haho.ai` address (`cogmap@leads.haho.ai` for CogMap outreach, `seyu@leads.haho.ai` for Seyu) — "Modify message" → "Add more recipients".

Until both are done, this remains fully built and tested code with real Resend-side configuration in place, but no live trigger yet.

**Reply matching + contact-enrichment suggestions (2.4.165, issue #142 — see `docs/ARCHITECTURE.md`'s own section) builds directly on top of this webhook and needs no additional infra of its own** — once the two items above are done, a real inbound reply exercises #142's matching/suggestion code for the first time along with #141's own logging path, with nothing further to provision.

**Outbound (sending) side, issue #150 — `lib/outreach-send.ts`'s `sendAutomatedEmail()`.** Distinct from the inbound webhook above: only needs `RESEND_API_KEY` (not `RESEND_WEBHOOK_SECRET`, which is inbound-signature-only), plus one optional, sensible-default env var and one optional per-brand config field for the sender identity:

| Setting | Purpose | Default if unset |
|---------|---------|---------|
| `RESEND_OUTBOUND_DOMAIN` (env var) | Domain used to build a brand's from-address as `<brand>@<domain>` | `haho.ai` |
| A brand's own `fromEmail` field (`app/lib/brand.ts`'s `BrandConfig`, set via the `brands` Mongo collection) | Pins the exact from-address for one brand, overriding the domain default | none — falls through to the domain default |

**Issue #195**: the per-brand override used to be a `RESEND_FROM_<BRAND>` env var (e.g. `RESEND_FROM_COGMAP`), requiring a Vercel dashboard edit + redeploy per brand. It's now the brand's own `fromEmail` field on its `brands` collection document — set once when the brand is created (or edited afterward) with no env var or deploy involved, consistent with the rest of the brand-registry migration (see `docs/ARCHITECTURE.md`'s "Brand config becomes Mongo-backed" section). Any environment still carrying an old `RESEND_FROM_<BRAND>` var from before this change is now dead configuration — safe to remove, no longer read anywhere.

**Disclosed, not assumed**: `haho.ai` (the root domain) is the domain `docs/STACK_AND_DEPENDENCIES.md`'s own "Status as of 2026-07-31" note above confirms is sending-verified on the real Resend account — but the exact per-brand local part this module defaults to (`cogmap@haho.ai`, `seyu@haho.ai`, `dvsc@haho.ai`) has not itself been verified live against that account from this sandbox. Before #151's scheduler can trigger a real send, whoever holds Resend dashboard access should confirm each brand's from-address is actually deliverable (or set that brand's `fromEmail` to a confirmed one) — same "fully built, real infra in place, no live trigger confirmed yet" posture as the inbound side above.

---

## Outbound Requests / SSRF Guard (2.4.52, issue #69)

`lib/tech-stack-scan.ts`'s `scanTechStack()` is **the first code path in this repo that makes a server-side HTTP request to an arbitrary, externally-supplied host** — every other outbound call is either client-side (hitting this app's own `/api/*` routes) or to a fixed, trusted host (MongoDB Atlas, Vercel). It fetches a lead's own `url` field (a company homepage) and pattern-matches the HTML against a small CMS/analytics/framework signature table, writing `techSignals`/`techSignalsScannedAt`/`techSignalsScanStatus` back onto the lead. Because the target host is attacker-influenced (anyone who can create/edit a lead controls `url`), the guard chain below is load-bearing, not incidental:

| Guard | Behavior |
|-------|----------|
| Scheme allowlist | Only `http:`/`https:` accepted; anything else (`file:`, `ftp:`, etc.) → `invalid_url` before any network access |
| DNS resolution + private/reserved IP rejection | Own `dns.lookup`-based resolution, then reject RFC1918, loopback, link-local (including the `169.254.169.254` cloud metadata address), CGNAT, documentation ranges, multicast/reserved, and the IPv6 equivalents (`::1`, ULA `fc00::/7`, link-local `fe80::/10`, IPv4-mapped) → `blocked`, before any fetch is attempted |
| Connect via the validated IP | Node's `http`/`https` `.request()` `lookup` option is overridden to return the pre-validated IP directly — the `Host` header/TLS SNI still use the original hostname, but the TCP connection never re-resolves DNS, closing the DNS-rebinding gap between the check and the connect |
| Redirect cap | 3 redirects max, **every hop re-run through the full scheme + DNS + private-IP check from scratch** — a redirect to a private IP is `blocked` just like a direct request would be |
| Response body cap | 512 KB, enforced by streaming and aborting the connection, not by downloading the full body and truncating after the fact |
| Total timeout | 5000ms, enforced by the module itself (`Promise.race`) independent of the underlying request's own timeout — a guard against the request layer failing to time out on its own |

Never throws: every failure mode (`blocked`/`timeout`/`invalid_url`/`non_html`/`error`) resolves to a `TechScanResult`, so a scan issue can never propagate as an unhandled rejection to its caller. Runs fire-and-forget (`void scanLeadTechStackAsync(...)`) strictly after `POST /api/leads`'s `insertOne` and response are already built, and on-demand via the `RESCAN_TECH` PATCH action — gated by the same `requireApiKey` check the whole `PATCH /api/leads` endpoint already requires, and scoped to the lead's own stored `url` only (never a URL from the request payload), per the issue's explicit "not exposed as a public endpoint accepting arbitrary URLs" requirement. No new npm dependency — `http`/`https`/`dns`/`net` are all Node built-ins.

---

## Dependency Audit (2.4.22, updated 2.4.28 — "deliver the rest" migration complete; re-verified 2026-07-25)

`npm outdated` confirms every installed package satisfies its own declared semver range (no drift). Sequenced migration in progress ("deliver the rest," follow-on to 2.4.22's housecleaning pass) — real dependency constraints discovered via verification, not assumed:

| Package | Current | Target | Status |
|---------|---------|--------|--------|
| typescript | **6.0.3** (was 5.9.3) | 7.0.2 | **Bumped to 6 in 2.4.24. 7 remains blocked, re-verified 2026-07-25.** `typescript-eslint@8.65.0`'s own published `peerDependencies` (`npm view typescript-eslint@8.65.0 peerDependencies`) explicitly caps `typescript: '>=4.8.4 <6.1.0'`. **Correction to this table's prior citation**: issue #10940 is not about TS 7.x support at all (it's an unrelated proposal about the experimental `tsgo`/native-Go compiler for faster typed linting, confirmed via the issue itself). The real, on-point tracking issue is typescript-eslint/typescript-eslint#12518 ("TypeScript 7.0.2 Support"), filed 2026-07-08 (the day TS 7.0 GA'd) and **closed as not planned** — no committed timeline for TS 7 support exists upstream as of this re-check. Revisit only if that issue (or a successor) reopens or a new typescript-eslint major ships. |
| eslint | **9.39.5** (attempted 10.7.0 in 2.4.26, reverted; attempted 10.8.0 again 2026-07-25, reverted) | 10.8.0 | **The 2.4.26 blocker is now confirmed fixed upstream**: `typescript-eslint@8.65.0` (and `@typescript-eslint/parser@8.65.0`) now declare `peerDependencies.eslint: '^8.57.0 \|\| ^9.0.0 \|\| ^10.0.0'` (verified via `npm view`), and `eslint-config-next@16.2.11` itself only requires `eslint: '>=9.0.0'` — the old `scopeManager.addGlobals is not a function` crash (typescript-eslint issues #11829/#11830) no longer reproduces. **A new, different blocker was found instead** on re-attempting the bump 2026-07-25: `npm run lint` now crashes inside `eslint-plugin-react@7.37.5` (the version `eslint-config-next@16.2.11` pins via its own `eslint-plugin-react: ^7.37.0` dependency, and confirmed via `npm view eslint-plugin-react@latest` to be the newest version published — no newer release exists yet) — `TypeError: contextOrFilename.getFilename is not a function` while linting `app/admin/page.tsx`, because ESLint 10 changed/removed the legacy `context.getFilename()` API this plugin version still calls. `eslint-plugin-react@7.37.5`'s own `peerDependencies` still cap at `eslint: '... \|\| ^9.7'` — it has not shipped ESLint 10 support. Reverted to 9.39.5; full gate re-verified clean at that version (`tsc`/`lint`/`vitest` 334/334/smoke 5/5). Revisit once `eslint-plugin-react` (pulled in transitively via `eslint-config-next`) ships an ESLint-10-compatible release. |
| react, react-dom | **19.2.8** (was 18.3.1) | — | **Bumped in 2.4.25.** All direct dependencies verified peer-compatible before bumping (`npm view <pkg> peerDependencies` for `@mantine/core@7.17.8`: `^18.x \|\| ^19.x`; `@dnd-kit/*`, `@tabler/icons-react`: open lower bounds; `@sovereignsquad/gds-theme` — the only GDS package declaring peers — explicitly supports `react: ^18.2.0 \|\| ^19.0.0`). `tsc`/`eslint`/`vitest`/smoke/build all clean; real-browser check (Playwright against the pre-installed Chromium) on the kanban board, outreach templates page, and landing page found no React-specific console errors (no hydration warnings, no ref/prop-type issues) — only the expected `503`s from this sandbox's missing `MONGODB_URI`, unrelated to this bump. |
| @types/react, @types/react-dom | **19.2.17 / 19.2.3** (was 18.3.x) | — | **Bumped alongside `react`/`react-dom` in 2.4.25** — kept in lockstep so the type definitions match the installed runtime. |
| @mantine/core, hooks, modals, notifications | **9.4.2** (was 7.17.8) | — | **Bumped directly 7→9 in 2.4.27** (single jump — real research found the 7→8 leg changes only `@mantine/dates`/`@mantine/carousel`/`@mantine/code-highlight`/`Portal`/`Switch`/`Popover`/`Menu.Item` defaults, none of which this codebase uses; the 8→9 leg was already confirmed inapplicable). `@sovereignsquad/gds-theme`'s peers (`^7.9.0 \|\| ^8.3.0 \|\| ^9.0.0`), Mantine 9's own React peer (`^18.x \|\| ^19.x`, satisfied by the installed 19.2.8), and `postcss-preset-mantine`/`postcss-simple-vars`'s generic (non-Mantine-versioned) PostCSS peers were all verified compatible before bumping. `showNotification` (the only direct `@mantine/notifications` API this app calls, in `app/detail.tsx`) confirmed still exported in 9.4.2. Full gate clean; real-browser check across 6 pages found zero Mantine/React console errors. |
| next | **16.3.6** (was 15.5.21) | — | **Bumped to 16.2.11 in 2.4.26, then to 16.3.0 in 2.4.178 (issue #179), then to 16.3.6 in 2.4.208 (issue #211, incidental — see below).** `middleware.ts` renamed to `proxy.ts` (mandatory convention-file rename, content unchanged). `dev`/`build`/`vercel-build` pinned to `--webpack` after finding two distinct, confirmed Turbopack-specific bugs in the 16.2.11 release: a production-build page-collection failure on `/api/admin/data-hygiene`, and a dev-mode rendering crash on the kanban board (`/sales/[brand]`) — both resolved cleanly under webpack, neither reproducible there (still the case at 16.3.6). **16.3.0 resolves the `postcss`/`sharp` CVEs documented below**; **16.3.6 resolves two further critical CVEs found 2026-09-25 (see below)** — confirmed via `npm ls postcss`/`npm ls sharp` post-bump (no longer flagged) and `npm audit` (both findings gone each time). Full gate clean at 16.3.6: `tsc`/`eslint`/`vitest` (1080/1080)/`test:integration` (442/442)/smoke (5/5)/`next build --webpack` (all routes). |
| eslint-config-next | **16.3.6** (was 15.5.21) | — | **Bumped alongside `next`, to 16.3.0 in 2.4.178 (issue #179), then to 16.3.6 in 2.4.208.** Its own updated `@next/next` rules newly flag `window.location.href` assignments to relative paths (`no-location-assign-relative-destination`) — one true false positive found in `app/components/AuthProvider.tsx`'s `login()` (a real server-side OAuth redirect via an API route, not client-side navigation), fixed with a scoped inline `eslint-disable-next-line` and an explanatory comment rather than a repo-wide rule disable. |
| vitest, @vitest/coverage-v8 | **4.1.11** (was 4.1.10) | — | **Patch-bumped 2026-09-25 (issue #211, incidental)** — `@vitest/mocker`'s own path-traversal/arbitrary-file-read CVE (GHSA-82fw-gwwq-j7x9, moderate) affected `vitest` 2.1.0–4.1.10; 4.1.11 is the first patched release within the already-installed 4.x line (confirmed via `npm view vitest versions`), so this is not a major-version jump. Full gate re-verified clean at this version. |
| mongoose | **9.8.0** (was 8.24.1) | — | **Bumped in 2.4.28, the final step of "deliver the rest."** Ops-scripts only (see Backend table above) — real research confirmed the connect/disconnect/collection API surface these scripts use is byte-for-byte unchanged in v9, and Node 22.22.2/24.x satisfies v9's `>=20.19.0` floor. **Uncovered a real hidden risk in the process**: mongoose 9.x bundles `mongodb@~7.5` (was `~6.20` in mongoose 8.x), and since this app's own `mongodb` driver had never been declared as a direct dependency (only ever hoisted transitively from mongoose), bumping mongoose alone silently promoted the app's *live* database driver to 7.5.0 — see the `mongodb driver` row in the Backend table above for the fix (pinned `mongodb` directly at `^6.20.0`). |
| @types/node | 20.19.43 | 26.1.1 | **Not part of the "deliver the rest" plan** — the original 7-step migration scope was integration tests, TypeScript, React, Next.js/ESLint, Mantine, and Mongoose only. Left as its own, separately-scoped future item; bumping devDependency-only Node types 20→26 needs its own review of any `@types/node` surface this repo's code actually touches, not a drive-by bump alongside this closed-out effort. Unchanged as of the 2026-07-25 re-check. |
| postcss (direct) | **8.5.23** (was 8.5.20) | — | **Bumped 2026-07-25** — a patch-level release within the already-declared `^8.4.0` range (`npm outdated` showed `Wanted` ahead of `Current`, i.e. the lockfile just hadn't picked up a compatible patch yet); `package.json`'s declared range tightened to `^8.5.23` to reflect the version actually verified. Full gate clean at this version (`tsc`/`lint`/`vitest` 334/334/smoke 5/5/`next build --webpack`, all routes except the pre-existing, unrelated `/admin` failures — see issue #98). Unrelated to, and does not affect, the `next`-bundled `postcss@8.4.31` CVEs below (this app's own top-level `postcss` was already current before this bump too). |

**Resolved in 2.4.178 (issue #179).** `npm audit` previously surfaced PostCSS XSS/arbitrary-file-read and `sharp`'s bundled `libvips` CVEs, both living **inside `next`'s own `node_modules`** (`next → postcss@8.4.31`, `next → sharp@0.34.5`) and untouched by the 2.4.26 bump to `next@16.2.11`. Bumping to `next@16.3.0` GA (2.4.178) resolves both — confirmed post-bump via `npm ls postcss`/`npm ls sharp` (neither vulnerable version present anymore) and `npm audit` (neither finding present anymore). This app never imported `next/image` (zero `sharp` exposure) and never processed untrusted CSS at build time (low real `postcss` exploit surface) even while unpatched, but the fix is now applied regardless.

*(2026-07-25/2026-08-08 findings, now fully superseded by the above — kept for the historical record per this doc's own disclose-changes convention)*: at the 2026-07-25 re-check, `next`'s `latest` npm dist-tag was still `16.2.11` (no GA fix existed yet); at the 2026-08-08 re-check, `16.3.0` GA had been confirmed to bundle patched `postcss`/`sharp` versions but the upgrade itself had not yet been performed in this repo. Both gaps are closed by the 2.4.178 bump above.

**`brace-expansion` DoS (GHSA-mh99-v99m-4gvg / GHSA-rgw5-rvv9-x895), high severity — resolved in 2.4.178.** Originally found 2026-07-25 via a chain through `eslint-plugin-import`/`eslint-plugin-jsx-a11y`/`eslint-plugin-react` → `minimatch@3.1.5`; the `eslint-config-next@16.3.0` bump additionally introduced a second, separate chain through `typescript-eslint@8.65.0` → `@typescript-eslint/typescript-estree` → `minimatch@10.2.5`. Both chains resolved by `npm audit fix` (patch-level transitive bumps only — `brace-expansion` 1.1.16→1.1.18 and 5.0.8→5.0.9 — no parent package version changed); confirmed via `npm audit` reporting 0 vulnerabilities afterward. Full gate re-verified clean post-fix.

**`js-yaml` quadratic-CPU DoS (GHSA-5p4m-2wfm-xmqj) and `nanoid` zero-size infinite-loop (GHSA-2v37-7h3g-55p8), both high severity, both transitive and pre-existing (unrelated to the Next.js bump) — resolved in 2.4.178.** `js-yaml` came from the already-pinned `eslint@9.39.5` → `@eslint/eslintrc@3.3.6`; `nanoid` came from the already-pinned top-level `postcss@8.5.23`. Neither had been previously documented in this table (a genuine prior gap in this doc's own audit trail, not newly introduced by 2.4.178). Both resolved by the same `npm audit fix` pass as the `brace-expansion` finding above (`js-yaml` 4.3.0→4.3.1, `nanoid` 3.3.16→3.3.18) — patch-level only, no parent package touched. `npm audit` now reports 0 vulnerabilities across the full dependency tree.

**Two critical Next.js CVEs, found 2026-09-25 while installing unrelated new dependencies for issue #211 — resolved same-day, ahead of and separately from that issue's own diff.** `npm install` for issue #211's two new dependencies (`@react-pdf/renderer`, `@vercel/blob` — see below) surfaced a fresh `npm audit` run showing `next` (then still pinned `^16.3.0`, resolved to exactly `16.3.0`) newly flagged for two GHSA advisories not present in this table before, both requiring `next >=16.3.3`: **GHSA-p293-qw3h-jr36** ("Unauthenticated Remote Code Execution on windows-hosted servers", CVSS 9.0) and **GHSA-2xp9-vwfh-vxw4** ("Unauthenticated Remote Code Execution in Image Optimization API when AVIF files are used"). Neither advisory existed (or at least wasn't yet indexed by `npm audit`'s database) at the 2026-07-25/2.4.178 re-check that last verified this table's `next` row — a live confirmation, not a doc gap, that the advisory feed is continuously updated and a "confirmed clean" finding has a shelf life. Verified `git stash`-compared before/after (the finding was present regardless of issue #211's own two new deps, confirming it predated and was unrelated to them) and fixed immediately as its own separate, non-#211-scoped change rather than folded into or blocking that issue's diff: bumped `next`/`eslint-config-next` 16.3.0 → 16.3.6 (latest at the time, itself a patch-level jump within the already-installed `16.x` line — `sharp` moved 0.35.3→0.35.4 as a result, itself the exact fix version for the pre-existing `sharp` CVE class documented above). Full gate re-verified clean post-bump. This repo has no exposure to the Windows-specific advisory (Vercel's serverless functions run Linux, not Windows) and does not use `next/image`/AVIF processing (per the existing `postcss`/`sharp` note above, "this app never imported `next/image`"), so neither was likely exploitable in this deployment even before the fix — the bump was applied regardless, since "probably not exploitable here" is not the same as "patched."

**Two Tiptap advisories (GHSA-cp6q-959q-f8rh, moderate; GHSA-j95f-988m-3j2f, high), found 2026-09-25 during a routine post-ship re-audit — resolved same-day.** `@tiptap/core`/`@tiptap/starter-kit` are not a direct dependency of this repo — they come in transitively via `@sovereignsquad/gds-core@6.5.0`, which declares its own `@tiptap/*: ^3.28.0` dependency range. The installed `3.30.3` was vulnerable to a prototype-pollution-to-executable-DOM-attribute bug (`mergeAttributes()`, fixed `>=3.30.4`) and a quadratic ReDoS in block/inline Markdown attribute parsing (fixed `>=3.30.5`). Both patched versions fall within gds-core's own already-declared `^3.28.0` range, so `npm audit fix` (no `--force`) resolved cleanly to `3.31.3` — a lockfile-only re-resolution, zero changes to `package.json`'s own declared dependencies, confirmed via `npm audit` reporting 0 vulnerabilities afterward and `git diff package.json` showing no direct-dependency edit. Full gate re-verified clean post-fix (`tsc`/lint/1129 unit/474 integration/5 smoke/`next build --webpack`).

---

## Known Package-Manager Constraint

The `@sovereignsquad/*` packages (`gds-admin`, `gds-core`, `gds-theme`, `gds-compliance`, `gds-eslint-config`) are published and resolved directly from the standard public npmjs registry (`https://registry.npmjs.org/`) at version `6.8.0`. As of 2.4.335 (issue #289), `.npmrc` has removed the legacy GitHub Packages (`npm.pkg.github.com`) override and token requirement, preventing `E403 billing limit reached` failures on cloud build platforms like Vercel.
