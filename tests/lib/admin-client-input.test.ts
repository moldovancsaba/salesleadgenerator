import { describe, it, expect } from 'vitest';
import { formatClientDate, sanitizeStringArray, parseCurrency } from '../../lib/admin-client-input';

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
});
