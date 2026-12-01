import { ObjectId, type Db } from 'mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { deleteCalendarTaskReminder } from './gcal-sync';
import { syncLeadWithPipedrive } from './pipedrive-sync';
import {
  resolveReplyBranchTransition,
  type ActiveCadence,
  type CadenceReplyChannel,
  type CadenceStep,
} from './cadences';

export type SequenceReplyOutcome = {
  applied: boolean;
  duplicateEvent?: boolean;
  action: 'branched' | 'stopped' | 'channel_recorded_only' | 'noop';
  preferredReplyChannel: CadenceReplyChannel;
  nextActiveCadence?: ActiveCadence | null;
};

/**
 * Atomically applies an inbound human reply (email, WhatsApp, LinkedIn, or call)
 * to a lead's sequence enrollment and preferred reply channel (#360 / backlog #14 & #16).
 *
 * Guarantees:
 * 1. Replay / concurrency safety: `processedReplyEventKeys` + optimistic step-index CAS
 *    ensures replayed webhooks or concurrent sync runs advance the lead at most once.
 * 2. Branching vs Stop-on-Reply: if the active step (or preceding cold step) defines a
 *    non-'stop' `onReplyStepId`, cancels the pending cold follow-up and transitions onto
 *    the engagement branch; otherwise stops the sequence cleanly (`activeCadence: null`).
 * 3. Reply-channel continuation: always updates `preferredReplyChannel` on the lead
 *    (e.g. 'whatsapp' on a WhatsApp reply, returning to 'email' on a subsequent email reply)
 *    and clears any superseded pending channel draft so two channels never fire in parallel.
 */
export async function applyInboundReplyToLeadSequence(
  db: Db,
  params: {
    brand: string;
    tenantId: string;
    leadId: string;
    replyChannel: CadenceReplyChannel;
    eventKey: string;
    now?: Date;
  }
): Promise<SequenceReplyOutcome> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const config = await getBrandConfig(params.brand as any);
  if (!config) {
    return {
      applied: false,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
    };
  }

  let leadObjId: ObjectId;
  try {
    leadObjId = new ObjectId(params.leadId.trim());
  } catch {
    return {
      applied: false,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
    };
  }

  const col = db.collection(config.dbCollection);
  const existingLead = await col.findOne({ _id: leadObjId });
  if (!existingLead) {
    return {
      applied: false,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
    };
  }

  const seenLeadEvents: string[] = Array.isArray(existingLead.processedReplyEventKeys)
    ? existingLead.processedReplyEventKeys
    : [];
  if (params.eventKey && seenLeadEvents.includes(params.eventKey)) {
    return {
      applied: false,
      duplicateEvent: true,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
      nextActiveCadence: existingLead.activeCadence ?? null,
    };
  }

  const nextLeadEvents = params.eventKey
    ? [...seenLeadEvents.slice(-29), params.eventKey]
    : seenLeadEvents;

  const active = existingLead.activeCadence as ActiveCadence | null | undefined;
  if (!active) {
    // Even if no cadence is currently running, record preferredReplyChannel so subsequent
    // follow-ups continue on the channel where the contact replied (#16).
    const res = await col.updateOne(
      {
        _id: leadObjId,
        ...(params.eventKey ? { processedReplyEventKeys: { $ne: params.eventKey } } : {}),
      },
      {
        $set: {
          preferredReplyChannel: params.replyChannel,
          lastReplyAt: nowIso,
          processedReplyEventKeys: nextLeadEvents,
          updatedAt: now,
        },
      }
    );
    const matched = (res?.matchedCount ?? res?.modifiedCount ?? 0) > 0;
    if (!matched) {
      return {
        applied: false,
        duplicateEvent: true,
        action: 'noop',
        preferredReplyChannel: params.replyChannel,
      };
    }
    return {
      applied: true,
      action: 'channel_recorded_only',
      preferredReplyChannel: params.replyChannel,
      nextActiveCadence: null,
    };
  }

  if (params.eventKey && (active.processedEventKeys || []).includes(params.eventKey)) {
    return {
      applied: false,
      duplicateEvent: true,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
      nextActiveCadence: active,
    };
  }

  // Delete any pending calendar reminder from the superseded cold step
  if (active.taskStepId) {
    await deleteCalendarTaskReminder(db, {
      brand: params.brand,
      tenantId: params.tenantId,
      taskId: active.taskStepId,
    }).catch(() => {});
  }

  let cadenceSteps: CadenceStep[] = [];
  try {
    const cadenceDoc = await db
      .collection('cadences')
      .findOne({ _id: new ObjectId(active.cadenceId) });
    if (Array.isArray(cadenceDoc?.steps)) {
      cadenceSteps = cadenceDoc.steps;
    }
  } catch {
    cadenceSteps = [];
  }

  const transition =
    cadenceSteps.length > 0
      ? resolveReplyBranchTransition(
          { id: active.cadenceId, steps: cadenceSteps },
          active,
          params.replyChannel,
          params.eventKey,
          now
        )
      : { action: 'stopped' as const };

  // Optimistic CAS filter: matches only if activeCadence is still at the exact
  // currentStepIndex & stateVersion and has not yet processed eventKey.
  const casFilter: Record<string, any> = {
    _id: leadObjId,
    'activeCadence.cadenceId': active.cadenceId,
    'activeCadence.currentStepIndex': active.currentStepIndex,
    ...(typeof active.stateVersion === 'number'
      ? { 'activeCadence.stateVersion': active.stateVersion }
      : {}),
    ...(params.eventKey ? { processedReplyEventKeys: { $ne: params.eventKey } } : {}),
  };

  if (transition.action === 'branched') {
    const updRes = await col.updateOne(casFilter, {
      $set: {
        activeCadence: transition.nextActive,
        preferredReplyChannel: params.replyChannel,
        lastReplyAt: nowIso,
        processedReplyEventKeys: nextLeadEvents,
        nextActionDueAt: null,
        nextActionNote: `Branched on ${params.replyChannel} reply`,
        updatedAt: now,
      },
    });
    const matched = (updRes?.matchedCount ?? updRes?.modifiedCount ?? 0) > 0;
    if (!matched) {
      return {
        applied: false,
        duplicateEvent: true,
        action: 'noop',
        preferredReplyChannel: params.replyChannel,
      };
    }
    await syncLeadWithPipedrive(db, {
      brand: params.brand,
      tenantId: params.tenantId,
      leadId: params.leadId,
      activityEvent: {
        eventKey: `reply:${params.eventKey}`,
        subject: `Customer replied via ${params.replyChannel}`,
        activityType: params.replyChannel === 'call' ? 'call' : params.replyChannel === 'email' ? 'email' : 'task',
        dueDate: nowIso,
        done: true,
      },
      now,
    }).catch(() => {});

    return {
      applied: true,
      action: 'branched',
      preferredReplyChannel: params.replyChannel,
      nextActiveCadence: transition.nextActive,
    };
  }

  const channelLabel =
    params.replyChannel === 'email'
      ? 'Gmail'
      : params.replyChannel === 'whatsapp'
      ? 'WhatsApp'
      : params.replyChannel;

  const stopRes = await col.updateOne(casFilter, {
    $set: {
      activeCadence: null,
      preferredReplyChannel: params.replyChannel,
      lastReplyAt: nowIso,
      processedReplyEventKeys: nextLeadEvents,
      nextActionDueAt: null,
      nextActionNote: `Sequence stopped: contact replied via ${channelLabel}`,
      updatedAt: now,
    },
  });

  const stoppedMatched = (stopRes?.matchedCount ?? stopRes?.modifiedCount ?? 0) > 0;
  if (!stoppedMatched) {
    return {
      applied: false,
      duplicateEvent: true,
      action: 'noop',
      preferredReplyChannel: params.replyChannel,
    };
  }

  await syncLeadWithPipedrive(db, {
    brand: params.brand,
    tenantId: params.tenantId,
    leadId: params.leadId,
    activityEvent: {
      eventKey: `reply:${params.eventKey}`,
      subject: `Customer replied via ${channelLabel}`,
      activityType: params.replyChannel === 'call' ? 'call' : params.replyChannel === 'email' ? 'email' : 'task',
      dueDate: nowIso,
      done: true,
    },
    now,
  }).catch(() => {});

  return {
    applied: true,
    action: 'stopped',
    preferredReplyChannel: params.replyChannel,
    nextActiveCadence: null,
  };
}
