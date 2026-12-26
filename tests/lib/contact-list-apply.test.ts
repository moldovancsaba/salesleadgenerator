import { describe, expect, it } from 'vitest';
import { matchContactListRows, type MatchTargetLead } from '../../lib/contact-list-match';
import {
  buildListImportProvenance,
  planContactListApply,
  type ApplyTargetLead,
} from '../../lib/contact-list-apply';
import { VERIFICATION_METHOD_LABELS } from '../../lib/field-verifications';
import { VERIFICATION_METHODS } from '../../lib/lead-taxonomy';

describe('contact-list-apply provenance & planner (issue 401)', () => {
  it('registers list_import as a valid verification method with a plain label', () => {
    expect(VERIFICATION_METHODS).toContain('list_import');
    expect(VERIFICATION_METHOD_LABELS.list_import).toBe('Imported from a contact list');
    expect(buildListImportProvenance(['phone', 'title', 'phone'], '2026-12-26T12:00:00.000Z', 'rep@example.com')).toEqual([
      { field: 'phone', verifiedAt: '2026-12-26T12:00:00.000Z', method: 'list_import', verifiedBy: 'rep@example.com' },
      { field: 'title', verifiedAt: '2026-12-26T12:00:00.000Z', method: 'list_import', verifiedBy: 'rep@example.com' },
    ]);
  });

  it('fills blanks by default and protects verified fields on overwrite', () => {
    const targets: MatchTargetLead[] = [
      {
        _id: 'lead-1',
        entity_name: 'Acme Sports',
        url: 'https://acme-sports.example',
        contacts: [
          {
            name: 'Jane Doe',
            email: 'jane@acme-sports.example',
            title: 'Head of Partnerships',
            phone: '',
          },
        ],
      },
    ];
    const leadsById = new Map<string, ApplyTargetLead>([
      [
        'lead-1',
        {
          _id: 'lead-1',
          entity_name: 'Acme Sports',
          url: 'https://acme-sports.example',
          contacts: [
            {
              name: 'Jane Doe',
              firstName: 'Jane',
              lastName: 'Doe',
              email: 'jane@acme-sports.example',
              title: 'Head of Partnerships',
              phone: '',
              fieldVerifications: [
                { field: 'title', verifiedAt: '2026-10-01T10:00:00.000Z', method: 'phone' },
              ],
            },
          ],
        },
      ],
    ]);

    const { results, summary } = matchContactListRows(
      [
        {
          rowIndex: 0,
          name: 'Jane Doe',
          email: 'jane@acme-sports.example',
          title: 'VP Partnerships',
          phone: '+14155550101',
        },
        {
          rowIndex: 1,
          name: 'New Person',
          email: 'new@acme-sports.example',
          title: 'Director',
        },
      ],
      targets
    );

    const fillPlan = planContactListApply(results, summary, leadsById, {
      policy: { mode: 'fill_blanks', protectVerified: true, allowAddPersonToOrg: true },
      nowIso: '2026-12-26T12:00:00.000Z',
    });

    expect(fillPlan.actionCounts).toEqual({ updatePerson: 1, addPersonToOrg: 1, updateOrg: 0 });
    expect(fillPlan.actions[0].actionType).toBe('update_person');
    if (fillPlan.actions[0].actionType === 'update_person') {
      expect(fillPlan.actions[0].changes).toEqual([{ field: 'phone', before: '', after: '+14155550101' }]);
    }

    const overwritePlan = planContactListApply(results, summary, leadsById, {
      policy: { mode: 'overwrite', protectVerified: true, allowAddPersonToOrg: false },
      nowIso: '2026-12-26T12:00:00.000Z',
    });

    expect(overwritePlan.protectedSkippedCount).toBe(1);
    expect(overwritePlan.actionCounts).toEqual({ updatePerson: 1, addPersonToOrg: 0, updateOrg: 0 });
    if (overwritePlan.actions[0].actionType === 'update_person') {
      expect(overwritePlan.actions[0].protectedSkipped).toEqual(['title']);
      expect(overwritePlan.actions[0].changes).toEqual([{ field: 'phone', before: '', after: '+14155550101' }]);
    }

    const unprotectPlan = planContactListApply(results, summary, leadsById, {
      policy: { mode: 'overwrite', protectVerified: false, allowAddPersonToOrg: false },
      nowIso: '2026-12-26T12:00:00.000Z',
    });

    if (unprotectPlan.actions[0].actionType === 'update_person') {
      expect(unprotectPlan.actions[0].changes).toEqual([
        { field: 'title', before: 'Head of Partnerships', after: 'VP Partnerships' },
        { field: 'phone', before: '', after: '+14155550101' },
      ]);
    }
  });
});
