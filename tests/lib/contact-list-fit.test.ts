import { describe, expect, it } from 'vitest';
import { backtestFitCriteria, scoreContactFit } from '../../lib/contact-list-fit';
import type { FitCriteria } from '../../app/lib/sales-settings';

const CRITERIA: FitCriteria = {
  countries: ['US', 'GB'],
  industries: ['sports', 'football'],
  roleKeywords: ['ceo', 'partnerships', 'commercial'],
  excludedDomains: ['blocked.example'],
  requireCompanySignal: true,
  minReviewScore: 60,
};

describe('contact-list-fit (issue 404)', () => {
  it('scores strong matches high and explains why', () => {
    const res = scoreContactFit(
      {
        company: 'Metro Sports Group',
        companyDomain: 'metrosports.example',
        country: 'US',
        industry: 'Sports Marketing',
        notes: '',
        title: 'Head of Partnerships',
        role: '',
        department: '',
        email: 'alex@metrosports.example',
        isRoleEmail: false,
        phone: '',
        linkedin: '',
      },
      CRITERIA
    );

    expect(res.excluded).toBe(false);
    expect(res.score).toBe(100);
    expect(res.qualifiesForReview).toBe(true);
    expect(res.reasons).toEqual(
      expect.arrayContaining([
        'Country matches US',
        'Industry matches "sports"',
        'Title matches "partnerships"',
      ])
    );
  });

  it('excludes blocked domains and missing company signals', () => {
    const blocked = scoreContactFit(
      {
        company: 'Blocked Inc',
        companyDomain: 'sub.blocked.example',
        country: 'US',
        industry: 'sports',
        notes: '',
        title: 'CEO',
        role: '',
        department: '',
        email: 'a@sub.blocked.example',
        isRoleEmail: false,
        phone: '',
        linkedin: '',
      },
      CRITERIA
    );
    expect(blocked.excluded).toBe(true);
    expect(blocked.qualifiesForReview).toBe(false);

    const noCompany = scoreContactFit(
      {
        company: '',
        companyDomain: '',
        country: 'US',
        industry: 'sports',
        notes: '',
        title: 'CEO',
        role: '',
        department: '',
        email: 'solo@gmail.com',
        isRoleEmail: false,
        phone: '',
        linkedin: '',
      },
      CRITERIA
    );
    expect(noCompany.excluded).toBe(true);
  });

  it('back-tests criteria against historical WON and LOST leads', () => {
    const summary = backtestFitCriteria(
      [
        {
          kanbanColumn: 'WON',
          entity_name: 'Good Sports FC',
          url: 'https://goodsports.example',
          country: 'GB',
          industry: 'Football',
          contacts: [{ title: 'Commercial Director', email: 'c@goodsports.example' }],
        },
        {
          kanbanColumn: 'LOST',
          entity_name: 'Other Co',
          url: 'https://other.example',
          country: 'FR',
          industry: 'Software',
          contacts: [{ title: 'Intern', email: 'i@other.example' }],
        },
      ],
      CRITERIA
    );

    expect(summary).toEqual({
      wonTotal: 1,
      wonQualifying: 1,
      wonAvgScore: 100,
      lostTotal: 1,
      lostQualifying: 0,
      lostAvgScore: 30,
    });
  });
});
