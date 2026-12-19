import { describe, it, expect } from 'vitest';
import { validateLeadPayload, validatePatchPayload, hasContactDetail } from '../../lib/validate-lead';

const basePayload = {
  entity_name: 'ACME FC',
  url: 'https://example.com',
  country: 'US',
  kanbanColumn: 'DISCOVERED',
  ice: { impact: 5, confidence: 5, ease: 5 },
  contacts: [{ name: 'John Doe', email: 'john@example.com', phone: '+1-555-555-5555', isDecisionMaker: true }],
};

describe('validateLeadPayload', () => {
  it('allows valid cogmap payload', () => {
    const result = validateLeadPayload({ ...basePayload, pro_for_organization: ['a'], con_for_organization: ['b'] }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('accepts the same generic pro/con field on both brands', () => {
    const cogmapResult = validateLeadPayload({ ...basePayload, pro_for_organization: ['x'], con_for_organization: ['y'] }, 'cogmap', []);
    const seyuResult = validateLeadPayload({ ...basePayload, pro_for_organization: ['x'], con_for_organization: ['y'] }, 'seyu', []);
    expect(cogmapResult.valid).toBe(true);
    expect(seyuResult.valid).toBe(true);
  });

  it('rejects a non-array pro_for_organization value', () => {
    const result = validateLeadPayload({ ...basePayload, pro_for_organization: 'not-an-array' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('pro_for_organization must be an array of strings'))).toBe(true);
  });

  it('rejects invalid country and bad URL', () => {
    const result = validateLeadPayload({ ...basePayload, country: 'USA', url: 'not-a-url' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('country must be an ISO 3166-1 alpha-2 country code (e.g. ES, GB, US)');
    expect(result.errors.some((e) => e.includes('url must be a valid HTTP(S) URL'))).toBe(true);
  });

  // Issue #223: each of these passed the old two-capitals check and reached
  // production, derived from the first letters of a free-text region.
  it.each(['SP', 'CE', 'EM', 'EU', 'EA', 'LO'])('rejects the non-ISO code %s', (country) => {
    const result = validateLeadPayload({ ...basePayload, country }, 'cogmap', []);
    expect(result.valid).toBe(false);
  });

  it.each(['ES', 'GB', 'CH', 'XK'])('accepts the real code %s', (country) => {
    expect(validateLeadPayload({ ...basePayload, country }, 'cogmap', []).valid).toBe(true);
  });

  it('checks country on a partial update only when it is sent', () => {
    expect(validateLeadPayload({ notes: 'x' }, 'cogmap', [], { partial: true }).valid).toBe(true);
    expect(validateLeadPayload({ country: 'SP' }, 'cogmap', [], { partial: true }).valid).toBe(false);
  });

  it('rejects invalid ICE values', () => {
    const result = validateLeadPayload({ ...basePayload, ice: { impact: 0, confidence: 11, ease: 5 } }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('ice.impact must be an integer between 1 and 10'))).toBe(true);
    expect(result.errors.some((e) => e.includes('ice.confidence must be an integer between 1 and 10'))).toBe(true);
  });

  // Real, twice-independently-recurring bug (issue #132: Estonian Basketball
  // Association, Slovak Football Association) — a Number.isFinite()-only
  // check previously let a non-integer ICE value through undetected. This
  // guards the fix at the write boundary rather than relying on every
  // caller to self-police.
  it('rejects a non-integer ICE value even when in range', () => {
    const result = validateLeadPayload({ ...basePayload, ice: { impact: 5.5, confidence: 5, ease: 5 } }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('ice.impact must be an integer between 1 and 10'))).toBe(true);
  });

  it('allows a payload with no size field at all (not required)', () => {
    const result = validateLeadPayload(basePayload, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows each of the 4 documented size values', () => {
    for (const size of ['Small', 'Medium', 'Large', 'Enterprise']) {
      const result = validateLeadPayload({ ...basePayload, size }, 'cogmap', []);
      expect(result.valid).toBe(true);
    }
  });

  it('rejects a free-text size value outside the documented enum', () => {
    const result = validateLeadPayload({ ...basePayload, size: 'Pan-European league' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('size must be one of: Small, Medium, Large, Enterprise'))).toBe(true);
  });

  it('ignores legacy decision_maker_*/contact_phone fields rather than erroring (hard cutover, issue #45)', () => {
    const result = validateLeadPayload({
      ...basePayload,
      decision_maker_name: 'Jane Doe',
      decision_maker_contact: 'jane@example.com',
      contact_phone: '+1-555-000-0000',
    }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });
});

describe('validateLeadPayload with { partial: true } (used by PUT /api/leads/:id)', () => {
  it('allows a minimal partial update touching only one unrelated field', () => {
    const result = validateLeadPayload({ notes: 'called back, interested' }, 'cogmap', [], { partial: true });
    expect(result.valid).toBe(true);
  });

  it('still rejects a malformed url if url is included in the partial payload', () => {
    const result = validateLeadPayload({ url: 'not-a-url' }, 'cogmap', [], { partial: true });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('url must be a valid HTTP(S) URL'))).toBe(true);
  });

  it('still rejects an out-of-range ICE value if ice is included in the partial payload', () => {
    const result = validateLeadPayload({ ice: { impact: 0, confidence: 5, ease: 5 } }, 'cogmap', [], { partial: true });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('ice.impact must be an integer between 1 and 10'))).toBe(true);
  });

  it('still rejects a non-array pro_for_organization value on a partial update', () => {
    const result = validateLeadPayload({ pro_for_organization: 'not-an-array' }, 'cogmap', [], { partial: true });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('pro_for_organization must be an array of strings'))).toBe(true);
  });

  it('a full payload with { partial: true } behaves the same as without it', () => {
    const withPartial = validateLeadPayload(basePayload, 'cogmap', [], { partial: true });
    const withoutPartial = validateLeadPayload(basePayload, 'cogmap', []);
    expect(withPartial.valid).toBe(true);
    expect(withoutPartial.valid).toBe(true);
  });

  it('rejects an out-of-enum size on a partial update that only touches size', () => {
    const result = validateLeadPayload({ size: 'Pan-European league' }, 'cogmap', [], { partial: true });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('size must be one of'))).toBe(true);
  });
});

describe('validatePatchPayload', () => {
  it('rejects non-whitelisted action', () => {
    const result = validatePatchPayload({ action: 'UNKNOWN' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('action must be one of'))).toBe(true);
  });

  it('allows COLUMN_MOVE with allowed fields', () => {
    const result = validatePatchPayload({ action: 'COLUMN_MOVE', kanbanColumn: 'QUALIFIED', sortOrder: 1 }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows RESCAN_TECH with no extra fields (issue #69)', () => {
    const result = validatePatchPayload({ action: 'RESCAN_TECH' }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows SET_FORECAST_CATEGORY with a valid category (issue 204)', () => {
    const result = validatePatchPayload({ action: 'SET_FORECAST_CATEGORY', forecastCategory: 'commit' }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows SET_FORECAST_CATEGORY with omitted category (issue 285)', () => {
    const result = validatePatchPayload({ action: 'SET_FORECAST_CATEGORY', forecastCategory: 'omitted' }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows SET_FORECAST_CATEGORY with null to clear an override', () => {
    const result = validatePatchPayload({ action: 'SET_FORECAST_CATEGORY', forecastCategory: null }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('rejects SET_FORECAST_CATEGORY with an invalid category', () => {
    const result = validatePatchPayload({ action: 'SET_FORECAST_CATEGORY', forecastCategory: 'maybe' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('forecastCategory'))).toBe(true);
  });
});

// Regression coverage: MODIFY previously called validateLeadPayload without
// { partial: true }, so every real MODIFY payload the shipped UI sends
// (which never resends entity_name/url/country/kanbanColumn/ice on an edit
// that doesn't touch them) was rejected before executeLeadAction's actual
// field-update logic ever ran — Edit Lead Details, actual-deal-value
// capture, and the manual ticket-size-override clear were all broken.
describe('validatePatchPayload MODIFY (partial-update regression)', () => {
  it('allows a MODIFY payload that only sets actualDealValueUsd', () => {
    const result = validatePatchPayload({ action: 'MODIFY', actualDealValueUsd: 50000 }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows a MODIFY payload that only clears a manual ticket-size override', () => {
    const result = validatePatchPayload({ action: 'MODIFY', clearManualTicketSizeOverride: true }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('allows the real Edit Lead Details payload shape (no country/kanbanColumn/ice)', () => {
    const result = validatePatchPayload({
      action: 'MODIFY',
      entity_name: 'Acme FC', url: 'https://acme.example.com', address: '123 Main St',
      general_contact: 'info@acme.com', size: 'Medium', industry: 'Academy',
      sport_or_sector: 'Soccer', level_league: 'D1', value_proposition: 'Great fit',
      notes: '', tags: [],
    }, 'cogmap', []);
    expect(result.valid).toBe(true);
  });

  it('still rejects a MODIFY payload with a present-but-malformed url', () => {
    const result = validatePatchPayload({ action: 'MODIFY', url: 'not-a-url' }, 'cogmap', []);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes('url must be a valid HTTP(S) URL'))).toBe(true);
  });
});

// Issue #391 — the creation-time gate accepts a lead with at least one contact detail.
describe('hasContactDetail', () => {
  it('is true for a named contact without email or phone', () => {
    expect(hasContactDetail({ contacts: [{ name: 'Jordan Smith' }] })).toBe(true);
  });
  it('is true for an unnamed contact with an email', () => {
    expect(hasContactDetail({ contacts: [{ name: '', email: 'info@example.com' }] })).toBe(true);
  });
  it('is true for an unnamed contact with a phone', () => {
    expect(hasContactDetail({ contacts: [{ phone: '+36 1 234 5678' }] })).toBe(true);
  });
  it('is true for a general contact alone', () => {
    expect(hasContactDetail({ contacts: [], general_contact: 'office@example.com' })).toBe(true);
  });
  it('is false with no contact and no general contact', () => {
    expect(hasContactDetail({ contacts: [] })).toBe(false);
    expect(hasContactDetail({})).toBe(false);
    expect(hasContactDetail(null)).toBe(false);
  });
  it('does not count whitespace-only or non-string values', () => {
    expect(hasContactDetail({ contacts: [{ name: '  ', email: ' ', phone: '' }], general_contact: '   ' })).toBe(false);
    expect(hasContactDetail({ contacts: [{ name: 5, email: null }, null] })).toBe(false);
  });
});
