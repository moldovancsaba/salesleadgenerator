import { ObjectId, type Db } from 'mongodb';
import { getBrandConfig, type Brand } from '@/app/lib/brand';
import { tenantFilter } from './tenant';
import { contactKey, normalizeContact } from './contacts';
import {
  parseTodayWindow,
  computeOverdueDays,
  type TodayCadenceTask,
  type TodayFollowUp,
  type TodayDealAttention,
  type TodayInboxSummary,
  type TodayUnreadThread,
  type TodayAsanaSummary,
  type TodayViewData,
} from './today';
import { fetchUserAssignedAsanaTasks } from './asana-tasks';
import { listInboxThreads } from '@/app/lib/inbox-store';
import { isLeadMailFilterEnabled } from '@/app/lib/lead-mail-filter-store';
import { getGmailSyncHealth } from '@/app/lib/gmail-sync-store';
import { listActiveUserConnections } from '@/app/lib/integration-store';
import { resolveLinkedUserIdentities } from './sso-access';

export type TodayQueryOptions = {
  timezone?: string;
  scope?: 'mine' | 'all';
  userId?: string;
  userEmail?: string;
  limit?: number;
  now?: Date;
  tenantId?: string;
};

function isManualCadenceStep(step: any): boolean {
  if (!step || typeof step !== 'object') return false;
  if (step.deliveryMode === 'approval_draft' || step.approvalRequired) return true;
  if (step.channel === 'call' || step.channel === 'linkedin' || step.channel === 'general') return true;
  if (step.channel === 'whatsapp' && step.deliveryMode !== 'auto_send') return true;
  return false;
}

/**
 * Aggregates the 5 Today CRM execution buckets + personal Inbox & Asana summaries (issue 389):
 * 1. cadenceTasks: Sequence manual/approval steps (waitingForTask: true OR due manual steps) hydrated with cadenceName/totalSteps
 * 2. overdueFollowUps: Scheduled reminders before today's window
 * 3. dueTodayFollowUps: Scheduled reminders within today's window
 * 4. dealsNeedingAttention: Active deals[] OR active Kanban pipeline opportunities (QUALIFIED/ENGAGED/PROPOSAL/custom) past close date or stale 7+ days without future follow-up
 * 5. inboundQueue: Inbound form, Landing Page (landing_*), and LinkedIn capture leads awaiting review
 */
export async function getTodayViewData(
  db: Db,
  brand: Brand,
  options: TodayQueryOptions = {}
): Promise<TodayViewData> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const window = parseTodayWindow(options.timezone, now);
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const scope: 'mine' | 'all' = options.scope === 'all' ? 'all' : 'mine';

  const config = await getBrandConfig(brand);
  if (!config) {
    throw new Error(`Invalid brand configuration for: ${brand}`);
  }

  const col = db.collection(config.dbCollection);
  const tenantClause = tenantFilter(options.tenantId || 'default');

  // Resolve all linked SSO userIds and emails so My Queue matches leads assigned to any linked identity/alias
  const ownerUserIds = new Set<string>();
  const ownerEmails = new Set<string>();
  if (options.userId) ownerUserIds.add(options.userId);
  if (options.userEmail) ownerEmails.add(options.userEmail.trim().toLowerCase());

  if (scope === 'mine' && options.userId) {
    const linked = await resolveLinkedUserIdentities(db, options.userId).catch(() => ({
      userIds: [options.userId!],
      emails: [] as string[],
    }));
    for (const id of linked.userIds) {
      if (id) ownerUserIds.add(id);
    }
    for (const em of linked.emails) {
      if (em) ownerEmails.add(em.trim().toLowerCase());
    }
  }

  // Compose tenantFilter and ownership filter with $and so neither overwrites the other's top-level $or (issue 389)
  const andClauses: Record<string, any>[] = [tenantClause];
  if (scope === 'mine' && (ownerUserIds.size > 0 || ownerEmails.size > 0)) {
    const idList = Array.from(ownerUserIds);
    const emailList = Array.from(ownerEmails);
    andClauses.push({
      $or: [
        ...(idList.length > 0 ? [{ assignedTo: { $in: idList } }] : []),
        ...(emailList.length > 0 ? [{ assignedTo: { $in: emailList } }, { assignedToEmail: { $in: emailList } }] : []),
        { assignedTo: null },
        { assignedTo: '' },
        { assignedTo: { $exists: false } },
      ],
    });
  }

  const withBaseFilter = (extra: Record<string, any>): Record<string, any> => ({
    $and: [...andClauses, extra],
  });

  // 0. Inbound & Landing Page / Extension Captures Review Queue (queried first to avoid double-counting auto-notes)
  const inboundFilter = withBaseFilter({
    kanbanColumn: { $in: ['DISCOVERED', 'QUALIFIED', 'ENGAGED'] },
    inboundReviewedAt: { $in: [null, undefined] },
    $or: [
      { source: { $in: ['inbound', 'LINKEDIN_EXTENSION'] } },
      { source: { $regex: '^landing_', $options: 'i' } },
      { 'submissionHistory.0': { $exists: true } },
    ],
  });
  const rawInboundDocs = await col
    .find(inboundFilter)
    .sort({ createdAt: -1 })
    .limit(limit * 2)
    .toArray();

  // Keep DISCOVERED captures and non-DISCOVERED captures that still carry their untriaged initial follow-up
  const inboundDocs = rawInboundDocs
    .filter((doc) => {
      if (doc.kanbanColumn === 'DISCOVERED') return true;
      // Consent-promoted ENGAGED/QUALIFIED form submissions remain in Inbound Queue until action-done clears nextActionDueAt
      return Boolean(doc.nextActionDueAt);
    })
    .slice(0, limit);

  const inboundAutoNoteLeadIds = new Set<string>();
  const inboundQueue = inboundDocs.map((doc) => {
    const leadId = doc._id.toString();
    if (
      typeof doc.nextActionNote === 'string' &&
      doc.nextActionNote.startsWith('Respond to lead inquiry')
    ) {
      inboundAutoNoteLeadIds.add(leadId);
    }
    const primaryContact = Array.isArray(doc.contacts) && doc.contacts[0] ? doc.contacts[0] : null;
    return {
      leadId,
      entityName: doc.name || doc.entity_name || 'Unnamed Prospect',
      source: doc.source || 'inbound',
      ...(doc.campaign ? { campaign: String(doc.campaign) } : {}),
      ...(doc.kanbanColumn ? { kanbanColumn: String(doc.kanbanColumn) } : {}),
      contactName: primaryContact?.name,
      contactTitle: primaryContact?.title,
      contactEmail: primaryContact?.email,
      contactPhone: primaryContact?.phone,
      linkedinUrl: primaryContact?.linkedin || doc.linkedin_url,
      buyingRole: primaryContact?.buyingRole,
      createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : nowIso,
      notes: doc.notes,
    };
  });

  // 1. Cadence manual & approval tasks (waitingForTask: true OR due manual steps not yet materialized by cron)
  const cadenceFilter = withBaseFilter({
    kanbanColumn: { $nin: ['WON', 'LOST', 'DECLINED'] },
    $or: [
      { 'activeCadence.waitingForTask': true },
      { 'activeCadence.stepDueAt': { $lte: nowIso } },
    ],
  });
  const candidateCadenceDocs = await col
    .find(cadenceFilter)
    .sort({ 'activeCadence.taskDueAt': 1, 'activeCadence.stepDueAt': 1, updatedAt: -1 })
    .limit(limit * 2)
    .toArray();

  // Hydrate sequence names, step counts, and unmaterialized manual steps from cadences collection
  const cadenceObjectIds: ObjectId[] = [];
  for (const d of candidateCadenceDocs) {
    const rawId = d.activeCadence?.cadenceId;
    if (typeof rawId === 'string' && ObjectId.isValid(rawId)) {
      cadenceObjectIds.push(new ObjectId(rawId));
    }
  }
  const cadenceTemplates =
    cadenceObjectIds.length > 0 && typeof db.collection('cadences')?.find === 'function'
      ? await db
          .collection('cadences')
          .find({ _id: { $in: cadenceObjectIds } }, { projection: { name: 1, steps: 1 } })
          .toArray()
          .catch(() => [])
      : [];
  const cadenceMap = new Map<string, { name?: string; steps: any[] }>();
  for (const ct of cadenceTemplates) {
    cadenceMap.set(ct._id.toString(), {
      name: typeof ct.name === 'string' ? ct.name : undefined,
      steps: Array.isArray(ct.steps) ? ct.steps : [],
    });
  }

  const cadenceTasks: TodayCadenceTask[] = [];
  const activeCadenceTaskLeadIds = new Set<string>();
  for (const doc of candidateCadenceDocs) {
    if (cadenceTasks.length >= limit) break;
    const active = doc.activeCadence;
    if (!active) continue;
    const tmpl = typeof active.cadenceId === 'string' ? cadenceMap.get(active.cadenceId) : undefined;
    const currentStep = tmpl?.steps?.[active.currentStepIndex ?? 0];
    const isMaterialized = Boolean(active.waitingForTask);
    const isDueManual = !isMaterialized && isManualCadenceStep(currentStep);
    if (!isMaterialized && !isDueManual) continue;

    const leadId = doc._id.toString();
    activeCadenceTaskLeadIds.add(leadId);
    const firstContact = Array.isArray(doc.contacts) && doc.contacts[0] ? doc.contacts[0] : null;
    const approvalRequired = Boolean(active.approvalRequired || currentStep?.deliveryMode === 'approval_draft');
    const resolvedChannel =
      active.stepChannel ||
      currentStep?.channel ||
      (approvalRequired ? 'email' : 'general');

    cadenceTasks.push({
      leadId,
      entityName: doc.entity_name || 'Unnamed Lead',
      contactName: firstContact?.name,
      contactEmail: firstContact?.email,
      contactPhone: firstContact?.phone || doc.companyPhone,
      contactKey: firstContact ? contactKey(normalizeContact(firstContact)) : undefined,
      channel: resolvedChannel,
      reminderNote: active.reminderNote || currentStep?.reminderNote || doc.nextActionNote,
      whatsappUrl: active.whatsappUrl,
      whatsappDraftText: active.whatsappDraftText,
      channelEligibilityIssue: active.channelEligibilityIssue,
      approvalRequired,
      approvalDraft: active.approvalDraft,
      preferredReplyChannel: active.preferredReplyChannel || doc.preferredReplyChannel,
      taskDueAt: active.taskDueAt || active.stepDueAt || window.dayStart.toISOString(),
      stepIndex: (active.currentStepIndex ?? 0) + 1,
      totalSteps: active.totalSteps ?? (tmpl?.steps?.length || undefined),
      cadenceName: active.cadenceName || tmpl?.name,
      assignedTo: doc.assignedToDisplay || doc.assignedToEmail || doc.assignedTo,
    });
  }

  // 2. Overdue follow-up reminders (excluding active cadence tasks and untriaged inbound auto-notes)
  const overdueFilter = withBaseFilter({
    kanbanColumn: { $nin: ['WON', 'LOST', 'DECLINED'] },
    nextActionDueAt: { $ne: null, $lt: window.dayStart.toISOString() },
    'activeCadence.waitingForTask': { $ne: true },
  });
  const overdueDocs = await col
    .find(overdueFilter)
    .sort({ nextActionDueAt: 1 })
    .limit(limit * 2)
    .toArray();

  const overdueFollowUps: TodayFollowUp[] = overdueDocs
    .filter((doc) => {
      const id = doc._id.toString();
      return !activeCadenceTaskLeadIds.has(id) && !inboundAutoNoteLeadIds.has(id);
    })
    .slice(0, limit)
    .map((doc) => {
      const firstContact = Array.isArray(doc.contacts) && doc.contacts[0] ? doc.contacts[0] : null;
      return {
        leadId: doc._id.toString(),
        entityName: doc.entity_name || 'Unnamed Lead',
        contactName: firstContact?.name,
        contactEmail: firstContact?.email,
        contactKey: firstContact ? contactKey(normalizeContact(firstContact)) : undefined,
        nextActionNote: doc.nextActionNote,
        nextActionDueAt: doc.nextActionDueAt,
        overdueDays: computeOverdueDays(doc.nextActionDueAt, now),
        assignedTo: doc.assignedToDisplay || doc.assignedToEmail || doc.assignedTo,
      };
    });

  // 3. Due today follow-up reminders (excluding active cadence tasks and untriaged inbound auto-notes)
  const dueTodayFilter = withBaseFilter({
    kanbanColumn: { $nin: ['WON', 'LOST', 'DECLINED'] },
    nextActionDueAt: {
      $gte: window.dayStart.toISOString(),
      $lt: window.dayEnd.toISOString(),
    },
    'activeCadence.waitingForTask': { $ne: true },
  });
  const dueTodayDocs = await col
    .find(dueTodayFilter)
    .sort({ nextActionDueAt: 1 })
    .limit(limit * 2)
    .toArray();

  const dueTodayFollowUps: TodayFollowUp[] = dueTodayDocs
    .filter((doc) => {
      const id = doc._id.toString();
      return !activeCadenceTaskLeadIds.has(id) && !inboundAutoNoteLeadIds.has(id);
    })
    .slice(0, limit)
    .map((doc) => {
      const firstContact = Array.isArray(doc.contacts) && doc.contacts[0] ? doc.contacts[0] : null;
      return {
        leadId: doc._id.toString(),
        entityName: doc.entity_name || 'Unnamed Lead',
        contactName: firstContact?.name,
        contactEmail: firstContact?.email,
        contactKey: firstContact ? contactKey(normalizeContact(firstContact)) : undefined,
        nextActionNote: doc.nextActionNote,
        nextActionDueAt: doc.nextActionDueAt,
        overdueDays: 0,
        assignedTo: doc.assignedToDisplay || doc.assignedToEmail || doc.assignedTo,
      };
    });

  // 4. Deals & active Kanban pipeline opportunities needing attention (past close date or inactive 7+ days)
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const dealsFilter = withBaseFilter({
    kanbanColumn: { $nin: ['WON', 'LOST', 'DECLINED'] },
    $or: [
      { deals: { $exists: true, $not: { $size: 0 } } },
      {
        kanbanColumn: {
          $exists: true,
          $nin: ['DISCOVERED', 'BACKLOG', 'WON', 'LOST', 'DECLINED', null, ''],
        },
      },
    ],
  });
  const dealLeadDocs = await col
    .find(dealsFilter)
    .sort({ updatedAt: 1 })
    .limit(limit * 4)
    .toArray();

  // Check recent 7-day sales activity (outreach_logs + activityLog) so background research-agent
  // PUT /api/leads/[id] writes (which stamp updatedAt alongside lastResearchedAt) never mask a
  // deal that has had zero human sales touches in 7+ days (issue 390).
  const candidateLeadIds = dealLeadDocs.map((d) => d._id.toString());
  const recentTouchedLeadIds = new Set<string>();
  if (candidateLeadIds.length > 0) {
    const [recentOutreach, recentActivity] = await Promise.all([
      typeof db.collection('outreach_logs')?.find === 'function'
        ? db
            .collection('outreach_logs')
            .find(
              {
                brand,
                leadId: { $in: candidateLeadIds },
                createdAt: { $gte: sevenDaysAgo },
              },
              { projection: { leadId: 1 } }
            )
            .toArray()
            .catch(() => [])
        : Promise.resolve([]),
      typeof db.collection('activityLog')?.find === 'function'
        ? db
            .collection('activityLog')
            .find(
              {
                brand,
                leadId: { $in: candidateLeadIds },
                createdAt: { $gte: sevenDaysAgo },
              },
              { projection: { leadId: 1 } }
            )
            .toArray()
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    for (const row of [...recentOutreach, ...recentActivity]) {
      if (row?.leadId) recentTouchedLeadIds.add(String(row.leadId));
    }
  }

  const resolveEffectiveSalesTouch = (doc: Record<string, any>): Date | null => {
    const updatedAtMs = doc.updatedAt ? new Date(doc.updatedAt).getTime() : Number.NaN;
    const researchedAtMs = doc.lastResearchedAt ? new Date(doc.lastResearchedAt).getTime() : Number.NaN;
    const updatedWasAutomatedEnrichment =
      !Number.isNaN(updatedAtMs) &&
      !Number.isNaN(researchedAtMs) &&
      Math.abs(updatedAtMs - researchedAtMs) <= 120_000;

    const candidates = [
      doc.lastSalesTouchAt,
      doc.manualLaneOverrideAt,
      doc.assignedAt,
      doc.lastReplyAt,
      ...(!updatedWasAutomatedEnrichment ? [doc.updatedAt] : []),
      doc.createdAt,
    ];
    let latestMs = Number.NaN;
    for (const raw of candidates) {
      if (!raw) continue;
      const ms = new Date(raw).getTime();
      if (!Number.isNaN(ms) && (Number.isNaN(latestMs) || ms > latestMs)) {
        latestMs = ms;
      }
    }
    return Number.isNaN(latestMs) ? null : new Date(latestMs);
  };

  const dealsNeedingAttention: TodayDealAttention[] = [];
  for (const doc of dealLeadDocs) {
    const docIdStr = doc._id.toString();
    const hasFutureScheduledAction =
      typeof doc.nextActionDueAt === 'string' &&
      !Number.isNaN(new Date(doc.nextActionDueAt).getTime()) &&
      new Date(doc.nextActionDueAt) >= window.dayStart;

    if (Array.isArray(doc.deals) && doc.deals.length > 0) {
      for (const deal of doc.deals) {
        if (
          deal.stageId === 'won' ||
          deal.stageId === 'lost' ||
          deal.stageId === 'WON' ||
          deal.stageId === 'LOST'
        ) {
          continue;
        }
        let reason: 'past_close_date' | 'stale_stage' | null = null;
        let daysOverdueOrInactive = 0;

        if (deal.expectedCloseDate) {
          const closeDate = new Date(deal.expectedCloseDate);
          if (!Number.isNaN(closeDate.getTime()) && closeDate < window.dayStart) {
            reason = 'past_close_date';
            daysOverdueOrInactive = computeOverdueDays(deal.expectedCloseDate, now);
          }
        }

        if (!reason && !hasFutureScheduledAction && !recentTouchedLeadIds.has(docIdStr)) {
          const lastUpdatedStr = deal.updatedAt || resolveEffectiveSalesTouch(doc)?.toISOString();
          if (lastUpdatedStr) {
            const lastUpdated = new Date(lastUpdatedStr);
            if (!Number.isNaN(lastUpdated.getTime()) && lastUpdated < sevenDaysAgo) {
              reason = 'stale_stage';
              daysOverdueOrInactive = computeOverdueDays(
                lastUpdated instanceof Date ? lastUpdated.toISOString() : String(lastUpdatedStr),
                now
              );
            }
          }
        }

        if (reason) {
          dealsNeedingAttention.push({
            leadId: docIdStr,
            dealId: deal.id,
            entityName: doc.entity_name || 'Unnamed Lead',
            dealTitle: deal.label || `Deal ${String(deal.id).slice(0, 8)}`,
            dealValue: deal.value,
            dealCurrency: deal.currency || config.currency,
            pipelineStage: deal.stageId || doc.kanbanColumn,
            expectedCloseDate: deal.expectedCloseDate,
            daysOverdueOrInactive,
            reason,
          });
        }
      }
      continue;
    }

    // Active Kanban pipeline stage opportunity (QUALIFIED, ENGAGED, PROPOSAL, or custom active stage)
    // without an active sequence, scheduled follow-up, or recent 7-day sales touch
    if (doc.activeCadence || doc.nextActionDueAt || recentTouchedLeadIds.has(docIdStr)) continue;

    const effectiveLastTouch = resolveEffectiveSalesTouch(doc);
    let isStale = false;
    let inactiveDays = 7;
    if (effectiveLastTouch) {
      if (effectiveLastTouch < sevenDaysAgo) {
        isStale = true;
        inactiveDays = computeOverdueDays(effectiveLastTouch.toISOString(), now);
      }
    } else {
      isStale = true;
      inactiveDays = 14;
    }

    if (isStale) {
      const estValue =
        typeof doc.ticketSizeEstimate?.expected === 'number'
          ? doc.ticketSizeEstimate.expected
          : typeof doc.estimated_annual_revenue_usd === 'number' && doc.estimated_annual_revenue_usd > 0
          ? doc.estimated_annual_revenue_usd
          : undefined;
      const estCurrency = doc.ticketSizeEstimate?.currency || config.currency;

      dealsNeedingAttention.push({
        leadId: docIdStr,
        entityName: doc.entity_name || 'Unnamed Lead',
        dealTitle: doc.entity_name || 'Pipeline Opportunity',
        ...(estValue !== undefined ? { dealValue: estValue } : {}),
        ...(estCurrency ? { dealCurrency: estCurrency } : {}),
        pipelineStage: doc.kanbanColumn,
        daysOverdueOrInactive: inactiveDays,
        reason: 'stale_stage',
      });
    }
  }

  // Sort: past close date first, then highest days overdue / inactive
  dealsNeedingAttention.sort((a, b) => {
    if (a.reason !== b.reason) {
      return a.reason === 'past_close_date' ? -1 : 1;
    }
    return b.daysOverdueOrInactive - a.daysOverdueOrInactive;
  });

  const limitedDeals = dealsNeedingAttention.slice(0, limit);

  // 6. Personal Unread Inbox Summary: exact same connected mailbox scope as /inbox/[brand]?stream=inbox&unread=true
  let inboxSummary: TodayInboxSummary | undefined;
  if (options.userId || options.userEmail) {
    try {
      const tenant = options.tenantId || 'default';
      const leadMailOnly = await isLeadMailFilterEnabled(db, brand, tenant);
      const [inboxList, syncHealth, activeUserConns] = await Promise.all([
        listInboxThreads(db, brand, tenant, {
          stream: 'inbox',
          unreadOnly: true,
          userId: options.userId,
          userEmail: options.userEmail,
          limit: 25,
          leadMailOnly,
        }),
        getGmailSyncHealth(db, brand, tenant, {
          userId: options.userId,
          userEmail: options.userEmail,
        }),
        options.userId
          ? listActiveUserConnections(db, options.userId).catch(() => [])
          : Promise.resolve([]),
      ]);
      const hasGmail = activeUserConns.some((c) => c.provider === 'gmail');
      const hasOutlook = activeUserConns.some((c) => c.provider === 'outlook');
      const providerLabel =
        hasGmail && hasOutlook
          ? 'Gmail & Outlook'
          : hasOutlook
          ? 'Outlook Inbox'
          : 'Gmail Inbox';

      const rawUnreadThreads = Array.isArray(inboxList.threads) ? inboxList.threads : [];
      const sortedUnreadThreads = [...rawUnreadThreads].sort((a, b) => {
        const aCrm = Boolean(a.isCrmLead || a.hasLead || a.leadId) ? 1 : 0;
        const bCrm = Boolean(b.isCrmLead || b.hasLead || b.leadId) ? 1 : 0;
        if (aCrm !== bCrm) return bCrm - aCrm;
        return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
      });

      const unreadThreads: TodayUnreadThread[] = sortedUnreadThreads.slice(0, 12).map((t) => {
        const isCrmLead = Boolean(t.isCrmLead || t.hasLead || t.leadId);
        return {
          threadId: t.id,
          ...(t.leadId ? { leadId: t.leadId } : {}),
          ...(t.leadName ? { leadName: t.leadName } : {}),
          ...(t.leadStage ? { leadStage: t.leadStage } : {}),
          senderName: t.contactName || t.senderDisplayName || t.contactEmail || t.senderEmail || 'Sender',
          ...(t.contactEmail || t.senderEmail ? { senderEmail: t.contactEmail || t.senderEmail } : {}),
          subject: t.subject || '(No subject)',
          snippet: t.snippet || '',
          lastMessageAt: t.lastMessageAt,
          isCrmLead,
        };
      });
      const unreadCrmConversations = rawUnreadThreads.filter((t) =>
        Boolean(t.isCrmLead || t.hasLead || t.leadId)
      ).length;

      inboxSummary = {
        unreadConversations: inboxList.unreadInboxCount ?? inboxList.total,
        unreadCrmConversations,
        totalInboxConversations: inboxList.counts.inbox,
        unit: 'conversations',
        scopeLabel: 'connected_gmail_inbox',
        providerLabel,
        syncState: syncHealth.state,
        connectedEmail: syncHealth.connectedEmail,
        lastSuccessAt: syncHealth.lastSuccessAt,
        lastPolledAt: syncHealth.lastPolledAt,
        lastError: syncHealth.lastError,
        isStale: syncHealth.isStale,
        unreadThreads,
      };
    } catch {
      // Non-fatal: Today queue still renders if inbox summary lookup fails
    }
  }

  // 7. Personal Assigned Asana Tasks (read-only v1)
  let asanaSummary: TodayAsanaSummary | undefined;
  if (options.userId) {
    try {
      asanaSummary = await fetchUserAssignedAsanaTasks(db, options.userId, {
        todayDateStr: window.dateStr,
        now,
        limit,
      });
    } catch {
      asanaSummary = {
        state: 'disconnected',
        oauthConfigured: false,
        tasks: [],
      };
    }
  }
  const asanaTasksCount = asanaSummary?.tasks?.length ?? 0;

  return {
    date: window.dateStr,
    timezone: window.timezone,
    scope,
    counts: {
      total:
        cadenceTasks.length +
        overdueFollowUps.length +
        dueTodayFollowUps.length +
        limitedDeals.length +
        inboundQueue.length,
      cadenceTasks: cadenceTasks.length,
      overdueFollowUps: overdueFollowUps.length,
      dueTodayFollowUps: dueTodayFollowUps.length,
      dealsNeedingAttention: limitedDeals.length,
      inboundQueue: inboundQueue.length,
      asanaTasks: asanaTasksCount,
    },
    ...(inboxSummary ? { inboxSummary } : {}),
    ...(asanaSummary ? { asanaSummary } : {}),
    cadenceTasks,
    overdueFollowUps,
    dueTodayFollowUps,
    dealsNeedingAttention: limitedDeals,
    inboundQueue,
  };
}
