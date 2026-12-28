// Racket Land website → Racket Land leads (docs/HUBS.md, "Racket Land sync").
// Reads management's change feed (`GET /api/machine/catalog?view=changes`) with
// one stored cursor, so each run copies only listings that changed. Replaces the
// old direct read of management's database. Public listing fields only: the feed
// never carries email, owner or staff fields, and a hidden listing arrives as
// `{ id, updatedAt, visible: false }`, which only marks the lead.

import type { Db } from 'mongodb';
import { mapListingToPadelLead, type PadelListing } from './padel-listings-sync';

export const CURSORS_COLLECTION = 'integration_cursors';
export const RACKET_LAND_CURSOR_ID = 'racket-land-listing-changes';
const DEFAULT_BASE_URL = 'https://racket.land';
const MAX_PAGES = 20; // 20 × 200 = 4,000 changes per run; the next run continues from the cursor.

type FeedRow = PadelListing & { visible?: boolean; ownerManaged?: boolean };
type FeedPage = { listings?: FeedRow[]; cursor?: string | null; more?: boolean; error?: string };

export interface RacketLandPullResult {
  ok: boolean;
  configured: boolean;
  pages: number;
  totalFound: number;
  inserted: number;
  updated: number;
  hidden: number;
  cursor: string | null;
  more: boolean;
  errors: string[];
}

export interface RacketLandPullOptions {
  collection: string;
  baseUrl?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
  maxPages?: number;
}

/** Listing-owned fields; stage, notes, owner, contacts added by sales and scores stay as they are. */
function listingFields(row: FeedRow, nowIso: string) {
  const lead = mapListingToPadelLead(row);
  const set: Record<string, unknown> = {
    entity_name: lead.entity_name,
    url: lead.url,
    address: lead.address,
    country: lead.country,
    region: lead.region,
    'externalSource.source': 'padel-africa-directory',
    'externalSource.listingId': row.id,
    'externalSource.listingVisible': true,
    'externalSource.listingChangedAt': row.updatedAt ?? null,
    'externalSource.ownerManaged': Boolean(row.ownerManaged),
    updatedAt: nowIso,
  };
  // A listing without a phone never erases one a salesperson or the hub added.
  if (lead.contact_phone) {
    set.contact_phone = lead.contact_phone;
    set.general_contact = lead.general_contact;
  }
  return { lead, set };
}

export async function pullRacketLandChanges(db: Db, options: RacketLandPullOptions): Promise<RacketLandPullResult> {
  const apiKey = (options.apiKey ?? process.env.RACKET_LAND_API_KEY ?? process.env.MANAGEMENT_INGEST_KEY ?? '').trim();
  const baseUrl = (options.baseUrl ?? process.env.RACKET_LAND_API_URL ?? process.env.MANAGEMENT_API_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const fetchFn = options.fetchFn ?? fetch;
  const maxPages = options.maxPages ?? MAX_PAGES;
  const cursors = db.collection<{ _id: string; cursor: string | null; updatedAt: string }>(CURSORS_COLLECTION);
  const saved = await cursors.findOne({ _id: RACKET_LAND_CURSOR_ID });
  const result: RacketLandPullResult = {
    ok: true, configured: Boolean(apiKey), pages: 0, totalFound: 0, inserted: 0, updated: 0, hidden: 0,
    cursor: saved?.cursor ?? null, more: false, errors: [],
  };
  if (!apiKey) {
    result.ok = false;
    result.errors.push('RACKET_LAND_API_KEY is not set; nothing was read.');
    return result;
  }

  const leads = db.collection(options.collection);
  await leads.createIndex({ 'externalSource.listingId': 1 });
  const maxDoc = await leads.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  let nextId = (Number(maxDoc[0]?.id) || 0) + 1;

  for (let page = 0; page < maxPages; page += 1) {
    const url = `${baseUrl}/api/machine/catalog?view=changes${result.cursor ? `&after=${encodeURIComponent(result.cursor)}` : ''}`;
    let body: FeedPage;
    try {
      const res = await fetchFn(url, { headers: { 'x-api-key': apiKey, accept: 'application/json' }, cache: 'no-store' });
      body = (await res.json().catch(() => ({}))) as FeedPage;
      if (!res.ok) throw new Error(`racket.land answered ${res.status}${body.error ? `: ${body.error}` : ''}`);
      if (!Array.isArray(body.listings)) throw new Error('racket.land answered without a listings array');
    } catch (err: any) {
      result.ok = false;
      result.errors.push(err?.message || String(err));
      break;
    }
    result.pages += 1;
    const nowIso = new Date().toISOString();
    const errorsBefore = result.errors.length;
    for (const row of body.listings ?? []) {
      if (!row || typeof row.id !== 'string') continue;
      result.totalFound += 1;
      try {
        const existing = await leads.findOne({ 'externalSource.listingId': row.id }, { projection: { _id: 1 } });
        if (row.visible === false) {
          if (existing) {
            await leads.updateOne({ _id: existing._id }, {
              $set: { 'externalSource.listingVisible': false, 'externalSource.listingChangedAt': row.updatedAt ?? null, updatedAt: nowIso },
            });
            result.hidden += 1;
          }
          continue;
        }
        const { lead, set } = listingFields(row, nowIso);
        if (existing) {
          await leads.updateOne({ _id: existing._id }, { $set: set });
          result.updated += 1;
        } else {
          await leads.insertOne({
            ...lead,
            id: nextId++,
            externalSource: {
              ...lead.externalSource,
              listingVisible: true,
              listingChangedAt: row.updatedAt ?? null,
              ownerManaged: Boolean(row.ownerManaged),
            },
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          result.inserted += 1;
        }
      } catch (err: any) {
        result.errors.push(`Listing ${row.id}: ${err?.message || String(err)}`);
      }
    }
    // The cursor moves only after the whole page is stored, so a failed write repeats the page next run, never skips it.
    if (result.errors.length > errorsBefore) {
      result.ok = false;
      break;
    }
    result.cursor = body.cursor ?? result.cursor;
    result.more = Boolean(body.more);
    await cursors.updateOne(
      { _id: RACKET_LAND_CURSOR_ID },
      { $set: { cursor: result.cursor, updatedAt: nowIso } },
      { upsert: true }
    );
    if (!result.more) break;
  }
  return result;
}
