// A light lead list (issue #418): `GET /api/leads?fields=entity_name,url` returns
// only those top-level fields plus `_id`, read with a MongoDB projection, so a
// reader that needs names and websites does not download every lead whole.
//
// An allow-list, not any field name: the full list deliberately drops legacy
// top-level contact fields (lib/contacts.ts, issue #45), and a free projection
// could read them back.
export const LIST_FIELDS = [
  'entity_name',
  'url',
  'kanbanColumn',
  'orgTypeCode',
  'tags',
  'createdAt',
  'updatedAt',
] as const;

export type ListField = (typeof LIST_FIELDS)[number];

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
export function listProjection(fields: readonly ListField[]): Record<string, 1> {
  const projection: Record<string, 1> = { _id: 1, fingerprint: 1, createdAt: 1 };
  for (const f of fields) projection[f] = 1;
  return projection;
}

/** `_id` as a string plus the requested fields a document has; nothing else. */
export function pickListed(doc: Record<string, unknown>, fields: readonly ListField[]): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: String(doc._id) };
  for (const f of fields) {
    if (doc[f] !== undefined) out[f] = doc[f];
  }
  return out;
}
