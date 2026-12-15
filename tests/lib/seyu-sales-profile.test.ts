import { describe, it, expect } from 'vitest';
import { FALLBACK_BRAND_CONFIG, getForbiddenTermsFor } from '@/app/lib/brand';
import { validateBattlecardPayload } from '@/app/lib/battlecards/validate-battlecard';
import { getDefaultOutreachTemplates } from '@/app/lib/outreach/default-templates';
import {
  SEYU_SALES_VOCABULARY,
  SEYU_PRODUCT_LINES,
  SEYU_STARTER_BATTLECARDS,
  SEYU_DISCOVERY_PROMPT,
  SEYU_ENRICHMENT_PROMPT,
  buildSeyuSalesSettings,
} from '@/lib/seyu-sales-profile';

// Mirrors OpenClaw's `discover.slg_queries(logic)` so unit tests guarantee
// Seyu's SalesSettings always produce clean buyer-domain search queries
// without vendor-only tokens (issue 375).
function simulateLocalAgentDiscoveryQueries(logic: ReturnType<typeof buildSeyuSalesSettings>): string[] {
  const industry = logic.mainIndustry || '';
  const types = logic.customerTypes || [];
  const example = logic.exampleCustomer?.name || '';
  const productName = logic.products.find((p) => p.name.trim())?.name.trim() || '';
  const stopWords = new Set(['and', 'the', 'of', 'for', 'with', 'tools', 'services']);
  const words = (productName.match(/[A-Za-z0-9]+/g) || []).filter(
    (w) => !stopWords.has(w.toLowerCase())
  );
  const productContext = words.join(' ');
  const qs = types.map((t) =>
    [t.replace(/_/g, ' '), industry, productContext, 'organization official website']
      .filter(Boolean)
      .join(' ')
  );
  if (example) {
    qs.push(`${example} ${industry} clubs list`);
  }
  return qs;
}

describe('Seyu researched sales settings & local agent profile (issue 375)', () => {
  it('narrows FALLBACK_BRAND_CONFIG.seyu customerTypes to exclude schools and academies and enables lead-gen/enrichment', () => {
    expect(FALLBACK_BRAND_CONFIG.seyu.salesVocabulary).toEqual(SEYU_SALES_VOCABULARY);
    expect(FALLBACK_BRAND_CONFIG.seyu.salesVocabulary?.customerTypes).toEqual([
      'sports_clubs',
      'federations',
      'event_organisers',
    ]);
    expect(FALLBACK_BRAND_CONFIG.seyu.salesVocabulary?.customerTypes).not.toContain('schools');
    expect(FALLBACK_BRAND_CONFIG.seyu.salesVocabulary?.customerTypes).not.toContain('academies');
    expect(FALLBACK_BRAND_CONFIG.seyu.needsLeadGeneration).toBe(true);
    expect(FALLBACK_BRAND_CONFIG.seyu.needsEnrichment).toBe(true);
  });

  it('structures all 5 rate-card-grounded EUR Seyu product lines while preserving operator team fields', () => {
    const merged = buildSeyuSalesSettings({
      contactPerson: 'Workspace Operator',
      assignedUserIds: ['sso-user-a', 'sso-user-b'],
      defaultDealOwnerEmail: 'operator@example.com',
      salesCycle: '6_12_months',
      inboundFormSlug: 'seyu-partner-intake',
    });

    expect(merged.brand).toBe('seyu');
    expect(merged.mainIndustry).toBe('Professional Sports & Live Events');
    expect(merged.contactPerson).toBe('Workspace Operator');
    expect(merged.assignedUserIds).toEqual(['sso-user-a', 'sso-user-b']);
    expect(merged.defaultDealOwnerEmail).toBe('operator@example.com');
    expect(merged.salesCycle).toBe('6_12_months');
    expect(merged.inboundFormSlug).toBe('seyu-partner-intake');
    expect(merged.customerTypes).toEqual([
      'sports_clubs',
      'federations',
      'event_organisers',
      'sponsors',
      'brands',
    ]);
    expect(merged.products).toHaveLength(5);
    expect(SEYU_PRODUCT_LINES.map((p) => p.pricing)).toEqual([
      {
        perEventPrice: 1100,
        campaignPrice: 15000,
        campaignDurationMonths: 9,
        customQuotationTypicalValue: 15000,
      },
      {
        campaignPrice: 25000,
        campaignDurationMonths: 3,
        customQuotationTypicalValue: 25000,
      },
      { oneTimePrice: 6200 },
      { monthlyPrice: 550, annualPrice: 6600 },
      { perEventPrice: 3300, campaignPrice: 10000, campaignDurationMonths: 1 },
    ]);
    expect(merged.exampleCustomer.name).toBe('AS Roma');
    expect(merged.exampleCustomer.totalContractValue).toBe(15000);
    expect(merged.revenueTarget).toEqual({
      amount: 750000,
      currency: 'EUR',
      period: 'annual',
    });
  });

  it('generates clean buyer-domain discovery queries for local OpenClaw agents without vendor-only tokens', () => {
    const settings = buildSeyuSalesSettings(null);
    const queries = simulateLocalAgentDiscoveryQueries(settings);

    expect(queries).toHaveLength(6);
    for (const q of queries) {
      expect(q.toLowerCase()).not.toContain('selfiecam');
      expect(q).not.toMatch(/@/);
      expect(q.length).toBeGreaterThanOrEqual(5);
      expect(q.length).toBeLessThanOrEqual(240);
      expect(q.split(/\s+/).length).toBeLessThanOrEqual(40);
    }
    expect(queries[0]).toBe(
      'sports clubs Professional Sports & Live Events Fan Engagement Sponsorship Activation organization official website'
    );
    expect(queries[3]).toBe(
      'sponsors Professional Sports & Live Events Fan Engagement Sponsorship Activation organization official website'
    );
    expect(queries[5]).toBe('AS Roma Professional Sports & Live Events clubs list');
  });

  it('validates all Seyu starter battlecards cleanly against cross-brand forbidden terms', async () => {
    const forbidden = await getForbiddenTermsFor('seyu');
    expect(SEYU_STARTER_BATTLECARDS.length).toBe(3);
    for (const card of SEYU_STARTER_BATTLECARDS) {
      const errors = validateBattlecardPayload(card, 'seyu', forbidden);
      expect(errors).toEqual([]);
    }
  });

  it('includes sponsor/brand and federation/event outreach templates and grounded workspace prompts', () => {
    const templates = getDefaultOutreachTemplates('seyu');
    expect(templates.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'seyu-club-fan-engagement',
        'seyu-arena-sponsorship-activation',
        'seyu-linkedin-connect',
        'seyu-sponsor-brand-activation',
        'seyu-federation-event-activation',
      ])
    );
    expect(SEYU_DISCOVERY_PROMPT).toContain('Strict Disqualifiers');
    expect(SEYU_DISCOVERY_PROMPT).toContain('93%');
    expect(SEYU_ENRICHMENT_PROMPT).toContain('pro_for_organization');
  });
});
