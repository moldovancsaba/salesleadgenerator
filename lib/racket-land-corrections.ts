// Facts a venue confirmed → its racket.land listing (issue #411, docs/HUBS.md). Sends what waits on
// Racket Land leads (lib/venue-confirmation.ts) to `POST /api/machine/listing-corrections`.
//
// Leaves the app: the listing's id, the website or phone, "phone" or "email", and when. Nothing else.
// The site decides: it keeps what its owner or staff set, and its answer is shown on the lead.

import type { Db } from 'mongodb';
import { connectionAllows } from './site-connections';
import { racketLandListingId, VENUE_FIELDS, type VenueConfirmation } from './venue-confirmation';

export const CORRECT_SCOPE = 'management:listing.correct';
const MAX_PER_RUN = 50;

export interface CorrectionRunResult {
  ok: boolean;
  /** False until racket.land is connected with the permission to correct listings. */
  allowed: boolean;
  sent: number;
  refused: number;
  /** Left for the next run: the listing changed at the same moment, or the run stopped. */
  waiting: number;
  errors: string[];
}

export async function sendVenueCorrections(
  db: Db,
  options: { collection: string; authHeaders: Record<string, string>; baseUrl?: string; fetchFn?: typeof fetch; limit?: number; deadline?: number }
): Promise<CorrectionRunResult> {
  const result: CorrectionRunResult = { ok: true, allowed: await connectionAllows(db, 'racket-land', CORRECT_SCOPE), sent: 0, refused: 0, waiting: 0, errors: [] };
  if (!result.allowed) return result;
  const baseUrl = (options.baseUrl ?? process.env.RACKET_LAND_API_URL ?? process.env.MANAGEMENT_API_URL ?? 'https://racket.land').replace(/\/+$/, '');
  const fetchFn = options.fetchFn ?? fetch;
  const leads = db.collection(options.collection);
  const rows = await leads.find(
    { $or: VENUE_FIELDS.map((field) => ({ [`venueConfirmation.${field}.state`]: 'waiting' })) },
    { projection: { _id: 1, venueConfirmation: 1, 'externalSource.source': 1, 'externalSource.listingId': 1 } }
  ).limit(options.limit ?? MAX_PER_RUN).toArray();

  for (const lead of rows) {
    const listingId = racketLandListingId(lead);
    for (const field of VENUE_FIELDS) {
      const fact = (lead.venueConfirmation as VenueConfirmation)?.[field];
      if (!fact || fact.state !== 'waiting' || !listingId) continue;
      if (options.deadline && Date.now() > options.deadline) return result;
      let status = 0;
      let body: { applied?: string[]; refused?: { field: string; reason: string }[]; code?: string; error?: string } = {};
      let failure = '';
      try {
        const res = await fetchFn(`${baseUrl}/api/machine/listing-corrections`, {
          method: 'POST',
          headers: { ...options.authHeaders, 'content-type': 'application/json' },
          body: JSON.stringify({ listingId, [field]: fact.value, how: fact.how, confirmedAt: fact.confirmedAt }),
          cache: 'no-store',
        });
        status = res.status;
        body = (await res.json().catch(() => ({}))) as typeof body;
      } catch (err: any) {
        failure = err?.message || String(err);
      }
      const applied = status === 200 && body.applied?.includes(field);
      const reason = status === 200 ? body.refused?.find((r) => r.field === field)?.reason
        : body.code === 'not_found' || body.code === 'not_published' ? body.code
        : undefined;
      if (applied || reason) {
        const at = `venueConfirmation.${field}`;
        // Only the confirmation that was sent: one made meanwhile still waits.
        await leads.updateOne(
          { _id: lead._id, [`${at}.confirmedAt`]: fact.confirmedAt },
          { $set: { [`${at}.state`]: applied ? 'sent' : 'refused', [`${at}.answeredAt`]: new Date().toISOString(), ...(reason && !applied ? { [`${at}.reason`]: reason } : {}) } }
        );
        if (applied) result.sent += 1;
        else result.refused += 1;
        continue;
      }
      result.waiting += 1;
      if (status === 409 && body.code === 'conflict') continue;
      result.ok = false;
      result.errors.push(`correction: ${status || 'no answer'} ${body.code || body.error || failure}`.trim());
      // A refused key, a fenced site or an answer that never comes meets every fact the same way.
      if (!status || status === 401 || status === 403 || status >= 500 || body.code === 'SCOPED_OPERATION_REQUIRED') return result;
    }
  }
  return result;
}
