import type { Db } from 'mongodb';
import { getBrandConfig, resolveBrand, type Brand } from '@/app/lib/brand';

// Issue #103: DoneIsBetter SSO's own permission API is per-app ("can this
// person use salesleadgenerator at all" — pending/approved/revoked), not
// per-brand ("can they see CogMap vs. Seyu"). That distinction is this
// app's own business logic, so it needs its own collection — DoneIsBetter
// has no concept of it at all.
const COLLECTION = 'sso_user_access';

export type OrgRole = 'admin' | 'user';
export type OrgAccessMap = Partial<Record<Brand, OrgRole>>;
export type PreferredStartScreen = 'today' | 'sales' | 'inbox';
export const PREFERRED_START_SCREENS: readonly PreferredStartScreen[] = ['today', 'sales', 'inbox'];

export function isPreferredStartScreen(value: unknown): value is PreferredStartScreen {
  return typeof value === 'string' && (PREFERRED_START_SCREENS as readonly string[]).includes(value);
}

export type SsoUserAccessRecord = {
  ssoUserId: string;
  email: string;
  name?: string;
  orgAccess: OrgAccessMap;
  createdAt: string;
  updatedAt: string;
  // Issue #185 — set once the user has completed/skipped/dismissed the
  // onboarding spotlight tour. Absent means "never shown" (not `false`),
  // matching this record's existing convention (see setUserOrgAccess's own
  // comment on absent-key-vs-explicit-value) — undefined vs. a real
  // timestamp are the only two states, never a boolean.
  tourSeenAt?: string;
  // Issue 271: Admin-managed linked mailbox aliases (e.g. personal SSO email
  // linked to corporate Google Workspace mailboxes). Stored normalized lowercase.
  aliases?: string[];
  // Personal workspace preferences (#354 / #355):
  preferredStartScreen?: PreferredStartScreen;
  hideNeedsReplyByBrand?: Record<string, boolean>;
};

// Deliberately NOT persisted as a field on the record — persisting it risks
// drift (a record created while someone was a super admin stays stamped
// `true` after their email is removed from the env var). Always derived
// fresh from SSO_SUPER_ADMIN_EMAILS against the verified ID token's own
// `email` claim. This is the safety net against ever locking the sole
// operator out via a bug in the per-org assignment logic itself: a super
// admin bypasses `orgAccess` entirely, unconditionally, for every brand.
export function isSuperAdminEmail(email: string | undefined | null): boolean {
  if (!email) return false;
  const configured = (process.env.SSO_SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return configured.includes(email.trim().toLowerCase());
}

// Called once per successful login (app/api/oauth/callback/route.ts), never
// on every session check (app/api/auth/session/route.ts is read-only) —
// this is the only write path that creates a record, so a brand-new SSO
// user always shows up in the admin UI with `orgAccess: {}` the moment they
// first sign in, ready for the super admin to grant access.
export async function upsertUserSeen(
  db: Db,
  { ssoUserId, email, name }: { ssoUserId: string; email: string; name?: string }
): Promise<SsoUserAccessRecord> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  const now = new Date().toISOString();
  await collection.updateOne(
    { ssoUserId },
    {
      $set: { email, ...(name ? { name } : {}), updatedAt: now },
      $setOnInsert: { ssoUserId, orgAccess: {}, createdAt: now },
    },
    { upsert: true }
  );
  const record = await collection.findOne({ ssoUserId });
  return record as unknown as SsoUserAccessRecord;
}

// Issue #185 — no `upsert: true` here, unlike upsertUserSeen above: this is
// only ever called for a user who already has a record (created at their
// first login, before the tour could possibly have run), so a plain update
// is correct and doesn't need to duplicate upsertUserSeen's own
// $setOnInsert shape.
export async function markTourSeen(db: Db, ssoUserId: string): Promise<void> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  const now = new Date().toISOString();
  await collection.updateOne({ ssoUserId }, { $set: { tourSeenAt: now, updatedAt: now } });
}

export async function getUserAccess(db: Db, ssoUserIdOrEmail: string): Promise<SsoUserAccessRecord | null> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  return (await collection.findOne({
    $or: [{ ssoUserId: ssoUserIdOrEmail }, { email: ssoUserIdOrEmail }],
  })) as unknown as SsoUserAccessRecord | null;
}

export async function listAllUserAccess(db: Db): Promise<SsoUserAccessRecord[]> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  return (await collection.find({}).sort({ updatedAt: -1 }).toArray()) as unknown as SsoUserAccessRecord[];
}

const VALID_ROLES: OrgRole[] = ['admin', 'user'];

// role: null revokes access to that one brand (removes the key entirely,
// rather than storing a `'none'` role — an absent key and an explicit
// "no access" role would otherwise be two representations of the same
// state, an easy place for a future bug to check one and miss the other).
export async function setUserOrgAccess(
  db: Db,
  ssoUserId: string,
  brand: Brand,
  role: OrgRole | null
): Promise<SsoUserAccessRecord | null> {
  const canonicalBrand = brand ? await resolveBrand(brand) : null;
  if (!canonicalBrand || !(await getBrandConfig(canonicalBrand))) {
    throw new Error(`Unknown brand: ${brand}`);
  }
  if (role !== null && !VALID_ROLES.includes(role)) {
    throw new Error(`Invalid role: ${role}`);
  }
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  const now = new Date().toISOString();
  if (role === null) {
    const unsetFields: Record<string, ''> = { [`orgAccess.${canonicalBrand}`]: '' };
    if (canonicalBrand === 'sport-listing') unsetFields['orgAccess.cogmap'] = '';
    if (canonicalBrand === 'racket-land') unsetFields['orgAccess.padel-africa'] = '';
    await collection.updateOne({ ssoUserId }, { $unset: unsetFields, $set: { updatedAt: now } });
  } else {
    const updateOps: Record<string, any> = {
      $set: { [`orgAccess.${canonicalBrand}`]: role, updatedAt: now },
    };
    if (canonicalBrand === 'sport-listing' && brand !== 'sport-listing') {
      updateOps.$unset = { 'orgAccess.cogmap': '' };
    }
    if (canonicalBrand === 'racket-land' && brand !== 'racket-land') {
      updateOps.$unset = { 'orgAccess.padel-africa': '' };
    }
    await collection.updateOne({ ssoUserId }, updateOps);
  }
  return getUserAccess(db, ssoUserId);
}

// Issue 271: Admin-managed linked mailbox aliases (e.g. personal SSO email
// linked to corporate Google Workspace mailboxes). Stored normalized lowercase.
export const KNOWN_USER_ALIASES: Record<string, string[]> = {
  'moldovancsaba@gmail.com': ['coo@seyuselfies.com', 'office@seyuselfies.com'],
  'coo@seyuselfies.com': ['moldovancsaba@gmail.com', 'office@seyuselfies.com'],
  'office@seyuselfies.com': ['moldovancsaba@gmail.com', 'coo@seyuselfies.com'],
  'ricardo.rmbd@gmail.com': ['ricardo.maia@seyuselfies.com'],
  'ricardo.maia@seyuselfies.com': ['ricardo.rmbd@gmail.com'],
};

export async function resolveLinkedUserIdentities(
  db: Db,
  userIdOrEmail: string
): Promise<{ userIds: string[]; emails: string[] }> {
  const userIds = new Set<string>();
  const emails = new Set<string>();

  if (userIdOrEmail) {
    if (userIdOrEmail.includes('@')) {
      emails.add(userIdOrEmail.toLowerCase().trim());
    } else {
      userIds.add(userIdOrEmail);
    }
  }

  // Look up matching records in sso_user_access
  const ssoRecords = await db.collection(COLLECTION)
    .find({
      $or: [
        ...(userIds.size > 0 ? [{ ssoUserId: { $in: Array.from(userIds) } }] : []),
        ...(emails.size > 0 ? [{ email: { $in: Array.from(emails) } }] : []),
        ...(emails.size > 0 ? [{ aliases: { $in: Array.from(emails) } }] : []),
      ],
    }, { projection: { ssoUserId: 1, email: 1, aliases: 1 } })
    .toArray()
    .catch(() => []);

  for (const s of ssoRecords) {
    if (s.ssoUserId) userIds.add(s.ssoUserId);
    if (s.email) emails.add(s.email.toLowerCase().trim());
    if (Array.isArray(s.aliases)) {
      for (const a of s.aliases) {
        if (typeof a === 'string' && a.includes('@')) emails.add(a.toLowerCase().trim());
      }
    }
  }

  // Query KNOWN_USER_ALIASES mapping
  for (const em of Array.from(emails)) {
    const known = KNOWN_USER_ALIASES[em] || [];
    for (const k of known) {
      emails.add(k.toLowerCase().trim());
    }
  }

  // Second pass to find any additional SSO user IDs for aliases discovered from KNOWN_USER_ALIASES
  if (emails.size > 0) {
    const additionalRecords = await db.collection(COLLECTION)
      .find({
        $or: [
          { email: { $in: Array.from(emails) } },
          { aliases: { $in: Array.from(emails) } },
        ],
      }, { projection: { ssoUserId: 1, email: 1 } })
      .toArray()
      .catch(() => []);
    for (const s of additionalRecords) {
      if (s.ssoUserId) userIds.add(s.ssoUserId);
      if (s.email) emails.add(s.email.toLowerCase().trim());
    }
  }

  return { userIds: Array.from(userIds), emails: Array.from(emails) };
}

// Issue 271: Admin-managed mailbox aliases for a user
export async function setUserAliases(
  db: Db,
  ssoUserId: string,
  aliases: string[]
): Promise<SsoUserAccessRecord | null> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  const now = new Date().toISOString();
  const cleanAliases = Array.from(
    new Set(
      aliases
        .map((a) => (typeof a === 'string' ? a.trim().toLowerCase() : ''))
        .filter((a) => a.includes('@'))
    )
  );
  await collection.updateOne(
    { ssoUserId },
    { $set: { aliases: cleanAliases, updatedAt: now } }
  );
  return getUserAccess(db, ssoUserId);
}

export async function getUserAliases(
  db: Db,
  ssoUserIdOrEmail: string
): Promise<string[]> {
  const record = await getUserAccess(db, ssoUserIdOrEmail);
  return record?.aliases || [];
}

// --- Pure functions below: no DB, no network, fully unit-testable. ---

// Issue #195 — these stay synchronous and DB-free on purpose (so
// tests/lib/sso-access.test.ts can keep unit-testing them with zero
// database), even though the brand registry itself is now Mongo-backed.
// Instead of importing brand config at module scope, the one real caller
// per request (app/api/auth/session/route.ts, app/api/oauth/callback/route.ts
// — both already async with DB access) resolves `Object.keys(await
// getAllBrandConfigs())` once and passes it in as `allBrands`.

// Always returns brands in `allBrands`'s own canonical order, never
// MongoDB's field-insertion order for `orgAccess` — which depends on the
// sequence a super admin happened to click through in /admin/users and
// isn't a reliable way to define "first" for anything. This ordering is
// now meaningful, not cosmetic: resolveLoginDestination() below sends a
// user to their first accessible brand's Forecast page.
function lookupOrgRole(orgAccess: OrgAccessMap | undefined, brand: Brand): OrgRole | undefined {
  if (!orgAccess) return undefined;
  if (orgAccess[brand]) return orgAccess[brand];
  if (brand === 'sport-listing' && orgAccess['cogmap']) return orgAccess['cogmap'];
  if (brand === 'racket-land' && orgAccess['padel-africa']) return orgAccess['padel-africa'];
  return undefined;
}

export function getAccessibleBrands(email: string | undefined, orgAccess: OrgAccessMap | undefined, allBrands: Brand[]): Brand[] {
  if (isSuperAdminEmail(email)) return allBrands;
  return allBrands.filter((brand) => Boolean(lookupOrgRole(orgAccess, brand)));
}

export function hasAccessToBrand(email: string | undefined, orgAccess: OrgAccessMap | undefined, brand: Brand): boolean {
  if (isSuperAdminEmail(email)) return true;
  return Boolean(lookupOrgRole(orgAccess, brand));
}

export function getRoleForBrand(email: string | undefined, orgAccess: OrgAccessMap | undefined, brand: Brand): OrgRole | null {
  if (isSuperAdminEmail(email)) return 'admin';
  return lookupOrgRole(orgAccess, brand) || null;
}

// Where app/api/oauth/callback/route.ts sends a user right after a
// successful login. DoneIsBetter's own app-level permissionStatus is
// checked first (pending/revoked are their gate, not this app's); only once
// that's clear does this app's own zero-organization-access state matter —
// approved by DoneIsBetter but not yet assigned to any brand here is a
// genuinely first-time user, not a login failure, and gets the same warm
// "we'll be in touch" page as a DoneIsBetter-pending user. A user with at
// least one accessible brand lands on that brand's own Forecast page
// (owner-requested — a genuinely useful landing page, not the brand-
// agnostic marketing root) rather than a generic "/" — "first" is
// getAccessibleBrands()'s own canonical-order first entry, deterministic
// regardless of the order access was granted in.
export async function setUserPreferences(
  db: Db,
  ssoUserId: string,
  updates: {
    preferredStartScreen?: PreferredStartScreen | null;
    hideNeedsReplyBrand?: { brand: string; hide: boolean };
  }
): Promise<SsoUserAccessRecord | null> {
  const collection = db.collection<SsoUserAccessRecord>(COLLECTION);
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, string> = {};

  if (updates.preferredStartScreen !== undefined) {
    if (updates.preferredStartScreen === null) {
      $unset.preferredStartScreen = '';
    } else if (isPreferredStartScreen(updates.preferredStartScreen)) {
      $set.preferredStartScreen = updates.preferredStartScreen;
    }
  }

  if (updates.hideNeedsReplyBrand) {
    const cleanBrand = updates.hideNeedsReplyBrand.brand.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (cleanBrand) {
      if (updates.hideNeedsReplyBrand.hide) {
        $set[`hideNeedsReplyByBrand.${cleanBrand}`] = true;
      } else {
        $unset[`hideNeedsReplyByBrand.${cleanBrand}`] = '';
      }
    }
  }

  const updateOp: Record<string, unknown> = { $set };
  if (Object.keys($unset).length > 0) updateOp.$unset = $unset;
  await collection.updateOne({ ssoUserId }, updateOp);
  return getUserAccess(db, ssoUserId);
}

export function sanitizeReturnTo(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\r') || trimmed.includes('\n')) {
    return null;
  }
  if (trimmed.startsWith('/api/auth/') || trimmed.startsWith('/api/oauth/')) {
    return null;
  }
  return trimmed;
}

function isReturnToAccessible(returnTo: string, accessibleBrands: Brand[], allBrands: Brand[]): boolean {
  const pathname = returnTo.split('?')[0].split('#')[0];
  const match = pathname.match(
    /^\/(?:sales|today|inbox|contacts|whats-new|salessettings|forecast|reports|accounts|battlecards|outreach\/[a-z-]+|admin\/products|admin\/prompts|automation|documents|account)\/([^/]+)/
  );
  if (match) {
    const requestedBrand = match[1];
    if (allBrands.includes(requestedBrand as Brand)) {
      return accessibleBrands.includes(requestedBrand as Brand);
    }
    return false;
  }
  return true;
}

export function resolveLoginDestination(
  permissionStatus: 'pending' | 'approved' | 'revoked' | undefined | null,
  email: string | undefined,
  orgAccess: OrgAccessMap | undefined,
  allBrands: Brand[],
  options?: {
    preferredStartScreen?: PreferredStartScreen | null;
    returnTo?: string | null;
  }
): string {
  if (permissionStatus === 'pending') return '/access-pending';
  if (permissionStatus === 'revoked') return '/access-denied';
  const accessibleBrands = getAccessibleBrands(email, orgAccess, allBrands);
  if (accessibleBrands.length === 0) return '/access-pending';

  const safeReturnTo = sanitizeReturnTo(options?.returnTo);
  if (safeReturnTo && safeReturnTo !== '/' && isReturnToAccessible(safeReturnTo, accessibleBrands, allBrands)) {
    return safeReturnTo;
  }

  const screen = isPreferredStartScreen(options?.preferredStartScreen)
    ? options!.preferredStartScreen
    : 'forecast';
  return `/${screen}/${accessibleBrands[0]}`;
}
