import { NextResponse } from 'next/server'
import clientPromise, { isMongoConfigured } from '../../../../lib/mongodb'
import { requireApiKey } from '../../../../lib/api-auth'
import { getAllBrandConfigs } from '../../../lib/brand'
import { buildInboundUnresolvedReport } from '../../../../lib/inbound-unresolved-report'

export const dynamic = 'force-dynamic'

// Read-only report for issue #380: inbound mail the webhook stored with
// `brand: 'unresolved'` (issue #378), re-resolved against the brand registry
// including aliases. x-api-key guarded like the other admin routes. Changes
// no document.
//
// Query: since=<ISO date> (optional), limit=<rows examined> (optional).
export async function GET(request: Request) {
  const authError = requireApiKey(request)
  if (authError) return authError

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'MongoDB not configured' }, { status: 503 })
  }

  try {
    const url = new URL(request.url)
    const sinceParam = (url.searchParams.get('since') || '').trim()
    let since: Date | null = null
    if (sinceParam) {
      since = new Date(sinceParam)
      if (Number.isNaN(since.getTime())) {
        return NextResponse.json({ error: 'Invalid since: expected an ISO date' }, { status: 400 })
      }
    }
    const limitParam = Number(url.searchParams.get('limit'))
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : undefined

    const client = await clientPromise
    const report = await buildInboundUnresolvedReport(client.db(), await getAllBrandConfigs(), { since, limit })
    return NextResponse.json(report)
  } catch (error) {
    console.error('[API:admin/inbound-unresolved] GET error:', error)
    return NextResponse.json({ error: 'Failed to build the unresolved inbound report' }, { status: 500 })
  }
}
