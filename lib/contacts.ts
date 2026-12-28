// Shared contact normalization/dedup logic, used identically by every lead
// write path (POST /api/leads, PUT /api/leads/[id], PATCH ... MODIFY) so the
// three routes can't silently diverge in how they treat contacts[] — the
// exact bug this module replaces (see issue #45): each route previously had
// its own near-duplicate normalization, and PATCH MODIFY had none at all.

import type { Db } from 'mongodb';
import type { EmailVerificationStatus } from './email-verification';
import { normalizeTitle, isValidDepartment, normalizeDepartmentInput } from './title-normalization';
import type { SeniorityTier, Department } from './title-normalization';
import { decodeHtmlEntities } from './text-sanitize';
import { normalizeFieldVerifications } from './field-verifications';
import type { FieldVerification } from './field-verifications';
import { splitContactName } from './template-personalization';
import { isValidIsoCountry } from './iso-country-codes';
import {
  buildConsentLedger,
  mergeConsentEntries,
  mergeConsentsKeepingRefusals,
  normalizeConsentEntries,
  resolveContactConsents,
  type LeadConsentEntry,
} from './lead-consents';

export type ContactInput = Record<string, any>;

// Buying-committee role (issue #206) — a closed classification distinct
// from the free-text `role` field ("Primary buyer"). `isDecisionMaker`
// remains present on every contact, permanently derived from this field
// (see deriveIsDecisionMaker() below) rather than replaced, for backward
// compatibility with every existing reader and the research agent's
// documented write contract (docs/LEAD_ENRICHMENT_GUIDE.md).
export type BuyingRole = 'economic_buyer' | 'champion' | 'influencer' | 'blocker' | 'decision_maker' | 'unknown';

export const BUYING_ROLES: BuyingRole[] = ['economic_buyer', 'champion', 'influencer', 'blocker', 'decision_maker', 'unknown'];

export function isValidBuyingRole(value: unknown): value is BuyingRole {
  return typeof value === 'string' && (BUYING_ROLES as string[]).includes(value);
}

// Precedence (issue #206 §10/§11): an explicit, valid buyingRole always
// wins over isDecisionMaker in the same payload (avoids storing a
// self-contradictory pair); a legacy isDecisionMaker:true payload with no
// buyingRole maps to 'decision_maker' so a pre-existing agent integration
// that has only ever sent isDecisionMaker keeps working unchanged; anything
// else defaults to 'unknown' — an honest "never classified" state, distinct
// from a contact explicitly reviewed and found to have no identifiable role.
export function resolveBuyingRole(c: ContactInput): BuyingRole {
  if (isValidBuyingRole(c?.buyingRole)) return c.buyingRole;
  if (c?.isDecisionMaker === true) return 'decision_maker';
  return 'unknown';
}

export function deriveIsDecisionMaker(buyingRole: BuyingRole): boolean {
  return buyingRole === 'decision_maker' || buyingRole === 'economic_buyer';
}

// CRM Status classification (issue #241, predecessor CRM Handoff 03).
// Closed status vocabulary distinct from pipeline deal stage.
export type ContactCRMStatus = 'prospect' | 'lead' | 'active' | 'customer' | 'inactive' | 'archived';
export const CONTACT_CRM_STATUSES: ContactCRMStatus[] = ['prospect', 'lead', 'active', 'customer', 'inactive', 'archived'];

export function isValidContactCRMStatus(value: unknown): value is ContactCRMStatus {
  return typeof value === 'string' && (CONTACT_CRM_STATUSES as string[]).includes(value);
}

export type NormalizedContact = {
  name: string;
  firstName?: string;
  lastName?: string;
  country?: string;
  title: string;
  email: string;
  // Secondary / alternate email address (issue #241). Invariant: MUST NEVER be used as the
  // outbound send destination for outreach email or cadence dispatch. Used for inbound reply
  // attribution, lookup, and contact directory only.
  secondaryEmail?: string;
  phone: string;
  linkedin: string;
  role: string;
  buyingRole: BuyingRole;
  isDecisionMaker: boolean;
  crmStatus?: ContactCRMStatus;
  ownerUserId?: string;
  customFields?: Record<string, string>;
  consents?: LeadConsentEntry[];
  // ISO timestamp of the last time this contact's verifiable fields (email,
  // phone, linkedin, title, role) were confirmed accurate — see issue #66.
  // Undefined means never verified, not "verified at record creation."
  lastVerifiedAt?: string;
  // MX-based domain-deliverability signal (issue #67) — written back
  // asynchronously by write paths after insert/update, never computed
  // synchronously here. Undefined means never checked yet, distinct from
  // status: 'unverified' (checked, but the email failed format validation).
  emailVerificationStatus?: EmailVerificationStatus;
  // Rule-based, derived from `title` on every normalize — see
  // lib/title-normalization.ts, issue #68. Optional explicit departmentOverride
  // (issue #359) allows imports/reps to specify a department when the job title
  // alone is generic or localized, without allowing stale `department` fields to
  // drift from recognized titles.
  seniorityTier: SeniorityTier;
  department: Department;
  departmentOverride?: Department;
  // Per-field provenance for this contact — issue #188. Bare field names
  // ("phone", "email"), never paths. Normalized (collapsed per field+method,
  // capped) on every pass, and undefined rather than [] when absent so an
  // untouched contact isn't rewritten with an empty array.
  fieldVerifications?: FieldVerification[];
  // Linkage / attribution metadata for inbox participants and CRM directory
  isExistingContact?: boolean;
  existingLeadId?: string;
  existingLeadName?: string;
};

export type NormalizeContactOptions = {
  // Unconditionally stamp lastVerifiedAt = now, regardless of the input's
  // own lastVerifiedAt. Used by write paths (POST, PUT) that only ever see
  // a fully-fresh or agent-confirmed payload. When false (default), the
  // caller's own lastVerifiedAt is passed through unchanged — diffing
  // against prior state to decide whether a contact should be re-stamped
  // is the caller's responsibility (e.g. PATCH MODIFY in
  // app/lib/lead-actions.ts), not this module's.
  verify?: boolean;
  now?: Date;
};

// Extension notation ("ext. 5", "ext5", "x54", "#54", ",54") must never reach
// the digit-stripping below as part of the dialable number — issue #133,
// found live 2026-07-28: "+1-804-823-9191 ext. 5" was silently normalized to
// "+180482391915", a real but wrong number (the extension digit fused onto
// the subscriber number). The negative lookbehind keeps this from matching
// inside an ordinary word ("extra", "text") — it requires the character
// immediately before the marker to not be a letter, so "1234567x54"
// (extension with no separator, a real business-card convention) still
// matches correctly via its preceding digit, while "extra54" does not.
const EXTENSION_MARKER_RE = /(?<![a-z])(?:ext(?:ension)?\.?|x\.?)\s*\d+|[#,]+\s*\d+/i;

const MULTI_PHONE_BOUNDARY_RE = /\bfax\b|[/;|\r\n]|\+\d/gi;

function truncateSecondaryPhoneNumbers(raw: string): string {
  MULTI_PHONE_BOUNDARY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MULTI_PHONE_BOUNDARY_RE.exec(raw)) !== null) {
    if (match.index === 0) continue;
    const leadingDigits = raw.slice(0, match.index).replace(/\D/g, '');
    // Require at least 7 dialable digits before truncating so area-code slash
    // notation ("089 / 1891719-16", "+49 (0)89 / 1891719-16") stays intact
    // while genuine second numbers ("+49 89 1891719-16 / +49 89 1891719-20",
    // "+4989189171916+4989189171920") truncate cleanly to the primary number
    // (issue 386).
    if (leadingDigits.length >= 7) {
      return raw.slice(0, match.index);
    }
  }
  return raw;
}

// Previously only POST applied phone/email formatting to contacts[] (a
// separate step in app/api/leads/route.ts) — PUT and PATCH MODIFY wrote
// contacts[] verbatim. Moved here so every write path gets the same
// formatting, closing that inconsistency along with the rest of this module.
export function normalizePhone(phone: string): string {
  if (!phone) return phone;
  const primarySegment = truncateSecondaryPhoneNumbers(phone);
  // Truncate at the first recognized extension marker before any
  // digit-stripping — the extension itself is dropped, not preserved.
  // Callers that need to keep it should carry it in a separate field
  // (contacts[].role, notes), per docs/LEAD_ENRICHMENT_GUIDE.md's
  // phone-format guidance.
  const extMatch = EXTENSION_MARKER_RE.exec(primarySegment);
  const withoutExtension = extMatch ? primarySegment.slice(0, extMatch.index) : primarySegment;
  const hasLeadingPlus = withoutExtension.trimStart().startsWith('+');
  const digits = withoutExtension.replace(/\D/g, '');
  if (!digits) return '';
  if (hasLeadingPlus) return '+' + digits;
  if (digits.length === 10 && /^\d{10}$/.test(digits)) {
    return '+1' + digits; // Assume US
  }
  if (digits.startsWith('1') && digits.length === 11) {
    return '+' + digits;
  }
  return '+' + digits;
}

export function normalizeEmail(email: string): string {
  if (!email) return email;
  return email.toLowerCase().trim();
}

// Title-cases a contact name (issue #96) — lowercases everything, then
// capitalizes the first letter of each word, where "word" boundaries are
// whitespace, hyphens, and apostrophes: "JOHN SMITH" -> "John Smith",
// "anne-marie" -> "Anne-Marie", "o'brien" -> "O'Brien".
//
// Known v1 simplifications, documented rather than silently under-delivered
// (per issue #96's own recommendation not to build a heuristic that would
// still be wrong for names it doesn't anticipate):
// - Already-correct mixed-case names ("McDonald", "DiCaprio") are flattened
//   to "Mcdonald"/"Dicaprio" — no Mc/Mac/Di prefix detection.
// - Name particles ("van der berg", "de la cruz") are capitalized like every
//   other word rather than kept lowercase per locale/family convention —
//   this app has no data to decide otherwise.
//
// Any lowercase letter counts as a word start, not just a-z: an ASCII-only
// pattern stored "Murat Çolak" as "Murat çolak" (and likewise Émile,
// Ødegaard, Łukasz, Željko), found in the 2026-09-26 #132 research round.
export function toNameCase(name: string): string {
  if (!name) return '';
  return name.toLowerCase().replace(/(^|[\s'-])(\p{Ll})/gu, (_match, boundary, letter) => boundary + letter.toUpperCase());
}

export function normalizeContact(c: ContactInput, options?: NormalizeContactOptions): NormalizedContact {
  const rawEmail = typeof c?.email === 'string' ? c.email.trim() : '';
  const rawSecondary = typeof c?.secondaryEmail === 'string' ? c.secondaryEmail.trim() : '';
  const rawPhone = typeof c?.phone === 'string' ? c.phone.trim() : '';
  const title = typeof c?.title === 'string' ? decodeHtmlEntities(c.title.trim()) : '';
  const verify = options?.verify === true;
  const now = options?.now ?? new Date();
  const { seniorityTier, department: derivedDepartment } = normalizeTitle(title);
  const explicitDeptOverride =
    typeof c?.departmentOverride === 'string' && c.departmentOverride.trim()
      ? normalizeDepartmentInput(c.departmentOverride)
      : undefined;
  const fallbackDeptFromInput =
    derivedDepartment === 'Unknown' && typeof c?.department === 'string' && c.department.trim()
      ? normalizeDepartmentInput(c.department)
      : 'Unknown';
  const department: Department =
    explicitDeptOverride && explicitDeptOverride !== 'Unknown'
      ? explicitDeptOverride
      : derivedDepartment !== 'Unknown'
      ? derivedDepartment
      : fallbackDeptFromInput;
  const buyingRole = resolveBuyingRole(c);

  const inputFullName = typeof c?.name === 'string' ? toNameCase(decodeHtmlEntities(c.name.trim())) : '';
  const { firstName: derivedFirst, lastName: derivedLast } = splitContactName(inputFullName);
  const rawFirst = typeof c?.firstName === 'string' && c.firstName.trim()
    ? toNameCase(decodeHtmlEntities(c.firstName.trim()))
    : derivedFirst;
  const rawLast = typeof c?.lastName === 'string' && c.lastName.trim()
    ? toNameCase(decodeHtmlEntities(c.lastName.trim()))
    : derivedLast;
  const fullName = inputFullName || [rawFirst, rawLast].filter(Boolean).join(' ').trim();

  const rawCountry = typeof c?.country === 'string' ? c.country.trim().toUpperCase() : '';
  const normalizedCountry = rawCountry && isValidIsoCountry(rawCountry) ? rawCountry : undefined;

  const normalizedPrimary = rawEmail ? normalizeEmail(rawEmail) : '';
  let normalizedSecondary = rawSecondary ? normalizeEmail(rawSecondary) : undefined;
  if (normalizedSecondary && normalizedSecondary === normalizedPrimary) {
    normalizedSecondary = undefined;
  }

  const crmStatus = isValidContactCRMStatus(c?.crmStatus) ? c.crmStatus : 'prospect';
  const ownerUserId = typeof c?.ownerUserId === 'string' && c.ownerUserId.trim() ? c.ownerUserId.trim() : undefined;

  let customFields: Record<string, string> | undefined;
  if (c?.customFields && typeof c.customFields === 'object') {
    customFields = {};
    for (const [k, v] of Object.entries(c.customFields)) {
      if (typeof v === 'string') {
        customFields[k] = v;
      }
    }
    if (Object.keys(customFields).length === 0) customFields = undefined;
  }

  const normalizedConsents = normalizeConsentEntries(c?.consents);

  return {
    name: fullName,
    firstName: rawFirst || undefined,
    lastName: rawLast || undefined,
    country: normalizedCountry,
    title,
    email: normalizedPrimary,
    secondaryEmail: normalizedSecondary,
    phone: rawPhone ? normalizePhone(rawPhone) : '',
    linkedin: typeof c?.linkedin === 'string' ? c.linkedin.trim() : '',
    role: typeof c?.role === 'string' ? decodeHtmlEntities(c.role.trim()) : '',
    buyingRole,
    isDecisionMaker: deriveIsDecisionMaker(buyingRole),
    crmStatus,
    ownerUserId,
    customFields,
    ...(normalizedConsents.length > 0 ? { consents: normalizedConsents } : {}),
    seniorityTier,
    department,
    departmentOverride:
      explicitDeptOverride && explicitDeptOverride !== 'Unknown' && isValidDepartment(explicitDeptOverride)
        ? explicitDeptOverride
        : undefined,
    lastVerifiedAt: verify ? now.toISOString() : (typeof c?.lastVerifiedAt === 'string' ? c.lastVerifiedAt : undefined),
    // Passed through as-is when present — this is a server-computed field
    // (issue #67's background MX check), never something a write payload is
    // expected to set. Write paths that detect the email itself changed are
    // responsible for clearing/re-verifying it; normalizeContact just avoids
    // silently dropping an already-computed result on every re-normalize
    // (e.g. PATCH MODIFY's existing.contacts pass in app/lib/lead-actions.ts).
    emailVerificationStatus: c?.emailVerificationStatus,
    // This object literal drops every key it doesn't name, so contact-level
    // provenance would be silently discarded on every write without this line
    // (issue #188). Undefined when absent, so contacts that never carried
    // provenance don't gain an empty array on an unrelated re-normalize.
    fieldVerifications: c?.fieldVerifications === undefined
      ? undefined
      : normalizeFieldVerifications(c.fieldVerifications),
    isExistingContact: c?.isExistingContact !== undefined ? Boolean(c.isExistingContact) : undefined,
    existingLeadId: typeof c?.existingLeadId === 'string' ? c.existingLeadId : undefined,
    existingLeadName: typeof c?.existingLeadName === 'string' ? c.existingLeadName : undefined,
  };
}

// Dedup key: name+phone preferred (matches how a person is most reliably
// re-identified across separate research passes), falling back to name+email,
// then bare name. Exported for callers (e.g. app/lib/lead-actions.ts's
// PATCH MODIFY) that need to match an incoming contact against a lead's
// already-stored contacts[] to decide whether it changed.
export function contactKey(c: NormalizedContact): string {
  const name = c.name.toLowerCase();
  if (!name) return '';
  if (c.phone) return `${name}|${c.phone}`;
  if (c.email) return `${name}|${c.email.toLowerCase()}`;
  return name;
}

const VERIFIABLE_FIELDS = ['email', 'phone', 'linkedin', 'title', 'role'] as const;

// Whether `b`'s verifiable fields differ from `a` (the previously-stored
// contact) — the signal that a contact was genuinely re-confirmed, not just
// carried over unchanged in a MODIFY payload. No prior match (`a` undefined)
// always counts as changed.
export function verifiableFieldsDiffer(a: NormalizedContact | undefined | null, b: NormalizedContact): boolean {
  if (!a) return true;
  return VERIFIABLE_FIELDS.some((field) => a[field] !== b[field]);
}

function laterTimestamp(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

export function dedupeContacts(
  contacts: ContactInput[] | undefined | null,
  options?: NormalizeContactOptions
): NormalizedContact[] {
  if (!Array.isArray(contacts)) return [];

  const indexByKey = new Map<string, number>();
  const deduped: NormalizedContact[] = [];

  for (const raw of contacts) {
    const c = normalizeContact(raw, options);
    if (!c.name && !c.email && !c.phone) continue;
    const key = contactKey(c);
    if (!key) continue;

    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, deduped.length);
      deduped.push(c);
      continue;
    }

    // Collision: keep the first-seen entry's fields (existing behavior) but
    // the surviving lastVerifiedAt is the later of the two, not "first
    // seen" — a later duplicate can carry a more recent re-verification.
    const existing = deduped[existingIndex];
    const merged = laterTimestamp(existing.lastVerifiedAt, c.lastVerifiedAt);
    // Provenance from the losing duplicate is merged rather than discarded —
    // it describes the same person, and normalizeFieldVerifications() already
    // resolves any (field, method) collision to the newer entry (issue #188).
    // Without this, a later duplicate carrying fresher evidence would lose it
    // silently, which is the failure mode this whole field exists to prevent.
    const mergedVerifications = existing.fieldVerifications || c.fieldVerifications
      ? normalizeFieldVerifications([...(existing.fieldVerifications || []), ...(c.fieldVerifications || [])])
      : undefined;
    // Issue #206 — a duplicate's buyingRole only ever upgrades an 'unknown'
    // survivor, never downgrades an already-classified one back to
    // 'unknown': a later, lower-information duplicate must not silently
    // erase an earlier pass's real classification.
    const mergedBuyingRole = existing.buyingRole === 'unknown' && c.buyingRole !== 'unknown' ? c.buyingRole : existing.buyingRole;
    const mergedSecondary = existing.secondaryEmail || c.secondaryEmail;
    const mergedFirst = existing.firstName || c.firstName;
    const mergedLast = existing.lastName || c.lastName;
    const mergedStatus = existing.crmStatus && existing.crmStatus !== 'prospect' ? existing.crmStatus : (c.crmStatus || existing.crmStatus);
    const mergedOwner = existing.ownerUserId || c.ownerUserId;
    const mergedCustom = existing.customFields || c.customFields
      ? { ...(existing.customFields || {}), ...(c.customFields || {}) }
      : undefined;
    const mergedConsents = mergeConsentEntries(existing.consents, c.consents);

    deduped[existingIndex] = {
      ...existing,
      title: existing.title || c.title,
      email: existing.email || c.email,
      phone: existing.phone || c.phone,
      linkedin: existing.linkedin || c.linkedin,
      role: existing.role || c.role,
      country: existing.country || c.country,
      firstName: mergedFirst,
      lastName: mergedLast,
      secondaryEmail: mergedSecondary,
      crmStatus: mergedStatus,
      ownerUserId: mergedOwner,
      customFields: mergedCustom,
      ...(mergedConsents && mergedConsents.length > 0 ? { consents: mergedConsents } : {}),
      department: existing.department !== 'Unknown' ? existing.department : c.department,
      departmentOverride: existing.departmentOverride || c.departmentOverride,
      seniorityTier: existing.seniorityTier !== 'Unknown' ? existing.seniorityTier : c.seniorityTier,
      lastVerifiedAt: merged,
      fieldVerifications: mergedVerifications,
      buyingRole: mergedBuyingRole,
      isDecisionMaker: deriveIsDecisionMaker(mergedBuyingRole),
    };
  }

  return deduped;
}

export function normalizeLinkedinKey(url: string | undefined): string {
  if (!url || typeof url !== 'string') return '';
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/+$/, '');
}

/**
 * Index of the contact in `list` that is the same person as `incoming`, or -1: same LinkedIn
 * profile, same email (primary or secondary), same name+phone/email key, or same name where
 * neither side has a conflicting email or phone. Shared by enrichment merges and hub people
 * sharing (issue #413) so both decide "same person" the same way.
 */
export function findContactMatchIndex(list: NormalizedContact[], incoming: NormalizedContact): number {
  const inLinkedin = normalizeLinkedinKey(incoming.linkedin);
  const inEmail = incoming.email.toLowerCase();
  const inName = incoming.name.toLowerCase();
  return list.findIndex((ex) => {
    if (inLinkedin && normalizeLinkedinKey(ex.linkedin) === inLinkedin) return true;
    if (inEmail && (ex.email.toLowerCase() === inEmail || ex.secondaryEmail?.toLowerCase() === inEmail)) return true;
    if (contactKey(ex) && contactKey(ex) === contactKey(incoming)) return true;
    if (
      inName &&
      ex.name.toLowerCase() === inName &&
      ((!ex.email && !incoming.email) || !ex.email || !incoming.email) &&
      ((!ex.phone && !incoming.phone) || !ex.phone || !incoming.phone)
    ) {
      return true;
    }
    return false;
  });
}

/**
 * Merges incoming enrichment/import contacts into an existing lead's contacts[]
 * without duplicating an existing contact when new attributes (e.g. phone or LinkedIn)
 * arrive on a later run (#359 / backlog #11 & #12).
 */
export function mergeEnrichedContacts(
  existingContacts: ContactInput[] | undefined | null,
  incomingContacts: ContactInput[] | undefined | null,
  options?: NormalizeContactOptions
): NormalizedContact[] {
  const base = dedupeContacts(existingContacts);
  if (!Array.isArray(incomingContacts) || incomingContacts.length === 0) {
    return base;
  }

  const mergedList = [...base];

  for (const raw of incomingContacts) {
    const incoming = normalizeContact(raw, options);
    if (!incoming.name && !incoming.email && !incoming.phone) continue;

    const matchIdx = findContactMatchIndex(mergedList, incoming);

    if (matchIdx === -1) {
      mergedList.push(incoming);
      continue;
    }

    const ex = mergedList[matchIdx];
    const nextPrimaryEmail = incoming.email || ex.email;
    let nextSecondary = ex.secondaryEmail || incoming.secondaryEmail;
    if (!nextSecondary && ex.email && incoming.email && ex.email.toLowerCase() !== incoming.email.toLowerCase()) {
      nextSecondary = ex.email;
    }
    if (nextSecondary && nextSecondary.toLowerCase() === nextPrimaryEmail.toLowerCase()) {
      nextSecondary = undefined;
    }

    const nextBuyingRole =
      incoming.buyingRole !== 'unknown'
        ? incoming.buyingRole
        : ex.buyingRole;

    const nextTitle = incoming.title || ex.title;
    const nextDeptOverride = incoming.departmentOverride || ex.departmentOverride;
    const nextDept =
      nextDeptOverride && nextDeptOverride !== 'Unknown'
        ? nextDeptOverride
        : incoming.department !== 'Unknown'
        ? incoming.department
        : ex.department;
    const nextSeniority =
      incoming.seniorityTier !== 'Unknown' ? incoming.seniorityTier : ex.seniorityTier;

    const mergedVerifications =
      ex.fieldVerifications || incoming.fieldVerifications
        ? normalizeFieldVerifications([
            ...(ex.fieldVerifications || []),
            ...(incoming.fieldVerifications || []),
          ])
        : undefined;

    mergedList[matchIdx] = {
      ...ex,
      name: incoming.name || ex.name,
      firstName: incoming.firstName || ex.firstName,
      lastName: incoming.lastName || ex.lastName,
      country: incoming.country || ex.country,
      title: nextTitle,
      email: nextPrimaryEmail,
      secondaryEmail: nextSecondary,
      phone: incoming.phone || ex.phone,
      linkedin: incoming.linkedin || ex.linkedin,
      role: incoming.role || ex.role,
      buyingRole: nextBuyingRole,
      isDecisionMaker: deriveIsDecisionMaker(nextBuyingRole),
      crmStatus:
        incoming.crmStatus && incoming.crmStatus !== 'prospect'
          ? incoming.crmStatus
          : ex.crmStatus,
      ownerUserId: incoming.ownerUserId || ex.ownerUserId,
      customFields:
        ex.customFields || incoming.customFields
          ? { ...(ex.customFields || {}), ...(incoming.customFields || {}) }
          : undefined,
      ...(mergeConsentEntries(ex.consents, incoming.consents)
        ? { consents: mergeConsentEntries(ex.consents, incoming.consents) }
        : {}),
      seniorityTier: nextSeniority,
      department: nextDept,
      departmentOverride: nextDeptOverride,
      lastVerifiedAt: laterTimestamp(ex.lastVerifiedAt, incoming.lastVerifiedAt),
      emailVerificationStatus:
        nextPrimaryEmail.toLowerCase() === ex.email.toLowerCase()
          ? ex.emailVerificationStatus ?? incoming.emailVerificationStatus
          : incoming.emailVerificationStatus,
      fieldVerifications: mergedVerifications,
    };
  }

  return dedupeContacts(mergedList);
}

// Issue #142 & #241 — the denormalized index that makes "which lead does this
// inbound email address belong to" a direct lookup instead of a full-collection
// scan. Callers write this alongside contacts[] on every write path (POST,
// PUT, PATCH MODIFY) so it can never drift from what contacts[] actually
// contains. Lowercased (matches normalizeEmail()) and deduped; includes both
// primary email and secondary email for inbound matching, while send dispatch
// strictly isolates to primary email via getContactSendEmail().
export function deriveContactEmails(contacts: NormalizedContact[]): string[] {
  const emails = new Set<string>();
  for (const c of contacts) {
    if (c.email) emails.add(c.email.toLowerCase());
    if (c.secondaryEmail) emails.add(c.secondaryEmail.toLowerCase());
  }
  return Array.from(emails);
}

// Lazily ensures the contactEmails[] index exists on a given brand's lead
// collection — same idempotent, call-on-every-request pattern as
// app/lib/activity-log-store.ts's ensureActivityLogIndexes(). Keyed per
// collection name (not a single module-level flag) since each brand has its
// own collection (leads/seyu_leads/dvsc_leads) and each needs its own index.
const contactEmailsIndexEnsured = new Set<string>();
export async function ensureContactEmailsIndex(db: Db, collectionName: string): Promise<void> {
  if (contactEmailsIndexEnsured.has(collectionName)) return;
  try {
    await db.collection(collectionName).createIndex({ contactEmails: 1 });
    contactEmailsIndexEnsured.add(collectionName);
  } catch (error) {
    console.error('[contacts] contactEmails index creation failed', { collectionName, error });
  }
}

// The contact flagged as the decision maker, if any. Multiple contacts may
// carry the flag (e.g. co-decision-makers) — this returns the first, matching
// how routing/ease-scoring only ever need one representative contact.
export function getDecisionMakerContact(
  contacts: ContactInput[] | undefined | null
): NormalizedContact | null {
  if (!Array.isArray(contacts)) return null;
  const dm = contacts.find((c) => c && c.isDecisionMaker === true);
  return dm ? normalizeContact(dm) : null;
}

/**
 * Invariant: outreach email and cadence dispatch MUST ONLY target primary email.
 * secondaryEmail is strictly for inbound attribution and reference, never outbound sends (issue #241).
 */
export function getContactSendEmail(c: NormalizedContact | null | undefined): string | null {
  if (!c || !c.email) return null;
  return c.email;
}

export function resolveOutreachTargetContact(
  contacts: ContactInput[] | undefined | null,
  selector?: { email?: string | null; name?: string | null } | null
): NormalizedContact | null {
  if (!Array.isArray(contacts) || contacts.length === 0) return null;
  if (selector && (selector.email || selector.name)) {
    const wantEmail = (selector.email || '').trim().toLowerCase();
    const wantName = (selector.name || '').trim().toLowerCase();
    const normalizedAll = contacts.map((c) => normalizeContact(c));
    if (wantEmail) {
      const byEmail = normalizedAll.find((c) => c.email.toLowerCase() === wantEmail);
      if (byEmail) return byEmail;
    }
    if (wantName) {
      const byName = normalizedAll.find((c) => c.name.toLowerCase() === wantName);
      if (byName) return byName;
    }
    return null;
  }
  return getDecisionMakerContact(contacts);
}

export type ContactDirectoryEntry = {
  key: string;
  name: string;
  firstName?: string;
  lastName?: string;
  country?: string;
  company?: string;
  pipelineStage?: string;
  title: string;
  department?: Department;
  industry?: string;
  email: string;
  secondaryEmail?: string;
  phone: string;
  linkedin: string;
  companyWebsite?: string;
  companyLinkedin?: string;
  companyPhone?: string;
  leadSource?: string;
  lastResearchedAt?: string;
  buyingRole: BuyingRole;
  isDecisionMaker: boolean;
  crmStatus?: ContactCRMStatus;
  ownerUserId?: string;
  customFields?: Record<string, string>;
  consents?: LeadConsentEntry[];
  leads: Array<{ leadId: string; entity_name: string; kanbanColumn?: string }>;
};

const PIPELINE_STAGE_PRIORITY: Record<string, number> = {
  WON: 70,
  PROPOSAL: 60,
  ENGAGED: 50,
  QUALIFIED: 40,
  DISCOVERED: 30,
  BACKLOG: 20,
  LOST: 10,
};

function pickHigherPriorityStage(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  const rankA = PIPELINE_STAGE_PRIORITY[a.toUpperCase()] ?? 25;
  const rankB = PIPELINE_STAGE_PRIORITY[b.toUpperCase()] ?? 25;
  return rankB > rankA ? b : a;
}

// Cross-lead contact directory (issue #139, enhanced #241 & #359) — contacts[] has never had a
// concept of identity beyond a single lead's own array (contactKey() below
// is deliberately scoped to one lead). This groups by that same key across
// every lead passed in, so the same person listed on two leads collapses
// into one directory entry with both leads attached, while two different
// people who happen to share only a name (no matching phone/email) do not
// collapse — contactKey() already encodes that distinction.
//
// A contact with no name is excluded (contactKey() returns '' for those,
// same as dedupeContacts()) — there's nothing to search/display by name for
// a directory whose only listing key is the name.
export function aggregateContactsAcrossLeads(
  leads: Array<{
    _id: string;
    entity_name: string;
    kanbanColumn?: string | null;
    country?: string | null;
    industry?: string | null;
    sport_or_sector?: string | null;
    url?: string | null;
    companyLinkedin?: string | null;
    companyPhone?: string | null;
    source?: string | null;
    lastResearchedAt?: string | null;
    // What says who gave which consent answer (lib/lead-consents.ts).
    submissionHistory?: unknown;
    extraFields?: unknown;
    general_contact?: string | null;
    createdAt?: unknown;
    campaign?: string | null;
    contacts?: ContactInput[] | null;
  }>
): ContactDirectoryEntry[] {
  const byKey = new Map<string, ContactDirectoryEntry>();
  // Built across all leads, so a person's newest answer shows wherever they appear.
  const consentLedger = buildConsentLedger(leads);

  for (const lead of leads) {
    const leadId = lead._id;
    const entityName = lead.entity_name || '';
    const leadStage =
      typeof lead.kanbanColumn === 'string' && lead.kanbanColumn.trim()
        ? lead.kanbanColumn.trim().toUpperCase()
        : 'DISCOVERED';
    const leadCountry = typeof lead.country === 'string' && lead.country.trim() ? lead.country.trim().toUpperCase() : undefined;
    const leadIndustry =
      (typeof lead.industry === 'string' && lead.industry.trim()) ||
      (typeof lead.sport_or_sector === 'string' && lead.sport_or_sector.trim()) ||
      undefined;
    const leadUrl = typeof lead.url === 'string' && lead.url.trim() ? lead.url.trim() : undefined;
    const leadCompanyLinkedin =
      typeof lead.companyLinkedin === 'string' && lead.companyLinkedin.trim()
        ? lead.companyLinkedin.trim()
        : undefined;
    const leadCompanyPhone =
      typeof lead.companyPhone === 'string' && lead.companyPhone.trim()
        ? lead.companyPhone.trim()
        : undefined;
    const leadSource = typeof lead.source === 'string' && lead.source.trim() ? lead.source.trim() : undefined;
    const leadLastResearched =
      typeof lead.lastResearchedAt === 'string' && lead.lastResearchedAt.trim()
        ? lead.lastResearchedAt.trim()
        : undefined;

    for (const c of dedupeContacts(lead.contacts)) {
      const key = contactKey(c);
      if (!key) continue;

      const contactConsents = resolveContactConsents(c, consentLedger);
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.leads.some((l) => l.leadId === leadId)) {
          existing.leads.push({ leadId, entity_name: entityName, kanbanColumn: leadStage });
        }
        existing.pipelineStage = pickHigherPriorityStage(existing.pipelineStage, leadStage);
        const mergedDirConsents = mergeConsentsKeepingRefusals(existing.consents, contactConsents);
        if (mergedDirConsents) {
          existing.consents = mergedDirConsents;
        }
        if (!existing.country && (c.country || leadCountry)) existing.country = c.country || leadCountry;
        if (!existing.industry && leadIndustry) existing.industry = leadIndustry;
        if (!existing.companyWebsite && leadUrl) existing.companyWebsite = leadUrl;
        if (!existing.companyLinkedin && leadCompanyLinkedin) existing.companyLinkedin = leadCompanyLinkedin;
        if (!existing.companyPhone && leadCompanyPhone) existing.companyPhone = leadCompanyPhone;
        continue;
      }

      byKey.set(key, {
        key,
        name: c.name,
        firstName: c.firstName,
        lastName: c.lastName,
        country: c.country || leadCountry,
        company: entityName || undefined,
        pipelineStage: leadStage,
        title: c.title,
        department: c.department,
        industry: leadIndustry,
        email: c.email,
        secondaryEmail: c.secondaryEmail,
        phone: c.phone,
        linkedin: c.linkedin,
        companyWebsite: leadUrl,
        companyLinkedin: leadCompanyLinkedin,
        companyPhone: leadCompanyPhone,
        leadSource,
        lastResearchedAt: leadLastResearched,
        buyingRole: c.buyingRole,
        isDecisionMaker: c.isDecisionMaker,
        crmStatus: c.crmStatus,
        ownerUserId: c.ownerUserId,
        customFields: c.customFields,
        ...(contactConsents.length > 0 ? { consents: contactConsents } : {}),
        leads: [{ leadId, entity_name: entityName, kanbanColumn: leadStage }],
      });
    }
  }

  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The contact an automatic email goes to: the decision maker, else the first contact, counting only the
 * client's own contacts. A contact with any "Shared by a hub member" source (method `hub`) was copied in or
 * filled by the hub and never receives an automatic email (issue #414).
 */
export function automaticRecipientContact<T extends { isDecisionMaker?: boolean; fieldVerifications?: unknown }>(contacts: unknown): T | undefined {
  if (!Array.isArray(contacts)) return undefined;
  const own = (contacts as T[]).filter((c) => c && typeof c === 'object'
    && !(Array.isArray(c.fieldVerifications) && c.fieldVerifications.some((e: any) => e?.method === 'hub')));
  return own.find((c) => c.isDecisionMaker) || own[0];
}
