import { NextResponse } from 'next/server'
import clientPromise from '../../../../lib/mongodb'
import { requireCronOrApiKey } from '../../../../lib/api-auth'
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats'
import { pullRacketLandChanges } from '../../../../lib/racket-land-change-feed'
import { racketLandAuth, recordUse } from '../../../../lib/site-connections'
import { offerCandidatesToRacketLand } from '../../../../lib/racket-land-candidates'
import { sendVenueCorrections } from '../../../../lib/racket-land-corrections'
import { getBrandConfig } from '../../../lib/brand'
import { HUB_PAUSES } from '../../../../lib/hubs'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Hourly, both directions (docs/HUBS.md): facts venues confirmed → their listings; racket.land listings that changed since the stored cursor → Racket Land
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
    // heartbeat) inside the 300 s platform limit: the corrections by 45 s, the pull by 150 s, the candidates by 240 s.
    const startedAt = Date.now()
    // The key stored by Connect on Admin → Hubs (issue #415); the environment key only while none is stored.
    const auth = await racketLandAuth(db)
    const result = await runWithCronHeartbeat(db, 'racket-land-sync-tick', async () => {
      // First, so the pull below already reads the corrected listings. A failure here never stops the pull; it fails the run at the end.
      const corrections = await sendVenueCorrections(db, { collection, authHeaders: auth.headers, deadline: startedAt + 45_000 })
        .catch((error: any) => ({ ok: false, allowed: true, sent: 0, refused: 0, waiting: 0, errors: [error?.message || String(error)] }))
      const pulled = await pullRacketLandChanges(db, { collection, deadline: startedAt + 150_000, authHeaders: auth.headers })
      if (auth.source === 'connection') await recordUse(db, 'racket-land', pulled.ok, pulled.ok ? null : pulled.errors[0] ?? null)
      // A missing key is a known setup step (docs/HUBS.md), reported in the answer as `configured: false`, not an
      // hourly alert. Once a key is set, any feed or write failure fails the run so the health alert names it.
      if (pulled.configured && !pulled.ok) throw new Error(pulled.errors.slice(0, 3).join('; ') || 'racket.land pull failed')
      // Paused 2026-12-28 (issue #414): candidates come from hub organisations, and some of those joined unrelated
      // organisations that share one website host. Back on once the organisations are repaired.
      const offered = HUB_PAUSES.venues
        ? { ok: true, configured: pulled.configured, considered: 0, sent: 0, known: 0, notVenues: 0, errors: [] as string[], paused: true }
        : await offerCandidatesToRacketLand(db, async (brand) => (await getBrandConfig(brand))?.dbCollection || null, {
          deadline: startedAt + 240_000, authHeaders: auth.headers,
        })
      if (offered.configured && !offered.ok) throw new Error(offered.errors.slice(0, 3).join('; ') || 'racket.land candidates failed')
      if (!corrections.ok) throw new Error(corrections.errors.slice(0, 3).join('; ') || 'racket.land corrections failed')
      return { ...pulled, candidates: offered, corrections }
    })
    // One count-only line per run, so each hourly result can be read in the logs.
    const c = result.candidates
    console.log(`[racket-land-sync-tick] ${JSON.stringify({
      configured: result.configured, auth: auth.source, pages: result.pages, found: result.totalFound, inserted: result.inserted,
      updated: result.updated, hidden: result.hidden, more: result.more,
      candidates: { configured: c.configured, considered: c.considered, sent: c.sent, known: c.known, errors: c.errors.length },
      corrections: { allowed: result.corrections.allowed, sent: result.corrections.sent, refused: result.corrections.refused, waiting: result.corrections.waiting },
    })}`)
    return NextResponse.json({ ranAt: new Date().toISOString(), ...result })
  } catch (error: any) {
    console.error('[API:admin/racket-land-sync-tick] GET error:', error?.message || error)
    return NextResponse.json({ error: error?.message || 'Failed to run racket.land sync' }, { status: 500 })
  }
}
