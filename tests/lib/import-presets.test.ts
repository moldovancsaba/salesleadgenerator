import { describe, it, expect } from 'vitest';
import {
  NO_OPPORTUNITY_KEY,
  OpportunityTally,
  importPresetTags,
  importSourceFor,
  opportunityKeysOf,
} from '../../lib/import-presets';

// Issue #434 — the business2027 import preset: its own source label and
// tag, and a per-opportunity response summary. Every other preset keeps
// the behaviour it had before.

describe('importSourceFor', () => {
  it('maps each preset to the source it has always stamped, except business2027', () => {
    expect(importSourceFor('apollo')).toBe('apollo');
    expect(importSourceFor('google_sheets')).toBe('crm_import_google_sheets');
    expect(importSourceFor('hubspot')).toBe('crm_import_hubspot');
    expect(importSourceFor('business2027')).toBe('business2027_import');
  });
});

describe('importPresetTags', () => {
  it('adds the business2027 tag only for the business2027 preset', () => {
    expect(importPresetTags('google_sheets')).toEqual(['crm-import', 'source:google_sheets']);
    expect(importPresetTags('apollo')).toEqual(['crm-import', 'source:apollo']);
    expect(importPresetTags('business2027')).toEqual(['crm-import', 'source:business2027', 'business2027']);
  });
});

describe('opportunityKeysOf', () => {
  it('extracts distinct b2027-opp values', () => {
    expect(opportunityKeysOf(['b2027-opp:EM2-099', 'other'])).toEqual(['EM2-099']);
    expect(opportunityKeysOf(['b2027-opp:EM-1', 'b2027-opp:EM-2', 'b2027-opp:EM-1'])).toEqual(['EM-1', 'EM-2']);
  });

  it('falls back to the no-opportunity key when there is no usable tag', () => {
    expect(opportunityKeysOf([])).toEqual([NO_OPPORTUNITY_KEY]);
    expect(opportunityKeysOf(undefined)).toEqual([NO_OPPORTUNITY_KEY]);
    expect(opportunityKeysOf(['b2027-opp:', 42, null])).toEqual([NO_OPPORTUNITY_KEY]);
  });
});

describe('OpportunityTally', () => {
  it('tallies outcomes per opportunity, with untagged leads on their own row', () => {
    const tally = new OpportunityTally();
    tally.add(['b2027-opp:EM2-099'], 'created');
    tally.add(['b2027-opp:EM2-099'], 'created');
    tally.add(['b2027-opp:EM2-099'], 'skipped');
    tally.add(['b2027-opp:WA-10'], 'updated');
    tally.add([], 'created');
    tally.add(['b2027-opp:EM2-100'], 'errors');
    expect(tally.summary()).toEqual({
      'EM2-099': { created: 2, updated: 0, skipped: 1, errors: 0 },
      'WA-10': { created: 0, updated: 1, skipped: 0, errors: 0 },
      '(none)': { created: 1, updated: 0, skipped: 0, errors: 0 },
      'EM2-100': { created: 0, updated: 0, skipped: 0, errors: 1 },
    });
  });

  it('gives prototype-named opportunity keys rows of their own, without touching Object.prototype', () => {
    const tally = new OpportunityTally();
    tally.add(['b2027-opp:__proto__'], 'updated');
    tally.add(['b2027-opp:constructor'], 'created');
    tally.add(['b2027-opp:toString'], 'skipped');
    const summary = tally.summary();
    expect(Object.prototype.hasOwnProperty.call(summary, '__proto__')).toBe(true);
    expect(summary['__proto__']).toEqual({ created: 0, updated: 1, skipped: 0, errors: 0 });
    expect(summary['constructor']).toEqual({ created: 1, updated: 0, skipped: 0, errors: 0 });
    expect(summary['toString']).toEqual({ created: 0, updated: 0, skipped: 1, errors: 0 });
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
    expect((Object.prototype as Record<string, unknown>).updated).toBeUndefined();
  });
});
