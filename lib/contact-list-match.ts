// Pure, database-free matching and normalization engine for contact lists (issue 399).
// Reuses existing SLG normalization and domain-guard helpers so list imports stay
// consistent with POST/PUT/PATCH lead writes and inbox filtering.

import { normalizeEmail, normalizePhone, toNameCase } from './contacts';
import { extractRegistrableDomain } from './lead-domain-guard';
import {
  isBulkSenderAddress,
  MAX_LEADS_PER_DOMAIN,
  registrableLeadDomain,
} from './lead-mail-filter';
import { normalizeForMatch, similarity } from './near-duplicate';

export type RawContactListRow = {
  rowIndex: number;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  secondaryEmail?: string | null;
  phone?: string | null;
  linkedin?: string | null;
  title?: string | null;
  department?: string | null;
  role?: string | null;
  country?: string | null;
  company?: string | null;
  companyWebsite?: string | null;
  companyLinkedin?: string | null;
  companyPhone?: string | null;
  industry?: string | null;
  notes?: string | null;
};

export type NormalizedContactListRow = {
  rowIndex: number;
  mergedRowIndices: number[];
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  secondaryEmail: string;
  isRoleEmail: boolean;
  phone: string;
  linkedin: string;
  linkedinKey: string;
  title: string;
  department: string;
  role: string;
  country: string;
  company: string;
  companyWebsite: string;
  companyDomain: string;
  companyLinkedin: string;
  companyLinkedinKey: string;
  companyPhone: string;
  industry: string;
  notes: string;
  hasPersonIdentity: boolean;
};

export type ContactListConflict = {
  field: keyof Pick<
    NormalizedContactListRow,
    | 'name'
    | 'firstName'
    | 'lastName'
    | 'email'
    | 'secondaryEmail'
    | 'phone'
    | 'linkedin'
    | 'title'
    | 'department'
    | 'role'
    | 'country'
    | 'company'
    | 'companyWebsite'
    | 'companyLinkedin'
    | 'companyPhone'
    | 'industry'
  >;
  keptValue: string;
  otherValue: string;
  rowIndex: number;
};

export type MatchTargetContact = {
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  secondaryEmail?: string | null;
  phone?: string | null;
  linkedin?: string | null;
  title?: string | null;
};

export type MatchTargetLead = {
  _id: string;
  entity_name: string;
  url?: string | null;
  companyLinkedin?: string | null;
  companyPhone?: string | null;
  country?: string | null;
  kanbanColumn?: string | null;
  contacts?: MatchTargetContact[] | null;
};

export type ContactListMatchStatus =
  | 'new'
  | 'update_person'
  | 'add_person_to_org'
  | 'update_org'
  | 'possible_match'
  | 'ambiguous';

export type MatchCandidate = {
  leadId: string;
  entityName: string;
  contactIndex?: number;
  contactName?: string;
  matchedOn: 'email' | 'phone' | 'linkedin' | 'domain' | 'name_fuzzy';
  score: number;
};

export type ContactListMatchResult = {
  rowIndex: number;
  mergedRowIndices: number[];
  normalized: NormalizedContactListRow;
  conflicts: ContactListConflict[];
  status: ContactListMatchStatus;
  matchedOn?: 'email' | 'phone' | 'linkedin' | 'domain' | 'name_fuzzy';
  matchedLeadId?: string;
  matchedLeadName?: string;
  matchedContactIndex?: number;
  candidates: MatchCandidate[];
  reason?: string;
};

export type MatchSummary = {
  totalInputRows: number;
  dedupedRows: number;
  mergedDuplicates: number;
  conflictsCount: number;
  counts: Record<ContactListMatchStatus, number>;
};

export type MatchOptions = {
  fuzzyNameThreshold?: number;
  maxLeadsPerDomain?: number;
};

const ROLE_EMAIL_LOCAL_RE =
  /^(info|sales|contact|office|hello|hi|hey|support|help|admin|administrator|billing|accounts|accounting|finance|invoices?|receipts?|hr|people|careers|jobs|recruiting|team|marketing|press|media|pr|partners?|partnerships|enquiries|inquiries|general|reception|booking|bookings|events?|legal|privacy|security|compliance|feedback|webmaster|postmaster|mailer[-_.]?daemon|no[-_.]?reply|do[-_.]?not[-_.]?reply)([-_.+0-9]|$)/i;

const CONFLICT_CHECK_FIELDS: Array<ContactListConflict['field']> = [
  'name',
  'firstName',
  'lastName',
  'email',
  'secondaryEmail',
  'phone',
  'linkedin',
  'title',
  'department',
  'role',
  'country',
  'company',
  'companyWebsite',
  'companyLinkedin',
  'companyPhone',
  'industry',
];

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function normalizeEmailSafe(value: unknown): string {
  const raw = cleanText(value);
  if (!raw || !raw.includes('@')) return '';
  return normalizeEmail(raw);
}

function normalizePhoneSafe(value: unknown): string {
  const raw = cleanText(value);
  if (!raw) return '';
  const normalized = normalizePhone(raw);
  const digits = normalized.replace(/\D/g, '');
  // Ignore short fragments (e.g. "00", "123") that cannot uniquely identify a person.
  return digits.length >= 7 ? normalized : '';
}

export function isRoleEmailAddress(email: string): boolean {
  const normalized = normalizeEmailSafe(email);
  if (!normalized) return false;
  if (isBulkSenderAddress(normalized)) return true;
  const local = normalized.split('@')[0] || '';
  return ROLE_EMAIL_LOCAL_RE.test(local);
}

export function canonicalizeLinkedinUrl(raw: unknown): { url: string; key: string } {
  const text = cleanText(raw);
  if (!text) return { url: '', key: '' };
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const parsed = new URL(withScheme);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) {
      return { url: '', key: '' };
    }
    const cleanPath = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return { url: '', key: '' };
    return {
      url: `https://www.linkedin.com${cleanPath}`,
      key: `linkedin.com${cleanPath}`,
    };
  } catch {
    return { url: '', key: '' };
  }
}

export function extractUsableDomain(rawUrlOrDomain: unknown): string {
  const text = cleanText(rawUrlOrDomain);
  if (!text) return '';
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const root = extractRegistrableDomain(withScheme);
  if (!root) return '';
  return registrableLeadDomain(root);
}

function domainFromEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0) return '';
  return extractUsableDomain(email.slice(at + 1));
}

export function normalizeContactListRow(raw: RawContactListRow): NormalizedContactListRow {
  const rawFirst = toNameCase(cleanText(raw.firstName));
  const rawLast = toNameCase(cleanText(raw.lastName));
  const rawFull = toNameCase(cleanText(raw.name));
  const name = rawFull || [rawFirst, rawLast].filter(Boolean).join(' ').trim();

  let firstName = rawFirst;
  let lastName = rawLast;
  if (!firstName && !lastName && name) {
    const parts = name.split(' ');
    firstName = parts[0] || '';
    lastName = parts.slice(1).join(' ');
  }

  const email = normalizeEmailSafe(raw.email);
  let secondaryEmail = normalizeEmailSafe(raw.secondaryEmail);
  if (secondaryEmail && secondaryEmail === email) {
    secondaryEmail = '';
  }
  const isRoleEmail = Boolean(email) && isRoleEmailAddress(email);

  const phone = normalizePhoneSafe(raw.phone);
  const { url: linkedin, key: linkedinKey } = canonicalizeLinkedinUrl(raw.linkedin);
  const { url: companyLinkedin, key: companyLinkedinKey } = canonicalizeLinkedinUrl(raw.companyLinkedin);

  const rawWebsite = cleanText(raw.companyWebsite);
  const companyWebsite = rawWebsite
    ? /^https?:\/\//i.test(rawWebsite)
      ? rawWebsite
      : `https://${rawWebsite}`
    : '';
  const companyDomain = extractUsableDomain(companyWebsite) || (email ? domainFromEmail(email) : '');
  const companyPhone = normalizePhoneSafe(raw.companyPhone);
  const country = cleanText(raw.country).toUpperCase();

  const hasPersonIdentity = Boolean(
    name || (email && !isRoleEmail) || phone || linkedinKey
  );

  return {
    rowIndex: raw.rowIndex,
    mergedRowIndices: [raw.rowIndex],
    name,
    firstName,
    lastName,
    email,
    secondaryEmail,
    isRoleEmail,
    phone,
    linkedin,
    linkedinKey,
    title: cleanText(raw.title),
    department: cleanText(raw.department),
    role: cleanText(raw.role),
    country,
    company: cleanText(raw.company),
    companyWebsite,
    companyDomain,
    companyLinkedin,
    companyLinkedinKey,
    companyPhone,
    industry: cleanText(raw.industry),
    notes: cleanText(raw.notes),
    hasPersonIdentity,
  };
}

function rowDedupeKeys(row: NormalizedContactListRow): string[] {
  const keys: string[] = [];
  if (row.hasPersonIdentity) {
    if (row.email && !row.isRoleEmail) keys.push(`p:email:${row.email}`);
    if (row.phone) keys.push(`p:phone:${row.phone}`);
    if (row.linkedinKey) keys.push(`p:li:${row.linkedinKey}`);
  } else {
    if (row.companyDomain) keys.push(`o:domain:${row.companyDomain}`);
    if (row.company) {
      const { name } = normalizeForMatch(row.company, '');
      if (name) keys.push(`o:name:${name}`);
    }
  }
  return keys;
}

export type DedupeFileResult = {
  rows: NormalizedContactListRow[];
  conflictsByRowIndex: Map<number, ContactListConflict[]>;
  mergedDuplicates: number;
};

export function dedupeNormalizedRows(rows: NormalizedContactListRow[]): DedupeFileResult {
  const keyToRowIdx = new Map<string, number>();
  const kept: NormalizedContactListRow[] = [];
  const conflictsByRowIndex = new Map<number, ContactListConflict[]>();
  let mergedDuplicates = 0;

  for (const row of rows) {
    const keys = rowDedupeKeys(row);
    let existingIdx: number | undefined;
    for (const k of keys) {
      const hit = keyToRowIdx.get(k);
      if (hit !== undefined) {
        existingIdx = hit;
        break;
      }
    }

    if (existingIdx === undefined) {
      const nextIdx = kept.length;
      kept.push({ ...row, mergedRowIndices: [...row.mergedRowIndices] });
      for (const k of keys) keyToRowIdx.set(k, nextIdx);
      continue;
    }

    mergedDuplicates += 1;
    const primary = kept[existingIdx];
    primary.mergedRowIndices.push(row.rowIndex);

    const conflicts = conflictsByRowIndex.get(primary.rowIndex) ?? [];
    for (const field of CONFLICT_CHECK_FIELDS) {
      const keptVal = primary[field];
      const nextVal = row[field];
      if (!keptVal && nextVal) {
        (primary as Record<string, unknown>)[field] = nextVal;
      } else if (keptVal && nextVal && keptVal.toLowerCase() !== nextVal.toLowerCase()) {
        conflicts.push({
          field,
          keptValue: keptVal,
          otherValue: nextVal,
          rowIndex: row.rowIndex,
        });
      }
    }

    if (!primary.companyDomain && row.companyDomain) primary.companyDomain = row.companyDomain;
    if (!primary.linkedinKey && row.linkedinKey) primary.linkedinKey = row.linkedinKey;
    if (!primary.companyLinkedinKey && row.companyLinkedinKey) {
      primary.companyLinkedinKey = row.companyLinkedinKey;
    }
    if (!primary.notes && row.notes) {
      primary.notes = row.notes;
    } else if (primary.notes && row.notes && !primary.notes.includes(row.notes)) {
      primary.notes = `${primary.notes} | ${row.notes}`;
    }

    if (conflicts.length > 0) {
      conflictsByRowIndex.set(primary.rowIndex, conflicts);
    }

    for (const k of rowDedupeKeys(primary)) {
      keyToRowIdx.set(k, existingIdx);
    }
    for (const k of keys) {
      if (!keyToRowIdx.has(k)) keyToRowIdx.set(k, existingIdx);
    }
  }

  return { rows: kept, conflictsByRowIndex, mergedDuplicates };
}

type PersonRef = {
  leadId: string;
  entityName: string;
  contactIndex: number;
  contactName: string;
};

type OrgRef = {
  leadId: string;
  entityName: string;
};

function addToMapList<T>(map: Map<string, T[]>, key: string, item: T): void {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

function uniquePersonRefs(refs: PersonRef[]): PersonRef[] {
  const seen = new Set<string>();
  const out: PersonRef[] = [];
  for (const r of refs) {
    const id = `${r.leadId}:${r.contactIndex}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}

function uniqueOrgRefs(refs: OrgRef[]): OrgRef[] {
  const seen = new Set<string>();
  const out: OrgRef[] = [];
  for (const r of refs) {
    if (seen.has(r.leadId)) continue;
    seen.add(r.leadId);
    out.push(r);
  }
  return out;
}

function buildTargetIndex(targets: MatchTargetLead[], maxLeadsPerDomain: number) {
  const byEmail = new Map<string, PersonRef[]>();
  const byPhone = new Map<string, PersonRef[]>();
  const byLinkedin = new Map<string, PersonRef[]>();
  const byDomain = new Map<string, OrgRef[]>();
  const orgNames: Array<{ leadId: string; entityName: string; normalizedName: string }> = [];

  for (const lead of targets) {
    const leadId = lead._id;
    const entityName = cleanText(lead.entity_name);
    const { name: normalizedName } = normalizeForMatch(entityName, '');
    if (normalizedName) {
      orgNames.push({ leadId, entityName, normalizedName });
    }

    const leadDomains = new Set<string>();
    const urlDomain = extractUsableDomain(lead.url);
    if (urlDomain) leadDomains.add(urlDomain);

    const contacts = Array.isArray(lead.contacts) ? lead.contacts : [];
    contacts.forEach((c, contactIndex) => {
      if (!c) return;
      const ref: PersonRef = {
        leadId,
        entityName,
        contactIndex,
        contactName: cleanText(c.name) || [cleanText(c.firstName), cleanText(c.lastName)].filter(Boolean).join(' '),
      };

      const email = normalizeEmailSafe(c.email);
      const secondary = normalizeEmailSafe(c.secondaryEmail);
      if (email && !isRoleEmailAddress(email)) {
        addToMapList(byEmail, email, ref);
        const dom = domainFromEmail(email);
        if (dom) leadDomains.add(dom);
      }
      if (secondary && !isRoleEmailAddress(secondary)) {
        addToMapList(byEmail, secondary, ref);
      }

      const phone = normalizePhoneSafe(c.phone);
      if (phone) addToMapList(byPhone, phone, ref);

      const { key: liKey } = canonicalizeLinkedinUrl(c.linkedin);
      if (liKey) addToMapList(byLinkedin, liKey, ref);
    });

    for (const dom of leadDomains) {
      addToMapList(byDomain, dom, { leadId, entityName });
    }
  }

  const sharedDomains = new Set<string>();
  for (const [dom, refs] of byDomain.entries()) {
    const uniqueCount = uniqueOrgRefs(refs).length;
    if (uniqueCount >= maxLeadsPerDomain) {
      sharedDomains.add(dom);
    }
  }

  return { byEmail, byPhone, byLinkedin, byDomain, sharedDomains, orgNames };
}

function matchPerson(
  row: NormalizedContactListRow,
  index: ReturnType<typeof buildTargetIndex>
): {
  status: 'update_person' | 'ambiguous' | null;
  matchedOn?: 'email' | 'phone' | 'linkedin';
  candidates: MatchCandidate[];
  reason?: string;
} {
  if (!row.hasPersonIdentity) return { status: null, candidates: [] };

  const checks: Array<{
    on: 'email' | 'phone' | 'linkedin';
    value: string;
    map: Map<string, PersonRef[]>;
  }> = [
    { on: 'email', value: row.isRoleEmail ? '' : row.email, map: index.byEmail },
    { on: 'phone', value: row.phone, map: index.byPhone },
    { on: 'linkedin', value: row.linkedinKey, map: index.byLinkedin },
  ];

  for (const check of checks) {
    if (!check.value) continue;
    const rawHits = check.map.get(check.value);
    if (!rawHits || rawHits.length === 0) continue;
    const hits = uniquePersonRefs(rawHits);
    const candidates: MatchCandidate[] = hits.map((h) => ({
      leadId: h.leadId,
      entityName: h.entityName,
      contactIndex: h.contactIndex,
      contactName: h.contactName,
      matchedOn: check.on,
      score: 1,
    }));

    if (hits.length === 1) {
      return { status: 'update_person', matchedOn: check.on, candidates };
    }
    return {
      status: 'ambiguous',
      matchedOn: check.on,
      candidates,
      reason: `Multiple existing contacts share the same ${check.on} (${check.value}).`,
    };
  }

  return { status: null, candidates: [] };
}

function matchOrganization(
  row: NormalizedContactListRow,
  index: ReturnType<typeof buildTargetIndex>,
  fuzzyNameThreshold: number
): {
  status: 'add_person_to_org' | 'update_org' | 'possible_match' | 'ambiguous' | null;
  matchedOn?: 'domain' | 'name_fuzzy';
  candidates: MatchCandidate[];
  reason?: string;
} {
  if (row.companyDomain && !index.sharedDomains.has(row.companyDomain)) {
    const rawHits = index.byDomain.get(row.companyDomain);
    if (rawHits && rawHits.length > 0) {
      const hits = uniqueOrgRefs(rawHits);
      const candidates: MatchCandidate[] = hits.map((h) => ({
        leadId: h.leadId,
        entityName: h.entityName,
        matchedOn: 'domain',
        score: 1,
      }));
      if (hits.length === 1) {
        return {
          status: row.hasPersonIdentity ? 'add_person_to_org' : 'update_org',
          matchedOn: 'domain',
          candidates,
        };
      }
      return {
        status: 'ambiguous',
        matchedOn: 'domain',
        candidates,
        reason: `Multiple existing leads share domain ${row.companyDomain}.`,
      };
    }
  }

  if (row.company) {
    const { name: wantName } = normalizeForMatch(row.company, '');
    if (wantName.length >= 3) {
      const fuzzyHits: MatchCandidate[] = [];
      for (const org of index.orgNames) {
        const score = similarity(wantName, org.normalizedName);
        if (score >= fuzzyNameThreshold) {
          fuzzyHits.push({
            leadId: org.leadId,
            entityName: org.entityName,
            matchedOn: 'name_fuzzy',
            score: Math.round(score * 1000) / 1000,
          });
        }
      }
      if (fuzzyHits.length > 0) {
        fuzzyHits.sort((a, b) => b.score - a.score);
        return {
          status: 'possible_match',
          matchedOn: 'name_fuzzy',
          candidates: fuzzyHits.slice(0, 5),
          reason:
            row.companyDomain && index.sharedDomains.has(row.companyDomain)
              ? `Domain ${row.companyDomain} is shared by ${MAX_LEADS_PER_DOMAIN}+ leads; matched by company name only for manual review.`
              : 'Matched by similar company name; review before merging.',
        };
      }
    }
  }

  if (row.companyDomain && index.sharedDomains.has(row.companyDomain)) {
    return {
      status: null,
      candidates: [],
      reason: `Domain ${row.companyDomain} is shared by ${MAX_LEADS_PER_DOMAIN}+ leads and is excluded from automatic org matching.`,
    };
  }

  return { status: null, candidates: [] };
}

export function matchContactListRows(
  rawRows: RawContactListRow[],
  targets: MatchTargetLead[],
  options: MatchOptions = {}
): { results: ContactListMatchResult[]; summary: MatchSummary } {
  const fuzzyNameThreshold = options.fuzzyNameThreshold ?? 0.86;
  const maxLeadsPerDomain = options.maxLeadsPerDomain ?? MAX_LEADS_PER_DOMAIN;

  const normalizedRows = rawRows.map(normalizeContactListRow);
  const { rows: dedupedRows, conflictsByRowIndex, mergedDuplicates } = dedupeNormalizedRows(normalizedRows);
  const index = buildTargetIndex(targets, maxLeadsPerDomain);

  const counts: Record<ContactListMatchStatus, number> = {
    new: 0,
    update_person: 0,
    add_person_to_org: 0,
    update_org: 0,
    possible_match: 0,
    ambiguous: 0,
  };
  let conflictsCount = 0;

  const results: ContactListMatchResult[] = dedupedRows.map((row) => {
    const conflicts = conflictsByRowIndex.get(row.rowIndex) ?? [];
    conflictsCount += conflicts.length;

    const personMatch = matchPerson(row, index);
    if (personMatch.status) {
      counts[personMatch.status] += 1;
      const top = personMatch.status === 'update_person' ? personMatch.candidates[0] : undefined;
      return {
        rowIndex: row.rowIndex,
        mergedRowIndices: row.mergedRowIndices,
        normalized: row,
        conflicts,
        status: personMatch.status,
        matchedOn: personMatch.matchedOn,
        matchedLeadId: top?.leadId,
        matchedLeadName: top?.entityName,
        matchedContactIndex: top?.contactIndex,
        candidates: personMatch.candidates,
        reason: personMatch.reason,
      };
    }

    const orgMatch = matchOrganization(row, index, fuzzyNameThreshold);
    if (orgMatch.status) {
      counts[orgMatch.status] += 1;
      const top =
        orgMatch.status === 'add_person_to_org' || orgMatch.status === 'update_org'
          ? orgMatch.candidates[0]
          : undefined;
      return {
        rowIndex: row.rowIndex,
        mergedRowIndices: row.mergedRowIndices,
        normalized: row,
        conflicts,
        status: orgMatch.status,
        matchedOn: orgMatch.matchedOn,
        matchedLeadId: top?.leadId,
        matchedLeadName: top?.entityName,
        candidates: orgMatch.candidates,
        reason: orgMatch.reason,
      };
    }

    counts.new += 1;
    return {
      rowIndex: row.rowIndex,
      mergedRowIndices: row.mergedRowIndices,
      normalized: row,
      conflicts,
      status: 'new',
      candidates: [],
      reason: orgMatch.reason,
    };
  });

  return {
    results,
    summary: {
      totalInputRows: rawRows.length,
      dedupedRows: dedupedRows.length,
      mergedDuplicates,
      conflictsCount,
      counts,
    },
  };
}
