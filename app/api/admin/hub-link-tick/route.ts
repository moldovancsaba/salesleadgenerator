import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { runHubLinkTick } from '../../../../lib/hub-organisations'
import { runHubPeopleTick } from '../../../../lib/hub-people'
import { getBrandConfig } from '../../../lib/brand'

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
    const collectionFor = async (brand: string) => (await getBrandConfig(brand))?.dbCollection || null
    // One hourly job, three stages with their own time marks inside the 300 s limit: linking by 110 s, then people
    // sharing (#413): collecting changed people by 190 s, sharing changed lists by 250 s. Each continues next hour.
    const startedAt = Date.now()
    const summary = await runWithCronHeartbeat(db, 'hub-link-tick', async () => {
      const link = await runHubLinkTick(db, collectionFor, 2000, 110_000)
      const people = await runHubPeopleTick(db, collectionFor, {
        collectUntil: startedAt + 190_000,
        distributeUntil: startedAt + 250_000,
      })
      return { ...link, people }
    })
    // One count-only line per run (no names, no contact data), so each hourly result can be read in the logs.
    console.log(`[hub-link-tick] ${JSON.stringify({ linked: summary.linked, created: summary.created, possibleSame: summary.possibleSame, stoppedEarly: summary.stoppedEarly, people: summary.people })}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...summary })
  } catch (error: any) {
    console.error('[API:admin/hub-link-tick] GET error:', error)
    return NextResponse.json({ error: 'Failed to run hub link tick' }, { status: 500 })
  }
}
