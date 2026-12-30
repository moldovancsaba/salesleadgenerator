// Racket Land website → Racket Land leads (docs/HUBS.md, "Racket Land sync").
// Reads management's change feed (`GET /api/machine/catalog?view=changes`) with
// one stored cursor, so each run copies only listings that changed. Replaces the
// old direct read of management's database. Public listing fields only: the feed
// never carries email, owner or staff fields, and a hidden listing arrives as
// `{ id, updatedAt, visible: false }`, which only marks the lead.

import type { Db } from 'mongodb';
import { copiesForListings, releaseCopies } from './hub-leads';
import { mapListingToPadelLead, type PadelListing } from './padel-listings-sync';

export const CURSORS_COLLECTION = 'integration_cursors';
export const RACKET_LAND_CURSOR_ID = 'racket-land-listing-changes';
const DEFAULT_BASE_URL = 'https://racket.land';
const MAX_PAGES = 50; // up to 10,000 changes per run (two round trips per page); the next run continues from the cursor.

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
  /** How to prove who is calling (issue #415: the connected key); overrides `apiKey`. */
  authHeaders?: Record<string, string>;
  fetchFn?: typeof fetch;
  maxPages?: number;
  /** Stop between pages once this time is reached (ms since epoch); the cursor keeps the place. */
  deadline?: number;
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
  // The connected key (issue #415) comes in as `authHeaders`; the old environment key is the fallback.
  const apiKey = (options.apiKey ?? process.env.RACKET_LAND_API_KEY ?? process.env.MANAGEMENT_INGEST_KEY ?? '').trim();
  const auth: Record<string, string> = options.authHeaders ?? (apiKey ? { 'x-api-key': apiKey } : {});
  const baseUrl = (options.baseUrl ?? process.env.RACKET_LAND_API_URL ?? process.env.MANAGEMENT_API_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const fetchFn = options.fetchFn ?? fetch;
  const maxPages = options.maxPages ?? MAX_PAGES;
  const cursors = db.collection<{ _id: string; cursor: string | null; updatedAt: string }>(CURSORS_COLLECTION);
  const saved = await cursors.findOne({ _id: RACKET_LAND_CURSOR_ID });
  const result: RacketLandPullResult = {
    ok: true, configured: Object.keys(auth).length > 0, pages: 0, totalFound: 0, inserted: 0, updated: 0, hidden: 0,
    cursor: saved?.cursor ?? null, more: false, errors: [],
  };
  if (!result.configured) {
    result.ok = false;
    result.errors.push('racket.land is not connected (Admin → Hubs) and RACKET_LAND_API_KEY is not set; nothing was read.');
    return result;
  }

  const leads = db.collection(options.collection);
  // Production already has a unique sparse index on this field (named externalSource.listingId_1); creating a plain
  // one with the same name fails, so this is best-effort and only matters where no index exists yet.
  await leads.createIndex({ 'externalSource.listingId': 1 }).catch(() => undefined);
  const maxDoc = await leads.find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  let nextId = (Number(maxDoc[0]?.id) || 0) + 1;

  for (let page = 0; page < maxPages; page += 1) {
    const url = `${baseUrl}/api/machine/catalog?view=changes${result.cursor ? `&after=${encodeURIComponent(result.cursor)}` : ''}`;
    let body: FeedPage;
    try {
      const res = await fetchFn(url, { headers: { ...auth, accept: 'application/json' }, cache: 'no-store' });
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
    const seen = new Set<string>();
    const rows = (body.listings ?? []).filter((row): row is FeedRow =>
      Boolean(row) && typeof row.id === 'string' && !seen.has(row.id) && Boolean(seen.add(row.id)));
    result.totalFound += rows.length;
    // One read for the page's known leads and one bulk write: two round trips per page of 200.
    const known = rows.length > 0
      ? await leads.find({ 'externalSource.listingId': { $in: rows.map((r) => r.id) } }, { projection: { _id: 1, 'externalSource.listingId': 1, 'venueConfirmation.website.state': 1 } }).toArray()
      : [];
    const byListing = new Map(known.map((d: any) => [String(d.externalSource?.listingId), d._id]));
    // A website the venue confirmed and that is not sent yet is newer than the listing's (issue #411).
    const websiteWaits = new Set(known.filter((d: any) => d.venueConfirmation?.website?.state === 'waiting').map((d: any) => String(d.externalSource?.listingId)));
    // A venue this client already has as a hub copy keeps that lead; the listing takes it over (issue #428).
    const newRows = rows.filter((r) => r.visible !== false && !byListing.has(r.id));
    const copies = await copiesForListings(db, options.collection, newRows.map((r) => ({ id: r.id, url: r.website || '' })));
    const taken: { listingKey: string; copy: any }[] = [];
    const ops: any[] = [];
    let inserted = 0, updated = 0, hidden = 0;
    for (const row of rows) {
      const existingId = byListing.get(row.id);
      if (row.visible === false) {
        if (existingId !== undefined) {
          ops.push({ updateOne: { filter: { _id: existingId }, update: {
            $set: { 'externalSource.listingVisible': false, 'externalSource.listingChangedAt': row.updatedAt ?? null, updatedAt: nowIso },
          } } });
          hidden += 1;
        }
        continue;
      }
      const { lead, set } = listingFields(row, nowIso);
      if (existingId !== undefined) {
        if (websiteWaits.has(row.id)) delete set.url;
        ops.push({ updateOne: { filter: { _id: existingId }, update: { $set: set } } });
        updated += 1;
      } else if (copies.has(row.id)) {
        const copy = copies.get(row.id)!;
        ops.push({ updateOne: { filter: { _id: copy._id }, update: {
          $set: {
            ...set,
            ...(copy.ice ? {} : { ice: lead.ice, iceScore: lead.iceScore, sortOrder: lead.sortOrder, ticketSizeEstimate: lead.ticketSizeEstimate }),
            ...(copy.value_proposition ? {} : { value_proposition: lead.value_proposition }),
          },
          $unset: { hubCopy: '' },
        } } });
        taken.push({ listingKey: `listing:padel-africa-directory:${row.id}`, copy });
        updated += 1;
      } else {
        ops.push({ insertOne: { document: {
          ...lead,
          id: nextId++,
          externalSource: { ...lead.externalSource, listingVisible: true, listingChangedAt: row.updatedAt ?? null, ownerManaged: Boolean(row.ownerManaged) },
          createdAt: nowIso,
          updatedAt: nowIso,
        } } });
        inserted += 1;
      }
    }
    try {
      if (ops.length > 0) await leads.bulkWrite(ops, { ordered: false });
      await releaseCopies(db, 'racket-land', taken);
      result.inserted += inserted;
      result.updated += updated;
      result.hidden += hidden;
    } catch (err: any) {
      result.errors.push(`page after ${result.cursor ?? 'start'}: ${err?.message || String(err)}`);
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
    if (options.deadline && Date.now() > options.deadline) break;
  }
  return result;
}
