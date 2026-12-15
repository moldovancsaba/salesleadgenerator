import { NextResponse } from 'next/server'
import { getAllBrandConfigs, PRO_FIELD, CON_FIELD } from '../../lib/brand'
import { requireApiKey } from '../../../lib/api-auth'
import { isMongoConfigured, getClientPromise } from '../../../lib/mongodb'
import { verifyAnyActiveScopedApiKey } from '../../lib/api-key-store'

function getTenantId(request: Request): string {
  const url = new URL(request.url)
  const tenantId = (url.searchParams.get('tenantId') || 'default').trim()
  return tenantId || 'default'
}

function tenantFilter(tenantId: string) {
  return tenantId === 'default'
    ? { $or: [{ tenantId: 'default' }, { tenantId: { $exists: false } }] }
    : { tenantId }
}

// Issue #178 — this legacy route (no frontend caller; the live UI uses
// GET /api/boards/[brand] instead) had no auth check at all. Gated the same
// way every other data-exposing admin route already is.
export async function GET(request: Request) {
  const authError = requireApiKey(request)
  if (authError) {
    const rawKey = request.headers.get('x-api-key')
    let scopedOk = false
    if (rawKey && isMongoConfigured()) {
      const db = (await getClientPromise()).db()
      scopedOk = await verifyAnyActiveScopedApiKey(db, rawKey)
    }
    if (!scopedOk) return authError
  }

  try {
    const tenantId = getTenantId(request)
    const filter = tenantFilter(tenantId)
    const boards = Object.entries(await getAllBrandConfigs()).map(([brandKey, config]) => {
      const connectedManagementService = config.connectedManagementService || null
      return {
        brand: brandKey,
        label: config.label,
        apiPrefix: config.apiPrefix,
        dbCollection: config.dbCollection,
        proField: PRO_FIELD,
        conField: CON_FIELD,
        needsLeadGeneration: connectedManagementService ? false : (config.needsLeadGeneration ?? true),
        needsEnrichment: config.needsEnrichment ?? true,
        connectedManagementService,
      }
    })

    return NextResponse.json({
      boards,
      tenantId,
      defaultBoard: 'sport-listing',
      source: 'config',
      fetchedAt: new Date().toISOString(),
    })
  } catch (error: any) {
    console.error('[API:boards] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch boards' }, { status: 500 })
  }
}
