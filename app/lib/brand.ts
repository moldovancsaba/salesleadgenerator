import 'server-only';
import clientPromise, { isMongoConfigured } from '../../lib/mongodb';
import { FALLBACK_BRAND_CONFIG, type BrandConfig, type BrandRecord, type Brand } from './brand-constants';
import { DEFAULT_HUBS, loadHubs, sharedTermsFor, type Hub } from '../../lib/hubs';

export * from './brand-constants';

// This file is server-only (imports lib/mongodb.ts) as of issue #195 — a
// Client Component must import types/constants from ./brand-constants
// directly (or rely on TypeScript's automatic erasure of `import type`,
// which is safe from either file) rather than a runtime *value* from this
// file. The `server-only` import above turns an accidental client import of
// this file into an explicit, clear build-time error instead of the
// confusing "Module not found: net" webpack failure that motivated this split.

const BRANDS_COLLECTION = 'brands';

// Deliberately reads clientPromise itself rather than taking a `db: Db`
// parameter (unlike e.g. lib/pipeline-weights.ts's getPipelineWeights) —
// brand config is resolved on nearly every request, including many call
// sites (route-matching in a Server Component, resolveBrand() before any
// other DB work) that today do no DB work at all just to look up a brand.
// Requiring every caller to first open a `db` handle would be a much bigger
// diff than the "add await" this migration is meant to be, and would open a
// Mongo connection eagerly in places that currently don't need one.
async function loadAllBrandDocs(): Promise<BrandRecord[] | null> {
  if (!isMongoConfigured()) return null;
  try {
    const client = await clientPromise;
    const db = client.db();
    return await db.collection<BrandRecord>(BRANDS_COLLECTION).find({}).toArray();
  } catch {
    return null;
  }
}

let indexesEnsured = false;
// Idempotent, lazy-ensured — same pattern as app/lib/forecast-snapshot.ts's
// own indexesEnsured flag. Unique on `slug`; unique multikey on `aliases`
// (each brand's own slug is included in its own aliases array, so a new
// brand's alias can never collide with an existing brand's slug either).
async function ensureBrandIndexes(): Promise<void> {
  if (indexesEnsured || !isMongoConfigured()) return;
  try {
    const client = await clientPromise;
    const db = client.db();
    await db.collection(BRANDS_COLLECTION).createIndex({ slug: 1 }, { unique: true });
    await db.collection(BRANDS_COLLECTION).createIndex({ aliases: 1 }, { unique: true });
    indexesEnsured = true;
  } catch {
    // Best-effort — a transient failure here just means the next call retries.
  }
}

export async function getAllBrandConfigs(): Promise<Record<string, BrandConfig>> {
  const docs = await loadAllBrandDocs();
  if (!docs || docs.length === 0) return FALLBACK_BRAND_CONFIG;
  const result: Record<string, BrandConfig> = {};
  for (const { slug, createdAt, createdBy, updatedAt, ...config } of docs) {
    result[slug] = config;
  }
  return result;
}

export async function getBrandConfig(slug: string): Promise<BrandConfig | null> {
  const all = await getAllBrandConfigs();
  if (all[slug]) return all[slug];
  const normalized = String(slug || '').trim().toLowerCase();
  if (!normalized) return null;
  if (all[normalized]) return all[normalized];
  for (const [, config] of Object.entries(all)) {
    if (config.aliases.includes(normalized)) return config;
  }
  return null;
}

// Preserves the resolveBrand contract while rebranding `cogmap` -> `sport-listing`
// (issue 373): an empty/missing value resolves to `'sport-listing'` (or whichever
// configured brand owns the primary/legacy alias), while a genuinely unrecognized
// non-empty value returns `null` (never a silently guessed brand).
export async function resolveBrand(value: string | undefined | null): Promise<Brand | null> {
  const normalized = String(value || '').trim().toLowerCase();
  const all = await getAllBrandConfigs();
  if (!normalized) {
    if (all['sport-listing']) return 'sport-listing';
    for (const [slug, config] of Object.entries(all)) {
      if (slug === 'cogmap' || config.aliases.includes('cogmap')) return slug;
    }
    return Object.keys(all)[0] || 'sport-listing';
  }
  // Exact slug match takes precedence over alias matches
  if (all[normalized]) return normalized as Brand;
  for (const [slug, config] of Object.entries(all)) {
    if (config.aliases.includes(normalized)) return slug;
  }
  return null;
}

// The derived replacement for the old hand-maintained, must-stay-symmetric
// FORBIDDEN_BRAND_TERMS map (lib/validate-lead.ts) — the forbidden set for
// `brand` is simply the union of every *other* brand's own ownNameTerms.
// Resolves alias inputs (e.g. `cogmap` -> `sport-listing`, `padel-africa` ->
// `racket-land`) first so legacy aliases never treat their own workspace terms
// as forbidden (issue 373).
export async function getForbiddenTermsFor(brand: string): Promise<string[]> {
  const normalized = String(brand || '').trim().toLowerCase();
  const all = await getAllBrandConfigs();
  let canonical = normalized;
  if (normalized && !all[normalized]) {
    for (const [slug, config] of Object.entries(all)) {
      if (config.aliases.includes(normalized)) {
        canonical = slug;
        break;
      }
    }
  }
  const terms = new Set<string>();

  // padel-africa and racket-land represent the same vertical/ecosystem
  const isRacketVertical = (b: string) => b === 'padel-africa' || b === 'racket-land';

  for (const [slug, config] of Object.entries(all)) {
    if (slug === canonical) continue;
    if (isRacketVertical(canonical) && isRacketVertical(slug)) continue;
    for (const term of config.ownNameTerms) terms.add(term);
  }
  // Industry words a hub shares (issue #408) are free for its members; brand
  // names stay forbidden.
  for (const term of sharedTermsFor(await loadHubsForTerms(), canonical)) terms.delete(term);
  return Array.from(terms);
}

async function loadHubsForTerms(): Promise<Hub[]> {
  if (!isMongoConfigured()) return DEFAULT_HUBS;
  try {
    const client = await clientPromise;
    return (await loadHubs(client.db())).hubs;
  } catch {
    return DEFAULT_HUBS;
  }
}

export async function createBrand(record: BrandRecord): Promise<void> {
  await ensureBrandIndexes();
  const client = await clientPromise;
  const db = client.db();
  await db.collection<BrandRecord>(BRANDS_COLLECTION).insertOne(record);
}

// Persisted registry records including audit timestamps (issue #363). Unlike
// getAllBrandConfigs() this never falls back to the built-in list: an empty
// result means the `brands` collection itself is empty/unavailable.
export async function getAllBrandRecords(): Promise<BrandRecord[]> {
  const docs = await loadAllBrandDocs();
  return (docs ?? []).map(({ _id, ...rest }: any) => rest as BrandRecord);
}

export type BrandUpdate = Partial<Pick<
  BrandConfig,
  | 'label'
  | 'currency'
  | 'aliases'
  | 'ownNameTerms'
  | 'forecastModel'
  | 'salesVocabulary'
  | 'fromEmail'
  | 'needsLeadGeneration'
  | 'needsEnrichment'
  | 'connectedManagementService'
>>;

export async function updateBrand(slug: string, update: BrandUpdate, now: string = new Date().toISOString()): Promise<boolean> {
  await ensureBrandIndexes();
  const client = await clientPromise;
  const db = client.db();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, ''> = {};
  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) {
      $unset[key] = '';
    } else {
      $set[key] = value;
    }
  }
  const res = await db.collection(BRANDS_COLLECTION).updateOne(
    { slug },
    Object.keys($unset).length > 0 ? { $set, $unset } : { $set }
  );
  return res.matchedCount > 0;
}

export async function deleteBrand(slug: string): Promise<boolean> {
  const client = await clientPromise;
  const db = client.db();
  const res = await db.collection(BRANDS_COLLECTION).deleteOne({ slug });
  return res.deletedCount > 0;
}

export async function countBrandLeads(dbCollection: string): Promise<number> {
  const client = await clientPromise;
  const db = client.db();
  return db.collection(dbCollection).countDocuments({}, { limit: 1 });
}
