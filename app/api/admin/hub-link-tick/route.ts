import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { getBrandConfig } from '../../../lib/brand'
import { largestHubOrganisations, runHubLinkTick } from '../../../../lib/hub-organisations'
import { runHubRepair414 } from '../../../../lib/hub-repair-414'
import { runHubPeopleTick } from '../../../../lib/hub-people'
import { HUB_PAUSES } from '../../../../lib/hubs'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Issue #414: false = the repair only counts what it would do; true = it backs up, repairs and resets.
const REPAIR_APPLY = true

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
    // Issue #414: the first people-sharing run joined unrelated organisations and copied their people into each
    // other's leads. Each run first carries the repair forward (lib/hub-repair-414.ts). Once it is done, linking
    // runs again under the fixed rules. People sharing stays off until the new organisations are checked in the
    // count-only size report (largest organisations, read after linking).
    const startedAt = Date.now()
    const collectionFor = async (brand: string) => (await getBrandConfig(brand))?.dbCollection || null
    const summary = await runWithCronHeartbeat(db, 'hub-link-tick', async () => {
      const repair = await runHubRepair414(db, collectionFor, { until: startedAt + 150_000, apply: REPAIR_APPLY })
      const link = repair.phase === 'done'
        ? await runHubLinkTick(db, collectionFor, 2000, Math.max(0, startedAt + 240_000 - Date.now()))
        : null
      // People sharing runs only when lib/hubs.ts HUB_PAUSES.people is false, after linking, inside the same budget.
      const peopleSharing = !HUB_PAUSES.people && repair.phase === 'done'
        ? await runHubPeopleTick(db, collectionFor, { collectUntil: startedAt + 255_000, distributeUntil: startedAt + 270_000 })
        : 'paused'
      const largest = await largestHubOrganisations(db)
      return { peopleSharing, repair, link, largest }
    })
    console.log(`[hub-link-tick] ${JSON.stringify(summary)}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-link-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub link tick' }, { status: 500 })
  }
}
