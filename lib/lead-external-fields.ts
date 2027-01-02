// Carried provenance fields on a Lead (issue #433).
//
// A source system (the Business2027 migration) knows two facts this app
// does not compute: when the lead was last in contact, and the source's
// own priority score. They live on the Lead as fields — `lastContactAt`
// and `externalPriority { score, model, coverage }` — so the list can
// sort and filter by them, and they are displayed labelled as external,
// next to but never merged into this app's own ICE score (replacing or
// recomputing ICE from them is a stated non-goal).
//
// Both write paths (the lead import and the lead PATCH action) validate
// through the helpers below, so a stored value always has the same shape
// and a malformed one is dropped rather than stored.

export type ExternalPriority = { score: number; model: string; coverage: number };

/**
 * A valid last-contact value, normalized to an ISO timestamp, or
 * undefined when the input carries nothing usable (absent, not a string,
 * or not a parseable date) — the field then stays unset.
 */
export function carriedLastContactAt(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/**
 * A valid external priority — all three parts present and well-formed —
 * or undefined. A partial object is not stored: a score without the model
 * that produced it, or without its coverage, would read as more certain
 * than it is.
 */
export function carriedExternalPriority(value: unknown): ExternalPriority | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const score = typeof v.score === 'number' && Number.isFinite(v.score) ? v.score : undefined;
  const model = typeof v.model === 'string' && v.model.trim() ? v.model.trim() : undefined;
  const coverage = typeof v.coverage === 'number' && Number.isFinite(v.coverage) ? v.coverage : undefined;
  if (score === undefined || model === undefined || coverage === undefined) return undefined;
  return { score, model, coverage };
}

/** The date part of a stored lastContactAt, for compact display. */
export function formatLastContactDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : parsed.toISOString().slice(0, 10);
}

type DatedLead = { lastContactAt?: unknown; createdAt?: unknown };

function timeOf(value: unknown): number | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const t = new Date(value as string).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * List ordering by last contact (issue #433): leads with a date always
 * sort before leads without one — a missing field must never bury or
 * promote a lead — in the requested direction ('desc', most recent
 * first, is the default); equal dates fall back to newest-created first,
 * matching the list's standing order.
 */
export function compareLeadsByLastContactAt(a: DatedLead, b: DatedLead, direction: 'asc' | 'desc' = 'desc'): number {
  const at = timeOf(a.lastContactAt);
  const bt = timeOf(b.lastContactAt);
  if (at === null && bt === null) return (timeOf(b.createdAt) ?? 0) - (timeOf(a.createdAt) ?? 0);
  if (at === null) return 1;
  if (bt === null) return -1;
  if (at !== bt) return direction === 'asc' ? at - bt : bt - at;
  return (timeOf(b.createdAt) ?? 0) - (timeOf(a.createdAt) ?? 0);
}
