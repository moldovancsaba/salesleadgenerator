import { normalizeKanbanColumn } from '../app/lib/normalize-lead';

// A light lead list (issue #418): `GET /api/leads?fields=entity_name,url` returns
// only those top-level fields plus `_id`, read with a MongoDB projection, so a
// reader that needs names and websites does not download every lead whole.
//
// An allow-list, not any field name: the full list deliberately drops legacy
// top-level contact fields (lib/contacts.ts, issue #45), and a free projection
// could read them back.
//
// Issue 420: more fields for the research agent's report and proposal readers,
// and `contactCount`, the number of contacts with a name, computed by the
// database, so a reader that only asks "has this lead contacts?" never receives
// contact data.
export const LIST_FIELDS = [
  'entity_name',
  'url',
  'kanbanColumn',
  'orgTypeCode',
  'tags',
  'createdAt',
  'updatedAt',
  'qualityStatus',
  'source',
  'industry',
  'region',
  'country',
  'value_proposition',
  'notes',
  'ice',
  'contactCount',
  'revision',
  'externalRefs',
] as const;

// Issue 425: `revision`, a mark of the stored document computed by the database
// (the hash a hashed index uses, over the whole document). It changes whenever
// any field of the document changes, whether or not the writer moved
// `updatedAt`, so a reader that keeps a copy of whole leads can ask for the
// marks and read again only the leads whose mark changed.
export const REVISION = { $toString: { $toHashedIndexKey: '$$ROOT' } };

// Issue 425: `GET /api/leads?ids=a,b` returns exactly these leads (at most
// MAX_LEAD_IDS per request), for a reader that knows which leads changed.
export const MAX_LEAD_IDS = 200;

export type ParsedLeadIds = { ids: string[] } | { error: string } | null;

/** null when the parameter is absent. Ids are MongoDB object ids (24 hex digits). */
export function parseLeadIds(raw: string | null): ParsedLeadIds {
  if (raw === null) return null;
  const ids = Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)));
  if (ids.length === 0) return { error: 'ids is empty' };
  if (ids.length > MAX_LEAD_IDS) return { error: `ids holds ${ids.length}; at most ${MAX_LEAD_IDS} per request` };
  const bad = ids.find((id) => !/^[0-9a-f]{24}$/i.test(id));
  if (bad !== undefined) return { error: `id "${bad.slice(0, 64)}" is not a lead id` };
  return { ids };
}

// Issue 420: `GET /api/leads?omit=...` returns whole leads without these fields.
// Each is computed or kept by the application itself (scores, ticket size,
// pricing, hub links, merge keys, signals, consents, classification, import
// source, product fit notes); a reader that never uses them need not download
// them. The dedup fields (`_id`, `fingerprint`, `createdAt`) are never omitted.
export const OMIT_FIELDS = [
  'scoreProfile',
  'ticketSizeEstimate',
  'pricingByCompany',
  'hubOrgIds',
  'hubPeopleHash',
  'hubPeopleSize',
  'mergeKey',
  'techSignals',
  'consents',
  'classificationTags',
  'externalSource',
  'product_fit_notes',
] as const;

export type OmitField = (typeof OMIT_FIELDS)[number];

export type ListField = (typeof LIST_FIELDS)[number];

// A string with something besides spaces. $cond, not $and: $trim fails on a
// value that is not a string.
const filled = (path: string) => ({
  $cond: [{ $eq: [{ $type: path }, 'string'] }, { $gt: [{ $strLenCP: { $trim: { input: path } } }, 0] }, false],
});

// `contactCount`: the stored contacts that have a name (name, or first or last
// name). The whole list shows only those (dedupeContacts() drops a contact
// without a name), so `contactCount > 0` exactly when the whole list's
// `contacts` is not empty. Duplicates are counted as stored.
export const CONTACT_COUNT = {
  $size: {
    $filter: {
      input: { $cond: [{ $isArray: '$contacts' }, '$contacts', []] },
      as: 'c',
      cond: { $or: [filled('$$c.name'), filled('$$c.firstName'), filled('$$c.lastName')] },
    },
  },
};

export type ParsedListFields = { fields: ListField[] } | { error: string } | null;

/** null when the parameter is absent (whole leads, as before). */
export function parseLeadListFields(raw: string | null): ParsedListFields {
  if (raw === null) return null;
  const names = Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)));
  if (names.length === 0) return { error: 'fields is empty' };
  const unknown = names.find((n) => !(LIST_FIELDS as readonly string[]).includes(n));
  if (unknown !== undefined) {
    return { error: `field "${unknown.slice(0, 64)}" is not available; available: ${LIST_FIELDS.join(', ')}` };
  }
  return { fields: names as ListField[] };
}

/** The projection: the requested fields plus what the fingerprint dedup needs. */
export function listProjection(fields: readonly ListField[]): Record<string, unknown> {
  const projection: Record<string, unknown> = { _id: 1, fingerprint: 1, createdAt: 1 };
  for (const f of fields) {
    projection[f] = f === 'contactCount' ? CONTACT_COUNT : f === 'revision' ? REVISION : 1;
  }
  return projection;
}

export type ParsedOmit = { omit: OmitField[] } | { error: string } | null;

/** null when the parameter is absent. */
export function parseLeadListOmit(raw: string | null): ParsedOmit {
  if (raw === null) return null;
  const names = Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)));
  if (names.length === 0) return { error: 'omit is empty' };
  const unknown = names.find((n) => !(OMIT_FIELDS as readonly string[]).includes(n));
  if (unknown !== undefined) {
    return { error: `field "${unknown.slice(0, 64)}" cannot be omitted; omittable: ${OMIT_FIELDS.join(', ')}` };
  }
  return { omit: names as OmitField[] };
}

export function omitProjection(omit: readonly OmitField[]): Record<string, 0> {
  const projection: Record<string, 0> = {};
  for (const f of omit) projection[f] = 0;
  return projection;
}

/** `_id` as a string plus the requested fields a document has; nothing else.
 *  `kanbanColumn` is the column the whole list shows (normalizeKanbanColumn), so
 *  counts by column match the whole list (issue 420). */
export function pickListed(doc: Record<string, unknown>, fields: readonly ListField[]): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: String(doc._id) };
  for (const f of fields) {
    if (f === 'kanbanColumn') out[f] = normalizeKanbanColumn(doc[f]);
    else if (doc[f] !== undefined) out[f] = doc[f];
  }
  return out;
}
