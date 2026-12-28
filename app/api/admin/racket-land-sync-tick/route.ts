import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { pullRacketLandChanges } from '../../../../lib/racket-land-change-feed'
import { offerCandidatesToRacketLand } from '../../../../lib/racket-land-candidates'
import { getBrandConfig } from '../../../lib/brand'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Hourly, both directions (docs/HUBS.md): racket.land listings that changed since the stored cursor → Racket Land
// leads; then racket-sport organisations hub members found → racket.land as new venue candidates.
export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request)
  if (authError) return authError

  if (!process.env.MONGODB_URI) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  }

  try {
    const client = await clientPromise
    const db = client.db()
    const collection = (await getBrandConfig('racket-land'))?.dbCollection || 'padel_africa_leads'
    // Each direction stops at its own time mark and continues next hour, so the run always ends (and records its
    // heartbeat) inside the 300 s platform limit: the pull by 150 s, the candidates by 240 s.
    const startedAt = Date.now()
    const result = await runWithCronHeartbeat(db, 'racket-land-sync-tick', async () => {
      const pulled = await pullRacketLandChanges(db, { collection, deadline: startedAt + 150_000 })
      // A missing key is a known setup step (docs/HUBS.md), reported in the answer as `configured: false`, not an
      // hourly alert. Once a key is set, any feed or write failure fails the run so the health alert names it.
      if (pulled.configured && !pulled.ok) throw new Error(pulled.errors.slice(0, 3).join('; ') || 'racket.land pull failed')
      const offered = await offerCandidatesToRacketLand(db, async (brand) => (await getBrandConfig(brand))?.dbCollection || null, {
        deadline: startedAt + 240_000,
      })
      if (offered.configured && !offered.ok) throw new Error(offered.errors.slice(0, 3).join('; ') || 'racket.land candidates failed')
      return { ...pulled, candidates: offered }
    })
    return NextResponse.json({ ranAt: new Date().toISOString(), ...result })
  } catch (error: any) {
    console.error('[API:admin/racket-land-sync-tick] GET error:', error?.message || error)
    return NextResponse.json({ error: error?.message || 'Failed to run racket.land sync' }, { status: 500 })
  }
}
