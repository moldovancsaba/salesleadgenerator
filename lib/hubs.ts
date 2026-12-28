// Industry hubs (issue #408). A hub joins a home client and member clients of
// one industry so they share do-not-contact entries and industry words, and
// later organisations and contacts (docs/HUBS.md). Pipeline state (stages,
// notes, deals) is never shared.

import type { Db } from 'mongodb';

export const HUBS_COLLECTION = 'hubs';

export interface HubMember {
  brand: string;
  sendLeads: boolean;
  receiveLeads: boolean;
  sharePeople: boolean;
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
      brand, sendLeads: true, receiveLeads: true, sharePeople: true,
    })),
    sharedTerms: SPORT_SHARED_TERMS,
  },
];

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
