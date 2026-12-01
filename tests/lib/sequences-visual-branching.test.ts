import { describe, it, expect, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  sanitizeCadence,
  validateCadence,
  buildInitialActiveCadence,
  advanceActiveCadence,
  completeTaskStep,
  resolveReplyBranchTransition,
  resolveTimeoutBranchTransition,
} from '@/lib/cadences';
import { applyInboundReplyToLeadSequence } from '@/lib/sequence-events';
import { buildWhatsAppUrl } from '@/lib/messaging-urls';

describe('Visual sequences, reply/timeout branching, approval drafts, and WhatsApp fallback (issue 360)', () => {
  it('blocks activating a sequence with an incomplete decision gate while allowing draft saves and preserving linear cadences', () => {
    const incompleteEnabled = sanitizeCadence(
      {
        name: 'Cold Email + Incomplete Gate',
        enabled: true,
        steps: [
          { id: 's1', channel: 'email', templateId: 'tpl_intro', waitDaysAfterPrevious: 0 },
          { id: 's2', channel: 'decision', waitDaysAfterPrevious: 3, onReplyStepId: 'stop' },
        ],
      },
      'cogmap',
      'default'
    );
    const enabledErrors = validateCadence(incompleteEnabled);
    expect(enabledErrors.some((e) => e.includes('both reply outcome and timeout fallback must be connected'))).toBe(
      true
    );

    // Draft (enabled: false) can be saved while operator is still wiring edges
    const incompleteDraft = { ...incompleteEnabled, enabled: false };
    expect(validateCadence(incompleteDraft)).toEqual([]);

    // Fully wired visual flow validates cleanly when enabled: true
    const completeFlow = sanitizeCadence(
      {
        name: 'Email -> 3d Decision -> WhatsApp Fallback',
        enabled: true,
        steps: [
          {
            id: 's1',
            label: 'Initial Email',
            channel: 'email',
            deliveryMode: 'auto_send',
            templateId: 'tpl_intro',
            waitDaysAfterPrevious: 0,
            nextStepId: 's2',
            onReplyStepId: 's4',
          },
          {
            id: 's2',
            label: '3-Day Reply Check',
            channel: 'decision',
            waitDaysAfterPrevious: 3,
            onReplyStepId: 's4',
            onTimeoutStepId: 's3',
          },
          {
            id: 's3',
            label: 'WhatsApp Fallback',
            channel: 'whatsapp',
            waitDaysAfterPrevious: 0,
            reminderNote: 'Hi {first_name}, quick follow-up',
            nextStepId: 'stop',
          },
          {
            id: 's4',
            label: 'Warm Reply Approval Draft',
            channel: 'email',
            deliveryMode: 'approval_draft',
            templateId: 'tpl_followup',
            waitDaysAfterPrevious: 1,
            nextStepId: 'stop',
          },
        ],
      },
      'cogmap',
      'default'
    );
    expect(validateCadence(completeFlow)).toEqual([]);
    expect(completeFlow.steps[1].nodeType).toBe('decision');
    expect(completeFlow.steps[3].deliveryMode).toBe('approval_draft');

    // Existing linear cadences without graph edges keep working unchanged
    const linear = sanitizeCadence(
      {
        name: 'Legacy Linear 2-Step',
        enabled: true,
        steps: [
          { id: 'l1', channel: 'email', templateId: 'tpl_1', waitDaysAfterPrevious: 0 },
          { id: 'l2', channel: 'call', waitDaysAfterPrevious: 2, reminderNote: 'Follow-up call' },
        ],
      },
      'cogmap',
      'default'
    );
    expect(validateCadence(linear)).toEqual([]);
    const start = buildInitialActiveCadence({ id: 'cad_lin', steps: linear.steps }, new Date('2026-12-01T10:00:00Z'))!;
    const afterStep1 = advanceActiveCadence({ id: 'cad_lin', steps: linear.steps }, start, new Date('2026-12-01T10:05:00Z'));
    expect(afterStep1?.currentStepIndex).toBe(1);
    const finished = completeTaskStep({ id: 'cad_lin', steps: linear.steps }, afterStep1!, new Date('2026-12-03T11:00:00Z'));
    expect(finished).toBeNull();
  });

  it('branches on reply vs timeout and honors nextStepId = stop without firing parallel follow-ups', () => {
    const cadence = {
      id: 'cad_branch',
      steps: [
        { id: 's1', channel: 'email' as const, templateId: 'tpl_1', waitDaysAfterPrevious: 0, nextStepId: 's2', onReplyStepId: 's4' },
        { id: 's2', channel: 'decision' as const, nodeType: 'decision' as const, waitDaysAfterPrevious: 3, onReplyStepId: 's4', onTimeoutStepId: 's3' },
        { id: 's3', channel: 'whatsapp' as const, waitDaysAfterPrevious: 0, nextStepId: 'stop' },
        { id: 's4', channel: 'email' as const, deliveryMode: 'approval_draft' as const, templateId: 'tpl_warm', waitDaysAfterPrevious: 0, nextStepId: 'stop' },
      ],
    };

    const enrolled = buildInitialActiveCadence(cadence, new Date('2026-12-01T09:00:00Z'))!;
    const waitingAtGate = advanceActiveCadence(cadence, enrolled, new Date('2026-12-01T09:01:00Z'))!;
    expect(waitingAtGate.currentStepIndex).toBe(1);

    // Path A: Contact does NOT reply before 3-day timeout -> transitions to Step 3 (WhatsApp fallback)
    const timedOut = resolveTimeoutBranchTransition(cadence, waitingAtGate, new Date('2026-12-04T09:05:00Z'));
    expect(timedOut?.currentStepIndex).toBe(2);
    expect(timedOut?.lastTransitionReason).toBe('timeout_no_reply');

    // Completing Step 3 honors nextStepId: 'stop' instead of falling through to Step 4!
    expect(completeTaskStep(cadence, timedOut!, new Date('2026-12-04T10:00:00Z'))).toBeNull();

    // Path B: Contact replies on Gmail while waiting at Decision Gate -> cancels cold timeout and jumps to Step 4
    const replied = resolveReplyBranchTransition(
      cadence,
      waitingAtGate,
      'email',
      'gmail:msg_101',
      new Date('2026-12-02T14:00:00Z')
    );
    expect(replied.action).toBe('branched');
    if (replied.action === 'branched') {
      expect(replied.nextActive.currentStepIndex).toBe(3);
      expect(replied.nextActive.preferredReplyChannel).toBe('email');
      expect(replied.nextActive.processedEventKeys).toContain('gmail:msg_101');
    }
  });

  it('enforces idempotent replay/concurrency CAS and tracks preferredReplyChannel switching (WhatsApp -> Email)', async () => {
    const leadId = new ObjectId();
    const cadenceId = new ObjectId();

    const storedLead: Record<string, any> = {
      _id: leadId,
      entity_name: 'Club Deportivo Test',
      activeCadence: {
        cadenceId: cadenceId.toString(),
        currentStepIndex: 1,
        stepDueAt: '2026-12-04T09:00:00.000Z',
        enrolledAt: '2026-12-01T09:00:00.000Z',
        stateVersion: 1,
      },
      processedReplyEventKeys: [],
    };

    const cadenceDoc = {
      _id: cadenceId,
      steps: [
        { id: 's1', channel: 'email', templateId: 'tpl_1', waitDaysAfterPrevious: 0 },
        { id: 's2', channel: 'decision', nodeType: 'decision', waitDaysAfterPrevious: 3, onReplyStepId: 's4', onTimeoutStepId: 's3' },
        { id: 's3', channel: 'whatsapp', waitDaysAfterPrevious: 0, nextStepId: 'stop' },
        { id: 's4', channel: 'email', deliveryMode: 'approval_draft', templateId: 'tpl_2', waitDaysAfterPrevious: 1, nextStepId: 'stop' },
      ],
    };

    const mockLeadsCol = {
      findOne: vi.fn(async () => ({ ...storedLead })),
      updateOne: vi.fn(async (filter: Record<string, any>, update: Record<string, any>) => {
        if (
          filter['activeCadence.currentStepIndex'] !== undefined &&
          storedLead.activeCadence?.currentStepIndex !== filter['activeCadence.currentStepIndex']
        ) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        if (
          filter['activeCadence.stateVersion'] !== undefined &&
          storedLead.activeCadence?.stateVersion !== filter['activeCadence.stateVersion']
        ) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        const neEvent = filter.processedReplyEventKeys?.$ne;
        if (neEvent && (storedLead.processedReplyEventKeys || []).includes(neEvent)) {
          return { matchedCount: 0, modifiedCount: 0 };
        }
        Object.assign(storedLead, update.$set || {});
        return { matchedCount: 1, modifiedCount: 1 };
      }),
    };

    const mockDb: any = {
      collection: (name: string) => {
        if (name === 'cadences') {
          return { findOne: vi.fn(async () => cadenceDoc) };
        }
        return mockLeadsCol;
      },
    };

    // 1. Inbound WhatsApp reply arrives -> branches to s4 and sets preferredReplyChannel = 'whatsapp'
    const first = await applyInboundReplyToLeadSequence(mockDb, {
      brand: 'cogmap',
      tenantId: 'default',
      leadId: leadId.toString(),
      replyChannel: 'whatsapp',
      eventKey: 'wa:reply_1',
      now: new Date('2026-12-02T12:00:00Z'),
    });
    expect(first.applied).toBe(true);
    expect(first.action).toBe('branched');
    expect(storedLead.preferredReplyChannel).toBe('whatsapp');
    expect(storedLead.activeCadence.currentStepIndex).toBe(3);

    // 2. Replaying the exact same eventKey is a clean no-op (never advances twice)
    const replay = await applyInboundReplyToLeadSequence(mockDb, {
      brand: 'cogmap',
      tenantId: 'default',
      leadId: leadId.toString(),
      replyChannel: 'whatsapp',
      eventKey: 'wa:reply_1',
      now: new Date('2026-12-02T12:00:05Z'),
    });
    expect(replay.applied).toBe(false);
    expect(replay.duplicateEvent).toBe(true);
    expect(storedLead.activeCadence.currentStepIndex).toBe(3);

    // 3. Subsequent inbound Email reply stops the final step (no further onReplyStepId) and switches preferredReplyChannel back to 'email'
    const laterEmail = await applyInboundReplyToLeadSequence(mockDb, {
      brand: 'cogmap',
      tenantId: 'default',
      leadId: leadId.toString(),
      replyChannel: 'email',
      eventKey: 'gmail:msg_202',
      now: new Date('2026-12-03T09:00:00Z'),
    });
    expect(laterEmail.applied).toBe(true);
    expect(laterEmail.action).toBe('stopped');
    expect(storedLead.activeCadence).toBeNull();
    expect(storedLead.preferredReplyChannel).toBe('email');
  });

  it('builds valid wa.me manual WhatsApp draft links with pre-filled text and handles missing phones', () => {
    const url = buildWhatsAppUrl('+36 30 555 0199', 'Hi Janos, following up on my email about DVSC!');
    expect(url).toBe(
      'https://wa.me/36305550199?text=Hi%20Janos%2C%20following%20up%20on%20my%20email%20about%20DVSC!'
    );
    expect(buildWhatsAppUrl('', 'Hi')).toBe('');
  });
});
