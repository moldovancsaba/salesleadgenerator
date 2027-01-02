// Import presets (issue #434): how a preset names the source it stamps on
// imported leads, which tags it adds, and — for the business2027 preset —
// how the response summary groups outcomes by opportunity tag.
//
// The business2027 preset exists so a Business2027 migration run arrives
// with its own provenance: source `business2027_import` (not the generic
// `crm_import_<preset>`), an automatic `business2027` tag on every lead it
// touches, and a per-opportunity tally in the response that the sender can
// reconcile against its own package. Every other preset keeps the exact
// behaviour it had before this module existed.

/** The preset whose imports carry Business2027 provenance. */
export const BUSINESS2027_PRESET = 'business2027';

/** The `source` value an import with this preset stamps on created leads. */
export function importSourceFor(preset: string): string {
  if (preset === 'apollo') return 'apollo';
  if (preset === BUSINESS2027_PRESET) return 'business2027_import';
  return `crm_import_${preset}`;
}

/** Tags every import with this preset adds, on create and on update merges. */
export function importPresetTags(preset: string): string[] {
  const tags = ['crm-import', `source:${preset}`];
  if (preset === BUSINESS2027_PRESET) tags.push(BUSINESS2027_PRESET);
  return tags;
}

export const OPPORTUNITY_TAG_PREFIX = 'b2027-opp:';
/** Summary key for leads carrying no `b2027-opp:` tag. */
export const NO_OPPORTUNITY_KEY = '(none)';

/**
 * The opportunity keys one input lead counts under in the business2027
 * response summary: every distinct `b2027-opp:` tag value it carries, or
 * the no-opportunity key when it carries none.
 */
export function opportunityKeysOf(tags: unknown): string[] {
  const list = Array.isArray(tags) ? tags : [];
  const keys = list
    .filter((t): t is string => typeof t === 'string' && t.startsWith(OPPORTUNITY_TAG_PREFIX))
    .map((t) => t.slice(OPPORTUNITY_TAG_PREFIX.length).trim())
    .filter(Boolean);
  return keys.length > 0 ? [...new Set(keys)] : [NO_OPPORTUNITY_KEY];
}

export type ImportOutcome = 'created' | 'updated' | 'skipped' | 'errors';
export type OpportunitySummary = Record<string, Record<ImportOutcome, number>>;

/** Tallies import outcomes per opportunity key (business2027 preset only). */
export class OpportunityTally {
  // Opportunity keys come from the sender's tags, so they are kept in a Map:
  // a plain object would let keys like `__proto__` or `constructor` hit
  // Object.prototype instead of a counter row of their own.
  private rows = new Map<string, Record<ImportOutcome, number>>();

  add(tags: unknown, outcome: ImportOutcome): void {
    for (const key of opportunityKeysOf(tags)) {
      let row = this.rows.get(key);
      if (!row) {
        row = { created: 0, updated: 0, skipped: 0, errors: 0 };
        this.rows.set(key, row);
      }
      row[outcome] += 1;
    }
  }

  summary(): OpportunitySummary {
    // fromEntries defines each key as an own property, so a `__proto__`
    // opportunity key serializes as its own row instead of mutating the
    // returned object's prototype.
    return Object.fromEntries(this.rows);
  }
}
