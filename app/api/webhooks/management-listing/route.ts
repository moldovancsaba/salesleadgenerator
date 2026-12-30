import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getClientPromise, isMongoConfigured } from '@/lib/mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { mapListingToPadelLead, type PadelListing } from '@/lib/padel-listings-sync';

function constantTimeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Incoming Webhook from `management` engine (Issue #302 / hardened in #364).
 * Fired whenever a listing is published, updated, or modified in Racket.land / Padel Africa.
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.MANAGEMENT_WEBHOOK_SECRET || process.env.SLG_API_KEY || '').trim();
  const authHeader = req.headers.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const apiKey = (req.headers.get('x-api-key') || '').trim();

  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      return NextResponse.json(
        { error: 'Unauthorized: webhook secret is not configured' },
        { status: 401 }
      );
    }
  } else {
    const isBearerValid = constantTimeEquals(bearerToken, secret);
    const isKeyValid = constantTimeEquals(apiKey, secret);
    if (!isBearerValid && !isKeyValid) {
      return NextResponse.json({ error: 'Unauthorized webhook request' }, { status: 401 });
    }
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || !body.listing || !body.listing.id) {
      return NextResponse.json({ error: 'Invalid payload: missing listing.id' }, { status: 400 });
    }

    const { event, vertical, listing } = body as {
      event?: string;
      vertical?: string;
      listing: PadelListing;
    };

    if (vertical && vertical !== 'padel-africa' && vertical !== 'racket-land' && vertical !== 'racket.land') {
      return NextResponse.json({ ok: true, ignored: true, reason: `Ignored vertical: ${vertical}` });
    }

    const brandCfg = await getBrandConfig('racket-land').catch(() => null);
    const collectionName = brandCfg?.dbCollection || 'padel_africa_leads';

    const client = await getClientPromise();
    const db = client.db();
    const leadsColl = db.collection(collectionName);

    const listingId = listing.id;
    const existing = await leadsColl.findOne({ 'externalSource.listingId': listingId });

    if (event === 'listing.quarantined' || listing.lifecycleState === 'QUARANTINED') {
      if (existing) {
        await leadsColl.updateOne(
          { _id: existing._id },
          { $set: { kanbanColumn: 'BACKLOG', notes: `${existing.notes || ''}\n[Listing quarantined in management engine]` } }
        );
      }
      return NextResponse.json({ ok: true, action: 'quarantined', listingId });
    }

    const maxDoc = await leadsColl.find().sort({ id: -1 }).limit(1).toArray();
    const nextId = (maxDoc[0]?.id || 0) + 1;
    const leadData = mapListingToPadelLead(listing, { nextId });

    if (!existing) {
      await leadsColl.insertOne({
        ...leadData,
        id: nextId,
        createdAt: new Date().toISOString(),
      });
      return NextResponse.json({ ok: true, action: 'inserted', listingId });
    } else {
      await leadsColl.updateOne(
        { _id: existing._id },
        {
          $set: {
            entity_name: leadData.entity_name,
            // A website the venue confirmed and that is not sent yet is newer than the listing's (issue #411).
            ...(existing.venueConfirmation?.website?.state === 'waiting' ? {} : { url: leadData.url }),
            address: leadData.address,
            country: leadData.country,
            region: leadData.region,
            general_contact: leadData.general_contact,
            contact_phone: leadData.contact_phone,
            sportCode: leadData.sportCode,
            value_proposition: leadData.value_proposition,
            ticketSizeEstimate: leadData.ticketSizeEstimate,
            'externalSource.verifiedAt': listing.verifiedAt,
            'externalSource.publishedAt': listing.publishedAt,
            updatedAt: new Date().toISOString(),
          },
        }
      );
      return NextResponse.json({ ok: true, action: 'updated', listingId });
    }
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Webhook processing failed' }, { status: 500 });
  }
}
