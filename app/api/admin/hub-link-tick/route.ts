import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { runHubLinkTick } from '../../../../lib/hub-organisations'
import { getBrandConfig } from '../../../lib/brand'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Issues #409, #412: links new leads of every hub client to their hub organisation, in batches of 200, and stops
// after 200 s so the run ends (and records its heartbeat) inside the 300 s platform limit; the next run continues.
export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const db = client.db()
    const summary = await runWithCronHeartbeat(db, 'hub-link-tick', () =>
      runHubLinkTick(db, async (brand) => (await getBrandConfig(brand))?.dbCollection || null)
    )
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-link-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub link tick' }, { status: 500 })
  }
}
