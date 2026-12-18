// Lead organization URL, workspace self-domain, and duplicate-host guards (issue 385).
// Pure helpers shared between payload validation (`lib/validate-lead.ts`) and the
// `POST /api/leads` write boundary (`app/api/leads/route.ts`).

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'net.uk',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'gov.au',
  'co.nz',
  'org.nz',
  'govt.nz',
  'ac.nz',
  'com.br',
  'org.br',
  'gov.br',
  'co.jp',
  'or.jp',
  'ne.jp',
  'ac.jp',
  'co.za',
  'org.za',
  'gov.za',
  'com.tr',
  'org.tr',
  'com.mx',
  'org.mx',
  'com.ar',
  'org.ar',
  'co.in',
  'org.in',
  'co.il',
  'org.il',
  'com.sg',
  'com.hk',
  'com.pl',
  'co.kr',
]);

// Non-organization reference, encyclopedia, and generic social-platform domains
// that must not be stored as an organization's primary `url` on lead creation.
// Dedicated social fields (`companyLinkedin`, `contacts[].linkedin`) remain valid.
const DISALLOWED_LEAD_ORG_DOMAINS = new Set([
  'wikipedia.org',
  'wikidata.org',
  'wikimedia.org',
  'wiktionary.org',
  'fandom.com',
  'facebook.com',
  'fb.com',
  'instagram.com',
  'linkedin.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'reddit.com',
  'medium.com',
]);

/**
 * Extracts the lowercased hostname from an HTTP(S) URL with leading `www.` stripped.
 * Returns empty string if the input is not a valid HTTP(S) URL with a hostname.
 */
export function normalizeLeadHost(rawUrl: string | undefined | null): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    return host.startsWith('www.') ? host.slice(4) : host;
  } catch {
    return '';
  }
}

/**
 * Extracts the registrable root domain (eTLD+1) for workspace self-domain and
 * encyclopedia/social blocklist matching so subdomains (`old.epsi.eu`, `en.wikipedia.org`)
 * collapse to their root (`epsi.eu`, `wikipedia.org`).
 */
export function extractRegistrableDomain(rawUrl: string | undefined | null): string {
  const host = normalizeLeadHost(rawUrl);
  if (!host) return '';
  if (host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
    return host;
  }
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) {
    return labels.join('.');
  }
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return `${labels[labels.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

/**
 * Returns the disallowed base domain when `rawUrl` points to an encyclopedia,
 * wiki, or generic social/video platform instead of an organization's own website.
 */
export function getDisallowedLeadOrgDomain(rawUrl: string | undefined | null): string | null {
  const host = normalizeLeadHost(rawUrl);
  if (!host) return null;
  const registrable = extractRegistrableDomain(rawUrl);
  if (registrable && DISALLOWED_LEAD_ORG_DOMAINS.has(registrable)) {
    return registrable;
  }
  for (const blocked of DISALLOWED_LEAD_ORG_DOMAINS) {
    if (host === blocked || host.endsWith(`.${blocked}`)) {
      return blocked;
    }
  }
  return null;
}

export function isDisallowedLeadOrganizationUrl(rawUrl: string | undefined | null): boolean {
  return getDisallowedLeadOrgDomain(rawUrl) !== null;
}

function normalizeOrgIdentity(name: string | undefined | null): string {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractParentheticalTokens(name: string | undefined | null): string[] {
  if (typeof name !== 'string') return [];
  const matches = name.match(/\(([^)]+)\)/g);
  if (!matches) return [];
  return matches
    .map((m) => normalizeOrgIdentity(m.slice(1, -1)))
    .filter((t) => t.length >= 3);
}

export interface WorkspaceSelfLeadCheckInput {
  leadName?: string | null;
  leadUrl?: string | null;
  workspaceWebsite?: string | null;
  workspaceCompanyName?: string | null;
  workspaceLabel?: string | null;
}

export interface WorkspaceSelfLeadMatch {
  isSelfLead: boolean;
  reason?: 'self_domain' | 'self_company_name';
  matchedValue?: string;
}

/**
 * Detects when a candidate lead refers to the workspace's own organization or
 * registrable website domain (e.g. `https://www.epsi.eu/page/2/` or
 * `https://old.epsi.eu/project/sinn-i/` inside a workspace configured with
 * `website: "https://www.epsi.eu/"` and `companyName: "EPSI"`).
 */
export function detectWorkspaceSelfLead(input: WorkspaceSelfLeadCheckInput): WorkspaceSelfLeadMatch {
  const rawWorkspaceWebsite = typeof input.workspaceWebsite === 'string' ? input.workspaceWebsite.trim() : '';
  if (rawWorkspaceWebsite) {
    const normalizedWorkspaceUrl = /^https?:\/\//i.test(rawWorkspaceWebsite)
      ? rawWorkspaceWebsite
      : `https://${rawWorkspaceWebsite}`;
    const workspaceDomain = extractRegistrableDomain(normalizedWorkspaceUrl);
    const leadDomain = extractRegistrableDomain(input.leadUrl);
    if (workspaceDomain && leadDomain && workspaceDomain === leadDomain) {
      return {
        isSelfLead: true,
        reason: 'self_domain',
        matchedValue: workspaceDomain,
      };
    }
  }

  const normalizedLeadName = normalizeOrgIdentity(input.leadName);
  if (normalizedLeadName) {
    const leadAcronyms = extractParentheticalTokens(input.leadName);
    const selfNames = [input.workspaceCompanyName, input.workspaceLabel]
      .map((n) => normalizeOrgIdentity(n))
      .filter((n) => n.length >= 3);

    for (const selfName of selfNames) {
      if (normalizedLeadName === selfName || leadAcronyms.includes(selfName)) {
        return {
          isSelfLead: true,
          reason: 'self_company_name',
          matchedValue: selfName,
        };
      }
    }
  }

  return { isSelfLead: false };
}

export function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
