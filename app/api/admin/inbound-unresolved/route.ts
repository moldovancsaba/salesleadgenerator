import { NextResponse } from 'next/server'
import { Resend } from 'resend'
import clientPromise, { isMongoConfigured } from '../../../../lib/mongodb'
import { requireApiKey } from '../../../../lib/api-auth'
import { requireMachineKeyApi } from '../../../../lib/require-brand-access-api'
import { getAllBrandConfigs, resolveBrand } from '../../../lib/brand'
import {
  buildInboundProviderReport,
  buildInboundUnresolvedReport,
  type ReceivedLister,
} from '../../../../lib/inbound-unresolved-report'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Read-only report for issue #380: inbound mail the webhook stored with
// `brand: 'unresolved'` (issue #378), re-resolved against the brand registry
// including aliases. The report itself changes no document.
//
// Query: brand=<slug> (optional), since=<ISO date> (optional),
// limit=<rows examined> (optional), provider=1 (optional: also read the mail
// provider's own received list and count what the webhook never stored).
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
    const db = client.db()
    const registry = await getAllBrandConfigs()
    const report = await buildInboundUnresolvedReport(db, registry, { since, limit, brand })

    if (url.searchParams.get('provider') === '1') {
      const apiKey = (process.env.RESEND_API_KEY || '').trim()
      let lister: ReceivedLister | null = null
      if (apiKey) {
        const resend = new Resend(apiKey)
        lister = async (after) => {
          const { data, error } = await resend.emails.receiving.list(after ? { limit: 100, after } : { limit: 100 })
          if (error || !data) throw new Error(`${error?.name || 'provider_error'}: ${error?.message || 'no data returned'}`)
          return { items: data.data, hasMore: data.has_more }
        }
      }
      // The pause keeps consecutive list calls under the provider's rate limit.
      report.provider = await buildInboundProviderReport(db, registry, lister, { since, brand, pauseMs: 600 })
    }

    return NextResponse.json(report)
  } catch (error) {
    console.error('[API:admin/inbound-unresolved] GET error:', error)
    return NextResponse.json({ error: 'Failed to build the unresolved inbound report' }, { status: 500 })
  }
}
