import { describe, it, expect } from 'vitest';
import { normalizeExternalRefs, mergeExternalRefs, parseExternalRefParam } from '../../lib/external-refs';

// Issue #431 — externalRefs helpers: cleanup, dedupe, union, and the
// ?externalRef=<system>:<id> parameter shape.

describe('normalizeExternalRefs', () => {
  it('keeps well-formed entries and trims values', () => {
    expect(normalizeExternalRefs([{ system: ' business2027 ', externalId: ' EM-001 ' }]))
      .toEqual([{ system: 'business2027', externalId: 'EM-001' }]);
  });

  it('drops malformed entries instead of storing them', () => {
    expect(normalizeExternalRefs([
      { system: 'business2027' },
      { externalId: 'EM-001' },
      { system: '', externalId: 'EM-001' },
      { system: 'business2027', externalId: '' },
      { system: 42, externalId: 'EM-001' },
      'business2027:EM-001',
      null,
      undefined,
    ])).toEqual([]);
  });

  it('returns [] for non-array input', () => {
    expect(normalizeExternalRefs(undefined)).toEqual([]);
    expect(normalizeExternalRefs(null)).toEqual([]);
    expect(normalizeExternalRefs({ system: 'x', externalId: 'y' })).toEqual([]);
    expect(normalizeExternalRefs('business2027:EM-001')).toEqual([]);
  });

  it('collapses duplicate system+id pairs to one', () => {
    expect(normalizeExternalRefs([
      { system: 'business2027', externalId: 'EM-001' },
      { system: 'business2027', externalId: 'EM-001' },
      { system: 'business2027', externalId: 'EM-002' },
      { system: 'other', externalId: 'EM-001' },
    ])).toEqual([
      { system: 'business2027', externalId: 'EM-001' },
      { system: 'business2027', externalId: 'EM-002' },
      { system: 'other', externalId: 'EM-001' },
    ]);
  });
});

describe('mergeExternalRefs', () => {
  it('unions without dropping existing refs or duplicating shared ones', () => {
    const merged = mergeExternalRefs(
      [{ system: 'business2027', externalId: 'EM-001' }],
      [
        { system: 'business2027', externalId: 'EM-001' },
        { system: 'business2027', externalId: 'c-123' },
      ],
    );
    expect(merged).toEqual([
      { system: 'business2027', externalId: 'EM-001' },
      { system: 'business2027', externalId: 'c-123' },
    ]);
  });
});

describe('parseExternalRefParam', () => {
  it('returns null when the parameter is absent', () => {
    expect(parseExternalRefParam(null)).toBeNull();
  });

  it('splits on the first colon so ids may contain colons', () => {
    expect(parseExternalRefParam('business2027:EM-001')).toEqual({ system: 'business2027', externalId: 'EM-001' });
    expect(parseExternalRefParam('sys:a:b')).toEqual({ system: 'sys', externalId: 'a:b' });
  });

  it('rejects shapes without both parts', () => {
    expect(parseExternalRefParam('nocolon')).toHaveProperty('error');
    expect(parseExternalRefParam(':EM-001')).toHaveProperty('error');
    expect(parseExternalRefParam('business2027:')).toHaveProperty('error');
    expect(parseExternalRefParam('')).toHaveProperty('error');
  });
});
