import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  INBOUND_FORM_SLUG_RE,
  normalizeInboundFormSlugInput,
  sanitizeInboundFormSlug,
  effectiveInboundFormSlug,
} from '@/app/lib/sales-settings';

const mockSettingsRows: Array<{ brand: string; tenantId?: string; inboundFormSlug?: string }> = [];

const mockDb = {
  collection: vi.fn(() => ({
    findOne: vi.fn(async (query: Record<string, any>) => {
      if (query.inboundFormSlug && query.brand?.$ne) {
        return (
          mockSettingsRows.find(
            (r) => r.brand !== query.brand.$ne && r.inboundFormSlug === query.inboundFormSlug
          ) || null
        );
      }
      if (query.inboundFormSlug) {
        return mockSettingsRows.find((r) => r.inboundFormSlug === query.inboundFormSlug) || null;
      }
      if (query.brand) {
        return mockSettingsRows.find((r) => r.brand === query.brand) || null;
      }
      return null;
    }),
  })),
};

vi.mock('@/lib/mongodb', () => ({
  default: Promise.resolve({ db: () => mockDb }),
  isMongoConfigured: () => true,
}));

vi.mock('@/app/lib/brand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/lib/brand')>();
  return {
    ...actual,
    resolveBrand: vi.fn(async (val: string | undefined | null) => {
      const n = String(val || '').toLowerCase();
      if (!n) return 'cogmap';
      if (n === 'cogmap' || n === 'cogmapsales') return 'cogmap';
      if (n === 'seyu' || n === 'seyusales') return 'seyu';
      if (n === 'dvsc' || n === 'dvscsales') return 'dvsc';
      return null;
    }),
  };
});

import {
  validateCustomInboundFormSlugForBrand,
  resolveBrandForInboundForm,
  getEffectiveInboundFormSlugForBrand,
} from '@/lib/inbound-form-slug';

describe('inbound form custom URL slug helpers and resolver (issue 369)', () => {
  beforeEach(() => {
    mockSettingsRows.length = 0;
  });

  it('normalizes user input including /forms/ prefix, spaces, dots, accents, and uppercase', () => {
    expect(normalizeInboundFormSlugInput('/forms/Request Demo.2026')).toBe('request-demo-2026');
    expect(normalizeInboundFormSlugInput('Café_VIP_Pass')).toBe('cafe-vip-pass');
    expect(INBOUND_FORM_SLUG_RE.test('request-demo-2026')).toBe(true);
    expect(sanitizeInboundFormSlug('request-demo-')).toBe('request-demo');
    expect(sanitizeInboundFormSlug('a')).toBe('');
    expect(effectiveInboundFormSlug('cogmap', '')).toBe('cogmap');
    expect(effectiveInboundFormSlug('cogmap', 'cognitive-demo')).toBe('cognitive-demo');
  });

  it('validates custom slugs and enforces cross-workspace uniqueness and reserved brand aliases', async () => {
    mockSettingsRows.push({ brand: 'dvsc', inboundFormSlug: 'vip-sponsors' });

    const okCustom = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', 'cognitive-demo');
    expect(okCustom).toEqual({ ok: true, slug: 'cognitive-demo' });

    const ownReset = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', 'cogmap');
    expect(ownReset).toEqual({ ok: true, slug: '' });

    const cleared = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', '   ');
    expect(cleared).toEqual({ ok: true, slug: '' });

    const tooShort = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', 'x');
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) expect(tooShort.status).toBe(400);

    const reservedBrand = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', 'seyusales');
    expect(reservedBrand.ok).toBe(false);
    if (!reservedBrand.ok) expect(reservedBrand.status).toBe(409);

    const takenByOther = await validateCustomInboundFormSlugForBrand(mockDb as any, 'cogmap', 'vip-sponsors');
    expect(takenByOther.ok).toBe(false);
    if (!takenByOther.ok) expect(takenByOther.status).toBe(409);
  });

  it('resolves custom form slugs first while keeping canonical brand slugs backward-compatible', async () => {
    mockSettingsRows.push({ brand: 'cogmap', tenantId: 'default', inboundFormSlug: 'cognitive-demo' });

    expect(await resolveBrandForInboundForm('cognitive-demo')).toBe('cogmap');
    expect(await resolveBrandForInboundForm('cogmap')).toBe('cogmap');
    expect(await resolveBrandForInboundForm('unknown-form-slug')).toBeNull();
    expect(await resolveBrandForInboundForm('')).toBeNull();
    expect(await getEffectiveInboundFormSlugForBrand('cogmap')).toBe('cognitive-demo');
    expect(await getEffectiveInboundFormSlugForBrand('seyu')).toBe('seyu');
  });
});
