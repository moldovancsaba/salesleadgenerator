# Operator Guide — Sales Lead Generator

**Version:** 2.4.330
**App:** https://sales.haho.ai

---

## Contents

- [Audience](#audience)
- [Signing In and Access](#signing-in-and-access)
- [Navigation](#navigation)
- [Onboarding Tour](#onboarding-tour)
- [Today View](#today-view)
- [Communication Center (Unified Inbox)](#communication-center-unified-inbox)
- [Daily Workflow — Kanban Board](#daily-workflow--kanban-board)
- [CRM Lead Export & Import](#crm-lead-export--import)
- [Accounts](#accounts)
- [Contacts](#contacts)
- [Backlog](#backlog)
- [Card Indicators](#card-indicators)
- [Table View](#table-view)
- [Filters and Search](#filters-and-search)
- [Lead Detail](#lead-detail)
- [Deals](#deals)
- [Checklist](#checklist)
- [Follow-ups](#follow-ups)
- [Qualification](#qualification)
- [Activity](#activity)
- [Ticket Size](#ticket-size)
- [Sales Settings (Company Setup)](#sales-settings-company-setup)
- [Meeting Scheduler](#meeting-scheduler)
- [Document Library](#document-library)
- [Landing Pages and Event Check-in](#landing-pages-and-event-check-in)
- [Outreach](#outreach)
- [Forecast](#forecast)
- [Metrics Dashboard](#metrics-dashboard)
- [Reports & Template Gallery](#reports--template-gallery)
- [Search Learning](#search-learning)
- [Admin Tools (Super Admin Only)](#admin-tools-super-admin-only)
- [Mobile / PWA](#mobile--pwa)
- [API Integration](#api-integration)
- [Admin Endpoints](#admin-endpoints)
- [Known Issues and Limitations](#known-issues-and-limitations)
- [Escalation](#escalation)

---

## Audience

Pipeline operators and sales researchers who manage leads in the kanban board, review pipeline health in Forecast/Metrics, configure a brand's sales context in Sales Settings, or integrate via the API. A separate "Admin Tools" section below is for the designated super admin only.

---

## Signing In and Access

The app uses DoneIsBetter SSO — there is no local username/password login. Tap **Sign in** in the hamburger menu to start the SSO flow.

After signing in, one of three things happens:
- **No organization access yet** — you're signed in, but nobody has assigned you to a brand (CogMap, Seyu, or DVSC). You'll see "We'll be in touch soon once you have access to your organization." Contact your admin.
- **Access to exactly one brand** — the hamburger menu shows that brand's Pipeline/Sales Settings/Reporting links directly.
- **Access to more than one brand** — the hamburger menu shows an **Organization** switcher (a dropdown) above the same links, so you can browse any of your brands' Reporting sections without navigating away first. Actually opening a page for a brand still requires clicking its link.

Access is granted per-brand by a super admin in **Users & Access** (see [Admin Tools](#admin-tools-super-admin-only)) — there's no self-service way to request or grant it. If your access is revoked or the SSO app itself denies you, you'll land on an "Access Denied" page with a reason.

---

## Navigation

Navigation provides fast, persistent access to all CRM surfaces:

- **Desktop & Tablet (`>= 768px`)**: A docked, collapsible sidebar navigation is visible along the left edge. A toggle button ("Hide navigation bar" / "Show Navigation") collapses or expands the sidebar on demand, saving your preference in browser `localStorage`.
- **Mobile devices**: Tap the hamburger icon (☰) top-left to open the full responsive navigation drawer.
- **Organization switcher**: Toggles between accessible brands (`CogMap`, `Seyu`, `DVSC`) if your user account has access to multiple organizations.
- **Core Surfaces**:
  - All core surfaces operate as high-density, full-width application workspaces utilizing 100% of the display width adjacent to the docked navigation, eliminating artificial centered containers and wasted whitespace on desktop displays.
  - **Today** (`/today/[brand]`): Daily execution workbench with your task queue, due follow-ups, cadence tasks, and stale deals spanning the full screen width.
  - **Pipeline** (`/sales/[brand]`): Kanban board and multi-pipeline management (with an inline Board / Table / Backlog / Metrics view switcher).
  - **Accounts** (`/accounts/[brand]`): Parent organizations directory, lead rollups, and account activity timeline.
  - **Contacts** (`/contacts/[brand]`): High-density contact directory with 8 explicitly sized columns, buying committee roles, multi-field search, quick filters, and CSV export.
  - **Sales Settings**: Company Setup, target tiers, and buyer persona calibration.
  - **Reporting & Tools**: Forecast, Battlecards, Outreach Templates, Cadences, Automation, and Ad-hoc Reports.
  - **Help**: "Take the tour" replays the onboarding spotlight walkthrough.
  - **Admin** (super admins only): Clients, Prompt Editor, Users & Access, Teams, Duplicate Review.

---

## Onboarding Tour

A guided spotlight walkthrough runs automatically the first time you land on the Pipeline (kanban) board — a dimmed backdrop highlights one real element at a time (the board itself, a lead card, Add Lead, opening a lead's detail view, composing outreach, the organization switcher, and Sales Settings) with a tooltip explaining what it does. Use Next/Back to move through it, or press Escape/close it at any point — either way, it's marked as seen and won't run again automatically.

**Replay it any time** via the hamburger menu's **Help → Take the tour** entry. Clicking it from a page other than the Pipeline board takes you there first, since the tour's steps are grounded in real elements on that page.

This is first-run orientation to the 5-7 core screens, not a replacement for this guide — come back here for the complete reference on any feature.

---

## Today View

The **Today** page (`/today/[brand]`) is the rep's daily execution console. Rather than hunting across columns in the board, Today aggregates time-sensitive actions into four prioritized queues:

1. **Cadence Tasks**: Scheduled manual sequence tasks (`Call`, `LinkedIn`, `Task`) waiting for rep completion. Completing the task unlocks automated sequence progression.
2. **Overdue Follow-ups**: Follow-up commitments that were scheduled for prior calendar days and require immediate attention (highlighted in red with days overdue).
3. **Due Today**: Scheduled follow-up commitments due in today's calendar window.
4. **Deals Needing Attention**: Active pipeline deals that have exceeded their expected close date or have had no recorded activity for 7+ days.

### Inline Actions
Each item in the Today queue provides one-click inline actions:
- **Complete Step**: For cadence tasks, records task completion (`completed_at`), logs an audit entry in the activity timeline, and advances the sequence to the next scheduled step.
- **Mark Done**: For scheduled follow-ups, marks the commitment done, clears `nextActionDueAt`, and logs an activity audit record.
- **Snooze**: Postpones a follow-up commitment by 1 day, 3 days, 1 week, or a custom date.
- **Log Call**: Opens the call disposition modal directly to record a call outcome.

Use the **My Work / All** toggle at the top of the page to focus strictly on leads assigned to you or view the whole team's action items.

---

## Communication Center (Unified Inbox)

The **Inbox** (`/inbox/[brand]`, issue #257) is the centralized communication hub that brings together both external client interactions and internal team/system collaboration into a single, high-density 3-pane console:

### 1. Stream Navigation (Left Pane)
- **Inbox**: Inbound prospect responses and replies captured from Gmail synchronization and Resend inbound webhooks. Features a blue dynamic badge for unread messages.
- **Needs Reply**: Urgent queue of conversation threads where the prospect delivered the most recent message and awaits your reply.
- **Sent Outreach**: Outbound rep messages, single sends, and automated multi-step cadence dispatches.
- **Internal Notes**: Team-internal discussions, observations, and handoffs marked private to your organization.
- **Call Logs**: Logged phone calls with disposition badges (`connected`, `voicemail`, `busy`, `no-answer`) and durations.
- **System & Events**: Automated system alerts, Google Calendar booked appointments, and cadence triggers.
- **All Threads**: Comprehensive unfiltered view across all channels.
- **Filters**: Quickly toggle **Starred Only**, **Unread Only**, or browse the **Archived** folder.

### 2. Conversation Feed (Middle Pane)
- **Sender Resolution & Identity** (issue #260, 2.4.297): Every thread card resolves the real counterparty sender name (`senderDisplayName`) and email address (`senderEmail`), with company context badges where available. Prospects without prior lead records are never mislabeled as generic "System Communications".
- **Clean 2-Line Previews** (issue #260): Message snippet previews are sanitized of raw HTML tags, embedded CSS `<style>` blocks, scripts, and entities, rendering clean two-line message summaries.
- **Availability Status Badges** (issue #260): Every thread card displays 3 dedicated entity status indicators:
  - **Lead**: Teal badge (`Lead ✓`) if linked to an active lead record, or dashed gray (`No Lead`) if unlinked.
  - **Contact**: Blue badge (`Contact ✓` with count) if contacts exist, or dashed gray (`No Contact`).
  - **Deal**: Grape badge with monetary value (e.g., `Deal: €5,000` or count) if commercial deals are open, or dashed gray (`No Deal`).
- **User Mailbox Scoping & Privacy Isolation** (issues #268, #269, #271):
  - Inboxes strictly enforce "My Inbox" scoping (`scope: 'my'`), completely shielding correspondence belonging to other sales representatives.
  - **Fail-Closed Privacy Guard** (issue #271): If session claims cannot be verified or resolved, the inbox strictly fails closed with zero threads, permanently eliminating fail-open leakage of team correspondence.
  - **Admin-Managed Mailbox Aliases** (issue #271): Super-admins can configure linked email aliases (`aliases: string[]`) directly in `/admin/users` via `<ManageAliasesModal />`. Personal SSO accounts (`moldovancsaba@gmail.com`) and corporate accounts (`coo@seyuselfies.com`, `office@seyuselfies.com`) unite seamlessly into a single inbox stream.
  - **Configurable Scoping Policy** (issue #271): Controlled via `/admin/users` and `/salessettings/[client]` (`company_settings.inboxSettings.includeAssignedLeadThreads` and `includeCcThreads`). Defaults to Strict Mailbox Only (sales reps strictly only see emails where their linked mailboxes are participants; colleagues' separate emails on assigned leads will not leak) and Strict Direct Participation (CC-only threads are excluded by default). Lead-assignment visibility and CC threads can be toggled on per brand if team collaboration is preferred.
  - **Internal Team Sync Filtering** (issue #271, v2.4.310): Purely internal communications (e.g. team meetings, internal catchups) where all participants (`from`, `to`, `cc`) are internal company staff or system accounts are automatically skipped from the CRM inbox.
  - **Personal Mailbox Attribution Hardening** (issue #271, v2.4.310): Personal inbox views strictly attribute threads to the active user's own email address, never displaying a colleague's mailbox.
  - **Gmail Thread 404 Recovery** (issue #271, v2.4.308): Transparent retry without `threadId` allowing RFC 2822 headers to thread naturally when Google rejects a message with 404 "Requested entity was not found."
  - **Internal & Service Provider Shield**: Internal corporate domains (`seyuselfies.com`, `seyu.hu`, `cogmap.com`, `dvsc.hu`, `doneisbetter.com`) and external service providers (`reliableaccount.hu` accounting & payroll, meeting notetaker bots) are completely shielded from ever being harvested as prospect CRM contacts.
- Search across lead entity names, contact names, email addresses, subjects, and message previews with instant filtering.
- Visual status indicators: Unread blue indicator dot, kanban stage badge (`Negotiating`, `Contacted`, `Discovered`), urgent `Reply Needed` orange badge, and message counter badge for multi-message threads.
- One-click Star/Unstar toggle on each conversation card.

### 3. Conversation Reader & Composer (Right Pane)
- **Context Header & 1-Click Conversion Actions** (issue #260):
  - Displays thread subject as primary heading, sender identity, and direct pipeline link (`Open Lead in Pipeline ↗`) when linked.
  - Prominent entity availability indicators with 1-click modals:
    - `Lead ✓` or `+ Create Lead`: Opens `<ConvertModal mode="convert" />` to instantiate a new Lead and initial Deal.
    - `Contact ✓` or `+ Add Contact`: Opens `<ConvertModal mode="add_contact" />` to append newly discovered thread participants directly to `lead.contacts`.
    - `Deal: $value` or `+ Add Deal`: Opens `<ConvertModal mode="add_deal" />` to attach a pipeline deal with stage, value, and target close date.
  - Quick action controls to toggle Star, Mark Unread, or Archive.
- **Harvested Contacts from Emails**:
  - The thread viewer features an interactive **Contacts from emails** strip listing all discovered participants (`From`, `To`, `Cc`) extracted from RFC 5322 headers and body signatures.
  - Participants already saved on the lead display a `Lead Contact` badge.
  - Newly harvested external contacts display an `External` badge with a 1-click **Convert** or **Add Deal** button.
  - Discovered contacts are automatically merged into `lead.contacts` upon loading or email sync via `lib/email-contact-merge.ts`.
- **Message Timeline & Full Recipient Visibility** (issue #260): Chronological message bubble history with transparent recipient headers:
  - *Full Recipient Headers*: Every email message bubble header explicitly displays comma-separated `From:`, `To:`, and `Cc:` recipient lists with full display names and email addresses.
  - *Inbound Emails*: Highlighted with prospect avatars, RFC 2822 timestamps, and clean sanitized text bodies.
  - *Outbound Emails*: Stamped with sender rep identity and live delivery status (`sent`, `opened`, `clicked`, `replied`).
  - *Internal Notes*: Highlighted in amber with "Private Note" banners, visible only to logged-in team members, and explicitly stamped with the authoring user's `userId` and `userEmail`.
  - *Calls & Meetings*: Compact event cards with call dispositions or scheduled calendar slots.
- **In-Thread Quick Composer**:
  - Switch easily between **Reply via Email** and **Internal Note**.
  - When replying via email:
    - Pre-populates RFC 2822 threading headers (`In-Reply-To`, `References`, `Re: <subject>`) to maintain conversation grouping in Gmail/Outlook.
    - Select from saved Outreach Templates to insert pre-approved messaging and token interpolation.
    - Attach PDF and sales collateral directly from your brand's Document Library.
    - Toggle automatic inclusion of your synced Google signature.
    - Dispatches through your connected personal Gmail account (via Gmail REST API) or brand default transport.
  - When writing an internal note:
    - Saves immediately to the lead's unified activity log with `userId` and `userEmail` ownership attribution, updating the lead's `updatedAt` timestamp.

---

## Daily Workflow — Kanban Board

DISCOVERED and QUALIFIED are auto-managed columns: a lead is placed and sorted purely by its ICE score (QUALIFIED at 500+, otherwise DISCOVERED; always high to low). Moving a card out to ENGAGED/PROPOSAL/WON/LOST via the "⋮" menu (or an Accept/Decline/Pin action) hands that lead to manual, user-controlled placement permanently — it's never auto-moved again even if its score later changes. A new card entering a manually-controlled column always lands at the top by default.

**Card Layout & Information Architecture** (issues #259, #261, #266, v2.4.303): Each Kanban card displays the full organization name across up to two lines with clean word wrapping (`WebkitLineClamp: 2`), eliminating premature truncation. Beneath the title, cards display the organization's sport or industry sector in formatted Title Case (`Sports Club · Media Broadcaster`), followed by a dedicated human counterparty row featuring the primary decision maker or contact (`👤 Paolo Maldini · Technical Director` or `👤 No contact assigned`) with an actionable 1-click Quick Outreach button (`IconMail`) to trigger email initiation directly from the board face. The commercial badge bar displays the active Deal value (bold grape pill) or estimated ticket size (teal pill), geographic region tag, quality status chip (`CHECKED`, `VERIFIED`, `DRAFT`), and de-duplicated staleness alerts. When follow-ups are due, the card displays high-visibility GDS urgency badges (`StatusBadge status="danger" withIcon` for overdue items, `warning` for due today). The bottom action bar features 1-click stage-aware semantic decisions: in review stages (`DISCOVERED`, `QUALIFIED`), reps can directly click **Accept** (`color="teal"`, checkmark) or **Decline** (`color="red"`, dismiss) without opening the drawer; in active pipeline stages, a 1-click **Email** button appears. The footer pairs a compact Deal Owner avatar initials chip (`DK` or `?`) with the full untruncated owner name, an unobtrusive `Open ↗` link, and `Show more` toggle for progressive disclosure. Clicking anywhere on the card surface opens the comprehensive Lead Detail Drawer with subtle hover elevation.

**Board Resilience & Card-Level Error Isolation** (issue #271, v2.4.309): Every card rendered on the Kanban board is isolated inside its own React `<ErrorBoundary>`. If an individual card encounters corrupted or malformed contact or owner fields, that specific card renders a localized fallback chip (`Card unavailable`) instead of letting an exception crash the entire board. Unique lead IDs are deduplicated before feeding `@dnd-kit/sortable` columns and cursor pagination state, and `LoadMoreSentinel` observers are ref-stabilized to prevent rapid infinite fetch cycles.

**Drag-and-drop** is enabled by default on desktop and tablet browsers (issue #245, 2.4.280). You can physically drag a card to another stage column (with real-time stage-gate validation and non-blocking toast notifications on completion), or drag it up/down within ENGAGED/PROPOSAL/WON/LOST/BACKLOG to reorder priority within that column using fractional indexing. Dragging cards inside DISCOVERED/QUALIFIED is intentionally disallowed with a visible explanation, because those two stages are strictly auto-managed by calculated ICE score. The card "⋮" move menu remains fully functional as a permanent, accessible keyboard and mobile fallback. On wide screens, hovering over column headers pans the board horizontally, while mouse-wheel scrolling over cards scrolls the page vertically.

1. Open `/sales/<brand>` on mobile or desktop.
2. Review new cards in DISCOVERED.
3. Tap a card to view details, contacts, and value proposition.
4. Use actions:
   - **Accept** → marks the lead `status: 'qualified'` and increments its feedback/acceptance counters; it does **not** move the card — placement is still driven purely by ICE score for DISCOVERED/QUALIFIED leads (see above)
   - **Decline** → move to LOST with a reason (required)
   - **Pin** → force ENGAGED
   - **Refresh** → request updated research
   - **Modify / Edit Lead Details** → edit lead fields directly (see [Lead Detail](#lead-detail))
   - **Delete** → remove lead
5. Use each card's "⋮" menu or drag the card directly to transition stages as deals progress.

### CRM Lead Export & Import

Reps can exchange leads between Sales Lead Generator and major CRM platforms (HubSpot, Salesforce, Pipedrive, and Google Sheets) directly from the `/sales/[brand]` toolbar or individual lead cards (issue #252, 2.4.290):

- **Exporting Leads**:
  - Tap **Export** in the top board header to open `LeadExportModal`.
  - **Scope**: Choose between "All leads", "Currently filtered view", or "Selected leads only" (when Select Mode is active).
  - **CRM Presets**: Select your destination format:
    - *Google Sheets / Universal CSV*: Optimized with UTF-8 BOM encoding for Microsoft Excel, Numbers, and Google Sheets. Includes a 1-click **Copy for Google Sheets** button that copies clean TSV to your clipboard for instant `Cmd+V` paste into any spreadsheet.
    - *HubSpot CRM*: Formatted to match HubSpot's native Contacts & Companies bulk import schema.
    - *Salesforce*: Matches the Salesforce Lead object standard import layout.
    - *Pipedrive*: Matches Pipedrive Organizations, Persons, and Deals schema.
  - Click **Download CSV** or **Copy to Clipboard**. Single leads can also be exported with one click from the "Export Lead" button inside the lead detail drawer.

- **Importing Leads**:
  - Tap **Import** in the top board header to open `LeadImportModal`.
  - **Upload or Paste**: Drag and drop any `.csv` or `.tsv` file, browse from disk, or paste raw tabular text directly into the input area.
  - **Auto-Detection**: The importer automatically inspects headers and selects the matching preset (HubSpot, Salesforce, Pipedrive, or Google Sheets).
  - **Preview & Validation**: Review parsed leads in an interactive data table with mapped company names, contact people, emails, phones, deal values, and target stages.
  - **Conflict Resolution**: Choose how to handle duplicates:
    - *Skip Existing*: Ignores leads whose fingerprint or email already exists in the workspace.
    - *Update Existing*: Merges new contact details and properties into existing records.
    - *Create All*: Ingests all rows as distinct records regardless of existing matches.
  - Click **Start Import**. Leads are automatically assigned ICE scores, calibrated ticket sizes, and placed in their corresponding pipeline stages.

### Add Lead

Tap the **+** button in the Pipeline toolbar to manually add a lead the research agent hasn't found yet (a referral, a lead you sourced yourself, etc.). The form captures the same fields the research agent would (entity, URL, country/region, size, industry, contacts, value proposition, tags) up front, rather than creating a bare stub you fill in later. You don't set ICE scores directly — a manually-added lead always starts in DISCOVERED with a neutral default score, exactly like a fresh research-agent lead below the QUALIFIED threshold. Duplicate detection (same URL + entity + region) applies the same as any other lead creation path.

Creation can also be blocked by a quality gate: a lead with no contact detail at all — no contact with a name, an email or a phone, and no general contact — is rejected with "Quality gate: a lead needs at least one contact detail" — add a contact or the organisation's general email or phone before retrying (2.4.431, issue #391).

### Required fields to move into ENGAGED or PROPOSAL

A lead needs **at least one contact** (any contact — it no longer has to be flagged as the decision maker) and a **value proposition** filled in before it can be moved, pinned, or bulk-actioned into ENGAGED or PROPOSAL. If either is missing, the move is blocked with a message like "Missing required fields for ENGAGED: a contact, a value proposition" — fill in the missing field(s) (in Edit Lead Details) and try again. DISCOVERED/QUALIFIED (auto-managed) and WON/LOST (terminal) are never gated this way.

### Collapsing columns

Tap a column's own header to collapse it down to just its title and count — useful on mobile to get a quick overview of every stage without scrolling through cards in stages you're not focused on right now. Tap again to expand.

### Bulk actions (Select mode)

Tap the **Select** icon in the toolbar above the board to enter select mode — a checkbox appears on every card, and a **Select all in** row appears above the board: pick a column and tap **Select all loaded** to check every currently-loaded card in it in one go, instead of ticking each by hand. Selection is limited to one column at a time (picking a card in a different column is rejected with a notification). Tap the Select icon again (now an ✕), or **Clear selection**, to leave select mode.

Once you've checked at least one card, a bulk action bar appears:

- **Accept selected** / **Decline selected** / **Pin selected** — as before.
- **Edit field…** — bulk-add or bulk-remove one tag across the whole selection (each lead keeps its own other tags — this never replaces a lead's full tag list), or bulk-set a quality status (Draft/Checked/Verified).
- **Reassign…** — bulk-assign the whole selection to a teammate (or yourself) in one action, the same [My Leads](#filters-and-search) assignment model used everywhere else. You can always self-assign; assigning a batch to someone else requires brand-admin access, same as a single-lead reassignment.

Each lead is actioned individually server-side, so a partial failure (e.g. one lead blocked by the required-fields gate above) doesn't fail the whole batch — you'll see a summary like "8 of 10 pinned — 2 blocked: Missing required fields for ENGAGED: ..." (the required-fields gate above only blocks a move into ENGAGED/PROPOSAL, so this message can only appear for **Pin selected**, which always targets ENGAGED — not Decline, which targets LOST and is never gated).

**Undo.** After a successful bulk action, a row appears offering **Undo** with a countdown (about 15 seconds) — tap it to put every reversible lead back exactly where it was, including reversing any Accept/Decline counters so they aren't left permanently off. If any declined lead had an active outreach cadence, it's called out before you undo: the column reverts, but that cadence is **not** resumed — re-enroll it by hand if you still want it running. If a lead was changed by something else in the meantime, undo skips just that one (reported by name) rather than overwriting the newer change. Once the countdown runs out, undo is no longer available for that batch.

---

## Accounts

The Accounts view (`/accounts/[brand]`, reachable from the sidebar navigation under **Accounts**) provides a parent-organization roll-up lens across your leads.

- **Virtual Lens**: Accounts is an aggregated view over leads that share a common `parentOrgId` taxonomy value (e.g. multi-franchise sports clubs, regional leagues, holding companies, or agency networks). It does not create a disjoint database record — lead records remain the underlying source of truth.
- **Rollup Metrics**: Top summary metrics display total pipeline value, won contract value, total child leads across all organizations, and total known contacts.
- **Organization Hierarchy Table**:
  - Displays Parent Organization Name, relationship types (`owned`, `operated`, `licensed`, `franchise`, `affiliate`, `partner`), child lead counts, total contact count, aggregate pipeline value, won contract value, and date of most recent activity.
  - Sortable by organization name or pipeline value rank.
- **Detail Drawer & Account Activity Rollup**:
  - Tapping an account row opens a slide-over detail drawer (or modal on mobile) listing all child leads under that organization with their current kanban stage, ICE score, deals total, and contact count.
  - An **Account Activity Timeline** aggregates all calls, internal notes, outreach emails, and meetings across every child lead under the parent organization, giving reps a complete historical view of relationship touches across the entire entity.
- **Export**: Tap **Export CSV** at the top right to download a CSV export of all account rollups for offline reporting or CRM sync.

---

## Contacts

The Contacts view (`/contacts/[brand]`, reachable from the sidebar navigation under **Contacts**) provides a searchable directory of every individual contact across all leads in the brand.

- **Unified Contact Directory**: Surfaces contacts from all leads in the brand's database without duplicating data.
- **Buying Committee Roles**: Each contact displays their designated role in the buying committee:
  - **Economic Buyer** (`indigo` badge): controls budget allocation.
  - **Champion** (`green` badge): internal advocate driving deal forward.
  - **Influencer** (`grape` badge): subject-matter or stakeholder input.
  - **Blocker** (`red` badge): active risk or objection source requiring rep attention.
  - **Decision Maker** (`indigo` badge): authority to sign and approve agreements.
- **Associated Leads**: Shows which lead(s) the contact is associated with, with one-click navigation directly to the lead detail card.
- **Real-Time Search**: Filter contacts instantly by name, email, title, or phone number.
- **Google Contacts Workspace Sync (issue #249)**:
  - Tap **Sync Google Contacts** in the top toolbar to open `GoogleContactsWorkspaceModal`.
  - Search across connected Google Workspace directories and contacts in real time.
  - Select any number of contacts and choose whether to import them as new leads or add them to an existing organization.
  - Email addresses are deduplicated against existing database records to prevent duplicates.
- **Export**: Tap **Export CSV** to download the complete contact list with buying roles and associated lead names.

---

## Backlog

Backlog is a holding area for leads you don't want to work right now, but don't want cluttering the Pipeline board either — a competitor you're deliberately deprioritizing, a lead that's a poor fit today but worth revisiting later, etc.

- Reach it via the **Backlog** link in the hamburger menu, right before **Pipeline**.
- It's the same board component as Pipeline — same card layout, Select mode, bulk actions, filters — but with a single **Backlog** column instead of the six pipeline stages.
- From any pipeline column's card menu, choose **Move to Backlog** to park a lead. From a Backlog card, choose **Move to Pipeline** and pick which column it should land in (Discovered, Qualified, Engaged, Proposal, Won, or Lost) — this is a dedicated action, not the per-card "⋮" move menu used elsewhere, since a 1-column board and a 6-column board can't offer each other's columns as generic move targets.
- **Backlog leads are excluded from Forecast and the Metrics dashboard** — a deliberately-parked lead shouldn't inflate or distort revenue projections or pipeline health numbers. They're also exempt from staleness/"rotten" indicators, since being untouched in Backlog is the intended state, not neglect.
- **Backlog leads are included in Table view** alongside every other column, so you can still search/filter/export them; they're only hidden from the Pipeline kanban board itself.

---

## Card Indicators

Each kanban card leads with a small, always-visible glance set — entity name, the rotten dot, any stale/critical or DEAL/quality badge, Region, and the ticket-size-or-deal-value figure — enough to decide whether the lead needs attention at all. Everything else is one tap away: click the chevron ("Show more") on any card to reveal the rest in place, without opening the full lead:

- **Quality badge** (DRAFT / CHECKED / VERIFIED): DRAFT only shows in DISCOVERED/QUALIFIED — once a lead is manually worked into ENGAGED and beyond, an unreviewed DRAFT badge would just be noise. CHECKED/VERIFIED always show, everywhere. Always visible.
- **DEAL badge**: appears next to the quality badge (not instead of it) whenever the lead has at least one manually-entered deal — see [Deals](#deals). Always visible.
- **Rotten dot**: a small colored dot + day count showing how long since the lead was last touched (any edit or move) — green for the first 3 days, yellow through day 7, red from day 8 onward. This is deliberately a *different* signal from the yellow/red "Stale"/"Critical" badge described in the workflow section above: the stale badge only appears once a column-specific threshold (10–21 days) is crossed and is a harder alert; the rotten dot is always visible from day 0 as a gentler, at-a-glance freshness cue. Both can show on the same card at once — that's expected, not a bug. Always visible.
- **Tags**: up to 3 tag chips, with a "+N more" chip if there are more — see [Filters and Search](#filters-and-search) for filtering by tag. Behind "Show more."
- **Checklist progress**: "N/M" once a lead has checklist items — see [Checklist](#checklist). Behind "Show more."
- **Follow-up**: "Follow-up due today" / "Follow-up Nd overdue" / "Follow-up in Nd" once a reminder is set — see [Follow-ups](#follow-ups). Behind "Show more."
- **Win probability**: a "Win probability" row showing that column's close-rate percentage (the same figure the Forecast page uses to weight revenue), shown for every column except WON/LOST. Behind "Show more."
- **Created / Updated**: a compact "Created 3d ago · Updated today" line — hover for the exact date and time. Behind "Show more."

### Column WIP cue

A column header shows a small yellow badge (`count/limit`) once it's carrying more leads than its configured limit — DISCOVERED and QUALIFIED (auto-managed, high-volume) have higher defaults than the manually-worked ENGAGED and PROPOSAL; WON/LOST/Backlog never show one. This is a caution, not a block: it never stops a lead from being added or moved into that column. Limits are configurable per column from the same place pipeline weights and stale thresholds are set.

### Command palette (Cmd/Ctrl+K, desktop only)

Press Cmd+K (Mac) or Ctrl+K anywhere in the app on a desktop browser to open a quick-action palette: jump to a lead already loaded on the current board by typing its name, add a lead, toggle Select mode, or switch to another organization you have access to. Escape closes it. This is a keyboard-first shortcut for actions already reachable elsewhere in the app — it doesn't replace the search box on the Sales board, which searches every lead in the brand, not just ones already loaded on screen. Not available on mobile/touch devices, by design.

---

## Table View

Switch to Table via the hamburger menu's View section (or `?view=table`). Shows every lead as sortable rows: Name, Score (ICE), Region, Quality, Status, Tags — tap a row's name to open the same detail modal the kanban card opens. On a narrow phone screen, rows collapse into a compact card (name, region, quality) instead of a wide table. There's no separate filtering here — the Filters panel (see below) applies identically to both Kanban and Table view, and switching between them keeps the same active filter.

---

## Filters and Search

- **Region, industry, and tag filtering**: tap the Filters icon above the board or table (a small funnel — collapsed by default, nothing shows until you open it) to open the filter panel. Set a region (free text, exact match — e.g. `US`, `EUROPE`, `HUNGARY`; issue #172, fixed 2.4.179 to accept any real value rather than a hardcoded 3-item list), an industry (free text, matches case-insensitively — e.g. `academy` matches `Academy`), and/or one or more tags, and the board/table narrows to match immediately. A lead matches the tag filter if it has *any* of the selected tags (not all of them). Applies to both kanban and table view — switching views keeps the same active filter.
- **My Leads / My Team** (issue #198/#199): the same filter panel has a **My Leads** toggle, narrowing the board/table to only leads currently assigned to you. If you manage at least one team (set up under [Teams](#admin-tools-super-admin-only)), a second **My Team** toggle also appears — it shows your own leads plus every current member's of a team you manage. The two are mutually exclusive (turning one on turns the other off); turning both off returns to the full pipeline. A non-manager never sees the My Team toggle at all.
- **Saved filters**: with a region, industry, and/or tags set, tap **Save filter** and give it a name — it appears as a pill you can tap to re-apply later. Saved to your account, scoped per brand — it follows you to any device or browser you sign into. Saving under a name you've already used replaces that saved filter rather than creating a duplicate. Capped at 20 per person per brand; the oldest is dropped automatically if you go over.
  - **Sharing (brand admins only)**: check **Share with team** before saving to publish that view to everyone with access to the brand — they see it read-only (apply only, no edit/delete), attributed with your email. A shared filter you own can be un-shared any time from its share toggle next to the pill.
  - **First time after this shipped**: if you had saved filters from before (stored only in that one browser), a one-time banner offers to **Import** them into your account so they follow you everywhere going forward — dismissing it leaves your local copy untouched, so you can import later if you change your mind.
- No status filter — the kanban board's own columns already group by status; adding a redundant status filter was deliberately left out.
- Search matches entity name, sector, and contact name (predictive dropdown under the header) — independent of the region/industry filter, not affected by it.
- No manual sort control (a dropdown, an Asc/Desc button) exists. DISCOVERED and QUALIFIED always sort by ICE score, high to low; ENGAGED/PROPOSAL/WON/LOST sort by the order you've arranged them in — via the "⋮" menu (always lands at the top of the target column) and, once your organization turns on drag-and-drop (see [Daily Workflow](#daily-workflow--kanban-board)), by directly dragging a card up/down within its column.
- Tenant filter (`?tenantId=`) exists in the API only; there is no tenant filter control in the UI.

---

## Lead Detail

Tapping a card (or a table row) opens the full detail view:

- **ICE Score** and **Ticket Size** (see the dedicated [Ticket Size](#ticket-size) section below) sit near the top, both answering "how are we scoring this deal."
- **Source / Created / Last Updated**: a small metadata row shows the lead's acquisition channel (`manual`, `research_agent`, or whatever a caller sets — `—` if never recorded) and the full date+time it was created and last touched.
- **Contacts**: each contact shows a "Decision Maker" flag (informational — no longer required to move a lead forward, see the workflow section above), an email-verification badge (Checking… / Verified domain / Undeliverable domain / Check failed — retry pending — this only confirms the *domain* can receive mail, never that the specific mailbox exists), and rule-based seniority/department badges derived from the contact's title (e.g. "VP" + "Sales" for "VP of Sales"). A contact not re-confirmed in 180 days shows a "Needs re-verification" badge. Tap **Edit** on the Contacts section to add a new contact, edit an existing one's fields, toggle its decision-maker flag, or remove it — each contact is its own row with its own remove button; **Save** replaces the whole contact list, **Cancel** discards changes.
- **Tech Signals**: badges for anything detected on the lead's own website homepage (WordPress, Google Analytics, HubSpot, etc.), a "No tech signals detected" note, or nothing at all if never scanned. Use **Refresh**'s tech-rescan or the RESCAN_TECH action to re-check.
- **Edit Lead Details**: an Edit/Save/Cancel form for `entity_name`, `url`, `country` (ISO country code such as `ES`, `GB`, `US`; since 2.4.234 only real codes are accepted, and an unchanged country is not re-sent, so a lead with an old bad code can still save its other fields), `address`, `general_contact`, `size`, `industry`, `sport_or_sector`, `level_league`, `value_proposition`, `notes`, `tags`. This form does **not** yet include the newer controlled-taxonomy fields (`sportCode`, `orgTypeCode`, `businessUnitCode`, etc., added 2.4.109) — those are API-only for now; see [Lead Taxonomy](#lead-taxonomy) and [Known Issues and Limitations](#known-issues-and-limitations).
- **Actual deal value** (only shown once a lead is WON): capture the real, closed contract value — this feeds Ticket-Size Calibration on the Forecast page.
- **Manual ticket-size override**: from the same edit form, override the computed Ticket Size with your own number and a required reason (a rep's direct knowledge of a specific deal). "Clear override" reverts to the modelled estimate immediately.
- **Forecast Category**: shows "Default for stage (X)" when never touched, or "Overridden by Y, &lt;date&gt;" once you've set one explicitly. Pick a category (Pipeline / Best Case / Commit / Closed) and tap **Save** to override; **Reset to default** clears it, going back to tracking the lead's stage automatically. An override sticks through any later kanban move until you clear it.

---

## Deals

Deals represent qualified pipeline opportunities, distinct from the automatic **Ticket Size** estimate — Ticket Size is always a modelled estimate; a Deal is managed directly by a rep. A lead can carry multiple deals at once across different pipelines (e.g. a base contract, a renewal, or a media rights package).

- **Add a deal**: tap **Edit** under Deals, then **Add deal**, enter a value (and an optional label like "Renewal"), and **Save**.
- **Build from catalog line items**: when configuring deals, select reusable items from the Product Catalog (`/admin/products/[brand]`). Adding catalog line items automatically calculates deal value from unit prices and quantities while honoring manual unit price overrides.
- **Generate Quotes & E-Signature Tracking**: tap **Generate Quote** on a lead to produce a formal multi-line PDF quote from deal line items. You can send the quote via email or copy a secure, token-gated viewing link (`/api/quotes/[quoteId]/view`). As the prospect interacts with the quote, its status updates monotonically from `draft` → `sent` → `viewed` → `signed`.
- **Pipelines & custom stages**: deals can be routed into dedicated pipelines (e.g. Sponsorship, Media, Licensing) with custom stages, win probabilities, and close dates, without duplicating contact or company records.
- **Convert ticket estimate to a Deal**: a one-tap shortcut that pre-fills a new deal's value from the current Ticket Size estimate.
- **Deal currency**: defaults to the configured brand currency (USD for CogMap, EUR for Seyu/DVSC).
- **Forecast contribution**: once a lead has any deal, Forecast uses the sum of its deals instead of the Ticket Size estimate.
- Every lead with at least one deal shows a **DEAL** badge on its kanban card across all columns.

---

## Checklist

A per-lead to-do list, separate from the free-text Notes field — useful for a repeatable sequence of steps (e.g. "Send proposal," "Confirm budget," "Schedule demo"). Tap **Edit** under Checklist to add an item, check/uncheck items, edit their text, or remove them, then **Save**. The kanban card shows a compact "N/M" progress count once a checklist exists.

---

## Follow-ups

A scheduled reminder for a lead — set a due date and an optional note, then **Save follow-up**. This is a deliberate commitment you set yourself, different from the automatic "next step" suggestion the app computes on its own (missing contact, stale, needs verification) which still appears separately below it. **Clear** removes an existing reminder. The kanban card shows "Follow-up due today," "Follow-up Nd overdue" (in red), or "Follow-up in Nd" once a due date is set. A prospect booking a real meeting through the [Meeting Scheduler](#meeting-scheduler) sets this field automatically to the meeting time — you don't need to set it yourself in that case.

---

## Qualification

A lightweight (BANT-style) qualification checklist: Budget confirmed, Budget notes, Buying authority confirmed, Need/pain point, and a Timeline estimate. This is purely informational — filling it in (or leaving it blank) has no effect on whether a lead can move to ENGAGED or PROPOSAL; the [required fields](#required-fields-to-move-into-engaged-or-proposal) for that are still just a contact and a value proposition.

---

## Activity

A unified, time-ordered timeline of activity for this lead — internal notes, calls, outbound emails, inbound replies, and scheduled meetings.

- **Internal Notes**: tap **Add note** above the timeline to record internal notes, meeting recaps, or strategy context (up to 10,000 characters). Notes render with a distinct yellow badge, preserve multiline formatting, and attribute the author's email.
- **Logging a call**: tap **Log a call** above the timeline, select the contact called, the outcome disposition (**Connected**, **Voicemail**, **No answer**, **Busy**, **Wrong number**, **Not interested**), call duration in minutes, and optional notes.
- **Deal-Associated Activities**: both notes and calls can be tagged to a specific deal via the "Associated deal" dropdown. Entries linked to a deal display a cyan deal badge (`dealLabel` or `Deal <id>`) in the timeline. You can filter the activity timeline by deal using the "Filter by deal" selector.
- **Email History & Engagement**: outbound emails sent via cadences or one-off compose render with their canonical status badge (**Opened**, **Clicked**, **Replied**, **Sent**, **Bounced**, **Cancelled**). Inbound human replies show as **Inbound reply**.
- **Gmail & Calendar Sync**: if Google Workspace integration is connected, synced Gmail emails appear with a **Gmail** badge, and booked calendar meetings show as **Meeting scheduled**.
- **Pre-Lead Historical Correspondence Filtering**: Inbound or synced emails that predate the lead's creation date by more than 48 hours are automatically categorized as historical (`isHistorical: true`). Historical messages are hidden by default from the active timeline to prevent noise from ancient or unrelated conversations, and they never trigger cadence cancellations. When historical correspondence exists, an accessible banner appears displaying the count with a "Show" / "Hide" toggle to review older messages on demand.

### Suggested contact updates

When a lead's reply includes a signature block with a new or changed detail — a different title, a direct phone number that wasn't on file — the system never overwrites your existing contact record on its own. Instead, a **SUGGESTED CONTACT UPDATES** section appears above the Activity timeline, one card per suggestion, showing each changed field as a struck-through current value → the new suggested value (e.g. `Title: ~~Manager~~ → Director of Partnerships`).

- **Accept** applies the suggested field(s) to that contact immediately — the same update path as editing the contact by hand, so it shows up wherever that contact's details are used elsewhere in the app right away.
- **Reject** discards the suggestion. Nothing about the contact changes, and the suggestion doesn't reappear.

Nothing is ever applied without one of these two actions — a suggestion sits pending indefinitely until you review it. If a reply's sender address doesn't match any contact already on a lead, or the reply has no readable signature block, no suggestion is generated at all; the reply is still logged in Activity either way.

---

## Ticket Size

Every lead shows an automatic, estimated deal value — never a bare number typed in by an agent, always a calculated, capped figure with a stated method and confidence.

**How it's calculated**, in priority order:
1. **Per-participant pricing** — if the brand has a product priced per participant/seat for that lead's size tier, and the lead has an estimated participant count, the estimate is `rate × participants × 12 months`, discounted more heavily for bigger organizations (an Enterprise-tier org pays less per seat than a Small one, mirroring real per-seat pricing).
2. **Deal-size band** — otherwise, the brand's own configured typical deal value for that size tier (Small/Medium/Large/Enterprise), set in [Sales Settings](#sales-settings-company-setup).
3. **Smallest tier, assumed** — if the lead's size isn't set, or isn't one of the four valid values, the estimate uses whichever deal-size band the brand has configured that's numerically smallest — never the middle or largest guess, always the most conservative number available. This is clearly labeled "Smallest configured deal size — this lead's size isn't set" rather than shown as if the model actually knew the lead's real size.
4. **Not yet configured** — only if the brand hasn't set up any deal-size bands or per-participant pricing at all. Fix this in Sales Settings.

Every real estimate shows a range (low–high), never just one number, plus a confidence level (low/medium/high) and the method used. A rep can always override it manually with a reason (see [Lead Detail](#lead-detail) above) — a manual override is shown distinctly ("Manually overridden") and is never touched by any automatic recalculation afterward.

**Where the number comes from is always visible**, and one of four captions appears:
- *Modelled estimate from company-size tier/per-participant pricing · confidence* — the normal case
- *Smallest configured deal size — this lead's size isn't set...* — the fallback case above
- *Manually overridden by \<name\> — \<reason\>* — a rep's override
- *Unverified estimate — predates the firmographic estimation engine* — an old lead not yet recalculated

**Ticket-Size Calibration** (on the [Forecast](#forecast) page) shows how accurate these estimates have historically been, once enough deals have closed WON with a real deal value captured — use it to spot a tier that's consistently under- or over-estimated and adjust that tier's deal-size band in Sales Settings accordingly.

Once a lead has at least one entry under [Deals](#deals), the Forecast page uses the sum of its deals instead of this estimate — see that section for details. The Ticket Size figure keeps computing regardless, as a reference.

---

### Sales Settings (Company Setup)

Sales Settings (`/salessettings/[client]`, reached via the navigation menu) captures what a brand sells, who buys it, and how it is priced. It directly informs Ticket Size estimation algorithms, the Forecast page, and automated lead scoring.

In v2.4.291 (issues #253, #255), Sales Settings was completely refactored into a high-density 5-tab interface:

### Tab 1: Company & Team
- **Company Identity**: Company name, primary contact person, website, and primary industry.
- **Customer Types**: Checkboxes for the customer types you sell to (brand-specific list, e.g. Sports Clubs, Federations, Sponsors, Brands).
- **Assigned Sales Team & Deal Ownership**:
  - Live roster of verified sales representatives from SSO (`/api/leads/assignable-users`).
  - Toggle team members to assign them to this brand's active selling team.
  - **Default Deal Owner**: Dropdown selector to choose the primary representative who automatically owns new inbound leads.

### Tab 2: Products & Pricing
- **Product Catalog Synchronization**:
  - Displays the active status of the brand's centralized Product Catalog (`/admin/products/[brand]`).
  - Shows count of priced catalog items, active price chips, and billing models.
  - **1-Click "Sync from Product Catalog"**: Automatically imports priced catalog products into the sales settings questionnaire without manual double-entry.
  - Direct navigation button to edit or add new items in the central Product Catalog.
- **Product Lines**: Repeatable product definitions including name, description, "why they buy," buyer roles, customer sizing, pricing models, and revenue predictability ratings.

### Tab 3: Deal Sizing & Regions
- **Typical Deal Size Bands**: Expected contract value across 4 sizing tiers (Small, Medium, Large, Enterprise) plus the largest deal ever won.
  - *Note*: Every ticket size estimate is capped at 2× the largest deal ever won, so keep this number current.
- **Region Multipliers**: Optional geographic multipliers (e.g. `CEE` → `0.7`, `NA` → `1.2`) to adjust valuations by territory before capping.

### Tab 4: Sales Process
- **Sales Cycle Duration**: Typical time from first touch to close (e.g. 1–3 months, 3–6 months).
- **Approval Authority**: Key stakeholder or role required to approve purchase.
- **Purchase Frequency**: How often customers reorder (once, annually, per season, etc.).
- **Upsell Paths & Reference Cases**: Common add-ons and typical customer reference examples (contract value, duration, products purchased).

### Tab 5: Targets & Seasonality
- **Pipeline Revenue Target**: Target quota amount, currency, and period (Monthly, Quarterly, Annual). The currency set here governs all lead estimates and manually entered deals.
- **Seasonality**: Busiest business quarters (Q1–Q4) and peak calendar months.
- **Commercial Notes**: Free-text negotiation rules, pricing exceptions, and commercial guidelines.

Use `Cmd+S` / `Ctrl+S` or tap the primary **Save** button in the header. An "Unsaved changes" badge appears whenever any field is modified.

### Integrations

The **Integrations** tab or page (`/salessettings/[client]/integrations`) manages connections to Google Workspace (Gmail, Google Calendar, Google Contacts) and Calendly:

- **Multi-Account Google Connections (issue #250, 2.4.286)**:
  - Reps can connect multiple Google Workspace accounts across the brand or individually.
  - Each connected account displays its authorized email address, connection status, and granted scopes.
  - **Default Sender Designation**: Reps can designate which connected Google account acts as their default sending identity for outbound outreach and automated cadence steps.
  - **Signature Sync**: Tap **Sync Signature** next to any connected Gmail account to automatically pull your formatted HTML email signature directly from Google Workspace Settings into SLG composer preferences.
- **Google Calendar & Free/Busy Sync**: Authorizes Google Calendar API v3 for meeting availability checks and automatic booking events.
- **Google Contacts Sync**: Connects Google People API for real-time contact search, single-lead import, and workspace-level bulk contact ingestion.
- **Calendly**: API key connection for external meeting links.

## Meeting Scheduler

Once Google Calendar is connected for a brand (and its booking availability window is set in Sales Settings), every lead's detail view shows a **Copy scheduling link** button, just above the Activity tab. Click it to copy a link you can paste into an email or message — it opens a simple public page (no sign-in, works on any device) where the recipient picks an open time from your real calendar and enters their name and email.

Booking:
- Creates a real event on your connected Google Calendar, with them as an attendee.
- Logs a **Meeting scheduled** entry in that lead's Activity tab, with the time and who booked it.
- Sets that lead's "next action due" to the meeting time — the same field a manually-set follow-up reminder uses.
- Each lead's link contains a private, cryptographically random token so prospects cannot access other records.
- Concurrency-safe: Slot claims are protected by temporary claim locks. If two prospects attempt to select the same slot, the race is safely resolved without double-booking.

## Document Library

The Document Library (`/documents/[brand]`, reached from the sidebar) provides centralized asset management for sales collateral, slide decks, product briefs, and contract templates (issue #243):

- **Upload & Management**: Upload files up to 25MB (PDF, DOCX, XLSX, PPTX, images).
- **Outreach Attachment Picker**: When composing outbound emails in `OutreachComposeModal`, tap **Attach from Library** (`DocumentLibraryPickerModal`) to attach approved collateral directly to outbound emails without local file searching.
- **Fail-Closed Protection**: Deleting a document validates that it is not actively referenced by any running outreach cadence, preventing missing attachments in scheduled sequences.

## Landing Pages and Event Check-in

A landing page collects leads through a form and gives each visitor an attendee pass (badge image, contact card, calendar entry, Apple and Google wallet). Build and edit pages under **Outreach, Landing pages**; the step-by-step guide is `docs/LANDING_PAGE_BUILDER_GUIDE.md`.

**Check-in at the event.** In the page editor, **Pass & check-in** turns the scanner on, sets what a scan does (move the lead to Qualified, Engaged and so on; tags; walk-ins) and the access code staff type. Give the staff the scanner link (`/landing/[brand]/[campaign]/qrreader`, copy it from the tab). Staff tap **Start scanning** and scan each pass: green means checked in, amber means the person was scanned before, red means not checked in and says why. The lead moves on your board at once and shows a check-in note.

**If something goes wrong:** "not found" at the scanner link means the scanner is off for that page; "no access code is set" means save a code in the tab; a QR code that is not an attendee pass (a link on a poster) is refused and creates nothing; a lead already at Proposal or Won is not moved back. Event name, venue and date in the same tab are what the pass and confirmation email show.

## Outreach

Open a lead's detail view and use **Outreach** to compose a message.

1. Optionally narrow the template list by tag (pre-filled from the lead's own tags).
2. A **Battlecards** panel shows competitor positioning, proof points, and objection responses relevant to the lead — read-only reference material, never auto-inserted into your message; copy what's useful by hand.
3. Pick a template — its subject (email) or channel indicator (LinkedIn) and body fill in automatically, with placeholders like the contact's name and the organization's name already substituted using the lead's real data.
4. **Insert merge variables at cursor**: A dedicated token toolbar sits between Subject and Message containing accessible chips (`{first_name}`, `{last_name}`, `{contact_name}`, `{company}`, `{title}`, `{industry}`, `{value_proposition}`, `{country}`). Hovering over any token chip shows a tooltip previewing how that variable resolves for the current lead. Clicking or pressing Enter on a token inserts it directly at your current caret position in Subject or Message without losing focus or resetting your typing cursor.
5. Edit the message as needed, then click either **Log outreach** or (email only) **Send email**.

**Two different buttons, two different things — pick the right one:**

- **Log outreach** never sends anything — it records what you're about to send yourself, elsewhere (for tracking, win/loss attribution, and template performance reporting). You still have to actually send it — copy the text into your own email client or LinkedIn. Its busy label reads "Logging…" while it does this.
- **Send email** (email drafts only — never shown for a LinkedIn draft) actually sends the email through this app, right now, via Resend. It's irreversible: a confirmation dialog names the real recipient before it fires, and its busy label reads "Sending…". Use this when you want the app itself to deliver the message rather than sending it yourself. If sending fails (a routing rule blocks it, Resend rejects it, or a network error) an error message appears inline and nothing is silently lost — you can retry or fall back to Log outreach.

Before either button is enabled, the app checks a few eligibility rules per channel (email needs a decision-maker contact with a valid email address; LinkedIn needs a decision-maker name; both have a maximum length) and explains clearly if something's missing. A real send appears on the lead's [Activity](#activity) tab like any other outbound email; delivery/open/click status for it depends on Resend's own dashboard-level tracking setting for the sending domain (off by default) — if that's off, the send still succeeds, it just never shows as opened/clicked.

### Managing outreach templates

Go to **Reporting → Outreach Templates** for a brand. Create a template with a name, channel (Email/LinkedIn), industry (matches similar leads automatically), tags (for filtering), a subject (email only), and the body — use placeholders like `{contact_name}`/`{entity_name}` directly in the text, they're substituted automatically when a rep uses the template. Below the form, a **Template Performance** table shows each template's send volume, WON/LOST counts, conversion rate, and last-used date (a 90-day attribution window). Deleting a template isn't implemented yet — only creating and editing.

### Managing battlecards

Battlecards are competitor positioning summaries and objection responses — reference material, never auto-inserted into a message.

1. Go to **Reporting → Battlecards** for a brand.
2. Click **New Battlecard**, fill in a competitor name and positioning summary (both required), and optionally add proof points, objection/response pairs, and tags.
3. Click **Create Battlecard**. Edit an existing one via its row's Edit button; remove one via the trash icon (a confirmation prompt appears first).
4. Tags reuse the same mechanism as outreach templates — a battlecard tagged `enterprise` shows up alongside a template tagged `enterprise`, and both surface together in the Outreach panel above.

Content can't mention the other brand's product terms — the same forbidden-terms check applied to a lead's own value proposition.

### Sales Cadences (automated outreach sequences)

**What a cadence does**: a template of ordered steps (email, LinkedIn, or call), each with a number of days to wait after the previous one. Once a lead is enrolled, a daily automated check ("the tick") looks for leads whose next step is due and acts on it:

- An **email** step is sent automatically — no rep involved, no "Log outreach" click needed. This is the one channel this app actually sends on your behalf.
- A **LinkedIn** or **call** step is never auto-sent (LinkedIn doesn't offer a way to automate this safely, and a call obviously can't be). Instead, it shows up exactly like a manually-set [Follow-up](#follow-ups) — the lead's card shows "Follow-up due today" with the step's own note (e.g. "Send a personalized connection request"), and you send/call it yourself whenever you get to it. There's nothing on the card that distinguishes a cadence-driven reminder from one you set yourself.

**A lead moves through at most one cadence at a time.** Enrolling a lead that's already on a cadence is rejected — cancel it first. Declining a lead, or otherwise moving it to Lost, immediately cancels its cadence enrollment — it will never fire another step after that, cadence-driven or not.

#### Building a cadence

Go to **Reporting → Cadences** for a brand. Click **New Cadence**, give it a name, and add steps with **Add step** — each step has a channel (Email/LinkedIn/Call), a number of days to wait after the previous step, and — for an Email or LinkedIn step — a template picked from that channel's own templates (an Email step requires one; it can't be saved without it, since that's the one channel this app actually sends). A LinkedIn or Call step can carry a reminder note instead, shown on the lead's card when that step comes due. Steps run in the order they're listed — there's no drag-to-reorder yet, only add/remove.

The **Enabled** toggle is off by default and its own copy always says plainly what turning it on does — "Disabled — no message will ever be sent automatically" vs. "Enabled — sending real, automated messages to enrolled leads." Leave it off while you're still drafting a cadence's content; turn it on only once you're ready for it to actually run. The cadence list shows each template's step count, status, and how many leads are currently enrolled on it, so you can see real impact before editing or disabling one.

Deleting a cadence that still has leads enrolled on it is blocked with a clear count — cancel each lead's enrollment first (from that lead's own detail view, below), or disable the cadence and let the next day's tick clear them automatically (see "Safely disabling a runaway cadence" below).

#### Enrolling and cancelling a lead

Open a lead's detail view and scroll to the **Cadence** section.

- **Not enrolled**: pick an enabled cadence from the dropdown and click **Enroll**. If the brand has no enabled cadences yet, this section says so and links straight to the builder page instead of showing an empty, unexplained dropdown.
- **Enrolled**: shows the cadence's name, which step it's on ("Step 2 of 4 · LinkedIn touch"), and when the next step is due — using the same red/orange/dimmed overdue-vs-upcoming coloring as [Follow-ups](#follow-ups). A **Cancel cadence** button stops it; you'll be asked to confirm, since this is a real action that stops future automated sends for that lead. Cancelling clears immediately — reload the page and the Cadence section correctly shows "not enrolled" again, it isn't just an optimistic UI state that reverts on its own.

**Safely disabling a runaway cadence**: if a cadence is misbehaving (wrong template, sending too often, anything you want to stop immediately), flip its **Enabled** toggle off in the builder. Each enrolled lead's own step gets cleared the next time that specific lead's step comes due (not uniformly the very next daily tick for everyone) — so a lead disabled mid-cadence can sit enrolled, quietly, until its own due date arrives, at which point it's cleared rather than skipped silently forever. Nothing keeps firing, and nothing is left stuck forever, but clearing isn't same-day for every enrolled lead.

### Automation Rules

Go to **Reporting → Automation** for a brand. Simple "when X happens on a lead, do Y" rules — no visual builder, just a form: pick a trigger (a lead was created, a lead moved to a specific column, or a lead has gone N days with no activity), pick an action (set a follow-up reminder, apply a tag, or log a note on the lead), name it, and save.

- **Lead created** and **Lead moved to column** rules run immediately, the moment that event happens — no waiting for a daily check. A move that's blocked by the [required-fields gate](#required-fields-to-move-into-engaged-or-proposal) never triggers a rule, since the move itself never actually happened.
- **No activity for N days** rules are checked once a day (a separate daily check from the Cadences one above). A lead that's still stale the next day fires again; checking it again later the same day never re-fires it, so this doesn't create daily noise on a reminder/tag you already set.
- The **Enabled** toggle is off by default, same safety rail as Cadences — a new rule must be explicitly turned on before it does anything. The rule list shows how many times each rule has actually fired and, for a daily-check rule, when it was last checked, so you can confirm a rule is really running before trusting it.
- This is a v1: no rule chaining (an action a rule takes never itself triggers another rule) and no per-user assignment trigger/notification yet (this app doesn't have user-assigned leads in a way this engine can hook into) — see [Known Issues and Limitations](#known-issues-and-limitations).

### Contacts

Go to **Reporting → Contacts** for a brand to view a full-width, high-density directory of every contact across that brand's leads. The layout utilizes the entire screen real estate with a compact application toolbar and 8 sortable columns:
- **Contact Name**: Contact's full name, with any secondary/alternative email address displayed underneath.
- **Company / Lead**: Prominent clickable badge for each associated lead or account — clicking opens that lead's detail modal in the pipeline board directly without losing context.
- **Title**: Job title and seniority.
- **Buying Role**: Role classification badge (*Economic Buyer*, *Champion*, *Decision Maker*, *Influencer*, *Blocker*), keeping risk signals and key buyers clearly visible.
- **Email**: Clickable `mailto:` link for immediate outreach.
- **Phone**: Clickable `tel:` link for direct dialing.
- **LinkedIn**: 1-click profile launcher opening verified LinkedIn URLs in a new tab.
- **Status**: CRM lifecycle status badge (*Prospect*, *Lead*, *Active*, *Customer*, *Inactive*).

**Search & Filters**:
- Use the search bar to filter instantly across contact name, company name, job title, email, and phone number.
- Filter by **Buying Role** or **CRM Status** using the quick-filter dropdowns in the toolbar.
- Click any sortable column header (Name, Company, Title, Buying Role, Email, Status) to toggle ascending/descending order.
- **Export CSV** downloads a filtered or full CSV snapshot matching the active search and filter criteria.
- On mobile viewports, the view gracefully transforms into high-density contact cards (`renderMobileCard`).

### Product Catalog

Go to **Reporting → Product Catalog** for a brand to manage priced, reusable line items reps can attach to deals — name, unit price, currency, pricing model, and an active/inactive flag. This is separate from Sales Settings' own product list (which stays a qualitative "what/who/why" questionnaire feeding pipeline estimation); the catalog is the pricing-facing structure a deal's line-item picker actually reads from. "Add product" opens a form; editing an existing row reuses the same form pre-filled. Deactivating a product (the toggle in its row) removes it from the picker for new deal lines without breaking any deal that already references it; deleting a product still referenced by a deal is refused with a message naming which deals reference it — deactivate instead.

On a lead's Deals section, "Build from catalog" switches a deal from typing a bare value to picking one or more catalog products (quantity + an editable, catalog-price-prefilled unit price per line) — the deal's value becomes the live running total shown as lines are added. Only active products in the deal's own currency are offered for a new line; a deal's already-saved line still shows even if its product was later deactivated.

### Accounts

Go to **Reporting → Accounts** for a brand to see every parent organization with at least one linked lead, grouped by the lead's `parentOrgId` field (set via the taxonomy classification process, not manually) — e.g. one federation with several separate business-unit leads (per sport, per gender, per youth/first-team unit). Each row shows the organization's name, its relationship-to-parent chips (owned/operated/licensed/franchise/affiliate/partner/unverified), how many leads it has, a rollup value, and its most recent activity; click an organization to open a detail view listing every lead under it, each linking straight to that lead's own detail modal.

This is a read-only, computed view — there's no separate Account record to create or edit; a lead with no `parentOrgId` set simply never appears here. **A real limitation, not a bug**: grouping matches the exact `parentOrgId` string, so two leads for the same real-world organization that ended up with two different `parentOrgId` values (a typo, a casing difference) show up as two separate rows here rather than one — reconciling that is a planned future phase, not something this view does today. The rollup's pipeline figure is shown in the brand's own currency and its won figure always in USD (leads whose own estimate currency doesn't match the brand's are left out of the pipeline sum rather than silently converted) — see `docs/ARCHITECTURE.md`'s Accounts section for the full reasoning.

---

## Forecast

Reached via **Reporting → Forecast** for a brand. Shows, top to bottom:

- **Concentration risk warning** (only if triggered) — e.g. "42% of weighted pipeline value is in the top 1 deal — 'Acme Corp' alone is $120,000," flagging that the forecast is overly dependent on one client.
- **Pipeline Coverage** — weighted pipeline value ÷ your Sales Settings revenue target, labeled "Healthy coverage" / "Below healthy range" / "Above healthy range." If no revenue target is set, this shows a prompt to go set one in Sales Settings instead of a number.
- **Forecast Calibration** — compares the hand-picked close-probability per stage against what real WON/LOST history actually shows, with a toggle to switch the whole forecast between **Static** (hand-set) and **Calibrated** (real-history-driven) mode. A stage needs at least 20 closed deals before its calibrated rate is trusted; until then, the static rate keeps being used for that stage even in Calibrated mode.
- **Ticket-Size Calibration** — see the [Ticket Size](#ticket-size) section above.
- **Pricing by Company** (Seyu only) — per-client pricing terms and estimated annual value, plus a grand total.
- **Pipeline / By Tier / By Model** (CogMap and DVSC, which reuses CogMap's own deal-size-band model — not Seyu) — dollar value per pipeline stage, per company-size tier, and per revenue model.
- **Forecast Category** — a second, additive total alongside the stage-weighted one above (never a toggle between the two): every lead's Pipeline / Best Case / Commit / Closed bucket, each with its own weighted total. A lead's category defaults from its kanban stage (see [Lead Detail](#lead-detail) below for how to override it) — Closed leads count at their real WON/LOST outcome, not a flat weight.
- **Pipeline Weights** — editable close-probability percentages per stage, with Save — this is what feeds every "static" probability used above.
- **Quota Attainment** — pick a period (monthly/quarterly/annual) to see real closed-won revenue against a quota target for yourself, or (if you're a brand admin) for any rep, plus deals-closed count and % to quota. Only a brand admin sees the "Set quota amount" control, since setting someone else's target is an admin action.
- **Export CSV** button (top of page) — downloads the current brand's pipeline per-column revenue/probability/weighted-revenue breakdown as a spreadsheet, matching the numbers shown on the page (fixed 2.4.92 — it previously always exported CogMap's data regardless of which brand's page you clicked it from).

---

## Metrics Dashboard

Switch to Metrics via the hamburger menu's View section (or `?view=metrics`), for a brand. Shows:

- **Total Leads / Avg ICE Score / Success Rate** summary tiles
- **ICE Score Distribution** — a bar chart of how many leads fall into each score bucket
- **Pipeline Distribution** — counts and percentages per kanban stage
- **Quality Status** — Verified / Checked / Draft breakdown
- **Decline Reasons** — filterable by industry/sport-sector/region and by time period (all-time/30d/90d/this quarter), showing which decline reasons dominate in a given slice
- **Regional Breakdown** — US/CEE/MENA counts
- **Pipeline Velocity** — average and median days a lead spends moving from one stage to the next, over a rolling 30-day window, with a trend arrow versus the prior 30 days. A stage-to-stage pair with too few samples shows as low-confidence rather than a misleadingly precise number.
- **"What Worked" — Outcome Correlation** — two read-only tables: which industries convert best (WON vs. LOST, all-time), and which of your saved search queries produce leads worth keeping (accept rate). Both suppress a rate as "Insufficient data" below 10 samples. The search-query table is global across all brands, not brand-specific.
- **Lead Source** — leads and win rate grouped by the `source` field (see [Lead Detail](#lead-detail)); leads with no recorded source are grouped under "unknown" rather than dropped.

---

## Reports & Template Gallery

Go to **Reporting → Reports** for a brand when Metrics' fixed set of views doesn't answer your question — e.g. "leads by industry, WON only, last quarter."

### Starter Report Templates & Gallery (issue #251, 2.4.289)

Instead of building complex aggregation pipelines from scratch, operators can bootstrap analytics using the **Report Template Gallery**:
- Tap **Template Gallery** in the Reports header to open `ReportTemplateModal`.
- Browse 6 pre-configured, tested CRM report templates:
  1. *Pipeline Velocity*: Average days in stage grouped by stage transitions.
  2. *Lead Generation by Source*: Inbound lead volume and conversion rates grouped by acquisition channel.
  3. *Win/Loss Rate by Industry*: Won and lost counts across industry verticals.
  4. *Rep Quota Attainment*: Target attainment rates grouped by sales representative.
  5. *Sales Cycle Duration*: Days from discovery to closed-won deals by company size tier.
  6. *Stale Deals Breakdown*: Active deals exceeding 30+ days without correspondence.
- Tap **Use Template** on any card to pre-fill the report builder form with validated metrics, group-by dimensions, filters, and chart configurations.
- Tap **Seed All Recommended Reports** to instantly populate your brand workspace with all 6 starter reports.

### Custom Ad-Hoc Reports

Click **New report**, then:
1. Pick a **metric**: lead count, average ICE score, win rate, or decline count.
2. Optionally **group by** up to 2 dimensions (industry, sport/sector, region, source, pipeline stage, decline reason, quality status).
3. Optionally add up to 5 **filters** (a dimension equals a value, or is one of several values).
4. Pick a **date range**: all time, the last N days, or a fixed start/end date.
5. Pick a **chart type**: table, bar, or line.
6. Name it and **Save**.

Once saved, click **Run** on the report's row to see the result. A win-rate or average-ICE group with fewer than 10 leads shows "Insufficient data" rather than a misleading number — the same rule the Metrics dashboard already follows.

### Scheduling

Open a saved report, turn on **Schedule recurring delivery**, pick a frequency (daily/weekly/monthly), a time (UTC), and one or more recipient email addresses, then save. The report re-runs and emails its current result to every recipient at each due time — a plain summary table, not a rendered chart. A schedule stays off until you explicitly turn it on; turning it off stops delivery immediately without deleting the report. The saved-reports list shows a "Scheduled" badge and each report's last-run time/status.

A report always runs against exactly one brand's own leads — there is no cross-brand reporting.

---

## Search Learning

Switch to Search Learning via the hamburger menu's View section (or `?view=search`), for a brand. A read-only report — nothing to click or filter — answering "which search terms, domains, and saved queries are actually finding leads I keep, versus wasting my time?" Shows Total Search Runs, Average Success Rate, Last Updated, a **Top Queries** list (with accepted/declined counts and success %), **Top Terms** and **Top Domains**, and **Recent Queries**. This data is fed automatically every time you accept or decline a lead, and — unlike everything else in this app — is not scoped per-brand; it's shared globally.

---

## Admin Tools (Super Admin Only)

These six pages only appear in the hamburger menu, under **Admin**, for the app's designated super admin(s) — configured outside this app entirely (an environment variable listing specific email addresses), not something any in-app control grants.

### Clients

Add a new client/brand — no code deploy required (issue #196, built on the Mongo-backed brand registry from issue #195). Fill in a slug (used in URLs and internally), display name, reporting currency, and — if you have the client's onboarding questionnaire answers in hand — their own name/competitor terms (this automatically keeps every other client's content from ever mentioning them by name, and vice versa) and any of the optional fields (aliases, forecast model, sales vocabulary, outreach from-address). The new client appears immediately everywhere in the app — navigation, Sales Settings, Forecast, lead creation, the Users & Access grant grid — with no further setup beyond that.

**Forecast model** defaults to "Standard (deal-size bands)," which works for any client whose deal value comes from typical dealSize tiers or per-deal values — this covers the normal case. "Custom" is only for a client with a genuinely different pricing shape (like Seyu's per-company pricing); picking it flags the need but does not build the model — a developer still has to implement it, and the client's Forecast page shows no data until that happens.

Two things this page does **not** do: grant any user access to the new client (still a separate step below, under Users & Access) or provision the client in the external lead-discovery/enrichment system (a separate, out-of-repo step).

### Users & Access

Every person who has ever signed in via SSO appears here automatically (there's no way to pre-add someone — they must sign in at least once first) with a dropdown per brand: **No access / User / Admin**. Change a dropdown to instantly grant or revoke that person's access to that specific brand. A super admin's own row is shown for visibility only and can't be edited here — their access is controlled entirely by the environment configuration, not this table.

**Linked Mailboxes & Manage Aliases Modal** (issue #271, v2.4.306): The User Access table displays a **Linked Mailboxes** column showing all email addresses unified under that user's SSO account. Clicking the edit button opens `<ManageAliasesModal />`, where super-admins can view, add, or remove secondary email aliases (e.g. `office@seyuselfies.com`, `coo@seyuselfies.com`, `moldovancsaba@gmail.com`). Inbound and outbound correspondence across all configured aliases are automatically integrated into that user's personal My Inbox stream.

**Communication Center & Inbox Scoping Policy** (issue #271, v2.4.306): Above the user table, administrators can configure brand-level inbox visibility policies:
- **Include Assigned Lead Threads (`includeAssignedLeadThreads`)**: When disabled (default: Strict Mailbox Only), reps strictly only see emails where their own linked mailboxes are participants (`From:`, `To:`, `Cc:`), shielding colleague emails on assigned leads. When enabled, reps can view all thread history on leads assigned to them.
- **Include CC Threads (`includeCcThreads`)**: When disabled (default: Direct Participation Only), threads where a user is only on CC are excluded from their personal inbox to prevent management courtesy copies from cluttering the queue. When enabled, CC threads are included.

### Teams

Group users within one brand and designate one or more **managers** — a manager then sees, via the pipeline's "My Team" scope (below), the leads assigned to themselves and to every current member of a team they manage, without needing full brand-admin access. Pick a **Brand** at the top (a team never spans brands), type a name under **New team name** and click **Add team**, then use the **Members** and **Managers** pickers on that team's row to add people — both draw from everyone who already has access to the selected brand under Users & Access. A person can be a member of one team and a manager of another at the same time; there's no inheritance between them — a manager only ever sees their own directly-assigned team's members, never a member's own team. **Delete** removes a team immediately (with a confirmation, since it instantly narrows its managers' visibility) — it does not touch anyone's brand access or their leads' assignments, only who can see them via "My Team".

A member who loses brand access while still listed on a team keeps showing up in that team's "My Team" view (their historic leads stay visible to the manager for review) — this is intentional, not a bug; remove them from the team explicitly if that's not wanted.

### Duplicate Review

Click **Scan for duplicates** for a brand to compare leads by name similarity — gated on matching activity (a lead's controlled `sportCode` when set, 2.4.109, otherwise its free-text `sport_or_sector`; two leads with different or unknown sports/sectors are never flagged, even with identical names) — and file new candidate pairs for review (capped at the 5000 most recent leads per scan — if the brand has more, a notification says the scan was truncated). The notification after each scan also says how many candidate pairs are still awaiting a decision; re-scan after a review session to see that number fall. Domain match is shown as extra context on a flagged pair, never a reason to flag one by itself. Use the **Status** switcher (Pending / Confirmed / Dismissed / Merged) to move between stages — a pair leaves the Pending list the moment you decide on it, so Confirmed is where you'll find pairs waiting to be merged.

On a **Pending** pair: **Not a duplicate** (dismiss, no further action) or **Confirm duplicate** (moves it to the Confirmed list).

On a **Confirmed** pair: **Merge**. This opens a screen that:
- Combines contacts, tags, deals, and checklist items from both leads automatically — nothing is dropped.
- Only asks you something when the two leads genuinely disagree on a field (e.g. different value propositions, or one says Won and the other says Lost) — pick which value to keep for each. If the two leads don't actually conflict on anything, there's nothing to pick — just confirm and it's done.
- Lets you pick which of the two leads survives (a suggestion is pre-selected, based on which is further along the pipeline) — this only controls bookkeeping like sort order, not which values end up in the final record.
- On mobile, walks through one disagreement at a time with a progress indicator; on desktop, shows them all in one list.

**Merging is permanent.** The losing lead is deleted, not archived — there's no undo. Its outreach and outcome history moves onto the surviving lead, so nothing is lost, but the merge decision itself can't be reversed. Only merge a pair you're genuinely confident is the same organization.

### Prompt Editor

Edit the text instructions that drive the autonomous research agent for a brand/tenant — separate tabs for **Discovery** (finding new leads) and **Enrichment** (adding detail to existing leads). Changing and saving the prompt text directly affects the agent's future runs, not just documentation. Each tab also has its own **Enabled** switch, turning that operation on/off for the tenant immediately (separate from saving the prompt text itself) — if the toggle fails to save, the switch reverts and shows an error rather than displaying a false "on" state.

### API Keys

Issue a revocable credential for a machine integration (a script, an external tool) that needs to call this app's lead API for one specific brand, without handing out the one shared key every other integration also uses. Pick a **Brand**, click **Create key**, give it a name (e.g. `research-agent-cogmap`) and a scope — **Read only** or **Read + write** — and click **Create**. The raw key is shown exactly once, right after creation; copy it immediately, since it's never shown or retrievable again after you close that screen (only its first few characters stay visible afterward, to tell keys apart). Paste it into the integration's own configuration as an `x-api-key` header.

**Revoke** kills a key immediately and permanently — the integration's very next request fails, and there's no way to restore a revoked key, only issue a new one. **Currently this app's own existing integrations (the research agent, its scheduled jobs) do not use these keys yet** — they still authenticate with the app's original shared key, unchanged, until that migration is separately planned and carried out; a key issued here today only grants access to this app's own core lead API, nothing else.

---

## Mobile / PWA

The app can be installed as a Progressive Web App (add-to-home-screen from your browser's share/menu) — pinch-zoom is intentionally locked to prevent accidental zoom while scrolling the board. A **back-to-top** button appears bottom-right once you've scrolled down any page, and returns you to the top with one tap.

---

## API Integration

Base URL: `https://sales.haho.ai`

**Auth:** every lead endpoint below (`GET`/`POST`/`PATCH /api/leads`, `GET /api/leads/columns`, `PATCH /api/leads/bulk`, `GET`/`DELETE /api/leads/[id]`) requires either an `x-api-key` header (shown below) or an authenticated browser session with access to the requested `brand`. There is no unauthenticated read path. The same session-or-key rule covers Sales Settings (`/api/sales-settings/[brand]`) and the product catalog (`/api/products/[brand]`) since 2.4.226 (issue #226; both were open before). `GET /api/outcome-logs` and `GET /api/outreach-logs` need `x-api-key`; nothing in the app calls them. Since 2.4.227 (issue #227) outreach send/log, templates, cadences, automation rules and battlecards also take the session-or-key rule; they need `?brand=` (for battlecards it is required, not defaulted). Before that their saves needed `x-api-key`, so they failed with 401 for every browser user. `POST /api/leads` previously required `x-api-key` exclusively (only the research agent ever called it); as of 2.4.96 it accepts a browser session too, so the in-app **Add Lead** button (see [Add Lead](#add-lead)) can call it directly — the `x-api-key` path is unchanged for existing callers. **`PUT /api/leads/[id]` is the one exception**: it requires an API key, never a session — it's the research agent's own enrichment path and has no in-app browser caller (corrected during the 2026-07-27 documentation audit; previously grouped in with the session-accepting endpoints above). It accepts the shared key or, since 2.4.232 (issue #220), a read-write scoped key for that brand from `/admin/api-keys`, so the research agent can move to per-brand keys. Every request that still uses the shared key is counted on `/admin/api-keys` under "Shared key usage".

The same dual `x-api-key`-or-brand-session contract also covers `GET /api/search` (brand-specified mode), `GET /api/boards/[brand]`, `GET /api/forecast/export`, `GET /api/metrics`, `GET /api/metrics/by-source`, `GET /api/metrics/decline-reasons`, `GET /api/win-rates`, and `GET /api/ticket-size-calibration` — all of the UI's own Forecast/Metrics-page data calls (fixed, issue #192; these had no auth check at all before). `GET /api/search` with **no** `brand` (cross-brand search) requires a super-admin session specifically — `x-api-key` does not bypass it, since no single brand grant covers "every brand at once" and no real in-app caller uses this mode. `PUT /api/settings` and `POST /api/search-learning` are global (not brand-scoped) and require `x-api-key` or *any* authenticated session, not brand access specifically — `GET /api/settings` and `GET /api/search-learning` remain unauthenticated, matching `/api/lead-taxonomy`'s existing read-only-non-sensitive-data precedent.

### Read Leads
```bash
curl "https://sales.haho.ai/api/leads?brand=cogmap&limit=100" \
  -H "x-api-key: YOUR_API_KEY"
```

### Create Lead
```bash
curl -X POST "https://sales.haho.ai/api/leads?brand=cogmap" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{
    "entity_name": "Example Club",
    "url": "https://example.com",
    "country": "US",
    "region": "US",
    "sport_or_sector": "Soccer",
    "size": "Medium",
    "contacts": [
      {"name": "Jordan Smith", "title": "Academy Director", "email": "jordan@example.com", "phone": "+1 555 0100", "isDecisionMaker": true}
    ],
    "address": "New York, NY",
    "value_proposition": "SLG can help...",
    "pro_for_organization": ["Benefit 1", "Benefit 2"],
    "con_for_organization": ["Objection 1"],
    "kanbanColumn": "DISCOVERED",
    "ice": {"impact": 5, "confidence": 5, "ease": 5}
  }'
```

### Action Lead
```bash
curl -X PATCH "https://sales.haho.ai/api/leads?brand=cogmap&id=<LEAD_ID>" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"action":"ACCEPT"}'
```
(The app's own browser UI calls this same route via its authenticated session instead of an API key — see the Auth note above.)

### Update Lead
```bash
curl -X PUT "https://sales.haho.ai/api/leads/<LEAD_ID>?brand=cogmap" \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_API_KEY" \
  -d '{"contacts": [{"name": "New Name", "isDecisionMaker": true}]}'
```

As of 2.4.109 this same call also accepts the controlled-taxonomy fields (`sportCode`, `orgTypeCode`, `businessUnitCode`, `genderCode`, `demographicCodes`, `competitionLevelCode`, `cityName`, `parentOrgId`, `parentOrgName`, `relationshipToParent`, `canonicalLeadName`) — see [Lead Taxonomy](#lead-taxonomy) below for where the valid values come from. `parentOrgId` and `relationshipToParent` are surfaced directly in the rep-facing [Accounts](#accounts) view (`/accounts/[brand]`).

### Lead Taxonomy
```bash
curl "https://sales.haho.ai/api/lead-taxonomy"
```
No auth required. Returns the current controlled vocabularies (`sportCodes`, `orgTypeCodes`, `businessUnitCodes`, `genderCodes`, `demographicCodes`, `competitionLevelCodes`, `relationshipCodes`, `sportAliases`) as JSON — the same values `PUT /api/leads/[id]` validates the fields above against. This is what the enrichment agent's prompt (see `docs/LEAD_ENRICHMENT_GUIDE.md`) fetches before classifying a lead, so the values it writes are always current.

### Health Check
```bash
curl "https://sales.haho.ai/api/health"
```

### Outreach Analytics
```bash
curl "https://sales.haho.ai/api/outreach-templates?brand=cogmap&mode=analytics" \
  -H "x-api-key: YOUR_API_KEY"
```

---

## Admin Endpoints

- `GET /api/admin/cron-status` — cron run health and counts (`x-api-key` required)
- `GET/POST /api/admin/automation-tick` — daily automation-rule check for "no activity for N days" rules; a "lead created"/"lead moved to column" rule fires immediately instead, not from this endpoint (`x-api-key` required for the manual `POST` re-trigger; Vercel Cron authorizes the scheduled `GET`)
- `GET /api/admin/data-hygiene` — malformed lead counts by brand (`x-api-key` required; `?brand=` narrows it)
- `GET /api/admin/data-hygiene/country?brand=<brand>` — how many of a brand's leads have a country that disagrees with their address (`x-api-key` required). Returns counts per reason and up to 20 leads for one reason (`&reason=mismatch` by default, `&offset=20` for the next 20). Read-only: fix each lead's `country` by hand after checking it
- `POST /api/admin/ticket-size-backfill` — recompute Ticket Size across a brand's leads (dry-run by default, `{apply: true}` to commit) (`x-api-key` required)
- `GET /api/admin/inbound-unresolved` — read-only report of inbound mail the webhook stored with `brand: 'unresolved'`, re-resolved through brand aliases: rows per brand, day and receiving address, how many came from a lead's contact, and for each such lead whether a cadence is active and how many automatic sends followed. Its `stored` list gives, per brand, source and type, the rows the same window does hold as stored email activity, so an empty result can be told apart from a mailbox that receives nothing; each group carries a digest of its provider message ids, equal for two brands that hold the same messages (one mailbox connected to both), a digest of its connections, and the brand suffixes found on the ids. `provider=1` also reads the mail provider's own received list (up to 1,000 newest) and counts, per brand, what was received and what the webhook never stored; `provider.checked: false` means the list could not be read and its counts say nothing. Optional `since=<ISO date>` and `limit=<rows>`. The report writes nothing. Without `brand` it covers every brand and needs the shared admin `x-api-key`; with `brand=<slug>` it covers that brand only and also accepts that brand's scoped key with read scope
- `POST /api/win-rates/recalculate` — force a Forecast Calibration recompute (`x-api-key` required)
- `GET /api/stats` — legacy, brand-agnostic totals/column-counts/region-breakdowns/forecast data. `x-api-key` required (fixed, issue #178 — previously had no auth check at all). Not called by any UI in this app; superseded by the per-brand `GET /api/boards/[brand]` the real Forecast page actually uses.
- `GET /api/boards` — legacy, brand-agnostic board/tenant config list. `x-api-key` required (fixed, issue #178 — same prior gap). Same "not called by any UI" note as above.

There is no browser button for any of them — the browser has no safe way to hold an `x-api-key` secret, so these are for API/CLI/cron use only, consistent with the rest of this app's `x-api-key`-gated admin routes.

---

## Known Issues and Limitations

- Full `next build` may OOM in limited local/sandboxed environments; use `tsc --noEmit` for type verification there. Vercel's production build environment is unaffected.
- Some leads (a real, ongoing minority — confirmed in production: dozens per brand) have a `size` value that's missing, or free text instead of one of the four valid tiers (Small/Medium/Large/Enterprise) — usually from research-agent writes that predate the current enum enforcement, or a size description rather than a size tier. These leads still get a Ticket Size estimate (the smallest configured tier, clearly labeled — see [Ticket Size](#ticket-size)), but their Metrics/Forecast tier-breakdown numbers group under "Unknown" rather than a real tier. Editing the lead's `size` field to a real tier value corrects this.
- The desktop trackpad/wheel scroll routing over the kanban board operates via a dual-zone hybrid (2.4.262): hovering over a column header pans columns horizontally via GDS's native `columnPanZone="header"`, while hovering over cards or empty board space routes vertical-dominant gestures directly to `window.scrollBy()` via an app-level non-passive wheel listener (`lib/desktop-scroll-passthrough.ts`). This explicitly prevents Chromium desktop browsers from trapping vertical wheel gestures in Mantine's horizontal ScrollArea viewport, while keeping touch devices and mobile PWAs 100% native.
- There is no country filter in the UI (corrected during the 2026-07-27 documentation audit — this bullet previously described one that doesn't exist; `FilterBar.tsx` filters only on region and industry). The real, permanent limitation: `country` was validated on write but silently never persisted or editable anywhere in the app until 2.4.98 fixed it — every lead created before that fix has no recoverable `country` value (there was nothing to backfill it from; the field was simply never stored). 1,730 CSV-imported leads from the same date were backfilled as part of that fix, but any other pre-2.4.98 lead's `country` is permanently blank unless corrected manually.
- Outreach template deletion isn't implemented — only create and edit.
- Deals only affect the CogMap-style Forecast pipeline (`ticketSizeEstimate`-based revenue) — this includes DVSC too, since DVSC reuses CogMap's own deal-size-band forecast model (issue #148). Seyu's forecast is built entirely from its own `pricingByCompany` data and doesn't yet look at a lead's Deals — a Seyu deal is saved and shown on the card/detail, but won't change Seyu's Forecast numbers.
- Follow-up reminders and the Win probability figure are shared across the whole team, not per-rep, even though leads themselves can now be assigned to an individual (see [Lead Detail](#lead-detail)'s Assignment control) — there's still no personal "my follow-ups" queue scoped to just your own assigned leads.
- Automation Rules' `lead_assigned` trigger type exists in the schema/API but is rejected if you try to enable it — a rule that fires on a lead being (re)assigned, or notifies the specific person it's assigned to, is real future scope, not yet built (see [Automation Rules](#automation-rules)).
- Qualification fields are informational only and can't yet be required before a lead moves to ENGAGED/PROPOSAL.
- Duplicate-lead merging (2.4.97) is permanent — the losing lead is deleted, not archived, with no undo. It was verified via a real database-backed test suite and a live dev-server smoke check, but the authenticated click-through (opening the merge screen and confirming a real merge as a signed-in super admin) hasn't been walked through in a browser yet — the first real merge should be watched closely.
- **Controlled sports-industry taxonomy fields (`sportCode`, `orgTypeCode`, `businessUnitCode`, etc.)**: `parentOrgId` and `relationshipToParent` are surfaced via the [Accounts](#accounts) directory (`/accounts/[brand]`). Other raw classification codes (`sportCode`, `competitionLevelCode`, etc.) are written by the enrichment agent and evaluated in API queries, without standalone lead-detail inline editing. Backfill onto existing leads (issue #132) is underway — as of 2.4.166, ~89% of leads have `sportCode` set (mechanical, from existing free text) but only ~5% have the rest of the fields (`orgTypeCode` etc., which need real per-lead research, not a mechanical migration). See `docs/LEAD_TAXONOMY_MIGRATION_PLAN.md` for current numbers.
- **Kanban Board Resilience**: Individual cards are isolated in dedicated error boundaries (v2.4.309). If legacy or malformed records contain invalid fields, only the affected card displays a localized fallback chip (`Card unavailable`), preventing board-level crashes.
- **Gmail Thread 404 Recovery**: When replying to conversations in the Unified Inbox, stale or foreign Google thread IDs automatically retry via RFC 2822 threading headers (v2.4.308) without dropping the outbound message.

---

## Escalation

If the board is empty or health checks fail:
1. Check `/api/health` for database and latency status.
2. Check `/api/admin/cron-status` for agent run health.
3. Review MongoDB Atlas connectivity and network access.
4. Inspect Vercel deployment logs for build or runtime errors.
