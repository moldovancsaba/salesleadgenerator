// Industry hubs (issue 408). A hub joins a home client and member clients of
// one industry so they share do-not-contact entries and industry words, and
// later organisations and contacts (docs/HUBS.md). Pipeline state (stages,
// notes, deals) is never shared.

import type { Db } from 'mongodb';

export const HUBS_COLLECTION = 'hubs';

export interface HubMember {
  brand: string;
  /** Offers its clubs to racket.land as new venues (lib/racket-land-candidates.ts). */
  sendLeads: boolean;
  /** On Racket Land's row: racket.land takes those offers. No effect on other rows. */
  receiveLeads: boolean;
  /** Gives its people to the hub (lib/hub-people.ts). */
  sharePeople: boolean;
  /** Gets the hub's people (issue 416). Older saved hubs have none: it then follows sharePeople. */
  getPeople: boolean;
  /** Its leads become leads of the home client (lib/hub-leads.ts, issue 428). */
  giveLeads: boolean;
  /** The hub's organisations of these sports become its leads; empty = none. */
  getLeadSports: string[];
}

export interface Hub {
  slug: string;
  name: string;
  industry: string;
  homeBrand: string;
  members: HubMember[];
  // Industry words every member may use in its own lead text, even when they
  // appear in another member's ownNameTerms (app/lib/brand.ts).
  sharedTerms: string[];
  updatedAt?: string;
  updatedBy?: string;
}

/** What Racket Land gets from the hub until its row says otherwise. */
export const RACKET_SPORTS = ['tennis', 'padel', 'squash', 'badminton', 'pickleball', 'table-tennis'];
const defaultLeadSports = (brand: string) => (brand === 'racket-land' ? RACKET_SPORTS : []);

const SPORT_SHARED_TERMS = [
  'racket', 'rackets', 'tennis', 'padel', 'pickleball', 'squash', 'badminton',
  'court booking', 'court reservation', 'venue listing',
];

// Used while the collection is empty; the first save in /admin/hubs persists it.
export const DEFAULT_HUBS: Hub[] = [
  {
    slug: 'sport',
    name: 'Sport hub',
    industry: 'sport',
    homeBrand: 'sport-listing',
    members: ['seyu', 'racket-land', 'bozsik'].map((brand) => ({
      brand, sendLeads: true, receiveLeads: true, sharePeople: true, getPeople: true, giveLeads: true, getLeadSports: defaultLeadSports(brand),
    })),
    sharedTerms: SPORT_SHARED_TERMS,
  },
];

/**
 * Hub features switched off in code, and the one reason the Hubs page shows (issue 414, 416). One place, read by
 * the hourly jobs and by the page, so a switch never suggests something that does not run. The switches are still
 * saved while a feature is paused.
 */
export const HUB_PAUSES: { people: boolean; venues: boolean; reason: string } = {
  // Both back on 2026-12-28 after the issue 414 clean-up was checked (owner's word): people sharing first, venue offers
  // once racket.land was connected (issue 415).
  people: false,
  venues: false,
  reason: 'since 28 December 2026 (issue 414). The switches are kept.',
};

const SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;

function cleanList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const v = item.trim().toLowerCase();
    if (v && v.length <= 80 && !out.includes(v)) out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

export function normalizeHub(input: unknown): { hub: Hub } | { error: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const slug = typeof raw.slug === 'string' ? raw.slug.trim().toLowerCase() : '';
  if (!SLUG_RE.test(slug)) return { error: 'slug must be 2-32 lowercase letters, numbers or hyphens' };
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) return { error: 'name is required' };
  const industry = typeof raw.industry === 'string' ? raw.industry.trim().toLowerCase().slice(0, 40) : '';
  if (!industry) return { error: 'industry is required' };
  const homeBrand = typeof raw.homeBrand === 'string' ? raw.homeBrand.trim().toLowerCase() : '';
  if (!homeBrand) return { error: 'homeBrand is required' };

  const members: HubMember[] = [];
  for (const m of Array.isArray(raw.members) ? raw.members : []) {
    const rec = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    const brand = typeof rec.brand === 'string' ? rec.brand.trim().toLowerCase() : '';
    if (!brand || brand === homeBrand || members.some((x) => x.brand === brand)) continue;
    members.push({
      brand,
      sendLeads: rec.sendLeads !== false,
      receiveLeads: rec.receiveLeads !== false,
      sharePeople: rec.sharePeople !== false,
      getPeople: rec.getPeople === undefined ? rec.sharePeople !== false : rec.getPeople !== false,
      giveLeads: rec.giveLeads !== false,
      getLeadSports: rec.getLeadSports === undefined ? defaultLeadSports(brand) : cleanList(rec.getLeadSports, 40),
    });
  }
  return { hub: { slug, name, industry, homeBrand, members, sharedTerms: cleanList(raw.sharedTerms, 200) } };
}

export function hubBrands(hub: Hub): string[] {
  return [hub.homeBrand, ...hub.members.map((m) => m.brand)];
}

export function hubsForBrand(hubs: Hub[], brand: string): Hub[] {
  const b = String(brand || '').trim().toLowerCase();
  return hubs.filter((h) => hubBrands(h).includes(b));
}

/** Every other client that shares a hub with `brand` (home and members). */
export function hubPeers(hubs: Hub[], brand: string): string[] {
  const b = String(brand || '').trim().toLowerCase();
  const peers = new Set<string>();
  for (const hub of hubsForBrand(hubs, b)) {
    for (const other of hubBrands(hub)) if (other !== b) peers.add(other);
  }
  return Array.from(peers);
}

export function sharedTermsFor(hubs: Hub[], brand: string): string[] {
  const terms = new Set<string>();
  for (const hub of hubsForBrand(hubs, brand)) for (const t of hub.sharedTerms) terms.add(t);
  return Array.from(terms);
}

export async function loadHubs(db: Db): Promise<{ hubs: Hub[]; persisted: boolean }> {
  try {
    const docs = await db.collection(HUBS_COLLECTION).find({}).toArray();
    if (docs.length === 0) return { hubs: DEFAULT_HUBS, persisted: false };
    const hubs: Hub[] = [];
    for (const doc of docs) {
      const res = normalizeHub(doc);
      if ('hub' in res) hubs.push({ ...res.hub, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy });
    }
    return { hubs, persisted: true };
  } catch {
    // Unreadable: keep the built-in hubs so sharing (and blocking) still holds.
    return { hubs: DEFAULT_HUBS, persisted: false };
  }
}

/**
 * Brands whose own config flags them hub-excluded (issue #432,
 * `hubExcluded` in app/lib/brand-constants.ts). Read from the persisted
 * brand documents — the same source getAllBrandConfigs() serves — so the
 * copy ticks enforce exactly what the admin surface shows.
 *
 * Returns null when the brand store cannot be read: the exclusions are
 * then unknown, and every caller must fail closed (skip sharing for that
 * run). An empty set would silently re-enable an excluded client on a
 * transient read failure — and a hub document saved before the exclusion
 * is exactly the case the admin write check cannot protect (review
 * round, issue #432).
 */
export async function loadHubExcludedBrands(db: Db): Promise<Set<string> | null> {
  const excluded = new Set<string>();
  try {
    const docs = await db.collection('brands').find({ hubExcluded: true }).toArray();
    for (const doc of docs) {
      if (typeof doc.slug === 'string' && doc.slug) excluded.add(doc.slug);
    }
  } catch {
    return null;
  }
  return excluded;
}

/** Why this hub may not be saved, or null when every brand in it may join a hub (issue #432). */
export function hubExclusionError(hub: Hub, excluded: Set<string>): string | null {
  const involved = [hub.homeBrand, ...hub.members.map((m) => m.brand)];
  const blocked = involved.filter((b) => excluded.has(b));
  if (blocked.length === 0) return null;
  return `Client(s) excluded from hubs: ${blocked.join(', ')}`;
}

/**
 * Hub membership with excluded brands removed (issue #432): a hub whose
 * home is excluded disappears entirely, and an excluded member is dropped
 * from every hub — so the copy ticks never read from or write to an
 * excluded brand even if a hub document predates the exclusion.
 */
export function pruneHubExcluded(hubs: Hub[], excluded: Set<string>): Hub[] {
  if (excluded.size === 0) return hubs;
  return hubs
    .filter((h) => !excluded.has(h.homeBrand))
    .map((h) => ({ ...h, members: h.members.filter((m) => !excluded.has(m.brand)) }));
}

/**
 * Brand values a suppression entry of a hub peer may be stored under: each
 * peer's slug plus its aliases (e.g. `padel-africa` for `racket-land`).
 */
export async function hubPeerBrandValues(db: Db, brand: string): Promise<string[]> {
  const { hubs } = await loadHubs(db);
  let canonical = String(brand || '').trim().toLowerCase();
  const values = new Set<string>();
  try {
    const owner = await db.collection('brands').findOne({ aliases: canonical }, { projection: { slug: 1 } });
    if (owner && typeof owner.slug === 'string') canonical = owner.slug;
  } catch {
    // Alias lookup is best-effort; the slug itself still matches.
  }
  const peers = hubPeers(hubs, canonical);
  if (peers.length === 0) return [];
  for (const p of peers) values.add(p);
  try {
    const docs = await db.collection('brands')
      .find({ slug: { $in: peers } }, { projection: { aliases: 1 } })
      .toArray();
    for (const d of docs) for (const a of Array.isArray(d.aliases) ? d.aliases : []) {
      if (typeof a === 'string') values.add(a.toLowerCase());
    }
  } catch {
    // Same as above.
  }
  values.delete(canonical);
  values.delete(String(brand || '').trim().toLowerCase());
  return Array.from(values);
}

export async function saveHub(db: Db, hub: Hub, actor: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.collection(HUBS_COLLECTION).createIndex({ slug: 1 }, { unique: true });
  const { hubs, persisted } = await loadHubs(db);
  // First save persists the built-in hubs too, so none silently disappears.
  if (!persisted) {
    for (const h of hubs) {
      if (h.slug === hub.slug) continue;
      await db.collection(HUBS_COLLECTION).updateOne(
        { slug: h.slug },
        { $setOnInsert: { ...h, updatedAt: nowIso, updatedBy: actor } },
        { upsert: true }
      );
    }
  }
  await db.collection(HUBS_COLLECTION).updateOne(
    { slug: hub.slug },
    { $set: { ...hub, updatedAt: nowIso, updatedBy: actor } },
    { upsert: true }
  );
}
