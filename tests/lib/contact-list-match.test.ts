import { describe, expect, it } from 'vitest';
import {
  canonicalizeLinkedinUrl,
  extractUsableDomain,
  isRoleEmailAddress,
  matchContactListRows,
  normalizeContactListRow,
  type MatchTargetLead,
} from '../../lib/contact-list-match';

const TARGETS: MatchTargetLead[] = [
  {
    _id: 'lead-acme',
    entity_name: 'Acme Sports Ltd',
    url: 'https://www.acme-sports.com',
    contacts: [
      {
        name: 'Jane Doe',
        email: 'jane@acme-sports.com',
        secondaryEmail: 'jane.doe@personal-mail.example',
        phone: '+14155550101',
        linkedin: 'https://linkedin.com/in/janedoe',
        title: 'Head of Partnerships',
      },
    ],
  },
  {
    _id: 'lead-beta',
    entity_name: 'Beta Athletics',
    url: 'https://beta-athletics.org',
    contacts: [
      {
        name: 'Mark Lee',
        email: 'mark@beta-athletics.org',
        phone: '+442079460958',
        linkedin: 'https://www.linkedin.com/in/mark-lee/',
      },
    ],
  },
  {
    _id: 'lead-dup-1',
    entity_name: 'North FC',
    url: 'https://north-fc.example',
    contacts: [{ name: 'Alex One', email: 'shared@north-fc.example', phone: '+12125550199' }],
  },
  {
    _id: 'lead-dup-2',
    entity_name: 'North Academy',
    url: 'https://north-fc.example',
    contacts: [{ name: 'Alex Two', email: 'shared@north-fc.example', phone: '+12125550199' }],
  },
  // Three leads sharing an umbrella domain to test the 3+ shared-domain exclusion
  { _id: 'u1', entity_name: 'Club One', url: 'https://umbrella-league.org', contacts: [] },
  { _id: 'u2', entity_name: 'Club Two', url: 'https://umbrella-league.org', contacts: [] },
  { _id: 'u3', entity_name: 'Club Three', url: 'https://umbrella-league.org', contacts: [] },
];

describe('contact-list-match helpers', () => {
  it('normalizes names, emails, phones, LinkedIn URLs, and domains', () => {
    const row = normalizeContactListRow({
      rowIndex: 0,
      firstName: 'ANNE-MARIE',
      lastName: "o'brien",
      email: '  Anne.OBrien@Acme-Sports.COM ',
      phone: '(415) 555-0101 ext. 4',
      linkedin: 'http://linkedin.com/in/Anne-OBrien/?trk=public_profile',
      companyWebsite: 'www.acme-sports.com/about',
      country: 'us',
    });

    expect(row.name).toBe("Anne-Marie O'Brien");
    expect(row.email).toBe('anne.obrien@acme-sports.com');
    expect(row.isRoleEmail).toBe(false);
    expect(row.phone).toBe('+14155550101');
    expect(row.linkedin).toBe('https://www.linkedin.com/in/anne-obrien');
    expect(row.companyDomain).toBe('acme-sports.com');
    expect(row.country).toBe('US');
    expect(row.hasPersonIdentity).toBe(true);
  });

  it('detects role addresses and excludes free/shared domains', () => {
    expect(isRoleEmailAddress('info@acme-sports.com')).toBe(true);
    expect(isRoleEmailAddress('Sales@acme-sports.com')).toBe(true);
    expect(isRoleEmailAddress('jane@acme-sports.com')).toBe(false);
    expect(extractUsableDomain('https://gmail.com')).toBe('');
    expect(extractUsableDomain('https://www.linkedin.com/company/acme')).toBe('');
    expect(extractUsableDomain('https://sub.acme-sports.co.uk/contact')).toBe('acme-sports.co.uk');
    expect(canonicalizeLinkedinUrl('https://example.com/in/not-linkedin')).toEqual({ url: '', key: '' });
  });
});

describe('matchContactListRows', () => {
  it('matches person by email, phone, then LinkedIn in order', () => {
    const { results, summary } = matchContactListRows(
      [
        { rowIndex: 0, email: 'JANE@acme-sports.com', title: 'VP Partnerships' },
        { rowIndex: 1, name: 'Mark Lee', phone: '+44 20 7946 0958' },
        { rowIndex: 2, name: 'Mark Lee', linkedin: 'https://linkedin.com/in/mark-lee?ref=1' },
      ],
      TARGETS
    );

    expect(summary.totalInputRows).toBe(3);
    expect(summary.dedupedRows).toBe(3);
    expect(results[0].status).toBe('update_person');
    expect(results[0].matchedOn).toBe('email');
    expect(results[0].matchedLeadId).toBe('lead-acme');
    expect(results[1].status).toBe('update_person');
    expect(results[1].matchedOn).toBe('phone');
    expect(results[1].matchedLeadId).toBe('lead-beta');
    expect(results[2].status).toBe('update_person');
    expect(results[2].matchedOn).toBe('linkedin');
    expect(results[2].matchedLeadId).toBe('lead-beta');
  });

  it('matches role addresses to organization, not person', () => {
    const { results } = matchContactListRows(
      [{ rowIndex: 0, email: 'info@acme-sports.com', company: 'Acme Sports' }],
      TARGETS
    );

    expect(results[0].normalized.isRoleEmail).toBe(true);
    expect(results[0].normalized.hasPersonIdentity).toBe(false);
    expect(results[0].status).toBe('update_org');
    expect(results[0].matchedOn).toBe('domain');
    expect(results[0].matchedLeadId).toBe('lead-acme');
  });

  it('adds a new person to a matched organization when domain is unique', () => {
    const { results } = matchContactListRows(
      [{ rowIndex: 0, name: 'Sam New', email: 'sam@beta-athletics.org', title: 'CFO' }],
      TARGETS
    );

    expect(results[0].status).toBe('add_person_to_org');
    expect(results[0].matchedOn).toBe('domain');
    expect(results[0].matchedLeadId).toBe('lead-beta');
  });

  it('flags ambiguous person and domain matches instead of guessing', () => {
    const { results } = matchContactListRows(
      [
        { rowIndex: 0, name: 'Alex', email: 'shared@north-fc.example' },
        { rowIndex: 1, name: 'Jordan', email: 'jordan@north-fc.example' },
      ],
      TARGETS
    );

    expect(results[0].status).toBe('ambiguous');
    expect(results[0].candidates).toHaveLength(2);
    expect(results[1].status).toBe('ambiguous');
    expect(results[1].candidates).toHaveLength(2);
  });

  it('excludes domains shared by 3 or more leads from automatic org matching', () => {
    const { results } = matchContactListRows(
      [{ rowIndex: 0, name: 'Pat Coach', email: 'pat@umbrella-league.org' }],
      TARGETS
    );

    expect(results[0].status).toBe('new');
    expect(results[0].reason).toMatch(/shared by 3\+ leads/i);
  });

  it('marks fuzzy company name matches as possible_match for manual review', () => {
    const { results } = matchContactListRows(
      [{ rowIndex: 0, name: 'Chris Taylor', company: 'Beta Athletic' }],
      TARGETS
    );

    expect(results[0].status).toBe('possible_match');
    expect(results[0].matchedOn).toBe('name_fuzzy');
    expect(results[0].candidates[0].leadId).toBe('lead-beta');
  });

  it('deduplicates inside the file and reports field conflicts', () => {
    const { results, summary } = matchContactListRows(
      [
        { rowIndex: 0, name: 'New Guy', email: 'newguy@brandnew.io', title: 'Director' },
        { rowIndex: 1, name: 'New Guy', email: 'newguy@brandnew.io', title: 'VP', phone: '+14155550177' },
      ],
      TARGETS
    );

    expect(summary.totalInputRows).toBe(2);
    expect(summary.dedupedRows).toBe(1);
    expect(summary.mergedDuplicates).toBe(1);
    expect(summary.conflictsCount).toBe(1);
    expect(results[0].mergedRowIndices).toEqual([0, 1]);
    expect(results[0].normalized.phone).toBe('+14155550177');
    expect(results[0].conflicts).toEqual([
      { field: 'title', keptValue: 'Director', otherValue: 'VP', rowIndex: 1 },
    ]);
  });
});
