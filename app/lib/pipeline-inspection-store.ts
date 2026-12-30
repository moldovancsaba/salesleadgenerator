import { ObjectId, type Db } from 'mongodb';
import {
  BUCKET_LABELS,
  INSPECTION_MOVEMENTS_LIMIT,
  combineInspectionReports,
  computePipelineInspection,
  type InspectionLeadInput,
  type InspectionLeadRow,
  type InspectionMovementBucket,
  type InspectionOutcomeLog,
  type InspectionWindowDays,
  type PipelineInspectionReport,
} from '../../lib/pipeline-inspection';
import { DEFAULT_STALE_THRESHOLDS } from '../../lib/stale-deal';
import { tenantFilter } from '../../lib/tenant';

const DAY_MS = 86_400_000;

/**
 * Deal movement for one client (issue #427). The answer is six totals and the largest rows, so only that leaves
 * the database: a lead that changed stage is read and classified by computePipelineInspection(); every other lead
 * can only be new or slipped, and the database classifies and totals those by the same rules.
 */
export async function readPipelineInspection(
  db: Db,
  leadCollection: string,
  tenantId: string,
  windowDays: InspectionWindowDays,
  now: Date,
  currency: string
): Promise<PipelineInspectionReport> {
  const windowStart = new Date(now.getTime() - windowDays * DAY_MS);

  // A creation has no stage before it. It says nothing the lead's own creation date does not, except
  // for a lead created straight into WON or LOST.
  const logs = (await db.collection('outcomelogs').find({
    ...tenantFilter(tenantId),
    createdAt: { $gte: windowStart },
    'afterState.kanbanColumn': { $exists: true },
    $and: [{ $or: [{ 'beforeState.kanbanColumn': { $exists: true } }, { 'afterState.kanbanColumn': { $in: ['WON', 'LOST'] } }] }],
    $expr: { $ne: ['$beforeState.kanbanColumn', '$afterState.kanbanColumn'] },
  }).project({ _id: 0, leadId: 1, createdAt: 1, 'beforeState.kanbanColumn': 1, 'afterState.kanbanColumn': 1 }).toArray()) as unknown as InspectionOutcomeLog[];

  const changedIds = [...new Set(logs.map((log) => String(log.leadId)))].filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const leads = db.collection(leadCollection);

  const [changedLeads, quiet] = await Promise.all([
    changedIds.length === 0 ? [] : leads.find({ ...tenantFilter(tenantId), _id: { $in: changedIds } }).project({
      entity_name: 1, kanbanColumn: 1, createdAt: 1, updatedAt: 1, 'deals.value': 1, 'deals.currency': 1,
      'ticketSizeEstimate.expected': 1, 'ticketSizeEstimate.currency': 1, estimatedTicketSize: 1, actualDealValueUsd: 1, assignedToEmail: 1,
    }).toArray(),
    leads.aggregate(quietLeadsPipeline(tenantId, changedIds, windowStart, now, currency)).toArray(),
  ]);

  const changed = computePipelineInspection(
    changedLeads.map((lead) => ({ ...lead, _id: String(lead._id) })) as unknown as InspectionLeadInput[],
    logs.map((log) => ({ ...log, leadId: String(log.leadId) })),
    windowDays, now, currency
  );
  const totals = (quiet[0]?.totals ?? []) as Array<{ _id: InspectionMovementBucket; count: number; totalValue: number }>;
  const rows = (quiet[0]?.rows ?? []) as Array<Omit<InspectionLeadRow, 'movedAt'> & { movedAt: Date }>;
  return combineInspectionReports(
    changed,
    totals.map((t) => ({ bucket: t._id, label: BUCKET_LABELS[t._id], count: t.count, totalValue: t.totalValue })),
    rows.map((row) => ({ ...row, movedAt: row.movedAt.toISOString() }))
  );
}

const positive = (field: string) => ({ $and: [{ $isNumber: field }, { $gt: [field, 0] }] });
const filled = (value: unknown, fallback: unknown) => ({ $cond: [{ $in: [{ $ifNull: [value, ''] }, ['']] }, fallback, value] });
const asDate = (field: string) => ({ $convert: { input: field, to: 'date', onError: null, onNull: null } });

// The database's copy of resolveLeadCommercialValue() and of the "new" and "slipped" rules in
// computePipelineInspection(); tests/integration/forecast-page-data.integration.test.ts holds the two equal.
function quietLeadsPipeline(tenantId: string, changedIds: ObjectId[], windowStart: Date, now: Date, currency: string) {
  const watched = Object.entries(DEFAULT_STALE_THRESHOLDS).filter(([, days]) => days > 0);
  return [
    { $match: { ...tenantFilter(tenantId), ...(changedIds.length > 0 ? { _id: { $nin: changedIds } } : {}) } },
    { $project: {
      entity_name: 1, assignedToEmail: 1, actualDealValueUsd: 1, estimatedTicketSize: 1, estimate: '$ticketSizeEstimate',
      stage: filled('$kanbanColumn', 'DISCOVERED'), created: asDate('$createdAt'), updated: asDate('$updatedAt'),
      firstDeal: { $cond: [{ $isArray: '$deals' }, { $arrayElemAt: ['$deals', 0] }, null] },
      dealSum: { $cond: [{ $isArray: '$deals' }, { $sum: '$deals.value' }, 0] },
    } },
    { $set: { bucket: { $switch: {
      branches: [
        { case: { $and: [{ $gte: ['$created', windowStart] }, { $ne: ['$stage', 'LOST'] }] }, then: 'new' },
        ...watched.map(([stage, days]) => ({
          case: { $and: [{ $eq: ['$stage', stage] }, { $ne: ['$updated', null] }, { $lte: ['$updated', new Date(now.getTime() - days * DAY_MS)] }] },
          then: 'slipped',
        })),
      ],
      default: null,
    } } } },
    { $match: { bucket: { $ne: null } } },
    { $set: { priced: { $switch: {
      branches: [
        { case: { $gt: ['$dealSum', 0] }, then: { value: '$dealSum', currency: filled('$firstDeal.currency', currency) } },
        { case: positive('$actualDealValueUsd'), then: { value: '$actualDealValueUsd', currency: 'USD' } },
        { case: positive('$estimate.expected'), then: { value: '$estimate.expected', currency: filled('$estimate.currency', currency) } },
        { case: positive('$estimatedTicketSize'), then: { value: '$estimatedTicketSize', currency: { $literal: currency } } },
      ],
      default: { value: { $literal: 0 }, currency: { $literal: currency } },
    } } } },
    { $project: {
      _id: 0, bucket: 1, leadId: { $toString: '$_id' }, entityName: filled('$entity_name', 'Unnamed Lead'),
      fromStage: { $cond: [{ $eq: ['$bucket', 'new'] }, null, '$stage'] }, toStage: '$stage',
      value: '$priced.value', currency: '$priced.currency', assignedToEmail: 1,
      movedAt: { $cond: [{ $eq: ['$bucket', 'new'] }, '$created', '$updated'] },
      staleDays: { $cond: [{ $eq: ['$bucket', 'new'] }, '$$REMOVE', { $floor: { $divide: [{ $subtract: [now, '$updated'] }, DAY_MS] } }] },
    } },
    { $facet: {
      totals: [{ $group: { _id: '$bucket', count: { $sum: 1 }, totalValue: { $sum: '$value' } } }],
      rows: [{ $sort: { value: -1, movedAt: -1 } }, { $limit: INSPECTION_MOVEMENTS_LIMIT }],
    } },
  ];
}
