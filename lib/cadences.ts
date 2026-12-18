// Sales cadences (issue #124/#149) — a per-brand library of multi-step,
// multi-day outreach sequences. A `Cadence` is a reusable template; a lead's
// own position on one (which step, when the next is due) lives on the lead
// itself as `Lead.activeCadence` (app/types.ts), not here — this module only
// owns the template shape and the pure due-date math both the enroll API and
// the cadence-tick scheduler (issue #151) share, so they can never disagree
// about how a due date is computed.
//
// A `linkedin`/`call` step is never auto-sent (see issue #124's own
// Executive Summary — LinkedIn's User Agreement forbids automated message
// sending, confirmed via real research, not assumed) — only an `email` step
// is genuinely automated. This module doesn't know or care which channels
// are auto-sendable; that decision belongs to the scheduler (#151), not the
// data model.

export type CadenceStepChannel = 'email' | 'linkedin' | 'call' | 'whatsapp' | 'general' | 'decision';
export type CadenceDeliveryMode = 'auto_send' | 'approval_draft' | 'manual_wame';
export type CadenceReplyChannel = 'email' | 'whatsapp' | 'linkedin' | 'call';
export type CadenceBranchTarget = 'stop' | string;

export type CadenceApprovalDraft = {
  subject: string;
  body: string;
  toEmail?: string;
  contactName?: string;
  templateId?: string;
  createdAt: string;
};

export type CadenceStep = {
  id: string;
  label?: string;
  nodeType?: 'action' | 'decision';
  channel: CadenceStepChannel;
  deliveryMode?: CadenceDeliveryMode;
  // Days to wait after the *previous* step before this one becomes due.
  // The first step's own value is honored as-is (0 means "due immediately
  // on enrollment"); it has no special forced-zero behavior distinct from
  // any other step — an operator building a cadence that intentionally
  // waits before its first touch is a valid, real use case.
  waitDaysAfterPrevious: number;
  // References an OutreachTemplate (app/lib/outreach/default-templates.ts)
  // for an email/linkedin/whatsapp step. Optional because a `call`/`decision`
  // step needs no template.
  templateId?: string;
  // Optional Variant B template for 50/50 A/B testing on automated email steps (issue #283).
  variantTemplateId?: string;
  // Shown as Lead.nextActionNote when this step is a linkedin/call/whatsapp/general
  // reminder or message draft (issue #151, #236, #360).
  reminderNote?: string;
  // Document IDs referenced from the document library (Predecessor Handoff 11, issue #243)
  documentIds?: string[];
  // Visual graph & branching edges (issue #360 / backlog #13-#16):
  // - nextStepId: optional explicit next step after an action completes ('stop' ends sequence;
  //   undefined falls back to linear index + 1 so existing cadences run unchanged).
  // - onReplyStepId: step to transition to when a human reply arrives ('stop' or omitted stops sequence).
  // - onTimeoutStepId: step to transition to when a decision/wait window expires with no reply.
  // - onMissingChannelStepId: fallback step when target channel is ineligible (e.g. missing phone for WhatsApp).
  nextStepId?: CadenceBranchTarget;
  onReplyStepId?: CadenceBranchTarget;
  onTimeoutStepId?: CadenceBranchTarget;
  onMissingChannelStepId?: CadenceBranchTarget;
  // Automated WhatsApp Cloud / Twilio template metadata (issue #353):
  whatsappTemplateName?: string;
  whatsappLanguage?: string;
};

export type CadenceVariantPerformance = {
  cadenceId: string;
  stepIndex: number;
  variantA: {
    sent: number;
    opened: number;
    clicked: number;
    replied: number;
    openRate: number;
    clickRate: number;
    replyRate: number;
  };
  variantB: {
    sent: number;
    opened: number;
    clicked: number;
    replied: number;
    openRate: number;
    clickRate: number;
    replyRate: number;
  };
  winningVariant: 'A' | 'B' | 'tie';
  replyLiftPts: number;
};

export type CadenceInput = Record<string, any>;

export type Cadence = {
  id: string;
  brand: string;
  tenantId: string;
  name: string;
  steps: CadenceStep[];
  // Defaults false — a cadence must be explicitly activated before any lead
  // enrolled on it can ever trigger a real automated send. See issue #124's
  // own safety-rail rationale: this is the app's first cron with a real
  // external side effect.
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

// A lead's own position on a cadence — stored on the lead (app/types.ts's
// Lead.activeCadence), not here. Exported from this module so both
// app/types.ts and every consumer (enroll API, cadence-tick) reference the
// same shape rather than each declaring their own copy.
// Issue #236 (CRM Invariant 3) — tracks whether the current step is a
// waiting manual task, and timestamps completion so subsequent step delays
// are calculated strictly from actual completion time.
export type ActiveCadence = {
  cadenceId: string;
  currentStepIndex: number;
  stepDueAt: string;
  enrolledAt: string;
  waitingForTask?: boolean;
  taskStepId?: string;
  taskDueAt?: string;
  taskCompletedAt?: string;
  stepChannel?: CadenceStepChannel;
  reminderNote?: string;
  whatsappUrl?: string;
  whatsappDraftText?: string;
  channelEligibilityIssue?: 'missing_phone' | 'missing_email';
  approvalRequired?: boolean;
  approvalDraft?: CadenceApprovalDraft;
  preferredReplyChannel?: CadenceReplyChannel;
  lastTransitionReason?: string;
  stateVersion?: number;
  processedEventKeys?: string[];
  status?:
    | 'active'
    | 'waiting_task'
    | 'waiting_approval'
    | 'blocked_personalization'
    | 'blocked_attachment'
    | 'replied'
    | 'completed'
    | 'cancelled';
};

const STEP_CHANNELS: CadenceStepChannel[] = ['email', 'linkedin', 'call', 'whatsapp', 'general', 'decision'];
const MAX_STEPS = 20;
const MAX_WAIT_DAYS = 365;
const MAX_NAME_LENGTH = 200;
const MAX_LABEL_LENGTH = 120;
const MAX_REMINDER_NOTE_LENGTH = 500;

function makeStepId(): string {
  // No Math.random()/Date.now() ban applies here — this runs in normal
  // request handlers, not a Workflow script.
  return `step_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeBranchTarget(raw: unknown): CadenceBranchTarget | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// Returns null for a step with no valid channel — never silently coerces an
// unrecognized channel to a default, matching lib/deals.ts's/lib/checklist.ts's
// own drop-invalid-entries convention.
export function sanitizeCadenceStep(input: any): CadenceStep | null {
  if (!input || typeof input !== 'object') return null;
  const rawChannel =
    input.nodeType === 'decision' && !input.channel ? 'decision' : input.channel;
  const channel = typeof rawChannel === 'string' && (STEP_CHANNELS as string[]).includes(rawChannel)
    ? (rawChannel as CadenceStepChannel)
    : null;
  if (!channel) return null;

  const nodeType: 'action' | 'decision' =
    channel === 'decision' || input.nodeType === 'decision' ? 'decision' : 'action';

  const rawWait = Number(input.waitDaysAfterPrevious);
  const waitDaysAfterPrevious = Number.isFinite(rawWait) && rawWait >= 0
    ? Math.min(Math.round(rawWait), MAX_WAIT_DAYS)
    : 0;

  const label = typeof input.label === 'string' && input.label.trim()
    ? input.label.trim().slice(0, MAX_LABEL_LENGTH)
    : undefined;

  const deliveryMode: CadenceDeliveryMode | undefined =
    input.deliveryMode === 'approval_draft'
      ? 'approval_draft'
      : input.deliveryMode === 'auto_send'
      ? 'auto_send'
      : input.deliveryMode === 'manual_wame'
      ? 'manual_wame'
      : undefined;

  const templateId = typeof input.templateId === 'string' && input.templateId.trim()
    ? input.templateId.trim()
    : undefined;
  const rawVariantTemplateId = typeof input.variantTemplateId === 'string' && input.variantTemplateId.trim()
    ? input.variantTemplateId.trim()
    : undefined;
  const variantTemplateId = rawVariantTemplateId && rawVariantTemplateId !== templateId
    ? rawVariantTemplateId
    : undefined;
  const reminderNote = typeof input.reminderNote === 'string'
    ? input.reminderNote.trim().slice(0, MAX_REMINDER_NOTE_LENGTH)
    : undefined;
  const documentIds = Array.isArray(input.documentIds)
    ? input.documentIds
        .filter((d: unknown) => typeof d === 'string' && d.trim().length > 0)
        .map((d: string) => d.trim())
    : undefined;

  const nextStepId = sanitizeBranchTarget(input.nextStepId);
  const onReplyStepId = sanitizeBranchTarget(input.onReplyStepId);
  const onTimeoutStepId = sanitizeBranchTarget(input.onTimeoutStepId);
  const onMissingChannelStepId = sanitizeBranchTarget(input.onMissingChannelStepId);
  const whatsappTemplateName = typeof input.whatsappTemplateName === 'string' && input.whatsappTemplateName.trim()
    ? input.whatsappTemplateName.trim().slice(0, MAX_LABEL_LENGTH)
    : undefined;
  const whatsappLanguage = typeof input.whatsappLanguage === 'string' && input.whatsappLanguage.trim()
    ? input.whatsappLanguage.trim().slice(0, 20)
    : undefined;

  return {
    id: typeof input.id === 'string' && input.id ? input.id : makeStepId(),
    ...(label ? { label } : {}),
    ...(nodeType === 'decision' ? { nodeType } : {}),
    channel,
    ...(deliveryMode ? { deliveryMode } : {}),
    waitDaysAfterPrevious,
    templateId,
    variantTemplateId,
    reminderNote: reminderNote || undefined,
    documentIds: documentIds && documentIds.length > 0 ? documentIds : undefined,
    ...(nextStepId ? { nextStepId } : {}),
    ...(onReplyStepId ? { onReplyStepId } : {}),
    ...(onTimeoutStepId ? { onTimeoutStepId } : {}),
    ...(onMissingChannelStepId ? { onMissingChannelStepId } : {}),
    ...(whatsappTemplateName ? { whatsappTemplateName } : {}),
    ...(whatsappLanguage ? { whatsappLanguage } : {}),
  };
}

// Invalid entries are dropped, not rejected wholesale — one bad row
// shouldn't block saving the rest, matching lib/deals.ts's sanitizeDeals()
// convention. Capped at MAX_STEPS so a cadence can't grow unbounded.
export function sanitizeCadenceSteps(input: unknown): CadenceStep[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, MAX_STEPS)
    .map((raw) => sanitizeCadenceStep(raw))
    .filter((s): s is CadenceStep => s !== null);
}

export function sanitizeCadence(
  body: CadenceInput,
  brand: string,
  tenantId: string,
  existing?: { id: string; createdAt: string } | null,
  now?: Date
): Cadence {
  const nowIso = (now ?? new Date()).toISOString();
  return {
    id: existing?.id ?? '',
    brand,
    tenantId,
    name: typeof body.name === 'string' ? body.name.trim().slice(0, MAX_NAME_LENGTH) : '',
    steps: sanitizeCadenceSteps(body.steps),
    enabled: body.enabled === true,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
}

// A cadence with no name or no steps is never meaningfully usable — reject
// at save time rather than silently persisting a cadence that can never do
// anything once enrolled (issue #149's own edge case). An `email` step with
// no `templateId` is the same class of problem: it's the one channel this
// app actually auto-sends (see this module's own header comment), so a
// templateId-less email step can never execute once #150 ships — caught
// here rather than persisted as a silently-broken enabled sequence. A
// `linkedin`/`call` step is never auto-sent and legitimately has no
// template (CadenceStep's own doc comment), so neither is required here.
export function validateCadence(
  cadence: Pick<Cadence, 'name' | 'steps'> & { enabled?: boolean }
): string[] {
  const errors: string[] = [];
  if (!cadence.name) errors.push('name is required');
  if (cadence.steps.length === 0) errors.push('at least one step is required');

  const stepIds = new Set(cadence.steps.map((s) => s.id));
  const checkTarget = (
    step: CadenceStep,
    index: number,
    edgeLabel: string,
    target: CadenceBranchTarget | undefined
  ) => {
    if (!target || target === 'stop') return;
    if (target === step.id) {
      errors.push(`step ${index + 1}: ${edgeLabel} cannot point to itself`);
      return;
    }
    if (!stepIds.has(target)) {
      errors.push(`step ${index + 1}: ${edgeLabel} references unknown step "${target}"`);
    }
  };

  cadence.steps.forEach((step, index) => {
    const isDecision = step.channel === 'decision' || step.nodeType === 'decision';
    if (step.channel === 'email' && !step.templateId) {
      errors.push(`step ${index + 1} (email): templateId is required`);
    }
    checkTarget(step, index, 'nextStepId', step.nextStepId);
    checkTarget(step, index, 'onReplyStepId', step.onReplyStepId);
    checkTarget(step, index, 'onTimeoutStepId', step.onTimeoutStepId);
    checkTarget(step, index, 'onMissingChannelStepId', step.onMissingChannelStepId);

    // Backlog #13: An incomplete decision branch cannot be activated (`enabled: true`).
    if (isDecision && cadence.enabled === true) {
      if (!step.onReplyStepId || !step.onTimeoutStepId) {
        errors.push(
          `step ${index + 1} (decision): both reply outcome and timeout fallback must be connected before activating`
        );
      }
    }
  });
  return errors;
}

// Shared due-date math — the enroll API (issue #149) and the cadence-tick
// scheduler (issue #151) both call this rather than each computing it their
// own way, so they can never silently disagree about when a step is due.
export function computeStepDueAt(waitDaysAfterPrevious: number, from: Date): string {
  const dueMs = from.getTime() + waitDaysAfterPrevious * 24 * 60 * 60 * 1000;
  return new Date(dueMs).toISOString();
}

// Builds the ActiveCadence for a fresh enrollment — the first step's own
// waitDaysAfterPrevious is honored (see CadenceStep's own doc comment: no
// special forced-zero behavior), so a cadence deliberately delaying its
// first touch computes a real future stepDueAt, not "now" unconditionally.
export function buildInitialActiveCadence(cadence: Pick<Cadence, 'id' | 'steps'>, now?: Date): ActiveCadence | null {
  const nowDate = now ?? new Date();
  const firstStep = cadence.steps[0];
  if (!firstStep) return null;
  const stepDueAt = computeStepDueAt(firstStep.waitDaysAfterPrevious, nowDate);
  const isImmediateManualStep =
    firstStep.waitDaysAfterPrevious <= 0 &&
    (firstStep.channel === 'call' ||
      firstStep.channel === 'linkedin' ||
      firstStep.channel === 'general' ||
      (firstStep.channel === 'whatsapp' && firstStep.deliveryMode !== 'auto_send'));

  return {
    cadenceId: cadence.id,
    currentStepIndex: 0,
    stepDueAt,
    enrolledAt: nowDate.toISOString(),
    ...(isImmediateManualStep
      ? {
          waitingForTask: true,
          stepChannel: firstStep.channel as ActiveCadence['stepChannel'],
          taskDueAt: stepDueAt,
          ...(firstStep.reminderNote ? { reminderNote: firstStep.reminderNote } : {}),
        }
      : {}),
  };
}

export function resolveStepIndexById(
  cadence: Pick<Cadence, 'steps'>,
  target: CadenceBranchTarget | undefined
): number {
  if (!target || target === 'stop') return -1;
  return cadence.steps.findIndex((s) => s.id === target);
}

function resolveNextStepFromCurrent(
  cadence: Pick<Cadence, 'steps'>,
  currentIndex: number
): { index: number; step: CadenceStep } | null {
  const currentStep = cadence.steps[currentIndex];
  if (currentStep?.nextStepId) {
    if (currentStep.nextStepId === 'stop') return null;
    const targetIdx = resolveStepIndexById(cadence, currentStep.nextStepId);
    if (targetIdx < 0) return null;
    return { index: targetIdx, step: cadence.steps[targetIdx] };
  }
  const nextIndex = currentIndex + 1;
  const nextStep = cadence.steps[nextIndex];
  if (!nextStep) return null;
  return { index: nextIndex, step: nextStep };
}

// Advances to the next step (honoring explicit `nextStepId` graph edge when set,
// otherwise linear `currentStepIndex + 1`), or returns null when the cadence is complete.
export function advanceActiveCadence(
  cadence: Pick<Cadence, 'id' | 'steps'>,
  active: ActiveCadence,
  now?: Date
): ActiveCadence | null {
  const nowDate = now ?? new Date();
  const resolved = resolveNextStepFromCurrent(cadence, active.currentStepIndex);
  if (!resolved) return null;
  return {
    cadenceId: active.cadenceId,
    currentStepIndex: resolved.index,
    stepDueAt: computeStepDueAt(resolved.step.waitDaysAfterPrevious, nowDate),
    enrolledAt: active.enrolledAt,
    waitingForTask: false,
    approvalRequired: false,
    approvalDraft: undefined,
    whatsappUrl: undefined,
    whatsappDraftText: undefined,
    channelEligibilityIssue: undefined,
    taskCompletedAt: active.taskCompletedAt,
    preferredReplyChannel: active.preferredReplyChannel,
    stateVersion: (active.stateVersion ?? 0) + 1,
    processedEventKeys: active.processedEventKeys,
    status: 'active',
  };
}

// Completes a manual task or approval-draft step, stamping completion time and
// computing the subsequent step's due date strictly from actual completion time.
export function completeTaskStep(
  cadence: Pick<Cadence, 'id' | 'steps'>,
  active: ActiveCadence,
  completedAt?: Date
): ActiveCadence | null {
  const compDate = completedAt ?? new Date();
  const resolved = resolveNextStepFromCurrent(cadence, active.currentStepIndex);
  if (!resolved) return null;
  return {
    cadenceId: active.cadenceId,
    currentStepIndex: resolved.index,
    stepDueAt: computeStepDueAt(resolved.step.waitDaysAfterPrevious, compDate),
    enrolledAt: active.enrolledAt,
    waitingForTask: false,
    approvalRequired: false,
    approvalDraft: undefined,
    whatsappUrl: undefined,
    whatsappDraftText: undefined,
    channelEligibilityIssue: undefined,
    taskCompletedAt: compDate.toISOString(),
    preferredReplyChannel: active.preferredReplyChannel,
    stateVersion: (active.stateVersion ?? 0) + 1,
    processedEventKeys: active.processedEventKeys,
    status: 'active',
  };
}

/**
 * Evaluates what happens to an enrolled lead's sequence when a human reply arrives (#360 / backlog #14 & #16).
 * - Checks the current step (and immediately preceding step if currently waiting on a decision/follow-up)
 *   for a non-'stop' `onReplyStepId`.
 * - If configured, cancels the pending cold follow-up and transitions onto that engagement branch,
 *   recording `preferredReplyChannel`.
 * - Otherwise returns `null` (default stop-on-reply behavior).
 */
export function resolveReplyBranchTransition(
  cadence: Pick<Cadence, 'id' | 'steps'>,
  active: ActiveCadence,
  replyChannel: CadenceReplyChannel,
  eventKey?: string,
  now?: Date
): { action: 'branched'; nextActive: ActiveCadence } | { action: 'stopped' } {
  const nowDate = now ?? new Date();
  const currentStep = cadence.steps[active.currentStepIndex];
  const prevStep = active.currentStepIndex > 0 ? cadence.steps[active.currentStepIndex - 1] : undefined;

  const replyTarget =
    currentStep?.onReplyStepId ??
    (currentStep && (currentStep.channel === 'decision' || currentStep.nodeType === 'decision' || !active.waitingForTask)
      ? prevStep?.onReplyStepId
      : undefined);

  if (!replyTarget || replyTarget === 'stop') {
    return { action: 'stopped' };
  }

  const targetIdx = resolveStepIndexById(cadence, replyTarget);
  if (targetIdx < 0) {
    return { action: 'stopped' };
  }

  const targetStep = cadence.steps[targetIdx];
  const nextKeys = eventKey
    ? [...(active.processedEventKeys || []).slice(-19), eventKey]
    : active.processedEventKeys;

  return {
    action: 'branched',
    nextActive: {
      cadenceId: active.cadenceId,
      currentStepIndex: targetIdx,
      stepDueAt: computeStepDueAt(targetStep.waitDaysAfterPrevious, nowDate),
      enrolledAt: active.enrolledAt,
      waitingForTask: false,
      approvalRequired: false,
      approvalDraft: undefined,
      whatsappUrl: undefined,
      whatsappDraftText: undefined,
      channelEligibilityIssue: undefined,
      taskStepId: undefined,
      taskDueAt: undefined,
      preferredReplyChannel: replyChannel,
      lastTransitionReason: `replied_${replyChannel}`,
      stateVersion: (active.stateVersion ?? 0) + 1,
      processedEventKeys: nextKeys,
      status: 'active',
    },
  };
}

/**
 * Evaluates timeout transition on a decision node (or step with `onTimeoutStepId`)
 * when its wait window expires with no human reply (#360 / backlog #14).
 */
export function resolveTimeoutBranchTransition(
  cadence: Pick<Cadence, 'id' | 'steps'>,
  active: ActiveCadence,
  now?: Date
): ActiveCadence | null {
  const nowDate = now ?? new Date();
  const currentStep = cadence.steps[active.currentStepIndex];
  if (!currentStep) return null;

  const timeoutTarget = currentStep.onTimeoutStepId ?? currentStep.nextStepId;
  if (timeoutTarget === 'stop') return null;

  let targetIdx = -1;
  if (timeoutTarget) {
    targetIdx = resolveStepIndexById(cadence, timeoutTarget);
  } else {
    targetIdx = active.currentStepIndex + 1;
  }

  const targetStep = targetIdx >= 0 ? cadence.steps[targetIdx] : undefined;
  if (!targetStep) return null;

  return {
    cadenceId: active.cadenceId,
    currentStepIndex: targetIdx,
    stepDueAt: computeStepDueAt(targetStep.waitDaysAfterPrevious, nowDate),
    enrolledAt: active.enrolledAt,
    waitingForTask: false,
    approvalRequired: false,
    approvalDraft: undefined,
    whatsappUrl: undefined,
    whatsappDraftText: undefined,
    channelEligibilityIssue: undefined,
    preferredReplyChannel: active.preferredReplyChannel,
    lastTransitionReason: 'timeout_no_reply',
    stateVersion: (active.stateVersion ?? 0) + 1,
    processedEventKeys: active.processedEventKeys,
    status: 'active',
  };
}

/**
 * Deterministically assigns Variant 'A' or 'B' using FNV-1a 32-bit hashing on `${leadId}:${stepIndex}` (issue #283).
 * Ensures 50/50 split across leads while keeping the assignment idempotent across cron retries.
 */
export function selectCadenceStepVariant(
  leadId: string,
  stepIndex: number,
  hasVariantB: boolean
): 'A' | 'B' {
  if (!hasVariantB) return 'A';
  const input = `${leadId}:${stepIndex}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 2 === 0 ? 'A' : 'B';
}

export type CadenceOutreachLogForVariant = {
  cadenceId?: string;
  stepIndex?: number;
  cadenceVariant?: 'A' | 'B' | string;
  sendAttempted?: boolean;
  routingAllowed?: boolean;
  bouncedAt?: Date | string | null;
  cancelledAt?: Date | string | null;
  openedAt?: Date | string | null;
  openCount?: number;
  openedMachine?: boolean;
  clickedAt?: Date | string | null;
  clickCount?: number;
  repliedAt?: Date | string | null;
  replyClass?: string | null;
};

/**
 * Aggregates Variant A vs Variant B performance per `(cadenceId, stepIndex)` from outreach logs (issue #283).
 */
export function computeCadenceVariantPerformance(
  logs: CadenceOutreachLogForVariant[]
): CadenceVariantPerformance[] {
  const groups = new Map<
    string,
    {
      cadenceId: string;
      stepIndex: number;
      A: { sent: number; opened: number; clicked: number; replied: number };
      B: { sent: number; opened: number; clicked: number; replied: number };
    }
  >();

  for (const log of logs) {
    if (!log.cadenceId || typeof log.stepIndex !== 'number') continue;
    if (log.sendAttempted === false || log.cancelledAt != null || log.routingAllowed === false) continue;

    const variant: 'A' | 'B' = log.cadenceVariant === 'B' ? 'B' : 'A';
    const key = `${log.cadenceId}:${log.stepIndex}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = {
        cadenceId: log.cadenceId,
        stepIndex: log.stepIndex,
        A: { sent: 0, opened: 0, clicked: 0, replied: 0 },
        B: { sent: 0, opened: 0, clicked: 0, replied: 0 },
      };
      groups.set(key, entry);
    }

    const bucket = entry[variant];
    bucket.sent += 1;

    const isBounced = log.bouncedAt != null;
    if (!isBounced) {
      if ((log.openedAt != null && !log.openedMachine) || ((log.openCount ?? 0) > 0 && !log.openedMachine)) {
        bucket.opened += 1;
      }
      if (log.clickedAt != null || (log.clickCount ?? 0) > 0) {
        bucket.clicked += 1;
      }
      if (log.repliedAt != null && log.replyClass !== 'out_of_office' && log.replyClass !== 'auto_reply') {
        bucket.replied += 1;
      }
    }
  }

  const results: CadenceVariantPerformance[] = [];
  for (const entry of groups.values()) {
    const rate = (num: number, den: number) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : 0);
    const variantA = {
      ...entry.A,
      openRate: rate(entry.A.opened, entry.A.sent),
      clickRate: rate(entry.A.clicked, entry.A.sent),
      replyRate: rate(entry.A.replied, entry.A.sent),
    };
    const variantB = {
      ...entry.B,
      openRate: rate(entry.B.opened, entry.B.sent),
      clickRate: rate(entry.B.clicked, entry.B.sent),
      replyRate: rate(entry.B.replied, entry.B.sent),
    };

    const replyDiff = Number((variantB.replyRate - variantA.replyRate).toFixed(1));
    let winningVariant: 'A' | 'B' | 'tie' = 'tie';
    if (variantA.sent > 0 && variantB.sent > 0) {
      if (variantB.replyRate > variantA.replyRate) winningVariant = 'B';
      else if (variantA.replyRate > variantB.replyRate) winningVariant = 'A';
      else if (variantB.openRate > variantA.openRate) winningVariant = 'B';
      else if (variantA.openRate > variantB.openRate) winningVariant = 'A';
    }

    results.push({
      cadenceId: entry.cadenceId,
      stepIndex: entry.stepIndex,
      variantA,
      variantB,
      winningVariant,
      replyLiftPts: replyDiff,
    });
  }

  return results;
}

