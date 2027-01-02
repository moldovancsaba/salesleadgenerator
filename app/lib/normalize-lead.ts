import { PRO_FIELD, CON_FIELD } from './brand-constants';
import { decodeHtmlEntities } from '../../lib/text-sanitize';
import { resolveLeadConsents } from '../../lib/lead-consents';
import { normalizeExternalRefs } from '../../lib/external-refs';

export type LeadRaw = Record<string, any>;

type NormalizationWarnings = string[];

export interface NormalizedLead extends LeadRaw {
  _warnings?: NormalizationWarnings;
}

function sanitizeString(value: any, maxLength = 5000): string {
  if (typeof value !== 'string') return '';
  return decodeHtmlEntities(
    value
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
      .trim()
      .slice(0, maxLength)
  );
}

function ensureString(value: any, maxLength = 5000): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return sanitizeString(value, maxLength);
}

// The shared guarantee that ICE fields become real, clamped numbers rather
// than passing through as numeric-looking strings — a caller that writes ICE
// values without routing them through this (as PUT /api/leads/[id] once did)
// risks the exact corruption class fixed in 2.4.8: a string operand silently
// breaks the Mongo aggregation that sorts DISCOVERED/QUALIFIED by score.
function ensureNumber(value: any, min = 0, max = 10): number {
  const num = typeof value === 'number' ? value : parseFloat(value);
  if (Number.isNaN(num)) return 0;
  return Math.max(min, Math.min(max, num));
}

export function ensureArrayField(value: any): string[] {
  if (Array.isArray(value)) {
    const flat = value.flat(Infinity);
    if (!Array.isArray(flat)) return [];
    return flat
      .map((item) => ensureString(item))
      .filter((item) => item.length > 0);
  }

  if (value === null || value === undefined) return [];

  if (typeof value === 'number' || typeof value === 'boolean') {
    const str = String(value);
    return str.length > 0 ? [str] : [];
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }

  return [];
}

// ensureArrayField/ensureNumber below coerce bad input silently (an object
// becomes [], an out-of-range number gets clamped) with no way for the caller
// to know something was actually wrong. This surfaces exactly those two cases
// as warnings instead, which extractWarnings() later exposes to the caller.
function validateObject(value: any): string[] {
  const warnings: string[] = [];

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length > 0) {
      warnings.push(`Object passed where string/array expected: ${keys.slice(0, 3).join(', ')}${keys.length > 3 ? '...' : ''}`);
    }
  }

  if (typeof value === 'number' && (value < 0 || value > 10)) {
    warnings.push(`Numeric value out of expected range: ${value}`);
  }

  return warnings;
}

const BASE_KANBAN_COLUMNS = ['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST', 'BACKLOG'];

/** The board column a lead shows: trimmed, upper case, and DISCOVERED when not a known column.
 *  The light lead list (lib/lead-list-fields.ts, issue 420) uses the same rule. */
export function normalizeKanbanColumn(value: unknown, allowedColumns?: string[]): string {
  const valid = new Set([...BASE_KANBAN_COLUMNS, ...(allowedColumns || []).map((c) => c.toUpperCase())]);
  const column = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return column && valid.has(column) ? column : 'DISCOVERED';
}

export function normalizeLead(raw: LeadRaw, options?: { allowedColumns?: string[] }): NormalizedLead {
  const warnings: NormalizationWarnings = [];

  if (!raw || typeof raw !== 'object') {
    warnings.push('Lead data is null or not an object');
    return {
      entity_name: '',
      region: 'NA',
      qualityStatus: 'DRAFT',
      contacts: [],
      tags: [],
      [PRO_FIELD]: [],
      [CON_FIELD]: [],
      _warnings: warnings,
    };
  }

  const proValue = raw[PRO_FIELD];
  const conValue = raw[CON_FIELD];

  warnings.push(...validateObject(proValue));
  warnings.push(...validateObject(conValue));

  const pro = ensureArrayField(proValue);
  const con = ensureArrayField(conValue);

  const normalizedColumn = normalizeKanbanColumn(raw.kanbanColumn, options?.allowedColumns);
  const resolvedConsents = resolveLeadConsents(raw);

  const normalized: NormalizedLead = {
    ...raw,
    ...(resolvedConsents.length > 0 ? { consents: resolvedConsents } : {}),
    [PRO_FIELD]: pro,
    [CON_FIELD]: con,
    qualityStatus: typeof raw.qualityStatus === 'string' ? raw.qualityStatus : 'DRAFT',
    contacts: Array.isArray(raw.contacts) ? raw.contacts : [],
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    // Server-computed post-insert (issue #69) — a create/update payload
    // never legitimately sets this, but normalizing it here (matching
    // tags[]'s own pattern) guarantees GET responses always return a real
    // array, never undefined, for a document scanned before this field
    // existed or not yet scanned at all.
    techSignals: Array.isArray(raw.techSignals) ? raw.techSignals : [],
    // Identifiers in other systems (issue #431) — normalized on every write
    // path that runs through here, and always a real array in responses,
    // matching techSignals' pattern above.
    externalRefs: normalizeExternalRefs(raw.externalRefs),
    // Server-computed by app/lib/ticket-size-store.ts (issue #79) — passed
    // through unchanged, same pattern as techSignals/emailVerificationStatus.
    // A create/update payload never legitimately sets this directly.
    ticketSizeEstimate: raw.ticketSizeEstimate && typeof raw.ticketSizeEstimate === 'object'
      ? raw.ticketSizeEstimate
      : undefined,
    entity_name: ensureString(raw.entity_name || raw.name),
    region: ensureString(raw.region || 'NA').toUpperCase(),
    url: ensureString(raw.url),
    companyLinkedin: ensureString(raw.companyLinkedin),
    companyPhone: ensureString(raw.companyPhone),
    address: ensureString(raw.address),
    general_contact: ensureString(raw.general_contact),
    size: ensureString(raw.size),
    industry: ensureString(raw.industry || raw.sport_or_sector),
    sport_or_sector: ensureString(raw.sport_or_sector),
    value_proposition: ensureString(raw.value_proposition),
    notes: ensureString(raw.notes),
    kanbanColumn: normalizedColumn,
  };

  if (typeof raw.ice === 'object' && raw.ice !== null) {
    normalized.ice = {
      impact: ensureNumber(raw.ice.impact, 1, 10),
      confidence: ensureNumber(raw.ice.confidence, 1, 10),
      ease: ensureNumber(raw.ice.ease, 1, 10),
    };
  }

  if (warnings.length > 0) {
    normalized._warnings = warnings;
  }

  return normalized;
}

export function extractWarnings(lead: any): string[] {
  if (!lead || typeof lead !== 'object') return [];
  const warnings = lead._warnings;
  if (Array.isArray(warnings)) return warnings.filter((w: any) => typeof w === 'string');
  return [];
}
