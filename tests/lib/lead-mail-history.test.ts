import { describe, it, expect } from 'vitest';
import {
  buildGmailHistoryQuery,
  buildOutlookHistorySearch,
  cleanHistoryAddresses,
  pickHistoryBatch,
} from '../../lib/lead-mail-history';

describe('lead mail history queries (issue 395)', () => {
  it('drops malformed and duplicate addresses and lowercases', () => {
    expect(cleanHistoryAddresses(['A@B.org', 'a@b.org', 'not an email', 'x@y', '"q"@z.com', ' c@d.io '])).toEqual(['a@b.org', 'c@d.io']);
  });

  it('builds a Gmail query over from, to and cc with no date limit', () => {
    const q = buildGmailHistoryQuery(['a@b.org', 'c@d.io']);
    expect(q).toBe('{from:a@b.org to:a@b.org cc:a@b.org from:c@d.io to:c@d.io cc:c@d.io}');
    expect(q).not.toContain('after:');
    expect(buildGmailHistoryQuery([])).toBe('');
  });

  it('builds a Graph KQL participants search', () => {
    expect(buildOutlookHistorySearch(['a@b.org', 'c@d.io'])).toBe('"participants:a@b.org OR participants:c@d.io"');
    expect(buildOutlookHistorySearch(['bad'])).toBe('');
  });

  it('picks only unchecked addresses, bounded by batch size', () => {
    const known = ['a@x.org', 'b@x.org', 'c@x.org', 'd@x.org'];
    expect(pickHistoryBatch(known, new Set(['a@x.org']), 2)).toEqual(['b@x.org', 'c@x.org']);
    expect(pickHistoryBatch(known, new Set(known))).toEqual([]);
  });
});
