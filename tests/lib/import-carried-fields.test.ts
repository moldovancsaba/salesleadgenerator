import { describe, it, expect } from 'vitest';
import { carriedDealId, carriedDeals, carriedExtraFields } from '../../lib/import-carried-fields';

// Issue #436 — the lead import carries the input's deals[] and extraFields
// onto the created lead verbatim (no sanitizeDeals rewrite: a HUF deal
// value must not come back stored as USD), and keeps today's defaults
// when the input carries neither. A deal that arrives without an id
// gains a stable one, because deal actions address deals by id.

describe('carriedDeals', () => {
  it('returns deals that carry an id unchanged, currency and extra keys included', () => {
    const deals = [
      { id: 'deal_a', value: 4500000, currency: 'HUF', label: 'Webshop rebuild', note: 'per signed quote, 2026-11-13' },
      { id: 'deal_b', value: 1200, currency: 'EUR', label: 'Support', probability: 40 },
    ];
    expect(carriedDeals(deals)).toEqual(deals);
  });

  it('adds a stable id to a deal that arrives without one, preserving every source field', () => {
    const deal = { value: 4500000, currency: 'HUF', label: 'Webshop rebuild', note: 'per signed quote, 2026-11-13' };
    const [carried] = carriedDeals([deal]);
    expect(carried).toEqual({ ...deal, id: carriedDealId(deal) });
    expect(carried.id).toMatch(/^deal_import_[a-f0-9]{16}$/);
    // The same payload yields the same identity; a different one does not.
    expect(carriedDeals([deal])[0].id).toBe(carried.id);
    expect(carriedDeals([{ ...deal, value: 4500001 }])[0].id).not.toBe(carried.id);
  });

  it('keeps the previous default for missing or non-array input', () => {
    expect(carriedDeals(undefined)).toEqual([]);
    expect(carriedDeals(null)).toEqual([]);
    expect(carriedDeals('deal')).toEqual([]);
    expect(carriedDeals({ value: 1 })).toEqual([]);
  });

  it('drops entries that are not plain objects', () => {
    const [kept] = carriedDeals([{ id: 'deal_a', value: 1 }, 'x', 7, null, [{ value: 2 }]]);
    expect(kept).toEqual({ id: 'deal_a', value: 1 });
  });
});

describe('carriedExtraFields', () => {
  it('returns the input bag unchanged', () => {
    const bag = { sourceSystem: 'business2027', opportunityId: 'DRV-01', flags: { verified: true } };
    expect(carriedExtraFields(bag)).toEqual(bag);
  });

  it('returns undefined when there is no bag to carry', () => {
    expect(carriedExtraFields(undefined)).toBeUndefined();
    expect(carriedExtraFields(null)).toBeUndefined();
    expect(carriedExtraFields([1, 2])).toBeUndefined();
    expect(carriedExtraFields('bag')).toBeUndefined();
  });
});
