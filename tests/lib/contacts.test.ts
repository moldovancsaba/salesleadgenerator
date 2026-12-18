import { describe, it, expect } from 'vitest';
import { normalizeContact, dedupeContacts, getDecisionMakerContact, normalizePhone, normalizeEmail, contactKey, verifiableFieldsDiffer, toNameCase, aggregateContactsAcrossLeads, deriveContactEmails, resolveBuyingRole, deriveIsDecisionMaker, isValidBuyingRole, BUYING_ROLES } from '../../lib/contacts';

describe('normalizeContact', () => {
  it('trims fields and formats email/phone', () => {
    const c = normalizeContact({ name: '  Jane Doe  ', email: 'JANE@Example.com ', phone: ' 5551234567 ' });
    expect(c.name).toBe('Jane Doe');
    expect(c.email).toBe('jane@example.com');
    expect(c.phone).toBe('+15551234567');
  });

  it('defaults isDecisionMaker to false unless explicitly true', () => {
    expect(normalizeContact({ name: 'A' }).isDecisionMaker).toBe(false);
    expect(normalizeContact({ name: 'A', isDecisionMaker: 'yes' }).isDecisionMaker).toBe(false);
    expect(normalizeContact({ name: 'A', isDecisionMaker: true }).isDecisionMaker).toBe(true);
  });

  it('decodes stray HTML-entity artifacts in name/title/role (issue 132, the loop\'s single most frequent real mistake)', () => {
    const c = normalizeContact({ name: 'Bed &amp; Breakfast Owner', title: 'Owner &amp; General Manager', role: 'Communications &amp; Marketing Director' });
    expect(c.name).toBe('Bed & Breakfast Owner');
    expect(c.title).toBe('Owner & General Manager');
    expect(c.role).toBe('Communications & Marketing Director');
  });

  it('tolerates non-string/missing fields without throwing', () => {
    expect(() => normalizeContact({})).not.toThrow();
    expect(() => normalizeContact(null as any)).not.toThrow();
    const c = normalizeContact(null as any);
    expect(c.name).toBe('');
  });

  it('derives seniorityTier/department from title on every normalize (issue 68)', () => {
    const c = normalizeContact({ name: 'A', title: 'VP of Sales' });
    expect(c.seniorityTier).toBe('VP');
    expect(c.department).toBe('Sales');
  });

  it('re-derives seniorityTier/department rather than trusting an input-supplied value', () => {
    // Unlike emailVerificationStatus (server-computed, passed through), these
    // are always re-derived from title — a caller can't spoof them by
    // sending stale/fabricated values in the payload.
    const c = normalizeContact({ name: 'A', title: 'Sales Manager', seniorityTier: 'C-level', department: 'Executive' } as any);
    expect(c.seniorityTier).toBe('Manager');
    expect(c.department).toBe('Sales');
  });

  it('resolves an empty/missing title to Unknown/Unknown', () => {
    const c = normalizeContact({ name: 'A' });
    expect(c.seniorityTier).toBe('Unknown');
    expect(c.department).toBe('Unknown');
  });
});

describe('toNameCase (issue 96)', () => {
  it('title-cases all-caps input', () => {
    expect(toNameCase('JOHN SMITH')).toBe('John Smith');
  });

  it('title-cases all-lowercase input', () => {
    expect(toNameCase('john smith')).toBe('John Smith');
  });

  it('capitalizes after a hyphen', () => {
    expect(toNameCase('anne-marie dubois')).toBe('Anne-Marie Dubois');
  });

  it('capitalizes after an apostrophe', () => {
    expect(toNameCase("o'brien")).toBe("O'Brien");
    expect(toNameCase("d'angelo")).toBe("D'Angelo");
  });

  it('returns empty string for empty input', () => {
    expect(toNameCase('')).toBe('');
  });

  it('capitalizes a word that starts with a non-ASCII letter', () => {
    expect(toNameCase('Murat Çolak')).toBe('Murat Çolak');
    expect(toNameCase('ÉMILE ØDEGAARD')).toBe('Émile Ødegaard');
    expect(toNameCase('łukasz żelazny-ćwik')).toBe('Łukasz Żelazny-Ćwik');
  });

  it('leaves already-correct Title Case unchanged', () => {
    expect(toNameCase('Jane Doe')).toBe('Jane Doe');
  });

  it('documented v1 limitation: flattens Mc/Mac-style prefixes', () => {
    expect(toNameCase('McDonald')).toBe('Mcdonald');
  });
});

describe('normalizeContact — name casing (issue 96)', () => {
  it('title-cases a contact name on every normalize', () => {
    expect(normalizeContact({ name: 'JOHN SMITH' }).name).toBe('John Smith');
    expect(normalizeContact({ name: 'john smith' }).name).toBe('John Smith');
  });
});

describe('normalizeContact — lastVerifiedAt stamping', () => {
  it('leaves lastVerifiedAt undefined by default when the input has none', () => {
    expect(normalizeContact({ name: 'A' }).lastVerifiedAt).toBeUndefined();
  });

  it('passes through the input lastVerifiedAt unchanged when verify is not set', () => {
    const c = normalizeContact({ name: 'A', lastVerifiedAt: '2026-01-01T00:00:00.000Z' });
    expect(c.lastVerifiedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('stamps lastVerifiedAt to the supplied now when verify is true, overriding any input value', () => {
    const now = new Date('2026-07-25T00:00:00.000Z');
    const c = normalizeContact({ name: 'A', lastVerifiedAt: '2020-01-01T00:00:00.000Z' }, { verify: true, now });
    expect(c.lastVerifiedAt).toBe('2026-07-25T00:00:00.000Z');
  });
});

describe('contactKey', () => {
  it('matches lib/contacts.ts dedup key precedence (name+phone, then name+email, then bare name)', () => {
    const a = normalizeContact({ name: 'Jane', phone: '+15551234567' });
    const b = normalizeContact({ name: 'Jane', phone: '+15551234567' });
    expect(contactKey(a)).toBe(contactKey(b));
  });

  it('returns empty string for a contact with no name', () => {
    expect(contactKey(normalizeContact({ email: 'a@b.com' }))).toBe('');
  });
});

describe('verifiableFieldsDiffer', () => {
  it('returns true when there is no prior match', () => {
    expect(verifiableFieldsDiffer(null, normalizeContact({ name: 'A', email: 'a@b.com' }))).toBe(true);
  });

  it('returns false when verifiable fields are identical', () => {
    const a = normalizeContact({ name: 'A', email: 'a@b.com', title: 'CEO' });
    const b = normalizeContact({ name: 'A', email: 'a@b.com', title: 'CEO' });
    expect(verifiableFieldsDiffer(a, b)).toBe(false);
  });

  it('returns true when a verifiable field changed', () => {
    const a = normalizeContact({ name: 'A', email: 'a@b.com', title: 'CEO' });
    const b = normalizeContact({ name: 'A', email: 'a@b.com', title: 'CTO' });
    expect(verifiableFieldsDiffer(a, b)).toBe(true);
  });

  it('ignores name/isDecisionMaker changes (not verifiable fields)', () => {
    const a = normalizeContact({ name: 'A', email: 'a@b.com', isDecisionMaker: false });
    const b = normalizeContact({ name: 'A', email: 'a@b.com', isDecisionMaker: true });
    expect(verifiableFieldsDiffer(a, b)).toBe(false);
  });
});

describe('dedupeContacts', () => {
  it('returns [] for non-array input', () => {
    expect(dedupeContacts(undefined)).toEqual([]);
    expect(dedupeContacts(null)).toEqual([]);
    expect(dedupeContacts('not an array' as any)).toEqual([]);
  });

  it('drops entries with no name, email, or phone', () => {
    const result = dedupeContacts([{ title: 'CEO' }, { name: 'Real Contact' }]);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('Real Contact');
  });

  it('dedupes by name+phone first, falling back to name+email, then bare name', () => {
    const result = dedupeContacts([
      { name: 'Jane', phone: '+15551234567', email: 'jane@a.com' },
      { name: 'Jane', phone: '+15551234567', email: 'different@a.com' }, // same name+phone -> dropped
      { name: 'Jane', email: 'jane@b.com' }, // different key (no phone) -> kept
      { name: 'Bob' },
      { name: 'Bob' }, // bare-name dup -> dropped
    ]);
    expect(result).toHaveLength(3);
  });

  it('preserves isDecisionMaker through dedup', () => {
    const result = dedupeContacts([{ name: 'Jane', email: 'jane@a.com', isDecisionMaker: true }]);
    expect(result[0].isDecisionMaker).toBe(true);
  });

  // Issue #206 — a later, lower-information duplicate must never silently
  // downgrade an already-classified contact back to 'unknown'.
  it('on collision, a specific buyingRole survives over an unknown one, regardless of order', () => {
    const specificFirst = dedupeContacts([
      { name: 'Jane', phone: '+15551234567', buyingRole: 'blocker' },
      { name: 'Jane', phone: '+15551234567' }, // unknown
    ]);
    expect(specificFirst[0].buyingRole).toBe('blocker');
    expect(specificFirst[0].isDecisionMaker).toBe(false);

    const unknownFirst = dedupeContacts([
      { name: 'Jane', phone: '+15551234567' }, // unknown
      { name: 'Jane', phone: '+15551234567', buyingRole: 'champion' },
    ]);
    expect(unknownFirst[0].buyingRole).toBe('champion');
  });

  it('on collision, the first-seen specific buyingRole wins over a later, different specific one', () => {
    const result = dedupeContacts([
      { name: 'Jane', phone: '+15551234567', buyingRole: 'champion' },
      { name: 'Jane', phone: '+15551234567', buyingRole: 'blocker' },
    ]);
    expect(result[0].buyingRole).toBe('champion');
  });

  it('on collision, keeps the later of the two lastVerifiedAt timestamps regardless of order', () => {
    const laterFirst = dedupeContacts([
      { name: 'Jane', phone: '+15551234567', lastVerifiedAt: '2026-06-01T00:00:00.000Z' },
      { name: 'Jane', phone: '+15551234567', lastVerifiedAt: '2026-01-01T00:00:00.000Z' },
    ]);
    expect(laterFirst).toHaveLength(1);
    expect(laterFirst[0].lastVerifiedAt).toBe('2026-06-01T00:00:00.000Z');

    const earlierFirst = dedupeContacts([
      { name: 'Jane', phone: '+15551234567', lastVerifiedAt: '2026-01-01T00:00:00.000Z' },
      { name: 'Jane', phone: '+15551234567', lastVerifiedAt: '2026-06-01T00:00:00.000Z' },
    ]);
    expect(earlierFirst[0].lastVerifiedAt).toBe('2026-06-01T00:00:00.000Z');
  });

  it('forwards verify/now options to every normalized contact', () => {
    const now = new Date('2026-07-25T00:00:00.000Z');
    const result = dedupeContacts(
      [{ name: 'Jane', lastVerifiedAt: '2020-01-01T00:00:00.000Z' }],
      { verify: true, now }
    );
    expect(result[0].lastVerifiedAt).toBe('2026-07-25T00:00:00.000Z');
  });
});

describe('resolveBuyingRole (issue 206)', () => {
  it('an explicit, valid buyingRole always wins, even over a conflicting isDecisionMaker', () => {
    expect(resolveBuyingRole({ buyingRole: 'blocker', isDecisionMaker: true })).toBe('blocker');
    expect(resolveBuyingRole({ buyingRole: 'champion', isDecisionMaker: false })).toBe('champion');
  });

  it('an invalid buyingRole string falls through to the isDecisionMaker/unknown precedence, never used verbatim', () => {
    expect(resolveBuyingRole({ buyingRole: 'ceo', isDecisionMaker: true })).toBe('decision_maker');
    expect(resolveBuyingRole({ buyingRole: 'ceo' })).toBe('unknown');
  });

  it('a legacy isDecisionMaker:true payload with no buyingRole maps to decision_maker', () => {
    expect(resolveBuyingRole({ isDecisionMaker: true })).toBe('decision_maker');
  });

  it('defaults to unknown when neither field is present', () => {
    expect(resolveBuyingRole({})).toBe('unknown');
    expect(resolveBuyingRole({ isDecisionMaker: false })).toBe('unknown');
    expect(resolveBuyingRole(null as any)).toBe('unknown');
  });
});

describe('deriveIsDecisionMaker (issue 206)', () => {
  it('true only for decision_maker and economic_buyer', () => {
    expect(deriveIsDecisionMaker('decision_maker')).toBe(true);
    expect(deriveIsDecisionMaker('economic_buyer')).toBe(true);
  });

  it('false for every other role', () => {
    expect(deriveIsDecisionMaker('champion')).toBe(false);
    expect(deriveIsDecisionMaker('influencer')).toBe(false);
    expect(deriveIsDecisionMaker('blocker')).toBe(false);
    expect(deriveIsDecisionMaker('unknown')).toBe(false);
  });
});

describe('isValidBuyingRole (issue 206)', () => {
  it('accepts exactly the 6 closed-enum values', () => {
    for (const role of BUYING_ROLES) expect(isValidBuyingRole(role)).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isValidBuyingRole('ceo')).toBe(false);
    expect(isValidBuyingRole(null)).toBe(false);
    expect(isValidBuyingRole(undefined)).toBe(false);
    expect(isValidBuyingRole(42)).toBe(false);
  });
});

describe('normalizeContact — buyingRole (issue 206)', () => {
  it('derives isDecisionMaker from buyingRole, not the other way around', () => {
    const c = normalizeContact({ name: 'A', buyingRole: 'economic_buyer' });
    expect(c.buyingRole).toBe('economic_buyer');
    expect(c.isDecisionMaker).toBe(true);
  });

  it('defaults buyingRole to unknown for a never-classified contact', () => {
    expect(normalizeContact({ name: 'A' }).buyingRole).toBe('unknown');
  });
});

describe('getDecisionMakerContact', () => {
  it('returns null when no contact is flagged', () => {
    expect(getDecisionMakerContact([{ name: 'Jane' }])).toBeNull();
    expect(getDecisionMakerContact(undefined)).toBeNull();
  });

  it('returns the flagged contact, normalized', () => {
    const dm = getDecisionMakerContact([
      { name: 'Jane', isDecisionMaker: false },
      { name: 'Bob', email: 'BOB@EXAMPLE.COM', isDecisionMaker: true },
    ]);
    expect(dm?.name).toBe('Bob');
    expect(dm?.email).toBe('bob@example.com');
  });

  it('returns the first flagged contact when multiple are flagged', () => {
    const dm = getDecisionMakerContact([
      { name: 'First', isDecisionMaker: true },
      { name: 'Second', isDecisionMaker: true },
    ]);
    expect(dm?.name).toBe('First');
  });
});

describe('normalizePhone', () => {
  it('assumes US for a bare 10-digit number', () => {
    expect(normalizePhone('5551234567')).toBe('+15551234567');
  });

  it('leaves an already-international number untouched', () => {
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
  });

  // Issue #133 — extension notation was silently fusing into the subscriber
  // number ("+1-804-823-9191 ext. 5" -> the real, wrong "+180482391915").
  // Every notation below must now truncate at the marker, never fuse.
  describe('extension notation (issue 133)', () => {
    it('drops "ext. N" — the exact real-world corruption case', () => {
      expect(normalizePhone('+1-804-823-9191 ext. 5')).toBe('+18048239191');
    });

    it('drops "ext N" (no period)', () => {
      expect(normalizePhone('+1-804-823-9191 ext 4')).toBe('+18048239191');
    });

    it('drops "extension N" (spelled out)', () => {
      expect(normalizePhone('+1-804-823-9191 extension 10')).toBe('+18048239191');
    });

    it('drops "extN" with no separator at all', () => {
      expect(normalizePhone('+18048239191ext5')).toBe('+18048239191');
    });

    it('drops "xN" appended directly with no space — a real business-card convention', () => {
      expect(normalizePhone('5551234567x54')).toBe('+15551234567');
    });

    it('drops "x N" with a space', () => {
      expect(normalizePhone('555-123-4567 x 54')).toBe('+15551234567');
    });

    it('drops "#N"', () => {
      expect(normalizePhone('555-123-4567#54')).toBe('+15551234567');
    });

    it('drops ",N" (comma-pause notation)', () => {
      expect(normalizePhone('555-123-4567,54')).toBe('+15551234567');
    });

    it('does not treat "x"/"ext" inside an ordinary word as an extension marker', () => {
      // "extra54" contains neither "ext" immediately followed by digits nor
      // a standalone "x" followed by digits (the "x" in "extra" is preceded
      // by the letter "e", failing the marker's lookbehind guard) — so
      // nothing is truncated, proving the matcher doesn't fire inside a
      // word. All digits survive, digit-stripped and +-prefixed as normal.
      expect(normalizePhone('extra54')).toBe('+54');
    });

    it('returns an empty string rather than a bare "+" when nothing but an extension remains', () => {
      expect(normalizePhone('ext. 5')).toBe('');
    });
  });

  describe('concatenated multi-number truncation (issue 386)', () => {
    it('truncates already-fused multi-plus international strings to the primary E.164 number', () => {
      expect(normalizePhone('+4989189171916+4989189171920')).toBe('+4989189171916');
    });

    it('truncates slash, semicolon, newline, and Fax-delimited secondary phone numbers', () => {
      expect(normalizePhone('+49 89 1891719-16 / Fax: +49 89 1891719-20')).toBe('+4989189171916');
      expect(normalizePhone('+36 30 555 0100; +36 1 555 0199')).toBe('+36305550100');
      expect(normalizePhone('+44 20 7946 0958\n+44 20 7946 0959')).toBe('+442079460958');
    });

    it('preserves German/European area-code slash notation when fewer than 7 digits precede the slash', () => {
      expect(normalizePhone('089 / 1891719-16')).toBe('+089189171916');
      expect(normalizePhone('+49 89 / 1891719-16')).toBe('+4989189171916');
    });

    it('returns empty string for a bare plus with no digits', () => {
      expect(normalizePhone('+')).toBe('');
    });
  });
});

describe('normalizeEmail', () => {
  it('lowercases and trims', () => {
    expect(normalizeEmail(' JOHN@Example.com ')).toBe('john@example.com');
  });
});

describe('aggregateContactsAcrossLeads (issue 139)', () => {
  it('groups the same contact (by contactKey) across two leads into one entry with both leads attached', () => {
    const result = aggregateContactsAcrossLeads([
      { _id: 'lead-1', entity_name: 'Acme FC', contacts: [{ name: 'Jane Doe', phone: '5551234567', isDecisionMaker: true }] },
      { _id: 'lead-2', entity_name: 'Acme Agency', contacts: [{ name: 'Jane Doe', phone: '5551234567' }] },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].leads).toEqual([
      { leadId: 'lead-1', entity_name: 'Acme FC', kanbanColumn: 'DISCOVERED' },
      { leadId: 'lead-2', entity_name: 'Acme Agency', kanbanColumn: 'DISCOVERED' },
    ]);
  });

  it('keeps two different people with only a shared name as separate entries', () => {
    const result = aggregateContactsAcrossLeads([
      { _id: 'lead-1', entity_name: 'Team A', contacts: [{ name: 'Jane Doe', email: 'jane@team-a.com' }] },
      { _id: 'lead-2', entity_name: 'Team B', contacts: [{ name: 'Jane Doe', email: 'jane@team-b.com' }] },
    ]);
    expect(result).toHaveLength(2);
  });

  it('excludes nameless contacts (no key to group or search by)', () => {
    const result = aggregateContactsAcrossLeads([
      { _id: 'lead-1', entity_name: 'Team A', contacts: [{ email: 'noname@team-a.com' }] },
    ]);
    expect(result).toHaveLength(0);
  });

  it('does not duplicate the same lead twice on one entry when a lead lists the same contact more than once', () => {
    const result = aggregateContactsAcrossLeads([
      { _id: 'lead-1', entity_name: 'Team A', contacts: [
        { name: 'Jane Doe', phone: '5551234567' },
        { name: 'Jane Doe', phone: '5551234567' },
      ] },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].leads).toHaveLength(1);
  });

  it('sorts entries by name', () => {
    const result = aggregateContactsAcrossLeads([
      { _id: 'lead-1', entity_name: 'Team A', contacts: [{ name: 'Zoe', email: 'z@a.com' }] },
      { _id: 'lead-2', entity_name: 'Team B', contacts: [{ name: 'Amy', email: 'a@b.com' }] },
    ]);
    expect(result.map((c) => c.name)).toEqual(['Amy', 'Zoe']);
  });

  it('returns [] for an empty lead list', () => {
    expect(aggregateContactsAcrossLeads([])).toEqual([]);
  });
});

describe('deriveContactEmails (issue 142)', () => {
  it('collects lowercased emails from every contact that has one', () => {
    const contacts = [
      normalizeContact({ name: 'Jane', email: 'JANE@Example.com' }),
      normalizeContact({ name: 'Bob', email: 'bob@example.com' }),
    ];
    expect(deriveContactEmails(contacts)).toEqual(['jane@example.com', 'bob@example.com']);
  });

  it('skips contacts with no email', () => {
    const contacts = [
      normalizeContact({ name: 'Jane', email: 'jane@example.com' }),
      normalizeContact({ name: 'No Email Contact' }),
    ];
    expect(deriveContactEmails(contacts)).toEqual(['jane@example.com']);
  });

  it('dedupes emails shared by more than one contact entry', () => {
    const contacts = [
      normalizeContact({ name: 'Jane', email: 'jane@example.com' }),
      normalizeContact({ name: 'Jane Alt Spelling', email: 'JANE@example.com' }),
    ];
    expect(deriveContactEmails(contacts)).toEqual(['jane@example.com']);
  });

  it('returns [] for an empty contacts array', () => {
    expect(deriveContactEmails([])).toEqual([]);
  });
});
