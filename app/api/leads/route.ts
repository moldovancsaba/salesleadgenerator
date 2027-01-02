import { NextResponse, type NextRequest } from 'next/server'
import { isMongoConfigured, getClientPromise } from '../../../lib/mongodb'
import { getBrandConfig, resolveBrand, getForbiddenTermsFor, PRO_FIELD, CON_FIELD } from '../../lib/brand'
import type { Brand } from '../../lib/brand'
import { normalizeLead, extractWarnings } from '../../lib/normalize-lead'
import { requireBrandAccessApi } from '../../../lib/require-brand-access-api'
import { resolveSessionFromIdToken } from '../../../lib/session'
import { getTenantId, tenantFilter } from '../../../lib/tenant'
import { resolveAssignedToFilter, combineFilterWithAssignedTo, type AssignedToFilterClause } from '../../../lib/lead-assignment'
import { getUserAccess } from '../../../lib/sso-access'
import { listTeamsForBrand, getTeamVisibilityFilter } from '../../../lib/teams'
import { validateLeadPayload, validatePatchPayload, hasContactDetail } from '../../../lib/validate-lead'
import { generateRequestId } from '../../lib/request-id'
import { executeLeadAction } from '../../lib/lead-actions'
import { deriveKanbanColumn } from '../../../lib/kanban-column'
import { buildFingerprint } from '../../../lib/fingerprint'
import { dedupeContacts, deriveContactEmails, normalizePhone } from '../../../lib/contacts'
import { isAutomatedResearchWrite, recordResearchTelemetryRun } from '../../../lib/research-telemetry'
import { verifyLeadContactsAsync } from '../../lib/email-verification-store'
import { scanLeadTechStackAsync } from '../../lib/tech-stack-scan-store'
import { computeTicketSizeForLead } from '../../lib/ticket-size-store'
import { escapeRegExp } from '../../lib/search/tagged-content-filter'
import { computeIceScore, buildScoreProfile } from '../../../lib/score-profile'
import { normalizeFieldVerifications } from '../../../lib/field-verifications'
import { WITHOUT_UNTOUCHED_COPIES } from '../../../lib/hub-lead-copy'
import { compareLeadsByLastContactAt } from '../../../lib/lead-external-fields'
import { parseLeadListFields, listProjection, pickListed, parseLeadListOmit, omitProjection, parseLeadIds } from '../../../lib/lead-list-fields'
import {
  detectWorkspaceSelfLead,
  escapeRegexLiteral,
  normalizeLeadHost,
} from '../../../lib/lead-domain-guard'

function normalizeAddress(address: string, country: string): string {
  if (!address) return address
  const addr = address.trim()
  const country_names: Record<string, string> = {
    'US': 'United States', 'GB': 'United Kingdom', 'FR': 'France',
    'DE': 'Germany', 'IT': 'Italy', 'ES': 'Spain', 'SA': 'Saudi Arabia',
    'AE': 'United Arab Emirates', 'QA': 'Qatar', 'PL': 'Poland',
    'AU': 'Australia', 'NZ': 'New Zealand', 'CA': 'Canada'
  }
  const country_name = country_names[country] || country
  if (!addr.toLowerCase().includes(country_name.toLowerCase()) &&
      !addr.match(/\b[A-Z]{2}\s+\d{4,6}\b/)) {
    return addr + ', ' + country_name
  }
  return addr
}

async function readBody(request: Request) {
  return request.json()
}

// Ease scoring reads contacts[] only (no more top-level decision-maker
// fields — see lib/contacts.ts and issue #45). effectiveAddress is the
// organization-level address (contacts[] has never had a per-contact
// address field; a prior version of this function read one anyway, always
// false since dedup strips unknown keys — removed rather than kept as dead
// code with no behavioral difference).
function computeEase(body: any): number {
  const contacts: any[] = Array.isArray(body.contacts) ? body.contacts : [];
  const effectiveNamed = contacts.some((c: any) => typeof c?.name === 'string' && c.name.trim().length > 0);
  const effectiveEmail = contacts.some((c: any) => typeof c?.email === 'string' && c.email.trim().length > 0);
  const effectivePhone = contacts.some((c: any) => typeof c?.phone === 'string' && c.phone.trim().length > 0);
  const effectiveAddress = !!body.address;
  const hasGeneral = !!body.general_contact;

  if (!effectiveNamed && !hasGeneral) return 1;
  if (!effectiveNamed && hasGeneral) return 2;
  if (effectiveNamed && !effectiveEmail && !effectivePhone) return 3;
  if (effectiveNamed && effectiveAddress && !effectiveEmail && !effectivePhone) return 4;
  if (effectiveNamed && (effectiveEmail || effectivePhone) && !effectiveAddress) return 5;
  if (effectiveNamed && effectiveAddress && (effectiveEmail || effectivePhone) && !(effectiveEmail && effectivePhone)) return 6;
  if (effectiveNamed && effectiveAddress && effectiveEmail && effectivePhone) return 7;
  return 4;
}

async function getBrand(request: Request): Promise<Brand | null> {
  const url = new URL(request.url);
  const brandParam = url.searchParams.get('brand') || url.searchParams.get('board') || url.pathname.split('/')[2] || 'sport-listing';
  return await resolveBrand(brandParam);
}

export async function GET(request: NextRequest) {
  try {
    const brand = await getBrand(request);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    const config = (await getBrandConfig(brand))!;
    const tenantId = getTenantId(request);
    const { searchParams } = new URL(request.url)
    const region = searchParams.get('region') || undefined
    const industry = searchParams.get('industry') || undefined
    const kanbanColumn = searchParams.get('kanbanColumn') || undefined
    // Issue #116 — comma-separated, OR-matched against Lead.tags[].
    const tagsParam = searchParams.get('tags') || undefined
    const tags = tagsParam ? tagsParam.split(',').map((t) => t.trim()).filter(Boolean) : undefined
    // Lead ownership (issue: CRM Lead ownership) — 'me'|'unassigned'|<ssoUserId>.
    // 'me' is resolved from the verified session below, never trusted as a
    // literal client-supplied value — see lib/lead-assignment.ts.
    const assignedToParam = searchParams.get('assignedTo') || undefined
    const limit = Math.max(1, Math.min(5000, parseInt(searchParams.get('limit') || '5000') || 5000))
    const page = Math.max(1, parseInt(searchParams.get('page') || '1') || 1)
    const skip = (page - 1) * limit
    const cursor = searchParams.get('cursor') || undefined
    const sortBy = searchParams.get('sortBy') || undefined
    const sortDir = searchParams.get('sortDir') || undefined
    if (sortBy !== undefined && sortBy !== 'lastContactAt') {
      return NextResponse.json({ error: 'sortBy must be lastContactAt' }, { status: 400 })
    }
    if (sortDir !== undefined && sortDir !== 'asc' && sortDir !== 'desc') {
      return NextResponse.json({ error: 'sortDir must be asc or desc' }, { status: 400 })
    }
    if (sortBy && cursor !== undefined) {
      return NextResponse.json({ error: 'sortBy and cursor cannot be combined' }, { status: 400 })
    }
    const lastContactDirection: 'asc' | 'desc' = sortDir === 'asc' ? 'asc' : 'desc'
    // Issue #418 — optional light list: only the named fields plus _id.
    const listFields = parseLeadListFields(searchParams.get('fields'))
    if (listFields && 'error' in listFields) {
      return NextResponse.json({ error: listFields.error }, { status: 400 })
    }
    const fields = listFields ? listFields.fields : null
    // Issue 420 — optional: whole leads without some application-kept fields.
    const listOmit = parseLeadListOmit(searchParams.get('omit'))
    if (listOmit && 'error' in listOmit) {
      return NextResponse.json({ error: listOmit.error }, { status: 400 })
    }
    if (fields && listOmit) {
      return NextResponse.json({ error: 'fields and omit cannot be combined' }, { status: 400 })
    }
    // Issue 425 — optional: exactly these leads, each as stored, not folded by
    // fingerprint (the caller asked for these records).
    const leadIds = parseLeadIds(searchParams.get('ids'))
    if (leadIds && 'error' in leadIds) {
      return NextResponse.json({ error: leadIds.error }, { status: 400 })
    }
    if (leadIds && cursor !== undefined) {
      return NextResponse.json({ error: 'ids and cursor cannot be combined' }, { status: 400 })
    }
    const findOptions = fields
      ? { projection: sortBy === 'lastContactAt'
          // Issue #433 — a light list still needs the sort field internally,
          // or the ordering below would see every lead as dateless.
          // pickListed() emits only the requested fields, so it is not
          // exposed in the response unless requested.
          ? { ...listProjection(fields), lastContactAt: 1 }
          : listProjection(fields) }
      : listOmit ? { projection: omitProjection(listOmit.omit) } : {}

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
    }

    const client = await getClientPromise()
    const db = client.db()

    // Backward-compatible tenant filter: include legacy docs without tenantId when querying default
    const baseFilter: any = { ...tenantFilter(tenantId) }
    if (region) baseFilter.region = region
    // Case-insensitive substring match — industry is free text entered via
    // Sales Settings/lead creation, not a fixed enum, so an exact match
    // would miss casing/whitespace variants a user reasonably expects to
    // match (issue #71).
    if (industry) baseFilter.industry = { $regex: escapeRegExp(industry), $options: 'i' }
    if (kanbanColumn) baseFilter.kanbanColumn = kanbanColumn
    if (tags && tags.length > 0) baseFilter.tags = { $in: tags }
    if (leadIds) {
      const { ObjectId } = await import('mongodb')
      baseFilter._id = { $in: leadIds.ids.map((id) => new ObjectId(id)) }
    }

    // Issue 428 — a job reading with an API key does not get hub copies nobody has worked on, so they start no
    // research. `hubCopies=include` returns them; leads named by id are always returned.
    if (request.headers.get('x-api-key') && !leadIds && searchParams.get('hubCopies') !== 'include') {
      Object.assign(baseFilter, WITHOUT_UNTOUCHED_COPIES)
    }

    // Lead ownership — 'me' needs the caller's verified ssoUserId, resolved
    // here (not trusted from the query string). '' is a safe no-match
    // fallback (see resolveAssignedToFilter) if assignedTo=me is requested
    // with no resolvable session (e.g. an x-api-key caller).
    //
    // Team visibility (issue: CRM Team visibility) — 'team' needs a DB read
    // of the caller's managed teams, so it's resolved separately from
    // resolveAssignedToFilter (deliberately DB-free); see lib/teams.ts.
    let assignedToClause: AssignedToFilterClause
    if (assignedToParam === 'team') {
      const idToken = request.cookies.get('sso_id_token')?.value
      const claims = await resolveSessionFromIdToken(idToken)
      if (claims?.sub) {
        const actorRecord = await getUserAccess(db, claims.sub)
        const teams = await listTeamsForBrand(db, brand)
        assignedToClause = getTeamVisibilityFilter(teams, claims.sub, claims.email, actorRecord?.orgAccess, brand)
      } else {
        // No resolvable session — fail safe to the same no-match fallback
        // resolveAssignedToFilter('me', '') uses below, never every lead.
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
    // tenantFilter() above may itself carry a top-level $or (default
    // tenant); the 'unassigned' clause also carries one — spreading both
    // into one object would silently drop one (docs/LESSONS_LEARNED.md §1),
    // so they're combined via $and instead whenever assignedToClause exists.
    const filter: any = combineFilterWithAssignedTo(baseFilter, assignedToClause)

    const totalCount = await db.collection(config.dbCollection).countDocuments(filter)

    let rawLeads: any[]
    let hasMore = false
    let nextCursor: string | undefined

    if (cursor !== undefined) {
      // Opt-in cursor pagination (the same shape /api/leads/columns and
      // /api/search use): sorts by createdAt desc, _id desc as a tie-break —
      // matching the createdAt-desc order the dedup step below already
      // produces regardless of the legacy sort. This path only activates
      // when a caller actually sends `cursor`, so the legacy page/skip path
      // — still used by the research agent's one-shot `?limit=1000` listing
      // call, an external consumer this repo doesn't control — is completely
      // untouched for anyone who doesn't opt in.
      let cursorFilter: Record<string, any> = {}
      const [createdAtStr, id] = cursor.split('|')
      const createdAtMs = Number(createdAtStr)
      const { ObjectId } = await import('mongodb')
      const idObj = ObjectId.isValid(id) ? new ObjectId(id) : undefined
      if (Number.isFinite(createdAtMs) && idObj) {
        cursorFilter = {
          $or: [
            { createdAt: { $lt: new Date(createdAtMs) } },
            { createdAt: new Date(createdAtMs), _id: { $lt: idObj } },
          ],
        }
      }

      rawLeads = await db.collection(config.dbCollection)
        .find({ $and: [filter, cursorFilter] }, findOptions)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .toArray()

      hasMore = rawLeads.length >= limit
      const last = rawLeads[rawLeads.length - 1]
      nextCursor = hasMore && last ? `${new Date(last.createdAt).getTime()}|${last._id.toString()}` : undefined
    } else if (leadIds) {
      rawLeads = await db.collection(config.dbCollection)
        .find(filter, findOptions)
        .sort(sortBy === 'lastContactAt'
          ? { lastContactAt: lastContactDirection === 'asc' ? 1 : -1, createdAt: -1 }
          : { kanbanColumn: 1, sortOrder: 1, createdAt: -1 })
        .toArray()
    } else if (sortBy === 'lastContactAt') {
      // Issue #433 — the last-contact ordering (dated first, dateless last)
      // is only decided by the comparator after dedup below, so this path
      // reads the full matching set and the page is sliced from the fully
      // ordered list further down. Paginating in the database first would
      // strand dateless leads on the wrong page: MongoDB orders missing
      // values first in an ascending sort.
      rawLeads = await db.collection(config.dbCollection)
        .find(filter, findOptions)
        .sort({ lastContactAt: lastContactDirection === 'asc' ? 1 : -1, createdAt: -1 })
        .toArray()
    } else {
      rawLeads = await db.collection(config.dbCollection)
        .find(filter, findOptions)
        .sort({ kanbanColumn: 1, sortOrder: 1, createdAt: -1 })
        .limit(limit)
        .skip(skip)
        .toArray()
      hasMore = skip + rawLeads.length < totalCount
    }

    // UI dedup: collapse duplicate fingerprints to the newest document per fingerprint
    const byFingerprint = new Map<string, any>()
    for (const lead of rawLeads) {
      const fp = lead.fingerprint || lead._id.toString()
      const existing = byFingerprint.get(fp)
      if (!existing || new Date(lead.createdAt) > new Date(existing.createdAt)) {
        byFingerprint.set(fp, lead)
      }
    }
    const dedupedLeads = leadIds
      ? (sortBy === 'lastContactAt'
          ? [...rawLeads].sort((a, b) => compareLeadsByLastContactAt(a, b, lastContactDirection))
          : rawLeads)
      : Array.from(byFingerprint.values())
          .sort((a, b) => sortBy === 'lastContactAt'
            ? compareLeadsByLastContactAt(a, b, lastContactDirection)
            : (b.createdAt ? new Date(b.createdAt).getTime() : 0) - (a.createdAt ? new Date(a.createdAt).getTime() : 0))

    // Issue #433 — the sortBy path read the full matching set above; its
    // page is sliced here, from the fully ordered list.
    const pagedLeads = !leadIds && sortBy === 'lastContactAt'
      ? dedupedLeads.slice(skip, skip + limit)
      : dedupedLeads
    if (!leadIds && sortBy === 'lastContactAt') {
      hasMore = skip + pagedLeads.length < dedupedLeads.length
    }

    return NextResponse.json({
      // contacts[] is the single source of truth for contact data — no more
      // top-level decision-maker fields to reconcile/blank (see lib/contacts.ts,
      // issue #45). A legacy stored document that still has the old fields
      // (pre-migration) simply has them ignored here, not read into the response.
      leads: pagedLeads.map((l) => {
        // A light list is returned as stored: normalizeLead() would fill the
        // fields not asked for with defaults (an empty contacts list reads as
        // "no contacts").
        if (fields) return pickListed(l, fields)
        const normalized = normalizeLead({ ...l, _id: l._id.toString() })
        normalized.contacts = dedupeContacts(normalized.contacts || [])
        // Issue 420: an omitted field is absent from the answer, not filled
        // again by normalizeLead() (techSignals defaults to [], consents is
        // rebuilt from contacts and submission history).
        if (listOmit) for (const f of listOmit.omit) delete normalized[f]
        return normalized
      }),
      brand,
      tenantId,
      returned: pagedLeads.length,
      total: totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit),
      hasMore,
      nextCursor,
    })
  } catch (error: any) {
    console.error('GET Error:', error)
    return NextResponse.json({ error: 'Failed to fetch leads' }, { status: 500 })
  }
}

// POST - Create new lead with dedup and scoring
//
// Issue #127: previously gated by requireApiKey alone (the research agent's
// exclusive write path — no browser UI ever created a lead). Switched to
// requireBrandAccessApi, matching PATCH/DELETE's existing dual-auth
// precedent (issue #104), so the new browser-side "Add Lead" flow
// (app/components/AddLeadModal.tsx) can create leads under the caller's own
// SSO session instead of needing to hold the API key client-side (which a
// browser can't do safely). The research agent's existing x-api-key calls
// are unaffected — requireBrandAccessApi checks that header first and
// short-circuits to authorized exactly as requireApiKey did, before ever
// touching the session-based fallback.
export async function POST(request: NextRequest) {
  try {
    const brand = await getBrand(request);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    const config = (await getBrandConfig(brand))!;
    const tenantId = getTenantId(request);

    if (!isMongoConfigured()) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
    }

    const body = await readBody(request)
    const forbiddenTerms = await getForbiddenTermsFor(brand);
    const validation = validateLeadPayload(body, brand, forbiddenTerms);
    if (!validation.valid) {
      return NextResponse.json({ error: 'Validation failed', details: validation.errors }, { status: 400 });
    }

    // Normalize address (org-level, unrelated to contacts[])
    if (body.address) {
      body.address = normalizeAddress(body.address, body.country || 'US')
    }

    const client = await getClientPromise()
    const db = client.db()

    const normalizedBody = normalizeLead(body)
    const normalizedWarnings = extractWarnings(normalizedBody)

    // Issue 385: reject self-referential leads whose website domain or
    // organization name belongs to the workspace itself (e.g. epsi.eu or
    // old.epsi.eu inside the EPSI/bozsik workspace).
    const workspaceSettings = await db.collection('company_settings').findOne(
      { brand, tenantId },
      { projection: { website: 1, companyName: 1 } }
    )
    const selfLeadCheck = detectWorkspaceSelfLead({
      leadName: normalizedBody.entity_name || normalizedBody.name || '',
      leadUrl: normalizedBody.url || '',
      workspaceWebsite: typeof workspaceSettings?.website === 'string' ? workspaceSettings.website : '',
      workspaceCompanyName: typeof workspaceSettings?.companyName === 'string' ? workspaceSettings.companyName : '',
      workspaceLabel: config.label,
    })
    if (selfLeadCheck.isSelfLead) {
      return NextResponse.json(
        {
          error: 'Workspace cannot add its own organization or website domain as a lead',
          details: selfLeadCheck,
        },
        { status: 422 }
      )
    }

    // contacts[] is the single source of truth for contact data — dedupeContacts
    // also applies per-contact phone/email formatting (lib/contacts.ts).
    // { verify: true } stamps lastVerifiedAt unconditionally — a brand-new
    // lead's contacts are fresh by definition (issue #66).
    normalizedBody.contacts = dedupeContacts(normalizedBody.contacts || [], { verify: true })
    // Issue #142 — kept in sync with contacts[] on every write path so
    // inbound-email reply matching can look a lead up by contact email
    // directly instead of scanning every lead's contacts[] array.
    const contactEmails = deriveContactEmails(normalizedBody.contacts)

    const fingerprint = buildFingerprint(
      normalizedBody.entity_name || normalizedBody.name || '',
      normalizedBody.url || '',
      normalizedBody.region || 'US'
    )

    // Match both exact tenantId and legacy docs without tenantId to prevent duplicates
    const existing = await db.collection(config.dbCollection).findOne({
      fingerprint,
      $or: [{ tenantId }, { tenantId: { $exists: false } }, { tenantId: 'default' }],
    })
    if (existing) {
      return NextResponse.json(
        { error: 'Duplicate lead detected', existing: { _id: existing._id, entity_name: existing.entity_name } },
        { status: 409 }
      )
    }

    // Issue 385: prevent subpage duplicates on the same normalized organization
    // host (e.g. sinn.international/about vs sinn.international/contact) for
    // top-level leads, while allowing explicit multi-unit child records that
    // specify parentOrgId or businessUnitCode.
    if (!normalizedBody.parentOrgId && !normalizedBody.businessUnitCode) {
      const candidateHost = normalizeLeadHost(normalizedBody.url)
      if (candidateHost) {
        const hostPattern = new RegExp(
          `^https?:\\/\\/(?:www\\.)?${escapeRegexLiteral(candidateHost)}(?:[/:?#]|$)`,
          'i'
        )
        const hostCandidates = await db
          .collection(config.dbCollection)
          .find(
            {
              url: { $regex: hostPattern },
              $or: [{ tenantId }, { tenantId: { $exists: false } }, { tenantId: 'default' }],
            },
            { projection: { _id: 1, entity_name: 1, url: 1, parentOrgId: 1, businessUnitCode: 1 } }
          )
          .limit(10)
          .toArray()
        const sameHostLead = hostCandidates.find(
          (doc: any) =>
            !doc.parentOrgId &&
            !doc.businessUnitCode &&
            normalizeLeadHost(doc.url) === candidateHost
        )
        if (sameHostLead) {
          return NextResponse.json(
            {
              error: 'Duplicate lead domain detected',
              existing: {
                _id: sameHostLead._id,
                entity_name: sameHostLead.entity_name,
                url: sameHostLead.url,
              },
            },
            { status: 409 }
          )
        }
      }
    }

    // Hard-enforce no duplicate fingerprints for this tenant.
    // The schema index is currently non-unique, so we dedupe here before insert.
    const duplicateCandidates = await db.collection(config.dbCollection)
      .find({ fingerprint, tenantId })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray()
    if (duplicateCandidates.length > 1) {
      const keep = duplicateCandidates[0]
      const removeIds = duplicateCandidates.slice(1).map((d: any) => d._id)
      await db.collection(config.dbCollection).deleteMany({ _id: { $in: removeIds } })
      console.warn(`Deduplicated ${removeIds.length} duplicate lead(s) for fingerprint=${fingerprint}`)
    }

    const impact = normalizedBody.ice?.impact || normalizedBody.impact || 5
    const confidence = normalizedBody.ice?.confidence || normalizedBody.confidence || 5
    const ease = computeEase(normalizedBody)

    const iceScore = computeIceScore(impact, confidence, ease)
    const scoreProfile = buildScoreProfile(impact, confidence, ease)

    // Issue #391: a lead needs at least one way to reach the organisation, not a named person.
    // contacts[] holds people only (dedupeContacts drops an entry with no name), so an
    // organisation's own email or phone arrives as general_contact.
    if (!hasContactDetail(normalizedBody)) {
      return NextResponse.json(
        {
          error: 'Quality gate: a lead needs at least one contact detail',
          details: {
            requirement: 'At least one contact with a name, an email or a phone, or a general contact',
          },
        },
        { status: 422 }
      )
    }

    const kanbanColumn = normalizedBody.kanbanColumn || deriveKanbanColumn(iceScore)

    const count = await db.collection(config.dbCollection).countDocuments({ kanbanColumn, tenantId })

    // Firmographic-tiered ticket-size estimate (issue #79) — computed
    // synchronously (a small in-process company_settings lookup, not an
    // outbound network call, unlike the fire-and-forget checks below) so
    // the very first read of this lead already carries a real estimate
    // rather than the free-written estimated_annual_revenue_usd value.
    const ticketSizeEstimate = await computeTicketSizeForLead(db, brand, tenantId, {
      size: normalizedBody.size,
      estimated_participants: Number(normalizedBody.estimated_participants) || undefined,
      region: normalizedBody.region,
    })

    const resolvedSource =
      typeof normalizedBody.source === 'string' && normalizedBody.source.trim()
        ? normalizedBody.source.trim()
        : request.headers.get('x-api-key')
        ? 'discovery-cron'
        : 'manual'
    const isResearchAgent = isAutomatedResearchWrite({
      hasMachineApiKey: Boolean(request.headers.get('x-api-key')),
      source: resolvedSource,
    })

    const newLead = {
      id: Date.now(),
      region: normalizedBody.region || 'US',
      // Validated as a required field by validateLeadPayload() above but,
      // until now, never actually persisted here — every lead ever created
      // through this route silently lost its country. Confirmed by reading
      // this object literal against the Lead type (types.ts) and by real
      // production data (app/detail.tsx's Badge always rendered "—").
      country: normalizedBody.country || '',
      entity_name: normalizedBody.entity_name || normalizedBody.name,
      url: normalizedBody.url || '',
      companyLinkedin: normalizedBody.companyLinkedin || '',
      companyPhone: normalizedBody.companyPhone ? normalizePhone(normalizedBody.companyPhone) : '',
      contacts: normalizedBody.contacts || [],
      contactEmails,
      address: normalizedBody.address || '',
      general_contact: normalizedBody.general_contact || '',
      size: normalizedBody.size || '',
      industry: normalizedBody.industry || '',
      sport_or_sector: normalizedBody.sport_or_sector || '',
      level_league: normalizedBody.level_league || '',
      [PRO_FIELD]: normalizedBody[PRO_FIELD] || [],
      [CON_FIELD]: normalizedBody[CON_FIELD] || [],
      value_proposition: normalizedBody.value_proposition || '',
      recommended_tier: normalizedBody.recommended_tier || '',
      estimated_participants: Number(normalizedBody.estimated_participants) || 0,
      estimated_annual_revenue_usd: Number(normalizedBody.estimated_annual_revenue_usd) || 0,
      revenue_model: normalizedBody.revenue_model || '',
      product_fit_notes: normalizedBody.product_fit_notes || '',
      pricingByCompany: normalizedBody.pricingByCompany || {},
      ticketSizeEstimate,
      status: normalizedBody.status || 'new',
      notes: normalizedBody.notes || '',
      tags: normalizedBody.tags || [],
      deals: [],
      checklist: [],
      // Issue #123 & #359 — defaults to 'manual' for browser sessions and
      // 'discovery-cron' when created via machine API key with no explicit source.
      source: resolvedSource,
      ...(isResearchAgent || typeof normalizedBody.lastResearchedAt === 'string'
        ? {
            lastResearchedAt:
              typeof normalizedBody.lastResearchedAt === 'string' && normalizedBody.lastResearchedAt.trim()
                ? normalizedBody.lastResearchedAt.trim()
                : new Date().toISOString(),
          }
        : {}),
      // Per-field provenance for scalar lead fields (issue #188), collapsed per
      // (field, method) and capped at 60. Contact provenance is not here — it
      // rides on each contact in `contacts` above, since contacts[] is
      // reindexed on every write and a positional path can't stay correct.
      fieldVerifications: normalizeFieldVerifications(normalizedBody.fieldVerifications),

      kanbanColumn,
      sortOrder: count * 100,
      fingerprint,
      tenantId,
      ice: { impact, confidence, ease },
      scoreProfile,
      normalizationWarnings: normalizedWarnings,

      feedbackScore: 0,
      declineCount: 0,
      acceptanceCount: 0,

      createdAt: new Date(),
      updatedAt: new Date(),
    }

    const result = await db.collection(config.dbCollection).insertOne(newLead)

    if (isResearchAgent) {
      void recordResearchTelemetryRun(db, {
        brand,
        tenantId,
        operation: 'discovery',
        status: 'succeeded',
        leadId: result.insertedId.toString(),
        entityName: newLead.entity_name,
      }).catch((err) => console.error('[API:leads] research telemetry write failed', err))
    }

    if (normalizedWarnings.length > 0) {
      console.warn('Lead created with normalization warnings', normalizedWarnings)
    }

    // Fire-and-forget MX-based deliverability check (issue #67) — never
    // awaited, so a DNS timeout/outage can't delay or fail lead creation.
    // Results land asynchronously via a background write-back; the response
    // below is unaffected either way.
    void verifyLeadContactsAsync(db, config.dbCollection, result.insertedId, (newLead.contacts || []).map((c: any) => c.email))

    // Fire-and-forget, SSRF-guarded homepage tech-stack scan (issue #69) —
    // same non-blocking contract as the email check above: never awaited,
    // a slow/hanging/blocked third-party site can never delay or fail lead
    // creation.
    if (newLead.url) {
      void scanLeadTechStackAsync(db, config.dbCollection, result.insertedId, newLead.url)
    }

    await db.collection('outcomelogs').insertOne({
      leadId: result.insertedId.toString(),
      action: 'CREATE',
      outcomeType: 'CREATE',
      outcomeValue: `Created ${kanbanColumn}`,
      actorType: 'USER',
      actedBy: 'webapp-user',
      beforeState: {},
      afterState: {
        entity_name: newLead.entity_name,
        kanbanColumn,
        iceScore,
      },
      createdAt: new Date(),
      tenantId,
    })

    // Automation rules (issue #201) — evaluated synchronously at this real
    // write point, after the lead is fully persisted. Caught here so a rule
    // misconfiguration can never fail lead creation itself. A matching rule
    // writes directly to the lead document (a separate update from the
    // insertOne above), so the response re-reads the lead afterward rather
    // than returning the pre-automation in-memory `newLead` — otherwise the
    // caller's own immediate response would silently disagree with what a
    // subsequent GET returns.
    let responseLead: Record<string, any> = { ...newLead, _id: result.insertedId, tenantId }
    try {
      const { evaluateEventRules } = await import('../../lib/automation-store')
      await evaluateEventRules(db, brand, tenantId, 'lead_created', result.insertedId.toString(), config.dbCollection)
      const freshLead = await db.collection(config.dbCollection).findOne({ _id: result.insertedId })
      if (freshLead) responseLead = freshLead
    } catch (error) {
      console.error('[API:leads] automation rule evaluation failed', { brand, tenantId, leadId: result.insertedId.toString(), error })
    }

    // Outbound webhooks (issue #210 sub-issue #219) — enqueue-only (no
    // outbound HTTP happens here), so this can never add latency to lead
    // creation. Caught so a webhook-store issue can never fail the create
    // itself, matching the automation-rules try/catch just above.
    try {
      const { emitWebhookEvent } = await import('../../lib/webhook-store')
      await emitWebhookEvent(db, brand, 'lead.created', { leadId: result.insertedId.toString(), tenantId, lead: normalizeLead({ ...responseLead, _id: result.insertedId.toString() }) })
    } catch (error) {
      console.error('[API:leads] webhook emission failed', { brand, tenantId, leadId: result.insertedId.toString(), error })
    }

    return NextResponse.json({
      success: true,
      lead: responseLead
    }, { status: 201 })

  } catch (error: any) {
    console.error('POST Error:', error)
    return NextResponse.json(
      { error: 'Failed to create lead' },
      { status: 500 }
    )
  }
}

// PATCH - Handle actions: ACCEPT, DECLINE, MODIFY, PIN, REQUEST_REFRESH, COLUMN_MOVE, RESCAN_TECH, ASSIGN, SET_FORECAST_CATEGORY, COLUMN_REORDER
//
// No requireApiKey guard here (issue #91's real root cause): this is the
// exclusive write path for every lead action button in the browser UI
// (app/detail.tsx, app/kanban.tsx, app/sales/[brand]/sales-page-client.tsx's
// handleAction) — none of which have ever sent an x-api-key header, since a
// browser has no way to hold that secret safely without a login system.
// Issue #104: gated by requireBrandAccessApi instead — the browser already
// carries the SSO session cookie automatically, so this checks that instead
// of an API key. POST also moved to this same combined guard as of issue
// #127, once the browser gained its own lead-creation UI (previously POST
// was create-only via the research agent's API key, so a stricter
// requireApiKey-only guard was sufficient).
export async function PATCH(request: NextRequest) {
  const requestId = generateRequestId();

  try {
    const brand = await getBrand(request);
    if (!brand) return NextResponse.json({ error: 'Invalid brand' }, { status: 400 });
    const authError = await requireBrandAccessApi(request, brand);
    if (authError) return authError;

    const tenantId = getTenantId(request);

    const body = await readBody(request)
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'Missing id', requestId }, { status: 400 })
    }

    const action = String(body.action || '').toUpperCase()
    const allowed = new Set(['ACCEPT', 'DECLINE', 'MODIFY', 'PIN', 'REQUEST_REFRESH', 'COLUMN_MOVE', 'RESCAN_TECH', 'ASSIGN', 'SET_FORECAST_CATEGORY', 'COLUMN_REORDER'])
    if (!allowed.has(action)) {
      return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 })
    }

    // Lead ownership — resolved separately from requireBrandAccessApi above
    // (which only returns a NextResponse-or-null, discarding the claims it
    // verified) rather than changing that shared guard's return contract,
    // which every other brand-scoped route also depends on. Only actually
    // needed by ASSIGN and the outcomelogs actor stamp; every other action
    // ignores actorId/actorEmail exactly as before this change.
    const idToken = request.cookies.get('sso_id_token')?.value
    const claims = await resolveSessionFromIdToken(idToken)

    const result = await executeLeadAction({
      leadId: id,
      action: action as any,
      brand,
      tenantId,
      payload: body,
      actorId: claims?.sub,
      actorEmail: claims?.email,
    })

    if (!result.success) {
      return NextResponse.json({ error: result.error || 'Action failed', requestId }, { status: result.status || 400 })
    }

    return NextResponse.json({ success: true, lead: result.lead, requestId })
  } catch (error: any) {
    console.error('PATCH Error:', error)
    return NextResponse.json(
      { error: 'Failed to update lead', requestId },
      { status: 500 }
    )
  }
}

export const dynamic = 'force-dynamic';
