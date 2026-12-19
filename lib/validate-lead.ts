import { PRO_FIELD, CON_FIELD } from '../app/lib/brand-constants';
import {
  isValidSportCode, isValidOrgTypeCode, isValidBusinessUnitCode,
  isValidGenderCode, isValidDemographicCode, isValidCompetitionLevelCode,
  isValidRelationshipCode, SPORT_CODES, ORG_TYPE_CODES, BUSINESS_UNIT_CODES,
  GENDER_CODES, DEMOGRAPHIC_CODES, COMPETITION_LEVEL_CODES, RELATIONSHIP_CODES,
} from './lead-taxonomy';
import { validateFieldVerifications } from './field-verifications';
import { isValidIsoCountry } from './iso-country-codes';
import { isValidBuyingRole, BUYING_ROLES } from './contacts';
import { getDisallowedLeadOrgDomain } from './lead-domain-guard';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

const URL_RE = /^https?:\/\/\S+$/i;
// Exported so lib/email-verification.ts's verifyEmail() runs the identical
// format check before ever attempting an MX lookup (issue #67) — one
// source of truth, not a second regex that could drift from this one.
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+[\d][\d\-\s]{7,}$/;
const LINKEDIN_RE = /^https?:\/\/(www\.)?linkedin\.com\/in\/\S+$/i;
const CONTACT_CONFIDENCE_RE = /[A-Za-z]{2,}/;

// Issue #195 — the old hand-maintained, must-stay-symmetric
// FORBIDDEN_BRAND_TERMS map moved to app/lib/brand.ts's Mongo-backed
// getForbiddenTermsFor(brand), derived from every *other* brand's own
// ownNameTerms field instead of a manually kept-in-sync list. This function
// stays pure/sync — the caller (already async, with DB access) resolves the
// forbidden-terms list once and passes it in, the same pattern used for
// lib/sso-access.ts's brand-enumerating functions.
export function findForbiddenBrandTerms(text: string | undefined | null, forbiddenTerms: string[]): string[] {
  const lower = typeof text === 'string' ? text.toLowerCase() : '';
  return forbiddenTerms.filter((term) => lower.includes(term));
}

// BACKLOG (issue #126) included here so COLUMN_MOVE into/out of it validates
// normally — it's excluded from app/constants.ts's own COLUMNS (the
// Pipeline board's rendered/auto-managed set), not from this general
// validity check.
const KANBAN_COLUMNS = ['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST', 'BACKLOG'];
const KANBAN_COLUMN_SET = new Set(KANBAN_COLUMNS);
const ORG_SIZES = ['Small', 'Medium', 'Large', 'Enterprise'];
const ORG_SIZE_SET = new Set(ORG_SIZES);
// UNDO_BULK (issue #203) is deliberately never exposed to either public
// PATCH allow-list (app/api/leads/route.ts, app/api/leads/bulk/route.ts) —
// it's an internal action executeLeadAction only ever receives from
// app/api/leads/bulk/undo/route.ts, restoring an already-known-valid prior
// snapshot rather than accepting new user input, so it needs no extra
// per-action validation beyond the base action-name check below.
const PATCH_ACTIONS = new Set(['ACCEPT', 'DECLINE', 'MODIFY', 'PIN', 'REQUEST_REFRESH', 'COLUMN_MOVE', 'RESCAN_TECH', 'ASSIGN', 'UNDO_BULK', 'SET_FORECAST_CATEGORY', 'COLUMN_REORDER']);
const FORECAST_CATEGORY_SET = new Set(['pipeline', 'best_case', 'commit', 'closed', 'omitted']);

function contactConfidence(contact: any): number {
  if (!contact || typeof contact !== 'object') return 0;
  let score = 0;
  if (typeof contact.name === 'string' && CONTACT_CONFIDENCE_RE.test(contact.name)) score += 2;
  if (typeof contact.title === 'string' && contact.title.trim().length > 1) score += 2;
  if (typeof contact.email === 'string' && EMAIL_RE.test(contact.email)) score += 3;
  if (typeof contact.phone === 'string' && PHONE_RE.test(contact.phone)) score += 2;
  if (typeof contact.linkedin === 'string' && LINKEDIN_RE.test(contact.linkedin)) score += 1;
  return Math.min(10, score);
}

// A lead is accepted at creation when it carries at least one way to reach the organisation:
// a contact with a name, an email or a phone, or a general contact (issue #391).
function filled(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function hasContactDetail(body: any): boolean {
  const contacts: any[] = Array.isArray(body?.contacts) ? body.contacts : [];
  return filled(body?.general_contact)
    || contacts.some((c: any) => !!c && (filled(c.name) || filled(c.email) || filled(c.phone)));
}

export function bestContactConfidence(contacts: any[]): number {
  if (!Array.isArray(contacts) || contacts.length === 0) return 0;
  return Math.max(...contacts.map(contactConfidence));
}

export function validateLeadPayload(body: any, brand: string, forbiddenTerms: string[], options?: { partial?: boolean; allowedColumns?: string[] }): ValidationResult {
  const errors: string[] = [];
  const partial = options?.partial === true;
  const validColumns = options?.allowedColumns?.length
    ? new Set([...KANBAN_COLUMNS, ...options.allowedColumns.map((c) => c.toUpperCase())])
    : KANBAN_COLUMN_SET;

  if (!body || typeof body !== 'object') {
    return { valid: false, errors: ['Invalid payload'] };
  }

  for (const term of findForbiddenBrandTerms(body.value_proposition, forbiddenTerms)) {
    errors.push(`value_proposition contains forbidden ${brand} content: ${term}`);
  }

  // entity_name / url / country / kanbanColumn / ice: required on create (partial=false);
  // on a partial update (partial=true) they're only validated for FORMAT if present at all.
  if (!partial || body.entity_name !== undefined) {
    if (!body.entity_name || typeof body.entity_name !== 'string' || !body.entity_name.trim()) {
      errors.push('entity_name is required');
    }
  }

  if (!partial || body.url !== undefined) {
    if (!body.url || typeof body.url !== 'string' || !URL_RE.test(body.url.trim())) {
      errors.push('url must be a valid HTTP(S) URL');
    } else if (!partial) {
      const blockedDomain = getDisallowedLeadOrgDomain(body.url);
      if (blockedDomain) {
        errors.push(`url must be the organization official website, not an encyclopedia or social platform (${blockedDomain})`);
      }
    }
  }

  if (body.companyLinkedin !== undefined && body.companyLinkedin !== null && body.companyLinkedin !== '') {
    if (typeof body.companyLinkedin !== 'string' || !URL_RE.test(body.companyLinkedin.trim())) {
      errors.push('companyLinkedin must be a valid HTTP(S) URL');
    }
  }

  if (!partial || body.country !== undefined) {
    // Issue #223: the real ISO 3166-1 alpha-2 list (plus XK), not just any two
    // capitals — 'SP' (Spain), 'CE' (from "CEE") and 'EM'/'EU' (from "EMEA")
    // all passed the old /^[A-Z]{2}$/ check and reached production. Tightened
    // only after every stored invalid value was corrected (2.4.234), so an
    // existing lead can't start failing unrelated saves.
    if (!body.country || typeof body.country !== 'string' || !isValidIsoCountry(body.country)) {
      errors.push('country must be an ISO 3166-1 alpha-2 country code (e.g. ES, GB, US)');
    }
  }

  if (!partial || body.kanbanColumn !== undefined) {
    const kanbanColumn = body.kanbanColumn;
    if (!kanbanColumn || typeof kanbanColumn !== 'string' || !validColumns.has(kanbanColumn.toUpperCase())) {
      errors.push('kanbanColumn must be one of: ' + Array.from(validColumns).join(', '));
    }
  }

  if (!partial || body.ice !== undefined) {
    const ice = body.ice;
    if (!ice || typeof ice !== 'object') {
      errors.push('ice object is required');
    } else {
      const impact = Number(ice.impact);
      const confidence = Number(ice.confidence);
      const ease = Number(ice.ease);

      // Integers only, per docs/LEAD_ENRICHMENT_GUIDE.md's own contract — a
      // Number.isFinite()-only check previously let a non-integer (e.g.
      // 5.5) through undetected, and this exact bug recurred independently
      // on two unrelated leads found by the taxonomy classification loop
      // (issue #132: Estonian Basketball Association, Slovak Football
      // Association) before either was caught by manual review. Rejecting
      // it here closes the bug at the write boundary instead of relying on
      // every future caller to self-police.
      if (!Number.isInteger(impact) || impact < 1 || impact > 10) {
        errors.push('ice.impact must be an integer between 1 and 10');
      }
      if (!Number.isInteger(confidence) || confidence < 1 || confidence > 10) {
        errors.push('ice.confidence must be an integer between 1 and 10');
      }
      if (!Number.isInteger(ease) || ease < 1 || ease > 10) {
        errors.push('ice.ease must be an integer between 1 and 10');
      }

      const expectedScore = impact * confidence * ease;
      if (Number.isFinite(expectedScore) && body.iceScore != null && Number(body.iceScore) !== expectedScore) {
        errors.push(`iceScore must equal impact×confidence×ease (${expectedScore})`);
      }
    }
  }

  if (body[PRO_FIELD] !== undefined && (!Array.isArray(body[PRO_FIELD]) || !body[PRO_FIELD].every((item: any) => typeof item === 'string'))) {
    errors.push(`${PRO_FIELD} must be an array of strings`);
  }

  if (body[CON_FIELD] !== undefined && (!Array.isArray(body[CON_FIELD]) || !body[CON_FIELD].every((item: any) => typeof item === 'string'))) {
    errors.push(`${CON_FIELD} must be an array of strings`);
  }

  // Not required — format-checked only when present, not mandated. The documented
  // schema names a fixed 4-tier enum, but nothing enforced it at the write boundary,
  // letting free text like "Pan-European league" (a scope description, not a size
  // tier) get stored as-is.
  if (body.size !== undefined && body.size !== null && body.size !== '') {
    if (typeof body.size !== 'string' || !ORG_SIZE_SET.has(body.size)) {
      errors.push('size must be one of: ' + ORG_SIZES.join(', '));
    }
  }

  // Controlled sports-industry taxonomy (rulebook v1.0, 2026-07-28) — same
  // format-checked-only-when-present convention as `size` above: none of
  // these are required, but a value that IS sent must be a real controlled
  // code, per the rulebook's own "API must reject ... free-text tags" rule
  // (§26.1) applied to these underlying fields, not just generated tags.
  if (body.sportCode !== undefined && body.sportCode !== null && body.sportCode !== '' && !isValidSportCode(body.sportCode)) {
    errors.push('sportCode must be one of: ' + SPORT_CODES.join(', '));
  }
  if (body.orgTypeCode !== undefined && body.orgTypeCode !== null && body.orgTypeCode !== '' && !isValidOrgTypeCode(body.orgTypeCode)) {
    errors.push('orgTypeCode must be one of: ' + ORG_TYPE_CODES.join(', '));
  }
  if (body.businessUnitCode !== undefined && body.businessUnitCode !== null && body.businessUnitCode !== '' && !isValidBusinessUnitCode(body.businessUnitCode)) {
    errors.push('businessUnitCode must be one of: ' + BUSINESS_UNIT_CODES.join(', '));
  }
  if (body.genderCode !== undefined && body.genderCode !== null && body.genderCode !== '' && !isValidGenderCode(body.genderCode)) {
    errors.push('genderCode must be one of: ' + GENDER_CODES.join(', '));
  }
  if (body.competitionLevelCode !== undefined && body.competitionLevelCode !== null && body.competitionLevelCode !== '' && !isValidCompetitionLevelCode(body.competitionLevelCode)) {
    errors.push('competitionLevelCode must be one of: ' + COMPETITION_LEVEL_CODES.join(', '));
  }
  if (body.relationshipToParent !== undefined && body.relationshipToParent !== null && body.relationshipToParent !== '' && !isValidRelationshipCode(body.relationshipToParent)) {
    errors.push('relationshipToParent must be one of: ' + RELATIONSHIP_CODES.join(', '));
  }
  if (body.demographicCodes !== undefined) {
    if (!Array.isArray(body.demographicCodes) || !body.demographicCodes.every((v: any) => isValidDemographicCode(v))) {
      errors.push('demographicCodes must be an array of: ' + DEMOGRAPHIC_CODES.join(', '));
    }
  }

  // Per-field provenance (issue #188) — same format-checked-only-when-present
  // convention as `size`/`sportCode` above. Lead scope, so a `field` naming a
  // contact path is rejected outright rather than stored as a stale pointer.
  errors.push(...validateFieldVerifications(body.fieldVerifications, 'lead'));

  // Contact-scoped provenance rides on each contact. `field` there is a bare
  // contact field name, so the contact-path rejection deliberately does not
  // apply — the contact object already says whose field it is.
  if (Array.isArray(body.contacts)) {
    body.contacts.forEach((contact: any, index: number) => {
      if (contact && typeof contact === 'object') {
        errors.push(...validateFieldVerifications(contact.fieldVerifications, 'contact', `contacts[${index}].fieldVerifications`));
        // Buying-committee role (issue #206) — a closed enum, same
        // format-checked-only-when-present convention as `size`/`sportCode`
        // above. An invalid value is rejected outright (400), never silently
        // coerced to 'unknown' — a bad agent payload should be visible, not
        // quietly lose the data it was trying to send.
        if (contact.buyingRole !== undefined && !isValidBuyingRole(contact.buyingRole)) {
          errors.push(`contacts[${index}].buyingRole must be one of: ${BUYING_ROLES.join(', ')}`);
        }
      }
    });
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function validatePatchPayload(body: any, brand: string, forbiddenTerms: string[], options?: { allowedColumns?: string[] }): ValidationResult {
  const errors: string[] = [];
  const validColumns = options?.allowedColumns?.length
    ? new Set([...KANBAN_COLUMNS, ...options.allowedColumns.map((c) => c.toUpperCase())])
    : KANBAN_COLUMN_SET;

  if (!body || typeof body !== 'object') {
    return { valid: false, errors: ['Invalid payload'] };
  }

  const action = body.action;
  if (!action || typeof action !== 'string' || !PATCH_ACTIONS.has(action.toUpperCase())) {
    errors.push('action must be one of: ACCEPT, DECLINE, MODIFY, PIN, REQUEST_REFRESH, COLUMN_MOVE, RESCAN_TECH, ASSIGN, SET_FORECAST_CATEGORY, COLUMN_REORDER');
    return { valid: false, errors };
  }

  if (action === 'MODIFY') {
    // partial: true — a MODIFY is an edit to some of a lead's fields, not a
    // re-creation of the whole lead; without this, validateLeadPayload's
    // create-mode required-field checks (entity_name/url/country/kanbanColumn/
    // ice) reject every real MODIFY payload the app actually sends, since
    // none of them resend fields the edit didn't touch. Confirmed this was
    // breaking Edit Lead Details, actual-deal-value capture, and the manual
    // ticket-size-override clear — every one of those payloads 400'd before
    // reaching executeLeadAction's actual field-update logic.
    const result = validateLeadPayload(body, brand, forbiddenTerms, { partial: true, allowedColumns: options?.allowedColumns });
    if (!result.valid) {
      return result;
    }
  }

  if (action === 'COLUMN_MOVE') {
    const kanbanColumn = body.kanbanColumn;
    if (!kanbanColumn || typeof kanbanColumn !== 'string' || !validColumns.has(kanbanColumn.toUpperCase())) {
      errors.push('kanbanColumn must be one of: ' + Array.from(validColumns).join(', '));
    }
  }

  if (action === 'SET_FORECAST_CATEGORY') {
    const value = body.forecastCategory;
    if (value !== null && !FORECAST_CATEGORY_SET.has(value)) {
      errors.push('forecastCategory must be one of: pipeline, best_case, commit, closed, omitted, or null to clear');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
