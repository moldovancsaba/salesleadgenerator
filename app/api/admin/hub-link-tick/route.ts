import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { getBrandConfig } from '../../../lib/brand'
import { largestHubOrganisations } from '../../../../lib/hub-organisations'
import { runHubRepair414 } from '../../../../lib/hub-repair-414'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Issue #414: false = the repair only counts what it would do; true = it backs up, repairs and resets.
const REPAIR_APPLY = false

// Issues #409, #412, #413: links new leads of every hub client to their hub organisation, then shares people
// between clients that share people (docs/HUBS.md).
export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const db = client.db()
    // Paused 2026-12-28 (issue #414): the first run joined unrelated organisations that share one website host and
    // copied their people into each other's leads. Linking and sharing stay off. The job reports the largest
    // organisations (count-only) and runs the repair (lib/hub-repair-414.ts): count-only while REPAIR_APPLY is
    // false, then for real.
    const startedAt = Date.now()
    const collectionFor = async (brand: string) => (await getBrandConfig(brand))?.dbCollection || null
    const summary = await runWithCronHeartbeat(db, 'hub-link-tick', async () => {
      const largest = await largestHubOrganisations(db)
      const repair = await runHubRepair414(db, collectionFor, { until: startedAt + 240_000, apply: REPAIR_APPLY })
      return { paused: true, largest, repair }
    })
    console.log(`[hub-link-tick] ${JSON.stringify(summary)}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-link-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub link tick' }, { status: 500 })
  }
}
