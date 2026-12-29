import { describe, it, expect } from 'vitest';
import {
  LIST_FIELDS, OMIT_FIELDS, CONTACT_COUNT, REVISION, MAX_LEAD_IDS, parseLeadIds, parseLeadListFields, listProjection, pickListed, parseLeadListOmit, omitProjection,
} from '@/lib/lead-list-fields';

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

  it('never offers contact data: the only contact field is a count the database computes', () => {
    expect(LIST_FIELDS.filter((f) => /contact|email|phone/i.test(f))).toEqual(['contactCount']);
    expect(listProjection(['contactCount'])).toEqual({ _id: 1, fingerprint: 1, createdAt: 1, contactCount: CONTACT_COUNT });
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

// Issue 420: whole leads without application-kept fields.
describe('lead list omit', () => {
  it('is off when the parameter is absent', () => {
    expect(parseLeadListOmit(null)).toBeNull();
  });

  it('reads the omittable fields, dropping repeats', () => {
    expect(parseLeadListOmit('scoreProfile, ticketSizeEstimate,scoreProfile')).toEqual({ omit: ['scoreProfile', 'ticketSizeEstimate'] });
  });

  it('refuses an empty list and any field that is not omittable, naming it', () => {
    expect(parseLeadListOmit(' , ')).toEqual({ error: 'omit is empty' });
    for (const bad of ['_id', 'fingerprint', 'createdAt', 'contacts', 'entity_name', '$where']) {
      const r = parseLeadListOmit(`scoreProfile,${bad}`);
      expect(r && 'error' in r ? r.error : '').toContain(`"${bad}"`);
    }
  });

  it('never omits what the dedup or the research agent reads', () => {
    for (const kept of ['_id', 'fingerprint', 'createdAt', 'entity_name', 'url', 'contacts', 'value_proposition', 'notes']) {
      expect((OMIT_FIELDS as readonly string[]).includes(kept)).toBe(false);
    }
  });

  it('projects the omitted fields out', () => {
    expect(omitProjection(['scoreProfile', 'mergeKey'])).toEqual({ scoreProfile: 0, mergeKey: 0 });
  });
});

// Issue 420: the light list shows the board column the whole list shows.
describe('light list board column', () => {
  it('cleans the column the way the whole list does', () => {
    const doc = (kanbanColumn: unknown) => ({ _id: 'x', kanbanColumn });
    expect(pickListed(doc(' qualified '), ['kanbanColumn'])).toEqual({ _id: 'x', kanbanColumn: 'QUALIFIED' });
    expect(pickListed(doc('NOT_A_COLUMN'), ['kanbanColumn'])).toEqual({ _id: 'x', kanbanColumn: 'DISCOVERED' });
    expect(pickListed(doc(undefined), ['kanbanColumn'])).toEqual({ _id: 'x', kanbanColumn: 'DISCOVERED' });
    expect(pickListed(doc(7), ['kanbanColumn'])).toEqual({ _id: 'x', kanbanColumn: 'DISCOVERED' });
  });
});

// Issue 425: a revision mark per lead, and exactly the leads asked for.
describe('lead revision and ids', () => {
  it('computes the revision in the database over the whole stored lead', () => {
    expect(listProjection(['revision'])).toEqual({ _id: 1, fingerprint: 1, createdAt: 1, revision: REVISION });
    expect(REVISION).toEqual({ $toString: { $toHashedIndexKey: '$$ROOT' } });
  });

  it('is off when ids is absent', () => {
    expect(parseLeadIds(null)).toBeNull();
  });

  it('reads lead ids, trimming and dropping repeats', () => {
    const a = 'a'.repeat(24);
    const b = '0123456789abcdefABCDEF01';
    expect(parseLeadIds(` ${a},${b} ,${a}`)).toEqual({ ids: [a, b] });
  });

  it('refuses an empty list, a value that is not a lead id, and more than the limit', () => {
    expect(parseLeadIds(' , ')).toEqual({ error: 'ids is empty' });
    for (const bad of ['abc', '{"$ne":null}', 'g'.repeat(24), 'a'.repeat(25)]) {
      const r = parseLeadIds(`${'a'.repeat(24)},${bad}`);
      expect(r && 'error' in r ? r.error : '').toContain('is not a lead id');
    }
    const many = Array.from({ length: MAX_LEAD_IDS + 1 }, (_, i) => i.toString(16).padStart(24, '0')).join(',');
    expect(parseLeadIds(many)).toEqual({ error: `ids holds ${MAX_LEAD_IDS + 1}; at most ${MAX_LEAD_IDS} per request` });
    const exactly = Array.from({ length: MAX_LEAD_IDS }, (_, i) => i.toString(16).padStart(24, '0')).join(',');
    expect(parseLeadIds(exactly)).toEqual({ ids: exactly.split(',') });
  });
});
