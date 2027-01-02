// One organisation id per hub (issue #409, docs/HUBS.md). Every lead of a hub
// client is linked to a `hub_organisations` record by its strongest identity
// key, so the same organisation carries one id across clients, stored on the
// lead as `hubOrgIds.<hub slug>` (a client may be in several hubs). Lead
// records are never merged and no other lead field changes.

import { randomUUID } from 'crypto';
import type { Db } from 'mongodb';
import { NOT_A_COPY } from './hub-lead-copy';
import { hubBrands, loadHubExcludedBrands, loadHubs, pruneHubExcluded, type Hub } from './hubs';

export const HUB_ORGS_COLLECTION = 'hub_organisations';

// Hosts that name many organisations: a page there never identifies one.
const SHARED_HOSTS = [
  'facebook.com', 'instagram.com', 'linkedin.com', 'twitter.com', 'x.com', 'tiktok.com', 'youtube.com',
  'google.com', 'goo.gl', 'linktr.ee', 'wikipedia.org', 'wikidata.org', 'wix.com', 'wixsite.com',
  'blogspot.com', 'wordpress.com', 'sites.google.com', 'playtomic.io', 'playtomic.com', 'eventbrite.com',
  'meetup.com', 'yelp.com', 'tripadvisor.com', 'bit.ly',
];
// Branch pages of a chain share one host (docs/HUBS.md): match those on the page, not the host.
const BRANCH_PATH = /\/(locations?|clubs?|branch(es)?|venues?|studios?|gyms?|centers?|centres?)\//i;

// Search engines, search tools and placeholder hosts: a link there never names an organisation (issue #414: 1,041
// leads whose website was a Google search link had become one organisation).
const NO_KEY_HOSTS = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.[a-z.]+|baidu\.com|exa\.ai|example\.(com|org|net))$/;
const TRACKING_PARAM = /^(utm_.*|fbclid|gclid|mc_cid|mc_eid|ref|ref_src)$/i;

function hostOf(raw: string): { host: string; path: string; query: string } | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.')) return null;
    const params = [...url.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const query = params.length > 0 ? `?${params.map(([k, v]) => `${k}=${v}`).join('&')}` : '';
    return { host, path: url.pathname.replace(/\/+$/, '').toLowerCase(), query };
  } catch {
    return null;
  }
}

/** The page key of a lead's website (host, path and query without tracking parameters), or '' when it has no page. */
function pageKey(site: { host: string; path: string; query: string }): string {
  return site.path || site.query ? `page:${site.host}${site.path}${site.query}` : '';
}

/** The website host and page key of a lead, or null when it has no usable website. */
function leadSite(lead: Record<string, any>): { host: string; page: string } | null {
  const site = typeof lead.url === 'string' ? hostOf(lead.url.trim()) : null;
  return site ? { host: site.host, page: pageKey(site) } : null;
}

function isShared(host: string): boolean {
  return SHARED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Identity keys of a lead, strongest first. Name alone is never a key. `ambiguous` (issue #414, from
 * `sharedHostsOfHub`) holds hosts and page keys on which one client has several leads: such a host gives a page
 * key like a shared host, and such a page gives no key at all.
 */
export function orgKeysForLead(lead: Record<string, any>, ambiguous: ReadonlySet<string> = new Set()): string[] {
  const keys: string[] = [];
  const ext = lead.externalSource;
  if (ext && typeof ext === 'object' && ext.listingId) {
    keys.push(`listing:${String(ext.source || 'listing').toLowerCase()}:${String(ext.listingId)}`);
  }
  const site = typeof lead.url === 'string' ? hostOf(lead.url.trim()) : null;
  if (site && !NO_KEY_HOSTS.test(site.host)) {
    const page = pageKey(site);
    if (isShared(site.host) || ambiguous.has(site.host) || BRANCH_PATH.test(`${site.path}/`)) {
      if (page && !ambiguous.has(page)) keys.push(page);
    } else {
      keys.push(`domain:${site.host}`);
    }
  }
  return keys;
}

export type LinkResult = { hubOrgId: string; created: boolean; possibleSame: string[] };

type Pending = {
  createdAt: string; order: number; isNew: boolean; touched: boolean;
  keys: Set<string>; members: { brand: string; leadId: string }[]; names: Set<string>; countries: Set<string>; possibleSame: Set<string>;
};

/**
 * Links many leads of one client at once: one read of the matching
 * organisations and one bulk write, so a batch costs two round trips however
 * large it is. Each lead joins the oldest organisation any of its keys points
 * at (one created earlier in the same batch counts); the others are recorded as
 * `possibleSame` for review; nothing is merged. A lead with no key gets its own
 * organisation (`lead:<brand>:<id>`).
 */
export async function linkLeadsToHub(
  db: Db,
  hub: Hub,
  brand: string,
  leads: Record<string, any>[],
  now = new Date(),
  ambiguous: ReadonlySet<string> = new Set()
): Promise<LinkResult[]> {
  const coll = db.collection(HUB_ORGS_COLLECTION);
  const nowIso = now.toISOString();
  const prepared = leads.map((lead) => {
    const leadId = String(lead._id);
    const keys = orgKeysForLead(lead, ambiguous);
    return {
      leadId,
      keys: keys.length > 0 ? keys : [`lead:${brand}:${leadId}`],
      name: typeof lead.entity_name === 'string' ? lead.entity_name.trim() : '',
      country: typeof lead.country === 'string' ? lead.country.trim().toUpperCase() : '',
    };
  });
  const allKeys = [...new Set(prepared.flatMap((p) => p.keys))];
  const existing = allKeys.length > 0 ? await coll.find({ hub: hub.slug, keys: { $in: allKeys } }).toArray() : [];

  const orgs = new Map<string, Pending>();
  const byKey = new Map<string, string[]>();
  const register = (id: string, keys: Iterable<string>) => {
    for (const key of keys) {
      const list = byKey.get(key) || [];
      if (!list.includes(id)) list.push(id);
      byKey.set(key, list);
    }
  };
  const fresh = (createdAt: string, order: number, isNew: boolean): Pending => ({
    createdAt, order, isNew, touched: false, keys: new Set(), members: [], names: new Set(), countries: new Set(), possibleSame: new Set(),
  });
  // Clients already in each organisation: one client has at most one lead per organisation (issue #414).
  const clientsIn = new Map<string, Set<string>>();
  for (const doc of existing) {
    const id = String(doc.hubOrgId);
    orgs.set(id, fresh(String(doc.createdAt || ''), -1, false));
    register(id, Array.isArray(doc.keys) ? doc.keys : []);
    clientsIn.set(id, new Set((Array.isArray(doc.members) ? doc.members : []).map((m: any) => String(m.brand))));
  }

  let order = 0;
  const results: LinkResult[] = [];
  for (const p of prepared) {
    const ids = [...new Set(p.keys.flatMap((k) => byKey.get(k) || []))];
    // An organisation that already has another lead of this client is a different organisation (or a duplicate
    // lead): never joined, only recorded for review. This also stops chains of keys from growing one organisation.
    const open = ids.filter((id) => !(clientsIn.get(id) || new Set()).has(brand));
    let target: string;
    let created = false;
    if (open.length === 0) {
      target = `org_${randomUUID()}`;
      orgs.set(target, fresh(nowIso, order++, true));
      created = true;
    } else {
      open.sort((a, b) => {
        const x = orgs.get(a)!;
        const y = orgs.get(b)!;
        return x.createdAt === y.createdAt ? x.order - y.order : x.createdAt < y.createdAt ? -1 : 1;
      });
      target = open[0];
    }
    const possibleSame = ids.filter((id) => id !== target);
    const org = orgs.get(target)!;
    org.touched = true;
    const clients = clientsIn.get(target) || new Set<string>();
    clients.add(brand);
    clientsIn.set(target, clients);
    // A new organisation made because the matching ones already have this client takes only keys nobody holds.
    const keysToAdd = created && ids.length > 0 ? p.keys.filter((k) => !(byKey.get(k) || []).length) : p.keys;
    keysToAdd.forEach((k) => org.keys.add(k));
    org.members.push({ brand, leadId: p.leadId });
    if (p.name) org.names.add(p.name);
    if (p.country) org.countries.add(p.country);
    possibleSame.forEach((id) => org.possibleSame.add(id));
    register(target, keysToAdd);
    results.push({ hubOrgId: target, created, possibleSame });
  }

  const ops: any[] = [];
  for (const [hubOrgId, org] of orgs) {
    if (!org.touched) continue;
    if (org.isNew) {
      ops.push({ insertOne: { document: {
        hubOrgId, hub: hub.slug, keys: [...org.keys], names: [...org.names], countries: [...org.countries],
        members: org.members, possibleSame: [...org.possibleSame], createdAt: nowIso, updatedAt: nowIso,
      } } });
    } else {
      ops.push({ updateOne: { filter: { hubOrgId }, update: {
        $addToSet: {
          keys: { $each: [...org.keys] }, members: { $each: org.members }, names: { $each: [...org.names] },
          countries: { $each: [...org.countries] }, possibleSame: { $each: [...org.possibleSame] },
        },
        $set: { updatedAt: nowIso },
      } } });
    }
  }
  if (ops.length > 0) await coll.bulkWrite(ops, { ordered: false });
  return results;
}

/** One lead; see `linkLeadsToHub`. */
export async function linkLeadToHub(db: Db, hub: Hub, brand: string, lead: Record<string, any>, now = new Date(), ambiguous: ReadonlySet<string> = new Set()): Promise<LinkResult> {
  return (await linkLeadsToHub(db, hub, brand, [lead], now, ambiguous))[0];
}

/**
 * Hosts and pages that name many organisations for this hub (issue #414): any host or page on which one client
 * has two or more leads of its own (hub copies do not count, issue #428). Such a host is never a whole-site key, and such a page is no key at all.
 */
export async function sharedHostsOfHub(db: Db, hub: Hub, collectionFor: (brand: string) => Promise<string | null>): Promise<Set<string>> {
  const shared = new Set<string>();
  for (const brand of hubBrands(hub)) {
    const collName = await collectionFor(brand);
    if (!collName) continue;
    const seen = new Set<string>();
    const rows = await db.collection(collName).find({ url: { $exists: true }, ...NOT_A_COPY }, { projection: { _id: 0, url: 1 } }).toArray();
    for (const row of rows) {
      const site = leadSite(row);
      if (!site) continue;
      for (const k of [site.host, site.page]) {
        if (!k) continue;
        if (seen.has(k)) shared.add(k);
        else seen.add(k);
      }
    }
  }
  return shared;
}

export type HubLinkSummary = {
  linked: number; created: number; possibleSame: number; byBrand: Record<string, number>; stoppedEarly: boolean;
};

const CHUNK = 200;

/**
 * Links up to `limit` unlinked leads per hub client, in chunks of 200 (two
 * round trips for the organisations, one bulk write for the leads). Stops
 * between chunks once `budgetMs` is spent, so the run ends and records its
 * heartbeat well inside the platform's time limit; the next run continues.
 */
export async function runHubLinkTick(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  limit = 2000,
  budgetMs = 200_000
): Promise<HubLinkSummary> {
  const deadline = Date.now() + budgetMs;
  const summary: HubLinkSummary = { linked: 0, created: 0, possibleSame: 0, byBrand: {}, stoppedEarly: false };
  // Issue #432 — hub-excluded brands take no part in linking, either way.
  // Unreadable exclusion settings fail closed: no linking this run.
  const { hubs } = await loadHubs(db);
  const excluded = await loadHubExcludedBrands(db);
  if (excluded === null) {
    summary.stoppedEarly = true;
    return summary;
  }
  const activeHubs = pruneHubExcluded(hubs, excluded);
  await db.collection(HUB_ORGS_COLLECTION).createIndex({ hubOrgId: 1 }, { unique: true });
  await db.collection(HUB_ORGS_COLLECTION).createIndex({ hub: 1, keys: 1 });
  for (const hub of activeHubs) {
    const ambiguous = await sharedHostsOfHub(db, hub, collectionFor);
    for (const brand of hubBrands(hub)) {
      const collName = await collectionFor(brand);
      if (!collName) continue;
      const leads = db.collection(collName);
      let done = 0;
      while (done < limit) {
        if (Date.now() > deadline) {
          summary.stoppedEarly = true;
          return summary;
        }
        const batch = await leads
          .find({ [`hubOrgIds.${hub.slug}`]: { $exists: false } }, { projection: { _id: 1, url: 1, entity_name: 1, country: 1, externalSource: 1 } })
          .limit(Math.min(CHUNK, limit - done))
          .toArray();
        if (batch.length === 0) break;
        const results = await linkLeadsToHub(db, hub, brand, batch, new Date(), ambiguous);
        await leads.bulkWrite(
          batch.map((lead, i) => ({ updateOne: { filter: { _id: lead._id }, update: { $set: { [`hubOrgIds.${hub.slug}`]: results[i].hubOrgId } } } })),
          { ordered: false }
        );
        for (const res of results) {
          summary.linked += 1;
          if (res.created) summary.created += 1;
          if (res.possibleSame.length > 0) summary.possibleSame += 1;
        }
        summary.byBrand[brand] = (summary.byBrand[brand] || 0) + batch.length;
        done += batch.length;
        if (batch.length < CHUNK) break;
      }
    }
  }
  return summary;
}

export type OrgSizeReport = {
  organisations: number;
  over5Members: number;
  leadsInOver5: number;
  peopleInOver5: number;
  top: { hubOrgId: string; members: number; people: number; keys: string[]; brands: Record<string, number> }[];
};

/** Count-only report of hub organisation sizes (issue #414): totals and the 10 largest by member count. */
export async function largestHubOrganisations(db: Db): Promise<OrgSizeReport> {
  const coll = db.collection(HUB_ORGS_COLLECTION);
  const sized = [
    { $project: { hubOrgId: 1, keys: { $slice: ['$keys', 3] }, members: { $size: { $ifNull: ['$members', []] } }, people: { $size: { $ifNull: ['$people', []] } }, memberBrands: '$members.brand' } },
  ];
  const [totals] = await coll.aggregate([
    ...sized,
    { $group: {
      _id: null,
      organisations: { $sum: 1 },
      over5Members: { $sum: { $cond: [{ $gt: ['$members', 5] }, 1, 0] } },
      leadsInOver5: { $sum: { $cond: [{ $gt: ['$members', 5] }, '$members', 0] } },
      peopleInOver5: { $sum: { $cond: [{ $gt: ['$members', 5] }, '$people', 0] } },
    } },
  ]).toArray();
  const top = await coll.aggregate([...sized, { $sort: { members: -1 } }, { $limit: 10 }]).toArray();
  return {
    organisations: totals?.organisations ?? 0,
    over5Members: totals?.over5Members ?? 0,
    leadsInOver5: totals?.leadsInOver5 ?? 0,
    peopleInOver5: totals?.peopleInOver5 ?? 0,
    top: top.map((o: any) => ({
      hubOrgId: String(o.hubOrgId), members: o.members, people: o.people, keys: o.keys || [],
      brands: (o.memberBrands || []).reduce((acc: Record<string, number>, b: string) => ({ ...acc, [b]: (acc[b] || 0) + 1 }), {}),
    })),
  };
}
