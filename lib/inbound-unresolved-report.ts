// Issue #380 — read-only report of activityLog rows the inbound-email webhook
// stored as `unresolved` before issue #378 made it resolve a brand through
// its aliases. Re-resolves each stored row with the webhook's own resolvers
// and reports what a correct resolution would have linked. Uses find and
// countDocuments only: no write, and no index creation (which is why it does
// its own contactEmails lookup instead of calling matchReplyToLeads).

import { createHash } from 'node:crypto'
import type { Db } from 'mongodb'
import {
  bareAddress,
  resolveBrandFromRecipients,
  resolveMatchedAddress,
} from '../app/lib/inbound-email'
import { normalizeEmail } from './contacts'
import { tenantFilter } from './tenant'

export const INBOUND_UNRESOLVED_DEFAULT_LIMIT = 1000
export const INBOUND_UNRESOLVED_MAX_LIMIT = 5000
// A stored group larger than this gets no message-set digest.
export const INBOUND_DIGEST_MAX_ROWS = 5000
// Pages of 100 read from the mail provider's received list.
export const INBOUND_PROVIDER_MAX_PAGES = 10

export type InboundReportRegistry = Record<string, { aliases?: string[]; dbCollection?: string }>

export type StoredInboundRow = {
  toAddresses?: string[]
  ccAddresses?: string[]
  fromAddress?: string
  tenantId?: string
  createdAt?: Date | string
}

export type InboundUnresolvedLead = {
  leadId: string
  entityName: string | null
  rows: number
  firstAt: string
  lastAt: string
  activeCadence: boolean
  automatedSendsAfterFirstRow: number
}

export type InboundUnresolvedBrand = {
  rows: number
  firstAt: string
  lastAt: string
  byDay: Record<string, number>
  byAddress: Record<string, number>
  fromSingleLeadContact: number
  fromSeveralLeadsContact: number
  fromUnknownSender: number
  leads: InboundUnresolvedLead[]
}

// Control figures: what the same window holds as stored email activity, so a
// report with no unresolved rows can be told apart from a mailbox that
// receives nothing.
export type InboundStoredGroup = {
  brand: string
  source: string
  type: string
  rows: number
  firstAt: string
  lastAt: string
  // Distinct provider message ids (`externalId`, without the `#<brand>`
  // suffix Gmail sync adds outside the connection's own brand) in the group,
  // and a digest of that set: two groups with the same digest hold the same
  // messages, which is how one mailbox synced into two brands shows. Null
  // when the group has no ids or is larger than INBOUND_DIGEST_MAX_ROWS.
  messages: number
  messageSetDigest: string | null
  // Rows per brand suffix found on the ids (a current slug or an alias).
  idSuffixes: Record<string, number>
  // Distinct connections, and a digest of that set: equal for two groups read
  // through the same connections.
  connections: number
  connectionSetDigest: string | null
}

// The mail provider's own record of received mail, read through its list
// API. `checked: false` means the list could not be read (see `error`); the
// counts then say nothing.
export type InboundProviderBrand = {
  received: number
  notStored: number
  firstAt: string
  lastAt: string
  byDay: Record<string, number>
  byAddress: Record<string, number>
}

export type InboundProviderReport = {
  checked: boolean
  error: string | null
  listed: number
  examined: number
  truncated: boolean
  firstAt: string
  lastAt: string
  byBrand: Record<string, InboundProviderBrand>
  receivedForOtherBrands: number
  receivedForNoBrand: number
  receivedForNoBrandNotStored: number
}

export type ReceivedListItem = {
  id: string
  to?: string[] | null
  received_for?: string[] | null
  created_at?: string | null
}

// One page of the provider's received list after the cursor `after`.
export type ReceivedLister = (after: string | undefined) => Promise<{ items: ReceivedListItem[]; hasMore: boolean }>

export type InboundUnresolvedReport = {
  since: string | null
  // Set when the report is limited to one brand: `byBrand`, the lead lookups
  // and `notResolvableWithLeadContact` then cover that brand only, and rows
  // that resolve to any other brand are a bare count.
  brand: string | null
  total: number
  examined: number
  truncated: boolean
  resolvable: number
  resolvableToOtherBrands: number
  notResolvable: number
  notResolvableByDay: Record<string, number>
  // Rows no stored recipient attributes to a brand, counted per brand whose
  // leads list the sender or a recipient as a contact. A recipient match is
  // the shape of a rep's own send captured through Bcc.
  notResolvableWithLeadContact: Record<string, { senderIsContact: number; recipientIsContact: number }>
  byBrand: Record<string, InboundUnresolvedBrand>
  stored: InboundStoredGroup[]
  // Null unless the provider's list was asked for.
  provider: InboundProviderReport | null
}

// The envelope recipient (`received_for`) is not stored on the row, so the
// stored To and Cc lists stand in for it. A row that reached the application
// only through Bcc cannot be re-resolved and is reported as not resolvable.
export function resolveStoredRecipient(
  row: Pick<StoredInboundRow, 'toAddresses' | 'ccAddresses'>,
  registry: InboundReportRegistry
): { brand: string; address: string } | null {
  const to = Array.isArray(row.toAddresses) ? row.toAddresses : []
  const cc = Array.isArray(row.ccAddresses) ? row.ccAddresses : []
  const brand = resolveBrandFromRecipients(to, cc, registry)
  if (!brand) return null
  return { brand, address: bareAddress(resolveMatchedAddress(to, cc, registry)) }
}

function toIso(value: Date | string | undefined): string {
  if (value instanceof Date) return value.toISOString()
  const parsed = value ? new Date(value) : null
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : ''
}

function bump(counter: Record<string, number>, key: string) {
  counter[key] = (counter[key] || 0) + 1
}

function addressOf(value: string | undefined): string {
  return normalizeEmail(bareAddress(value))
}

type LeadHit = { leadId: string; entityName: string | null; activeCadence: boolean }

// One query per brand and tenant: which of `emails` are a contact of which leads.
async function leadsByContactEmail(
  db: Db,
  collection: string,
  tenantId: string,
  emails: string[]
): Promise<Map<string, LeadHit[]>> {
  const byEmail = new Map<string, LeadHit[]>()
  if (emails.length === 0) return byEmail
  const wanted = new Set(emails)
  const leads = await db
    .collection(collection)
    .find(
      { ...tenantFilter(tenantId), contactEmails: { $in: emails } },
      { projection: { _id: 1, entity_name: 1, activeCadence: 1, contactEmails: 1 } }
    )
    .toArray()
  for (const lead of leads) {
    const hit: LeadHit = {
      leadId: lead._id.toString(),
      entityName: typeof lead.entity_name === 'string' ? lead.entity_name : null,
      activeCadence: Boolean(lead.activeCadence),
    }
    for (const email of Array.isArray(lead.contactEmails) ? lead.contactEmails : []) {
      if (!wanted.has(email)) continue
      const hits = byEmail.get(email) || []
      hits.push(hit)
      byEmail.set(email, hits)
    }
  }
  return byEmail
}

export async function buildInboundUnresolvedReport(
  db: Db,
  registry: InboundReportRegistry,
  options: { since?: Date | null; limit?: number; brand?: string | null } = {}
): Promise<InboundUnresolvedReport> {
  const limit = Math.min(Math.max(1, Math.floor(options.limit || INBOUND_UNRESOLVED_DEFAULT_LIMIT)), INBOUND_UNRESOLVED_MAX_LIMIT)
  const filter: Record<string, unknown> = { source: 'inbound-webhook', brand: 'unresolved' }
  if (options.since) filter.createdAt = { $gte: options.since }

  const activityLog = db.collection('activityLog')
  const total = await activityLog.countDocuments(filter)
  const rows = (await activityLog
    .find(filter, { projection: { toAddresses: 1, ccAddresses: 1, fromAddress: 1, tenantId: 1, createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray()) as StoredInboundRow[]

  const report: InboundUnresolvedReport = {
    since: options.since ? options.since.toISOString() : null,
    brand: options.brand || null,
    total,
    examined: rows.length,
    truncated: total > rows.length,
    resolvable: 0,
    resolvableToOtherBrands: 0,
    notResolvable: 0,
    notResolvableByDay: {},
    notResolvableWithLeadContact: {},
    byBrand: {},
    stored: [],
    provider: null,
  }

  type Resolved = { brand: string; tenantId: string; sender: string; at: string }
  const resolvedRows: Resolved[] = []
  const unattributed: Array<{ tenantId: string; sender: string; recipients: string[] }> = []

  for (const row of rows) {
    const at = toIso(row.createdAt)
    const day = at.slice(0, 10) || 'unknown'
    const tenantId = row.tenantId || 'default'
    const sender = addressOf(row.fromAddress)
    const resolved = resolveStoredRecipient(row, registry)
    if (!resolved) {
      report.notResolvable += 1
      bump(report.notResolvableByDay, day)
      const recipients = [...(row.toAddresses || []), ...(row.ccAddresses || [])].map(addressOf).filter(Boolean)
      unattributed.push({ tenantId, sender, recipients })
      continue
    }
    if (options.brand && resolved.brand !== options.brand) {
      report.resolvableToOtherBrands += 1
      continue
    }
    report.resolvable += 1
    const brand = (report.byBrand[resolved.brand] ||= {
      rows: 0,
      firstAt: at,
      lastAt: at,
      byDay: {},
      byAddress: {},
      fromSingleLeadContact: 0,
      fromSeveralLeadsContact: 0,
      fromUnknownSender: 0,
      leads: [],
    })
    brand.rows += 1
    if (at && (!brand.firstAt || at < brand.firstAt)) brand.firstAt = at
    if (at && at > brand.lastAt) brand.lastAt = at
    bump(brand.byDay, day)
    bump(brand.byAddress, resolved.address || 'unknown')
    resolvedRows.push({ brand: resolved.brand, tenantId, sender, at })
  }

  // Resolved rows: is the sender a contact of exactly one lead of that brand?
  const groups = new Map<string, { brand: string; tenantId: string; senders: Set<string> }>()
  for (const row of resolvedRows) {
    const key = `${row.brand}|${row.tenantId}`
    const group = groups.get(key) || { brand: row.brand, tenantId: row.tenantId, senders: new Set<string>() }
    if (row.sender) group.senders.add(row.sender)
    groups.set(key, group)
  }
  const hitsByGroup = new Map<string, Map<string, LeadHit[]>>()
  for (const [key, group] of groups) {
    const collection = registry[group.brand]?.dbCollection
    hitsByGroup.set(key, collection ? await leadsByContactEmail(db, collection, group.tenantId, [...group.senders]) : new Map())
  }
  const leadRows = new Map<string, { brand: string; hit: LeadHit; times: string[] }>()
  for (const row of resolvedRows) {
    const hits = hitsByGroup.get(`${row.brand}|${row.tenantId}`)?.get(row.sender) || []
    const brand = report.byBrand[row.brand]
    if (hits.length === 0) {
      brand.fromUnknownSender += 1
    } else if (hits.length > 1) {
      brand.fromSeveralLeadsContact += 1
    } else {
      brand.fromSingleLeadContact += 1
      const key = `${row.brand}|${hits[0].leadId}`
      const entry = leadRows.get(key) || { brand: row.brand, hit: hits[0], times: [] }
      if (row.at) entry.times.push(row.at)
      leadRows.set(key, entry)
    }
  }

  const outreachLogs = db.collection('outreach_logs')
  for (const { brand, hit, times } of leadRows.values()) {
    const sorted = [...times].sort()
    const firstAt = sorted[0] || ''
    const automatedSendsAfterFirstRow = firstAt
      ? await outreachLogs.countDocuments({
          leadId: hit.leadId,
          brand,
          sentAutomatically: true,
          sendAttempted: true,
          createdAt: { $gt: new Date(firstAt) },
        })
      : 0
    report.byBrand[brand].leads.push({
      leadId: hit.leadId,
      entityName: hit.entityName,
      rows: Math.max(times.length, 1),
      firstAt,
      lastAt: sorted[sorted.length - 1] || '',
      activeCadence: hit.activeCadence,
      automatedSendsAfterFirstRow,
    })
  }
  for (const brand of Object.values(report.byBrand)) {
    brand.leads.sort((a, b) => (a.firstAt < b.firstAt ? 1 : a.firstAt > b.firstAt ? -1 : 0))
  }

  // Rows nothing attributes to a brand: count, per brand, those whose sender
  // or recipient is a contact of one of the brand's leads. A signal only.
  if (unattributed.length > 0) {
    const tenants = new Map<string, Set<string>>()
    for (const row of unattributed) {
      const emails = tenants.get(row.tenantId) || new Set<string>()
      for (const email of [row.sender, ...row.recipients]) if (email) emails.add(email)
      tenants.set(row.tenantId, emails)
    }
    for (const [brand, config] of Object.entries(registry)) {
      if (!config?.dbCollection) continue
      if (options.brand && brand !== options.brand) continue
      const counts = { senderIsContact: 0, recipientIsContact: 0 }
      for (const [tenantId, emails] of tenants) {
        const known = await leadsByContactEmail(db, config.dbCollection, tenantId, [...emails])
        if (known.size === 0) continue
        for (const row of unattributed) {
          if (row.tenantId !== tenantId) continue
          if (row.sender && known.has(row.sender)) counts.senderIsContact += 1
          else if (row.recipients.some((email) => known.has(email))) counts.recipientIsContact += 1
        }
      }
      if (counts.senderIsContact || counts.recipientIsContact) report.notResolvableWithLeadContact[brand] = counts
    }
  }

  // Every webhook-written row and every inbound email row of any source, by
  // brand, source and type. Limited to one brand when the report is.
  const storedFilter: Record<string, unknown> = { $or: [{ source: 'inbound-webhook' }, { type: 'email-inbound' }] }
  if (options.since) storedFilter.createdAt = { $gte: options.since }
  if (options.brand) storedFilter.brand = options.brand
  const storedGroups = await activityLog
    .aggregate([
      { $match: storedFilter },
      {
        $group: {
          _id: { brand: '$brand', source: '$source', type: '$type' },
          rows: { $sum: 1 },
          firstAt: { $min: '$createdAt' },
          lastAt: { $max: '$createdAt' },
        },
      },
    ])
    .toArray()
  const knownSlugs = new Set<string>()
  for (const [slug, config] of Object.entries(registry)) {
    knownSlugs.add(slug)
    for (const alias of config.aliases || []) knownSlugs.add(alias)
  }
  const digestOf = (values: string[]) => createHash('sha256').update(values.join('\n')).digest('hex').slice(0, 16)
  const stored: InboundStoredGroup[] = []
  for (const group of storedGroups) {
    const { brand, source, type } = group._id || {}
    const rowCount = Number(group.rows) || 0
    let messages = 0
    let messageSetDigest: string | null = null
    const idSuffixes: Record<string, number> = {}
    let connections = 0
    let connectionSetDigest: string | null = null
    if (typeof brand === 'string' && typeof source === 'string' && typeof type === 'string' && rowCount <= INBOUND_DIGEST_MAX_ROWS) {
      const groupFilter: Record<string, unknown> = { brand, source, type }
      if (options.since) groupFilter.createdAt = { $gte: options.since }
      const members = await activityLog.find(groupFilter, { projection: { externalId: 1, connectionId: 1 } }).toArray()
      // Gmail sync stores a mailbox's message under a brand other than the
      // connection's own with `#<brand>` appended to the id; rows written
      // before a brand rename carry the previous slug. Any known slug is
      // dropped here, so the same message compares equal across brands.
      const bareIds = new Set<string>()
      for (const member of members) {
        const id = member.externalId
        if (typeof id !== 'string' || id.length === 0) continue
        const mark = id.lastIndexOf('#')
        const suffix = mark > 0 ? id.slice(mark + 1) : ''
        if (suffix && knownSlugs.has(suffix)) {
          bump(idSuffixes, suffix)
          bareIds.add(id.slice(0, mark))
        } else {
          bareIds.add(id)
        }
      }
      const ids = [...bareIds].sort()
      messages = ids.length
      if (ids.length > 0) messageSetDigest = digestOf(ids)
      const connectionIds = [...new Set(members.map((m) => m.connectionId).filter(Boolean).map(String))].sort()
      connections = connectionIds.length
      if (connectionIds.length > 0) connectionSetDigest = digestOf(connectionIds)
    }
    stored.push({
      brand: String(brand ?? 'unknown'),
      source: String(source ?? 'unknown'),
      type: String(type ?? 'unknown'),
      rows: rowCount,
      firstAt: toIso(group.firstAt),
      lastAt: toIso(group.lastAt),
      messages,
      messageSetDigest,
      idSuffixes,
      connections,
      connectionSetDigest,
    })
  }
  report.stored = stored.sort((a, b) => `${a.brand}|${a.source}|${a.type}`.localeCompare(`${b.brand}|${b.source}|${b.type}`))

  return report
}

// The provider writes timestamps as `2026-12-16 09:13:42.674981+00`.
function providerTime(value: string | null | undefined): string {
  if (!value) return ''
  let text = String(value).trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')
  if (/[+-]\d{2}$/.test(text)) text += ':00'
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString()
}

// Reads the provider's received list (newest pages first, up to `maxPages`),
// attributes each message to a brand with the webhook's own resolvers, and
// counts the messages the webhook never stored. A failed or missing lister is
// reported as not checked, never as an empty mailbox.
export async function buildInboundProviderReport(
  db: Db,
  registry: InboundReportRegistry,
  lister: ReceivedLister | null,
  options: { since?: Date | null; brand?: string | null; maxPages?: number; pauseMs?: number } = {}
): Promise<InboundProviderReport> {
  const report: InboundProviderReport = {
    checked: false,
    error: null,
    listed: 0,
    examined: 0,
    truncated: false,
    firstAt: '',
    lastAt: '',
    byBrand: {},
    receivedForOtherBrands: 0,
    receivedForNoBrand: 0,
    receivedForNoBrandNotStored: 0,
  }
  if (!lister) {
    report.error = 'RESEND_API_KEY_UNSET'
    return report
  }

  const maxPages = Math.max(1, Math.floor(options.maxPages || INBOUND_PROVIDER_MAX_PAGES))
  const items: ReceivedListItem[] = []
  try {
    let after: string | undefined
    let hasMore = false
    for (let page = 0; page < maxPages; page += 1) {
      if (page > 0 && options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs))
      const result = await lister(after)
      items.push(...result.items)
      hasMore = result.hasMore && result.items.length > 0
      if (!hasMore) break
      after = result.items[result.items.length - 1].id
    }
    report.truncated = hasMore
  } catch (error) {
    report.listed = items.length
    report.error = error instanceof Error ? error.message : String(error)
    return report
  }
  report.checked = true
  report.listed = items.length

  const sinceIso = options.since ? options.since.toISOString() : ''
  const inWindow = items
    .map((item) => ({ item, at: providerTime(item.created_at) }))
    .filter(({ at }) => !sinceIso || !at || at >= sinceIso)
  report.examined = inWindow.length

  const ids = inWindow.map(({ item }) => item.id).filter(Boolean)
  const storedIds = new Set<string>()
  if (ids.length > 0) {
    const rows = await db
      .collection('activityLog')
      .find({ source: 'inbound-webhook', externalId: { $in: ids } }, { projection: { externalId: 1 } })
      .toArray()
    for (const row of rows) if (typeof row.externalId === 'string') storedIds.add(row.externalId)
  }

  for (const { item, at } of inWindow) {
    if (at && (!report.firstAt || at < report.firstAt)) report.firstAt = at
    if (at && at > report.lastAt) report.lastAt = at
    const receivedFor = Array.isArray(item.received_for) ? item.received_for : []
    const to = Array.isArray(item.to) ? item.to : []
    const brandSlug = resolveBrandFromRecipients(receivedFor, to, registry)
    const isStored = storedIds.has(item.id)
    if (!brandSlug) {
      report.receivedForNoBrand += 1
      if (!isStored) report.receivedForNoBrandNotStored += 1
      continue
    }
    if (options.brand && brandSlug !== options.brand) {
      report.receivedForOtherBrands += 1
      continue
    }
    const brand = (report.byBrand[brandSlug] ||= { received: 0, notStored: 0, firstAt: at, lastAt: at, byDay: {}, byAddress: {} })
    brand.received += 1
    if (!isStored) brand.notStored += 1
    if (at && (!brand.firstAt || at < brand.firstAt)) brand.firstAt = at
    if (at && at > brand.lastAt) brand.lastAt = at
    bump(brand.byDay, at.slice(0, 10) || 'unknown')
    bump(brand.byAddress, bareAddress(resolveMatchedAddress(receivedFor, to, registry)) || 'unknown')
  }

  return report
}
