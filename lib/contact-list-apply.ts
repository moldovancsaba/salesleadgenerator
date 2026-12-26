// Pure planning and diff engine for applying matched contact-list rows (issue 401).
// Never mutates the database — returns exact before/after field diffs so dry-run
// previews and real applies execute the same logic.

import { normalizeContact, type NormalizedContact } from './contacts';
import {
  normalizeFieldVerifications,
  type FieldVerification,
} from './field-verifications';
import type {
  ContactListMatchResult,
  ContactListMatchStatus,
  MatchSummary,
  NormalizedContactListRow,
} from './contact-list-match';

export type ContactListUpdateMode = 'fill_blanks' | 'overwrite';

export type ContactListApplyPolicy = {
  mode: ContactListUpdateMode;
  protectVerified: boolean;
  allowAddPersonToOrg: boolean;
};

export const DEFAULT_APPLY_POLICY: ContactListApplyPolicy = {
  mode: 'fill_blanks',
  protectVerified: true,
  allowAddPersonToOrg: true,
};

export type FieldChange = {
  field: string;
  before: string;
  after: string;
};

export type PlannedContactListAction =
  | {
      actionType: 'update_person';
      rowIndex: number;
      leadId: string;
      leadName: string;
      contactIndex: number;
      contactName: string;
      matchedOn: string;
      changes: FieldChange[];
      protectedSkipped: string[];
    }
  | {
      actionType: 'add_person_to_org';
      rowIndex: number;
      leadId: string;
      leadName: string;
      matchedOn: string;
      contact: NormalizedContact;
    }
  | {
      actionType: 'update_org';
      rowIndex: number;
      leadId: string;
      leadName: string;
      matchedOn: string;
      changes: FieldChange[];
      protectedSkipped: string[];
    };

export type ContactListApplyPlan = {
  policy: ContactListApplyPolicy;
  summary: MatchSummary;
  actions: PlannedContactListAction[];
  actionCounts: {
    updatePerson: number;
    addPersonToOrg: number;
    updateOrg: number;
  };
  protectedSkippedCount: number;
  skippedByStatus: Record<ContactListMatchStatus, number>;
};

export type ApplyTargetLead = {
  _id: string;
  entity_name: string;
  url?: string | null;
  companyLinkedin?: string | null;
  companyPhone?: string | null;
  country?: string | null;
  contacts?: Array<Record<string, any>> | null;
  fieldVerifications?: FieldVerification[] | null;
};

const PERSON_FIELD_MAP: Array<{
  contactField: string;
  rowField: keyof NormalizedContactListRow;
}> = [
  { contactField: 'name', rowField: 'name' },
  { contactField: 'firstName', rowField: 'firstName' },
  { contactField: 'lastName', rowField: 'lastName' },
  { contactField: 'title', rowField: 'title' },
  { contactField: 'email', rowField: 'email' },
  { contactField: 'secondaryEmail', rowField: 'secondaryEmail' },
  { contactField: 'phone', rowField: 'phone' },
  { contactField: 'linkedin', rowField: 'linkedin' },
  { contactField: 'role', rowField: 'role' },
  { contactField: 'country', rowField: 'country' },
];

const ORG_FIELD_MAP: Array<{
  leadField: 'url' | 'companyLinkedin' | 'companyPhone' | 'country';
  rowField: keyof NormalizedContactListRow;
}> = [
  { leadField: 'url', rowField: 'companyWebsite' },
  { leadField: 'companyLinkedin', rowField: 'companyLinkedin' },
  { leadField: 'companyPhone', rowField: 'companyPhone' },
  { leadField: 'country', rowField: 'country' },
];

function strVal(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isProtectedField(
  verifications: unknown,
  field: string,
  protectVerified: boolean
): boolean {
  if (!protectVerified) return false;
  const normalized = normalizeFieldVerifications(verifications);
  return normalized.some(
    (v) =>
      v.field === field &&
      v.method !== 'ai_generated' &&
      v.method !== 'list_import'
  );
}

export function buildListImportProvenance(
  fields: string[],
  nowIso: string,
  verifiedBy: string
): FieldVerification[] {
  const uniqueFields = Array.from(new Set(fields.filter(Boolean)));
  return uniqueFields.map((field) => ({
    field,
    verifiedAt: nowIso,
    method: 'list_import',
    verifiedBy,
  }));
}

export function planContactListApply(
  results: ContactListMatchResult[],
  summary: MatchSummary,
  leadsById: Map<string, ApplyTargetLead>,
  options: {
    policy?: Partial<ContactListApplyPolicy>;
    nowIso?: string;
    verifiedBy?: string;
  } = {}
): ContactListApplyPlan {
  const policy: ContactListApplyPolicy = {
    mode: options.policy?.mode === 'overwrite' ? 'overwrite' : 'fill_blanks',
    protectVerified: options.policy?.protectVerified !== false,
    allowAddPersonToOrg: options.policy?.allowAddPersonToOrg !== false,
  };
  const nowIso = options.nowIso ?? new Date().toISOString();
  const verifiedBy = options.verifiedBy || 'contact-list-import';

  const actions: PlannedContactListAction[] = [];
  const actionCounts = {
    updatePerson: 0,
    addPersonToOrg: 0,
    updateOrg: 0,
  };
  let protectedSkippedCount = 0;
  const skippedByStatus: Record<ContactListMatchStatus, number> = {
    new: 0,
    update_person: 0,
    add_person_to_org: 0,
    update_org: 0,
    possible_match: 0,
    ambiguous: 0,
  };

  for (const res of results) {
    const row = res.normalized;
    if (res.status === 'new' || res.status === 'possible_match' || res.status === 'ambiguous') {
      skippedByStatus[res.status] += 1;
      continue;
    }

    const lead = res.matchedLeadId ? leadsById.get(res.matchedLeadId) : undefined;
    if (!lead) {
      skippedByStatus[res.status] += 1;
      continue;
    }

    if (res.status === 'update_person' && typeof res.matchedContactIndex === 'number') {
      const targetContact = Array.isArray(lead.contacts)
        ? lead.contacts[res.matchedContactIndex]
        : undefined;
      if (!targetContact) {
        skippedByStatus.update_person += 1;
        continue;
      }

      const changes: FieldChange[] = [];
      const protectedSkipped: string[] = [];

      for (const mapping of PERSON_FIELD_MAP) {
        const incoming = strVal(row[mapping.rowField]);
        if (!incoming) continue;
        // Never overwrite a person's primary email with a role address.
        if (mapping.contactField === 'email' && row.isRoleEmail) continue;

        const existing = strVal(targetContact[mapping.contactField]);
        if (existing === incoming) continue;
        if (existing && policy.mode === 'fill_blanks') continue;
        if (
          existing &&
          isProtectedField(targetContact.fieldVerifications, mapping.contactField, policy.protectVerified)
        ) {
          protectedSkipped.push(mapping.contactField);
          protectedSkippedCount += 1;
          continue;
        }
        changes.push({ field: mapping.contactField, before: existing, after: incoming });
      }

      if (changes.length === 0) {
        skippedByStatus.update_person += 1;
        continue;
      }

      actions.push({
        actionType: 'update_person',
        rowIndex: res.rowIndex,
        leadId: lead._id,
        leadName: lead.entity_name,
        contactIndex: res.matchedContactIndex,
        contactName: strVal(targetContact.name) || row.name,
        matchedOn: res.matchedOn || 'email',
        changes,
        protectedSkipped,
      });
      actionCounts.updatePerson += 1;
      continue;
    }

    if (res.status === 'add_person_to_org') {
      if (!policy.allowAddPersonToOrg || !row.hasPersonIdentity) {
        skippedByStatus.add_person_to_org += 1;
        continue;
      }

      const populatedFields: string[] = [];
      for (const mapping of PERSON_FIELD_MAP) {
        const val = strVal(row[mapping.rowField]);
        if (!val) continue;
        if (mapping.contactField === 'email' && row.isRoleEmail) continue;
        populatedFields.push(mapping.contactField);
      }

      const normalized = normalizeContact(
        {
          name: row.name,
          firstName: row.firstName || undefined,
          lastName: row.lastName || undefined,
          email: row.isRoleEmail ? '' : row.email,
          secondaryEmail: row.secondaryEmail || undefined,
          phone: row.phone,
          linkedin: row.linkedin,
          title: row.title,
          departmentOverride: row.department || undefined,
          role: row.role,
          country: row.country || undefined,
          fieldVerifications: buildListImportProvenance(populatedFields, nowIso, verifiedBy),
        },
        { verify: false }
      );

      actions.push({
        actionType: 'add_person_to_org',
        rowIndex: res.rowIndex,
        leadId: lead._id,
        leadName: lead.entity_name,
        matchedOn: res.matchedOn || 'domain',
        contact: normalized,
      });
      actionCounts.addPersonToOrg += 1;
      continue;
    }

    if (res.status === 'update_org') {
      const changes: FieldChange[] = [];
      const protectedSkipped: string[] = [];

      for (const mapping of ORG_FIELD_MAP) {
        const incoming = strVal(row[mapping.rowField]);
        if (!incoming) continue;
        const existing = strVal(lead[mapping.leadField]);
        if (existing === incoming) continue;
        if (existing && policy.mode === 'fill_blanks') continue;
        if (
          existing &&
          isProtectedField(lead.fieldVerifications, mapping.leadField, policy.protectVerified)
        ) {
          protectedSkipped.push(mapping.leadField);
          protectedSkippedCount += 1;
          continue;
        }
        changes.push({ field: mapping.leadField, before: existing, after: incoming });
      }

      if (changes.length === 0) {
        skippedByStatus.update_org += 1;
        continue;
      }

      actions.push({
        actionType: 'update_org',
        rowIndex: res.rowIndex,
        leadId: lead._id,
        leadName: lead.entity_name,
        matchedOn: res.matchedOn || 'domain',
        changes,
        protectedSkipped,
      });
      actionCounts.updateOrg += 1;
    }
  }

  return {
    policy,
    summary,
    actions,
    actionCounts,
    protectedSkippedCount,
    skippedByStatus,
  };
}
