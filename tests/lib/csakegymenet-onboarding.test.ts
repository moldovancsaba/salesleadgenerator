import { describe, it, expect } from 'vitest';
import {
  buildCsakegymenetBrandRecord,
  buildCsakegymenetLandingPages,
} from '@/lib/csakegymenet-onboarding';
import { isMarketingPromoConsent } from '@/lib/inbound-lead-form';

describe('csakegymenet-onboarding', () => {
  it('builds a clean workspace brand record with autonomous discovery/enrichment disabled', () => {
    const brand = buildCsakegymenetBrandRecord('2026-12-31T18:00:00Z');
    expect(brand.slug).toBe('csakegymenet');
    expect(brand.aliases).toContain('dechertaron');
    expect(brand.needsLeadGeneration).toBe(false);
    expect(brand.needsEnrichment).toBe(false);
    expect(brand.fromEmail).toBe('csakegymenet@haho.ai');
  });

  it('defines Hungarian subscribe and collaboration landing pages whose opt-in checkboxes promote subscribers to ENGAGED', () => {
    const pages = buildCsakegymenetLandingPages('2026-12-31T18:00:00Z');
    expect(pages.map((p) => p.slug)).toEqual(['feliratkozas', 'kapcsolodas']);

    for (const page of pages) {
      expect(page.published).toBe(true);
      expect(page.blocks?.showDigitalPasses).toBe(false);
      expect(page.confirmationEmail?.enabled).toBe(true);
      const consentField = page.fields.find((f) => f.leadProperty === 'custom_consent_checkbox');
      expect(consentField).toBeDefined();
      expect(
        isMarketingPromoConsent({
          key: consentField!.id,
          label: consentField!.label,
          value: true,
        })
      ).toBe(true);
    }
  });
});
