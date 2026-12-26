import { describe, expect, it } from 'vitest';
import { emptyFitCriteria, sanitizeFitCriteria, sanitizeSalesSettings } from '../../app/lib/sales-settings';

describe('sales-settings fitCriteria (issue 403)', () => {
  it('returns safe defaults when fitCriteria is absent', () => {
    expect(emptyFitCriteria()).toEqual({
      countries: [],
      industries: [],
      roleKeywords: [],
      excludedDomains: [],
      requireCompanySignal: true,
      minReviewScore: 50,
    });
    const settings = sanitizeSalesSettings({}, 'seyu', 'default', 'EUR');
    expect(settings.fitCriteria).toEqual(emptyFitCriteria());
  });

  it('normalizes comma/newline strings, deduplicates, and clamps minReviewScore', () => {
    const res = sanitizeFitCriteria({
      countries: 'us, gb\nUS; de',
      industries: ['Sports', 'sports', ' Sponsorship '],
      roleKeywords: 'CEO, Head of Partnerships',
      excludedDomains: 'https://www.Competitor.com/about, competitor.com',
      requireCompanySignal: false,
      minReviewScore: 140,
    });
    expect(res).toEqual({
      countries: ['US', 'GB', 'DE'],
      industries: ['Sports', 'Sponsorship'],
      roleKeywords: ['CEO', 'Head of Partnerships'],
      excludedDomains: ['competitor.com'],
      requireCompanySignal: false,
      minReviewScore: 100,
    });
  });
});
