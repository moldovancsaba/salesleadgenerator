// Sales finds → racket.land (docs/HUBS.md, "Racket Land sync: leads → website").
// Racket-sport organisations that hub members found, which are not on racket.land
// yet, are offered to the website as new venue candidates through its ingest
// API. The website runs its own pipeline (extraction, ownership, geocoding,
// review and publication gates); nothing is published from here.
//
// Only business facts leave the sales app: name, website, address, country,
// sport. Never a person, an email, a phone, notes, stage or any sales state.

import type { Db } from 'mongodb';
import { HUB_ORGS_COLLECTION, orgKeysForLead } from './hub-organisations';
import { NOT_A_COPY } from './hub-lead-copy';
import { loadHubExcludedBrands, loadHubs, pruneHubExcluded, RACKET_SPORTS, type Hub } from './hubs';

// Kinds of organisation (lib/lead-taxonomy.ts, ORG_TYPE_CODES) that are a place to play. A lead of any other
// recorded kind (a federation, a tour, a brand, a school) is no venue and is not offered. A lead whose kind is not
// recorded is offered, and the website's own gates decide.
const PLACE_KINDS = new Set([
  'club', 'academy', 'training-centre', 'performance-centre', 'sports-school', 'facility-operator', 'stadium',
  'arena', 'venue', 'sports-complex',
]);
const RACKET_LAND = 'racket-land';
const MAX_PER_RUN = 50;

export interface CandidateRunResult {
  ok: boolean;
  configured: boolean;
  considered: number;
  sent: number;
  known: number;
  /** Leads left out because their recorded kind is not a place to play. */
  notVenues: number;
  errors: string[];
}

function sportOf(lead: Record<string, any>): string | null {
  if (typeof lead.sportCode === 'string' && RACKET_SPORTS.includes(lead.sportCode)) return lead.sportCode;
  const tags: unknown[] = Array.isArray(lead.classificationTags) ? lead.classificationTags : [];
  for (const tag of tags) {
    const sport = typeof tag === 'string' ? tag.replace(/^#sport:/, '') : '';
    if (tag !== sport && RACKET_SPORTS.includes(sport)) return sport;
  }
  return null;
}

/** False when the lead's recorded kind (`orgTypeCode`, else a `#type:` tag) is one that is no place to play. */
export function couldBeVenue(lead: Record<string, any>): boolean {
  const tags: unknown[] = Array.isArray(lead.classificationTags) ? lead.classificationTags : [];
  const tagged = tags.find((t): t is string => typeof t === 'string' && t.startsWith('#type:'));
  const kind = String(lead.orgTypeCode || (tagged ? tagged.slice('#type:'.length) : '')).trim();
  return !kind || kind === 'unknown' || PLACE_KINDS.has(kind);
}

/** The text the website's extraction reads. Business facts only; this is the whole payload about the lead. */
export function candidateText(lead: Record<string, any>, sport: string): string {
  const line = (label: string, value: unknown) =>
    typeof value === 'string' && value.trim() ? `${label}: ${value.trim().slice(0, 300)}` : null;
  return [
    line('Name', lead.entity_name),
    line('Website', lead.url),
    line('Address', lead.address),
    line('Country', lead.country),
    `Sport: ${sport}`,
  ].filter(Boolean).join('\n');
}

/** Hub members allowed to send leads, the home client included; Racket Land's own leads already come from the site. */
function senders(hub: Hub): string[] {
  return [hub.homeBrand, ...hub.members.filter((m) => m.sendLeads).map((m) => m.brand)].filter((b) => b !== RACKET_LAND);
}

export async function offerCandidatesToRacketLand(
  db: Db,
  collectionFor: (brand: string) => Promise<string | null>,
  options: { baseUrl?: string; apiKey?: string; authHeaders?: Record<string, string>; fetchFn?: typeof fetch; limit?: number; deadline?: number } = {}
): Promise<CandidateRunResult> {
  // The connected key (issue #415) comes in as `authHeaders`; the old environment key is the fallback.
  const apiKey = (options.apiKey ?? process.env.RACKET_LAND_API_KEY ?? process.env.MANAGEMENT_INGEST_KEY ?? '').trim();
  const auth: Record<string, string> = options.authHeaders ?? (apiKey ? { 'x-api-key': apiKey } : {});
  const baseUrl = (options.baseUrl ?? process.env.RACKET_LAND_API_URL ?? process.env.MANAGEMENT_API_URL ?? 'https://racket.land').replace(/\/+$/, '');
  const fetchFn = options.fetchFn ?? fetch;
  const limit = options.limit ?? MAX_PER_RUN;
  const result: CandidateRunResult = { ok: true, configured: Object.keys(auth).length > 0, considered: 0, sent: 0, known: 0, notVenues: 0, errors: [] };
  if (!result.configured) {
    result.errors.push('racket.land is not connected (Admin → Hubs) and RACKET_LAND_API_KEY is not set; nothing was sent.');
    return result;
  }
  const orgs = db.collection(HUB_ORGS_COLLECTION);
  // Issue #432 — an excluded brand's clubs are never offered to the hub.
  // Unreadable exclusion settings fail closed: nothing is offered this run.
  const { hubs } = await loadHubs(db);
  const excluded = await loadHubExcludedBrands(db);
  if (excluded === null) {
    result.ok = false;
    result.errors.push('Hub exclusion settings could not be read; nothing was offered this run.');
    return result;
  }
  const activeHubs = pruneHubExcluded(hubs, excluded);
  for (const hub of activeHubs) {
    const racketLand = hub.members.find((m) => m.brand === RACKET_LAND);
    if (!racketLand?.receiveLeads) continue;
    for (const brand of senders(hub)) {
      const collName = await collectionFor(brand);
      if (!collName) continue;
      const rows = await db.collection(collName).find(
        {
          [`hubOrgIds.${hub.slug}`]: { $exists: true },
          ...NOT_A_COPY,
          url: { $type: 'string' },
          $or: [{ sportCode: { $in: RACKET_SPORTS } }, { classificationTags: { $in: RACKET_SPORTS.map((x) => `#sport:${x}`) } }],
        },
        { projection: { _id: 1, entity_name: 1, url: 1, address: 1, country: 1, sportCode: 1, orgTypeCode: 1, classificationTags: 1, hubOrgIds: 1 } }
      ).toArray();
      // Leads that qualify on their own fields, then their organisations in one read per 500, not one read per lead.
      const racket = rows
        .map((lead) => ({ lead, sport: sportOf(lead) }))
        .filter((x): x is { lead: any; sport: string } => Boolean(x.sport) && orgKeysForLead(x.lead).some((k) => k.startsWith('domain:')));
      const eligible = racket.filter((x) => couldBeVenue(x.lead));
      result.notVenues += racket.length - eligible.length;
      const open = new Map<string, any>();
      const ids = [...new Set(eligible.map((x) => String(x.lead.hubOrgIds[hub.slug])))];
      for (let i = 0; i < ids.length; i += 500) {
        // Issue 424: only the two fields used here; an organisation's shared people list stays in the database.
        const found = await orgs.find(
          { hubOrgId: { $in: ids.slice(i, i + 500) }, racketLand: { $exists: false } },
          { projection: { hubOrgId: 1, keys: 1 } }
        ).toArray();
        for (const org of found) open.set(String(org.hubOrgId), org);
      }
      for (const { lead, sport } of eligible) {
        if (result.sent >= limit || (options.deadline && Date.now() > options.deadline)) return result;
        const hubOrgId = String(lead.hubOrgIds[hub.slug]);
        const org = open.get(hubOrgId);
        if (!org || (org.keys || []).some((k: string) => k.startsWith('listing:'))) continue;
        open.delete(hubOrgId); // two leads of one organisation offer it once
        result.considered += 1;
        const cardId = `slg-${hubOrgId}`;
        let status = 0;
        let error = '';
        try {
          const res = await fetchFn(`${baseUrl}/api/ingest`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({ id: cardId, sourceUrl: lead.url, sourceText: candidateText(lead, sport), sourcePool: 'ingest' }),
          });
          status = res.status;
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
            error = String(body.code || body.error || '');
          }
        } catch (err: any) {
          error = err?.message || String(err);
        }
        if (status >= 200 && status < 300) {
          await orgs.updateOne({ hubOrgId }, { $set: { racketLand: { cardId, sentAt: new Date().toISOString(), fromBrand: brand } } });
          result.sent += 1;
        } else if (status === 409 && !/SCOPED_OPERATION_REQUIRED/.test(error)) {
          await orgs.updateOne({ hubOrgId }, { $set: { racketLand: { cardId, sentAt: new Date().toISOString(), fromBrand: brand, alreadyKnown: true } } });
          result.known += 1;
        } else {
          result.ok = false;
          result.errors.push(`${cardId}: ${status || 'no answer'}${error ? ` ${error}` : ''}`);
          // A refused key or a fenced write path refuses every candidate the same way: stop instead of repeating it.
          if (status === 401 || status === 403 || /SCOPED_OPERATION_REQUIRED/.test(error) || !status) return result;
        }
      }
    }
  }
  return result;
}
