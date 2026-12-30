import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { getBrandConfig } from '../../../lib/brand'
import { runHubLeadsTick } from '../../../../lib/hub-leads'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const REFRESH_EVERY_HOURS = 6

// Issue #428: leads of hub members go up to the home client, fitting ones come back to members (docs/HUBS.md).
export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const startedAt = Date.now()
    const db = (await clientPromise).db()
    const summary = await runWithCronHeartbeat(db, 'hub-leads-tick', () => runHubLeadsTick(
      db,
      async (brand) => (await getBrandConfig(brand))?.dbCollection || null,
      { until: startedAt + 200_000, refresh: new Date(startedAt).getUTCHours() % REFRESH_EVERY_HOURS === 0 }
    ))
    console.log(`[hub-leads-tick] ${JSON.stringify(summary)}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-leads-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub leads tick' }, { status: 500 })
  }
}
