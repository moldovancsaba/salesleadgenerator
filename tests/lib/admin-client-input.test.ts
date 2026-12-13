import { describe, it, expect } from 'vitest';
import {
  CLIENT_SLUG_RE, formatClientDate, sanitizeStringArray, parseCurrency,
  slugifyClientName, normalizeClientSlugInput,
} from '../../lib/admin-client-input';

describe('formatClientDate (issue 363)', () => {
  it('renders a dash instead of Invalid Date for missing or unparseable values', () => {
    expect(formatClientDate(undefined)).toBe('—');
    expect(formatClientDate('')).toBe('—');
    expect(formatClientDate('not-a-date')).toBe('—');
    expect(formatClientDate(null)).toBe('—');
  });

  it('formats a valid ISO timestamp', () => {
    expect(formatClientDate('2026-12-01T10:00:00.000Z')).not.toBe('—');
    expect(formatClientDate('2026-12-01T10:00:00.000Z')).not.toMatch(/invalid/i);
  });
});

describe('admin client input helpers', () => {
  it('sanitizeStringArray lowercases, trims and de-duplicates', () => {
    expect(sanitizeStringArray([' A ', 'a', 'b', 3, ''])).toEqual(['a', 'b']);
    expect(sanitizeStringArray('x')).toEqual([]);
  });

  it('parseCurrency only accepts supported codes', () => {
    expect(parseCurrency('USD')).toBe('USD');
    expect(parseCurrency('XXX')).toBeNull();
    expect(parseCurrency(undefined)).toBeNull();
  });

  it('slugifyClientName derives valid slugs from display names including accents, dots, and spaces (issue 368)', () => {
    expect(slugifyClientName('Acme Sports')).toBe('acme-sports');
    expect(slugifyClientName('Café Racket.land!')).toBe('cafe-racket-land');
    expect(slugifyClientName('2026 Pro League')).toBe('pro-league');
    expect(CLIENT_SLUG_RE.test(slugifyClientName('Acme Sports'))).toBe(true);
    expect(CLIENT_SLUG_RE.test(slugifyClientName('Café Racket.land!'))).toBe(true);
  });

  it('normalizeClientSlugInput handles iOS capitalization, dots, spaces, underscores, and mid-typing hyphens (issue 368)', () => {
    expect(normalizeClientSlugInput('My Client.Co_1')).toBe('my-client-co-1');
    expect(normalizeClientSlugInput('acme-')).toBe('acme-');
    expect(normalizeClientSlugInput('123Acme')).toBe('acme');
  });
});
