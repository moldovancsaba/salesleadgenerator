# Contact Lists as a Source

Reference documentation for the staged contact-list import workflow (parent issue #398, deliverables #399–#407).

## Goals
1. **Update existing contacts** safely with preview, verified-field protection, field provenance (`list_import`), and per-import revert.
2. **Find new fitting leads** using per-workspace `fitCriteria` in Sales Settings, staged in a review queue with one-click approval into `DISCOVERED`.
3. **Scale** to vCard (`.vcf`), paginated Google Contacts bulk imports, and scheduled research-agent seeding.

## Architecture

### Phase 1 — Matching Engine (`lib/contact-list-match.ts`, issue #399)
A pure, database-free module that normalizes incoming rows, deduplicates within a file, and matches against existing workspace leads.

**Normalization**
- Emails: lower-cased and trimmed; `secondaryEmail` cleared if identical to primary.
- Phones: E.164 via `normalizePhone`; fragments shorter than 7 digits are discarded.
- LinkedIn: canonical `https://www.linkedin.com/...` URL with query/hash/trailing slash stripped.
- Domains: registrable root domain (eTLD+1) excluding free-mail providers and shared platforms.
- Names: Title Case via `toNameCase`.

**Role Addresses**
- Generic addresses (`info@`, `sales@`, `contact@`, `office@`, `support@`, etc., plus `isBulkSenderAddress`) never establish a person identity. They match at the organization level instead (`update_org`).

**In-File Deduplication**
- Person rows collapse on non-role `email`, E.164 `phone`, or canonical personal `linkedin`.
- Org-only rows collapse on registrable `companyDomain` or normalized `company` name.
- Missing fields merge from later duplicates; disagreeing non-empty values are recorded in `conflicts[]` and never silently dropped.

**Match Order**
1. **Person match:** exact non-role `email` (primary or secondary) → exact E.164 `phone` → exact canonical `linkedin`.
   - 1 hit → `update_person`.
   - 2+ hits → `ambiguous` (never guessed).
2. **Organization match:** exact registrable domain (excluding domains shared by 3+ leads) → fuzzy company name (`similarity >= 0.86`).
   - 1 domain hit → `add_person_to_org` (when row has person identity) or `update_org`.
   - 2 domain hits → `ambiguous`.
   - Fuzzy name hit → `possible_match` (requires manual review).
3. **Otherwise:** `new`.

### Phase 1 — Staging Store & API (`app/lib/contact-list-store.ts`, issue #400)
Uploaded contact lists are staged before any lead record is modified:
- Collections: `contact_lists` (metadata, status, `rowCount`, `lastSummary`) and `contact_list_rows` (unique `{ listId, rowIndex }`).
- Limits: max `500` rows per chunk, max `20,000` rows per list.
- Routes (all guarded by `requireBrandAccessApi` and scoped by `brand` + `tenantId`):
  - `GET /api/contact-lists?brand=<brand>` — list staged/applied imports.
  - `POST /api/contact-lists` — create a staging list.
  - `GET /api/contact-lists/[id]?brand=<brand>&includeRows=1&page=1&pageSize=100` — read metadata and paginated rows.
  - `DELETE /api/contact-lists/[id]?brand=<brand>` — delete list and staged rows.
  - `POST /api/contact-lists/[id]/rows` — idempotent chunked upsert by `rowIndex`.

### Phase 1 — Apply Engine, Provenance & Revert (`lib/contact-list-apply.ts`, `app/lib/contact-list-apply-store.ts`, issue #401)
- Added `list_import` to `VERIFICATION_METHODS` (`"Imported from a contact list"`).
- `POST /api/contact-lists/[id]/apply` defaults to `dryRun: true` and returns exact `before`/`after` field diffs.
- Update policy: `mode: 'fill_blanks'` (default) or `'overwrite'`, `protectVerified: true` (default — skips fields verified by any method other than `ai_generated` or `list_import`), `allowAddPersonToOrg: true`.
- Every real apply writes durable records to `contact_list_changes` (no TTL).
- `POST /api/contact-lists/[id]/revert` restores only fields whose current value still matches `after`, removes added contacts if unchanged, and reports skipped fields edited after import.

### Phase 1 — Import Wizard Pages (`/contacts/[brand]/lists`, issue #402)
- Full-page workflow (no modal):
  - `/contacts/[brand]/lists`: CSV/TSV upload, auto-mapped column dropdowns (`lib/contact-list-columns.ts`), 3-row sample preview, chunked upload progress, and import history table.
  - `/contacts/[brand]/lists/[id]`: match summary KPI tiles, update policy controls (`fill_blanks` default vs `overwrite`, `protectVerified` default on, `allowAddPersonToOrg`), before/after diff table, **Apply**, **Revert**, and **Delete**.
- Linked from `/contacts/[brand]` via the **Contact Lists** button.

### Phase 2 — Fit Criteria, Scoring & Review Queue (issues #403–#404)
- Per-workspace `fitCriteria` stored in `company_settings` and edited in Sales Settings → **Contact Fit**.
- `GET /api/contact-lists/[id]/candidates` scores unmatched (`new`) contacts 0–100 with reasons, exclusions, and Won/Lost back-test averages.
- `POST /api/contact-lists/[id]/candidates` approves selected rows into `DISCOVERED` leads (`source: 'contact_list'`, `list_import` provenance) with duplicate-approval protection.

### Phase 3 — Scale & Automation Contracts (issues #405–#407)
- **vCard (`.vcf`, issue #405):** `lib/vcard.ts` parses vCard 3.0 & 4.0 blocks (folded lines, escaped separators, quoted-printable, multiple emails, LinkedIn vs website URLs, country from `ADR`) straight into staged rows.
- **Google Contacts bulk import (issue #406):** `fetchAllGoogleContacts` in `app/lib/google-contacts-store.ts` loops over `nextPageToken` (`pageSize=1000`, up to `20,000` contacts) and `POST /api/contact-lists/import-google` stages the full address book for preview and fit scoring.
- **Research-agent seed contract (issue #407):**
  - When an operator approves new fitting contacts from a contact list, they land in `DISCOVERED` with `source: 'contact_list'`, `sourceListId`, and `list_import` provenance on every populated field.
  - Automated enrichment runtimes (`researchandenrich`) treat `source: 'contact_list'` leads as standard seed records: enrich missing organization fields, verify contacts without overwriting verified values, and record their own provenance (`official`, `public`, etc.).
  - Development coding sessions never run manual lead research on these seeds (per `AGENTS.md` Rule 10).
  - Scheduled re-runs re-use the existing `POST /api/contact-lists/[id]/apply` (`dryRun: true` for monitoring) and `GET /api/contact-lists/[id]/candidates` endpoints using a scoped API key.
