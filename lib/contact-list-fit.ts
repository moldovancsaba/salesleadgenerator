// Pure, database-free fit scoring and Won/Lost back-test helper (issue 404).
// Uses per-workspace FitCriteria saved in Sales Settings (issue 403).

import type { FitCriteria } from '@/app/lib/sales-settings';
import type { NormalizedContactListRow } from './contact-list-match';

export type ContactFitResult = {
  score: number;
  qualifiesForReview: boolean;
  excluded: boolean;
  excludeReason?: string;
  reasons: string[];
};

export type FitBacktestLead = {
  kanbanColumn?: string | null;
  country?: string | null;
  industry?: string | null;
  sport_or_sector?: string | null;
  entity_name?: string | null;
  url?: string | null;
  contacts?: Array<{ title?: string | null; role?: string | null; email?: string | null; phone?: string | null; linkedin?: string | null }> | null;
};

export type FitBacktestSummary = {
  wonTotal: number;
  wonQualifying: number;
  wonAvgScore: number;
  lostTotal: number;
  lostQualifying: number;
  lostAvgScore: number;
};

function matchesAnyKeyword(haystack: string, keywords: string[]): string | null {
  if (!haystack || keywords.length === 0) return null;
  const lower = haystack.toLowerCase();
  for (const kw of keywords) {
    const clean = kw.trim().toLowerCase();
    if (clean && lower.includes(clean)) return kw;
  }
  return null;
}

function isExcludedDomain(domain: string, excludedDomains: string[]): boolean {
  if (!domain || excludedDomains.length === 0) return false;
  const clean = domain.toLowerCase().replace(/^www\./, '');
  return excludedDomains.some((ex) => {
    const e = ex.toLowerCase().replace(/^www\./, '');
    return clean === e || clean.endsWith(`.${e}`);
  });
}

export function scoreContactFit(
  row: Pick<
    NormalizedContactListRow,
    | 'company'
    | 'companyDomain'
    | 'country'
    | 'industry'
    | 'notes'
    | 'title'
    | 'role'
    | 'department'
    | 'email'
    | 'isRoleEmail'
    | 'phone'
    | 'linkedin'
  >,
  criteria: FitCriteria
): ContactFitResult {
  const reasons: string[] = [];

  if (row.companyDomain && isExcludedDomain(row.companyDomain, criteria.excludedDomains)) {
    return {
      score: 0,
      qualifiesForReview: false,
      excluded: true,
      excludeReason: `Domain ${row.companyDomain} is excluded in Sales Settings.`,
      reasons: [],
    };
  }

  const hasCompany = Boolean(row.company || row.companyDomain);
  if (criteria.requireCompanySignal && !hasCompany) {
    return {
      score: 0,
      qualifiesForReview: false,
      excluded: true,
      excludeReason: 'Missing company name and website domain.',
      reasons: [],
    };
  }

  let score = 0;

  if (hasCompany) {
    score += 15;
    reasons.push('Has company identity');
  }

  const hasDirectContact = Boolean((row.email && !row.isRoleEmail) || row.phone || row.linkedin);
  if (hasDirectContact) {
    score += 15;
    reasons.push('Has direct contact details');
  }

  if (criteria.countries.length > 0) {
    const rowCountry = (row.country || '').trim().toUpperCase();
    if (rowCountry && criteria.countries.includes(rowCountry)) {
      score += 20;
      reasons.push(`Country matches ${rowCountry}`);
    }
  } else {
    score += 10;
  }

  if (criteria.industries.length > 0) {
    const haystack = [row.industry, row.company, row.notes].filter(Boolean).join(' ');
    const hit = matchesAnyKeyword(haystack, criteria.industries);
    if (hit) {
      score += 25;
      reasons.push(`Industry matches "${hit}"`);
    }
  } else {
    score += 12;
  }

  if (criteria.roleKeywords.length > 0) {
    const haystack = [row.title, row.role, row.department].filter(Boolean).join(' ');
    const hit = matchesAnyKeyword(haystack, criteria.roleKeywords);
    if (hit) {
      score += 25;
      reasons.push(`Title matches "${hit}"`);
    }
  } else {
    score += 12;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score: clamped,
    qualifiesForReview: clamped >= criteria.minReviewScore,
    excluded: false,
    reasons,
  };
}

export function backtestFitCriteria(
  leads: FitBacktestLead[],
  criteria: FitCriteria
): FitBacktestSummary {
  let wonTotal = 0;
  let wonQualifying = 0;
  let wonScoreSum = 0;
  let lostTotal = 0;
  let lostQualifying = 0;
  let lostScoreSum = 0;

  for (const lead of leads) {
    const stage = (lead.kanbanColumn || '').toUpperCase();
    if (stage !== 'WON' && stage !== 'LOST') continue;
    const firstContact = Array.isArray(lead.contacts) ? lead.contacts[0] : undefined;
    let domain = '';
    if (typeof lead.url === 'string' && lead.url.trim()) {
      try {
        const u = new URL(/^https?:\/\//i.test(lead.url) ? lead.url : `https://${lead.url}`);
        domain = u.hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        domain = '';
      }
    }
    const result = scoreContactFit(
      {
        company: lead.entity_name || '',
        companyDomain: domain,
        country: lead.country || '',
        industry: lead.industry || lead.sport_or_sector || '',
        notes: '',
        title: firstContact?.title || '',
        role: firstContact?.role || '',
        department: '',
        email: firstContact?.email || '',
        isRoleEmail: false,
        phone: firstContact?.phone || '',
        linkedin: firstContact?.linkedin || '',
      },
      criteria
    );

    if (stage === 'WON') {
      wonTotal += 1;
      wonScoreSum += result.score;
      if (result.qualifiesForReview) wonQualifying += 1;
    } else {
      lostTotal += 1;
      lostScoreSum += result.score;
      if (result.qualifiesForReview) lostQualifying += 1;
    }
  }

  return {
    wonTotal,
    wonQualifying,
    wonAvgScore: wonTotal > 0 ? Math.round(wonScoreSum / wonTotal) : 0,
    lostTotal,
    lostQualifying,
    lostAvgScore: lostTotal > 0 ? Math.round(lostScoreSum / lostTotal) : 0,
  };
}
