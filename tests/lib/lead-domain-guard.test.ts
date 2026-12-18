import { describe, it, expect } from 'vitest';
import {
  detectWorkspaceSelfLead,
  extractRegistrableDomain,
  getDisallowedLeadOrgDomain,
  isDisallowedLeadOrganizationUrl,
  normalizeLeadHost,
} from '@/lib/lead-domain-guard';
import { validateLeadPayload } from '@/lib/validate-lead';

describe('lib/lead-domain-guard (issue 385)', () => {
  it('normalizes organization hostnames by stripping leading www and trailing dots', () => {
    expect(normalizeLeadHost('https://www.SINN.international/about?ref=1')).toBe('sinn.international');
    expect(normalizeLeadHost('http://old.epsi.eu/project/sinn-i/')).toBe('old.epsi.eu');
    expect(normalizeLeadHost('https://club-a.example.com/team')).toBe('club-a.example.com');
    expect(normalizeLeadHost('ftp://example.com')).toBe('');
    expect(normalizeLeadHost('not-a-url')).toBe('');
  });

  it('extracts registrable root domains across single-part and multi-part public suffixes', () => {
    expect(extractRegistrableDomain('https://www.epsi.eu/page/2/')).toBe('epsi.eu');
    expect(extractRegistrableDomain('https://old.epsi.eu/project/sinn-i/')).toBe('epsi.eu');
    expect(extractRegistrableDomain('https://events.iamluca.co.uk/event/summit')).toBe('iamluca.co.uk');
    expect(extractRegistrableDomain('https://portal.sport.org.au/members')).toBe('sport.org.au');
    expect(extractRegistrableDomain('https://en.wikipedia.org/wiki/Perc%C3%A9,_Quebec')).toBe('wikipedia.org');
  });

  it('flags encyclopedia, wiki, and generic social domains as disallowed primary organization URLs', () => {
    expect(isDisallowedLeadOrganizationUrl('https://en.wikipedia.org/wiki/Perc%C3%A9,_Quebec')).toBe(true);
    expect(getDisallowedLeadOrgDomain('https://en.wikipedia.org/wiki/Perc%C3%A9,_Quebec')).toBe('wikipedia.org');
    expect(isDisallowedLeadOrganizationUrl('https://www.linkedin.com/company/some-club')).toBe(true);
    expect(isDisallowedLeadOrganizationUrl('https://www.facebook.com/someclub')).toBe(true);
    expect(isDisallowedLeadOrganizationUrl('https://www.sportinnovator.nl/')).toBe(false);
    expect(isDisallowedLeadOrganizationUrl('https://www.sinn.international/about')).toBe(false);
  });

  it('detects workspace self-referential leads by registrable domain (including subdomains) and organization name', () => {
    expect(
      detectWorkspaceSelfLead({
        leadName: 'European Platform for Sport Innovation (EPSI)',
        leadUrl: 'https://www.epsi.eu/page/2/',
        workspaceWebsite: 'https://www.epsi.eu/',
        workspaceCompanyName: 'EPSI',
        workspaceLabel: 'bozsik',
      })
    ).toEqual({
      isSelfLead: true,
      reason: 'self_domain',
      matchedValue: 'epsi.eu',
    });

    expect(
      detectWorkspaceSelfLead({
        leadName: 'SINN-i',
        leadUrl: 'https://old.epsi.eu/project/sinn-i/',
        workspaceWebsite: 'https://www.epsi.eu/',
        workspaceCompanyName: 'EPSI',
        workspaceLabel: 'bozsik',
      })
    ).toEqual({
      isSelfLead: true,
      reason: 'self_domain',
      matchedValue: 'epsi.eu',
    });

    expect(
      detectWorkspaceSelfLead({
        leadName: 'European Platform for Sport Innovation (EPSI)',
        leadUrl: 'https://conference-partner.example.org/',
        workspaceWebsite: '',
        workspaceCompanyName: 'EPSI',
        workspaceLabel: 'bozsik',
      })
    ).toEqual({
      isSelfLead: true,
      reason: 'self_company_name',
      matchedValue: 'epsi',
    });

    expect(
      detectWorkspaceSelfLead({
        leadName: 'SINN International',
        leadUrl: 'https://www.sinn.international/about',
        workspaceWebsite: 'https://www.epsi.eu/',
        workspaceCompanyName: 'EPSI',
        workspaceLabel: 'bozsik',
      })
    ).toEqual({ isSelfLead: false });
  });

  it('rejects Wikipedia URLs in validateLeadPayload on creation while allowing partial updates without url', () => {
    const createRes = validateLeadPayload(
      {
        entity_name: 'Perce, Quebec',
        url: 'https://en.wikipedia.org/wiki/Perc%C3%A9,_Quebec',
        country: 'CA',
        kanbanColumn: 'DISCOVERED',
        ice: { impact: 5, confidence: 5, ease: 5 },
      },
      'bozsik',
      []
    );
    expect(createRes.valid).toBe(false);
    expect(createRes.errors[0]).toContain('wikipedia.org');

    const partialRes = validateLeadPayload(
      { value_proposition: 'Updated grounded summary.' },
      'bozsik',
      [],
      { partial: true }
    );
    expect(partialRes.valid).toBe(true);
  });
});
