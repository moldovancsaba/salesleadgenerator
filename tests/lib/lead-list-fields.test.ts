import { describe, it, expect } from 'vitest';
import { LIST_FIELDS, parseLeadListFields, listProjection, pickListed } from '@/lib/lead-list-fields';

// Issue 418: the light lead list for readers that need only a few fields.
describe('light lead list fields', () => {
  it('is off when the parameter is absent', () => {
    expect(parseLeadListFields(null)).toBeNull();
  });

  it('reads a comma-separated list, trimming and dropping repeats', () => {
    expect(parseLeadListFields(' entity_name, url ,entity_name')).toEqual({ fields: ['entity_name', 'url'] });
  });

  it('refuses an empty list', () => {
    expect(parseLeadListFields('')).toEqual({ error: 'fields is empty' });
    expect(parseLeadListFields(' , ')).toEqual({ error: 'fields is empty' });
  });

  it('refuses a field that is not on the list, naming it', () => {
    for (const bad of ['contacts', 'decisionMakerEmail', '_id', '$where', 'url.host']) {
      const r = parseLeadListFields(`entity_name,${bad}`);
      expect(r && 'error' in r ? r.error : '').toContain(`"${bad}"`);
    }
  });

  it('never offers contact data', () => {
    expect(LIST_FIELDS.some((f) => /contact|email|phone/i.test(f))).toBe(false);
  });

  it('projects the requested fields plus what the dedup needs', () => {
    expect(listProjection(['entity_name', 'url'])).toEqual({
      _id: 1, fingerprint: 1, createdAt: 1, entity_name: 1, url: 1,
    });
  });

  it('returns _id as a string and only the requested fields', () => {
    const doc = { _id: { toString: () => 'abc' }, fingerprint: 'f', createdAt: new Date(0), entity_name: 'Club', contacts: [] };
    expect(pickListed(doc, ['entity_name', 'url'])).toEqual({ _id: 'abc', entity_name: 'Club' });
  });
});
