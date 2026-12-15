import { describe, it, expect } from 'vitest';
import { FALLBACK_BRAND_CONFIG, CURRENCY_CODES, CURRENCY_CODE_OPTIONS, resolveBrand, getBrandConfig, getAllBrandConfigs, getForbiddenTermsFor } from '../../app/lib/brand';

describe('FALLBACK_BRAND_CONFIG currency', () => {
  it('reports Sport Listing in USD and Seyu in EUR — zero currency regression for existing brands', () => {
    expect(FALLBACK_BRAND_CONFIG['sport-listing'].currency).toBe('USD');
    expect(FALLBACK_BRAND_CONFIG.seyu.currency).toBe('EUR');
  });

  it('reports DVSC in EUR (issue 147)', () => {
    expect(FALLBACK_BRAND_CONFIG.dvsc.currency).toBe('EUR');
  });

  it('every FALLBACK_BRAND_CONFIG entry has a currency drawn from CURRENCY_CODES', () => {
    for (const config of Object.values(FALLBACK_BRAND_CONFIG)) {
      expect(CURRENCY_CODES).toContain(config.currency);
    }
  });
});

describe('CURRENCY_CODE_OPTIONS / CURRENCY_CODES', () => {
  it('CURRENCY_CODES is derived from CURRENCY_CODE_OPTIONS, not a separate hand-maintained list', () => {
    expect(CURRENCY_CODES).toEqual(CURRENCY_CODE_OPTIONS.map((o) => o.value));
  });

  it('includes both currencies this app currently uses', () => {
    expect(CURRENCY_CODES).toEqual(expect.arrayContaining(['USD', 'EUR']));
  });
});

describe('resolveBrand', () => {
  it('resolves all known brand keys, legacy cogmap/padel-africa aliases, and *sales aliases (issue 373)', async () => {
    expect(await resolveBrand('sport-listing')).toBe('sport-listing');
    expect(await resolveBrand('sport.listing')).toBe('sport-listing');
    expect(await resolveBrand('sportlisting')).toBe('sport-listing');
    expect(await resolveBrand('sportlistingsales')).toBe('sport-listing');
    expect(await resolveBrand('cogmap')).toBe('sport-listing');
    expect(await resolveBrand('cogmapsales')).toBe('sport-listing');
    expect(await resolveBrand('seyu')).toBe('seyu');
    expect(await resolveBrand('seyusales')).toBe('seyu');
    expect(await resolveBrand('dvsc')).toBe('dvsc');
    expect(await resolveBrand('dvscsales')).toBe('dvsc');
    expect(await resolveBrand('padel-africa')).toBe('racket-land');
    expect(await resolveBrand('padelafrica')).toBe('racket-land');
    expect(await resolveBrand('padelafricasales')).toBe('racket-land');
    expect(await resolveBrand('racket-land')).toBe('racket-land');
    expect(await resolveBrand('racket.land')).toBe('racket-land');
    expect(await resolveBrand('racketland')).toBe('racket-land');
    expect(await resolveBrand('egm')).toBe('egm');
    expect(await resolveBrand('egmsales')).toBe('egm');
    expect(await resolveBrand('egm-studio')).toBe('egm');
    expect(await resolveBrand('vegas')).toBe('vegas');
    expect(await resolveBrand('mrvegas')).toBe('vegas');
    expect(await resolveBrand('mr-vegas')).toBe('vegas');
    expect(await resolveBrand('vegassales')).toBe('vegas');
  });

  it('is case-insensitive', async () => {
    expect(await resolveBrand('DVSC')).toBe('dvsc');
    expect(await resolveBrand('Sport-Listing')).toBe('sport-listing');
    expect(await resolveBrand('CogMap')).toBe('sport-listing');
    expect(await resolveBrand('Padel-Africa')).toBe('racket-land');
    expect(await resolveBrand('Racket-Land')).toBe('racket-land');
    expect(await resolveBrand('Racket.Land')).toBe('racket-land');
    expect(await resolveBrand('EGM')).toBe('egm');
    expect(await resolveBrand('Vegas')).toBe('vegas');
    expect(await resolveBrand('MrVegas')).toBe('vegas');
  });

  it('defaults to sport-listing for a genuinely empty/absent value (distinct from an invalid one)', async () => {
    expect(await resolveBrand(undefined)).toBe('sport-listing');
    expect(await resolveBrand(null)).toBe('sport-listing');
    expect(await resolveBrand('')).toBe('sport-listing');
  });

  it('returns null — never a silently guessed brand — for a genuinely unrecognized, non-empty value', async () => {
    expect(await resolveBrand('not_a_real_brand')).toBeNull();
    expect(await resolveBrand('sport-listing; DROP TABLE leads')).toBeNull();
    expect(await resolveBrand('seyuu')).toBeNull();
  });
});

describe('getBrandConfig / getAllBrandConfigs (issue 195 & issue 373)', () => {
  it('getBrandConfig returns Sport Listing config for both sport-listing and legacy cogmap alias when collection is empty', async () => {
    const config = await getBrandConfig('sport-listing');
    expect(config?.label).toBe('Sport Listing');
    expect(config?.dbCollection).toBe('leads');

    const viaLegacyAlias = await getBrandConfig('cogmap');
    expect(viaLegacyAlias?.label).toBe('Sport Listing');
    expect(viaLegacyAlias?.dbCollection).toBe('leads');

    const racketConfig = await getBrandConfig('racket-land');
    expect(racketConfig?.label).toBe('Racket.land');
    expect(racketConfig?.currency).toBe('EUR');
    expect(racketConfig?.dbCollection).toBe('padel_africa_leads');
  });

  it('getBrandConfig returns null for an unknown brand', async () => {
    expect(await getBrandConfig('not_a_real_brand')).toBeNull();
  });

  it('getAllBrandConfigs returns exactly the fallback brands when the collection is empty/unavailable', async () => {
    const all = await getAllBrandConfigs();
    expect(Object.keys(all).sort()).toEqual(['dvsc', 'egm', 'racket-land', 'seyu', 'sport-listing', 'vegas']);
  });
});

describe('getForbiddenTermsFor (issue 195 & issue 373)', () => {
  it('every brand is forbidden from mentioning either other brand\'s own name', async () => {
    expect(await getForbiddenTermsFor('sport-listing')).toEqual(expect.arrayContaining(['seyu', 'dvsc']));
    expect(await getForbiddenTermsFor('seyu')).toEqual(expect.arrayContaining(['sport-listing', 'cogmap', 'dvsc']));
    expect(await getForbiddenTermsFor('dvsc')).toEqual(expect.arrayContaining(['sport-listing', 'cogmap', 'seyu']));
  });

  it('never includes the brand\'s own terms in its own forbidden set (even when queried via legacy cogmap alias)', async () => {
    const sportListingForbidden = await getForbiddenTermsFor('sport-listing');
    expect(sportListingForbidden).not.toContain('sport listing');
    expect(sportListingForbidden).not.toContain('cognitive assessment');

    const legacyAliasForbidden = await getForbiddenTermsFor('cogmap');
    expect(legacyAliasForbidden).not.toContain('sport listing');
    expect(legacyAliasForbidden).not.toContain('cognitive assessment');

    const seyuForbidden = await getForbiddenTermsFor('seyu');
    expect(seyuForbidden).not.toContain('fan selfie');
  });

  it('DVSC\'s derived forbidden set is the full union of other brands', async () => {
    const dvscForbidden = await getForbiddenTermsFor('dvsc');
    expect(dvscForbidden).toEqual(expect.arrayContaining([
      'sport listing', 'cognitive assessment', 'player performance analytics', 'decision-making profiling',
      'sports science', 'situational awareness',
      'fan selfie', 'led screen', 'jumbotron', 'sponsor activation', 'revenue-share', 'revenue share', 'second screen', 'second-screen',
    ]));
  });

  it('an unrecognized brand gets every other brand\'s terms, since none are excluded as "its own"', async () => {
    const unknown = await getForbiddenTermsFor('not_a_real_brand');
    expect(unknown).toEqual(expect.arrayContaining(['sport-listing', 'seyu', 'dvsc']));
  });
});
