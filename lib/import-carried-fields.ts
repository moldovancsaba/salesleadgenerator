// Fields the lead import carries through verbatim (issue #436).
//
// The migration payload brings two bags the import route used to drop:
// `deals[]` (deal values in their original currency, with the sender's own
// value note) and `extraFields` (machine-readable provenance). They are
// stored exactly as sent. lib/deals.ts's sanitizeDeals is deliberately NOT
// applied here: it rewrites a deal into the in-app shape — fresh
// timestamps, and a currency coerced to a known code, so a HUF value
// would be stored as USD — corrupting the very data the carry-through
// exists to preserve. The in-app deal shape stays the business of the
// paths that manage deals interactively (app/lib/lead-actions.ts).
//
// One field is added when missing: a stable `id`. Deal actions in the app
// (quote generation above all) address a deal by id and refuse to run
// without one, so an id-less carried deal would sit behind an enabled
// action that cannot succeed. The id is derived from the deal's own
// content, so re-importing the same payload yields the same identity.

import { createHash } from 'crypto';

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().filter((k) => (value as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify((value as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The stable application identity of a carried deal that arrived without one. */
export function carriedDealId(deal: Record<string, any>): string {
  return `deal_import_${createHash('sha1').update(stableStringify(deal)).digest('hex').slice(0, 16)}`;
}

/**
 * The input's deals, stored as sent (plus a stable `id` where one was
 * missing). Only plain-object entries are carried (a stray string or
 * number in the array is not a deal in any shape); non-array input keeps
 * the import's previous default, an empty list.
 */
export function carriedDeals(input: unknown): Record<string, any>[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((d): d is Record<string, any> => Boolean(d) && typeof d === 'object' && !Array.isArray(d))
    .map((d) => (typeof d.id === 'string' && d.id ? d : { ...d, id: carriedDealId(d) }));
}

/**
 * The input's extraFields bag, stored as sent; undefined when there is no
 * bag to carry, so the created document keeps its previous shape.
 */
export function carriedExtraFields(input: unknown): Record<string, any> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  return input as Record<string, any>;
}
