import { NextResponse } from 'next/server'
import clientPromise, { isMongoConfigured } from '../../../../lib/mongodb'
import { requireApiKey } from '../../../../lib/api-auth'
import { requireMachineKeyApi } from '../../../../lib/require-brand-access-api'
import { getAllBrandConfigs, resolveBrand } from '../../../lib/brand'
import { buildInboundUnresolvedReport } from '../../../../lib/inbound-unresolved-report'

export const dynamic = 'force-dynamic'

// Read-only report for issue #380: inbound mail the webhook stored with
// `brand: 'unresolved'` (issue #378), re-resolved against the brand registry
// including aliases. The report itself changes no document.
//
// Query: brand=<slug> (optional), since=<ISO date> (optional),
// limit=<rows examined> (optional).
//
// Without `brand` the report covers every brand and needs the shared admin
// key. With `brand` it covers that brand only and also accepts that brand's
// scoped key with read scope; rows of other brands are then a bare count.
export async function GET(request: Request) {
  const url = new URL(request.url)
  const brandParam = (url.searchParams.get('brand') || '').trim()
  let brand: string | null = null
  if (brandParam) {
    brand = await resolveBrand(brandParam)
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 })
    const authError = await requireMachineKeyApi(request, brand)
    if (authError) return authError
  } else {
    const authError = requireApiKey(request)
    if (authError) return authError
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'MongoDB not configured' }, { status: 503 })
  }

  try {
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
    const report = await buildInboundUnresolvedReport(client.db(), await getAllBrandConfigs(), { since, limit, brand })
    return NextResponse.json(report)
  } catch (error) {
    console.error('[API:admin/inbound-unresolved] GET error:', error)
    return NextResponse.json({ error: 'Failed to build the unresolved inbound report' }, { status: 500 })
  }
}
