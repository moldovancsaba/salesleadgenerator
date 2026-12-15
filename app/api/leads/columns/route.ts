import { NextResponse, type NextRequest } from 'next/server'
import clientPromise from '@/lib/mongodb'
import { getBrandConfig, resolveBrand, type Brand } from '@/app/lib/brand'
import { isAutoManagedColumn, ICE_SCORE_AGGREGATION_EXPR } from '@/lib/kanban-column'
import { escapeRegExp } from '@/app/lib/search/tagged-content-filter'
import { requireBrandAccessApi } from '@/lib/require-brand-access-api'
import { resolveSessionFromIdToken } from '@/lib/session'
import { getTenantId, tenantFilter } from '@/lib/tenant'
import { resolveAssignedToFilter, combineFilterWithAssignedTo, type AssignedToFilterClause } from '@/lib/lead-assignment'
import { getUserAccess } from '@/lib/sso-access'
import { listTeamsForBrand, getTeamVisibilityFilter } from '@/lib/teams'

const CHUNK_SIZE = 50

async function resolveBrandFrom(request: Request): Promise<Brand | null> {
  return await resolveBrand(new URL(request.url).searchParams.get('brand') || 'sport-listing')
}

export async function GET(request: NextRequest) {
  try {
    const brand = await resolveBrandFrom(request)
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 })
    const authError = await requireBrandAccessApi(request, brand)
    if (authError) return authError

    const config = (await getBrandConfig(brand))!
    const tenantId = getTenantId(request)
    const filter = tenantFilter(tenantId)
    const { searchParams } = new URL(request.url)

    if (!process.env.MONGODB_URI) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
    }

    const column = searchParams.get('column')
    if (!column) {
      return NextResponse.json({ error: 'column=DISCOVERED|QUALIFIED|ENGAGED|PROPOSAL|WON|LOST|BACKLOG required' }, { status: 400 })
    }

    // Issue #71: same filterable dimensions as GET /api/leads (region exact
    // match, industry case-insensitive substring, and — issue #116 — tags
    // OR-matched) kept identical across both views rather than also
    // exposing a status/kanbanColumn filter here, which would be redundant
    // with this route's own column-partitioned model.
    const region = searchParams.get('region') || undefined
    const industry = searchParams.get('industry') || undefined
    const tagsParam = searchParams.get('tags') || undefined
    const tags = tagsParam ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean) : undefined
    // Lead ownership — identical semantics to GET /api/leads (see that
    // route's own comment for why 'me' is resolved server-side).
    const assignedToParam = searchParams.get('assignedTo') || undefined

    const client = await clientPromise
    const db = client.db()

    // BACKLOG (issue #126) included so the one-column Backlog board can
    // fetch/paginate through this same route; custom pipeline stage keys
    // (issue 245) are checked against the brand's pipelines collection.
    const allowed = new Set(['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST', 'BACKLOG'])
    if (!allowed.has(column)) {
      const customStageDoc = await db.collection('pipelines').findOne(
        { brand, ...filter, 'stages.key': column },
        { projection: { _id: 1 } }
      )
      if (!customStageDoc) {
        return NextResponse.json({ error: 'column=DISCOVERED|QUALIFIED|ENGAGED|PROPOSAL|WON|LOST|BACKLOG required' }, { status: 400 })
      }
    }

    const collection = db.collection(config.dbCollection)
    const baseColFilter: Record<string, any> = { kanbanColumn: column, ...filter }
    if (region) baseColFilter.region = region
    if (industry) baseColFilter.industry = { $regex: escapeRegExp(industry), $options: 'i' }
    if (tags && tags.length > 0) baseColFilter.tags = { $in: tags }

    // Team visibility (issue: CRM Team visibility) — identical semantics to
    // GET /api/leads's own 'team' handling (see that route's comment).
    let assignedToClause: AssignedToFilterClause
    if (assignedToParam === 'team') {
      const idToken = request.cookies.get('sso_id_token')?.value
      const claims = await resolveSessionFromIdToken(idToken)
      if (claims?.sub) {
        const actorRecord = await getUserAccess(db, claims.sub)
        const teams = await listTeamsForBrand(db, brand)
        assignedToClause = getTeamVisibilityFilter(teams, claims.sub, claims.email, actorRecord?.orgAccess, brand)
      } else {
        assignedToClause = { assignedTo: '' }
      }
    } else {
      let actorSub = ''
      if (assignedToParam === 'me') {
        const idToken = request.cookies.get('sso_id_token')?.value
        const claims = await resolveSessionFromIdToken(idToken)
        actorSub = claims?.sub || ''
      }
      assignedToClause = resolveAssignedToFilter(assignedToParam, actorSub)
    }
    // filter (tenantFilter, spread above) may itself carry a top-level $or
    // for the default tenant; the 'unassigned' clause also carries one —
    // combined via $and rather than spread, same reasoning as GET /api/leads.
    const colFilter: Record<string, any> = combineFilterWithAssignedTo(baseColFilter, assignedToClause)

    const [countDoc] = await collection.aggregate([
      { $match: colFilter },
      { $group: { _id: null, count: { $sum: 1 } } },
    ]).toArray()
    const totalCount = typeof countDoc?.count === 'number' ? countDoc.count : 0

    const cursor = searchParams.get('cursor')
    // Discovered/Qualified are auto-managed and always sorted by computed ICE
    // score, high to low — there's no stored, denormalized sort field for them.
    // Every other column keeps the existing user-controlled sortOrder sort.
    const autoManaged = isAutoManagedColumn(column)

    let rows: any[]

    if (autoManaged) {
      let cursorMatch: Record<string, any> = {}
      if (cursor) {
        const [iceScoreStr, id] = cursor.split('|')
        const iceScore = parseFloat(iceScoreStr)
        const { ObjectId } = await import('mongodb')
        const idObj = ObjectId.isValid(id) ? new ObjectId(id) : undefined

        if (idObj && !Number.isNaN(iceScore)) {
          cursorMatch = {
            $or: [
              { _iceScore: { $lt: iceScore } },
              { _iceScore: iceScore, _id: { $lt: idObj } },
            ],
          }
        } else if (!Number.isNaN(iceScore)) {
          cursorMatch = { _iceScore: { $lt: iceScore } }
        }
      }

      const pipeline: any[] = [
        { $match: colFilter },
        { $addFields: { _iceScore: ICE_SCORE_AGGREGATION_EXPR } },
      ]
      if (Object.keys(cursorMatch).length > 0) {
        pipeline.push({ $match: cursorMatch })
      }
      pipeline.push({ $sort: { _iceScore: -1, _id: -1 } }, { $limit: CHUNK_SIZE })

      rows = await collection.aggregate(pipeline).toArray()
    } else {
      let cursorFilter: Record<string, any> = {}
      if (cursor) {
        const [sortOrderStr, id] = cursor.split('|')
        const sortOrder = parseFloat(sortOrderStr)

        const { ObjectId } = await import('mongodb')
        const idObj = ObjectId.isValid(id) ? new ObjectId(id) : undefined

        if (idObj) {
          cursorFilter = {
            $or: [
              { sortOrder: { $lt: sortOrder } },
              { sortOrder, _id: { $lt: idObj } },
            ],
          }
        } else if (!Number.isNaN(sortOrder)) {
          cursorFilter = { sortOrder: { $lt: sortOrder } }
        }
      }

      const match = { $and: [colFilter, cursorFilter] }

      rows = await collection.find(match)
        .sort({ sortOrder: -1, createdAt: -1 })
        .limit(CHUNK_SIZE)
        .toArray()
    }

    const hasMore = rows.length >= CHUNK_SIZE
    const lastRow = rows[rows.length - 1]
    const nextCursor = hasMore && lastRow
      ? autoManaged
        ? `${lastRow._iceScore ?? 0}|${lastRow._id.toString()}`
        : `${lastRow.sortOrder ?? 0}|${lastRow._id.toString()}`
      : undefined

    const leads = rows.map((l: any) => {
      const { _iceScore, ...lead } = l
      void _iceScore;
      return {
        ...lead,
        _id: lead._id.toString(),
        id: lead.id ? Number(lead.id) : undefined,
      }
    })

    return NextResponse.json({
      brand,
      tenantId,
      column,
      count: totalCount,
      leads,
      hasMore,
      nextCursor,
      fetchedAt: new Date().toISOString(),
      source: 'mongodb',
    })
  } catch (error: any) {
    console.error('[API:leads/columns] GET error:', error)
    return NextResponse.json({
      error: 'Failed to fetch column chunk',
    }, { status: 500 })
  }
}
