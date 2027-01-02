import { getBrandConfig, getForbiddenTermsFor, PRO_FIELD, CON_FIELD } from './brand'
import { normalizeLead } from './normalize-lead'
import { validatePatchPayload } from '../../lib/validate-lead'
import { isMongoConfigured } from '../../lib/mongodb'
import { tenantFilter as buildTenantFilter } from '../../lib/tenant'
import { dedupeContacts, deriveContactEmails, normalizeContact, normalizePhone, contactKey, verifiableFieldsDiffer, findContactMatchIndex } from '../../lib/contacts'
import { scanTechStack } from '../../lib/tech-stack-scan'
import { computeTicketSizeForLead } from './ticket-size-store'
import { createManualTicketSizeOverride } from '../../lib/ticket-size'
import { defaultRevenueTargetCurrency } from './sales-settings'
import { checkStageGate, formatStageGateError } from '../../lib/stage-gate'
import { isAutoManagedColumn } from '../../lib/kanban-column'
import { computeReorderSortOrder, NEEDS_RESEQUENCE } from '../../lib/kanban-reorder'
import { sanitizeDeals } from '../../lib/deals'
import type { ProductPriceLookup } from '../../lib/deals'
import { sanitizeChecklist } from '../../lib/checklist'
import { generateClassificationTags, buildMergeKey } from '../../lib/lead-classification'
import { isForecastCategory } from '../../lib/forecast-category'
import { nextVenueConfirmation } from '../../lib/venue-confirmation'
import { carriedExternalPriority, carriedLastContactAt } from '../../lib/lead-external-fields'

export type LeadActionInput = {
  brand: string
  tenantId: string
  leadId: string
  action: 'ACCEPT' | 'DECLINE' | 'MODIFY' | 'PIN' | 'REQUEST_REFRESH' | 'COLUMN_MOVE' | 'RESCAN_TECH' | 'ASSIGN' | 'UNDO_BULK' | 'SET_FORECAST_CATEGORY' | 'COLUMN_REORDER'
  payload: Record<string, any>
  // Lead ownership (issue: CRM Lead ownership) — the real actor's identity,
  // resolved server-side from the caller's verified session
  // (lib/session.ts's SsoIdTokenClaims) by the route handler and threaded
  // through here so ASSIGN and the outcomelogs audit trail can stamp a real
  // ssoUserId instead of the 'webapp-user' placeholder. Undefined for the
  // x-api-key (research agent) path, which never calls ASSIGN.
  actorId?: string
  actorEmail?: string
}

export type LeadActionResult = {
  success: boolean
  lead?: Record<string, any>
  error?: string
  requestId?: string
  // Lead ownership (issue #198) — every other failure in this function is a
  // generic 400 (the route handler's own long-standing default for "the
  // action couldn't be applied"). The canAssign() rejection is a real
  // authorization failure (issue #198's own acceptance criteria: "cross-user
  // assignment by a non-admin returns 403"), so it's the one case that
  // overrides that default. Optional and unused by every other branch —
  // 400 remains the default for everything that doesn't set this.
  status?: number
}

export async function executeLeadAction(input: LeadActionInput): Promise<LeadActionResult> {
  const { brand, tenantId, leadId, action, payload, actorId, actorEmail } = input
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`

  if (!isMongoConfigured()) {
    return { success: false, error: 'Database not configured', requestId }
  }

  const config = (await getBrandConfig(brand))!

  const client = await (await import('../../lib/mongodb')).getClientPromise()
  const db = client.db()
  const { ObjectId } = await import('mongodb')

  const tenantFilter = buildTenantFilter(tenantId)

  const existing = await db.collection(config.dbCollection).findOne({ _id: new ObjectId(leadId), ...tenantFilter })
  if (!existing) return { success: false, error: 'Lead not found', requestId }

  // Issue 245 — allow custom stage keys from pipelines configured for this brand/tenant
  let allowedColumns: string[] | undefined
  if (action === 'COLUMN_MOVE' && typeof payload.kanbanColumn === 'string') {
    const requestedCol = payload.kanbanColumn.trim().toUpperCase()
    const standardCols = new Set(['DISCOVERED', 'QUALIFIED', 'ENGAGED', 'PROPOSAL', 'WON', 'LOST', 'BACKLOG'])
    if (requestedCol && !standardCols.has(requestedCol)) {
      const customPipe = await db.collection('pipelines').findOne(
        { brand, ...tenantFilter, 'stages.key': requestedCol },
        { projection: { _id: 1 } }
      )
      if (customPipe) {
        allowedColumns = [requestedCol]
      }
    }
  }

  const forbiddenTerms = await getForbiddenTermsFor(brand)
  const validation = validatePatchPayload({ action, ...payload }, brand, forbiddenTerms, { allowedColumns })
  if (!validation.valid) return { success: false, error: validation.errors.join('; '), requestId }

  const normalizedBody = normalizeLead({ ...existing, ...payload, action }, { allowedColumns })
  const updateData: Record<string, any> = { updatedAt: new Date() }
  let outcomeValue: string = action

  // Issue #72: hard block, no bypass. Checked against normalizedBody (already
  // existing+payload merged), so a same-request field edit can satisfy the
  // gate, not just pre-existing lead state. DISCOVERED/QUALIFIED stay
  // auto-managed (lib/kanban-column.ts) and are never gated; WON/LOST are
  // terminal and not gated either.
  const destinationColumn = action === 'PIN' ? 'ENGAGED' : action === 'COLUMN_MOVE' ? normalizedBody.kanbanColumn : null
  if (destinationColumn) {
    const gate = checkStageGate(destinationColumn, normalizedBody)
    if (!gate.allowed) {
      return { success: false, error: formatStageGateError(destinationColumn, gate.missing), requestId }
    }
  }

  if (action === 'COLUMN_MOVE') {
    const now = new Date()
    updateData.kanbanColumn = normalizedBody.kanbanColumn
    updateData.sortOrder = normalizedBody.sortOrder || 0
    updateData.manualLaneOverrideAt = now
    // 24h cooldown: a drag-and-drop move to an arbitrary column is a lighter-weight
    // signal than an explicit PIN below, so it protects the lead from auto-reclassification
    // for a shorter window.
    updateData.manualLaneCooldownUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000)
    updateData.manualLaneFloorColumn = normalizedBody.kanbanColumn
    updateData.manualLaneOverrideBy = normalizedBody.manualLaneOverrideBy || 'webapp-user'
    outcomeValue = `Moved to ${normalizedBody.kanbanColumn}`
  }

  // Same-column drag reorder (issue #208). Never touches kanbanColumn or any
  // manualLane* field — this is a pure ordinal-position change within
  // whatever column the lead is already in. isAutoManagedColumn() is a
  // defensive server-side re-check: app/kanban.tsx already blocks a drag
  // into this branch for DISCOVERED/QUALIFIED client-side, since those two
  // columns ignore sortOrder entirely (ICE-score sorted, lib/kanban-column.ts).
  if (action === 'COLUMN_REORDER') {
    if (isAutoManagedColumn(existing.kanbanColumn)) {
      return { success: false, error: 'This column is sorted automatically by lead score', requestId }
    }

    const column = existing.kanbanColumn
    const rawPrevId = typeof payload.prevLeadId === 'string' ? payload.prevLeadId : null
    const rawNextId = typeof payload.nextLeadId === 'string' ? payload.nextLeadId : null

    // Looked up fresh, scoped to the same tenant/brand collection as the
    // dragged lead itself — never trusted from client-sent numbers. A
    // stale reference (deleted, moved to a different column since drag
    // start, or belonging to another tenant) resolves to `null` and falls
    // back to the appropriate boundary case rather than blocking the
    // reorder or leaking whether a foreign-tenant id exists (issue #208 §15/§17).
    const [prevLead, nextLead] = await Promise.all([
      rawPrevId && ObjectId.isValid(rawPrevId)
        ? db.collection(config.dbCollection).findOne({ _id: new ObjectId(rawPrevId), ...tenantFilter }, { projection: { sortOrder: 1, kanbanColumn: 1 } })
        : null,
      rawNextId && ObjectId.isValid(rawNextId)
        ? db.collection(config.dbCollection).findOne({ _id: new ObjectId(rawNextId), ...tenantFilter }, { projection: { sortOrder: 1, kanbanColumn: 1 } })
        : null,
    ])

    const prevSortOrder = prevLead && prevLead.kanbanColumn === column && typeof prevLead.sortOrder === 'number' ? prevLead.sortOrder : null
    const nextSortOrder = nextLead && nextLead.kanbanColumn === column && typeof nextLead.sortOrder === 'number' ? nextLead.sortOrder : null

    let newSortOrder = computeReorderSortOrder(prevSortOrder, nextSortOrder)

    if (newSortOrder === NEEDS_RESEQUENCE) {
      // Degenerate fractional-indexing case (dozens of consecutive reorders
      // landing between the same two neighbors, exhausting float64
      // precision) — self-heals the whole column in one bounded bulk write.
      // A targeted full-column query (not limited to whatever page is
      // loaded client-side), since resequencing must be correct for the
      // whole column, not just the currently-paged slice (issue #208 §16).
      const columnLeads = await db.collection(config.dbCollection)
        .find({ kanbanColumn: column, ...tenantFilter }, { projection: { _id: 1 } })
        .sort({ sortOrder: -1, createdAt: -1 })
        .toArray()

      const withoutDragged = columnLeads.filter((l: any) => l._id.toString() !== leadId)

      let insertAt: number
      if (rawNextId) {
        const idx = withoutDragged.findIndex((l: any) => l._id.toString() === rawNextId)
        insertAt = idx === -1 ? withoutDragged.length : idx
      } else if (rawPrevId) {
        const idx = withoutDragged.findIndex((l: any) => l._id.toString() === rawPrevId)
        insertAt = idx === -1 ? 0 : idx + 1
      } else {
        insertAt = 0
      }

      const reindexed = [...withoutDragged.slice(0, insertAt), { _id: new ObjectId(leadId) }, ...withoutDragged.slice(insertAt)]
      const bulkOps = reindexed.map((l: any, i: number) => ({
        updateOne: {
          filter: { _id: l._id },
          update: { $set: { sortOrder: (reindexed.length - i) * 1_000_000 } },
        },
      }))
      await db.collection(config.dbCollection).bulkWrite(bulkOps)
      newSortOrder = (reindexed.length - insertAt) * 1_000_000
    }

    updateData.sortOrder = newSortOrder
    outcomeValue = `Reordered within ${column}`
  }

  // Lead ownership (issue: CRM Lead ownership) — set/clear Lead.assignedTo.
  // ASSIGN is session-gated by definition (see route handler): it requires
  // a real actorId, never falls back to the x-api-key/'webapp-user' path,
  // since "who is allowed to assign this to whom" has no meaning without a
  // real caller identity to check a role against.
  if (action === 'ASSIGN') {
    if (!actorId) {
      return { success: false, error: 'ASSIGN requires an authenticated session', requestId }
    }

    const { canAssign } = await import('../../lib/lead-assignment')
    const { getUserAccess, getRoleForBrand, isSuperAdminEmail } = await import('../../lib/sso-access')

    const rawTarget = payload.assignedTo
    const targetAssignedTo = rawTarget === null || rawTarget === undefined ? null : String(rawTarget)
    const currentAssignedTo: string | null = existing.assignedTo ?? null

    const actorRecord = (await getUserAccess(db, actorId)) || (actorEmail ? await getUserAccess(db, actorEmail) : null)
    const isSuper = isSuperAdminEmail(actorEmail)
    const actorBrandRole = isSuper ? 'admin' : getRoleForBrand(actorEmail, actorRecord?.orgAccess, brand)

    if (!canAssign(actorId, actorBrandRole, targetAssignedTo, currentAssignedTo) && !isSuper) {
      return { success: false, error: 'Only a brand admin can assign this lead to another user', requestId, status: 403 }
    }

    if (targetAssignedTo === null) {
      updateData.assignedTo = null
      updateData.assignedToEmail = null
      outcomeValue = 'Unassigned'
    } else {
      let targetUser = await getUserAccess(db, targetAssignedTo)
      if (!targetUser && targetAssignedTo.includes('@')) {
        targetUser = await getUserAccess(db, targetAssignedTo.toLowerCase())
      }
      const resolvedEmail = targetUser?.email || (targetAssignedTo.includes('@') ? targetAssignedTo : null)
      if (!targetUser && !resolvedEmail) {
        return { success: false, error: 'Unknown user', requestId }
      }
      updateData.assignedTo = targetUser?.ssoUserId || targetAssignedTo
      updateData.assignedToEmail = resolvedEmail
      outcomeValue = `Assigned to ${resolvedEmail || targetAssignedTo}`
    }
    updateData.assignedAt = new Date()
    updateData.assignedBy = actorId
  }

  // Forecast category override (issue #204) — sticky, mirrors
  // ticketSizeEstimate's manual_override precedent (issue #86): a rep's
  // explicit classification takes precedence over the stage-derived default
  // and survives every later kanbanColumn move until explicitly cleared. No
  // hard actorId requirement (unlike ASSIGN) — the fallback 'webapp-user'
  // stamp matches every other non-ownership action's audit-trail
  // convention, since "which forecast bucket is this deal in" carries no
  // cross-user authorization concern the way reassigning a lead does.
  if (action === 'SET_FORECAST_CATEGORY') {
    const raw = payload.forecastCategory
    if (raw === null) {
      updateData.forecastCategory = null
      updateData.forecastCategoryOverriddenBy = null
      updateData.forecastCategoryOverriddenAt = null
      outcomeValue = 'Forecast category override cleared'
    } else if (isForecastCategory(raw)) {
      updateData.forecastCategory = raw
      updateData.forecastCategoryOverriddenBy = actorId || 'webapp-user'
      updateData.forecastCategoryOverriddenAt = new Date()
      outcomeValue = `Forecast category set to ${raw}`
    } else {
      return { success: false, error: 'forecastCategory must be one of: pipeline, best_case, commit, closed, or null to clear', requestId }
    }
  }

  // Issue #108: acceptanceCount/declineCount/feedbackScore are incremented
  // via Mongo's atomic $inc (below), not read-then-write in JS — two
  // concurrent actions on the same lead (e.g. a retried tap) previously both
  // read the same starting value and both wrote the same +1, silently
  // losing one increment.
  const incData: Record<string, number> = {}

  // Bulk actions v2 (issue #203) — reverses a completed bulk action via the
  // exact same validated write path every other action already goes
  // through (never a raw Mongo write from the undo route), per the issue's
  // own "undo is not a privileged bypass path" constraint. The CAS check
  // (comparing the lead's current state to what the original bulk action
  // left it in) already ran in app/api/leads/bulk/undo/route.ts before this
  // is ever called — restoreFields is an already-known-good prior snapshot,
  // not new user input, so (unlike every other action) this deliberately
  // skips re-deriving updateData from normalizedBody: it applies exactly
  // the captured before-values verbatim.
  if (action === 'UNDO_BULK') {
    const restoreFields = payload.restoreFields && typeof payload.restoreFields === 'object' ? payload.restoreFields : {}
    Object.assign(updateData, restoreFields)
    if (payload.restoreInc && typeof payload.restoreInc === 'object') {
      Object.assign(incData, payload.restoreInc)
    }
    outcomeValue = `Undo of ${typeof payload.originalAction === 'string' ? payload.originalAction : 'bulk action'}`
  }

  if (action === 'ACCEPT') {
    const currentCol = String(existing.kanbanColumn || 'DISCOVERED').toUpperCase()
    updateData.status = 'qualified'
    incData.acceptanceCount = 1
    incData.feedbackScore = 1
    if (currentCol === 'DISCOVERED' || currentCol === 'BACKLOG') {
      const now = new Date()
      updateData.kanbanColumn = 'QUALIFIED'
      updateData.manualLaneOverrideAt = now
      updateData.manualLaneCooldownUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000)
      updateData.manualLaneFloorColumn = 'QUALIFIED'
      updateData.manualLaneOverrideBy = actorEmail || actorId || 'webapp-user'
      outcomeValue = 'Accepted — moved to QUALIFIED'
    }
  }

  if (action === 'DECLINE') {
    updateData.status = 'lost'
    updateData.kanbanColumn = 'LOST'
    updateData.declineReason = normalizedBody.declineReason || 'OTHER'
    updateData.declinedAt = new Date()
    incData.declineCount = 1
    incData.feedbackScore = -1
    outcomeValue = normalizedBody.declineReason || 'DECLINED'
  }

  if (action === 'MODIFY') {
    const fields = ['entity_name', 'url', 'companyLinkedin', 'companyPhone', 'country', 'address', 'general_contact', 'size', 'industry',
                    'sport_or_sector', 'level_league', 'value_proposition', 'notes', 'tags',
                    'actualDealValueUsd', 'source',
                    // Controlled sports-industry taxonomy (rulebook v1.0,
                    // 2026-07-28) — classificationTags/mergeKey excluded,
                    // always server-generated below, same as PUT
                    // /api/leads/[id]'s own convention.
                    'sportCode', 'orgTypeCode', 'businessUnitCode', 'genderCode',
                    'demographicCodes', 'competitionLevelCode', 'cityName',
                    'parentOrgId', 'parentOrgName', 'relationshipToParent',
                    'canonicalLeadName', 'classificationConfidence', 'classificationEvidence']
    fields.forEach(field => {
      if (normalizedBody[field] !== undefined) updateData[field] = normalizedBody[field]
    })
    if (typeof updateData.companyPhone === 'string' && updateData.companyPhone.trim()) {
      updateData.companyPhone = normalizePhone(updateData.companyPhone)
    }
    // A fact the venue confirmed goes back to its racket.land listing (issue #411). Only a signed-in
    // person can say so, and an edit before it is sent takes the earlier word back.
    if (payload.venueConfirmed !== undefined || existing.venueConfirmation) {
      const racketLand = (await getBrandConfig('racket-land'))?.dbCollection === config.dbCollection
      const confirmed = nextVenueConfirmation({
        asked: payload.venueConfirmed,
        url: updateData.url ?? existing.url,
        companyPhone: payload.companyPhone ?? existing.companyPhone,
        lead: existing, racketLand, actor: actorEmail || actorId, now: new Date(),
      })
      if ('error' in confirmed) return { success: false, error: confirmed.error, requestId, status: confirmed.status }
      if (confirmed.value) updateData.venueConfirmation = confirmed.value
      for (const field of ['website', 'phone'] as const) {
        const fact = confirmed.value?.[field]
        if (fact?.state === 'waiting') updateData[field === 'website' ? 'url' : 'companyPhone'] = fact.value
      }
    }
    // The real, closed contract value once a lead is WON (issue #83) — coerced
    // to a real number here, the same corruption class the ice-field fix
    // (2.4.8) and PUT's own explicit `ice` coercion already guard against;
    // normalizeLead() has no special-case for this field, so without this it
    // would pass through as whatever type the client sent.
    if (updateData.actualDealValueUsd !== undefined) {
      const coerced = Number(updateData.actualDealValueUsd)
      updateData.actualDealValueUsd = Number.isFinite(coerced) ? coerced : undefined
    }
    // Carried provenance fields (issue #433) use the import route's
    // validators: a valid value in the payload replaces the stored one;
    // an absent or malformed one leaves the stored value untouched.
    const patchedLastContactAt = carriedLastContactAt(payload.lastContactAt)
    if (patchedLastContactAt !== undefined) updateData.lastContactAt = patchedLastContactAt
    const patchedExternalPriority = carriedExternalPriority(payload.externalPriority)
    if (patchedExternalPriority !== undefined) updateData.externalPriority = patchedExternalPriority
    // Manual ticket-size override (issue #86) — a rep's direct knowledge of a
    // specific deal takes precedence over the firmographic model. Requires a
    // non-empty reason (mirrors DECLINE's own required declineReason) so
    // #83's calibration report can see how often and why humans override the
    // model; a request with an expected value but no reason is silently
    // ignored (not applied, not erroring) rather than storing an
    // unaccountable override — the same "never fabricate/never corrupt"
    // contract as every other sanitizer in this codebase.
    const wantsOverride = normalizedBody.manualTicketSizeExpected !== undefined
      && normalizedBody.manualTicketSizeExpected !== null
      && normalizedBody.manualTicketSizeExpected !== ''
    const wantsClearOverride = normalizedBody.clearManualTicketSizeOverride === true

    if (wantsOverride) {
      const coercedExpected = Number(normalizedBody.manualTicketSizeExpected)
      const reason = typeof normalizedBody.manualTicketSizeReason === 'string' ? normalizedBody.manualTicketSizeReason.trim() : ''
      if (Number.isFinite(coercedExpected) && coercedExpected > 0 && reason) {
        const currency = existing.ticketSizeEstimate?.currency || defaultRevenueTargetCurrency(config.currency)
        updateData.ticketSizeEstimate = createManualTicketSizeOverride(
          { expected: coercedExpected, reason, overriddenBy: 'webapp-user' },
          currency
        )
        outcomeValue = `Manual ticket-size override: ${reason}`
      }
    } else if (wantsClearOverride) {
      // Reverts to the modeled estimate immediately, regardless of whether
      // `size` also changed in this same request.
      updateData.ticketSizeEstimate = await computeTicketSizeForLead(db, brand, tenantId, {
        size: updateData.size !== undefined ? updateData.size : existing.size,
        estimated_participants: existing.estimated_participants,
        region: existing.region,
      })
      outcomeValue = 'Manual ticket-size override cleared'
    } else if (
      updateData.size !== undefined
      && updateData.size !== existing.size
      && existing.ticketSizeEstimate?.method !== 'manual_override'
    ) {
      // Change-triggered ticket-size recompute (issue #82) — a size-tier edit
      // is exactly the kind of firmographic change that invalidates the
      // stored ticketSizeEstimate; recomputed inline (cheap, in-process, no
      // reason to defer) rather than waiting for the weekly cron sweep or a
      // Sales Settings save. estimated_participants isn't in MODIFY's own
      // field whitelist above, so the existing stored value is reused as-is.
      // Skipped when an active manual override exists (issue #86) — an
      // override permanently exempts the lead from this recompute until
      // explicitly cleared via wantsClearOverride above.
      updateData.ticketSizeEstimate = await computeTicketSizeForLead(db, brand, tenantId, {
        size: updateData.size,
        estimated_participants: existing.estimated_participants,
        region: existing.region,
      })
    }
    // Previously MODIFY had no way to touch contacts[] at all — the only path
    // that could write it was PUT. Added so decision-maker status (a flag on a
    // contact, not a top-level field — see lib/contacts.ts, issue #45) can
    // actually be edited via the same action the detail modal already uses.
    if (Array.isArray(normalizedBody.contacts)) {
      // Unlike POST/PUT, MODIFY is not necessarily a re-verification event —
      // handleModify() in app/detail.tsx sends the whole contacts[] array on
      // every save, even for unrelated field edits (e.g. a notes typo fix).
      // Only stamp lastVerifiedAt for a contact whose verifiable fields
      // (email/phone/linkedin/title/role) actually differ from what's
      // already stored for that same dedup key — everything else keeps its
      // prior timestamp (issue #66).
      const now = new Date()
      const existingByKey = new Map<string, ReturnType<typeof normalizeContact>>()
      dedupeContacts(existing.contacts).forEach((c) => existingByKey.set(contactKey(c), c))
      const existingList = dedupeContacts(existing.contacts)
      const stamped = normalizedBody.contacts.map((raw: Record<string, any>) => {
        const normalized = normalizeContact(raw)
        const key = contactKey(normalized)
        const match = key ? existingByKey.get(key) : undefined
        const changed = verifiableFieldsDiffer(match, normalized)
        // Issue #413: a person signed in and changed these fields, so each changed field is recorded as
        // set by a user. Only the session path has an actorId; the x-api-key path records nothing here.
        let fieldVerifications = raw.fieldVerifications
        if (actorId) {
          const priorAt = findContactMatchIndex(existingList, normalized)
          const prior = priorAt === -1 ? undefined : existingList[priorAt]
          const edited = (['email', 'phone', 'linkedin', 'title', 'role'] as const)
            .filter((f) => normalized[f] && normalized[f] !== (prior?.[f] ?? ''))
          if (edited.length > 0) {
            fieldVerifications = [
              ...(Array.isArray(raw.fieldVerifications) ? raw.fieldVerifications : []),
              ...edited.map((field) => ({ field, method: 'user', verifiedAt: now.toISOString() })),
            ]
          }
        }
        return {
          ...raw,
          ...(fieldVerifications !== undefined ? { fieldVerifications } : {}),
          lastVerifiedAt: changed ? now.toISOString() : match?.lastVerifiedAt,
        }
      })
      updateData.contacts = dedupeContacts(stamped)
      // Issue #142 — kept in sync alongside contacts[] on every write path.
      updateData.contactEmails = deriveContactEmails(updateData.contacts)
    }
    // Deals (issue #114) — whole-array replace, same convention as
    // contacts[] above. Never auto-populated; only present when the UI
    // explicitly sends a deals[] array (add/edit/remove/convert).
    if (Array.isArray(normalizedBody.deals)) {
      // Issue #215 — only queried when at least one deal in this payload
      // actually carries lineItems, so a lead save that never touches the
      // catalog costs this function nothing extra.
      let productLookup: ProductPriceLookup | undefined
      const needsProductLookup = normalizedBody.deals.some((d: any) => Array.isArray(d?.lineItems) && d.lineItems.length > 0)
      if (needsProductLookup) {
        const products = await db.collection('products').find({ brand, tenantId }, { projection: { id: 1, unitPrice: 1, currency: 1 } }).toArray()
        productLookup = new Map(products.map((p: any) => [p.id, { unitPrice: p.unitPrice, currency: p.currency }]))
      }
      updateData.deals = sanitizeDeals(normalizedBody.deals, existing.deals, new Date(), productLookup)
    }
    // Checklist (issue #117) — same whole-array-replace convention.
    if (Array.isArray(normalizedBody.checklist)) {
      updateData.checklist = sanitizeChecklist(normalizedBody.checklist, existing.checklist, new Date())
    }
    // Follow-up reminder (issue #121) — explicit null clears it; omission
    // leaves the existing value untouched, matching this MODIFY branch's
    // established partial-update convention for every other field above.
    if (normalizedBody.nextActionDueAt !== undefined) {
      updateData.nextActionDueAt = normalizedBody.nextActionDueAt === null ? null : String(normalizedBody.nextActionDueAt)
    }
    if (normalizedBody.nextActionNote !== undefined) {
      updateData.nextActionNote = typeof normalizedBody.nextActionNote === 'string' ? normalizedBody.nextActionNote.trim().slice(0, 500) : ''
    }
    // Qualification (issue #122) — merged field-by-field into whatever's
    // already stored, not a whole-object replace, so editing just
    // budgetNotes doesn't blow away an already-set timelineEstimate.
    if (normalizedBody.qualification && typeof normalizedBody.qualification === 'object') {
      const q = normalizedBody.qualification
      const merged: Record<string, any> = { ...(existing.qualification || {}) }
      if (q.budgetConfirmed !== undefined) merged.budgetConfirmed = q.budgetConfirmed === true
      if (q.budgetNotes !== undefined) merged.budgetNotes = typeof q.budgetNotes === 'string' ? q.budgetNotes.trim().slice(0, 1000) : ''
      if (q.authorityConfirmed !== undefined) merged.authorityConfirmed = q.authorityConfirmed === true
      if (q.needNotes !== undefined) merged.needNotes = typeof q.needNotes === 'string' ? q.needNotes.trim().slice(0, 1000) : ''
      if (q.timelineEstimate !== undefined) merged.timelineEstimate = typeof q.timelineEstimate === 'string' ? q.timelineEstimate.trim().slice(0, 200) : ''
      updateData.qualification = merged
    }
    if (normalizedBody[PRO_FIELD]) updateData[PRO_FIELD] = normalizedBody[PRO_FIELD]
    if (normalizedBody[CON_FIELD]) updateData[CON_FIELD] = normalizedBody[CON_FIELD]
    // Only when this request actually sets qualityStatus: normalizedBody
    // merges the stored lead in, so without this guard every unrelated save
    // re-ran the stored status through the ceiling below (whose default
    // upstream is DRAFT) and silently demoted CHECKED/VERIFIED leads.
    if (payload.qualityStatus !== undefined && normalizedBody.qualityStatus) {
      const { enforceQualityCeiling } = await import('../../lib/quality-registry')
      const upstreamQuality = normalizedBody.upstreamQualityStatuses || ['DRAFT']
      updateData.qualityStatus = enforceQualityCeiling(normalizedBody.qualityStatus, upstreamQuality)
    }

    // classificationTags/mergeKey are always server-generated (rulebook
    // v1.0, 2026-07-28) — same "recompute from effective post-update state,
    // never accept as raw input" convention as PUT /api/leads/[id].
    const effectiveClassification = {
      parentOrgName: updateData.parentOrgName ?? existing.parentOrgName,
      sportCode: updateData.sportCode ?? existing.sportCode,
      orgTypeCode: updateData.orgTypeCode ?? existing.orgTypeCode,
      businessUnitCode: updateData.businessUnitCode ?? existing.businessUnitCode,
      genderCode: updateData.genderCode ?? existing.genderCode,
      demographicCodes: updateData.demographicCodes ?? existing.demographicCodes,
      country: updateData.country ?? existing.country,
      cityName: updateData.cityName ?? existing.cityName,
    }
    const hasAnyClassification = Boolean(
      effectiveClassification.sportCode || effectiveClassification.orgTypeCode
      || effectiveClassification.businessUnitCode || effectiveClassification.genderCode
      || (effectiveClassification.demographicCodes && effectiveClassification.demographicCodes.length > 0)
      || effectiveClassification.cityName || effectiveClassification.parentOrgName
    )
    if (hasAnyClassification) {
      updateData.classificationTags = generateClassificationTags(effectiveClassification)
      updateData.mergeKey = buildMergeKey(effectiveClassification)
    }
  }

  if (action === 'PIN') {
    updateData.kanbanColumn = 'ENGAGED'
    const now = new Date()
    updateData.manualLaneOverrideAt = now
    // 48h cooldown: PIN is a deliberate "I'm actively working this lead" signal
    // (vs. an incidental drag), so it earns double COLUMN_MOVE's protection window.
    updateData.manualLaneCooldownUntil = new Date(now.getTime() + 48 * 60 * 60 * 1000)
    outcomeValue = 'Pinned to ENGAGED'
  }

  if (action === 'REQUEST_REFRESH') {
    outcomeValue = 'Refresh requested'
  }

  if (action === 'RESCAN_TECH') {
    // Deliberately scans existing.url (the lead's own stored homepage), never
    // a URL from the request payload — this action is not a general-purpose
    // "fetch any URL" endpoint, per issue #69's own requirement. Awaited
    // (unlike the POST-time scan) because this is an explicit user-triggered
    // action expecting an immediate result; scanTechStack() itself enforces a
    // 5s ceiling and never throws, so this can't hang the request.
    if (!existing.url || typeof existing.url !== 'string') {
      return { success: false, error: 'Lead has no url to scan', requestId }
    }
    const scan = await scanTechStack(existing.url)
    updateData.techSignals = scan.signals
    updateData.techSignalsScannedAt = scan.scannedAt
    updateData.techSignalsScanStatus = scan.status
    outcomeValue = `Tech scan: ${scan.status}`
  }

  // Issue #124/#149: Lead.activeCadence's own doc comment (app/types.ts)
  // promises auto-cancel on DECLINE/LOST — enforced here, the one place
  // every action path that can move a lead to LOST (DECLINE above, or an
  // explicit COLUMN_MOVE into LOST) converges. A lead no longer being
  // pursued must stop counting as an active enrollment (it otherwise blocks
  // cadence-template deletion) and must never be picked up by the future
  // cadence-tick scheduler (#151).
  if (updateData.kanbanColumn === 'LOST' && existing.activeCadence) {
    updateData.activeCadence = null
    if (existing.activeCadence.taskStepId) {
      try {
        const { deleteCalendarTaskReminder } = await import('../../lib/gcal-sync')
        await deleteCalendarTaskReminder(db, {
          brand,
          tenantId,
          taskId: String(existing.activeCadence.taskStepId),
        })
      } catch {
        // Non-fatal — never block stage transition on calendar reminder cleanup
      }
    }
  }

  const updateOperation: Record<string, any> = { $set: updateData }
  if (Object.keys(incData).length > 0) {
    updateOperation.$inc = incData
  }

  const result = await db.collection(config.dbCollection).findOneAndUpdate(
    { _id: new ObjectId(leadId), ...tenantFilter },
    updateOperation,
    { returnDocument: 'after' }
  )

  if (!result) return { success: false, error: 'Lead not found after update', requestId }
  const updatedLead = result

  await db.collection('outcomelogs').insertOne({
    leadId,
    action,
    outcomeType: action,
    outcomeValue,
    annotation: payload.annotation || payload.notes || '',
    // Relative confidence recorded in the outcome-log audit trail for this action
    // type: DECLINE is the strongest signal (explicit rejection), MODIFY is a close
    // second (a human corrected the record), everything else is weaker/implicit.
    // Not currently read back by any scoring or learning code in this repo — see
    // docs/ARCHITECTURE.md's Outcome Log section.
    teachingWeight: action === 'MODIFY' ? 95 : action === 'DECLINE' ? 100 : action === 'COLUMN_REORDER' ? 40 : 70,
    actorType: 'USER',
    // Lead ownership (issue: CRM Lead ownership) — the real ssoUserId when
    // the caller has a verified session (every action from the browser UI,
    // now including ASSIGN), unchanged 'webapp-user' placeholder fallback
    // for the x-api-key (research agent) path, which never has actorId —
    // byte-for-byte identical behavior to before this change on that path.
    actedBy: actorId || 'webapp-user',
    beforeState: {
      kanbanColumn: existing.kanbanColumn,
      status: existing.status,
      // Only present on the two ticket-size-override branches above — kept
      // out of every other action's log entry rather than always present-
      // but-usually-undefined (issue #86's audit trail).
      ticketSizeMethod: updateData.ticketSizeEstimate ? existing.ticketSizeEstimate?.method : undefined,
    },
    afterState: {
      kanbanColumn: updateData.kanbanColumn || existing.kanbanColumn,
      status: updateData.status || existing.status,
      ticketSizeMethod: updateData.ticketSizeEstimate?.method,
    },
    createdAt: new Date(),
    tenantId,
  })

  // Automation rules (issue #201) — event-fired lead_moved_to_column rules,
  // evaluated synchronously right here: after the real DB update succeeded,
  // and only when destinationColumn is set (PIN/COLUMN_MOVE), which by
  // construction only happens once checkStageGate() has already passed
  // above — a blocked move never reaches this point, so it can never fire a
  // rule (issue #201 §8/§15's own explicit requirement). Caught so a rule
  // misconfiguration can never fail the lead action itself. A matching rule
  // writes to the lead document via its own separate update, so this
  // re-reads the lead afterward rather than returning the result the
  // preceding findOneAndUpdate already captured — otherwise this action's
  // own response would silently disagree with what a subsequent GET returns.
  let responseDoc = updatedLead
  if (destinationColumn) {
    try {
      const { evaluateEventRules } = await import('./automation-store')
      await evaluateEventRules(db, brand, tenantId, 'lead_moved_to_column', leadId, config.dbCollection, { destinationColumn })
      const freshLead = await db.collection(config.dbCollection).findOne({ _id: new ObjectId(leadId) })
      if (freshLead) responseDoc = freshLead
    } catch (error) {
      console.error('[app/lib/lead-actions] automation rule evaluation failed', { brand, tenantId, leadId, destinationColumn, error })
    }
  }

  const normalizedLead = normalizeLead({ ...responseDoc, _id: responseDoc._id.toString() })

  // Outbound webhooks (issue #210 sub-issue #219) — enqueue-only, never an
  // outbound HTTP call on this path (issue #210 §16), so a slow/dead
  // external endpoint can never add latency here. Fires lead.stage_changed
  // whenever this action actually changed kanbanColumn, plus lead.won/
  // lead.lost as the more specific event when the new column is WON/LOST —
  // both fire for a WON/LOST transition, letting a subscriber pick
  // whichever granularity it wants. Caught so a webhook-store issue can
  // never fail the lead action itself, matching the automation-rules
  // try/catch just above.
  const newColumn = updateData.kanbanColumn
  if (newColumn && newColumn !== existing.kanbanColumn) {
    try {
      const { emitWebhookEvent } = await import('./webhook-store')
      const eventPayload = { leadId, tenantId, fromColumn: existing.kanbanColumn, toColumn: newColumn, lead: normalizedLead }
      await emitWebhookEvent(db, brand, 'lead.stage_changed', eventPayload)
      if (newColumn === 'WON') await emitWebhookEvent(db, brand, 'lead.won', eventPayload)
      if (newColumn === 'LOST') await emitWebhookEvent(db, brand, 'lead.lost', eventPayload)
    } catch (error) {
      console.error('[app/lib/lead-actions] webhook emission failed', { brand, tenantId, leadId, newColumn, error })
    }

    try {
      const { syncLeadWithPipedrive } = await import('../../lib/pipedrive-sync')
      await syncLeadWithPipedrive(db, { brand, tenantId, leadId })
    } catch (error) {
      console.error('[app/lib/lead-actions] pipedrive stage sync failed', { brand, tenantId, leadId, newColumn, error })
    }
  }

  return { success: true, lead: normalizedLead, requestId }
}
