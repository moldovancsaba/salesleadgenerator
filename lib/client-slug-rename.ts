import 'server-only';
import type { Db } from 'mongodb';
import type { BrandRecord } from '@/app/lib/brand-constants';
import type { BrandUpdate } from '@/app/lib/brand';
import { CLIENT_SLUG_RE, sanitizeStringArray } from '@/lib/admin-client-input';

const BRANDS_COLLECTION = 'brands';
const COMPANY_SETTINGS_COLLECTION = 'company_settings';
const SSO_USER_ACCESS_COLLECTION = 'sso_user_access';

// All collections storing `{ brand: <slug> }` documents across the workspace.
// Note: each client's lead collection (`BrandRecord.dbCollection`, e.g. `leads`,
// `padel_africa_leads`, `testco_leads`) is intentionally decoupled from `slug`
// and never renamed, so zero lead documents are moved or orphaned (issue 370).
export const BRAND_SCOPED_COLLECTIONS = [
  'company_settings',
  'products',
  'pipelines',
  'cadences',
  'outreach_templates',
  'outreach_logs',
  'outcomelogs',
  'activityLog',
  'inbox_thread_states',
  'gmailSyncCursors',
  'gmail_draft_dispatches',
  'external_assistant_drafts',
  'integration_connections',
  'integration_oauth_states',
  'landing_pages',
  'documents',
  'battlecards',
  'automation_rules',
  'automation_rule_firings',
  'report_definitions',
  'forecast_snapshots',
  'quota_targets',
  'quotes',
  'saved_filters',
  'teams',
  'api_keys',
  'webhooks',
  'webhook_deliveries',
  'duplicate_reviews',
  'contactSuggestions',
  'calendar_sync_settings',
  'scheduling_settings',
  'scheduling_slot_claims',
  'ticket_size_calibration',
  'winrate_calibration',
  'searchlearnings',
  'suppressed_recipients',
  'bulkActionUndoTokens',
] as const;

export type RenameClientSlugResult =
  | { ok: true; newSlug: string }
  | { ok: false; status: 400 | 409; error: string };

export async function validateAndRenameClientSlug(
  db: Db,
  params: {
    current: BrandRecord;
    allRecords: BrandRecord[];
    rawNewSlug: unknown;
    rawAliases?: unknown;
    update: BrandUpdate;
    now?: string;
  }
): Promise<RenameClientSlugResult> {
  const { current, allRecords, rawNewSlug, rawAliases, update } = params;
  const oldSlug = current.slug;
  const now = params.now || new Date().toISOString();

  const newSlug = typeof rawNewSlug === 'string' ? rawNewSlug.trim().toLowerCase() : '';
  if (!CLIENT_SLUG_RE.test(newSlug)) {
    return {
      ok: false,
      status: 400,
      error: 'slug must be 2-32 lowercase letters, numbers, or hyphens, starting with a letter',
    };
  }

  // Build updated aliases: always include `newSlug`, and keep `oldSlug` as a
  // backward-compatible alias unless the caller passed an explicit aliases array
  // that deliberately omitted `oldSlug`.
  const baseAliases =
    rawAliases !== undefined
      ? sanitizeStringArray(rawAliases)
      : [oldSlug, ...(current.aliases || [])];
  const nextAliases = Array.from(new Set([newSlug, ...baseAliases]));

  // Check collisions against every other persisted brand's slug & aliases
  for (const other of allRecords) {
    if (other.slug === oldSlug) continue;
    if (other.slug === newSlug || other.aliases.includes(newSlug)) {
      return {
        ok: false,
        status: 409,
        error: `Slug "${newSlug}" already belongs to client "${other.slug}"`,
      };
    }
    const aliasCollision = nextAliases.find(
      (a) => a === other.slug || other.aliases.includes(a)
    );
    if (aliasCollision) {
      return {
        ok: false,
        status: 409,
        error: `Alias "${aliasCollision}" already belongs to client "${other.slug}"`,
      };
    }
  }

  // Also ensure `newSlug` does not collide with another brand's custom inboundFormSlug
  const collidingForm = await db
    .collection(COMPANY_SETTINGS_COLLECTION)
    .findOne({ brand: { $ne: oldSlug }, inboundFormSlug: newSlug }, { projection: { brand: 1 } });
  if (collidingForm?.brand) {
    return {
      ok: false,
      status: 409,
      error: `Slug "${newSlug}" is already used as a custom form slug by "${collidingForm.brand}"`,
    };
  }

  const baseTerms = update.ownNameTerms ?? current.ownNameTerms ?? [];
  const nextOwnNameTerms = Array.from(new Set([newSlug, ...baseTerms]));

  const $set: Record<string, unknown> = {
    slug: newSlug,
    aliases: nextAliases,
    ownNameTerms: nextOwnNameTerms,
    updatedAt: now,
  };
  const $unset: Record<string, ''> = {};

  for (const [key, value] of Object.entries(update)) {
    if (key === 'aliases' || key === 'ownNameTerms') continue;
    if (value === undefined) {
      $unset[key] = '';
    } else {
      $set[key] = value;
    }
  }

  const brandsColl = db.collection(BRANDS_COLLECTION);
  await brandsColl.updateOne(
    { slug: oldSlug },
    Object.keys($unset).length > 0 ? { $set, $unset } : { $set }
  );

  // Cascade `{ brand: oldSlug }` -> `{ brand: newSlug }` across workspace collections.
  // `dbCollection` itself is preserved unchanged on the brand record.
  for (const collName of BRAND_SCOPED_COLLECTIONS) {
    try {
      await db.collection(collName).updateMany(
        { brand: oldSlug },
        { $set: { brand: newSlug } }
      );
    } catch {
      // Best-effort per collection if an environment lacks documents or has pre-existing duplicates
    }
  }

  // If company_settings had `inboundFormSlug` equal to `newSlug`, clear it to '' (now default)
  try {
    await db.collection(COMPANY_SETTINGS_COLLECTION).updateMany(
      { brand: newSlug, inboundFormSlug: newSlug },
      { $set: { inboundFormSlug: '' } }
    );
  } catch {
    // Non-fatal
  }

  // Prompts and tenant_operations key workspace-default rows by `{ brand: slug, tenantId: slug }`
  for (const tenantColl of ['prompts', 'tenant_operations'] as const) {
    try {
      await db.collection(tenantColl).updateMany(
        { brand: oldSlug, tenantId: oldSlug },
        { $set: { brand: newSlug, tenantId: newSlug } }
      );
      await db.collection(tenantColl).updateMany(
        { brand: oldSlug },
        { $set: { brand: newSlug } }
      );
    } catch {
      // Non-fatal
    }
  }

  // Migrate per-user orgAccess and hideNeedsReplyByBrand keys in sso_user_access
  try {
    await db.collection(SSO_USER_ACCESS_COLLECTION).updateMany(
      { [`orgAccess.${oldSlug}`]: { $exists: true } },
      {
        $rename: { [`orgAccess.${oldSlug}`]: `orgAccess.${newSlug}` },
        $set: { updatedAt: now },
      }
    );
    await db.collection(SSO_USER_ACCESS_COLLECTION).updateMany(
      { [`hideNeedsReplyByBrand.${oldSlug}`]: { $exists: true } },
      {
        $rename: { [`hideNeedsReplyByBrand.${oldSlug}`]: `hideNeedsReplyByBrand.${newSlug}` },
        $set: { updatedAt: now },
      }
    );
  } catch {
    // Non-fatal
  }

  return { ok: true, newSlug };
}
