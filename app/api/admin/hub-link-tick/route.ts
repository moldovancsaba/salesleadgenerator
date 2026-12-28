import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { largestHubOrganisations } from '../../../../lib/hub-organisations'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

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
    // copied their people into each other's leads. Until the repair lands, the job only reports the largest
    // organisations (count-only: member and people counts, their first keys) and changes nothing.
    const summary = await runWithCronHeartbeat(db, 'hub-link-tick', async () => ({ paused: true, largest: await largestHubOrganisations(db) }))
    console.log(`[hub-link-tick] ${JSON.stringify(summary)}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-link-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub link tick' }, { status: 500 })
  }
}
