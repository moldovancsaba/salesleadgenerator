import type { Db } from 'mongodb'
import { getBrandConfig } from './brand'
import type { CurrencyCode } from './brand'
import type { Brand } from './brand'
import { getPipelineWeights } from '../../lib/pipeline-weights'
import { computeConcentration, getConcentrationRiskSettings } from '../../lib/forecast-concentration'
import type { LeadValue, ConcentrationRiskSettings } from '../../lib/forecast-concentration'
import { computeCoverage } from '../../lib/pipeline-coverage'
import type { RevenueTargetInput } from '../../lib/pipeline-coverage'
import { getForecastCalibrationSettings, mergeCalibratedWeights } from '../../lib/win-rate-calibration'
import { getCachedWinRates } from './win-rate-store'
import { CATEGORY_DEALS_LIMIT, getForecastCategoryWeights, computeCategoryForecast } from '../../lib/forecast-category'
import type { ForecastCategory, ForecastStageGroup } from '../../lib/forecast-category'
import { readForecastLeadSummary, type ForecastLeadSummary } from './forecast-lead-summary'

// Coverage is looked up under the exact same {brand, tenantId} key
// app/api/sales-settings/[brand]/route.ts's own GET/PUT already use — not
// lib/tenant.ts's tenantFilter() $or-default special-casing, an exact match
// against whatever tenantId this computeForecast() call itself received.
async function fetchRevenueTarget(db: Db, brand: string, tenantId: string): Promise<RevenueTargetInput | null> {
  try {
    const doc = await db.collection('company_settings').findOne({ brand, tenantId })
    if (!doc?.revenueTarget) return null
    return doc.revenueTarget as RevenueTargetInput
  } catch (error) {
    console.error('[app/lib/forecast] revenue target lookup failed', { brand, tenantId, error })
    return null
  }
}

const PIPELINE_COLUMNS = ['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST']

type ColumnTotals = { leads: number; valued: number; participants: number; revenue: number }

function totalsByColumn(groups: ForecastStageGroup[]): Record<string, ColumnTotals> {
  const byColumn: Record<string, ColumnTotals> = {}
  for (const group of groups) {
    const column = (byColumn[group.kanbanColumn || 'UNKNOWN'] ??= { leads: 0, valued: 0, participants: 0, revenue: 0 })
    column.leads += group.leads
    column.valued += group.valued
    column.participants += group.participants
    column.revenue += group.value
  }
  return byColumn
}

// Attaches per-column concentrationRisk (raw basis) to each pipeline[col]
// entry, and returns the brand-level concentrationRisk (weighted basis —
// rawValue * that column's own close probability, since a large deal in
// DISCOVERED contributes far less real risk than the same value in WON).
// Each group brings its largest leads, which is all a top-N share needs.
function attachConcentrationRisk(
  groups: ForecastStageGroup[],
  byColumn: Record<string, ColumnTotals>,
  pipeline: Record<string, any>,
  totalWeighted: number,
  weightsUsed: Record<string, number>,
  settings: ConcentrationRiskSettings
): ReturnType<typeof computeConcentration> {
  const largest: Record<string, LeadValue[]> = {}
  for (const group of groups) {
    const values = group.top.map((lead) => ({ leadId: lead.id, entityName: lead.name || 'Unknown', value: lead.value }))
    ;(largest[group.kanbanColumn || 'UNKNOWN'] ??= []).push(...values)
  }

  for (const col of PIPELINE_COLUMNS) {
    pipeline[col].concentrationRisk = computeConcentration(
      largest[col] || [], pipeline[col].rawRevenue, byColumn[col]?.valued ?? 0, settings.threshold, settings.topN
    )
  }

  const weighted = Object.entries(largest).flatMap(([col, values]) => values.map((v) => ({ ...v, value: v.value * (weightsUsed[col] ?? 0) })))
  const weightedCount = Object.entries(byColumn).reduce((sum, [col, column]) => sum + ((weightsUsed[col] ?? 0) > 0 ? column.valued : 0), 0)
  return computeConcentration(weighted, totalWeighted, weightedCount, settings.threshold, settings.topN)
}

// Extracted from app/api/boards/[brand]/route.ts (issue #57) so the live
// board endpoint and the forecast-snapshot endpoint can never drift —
// both call this same function. No behavior change to the board API
// response: the extra `weightsUsed` field this returns is deliberately
// omitted by the board route when assembling its own JSON response.
export type ForecastComputation = {
  totalLeads: number
  updatedAt: string
  columnCounts: Record<string, number>
  regionCounts: Record<string, number>
  forecast: Record<string, any> | null
  weightsUsed: Record<string, number>
}

// Issue #148 — DVSC's own sponsorship-deal pipeline is structurally the same
// shape as CogMap's: a deal-size-band/ticketSizeEstimate-driven revenue
// figure per lead (a sponsorship ask scaling with company size), not Seyu's
// per-company recurring pricingByCompany model (a different sales motion).
// Extracted from the original cogmap-only branch so CogMap and DVSC share
// one implementation rather than two copies that could silently drift —
// the same anti-duplication reasoning issue #57 already established for
// computeForecast() itself. `estimated_participants` stays in the shape for
// parity with CogMap's output contract; it's simply always 0 for DVSC leads
// (no participant concept in a sponsorship deal), an honest empty value, not
// a fabricated one.
function computeDealSizeBandForecast(
  summary: ForecastLeadSummary,
  worked: ForecastStageGroup[],
  revenueTarget: RevenueTargetInput | null,
  concentrationSettings: ConcentrationRiskSettings,
  weightsUsed: Record<string, number>,
  probabilitySources: Record<string, string>,
  calibrationInfo: { mode: string; lastComputedAt: string | null },
  currency: CurrencyCode,
  categoryWeights: Record<ForecastCategory, number>
): Record<string, any> {
  const byColumn = totalsByColumn(worked)

  const pipeline: Record<string, any> = {}
  for (const col of PIPELINE_COLUMNS) {
    const item = byColumn[col] || { leads: 0, participants: 0, revenue: 0 }
    const rate = weightsUsed[col] ?? 0
    pipeline[col] = {
      leads: item.leads,
      participants: item.participants,
      rawRevenue: item.revenue,
      probability: rate,
      weightedRevenue: Math.round(item.revenue * rate),
      probabilitySource: probabilitySources[col] ?? 'static',
    }
  }

  const totalWeighted = Object.values(pipeline as Record<string, { weightedRevenue: number }>)
    .reduce((sum: number, col) => sum + (col.weightedRevenue || 0), 0)

  const brandConcentrationRisk = attachConcentrationRisk(worked, byColumn, pipeline, totalWeighted, weightsUsed, concentrationSettings)
  const coverage = computeCoverage(revenueTarget, totalWeighted, currency)
  const categoryForecast = computeCategoryForecast(worked, categoryWeights, weightsUsed)

  return {
    currency,
    pipeline,
    totalWeightedRevenue: totalWeighted,
    concentrationRisk: brandConcentrationRisk,
    coverage,
    calibration: calibrationInfo,
    categoryWeightedRevenue: categoryForecast.categoryWeightedRevenue,
    byCategory: categoryForecast.byCategory,
    categoryWeightsUsed: categoryForecast.categoryWeightsUsed,
    byTier: Object.fromEntries(Object.entries(byColumn).map(([col, item]) => [
      col === 'UNKNOWN' ? 'UNSET' : col, { leads: item.leads, participants: item.participants, revenue: item.revenue },
    ])),
    byModel: Object.fromEntries(summary.models.map((item) => [item._id || 'UNSET', { leads: item.leads, revenue: item.revenue }])),
    totals: {
      revenue: worked.reduce((sum, group) => sum + group.value, 0),
      participants: worked.reduce((sum, group) => sum + group.participants, 0),
    },
  }
}

export async function computeForecast(db: Db, brand: Brand, tenantId: string): Promise<ForecastComputation> {
  const config = await getBrandConfig(brand)
  if (!config) throw new Error(`Unknown brand: ${brand}`)
  const collection = db.collection(config.dbCollection)
  const updatedAt = new Date().toISOString()

  const staticWeights = await getPipelineWeights(db)
  const categoryWeights = await getForecastCategoryWeights(db)
  const calibrationSettings = await getForecastCalibrationSettings(db)
  const concentrationSettings = await getConcentrationRiskSettings(db)
  const revenueTarget = await fetchRevenueTarget(db, brand, tenantId)
  // Cached-read only — recompute never happens on this hot path (issue #56).
  // GET /api/win-rates is the sole lazy-recompute trigger; POST
  // /api/win-rates/recalculate is the sole manual-recompute trigger.
  const cachedWinRates = calibrationSettings.mode === 'calibrated'
    ? await getCachedWinRates(db, brand, tenantId)
    : null
  const { weightsUsed, sources: probabilitySources } = mergeCalibratedWeights(
    staticWeights,
    cachedWinRates?.stages ?? null,
    calibrationSettings.mode,
    calibrationSettings.minSampleSize
  )
  const calibrationInfo = {
    mode: calibrationSettings.mode,
    lastComputedAt: cachedWinRates?.computedAt ? new Date(cachedWinRates.computedAt).toISOString() : null,
  }

  // Manually-managed deals (issue #114) take priority over both the modeled
  // ticket-size estimate and the legacy free-written revenue field once a
  // lead has at least one deal — a deal is a human's direct knowledge of
  // real (or converted-from-estimate, but then edited/owned) pipeline
  // value, stronger than either automated signal. Ticket-size estimate
  // (issue #79) still takes priority over the legacy estimated_annual_revenue_usd
  // field once computed — same fallback contract as app/constants.ts's
  // getTicketSize() (issue #79/#80), so the forecast and the lead-detail UI
  // never disagree about which number is authoritative for a given lead
  // (issue #85).
  const DEALS_SUM_EXPR = { $sum: { $map: { input: { $ifNull: ['$deals', []] }, as: 'd', in: { $ifNull: ['$$d.value', 0] } } } }
  const REVENUE_EXPR = {
    $cond: [
      { $gt: [{ $size: { $ifNull: ['$deals', []] } }, 0] },
      DEALS_SUM_EXPR,
      { $ifNull: ['$ticketSizeEstimate.expected', { $ifNull: ['$estimated_annual_revenue_usd', 0] }] },
    ],
  }

  // Per-lead yearly value of Seyu's per-company pricing: max(annual, monthly*12+upfront) per entry,
  // summed per lead, so a lead with multiple company blocks isn't double counted per entry.
  const COMPANY_PRICING_EXPR = {
    $sum: {
      $map: {
        input: { $objectToArray: { $ifNull: ['$pricingByCompany', {}] } },
        as: 'entry',
        in: {
          $max: [
            { $ifNull: ['$$entry.v.annual_fee_eur', 0] },
            {
              $add: [
                { $multiply: [{ $ifNull: ['$$entry.v.monthly_eur', 0] }, 12] },
                { $ifNull: ['$$entry.v.upfront_eur', 0] },
              ],
            },
          ],
        },
      },
    },
  }

  const summary = await readForecastLeadSummary(collection, tenantId, {
    value: brand === 'seyu' ? COMPANY_PRICING_EXPR : REVENUE_EXPR,
    topRows: Math.max(CATEGORY_DEALS_LIMIT, concentrationSettings.topN),
    byCompany: brand === 'seyu',
  })
  const totalLeads = summary.groups.reduce((sum, group) => sum + group.leads, 0)
  const columnCounts = Object.fromEntries(Object.entries(totalsByColumn(summary.groups)).map(([col, item]) => [col, item.leads]))
  const regionCounts: Record<string, number> = {}
  for (const item of summary.regions) regionCounts[item._id || 'UNKNOWN'] = item.count
  // Issue #126 — Backlog leads count as leads but never as revenue or forecast.
  const worked = summary.groups.filter((group) => group.kanbanColumn !== 'BACKLOG')
  let forecast: Record<string, any> | null = null

  // Issue #195 — routed by the brand's own forecastModel flag rather than a
  // hardcoded brand-name gate, so any brand configured with 'dealSizeBand'
  // (the default for a new brand) reuses this fully generic model with zero
  // code change. See computeDealSizeBandForecast()'s own header comment for
  // why CogMap and DVSC share it.
  if (config.forecastModel === 'dealSizeBand') {
    forecast = computeDealSizeBandForecast(
      summary, worked, revenueTarget, concentrationSettings, weightsUsed, probabilitySources, calibrationInfo, config.currency, categoryWeights
    )
  }

  if (brand === 'seyu') {
    const annualizedByCompany = summary.companies.map((doc: any) => ({
      company: doc._id || 'UNKNOWN',
      leads: doc.leads || 0,
      currency: doc.currency || 'EUR',
      upfrontEur: doc.upfrontEur || 0,
      monthlyEur: doc.monthlyEur || 0,
      annualFeeEur: doc.annualEur || 0,
      revenueSharePercent: doc.revenueSharePercent || 0,
      discountPercent: doc.discountPercent || 0,
      estimatedAnnualValueEur: Math.max(
        doc.annualEur || 0,
        ((doc.monthlyEur || 0) * 12) + (doc.upfrontEur || 0)
      ),
    }))

    const totalAnnualized = annualizedByCompany.reduce((sum: number, item: { estimatedAnnualValueEur: number }) => sum + (item.estimatedAnnualValueEur || 0), 0)

    // Per-column pipeline-weighted ("discounted") forecast, mirroring cogmap's shape.
    const byColumnSeyu = totalsByColumn(worked)
    const pipelineSeyu: Record<string, any> = {}
    for (const col of PIPELINE_COLUMNS) {
      const item = byColumnSeyu[col] || { leads: 0, revenue: 0 }
      const rate = weightsUsed[col] ?? 0
      pipelineSeyu[col] = {
        leads: item.leads,
        rawRevenue: item.revenue,
        probability: rate,
        weightedRevenue: Math.round(item.revenue * rate),
        probabilitySource: probabilitySources[col] ?? 'static',
      }
    }

    const totalWeightedSeyu = Object.values(pipelineSeyu as Record<string, { weightedRevenue: number }>)
      .reduce((sum: number, col) => sum + (col.weightedRevenue || 0), 0)

    const brandConcentrationRiskSeyu = attachConcentrationRisk(worked, byColumnSeyu, pipelineSeyu, totalWeightedSeyu, weightsUsed, concentrationSettings)
    const coverageSeyu = computeCoverage(revenueTarget, totalWeightedSeyu, config.currency)
    const categoryForecastSeyu = computeCategoryForecast(worked, categoryWeights, weightsUsed)

    forecast = {
      byCompany: annualizedByCompany,
      totalEstimatedAnnualValueEur: totalAnnualized,
      pipeline: pipelineSeyu,
      totalWeightedRevenue: totalWeightedSeyu,
      concentrationRisk: brandConcentrationRiskSeyu,
      coverage: coverageSeyu,
      calibration: calibrationInfo,
      currency: 'EUR',
      categoryWeightedRevenue: categoryForecastSeyu.categoryWeightedRevenue,
      byCategory: categoryForecastSeyu.byCategory,
      categoryWeightsUsed: categoryForecastSeyu.categoryWeightsUsed,
    }
  }

  return { totalLeads, updatedAt, columnCounts, regionCounts, forecast, weightsUsed }
}
