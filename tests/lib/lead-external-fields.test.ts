import { describe, expect, it } from 'vitest';
import {
  carriedExternalPriority,
  carriedLastContactAt,
  compareLeadsByLastContactAt,
  formatLastContactDate,
} from '../../lib/lead-external-fields';

// Issue #433 — the shared validation and ordering behind the carried
// lastContactAt / externalPriority fields: both write paths store the
// same shapes, malformed values are dropped, and the list ordering never
// lets a missing date bury or promote a lead.

describe('carriedLastContactAt', () => {
  it('normalizes a valid date or timestamp to an ISO timestamp', () => {
    expect(carriedLastContactAt('2026-12-22')).toBe('2026-12-22T00:00:00.000Z');
    expect(carriedLastContactAt('2026-12-22T14:30:00.000Z')).toBe('2026-12-22T14:30:00.000Z');
  });

  it('drops absent and malformed values', () => {
    expect(carriedLastContactAt(undefined)).toBeUndefined();
    expect(carriedLastContactAt(null)).toBeUndefined();
    expect(carriedLastContactAt('')).toBeUndefined();
    expect(carriedLastContactAt('not a date')).toBeUndefined();
    expect(carriedLastContactAt(20261222)).toBeUndefined();
  });
});

describe('carriedExternalPriority', () => {
  it('accepts a complete priority and trims the model name', () => {
    expect(carriedExternalPriority({ score: 82, model: ' business2027-v1 ', coverage: 0.85 })).toEqual({
      score: 82,
      model: 'business2027-v1',
      coverage: 0.85,
    });
  });

  it('drops partial or malformed priorities', () => {
    expect(carriedExternalPriority(undefined)).toBeUndefined();
    expect(carriedExternalPriority({ score: 82, coverage: 0.85 })).toBeUndefined();
    expect(carriedExternalPriority({ score: '82', model: 'business2027-v1', coverage: 0.85 })).toBeUndefined();
    expect(carriedExternalPriority({ score: 82, model: '', coverage: 0.85 })).toBeUndefined();
    expect(carriedExternalPriority({ score: 82, model: 'business2027-v1', coverage: Number.NaN })).toBeUndefined();
  });
});

describe('compareLeadsByLastContactAt', () => {
  const older = { lastContactAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-03T00:00:00.000Z' };
  const newer = { lastContactAt: '2026-12-22T00:00:00.000Z', createdAt: '2026-12-02T00:00:00.000Z' };
  const missing = { createdAt: '2026-12-30T00:00:00.000Z' };

  it('sorts most recent first by default and oldest first ascending', () => {
    expect([older, newer].sort((a, b) => compareLeadsByLastContactAt(a, b)).map((l) => l.lastContactAt)).toEqual([
      newer.lastContactAt,
      older.lastContactAt,
    ]);
    expect([newer, older].sort((a, b) => compareLeadsByLastContactAt(a, b, 'asc')).map((l) => l.lastContactAt)).toEqual([
      older.lastContactAt,
      newer.lastContactAt,
    ]);
  });

  it('keeps leads without a date last in both directions', () => {
    expect(compareLeadsByLastContactAt(missing, older, 'desc')).toBeGreaterThan(0);
    expect(compareLeadsByLastContactAt(missing, older, 'asc')).toBeGreaterThan(0);
    expect(compareLeadsByLastContactAt(older, missing, 'asc')).toBeLessThan(0);
  });

  it('falls back to newest-created first for equal or missing dates', () => {
    const a = { lastContactAt: older.lastContactAt, createdAt: '2026-12-01T00:00:00.000Z' };
    const b = { lastContactAt: older.lastContactAt, createdAt: '2026-12-05T00:00:00.000Z' };
    expect(compareLeadsByLastContactAt(a, b)).toBeGreaterThan(0);
    expect(compareLeadsByLastContactAt({ createdAt: a.createdAt }, { createdAt: b.createdAt })).toBeGreaterThan(0);
  });
});

describe('formatLastContactDate', () => {
  it('renders the stored timestamp as a date', () => {
    expect(formatLastContactDate('2026-12-22T14:30:00.000Z')).toBe('2026-12-22');
  });
});
