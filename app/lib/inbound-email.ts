import type { Brand } from './brand'
import type { ActivityLogDocument } from './activity-log-store'
import { buildFallbackHash } from '../../lib/gmail-sync'

// Issue #141 — pure business logic for turning a verified Resend
// `email.received` webhook event into what gets written to activityLog.
// Kept separate from the route handler (app/api/webhooks/inbound-email/
// route.ts) so brand/direction resolution can be unit-tested without a
// database or a live Resend account.
//
// Issue #195 — stays synchronous and DB-free on purpose (so
// tests/lib/inbound-email.test.ts can keep unit-testing it with zero
// database), even though the brand registry itself is now Mongo-backed:
// `allBrands` is resolved once by the one real caller
// (app/api/webhooks/inbound-email/route.ts, already async with DB access)
// via `await getAllBrandConfigs()` and passed in, rather than this module
// importing brand config at module scope.

// Resend has no documented +tag plus-addressing (verified against their own
// receiving docs, not assumed) — brand routing instead uses distinct
// addresses per brand, resolved by matching the local-part (before @)
// against a brand slug as a prefix: "cogmap@..." / "seyu@..." (or a longer
// address like "cogmap-log@..." also resolves, since it's a prefix match,
// not an exact one).
// Issue #230: reduces "Name <local@domain>" to "local@domain", lowercased.
// Resend's documented email.received example uses bare addresses; this is
// defensive, so a display name can never defeat brand or contact matching.
export function bareAddress(address: string | undefined | null): string {
  if (!address) return ''
  const angle = address.match(/<([^>]+)>/)
  return (angle ? angle[1] : address).toLowerCase().trim()
}

// What a local-part is matched against: a plain list of brand slugs, or the
// brand registry itself (slug -> config). With the registry, a brand's
// `aliases` resolve to it as well. Issue #378: a renamed brand's previous
// inbound address (`cogmap@...` after the rename to `sport-listing`,
// `padel-africa@...` after `racket-land`) must keep resolving to that brand —
// replies to mail sent before the rename still arrive there, and an
// unresolved reply neither links to its lead nor cancels the lead's cadence.
export type InboundBrandRegistry = Brand[] | Record<string, { aliases?: string[] }>

// [local-part prefix, brand] pairs, longest prefix first so the most specific
// address wins whatever order the registry lists its brands in.
function brandPrefixes(registry: InboundBrandRegistry): Array<[string, Brand]> {
  const pairs: Array<[string, Brand]> = []
  if (Array.isArray(registry)) {
    for (const slug of registry) pairs.push([slug.toLowerCase(), slug])
  } else {
    for (const [slug, config] of Object.entries(registry)) {
      for (const prefix of new Set([slug, ...(config?.aliases || [])])) {
        if (prefix) pairs.push([prefix.toLowerCase(), slug])
      }
    }
  }
  return pairs.sort((a, b) => b[0].length - a[0].length)
}

export function resolveBrandFromAddress(address: string | undefined | null, allBrands: InboundBrandRegistry): Brand | null {
  if (!address) return null
  const localPart = bareAddress(address).split('@')[0]
  if (!localPart) return null
  for (const [prefix, brand] of brandPrefixes(allBrands)) {
    if (localPart.startsWith(prefix)) return brand
  }
  return null
}

// received_for (Resend's own record of which address actually received the
// message) is checked before to[] — it's the more authoritative signal when
// a domain has a catch-all or multiple aliases; to[] is the fallback for
// providers/configurations where received_for might be absent.
export function resolveBrandFromRecipients(receivedFor: string[] | undefined, to: string[] | undefined, allBrands: InboundBrandRegistry): Brand | null {
  for (const address of [...(receivedFor || []), ...(to || [])]) {
    const brand = resolveBrandFromAddress(address, allBrands)
    if (brand) return brand
  }
  return null
}

// Which of received_for/to actually matched a brand — this is "our address"
// for the direction check below, not necessarily receivedFor[0]/to[0].
export function resolveMatchedAddress(receivedFor: string[] | undefined, to: string[] | undefined, allBrands: InboundBrandRegistry): string | null {
  for (const address of [...(receivedFor || []), ...(to || [])]) {
    if (resolveBrandFromAddress(address, allBrands)) return address
  }
  return null
}

// Header-only fallback (issue #230): the webhook route first decides
// direction from which party matches a lead contact, and uses this only
// when neither the sender nor any recipient does.
//
// Direction is derived from a real signal already present in the payload,
// not guessed from sender domain (no rep-domain config exists or is
// required): if our dedicated address is explicitly in To/Cc, a human
// (a lead) addressed it directly -- that's the shape of a genuine reply. If
// it's absent from both (only reachable via Bcc or Resend's own
// received_for), that's the shape of the rep's own outbound send being
// captured. Documented known limitation: some mail clients/MTAs strip the
// Bcc header before delivery even to the bcc'd recipient themselves, so a
// genuine BCC-capture email can arrive with our address in neither To/Cc/Bcc
// visibly — it still classifies correctly as 'outbound' here, since the
// only way it could be inbound-labeled is by being visibly in To/Cc.
export function resolveDirection(params: { to: string[]; cc: string[]; ourAddress: string }): 'inbound' | 'outbound' {
  const normalize = (value: string) => bareAddress(value)
  const our = normalize(params.ourAddress)
  const inList = (list: string[]) => (list || []).some((address) => normalize(address) === our)
  if (inList(params.to) || inList(params.cc)) return 'inbound'
  return 'outbound'
}

export type ReceivedEmailEvent = {
  emailId: string
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  receivedFor: string[]
  subject: string
  messageId: string
}

// Builds the activityLog write document. leadId is always null here —
// cross-lead contact matching (contactEmails[] -> the actual sender/
// recipient match) is issue #142's job, not this one's; see
// ActivityLogDocument's own doc comment for why an unmatched entry is
// stored, not dropped.
export function buildActivityLogDoc(
  event: ReceivedEmailEvent,
  bodyExcerpt: string | undefined,
  now: Date,
  allBrands: InboundBrandRegistry
): ActivityLogDocument {
  const brand = resolveBrandFromRecipients(event.receivedFor, event.to, allBrands)
  const ourAddress = resolveMatchedAddress(event.receivedFor, event.to, allBrands) || event.receivedFor[0] || event.to[0] || ''
  const direction = resolveDirection({ to: event.to, cc: event.cc, ourAddress })

  return {
    leadId: null,
    tenantId: 'default',
    brand: brand ?? 'unresolved',
    type: direction === 'inbound' ? 'email-inbound' : 'email-outbound',
    direction,
    fromAddress: event.from || undefined,
    toAddresses: event.to,
    ccAddresses: event.cc,
    subject: event.subject || undefined,
    bodyExcerpt,
    matchedContactKey: null,
    source: 'inbound-webhook',
    externalId: event.emailId,
    rfcMessageId: event.messageId,
    // Issue #216's own Gmail-sync cross-source dedup guard needs a
    // content-derived fallback hash on THIS path's writes too, or it has
    // nothing to match against — a small, additive extension to this
    // existing writer (lib/gmail-sync.ts's buildFallbackHash(), reused
    // unmodified). Resend delivers its webhook within seconds of receiving
    // the email, so `now` here is a close proxy for the email's own true
    // Date header — well within the cross-source guard's matching window.
    fallbackHash: buildFallbackHash({ from: event.from, toCc: [...event.to, ...event.cc], subject: event.subject, dateIso: now.toISOString() }),
    createdAt: now,
  }
}
