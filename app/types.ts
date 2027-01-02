// Types shared across Kanban components

import type { CurrencyCode } from './lib/brand';
import type { ActiveCadence } from '../lib/cadences';
import type { FieldVerification } from '../lib/field-verifications';
import type { ForecastCategory } from '../lib/forecast-category';
import type { Pipeline, PipelineStage } from '../lib/pipelines';
import type { LeadConsentEntry } from '../lib/lead-consents';
import type { PipedriveSyncState } from '../lib/pipedrive-sync-shared';
import type { VenueConfirmation } from '../lib/venue-confirmation';

export type { FieldVerification, ForecastCategory, Pipeline, PipelineStage, LeadConsentEntry, PipedriveSyncState };

// Kanban columns
export type KanbanColumn =
  | "DISCOVERED"
  | "QUALIFIED"
  | "ENGAGED"
  | "PROPOSAL"
  | "WON"
  | "LOST"
  // Issue #126 — a lead a rep isn't working right now, but hasn't declined.
  // Deliberately not part of app/constants.ts's COLUMNS (the 6-column
  // Pipeline board's own list) — never rendered there, never auto-managed,
  // reachable only via an explicit "Move to Backlog" action.
  | "BACKLOG";

export type QualityStatus = "DRAFT" | "CHECKED" | "VERIFIED";

export type DeclineReason =
  | "WRONG_INDUSTRY"
  | "NO_DECISION_MAKER"
  | "TOO_SMALL"
  | "ALREADY_COMPETITOR"
  | "BAD_TIMING"
  | "BUDGET_CONSTRAINTS"
  | "NOT_RESPONSIVE"
  | "MISSING_CONTEXT"
  | "LOW_PRIORITY"
  | "OTHER";

export type Lead = {
  _id: string;
  id?: number;
  country: string; // ISO 3166-1 alpha-2 (US, GB, FR, DE, IT, ES, SA, AE, QA, PL, CZ, SK, HU, RO, BG, HR, RS, SI, UA, BY, LT, LV, EE, KZ, GE, AZ, AM, IL, LB, JO, IQ, KW, OM, BH, MA, TN, DZ, EG, LY, SD, SS, ET, SO, KE, NG, ZA, AU, NZ, JP, KR, CN, IN, PK, BD, LK, PH, ID, MY, TH, VN, SG, HK, TW, MO, BT, NP, MV, FJ, PG, NC, and more)
  region: string; // Issue #172: genuinely free text at the API boundary — a live production audit (2026-08-08) found 55+ distinct values across all 3 brands (ISO codes, full country names, continents, sub-national regions like "Debrecen / Hajdú-Bihar"), not the 3-value union this type previously claimed.
  entity_name: string;
  url?: string;
  companyLinkedin?: string;
  companyPhone?: string;
  /** The racket.land listing this lead came from; other sources leave it out. */
  externalSource?: { source?: string; listingId?: string; listingVisible?: boolean; ownerManaged?: boolean };
  /** What the venue itself confirmed, and whether its listing took it (issue #411). Set only by the server. */
  venueConfirmation?: VenueConfirmation;
  address?: string;
  general_contact?: string;
  size?: string;
  industry?: string;
  sport_or_sector?: string;
  level_league?: string;
  // Controlled sports-industry taxonomy — owner spec, 2026-07-28 ("Sport
  // Sales Lead Catalogue and Deduplication Rulebook v1.0"), see
  // lib/lead-taxonomy.ts for the enums and lib/lead-classification.ts for
  // tag/merge-key generation. Deliberately additive and fully optional: a
  // lead with none of these set is exactly as valid as before this change
  // — see docs/LEAD_TAXONOMY_MIGRATION_PLAN.md for the backfill plan.
  // `sport_or_sector`/`industry` above are untouched free text, kept for
  // backward compatibility; these are the new, validated, controlled
  // equivalents the enrichment process should populate going forward.
  sportCode?: string;
  orgTypeCode?: string;
  businessUnitCode?: string;
  genderCode?: string;
  demographicCodes?: string[];
  competitionLevelCode?: string;
  // Structured city, distinct from the free-text `address` field above —
  // this app had no structured city field at all before this change.
  cityName?: string;
  // Parent-organisation linkage (rulebook §2.2/§14). `parentOrgId` points at
  // a `parent_organisations` collection document once that concept exists
  // in this app (tracked separately, not part of this initial rollout);
  // `parentOrgName` is a denormalized display value usable immediately.
  parentOrgId?: string;
  // Issue #409: one organisation id per industry hub, keyed by hub slug
  // (lib/hub-organisations.ts). Set only by the hourly hub-link-tick.
  hubOrgIds?: Record<string, string>;
  // Issue #413: per hub, the fingerprint of this lead's shareable people when the hub last read or wrote them
  // (lib/hub-people.ts). Server-written; a lead whose fingerprint is unchanged is skipped by the collect step.
  hubPeopleHash?: Record<string, string>;
  // Issue 424: per hub, the BSON size of `contacts` the database stored after the last people pass;
  // a lead whose contacts size still matches (and whose updatedAt did not move) is not read again.
  hubPeopleSize?: Record<string, number>;
  /** Set when the hub copied this lead in (issue #428, lib/hub-leads.ts): which hub, and when. Server-written. */
  hubCopy?: { hub: string; name?: string; copiedAt: string };
  parentOrgName?: string;
  relationshipToParent?: string;
  // Rulebook naming convention (§13): `entity_name` above is the
  // "source_name" equivalent (verbatim, never overwritten); this is the
  // normalized display name built from the classification fields.
  canonicalLeadName?: string;
  // Rulebook §5: generated from the structured fields above, never
  // hand-authored — kept separate from the pre-existing free-text `tags`
  // field below, which is operator-authored labels (issue #116), a
  // different concept with its own established filter UI.
  classificationTags?: string[];
  // Rulebook §15: deterministic candidate-identity key for duplicate
  // detection — a match makes two leads worth comparing, it never proves
  // they're the same lead (see lib/near-duplicate.ts).
  mergeKey?: string;
  classificationConfidence?: number;
  classificationEvidence?: string[];
  // Decision-maker status is a flag on a contact (isDecisionMaker), not a
  // separate set of top-level fields — see lib/contacts.ts. Retired top-level
  // decision_maker_name/title/contact and contact_phone in the hard cutover
  // tracked in issue #45; those field names are no longer read anywhere.
  contacts?: Array<{
    name?: string;
    firstName?: string;
    lastName?: string;
    country?: string;
    title?: string;
    email?: string;
    phone?: string;
    linkedin?: string;
    role?: string;
    departmentOverride?: 'Sales' | 'Marketing' | 'Operations' | 'Executive' | 'Unknown';
    // Closed buying-committee role (issue #206) — additive alongside
    // isDecisionMaker, which remains present as a value permanently DERIVED
    // from this field (true iff buyingRole is 'decision_maker' or
    // 'economic_buyer' — see lib/contacts.ts's deriveIsDecisionMaker()).
    // Undefined on raw input; always resolved to a concrete value
    // (defaulting to 'unknown') by normalizeContact() on every write.
    buyingRole?: 'economic_buyer' | 'champion' | 'influencer' | 'blocker' | 'decision_maker' | 'unknown';
    isDecisionMaker?: boolean;
    // ISO timestamp of last confirmed-accurate verifiable-field data — see
    // lib/contact-freshness.ts, issue #66. Undefined means never verified.
    lastVerifiedAt?: string;
    // Per-field provenance for THIS contact — issue #188. `field` here is a
    // bare contact field name ("phone", "email", …), never a path: the contact
    // object this array lives on already identifies whose field it is.
    //
    // Deliberately not addressed from the lead-level array: dedupeContacts()
    // reindexes contacts[] on every write, so a positional "contacts[0].phone"
    // would silently come to describe a different person. See
    // lib/field-verifications.ts.
    fieldVerifications?: FieldVerification[];
    // MX-based domain-deliverability signal, written back asynchronously
    // after create/update — see lib/email-verification.ts, issue #67.
    // Undefined means the background check hasn't landed yet.
    emailVerificationStatus?: {
      status: 'unverified' | 'mx-verified' | 'mx-failed' | 'check-error';
      checkedAt: string | null;
      isRoleAccount: boolean;
      isFreeProvider: boolean;
      mxHosts?: string[];
      error?: string;
    };
    // Rule-based (not ML), derived from `title` on every write — see
    // lib/title-normalization.ts, issue #68. Not user-editable.
    seniorityTier?: 'C-level' | 'VP' | 'Director' | 'Manager' | 'IC' | 'Unknown';
    department?: 'Sales' | 'Marketing' | 'Operations' | 'Executive' | 'Unknown';
    consents?: LeadConsentEntry[];
  }>;
  // Structured consent choices captured on inbound landing page submissions (issue #361).
  consents?: LeadConsentEntry[];
  campaign?: string;
  extraFields?: Record<string, any>;
  // Carried provenance fields (issue #433, lib/lead-external-fields.ts):
  // the source system's own last-contact date and priority score, kept
  // next to — never merged into — this app's own ICE score. Written by
  // the import route and the PATCH path; absent on leads that never
  // carried them.
  lastContactAt?: string;
  externalPriority?: { score: number; model: string; coverage: number };
  submissionHistory?: Array<Record<string, any>>;
  // Lowercased index of every contacts[] email, kept in sync on every
  // contact write path by lib/contacts.ts's deriveContactEmails() — issue
  // #142's inbound-reply matching index. Server-derived, not user-editable.
  contactEmails?: string[];
  pro_for_organization?: string | string[];
  con_for_organization?: string | string[];
  value_proposition?: string;
  status?: string;
  notes?: string;
  // Written by POST and required by the research agent's quality gate
  // (config now lives in that separate app, not this repo — see issue #99)
  // but previously missing from this type entirely.
  product_fit_notes?: string;
  tags?: string[];
  // Pattern-matched from the homepage HTML by an SSRF-guarded background scan
  // — see lib/tech-stack-scan.ts, issue #69. Not user-editable. Undefined
  // techSignalsScanStatus means no scan has run yet for this lead.
  techSignals?: string[];
  techSignalsScannedAt?: string;
  techSignalsScanStatus?: 'ok' | 'blocked' | 'timeout' | 'invalid_url' | 'non_html' | 'error';
  // Server-computed, firmographic-tiered deal-size estimate — see
  // lib/ticket-size.ts, issue #79. Replaces trusting the free-written
  // estimated_annual_revenue_usd/pricingByCompany fields below directly;
  // those remain as agent-supplied signals/audit trail, no longer the
  // authoritative displayed ticket size. `method: 'unconfigured'` means the
  // brand hasn't set up deal-size bands/product pricing in Sales Settings
  // yet — an honest state, never a fabricated number.
  ticketSizeEstimate?: {
    method: 'tier_band' | 'per_unit' | 'unconfigured' | 'manual_override';
    computedAt: string;
    low?: number;
    expected?: number;
    high?: number;
    currency?: CurrencyCode;
    confidence?: 'low' | 'medium' | 'high';
    // Present only when method === 'manual_override' (issue #86) — a rep's
    // direct override, permanently exempt from automated recompute (#82)
    // until explicitly cleared.
    overrideReason?: string;
    overriddenBy?: string;
    // True when the lead had no reliable size-tier data and this is the
    // brand's smallest configured deal-size band, not a real per-lead
    // estimate (issue #112).
    sizeAssumed?: boolean;
  };
  // The real, closed contract value (always USD) once a lead is WON — see
  // lib/ticket-size-calibration.ts, issue #83. Captured via MODIFY, never
  // computed. Undefined means not yet recorded, not a $0 deal.
  actualDealValueUsd?: number;
  // Manually-managed deals, distinct from the auto-computed ticketSizeEstimate
  // above — see lib/deals.ts, issue #114. Never auto-created/edited; a rep
  // adds these directly or converts a ticket estimate into one. Multiple
  // deals per lead are allowed (e.g. renewal + add-on).
  deals?: Array<{
    id: string;
    value: number;
    currency: CurrencyCode;
    label?: string;
    createdAt: string;
    updatedAt: string;
    source: 'manual' | 'converted_ticket_estimate' | 'catalog_line_items';
    // Catalog line items (issue #215) — present only when source is
    // 'catalog_line_items'; see lib/deals.ts's DealLineItem for the
    // resolution/precedence rules. `value` above is still the single
    // authoritative, persisted total every existing reader already uses.
    lineItems?: Array<{ productId: string; quantity: number; unitPriceOverride?: number }>;
    // Multi-rep opportunity splits (issue #282) — optional percentage attribution across reps.
    splits?: Array<{ userId: string; userEmail?: string; percent: number; role?: string }>;
  }>;
  // Per-item action checklist, distinct from the free-text `notes` field
  // above — see lib/checklist.ts, issue #117.
  checklist?: Array<{
    id: string;
    text: string;
    done: boolean;
    createdAt: string;
    completedAt?: string;
  }>;
  // Scheduled follow-up commitment, distinct from the passive, rule-derived
  // suggestions in lib/next-step-nudge.ts — see issue #121. Lead-level, not
  // per-rep: this app has no user/ownership model. `null` explicitly clears
  // an existing reminder (vs. omission, which leaves it unchanged).
  nextActionDueAt?: string | null;
  nextActionNote?: string;
  // A lead's own position on a sales cadence template (lib/cadences.ts,
  // issue #124/#149) — which step it's on and when the next one is due.
  // Exactly one active cadence per lead at a time (enforced at enroll time,
  // not here); `null` explicitly clears it (cancel/complete/auto-cancel on
  // DECLINE or LOST), same convention as nextActionDueAt above.
  activeCadence?: ActiveCadence | null;
  preferredReplyChannel?: 'email' | 'whatsapp' | 'linkedin' | 'call';
  lastReplyAt?: string;
  processedReplyEventKeys?: string[];
  lastSequenceChannelResult?: {
    channel: string;
    mode?: string;
    status: string;
    at: string;
  };
  pipedriveSync?: PipedriveSyncState;
  // Lightweight BANT-style qualification signals, informational only — not
  // wired into lib/stage-gate.ts's required-fields gate. See issue #122.
  // authorityConfirmed is a deal-level judgment call, distinct from any
  // individual contact's isDecisionMaker flag above.
  qualification?: {
    budgetConfirmed?: boolean;
    budgetNotes?: string;
    authorityConfirmed?: boolean;
    needNotes?: string;
    timelineEstimate?: string;
  };
  // Acquisition channel, e.g. "manual" | "research_agent" | "referral" |
  // "outbound_list" | "event" | "inbound" — see issue #123. Freeform string
  // (not a closed enum) so brand-specific channels don't require a code
  // change to record. What the historical values mean (issue #193):
  // - absent: created before #123 (2026-07-27); not recoverable, left absent.
  // - "csv_import": the 2026-07-27 CogMap bulk import, a real channel; each
  //   such lead also carries the csv-import-2026-07-27 tag.
  // - "manual": a human-added lead, or a research-agent lead created before
  //   ~2026-08-13 (the agent sent no source then and POST defaulted it).
  // - "discovery-cron", "search-router-discovery" and a few descriptive
  //   strings on DVSC leads: written by the research agent, left as is.
  source?: string;
  lastResearchedAt?: string;
  // Lead ownership (issue: CRM Lead ownership) — the SSO ssoUserId (claims.sub,
  // see lib/sso.ts's SsoIdTokenClaims) of the rep this lead is currently
  // assigned to. null = explicitly unassigned (set by a CLEAR); undefined =
  // never assigned (pre-migration documents and brand-new leads alike) —
  // both null and undefined mean "unassigned" for every read path; there is
  // no third state. Never a display name or email — see app/lib/lead-actions.ts
  // for why ssoUserId (not email) is the stable key.
  assignedTo?: string | null;
  // Denormalized display value, kept in sync with assignedTo on every write —
  // same "durable id + denormalized display field" convention as
  // SsoUserAccessRecord (lib/sso-access.ts). Never authoritative on its own;
  // always recomputed from assignedTo, never accepted as raw client input.
  assignedToEmail?: string | null;
  // ISO 8601 timestamp of the most recent assignment change (set or clear).
  // undefined means never assigned.
  assignedAt?: string | null;
  // ssoUserId of the actor who performed the most recent assignment change —
  // distinct from assignedTo itself (who a lead is assigned TO vs. who did
  // the assigning most recently; these differ whenever an admin reassigns).
  assignedBy?: string;
  // Forecast category (issue #204) — rep-editable classification distinct
  // from kanbanColumn, mirroring the standard CRM Pipeline/Best Case/
  // Commit/Closed forecast breakdown. Present ONLY when a rep has explicitly
  // overridden it via SET_FORECAST_CATEGORY (see
  // lib/forecast-category.ts's effectiveForecastCategory()) — a
  // never-overridden lead has no stored value at all and its effective
  // category is derived live from kanbanColumn, same "sticky override,
  // absent otherwise" contract as ticketSizeEstimate.method ===
  // 'manual_override' above.
  forecastCategory?: ForecastCategory | null;
  forecastCategoryOverriddenBy?: string | null;
  forecastCategoryOverriddenAt?: string | null;
  // Per-field provenance for SCALAR lead fields only — issue #188. Each entry
  // says where one data point came from, how, and when it was established.
  //
  // Contact fields are deliberately not addressable here: a positional path
  // ("contacts[0].phone") cannot survive dedupeContacts()' reindexing, so it
  // would silently describe the wrong person. Contact provenance lives on
  // contacts[].fieldVerifications instead, and this array rejects any field
  // naming a contact path at the write boundary (lib/field-verifications.ts).
  //
  // Bounded on every write: one entry per (field, method), newest wins, hard
  // cap 60 with the oldest evicted first.
  fieldVerifications?: FieldVerification[];
  kanbanColumn: KanbanColumn;
  sortOrder: number;
  fingerprint?: string;
  ice?: { impact: number; confidence: number; ease: number };
  // Matches buildScoreProfile()'s real return shape (app/api/leads/route.ts) —
  // previously `any`, the only field on this whole type with no shape at all.
  scoreProfile?: {
    agentProposal: { impact: number; confidence: number; effort: number };
    calibratedHeuristic: { impact: number; confidence: number; effort: number };
    finalBlended: {
      ice: number;
      quality: number;
      urgency: number;
      freshness: number;
      humanSignal: number;
      risk: number;
    };
    qualityDimensions: {
      evidenceQuality: number;
      linguisticQuality: number;
      actionabilityQuality: number;
      strategicValue: number;
    };
  };
  qualityStatus: QualityStatus;
  feedbackScore: number;
  declineCount: number;
  acceptanceCount: number;
  declineReason?: DeclineReason;
  declinedAt?: string;
  manualLaneOverrideAt?: string;
  manualLaneCooldownUntil?: string;
  manualLaneFloorColumn?: string;
  manualLaneOverrideBy?: string;
  createdAt?: string;
  updatedAt?: string;
  // CogMap forecast fields (ticket size)
  estimated_annual_revenue_usd?: number;
  estimated_participants?: number;
  recommended_tier?: "essential" | "performance" | "elite" | "multiple";
  revenue_model?: "per_participant" | "revenue_share" | "hybrid";
  // Seyu forecast fields (ticket size)
  pricingByCompany?: Record<string, {
    currency?: string;
    upfront_eur?: number;
    monthly_eur?: number;
    annual_fee_eur?: number;
    discount_percent?: number;
    revenue_share_percent?: number;
    pricing_model?: string;
    notes?: string;
  }>;
};
