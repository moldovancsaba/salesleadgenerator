// One organisation id per hub (issue #409, docs/HUBS.md). Every lead of a hub
// client is linked to a `hub_organisations` record by its strongest identity
// key, so the same organisation carries one id across clients, stored on the
// lead as `hubOrgIds.<hub slug>` (a client may be in several hubs). Lead
// records are never merged and no other lead field changes.

import { randomUUID } from 'crypto';
import type { Db } from 'mongodb';
import { hubBrands, loadHubs, type Hub } from './hubs';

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

function hostOf(raw: string): { host: string; path: string } | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.')) return null;
    return { host, path: url.pathname.replace(/\/+$/, '').toLowerCase() };
  } catch {
    return null;
  }
}

function isShared(host: string): boolean {
  return SHARED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Identity keys of a lead, strongest first. Name alone is never a key. */
export function orgKeysForLead(lead: Record<string, any>): string[] {
  const keys: string[] = [];
  const ext = lead.externalSource;
  if (ext && typeof ext === 'object' && ext.listingId) {
    keys.push(`listing:${String(ext.source || 'listing').toLowerCase()}:${String(ext.listingId)}`);
  }
  const site = typeof lead.url === 'string' ? hostOf(lead.url.trim()) : null;
  if (site) {
    if (isShared(site.host)) {
      if (site.path) keys.push(`page:${site.host}${site.path}`);
    } else if (BRANCH_PATH.test(`${site.path}/`)) {
      keys.push(`page:${site.host}${site.path}`);
    } else {
      keys.push(`domain:${site.host}`);
    }
  }
  return keys;
}

export type LinkResult = { hubOrgId: string; created: boolean; possibleSame: string[] };

/**
 * Links one lead to its hub organisation, creating it when no key matches.
 * When keys point at two existing organisations, the oldest wins and the
 * others are recorded as `possibleSame` for review; nothing is merged.
 */
export async function linkLeadToHub(
  db: Db,
  hub: Hub,
  brand: string,
  lead: Record<string, any>,
  now = new Date()
): Promise<LinkResult> {
  const coll = db.collection(HUB_ORGS_COLLECTION);
  const leadId = String(lead._id);
  const keys = orgKeysForLead(lead);
  const ownKey = `lead:${brand}:${leadId}`;
  const allKeys = keys.length > 0 ? keys : [ownKey];
  const nowIso = now.toISOString();
  const name = typeof lead.entity_name === 'string' ? lead.entity_name.trim() : '';
  const country = typeof lead.country === 'string' ? lead.country.trim().toUpperCase() : '';

  const found = await coll.find({ hub: hub.slug, keys: { $in: allKeys } }).sort({ createdAt: 1 }).toArray();
  if (found.length === 0) {
    const hubOrgId = `org_${randomUUID()}`;
    await coll.insertOne({
      hubOrgId, hub: hub.slug, keys: allKeys,
      names: name ? [name] : [], countries: country ? [country] : [],
      members: [{ brand, leadId }], possibleSame: [], createdAt: nowIso, updatedAt: nowIso,
    });
    return { hubOrgId, created: true, possibleSame: [] };
  }

  const target = found[0];
  const possibleSame = found.slice(1).map((d) => String(d.hubOrgId));
  const addToSet: Record<string, any> = {
    keys: { $each: allKeys },
    members: { brand, leadId },
  };
  if (name) addToSet.names = name;
  if (country) addToSet.countries = country;
  if (possibleSame.length > 0) addToSet.possibleSame = { $each: possibleSame };
  await coll.updateOne({ hubOrgId: target.hubOrgId }, { $addToSet: addToSet, $set: { updatedAt: nowIso } });
  return { hubOrgId: String(target.hubOrgId), created: false, possibleSame };
}

export type HubLinkSummary = { linked: number; created: number; possibleSame: number; byBrand: Record<string, number> };

/**
 * Links up to `limit` unlinked leads per hub client. `collectionFor` maps a
 * client to its lead collection (brand registry `dbCollection`).
 */
export async function runHubLinkTick(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  limit = 300
): Promise<HubLinkSummary> {
  const summary: HubLinkSummary = { linked: 0, created: 0, possibleSame: 0, byBrand: {} };
  const { hubs } = await loadHubs(db);
  await db.collection(HUB_ORGS_COLLECTION).createIndex({ hubOrgId: 1 }, { unique: true });
  await db.collection(HUB_ORGS_COLLECTION).createIndex({ hub: 1, keys: 1 });
  for (const hub of hubs) {
    for (const brand of hubBrands(hub)) {
      const collName = await collectionFor(brand);
      if (!collName) continue;
      const leads = db.collection(collName);
      const batch = await leads
        .find({ [`hubOrgIds.${hub.slug}`]: { $exists: false } }, { projection: { _id: 1, url: 1, entity_name: 1, country: 1, externalSource: 1 } })
        .limit(limit)
        .toArray();
      for (const lead of batch) {
        const res = await linkLeadToHub(db, hub, brand, lead);
        await leads.updateOne({ _id: lead._id }, { $set: { [`hubOrgIds.${hub.slug}`]: res.hubOrgId } });
        summary.linked += 1;
        if (res.created) summary.created += 1;
        if (res.possibleSame.length > 0) summary.possibleSame += 1;
        summary.byBrand[brand] = (summary.byBrand[brand] || 0) + 1;
      }
    }
  }
  return summary;
}
