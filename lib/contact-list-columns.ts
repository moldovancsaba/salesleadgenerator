// Auto-detection and mapping of CSV/TSV headers to RawContactListRow fields (issue 402).

import type { RawContactListRow } from './contact-list-match';

export type ContactListTargetField = Exclude<keyof RawContactListRow, 'rowIndex'>;

export const CONTACT_LIST_TARGET_FIELDS: Array<{
  field: ContactListTargetField;
  label: string;
}> = [
  { field: 'name', label: 'Full Name' },
  { field: 'firstName', label: 'First Name' },
  { field: 'lastName', label: 'Last Name' },
  { field: 'email', label: 'Work Email' },
  { field: 'secondaryEmail', label: 'Secondary Email' },
  { field: 'phone', label: 'Phone' },
  { field: 'linkedin', label: 'Person LinkedIn URL' },
  { field: 'title', label: 'Job Title' },
  { field: 'department', label: 'Department' },
  { field: 'role', label: 'Role / Buying Role' },
  { field: 'country', label: 'Country' },
  { field: 'company', label: 'Company / Organization' },
  { field: 'companyWebsite', label: 'Company Website' },
  { field: 'companyLinkedin', label: 'Company LinkedIn URL' },
  { field: 'companyPhone', label: 'Company Phone' },
  { field: 'industry', label: 'Industry' },
  { field: 'notes', label: 'Notes' },
];

const HEADER_ALIASES: Record<ContactListTargetField, string[]> = {
  name: ['full name', 'name', 'person - name', 'contact name', 'display name'],
  firstName: ['first name', 'firstname', 'given name', 'first'],
  lastName: ['last name', 'lastname', 'family name', 'surname', 'last'],
  email: ['email', 'email address', 'work email', 'e-mail', 'e-mail 1 - value', 'person - email', 'primary email', 'primary contact email'],
  secondaryEmail: ['secondary email', 'alt email', 'alternate email', 'e-mail 2 - value', 'personal email'],
  phone: ['phone', 'phone number', 'work direct phone', 'direct phone', 'mobile', 'mobile phone', 'phone 1 - value', 'person - phone'],
  linkedin: ['linkedin', 'linkedin url', 'person linkedin url', 'profile url', 'url'],
  title: ['title', 'job title', 'position', 'role title'],
  department: ['department', 'departments', 'team'],
  role: ['role', 'buying role'],
  country: ['country', 'country/region', 'location country'],
  company: ['company', 'company name', 'organization', 'organization name', 'organisation', 'account', 'company name for emails'],
  companyWebsite: ['website', 'website url', 'company website', 'url', 'domain', 'company domain'],
  companyLinkedin: ['company linkedin url', 'company linkedin', 'organization linkedin'],
  companyPhone: ['corporate phone', 'company phone', 'office phone', 'hq phone'],
  industry: ['industry', 'sector', 'sport', 'category'],
  notes: ['notes', 'comment', 'comments', 'description'],
};

function normHeader(raw: string): string {
  return (raw || '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

/**
 * Returns a map of targetField -> sourceHeader for any recognized CSV/TSV column.
 * Avoids mapping the same header to two different fields.
 */
export function autoMapContactListColumns(
  headers: string[]
): Partial<Record<ContactListTargetField, string>> {
  const mapping: Partial<Record<ContactListTargetField, string>> = {};
  const usedHeaders = new Set<string>();
  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: normHeader(h) }));

  for (const { field } of CONTACT_LIST_TARGET_FIELDS) {
    const aliases = HEADER_ALIASES[field];
    // Exact alias match first
    const exact = normalizedHeaders.find(
      (h) => !usedHeaders.has(h.raw) && aliases.includes(h.norm)
    );
    if (exact) {
      mapping[field] = exact.raw;
      usedHeaders.add(exact.raw);
      continue;
    }
    // Special guard: don't let bare "url" match both linkedin and companyWebsite.
    if (field === 'linkedin') {
      const li = normalizedHeaders.find(
        (h) => !usedHeaders.has(h.raw) && h.norm.includes('linkedin') && !h.norm.includes('company') && !h.norm.includes('org')
      );
      if (li) {
        mapping[field] = li.raw;
        usedHeaders.add(li.raw);
      }
    }
  }

  return mapping;
}

export function mapParsedRowsToContactListRows(
  headers: string[],
  rows: string[][],
  mapping: Partial<Record<ContactListTargetField, string>>
): RawContactListRow[] {
  const headerIndex = new Map<string, number>();
  headers.forEach((h, idx) => headerIndex.set(h, idx));

  const fieldEntries = Object.entries(mapping).filter(
    (entry): entry is [ContactListTargetField, string] =>
      typeof entry[1] === 'string' && headerIndex.has(entry[1])
  );

  return rows
    .map((cells, rowIndex) => {
      const out: RawContactListRow = { rowIndex };
      let hasValue = false;
      for (const [field, header] of fieldEntries) {
        const idx = headerIndex.get(header)!;
        const val = typeof cells[idx] === 'string' ? cells[idx].trim() : '';
        if (val) {
          out[field] = val;
          hasValue = true;
        }
      }
      return hasValue ? out : null;
    })
    .filter((r): r is RawContactListRow => r !== null);
}
