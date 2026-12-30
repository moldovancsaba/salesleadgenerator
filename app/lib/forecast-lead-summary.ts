import type { Collection } from 'mongodb'
import type { ForecastStageGroup } from '../../lib/forecast-category'
import { tenantFilter } from '../../lib/tenant'

export type ForecastLeadSummary = {
  /** Every lead, by stage and rep-set category, BACKLOG included. */
  groups: ForecastStageGroup[]
  regions: Array<{ _id: string | null; count: number }>
  /** Without BACKLOG, like every revenue figure (issue #126). */
  models: Array<{ _id: string | null; leads: number; revenue: number }>
  companies: Array<Record<string, any>>
}

/**
 * Everything the forecast needs to know about a client's leads, in one pass (issue #427). The database reads each
 * lead once and answers with counts, sums and the largest `topRows` leads of each group, never with a row per lead:
 * the size of the answer does not grow with the client.
 */
export async function readForecastLeadSummary(
  collection: Collection,
  tenantId: string,
  options: { value: unknown; topRows: number; byCompany: boolean }
): Promise<ForecastLeadSummary> {
  const companies = {
    companies: [
      { $match: { kanbanColumn: { $ne: 'BACKLOG' } } },
      { $unwind: { path: '$pricing', preserveNullAndEmptyArrays: true } },
      { $group: {
        _id: '$pricing.k',
        leads: { $sum: 1 },
        currency: { $first: { $ifNull: ['$pricing.v.currency', 'EUR'] } },
        upfrontEur: { $sum: { $ifNull: ['$pricing.v.upfront_eur', 0] } },
        monthlyEur: { $sum: { $ifNull: ['$pricing.v.monthly_eur', 0] } },
        annualEur: { $sum: { $ifNull: ['$pricing.v.annual_fee_eur', 0] } },
        revenueSharePercent: { $max: { $ifNull: ['$pricing.v.revenue_share_percent', 0] } },
        discountPercent: { $max: { $ifNull: ['$pricing.v.discount_percent', 0] } },
      } },
      { $sort: { leads: -1, _id: 1 } },
    ],
  }
  const overridden = { $gt: [{ $ifNull: ['$forecastCategoryOverriddenBy', ''] }, ''] }

  const [summary] = await collection.aggregate([
    { $match: tenantFilter(tenantId) },
    { $project: {
      entity_name: 1, kanbanColumn: 1, region: 1, revenue_model: 1,
      participants: { $ifNull: ['$estimated_participants', 0] },
      value: options.value,
      overridden,
      category: { $cond: [overridden, '$forecastCategory', null] },
      ...(options.byCompany ? { pricing: { $objectToArray: '$pricingByCompany' } } : {}),
    } },
    { $facet: {
      groups: [
        { $sort: { value: -1, _id: 1 } },
        { $group: {
          _id: { kanbanColumn: '$kanbanColumn', forecastCategory: '$category', overridden: '$overridden' },
          leads: { $sum: 1 },
          valued: { $sum: { $cond: [{ $gt: ['$value', 0] }, 1, 0] } },
          value: { $sum: '$value' },
          participants: { $sum: '$participants' },
          top: { $push: { id: '$_id', name: '$entity_name', value: '$value' } },
        } },
        { $project: {
          _id: 0, kanbanColumn: '$_id.kanbanColumn', forecastCategory: '$_id.forecastCategory', overridden: '$_id.overridden',
          leads: 1, valued: 1, value: 1, participants: 1, top: { $slice: ['$top', options.topRows] },
        } },
      ],
      regions: [{ $group: { _id: '$region', count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }],
      models: [
        { $match: { kanbanColumn: { $ne: 'BACKLOG' } } },
        { $group: { _id: '$revenue_model', leads: { $sum: 1 }, revenue: { $sum: '$value' } } },
        { $sort: { revenue: -1, _id: 1 } },
      ],
      ...(options.byCompany ? companies : {}),
    } },
  ]).toArray()

  return {
    groups: (summary?.groups ?? []).map((group: any) => ({ ...group, top: group.top.map((lead: any) => ({ ...lead, id: String(lead.id) })) })),
    regions: summary?.regions ?? [],
    models: summary?.models ?? [],
    companies: summary?.companies ?? [],
  }
}
