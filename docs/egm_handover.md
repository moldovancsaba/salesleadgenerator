# Elephant Goldfish Model (EGM) — Operational Handover Specification

**Target Audience:** OpenClaw Engineering Team & Autonomous Agent Maintainers  
**Authoring System:** Sales Lead Generator (SLG) Core Architecture  
**Document Class:** System Handover & Interface Contract  
**Associated Issues:** #310, #311, #359, #365, #366  

---

## 1. Executive Summary & Purpose

The **Elephant Goldfish Model (EGM)** defines a two-level operating model:
1. **Level 1 — Development EGM**: The architectural, quality-governed development workflow in the SLG repository. It owns schema contracts, database collections, GDS styling, and zero-tolerance CI quality gates.
2. **Level 2 — Operational EGM**: The autonomous execution runtime operated by **OpenClaw** and `researchandenrich` (`enrich.py`, `slg_maintain.py`, `slg_polish.py`). It owns lead discovery, contact enrichment, synthesis of grounded **value propositions**, extraction of objective **pros and cons**, and deal closing acceleration.

---

## 2. System Separation of Concerns

```
+-------------------------------------------------------------------------------+
|                       LEVEL 1: DEVELOPMENT EGM (SLG)                          |
|  - System of Record & Multi-Tenant Pipeline UI (https://sales.haho.ai)        |
|  - REST APIs: PUT /api/leads/[id], GET /api/sales-settings/[brand]            |
|  - Telemetry & Audit: /api/admin/research-telemetry, outcomelogs (AGENT)      |
|  - Schema Validation (lib/validate-lead.ts) & Scoped Machine Keys             |
+-------------------------------------------------------------------------------+
                                      ▲
                                      │ HTTP PUT /api/leads/[id]?brand=[tenant]
                                      │ Header: x-api-key: slg_[SCOPED_BRAND_KEY]
                                      ▼
+-------------------------------------------------------------------------------+
|                       LEVEL 2: OPERATIONAL EGM (OPENCLAW)                     |
|  - Elephant (Context): Company settings, ICP definitions, Deal Size bands     |
|  - Goldfish (Execution): Atomic web fetch, fact extraction, pro/con scoring   |
|  - Grounding & Provenance: provledger.py, contentcheck.py, zero hallucination |
+-------------------------------------------------------------------------------+
```

### Boundary Rules
- **SLG Developers do NOT perform manual research**: Per `AGENTS.md` Rule 10, coding sessions in SLG never search for club/company data or issue manual enrichment updates.
- **Scoped Per-Brand Credentials**: Level 2 agents MUST authenticate with a **brand-scoped read-write API key** (`slg_...`, minted in `/admin/api-keys` per workspace: `.env.sport-listing`, `.env.seyu`, `.env.dvsc`, `.env.egm`, etc.) rather than the legacy global `SLG_API_KEY`. Cross-brand writes are rejected with `403 Forbidden`.
- **Non-Duplicating Contact Merge (`#359`)**: By default, `PUT /api/leads/[id]` merges new person attributes (`jobTitle`, `department`, `linkedin`, `phone`, `email`) into existing `contacts[]` via `mergeEnrichedContacts` without duplicating people. Pass `"mergeContacts": false` only when intentionally replacing the entire array.
- **Telemetry & Audit Attribution (`#359`, `#365`)**: Every successful `PUT /api/leads/[id]` automatically records a run in `research_telemetry_runs` (visible at `GET /api/admin/research-telemetry?brand=<brand>`) and stamps any automated stage change as `actorType: 'AGENT'` in `outcomelogs`.

---

## 3. Operational EGM Tasks & Payload Specifications

### Task 1: Grounded Value Proposition (`value_proposition`)
- **Field Name**: `value_proposition` (`string`, minimum 12 chars)
- **Rules**: Grounded in verified website content (`fetched_page`); plain UTF-8 characters (no `&amp;` HTML entities); must pass `getForbiddenTermsFor(brand)`.

### Task 2: Structured Pros (`pro_for_organization`)
- **Field Name**: `pro_for_organization` (`string[]` — **MUST be an array of strings**)

### Task 3: Structured Cons / Deal Risks (`con_for_organization`)
- **Field Name**: `con_for_organization` (`string[]` — **MUST be an array of strings**)

### Task 4: Outreach-Ready Person & Organization Fields (`#359`)
- **Organization**: `url`, `companyLinkedin`, `companyPhone`, `country`, `industry`.
- **Contacts (`contacts[]`)**: `firstName`, `lastName`, `name`, `role` (job title), `department`, `email`, `linkedin`, `phone`, `isDecisionMaker`.

### Task 5: English-Only Content & Local-Model Translation Pass (Client Feedback, 2026-12-29)
- **Rule (Mandatory):** ALL descriptive lead fields written by Level 2 / OpenClaw MUST be in clear, plain **English**:
  - `value_proposition`
  - `pro_for_organization[]`
  - `con_for_organization[]`
  - `notes`
  - `sport_or_sector`, `industry`, `level_league`
  - `contacts[].title`, `contacts[].role`
- **Proper Nouns:** Preserve organization names (`entity_name`), person names, street addresses, and city names in their original form (e.g. `ŠK Slovan Bratislava`, `FK Željezničar`).
- **Translating Existing Non-English Leads (No Paid Cloud API Key Required):**
  - OpenClaw runs its **local model** on leads flagged as non-English (e.g. Bosnian, Croatian, Serbian, Slovak, Czech, Hungarian, German, French, Spanish, or non-Latin scripts — matching SLG's pure detector `lib/english-check.ts`).
  - Use the byte-efficient read endpoints (`GET /api/leads?brand=<brand>&fields=revision` then `GET /api/leads?brand=<brand>&ids=<a,b,...>`) to stay within Atlas free-tier egress limits.
  - Translate only the descriptive fields above into plain English without inventing facts, then write them back with `PUT /api/leads/{id}?brand={brand}` (preserving existing `contacts[]` via default `mergeContacts` and leaving verified/provenance fields intact).
  - Re-run safely: once translated to English, `looksNonEnglish()` returns `false` so the lead is skipped on subsequent passes.

---

## 4. API Integration Protocol

### Endpoint
```http
PUT /api/leads/{id}?brand={brand}
Host: sales.haho.ai
Content-Type: application/json
x-api-key: slg_{scoped_brand_read_write_key}
```

### Valid Partial Update Payload Example
```json
{
  "value_proposition": "Global creative agency partnering with luxury lifestyle brands for immersive digital installations and real-time interactive activations.",
  "pro_for_organization": [
    "Dedicated VP of Creative Technology in place",
    "Active multi-city brand activation budgets announced for Q3"
  ],
  "con_for_organization": [
    "Strict 60-day procurement onboarding process",
    "Prior agency retainer with competing studio in London"
  ],
  "companyLinkedin": "https://www.linkedin.com/company/example-studio",
  "contacts": [
    {
      "firstName": "Claire",
      "lastName": "Martin",
      "role": "VP of Creative Technology",
      "department": "Executive",
      "email": "claire.martin@example-studio.com",
      "linkedin": "https://www.linkedin.com/in/claire-martin",
      "isDecisionMaker": true
    }
  ],
  "tags": ["luxury-retail", "spatial-media", "q3-priority"]
}
```

### Response Codes
- `200 OK`: Lead updated successfully; telemetry recorded.
- `400 Bad Request`: Schema or forbidden-vocabulary validation error (`details[]`).
- `401 Unauthorized / 403 Forbidden`: Missing, revoked, or wrong-brand `x-api-key`.
- `404 Not Found`: Lead ID not found in workspace collection.
