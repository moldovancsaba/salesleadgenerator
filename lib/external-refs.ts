// First-class external references on a Lead (issue #431): identifiers a lead
// carries in other systems — e.g. the Business2027 store's opportunity,
// company and person ids — stored as structured data instead of only as
// tags or free-text notes, so a sync/gate can look a lead up by the exact
// id it holds for it instead of downloading every lead.
//
// Shape: externalRefs: { system: string, externalId: string }[].
// `system` names the owning system (e.g. "business2027"), `externalId` is
// that system's own identifier for this lead, verbatim.

export interface ExternalRef {
  system: string;
  externalId: string;
}

const MAX_SYSTEM_LENGTH = 100;
const MAX_EXTERNAL_ID_LENGTH = 200;

/**
 * Coerce an unknown payload value into a clean ExternalRef[]: entries that
 * are not objects with a non-empty string `system` and `externalId` are
 * dropped, values are trimmed, and duplicates (same system + externalId)
 * collapse to one. Anything else (non-array input included) yields [].
 */
export function normalizeExternalRefs(value: unknown): ExternalRef[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: ExternalRef[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const system = typeof (entry as any).system === 'string' ? (entry as any).system.trim().slice(0, MAX_SYSTEM_LENGTH) : '';
    const externalId = typeof (entry as any).externalId === 'string' ? (entry as any).externalId.trim().slice(0, MAX_EXTERNAL_ID_LENGTH) : '';
    if (!system || !externalId) continue;
    const key = `${system}\n${externalId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ system, externalId });
  }
  return out;
}

/** Union two ref lists (existing first), with the same cleanup as normalize. */
export function mergeExternalRefs(existing: unknown, incoming: unknown): ExternalRef[] {
  return normalizeExternalRefs([...normalizeExternalRefs(existing), ...normalizeExternalRefs(incoming)]);
}

export type ParsedExternalRefParam = ExternalRef | { error: string } | null;

/**
 * Parse the `GET /api/leads?externalRef=<system>:<id>` parameter. The split
 * is on the FIRST colon, so an externalId may itself contain colons.
 * Returns null when the parameter is absent.
 */
export function parseExternalRefParam(raw: string | null): ParsedExternalRefParam {
  if (raw === null) return null;
  const trimmed = raw.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0 || sep === trimmed.length - 1) {
    return { error: 'externalRef must look like "<system>:<externalId>"' };
  }
  return { system: trimmed.slice(0, sep), externalId: trimmed.slice(sep + 1) };
}

// Index for the externalRef lookup, ensured lazily per collection (the same
// guarded pattern as app/lib/activity-log-store.ts: a failed createIndex
// must never block a request). Collections are per-brand in this app, so
// the index covers (tenantId, externalRefs.system, externalRefs.externalId)
// within each brand collection.
const ensuredCollections = new Set<string>();

export async function ensureExternalRefIndex(collection: any): Promise<void> {
  const name = collection?.collectionName;
  if (!name || ensuredCollections.has(name)) return;
  ensuredCollections.add(name);
  try {
    await collection.createIndex(
      { tenantId: 1, 'externalRefs.system': 1, 'externalRefs.externalId': 1 },
      { name: 'external_refs_lookup' },
    );
  } catch {
    // Lookup still works without the index (collection scan); never fail a
    // request over index housekeeping.
  }
}
