import { NextResponse, type NextRequest } from 'next/server';
import clientPromise, { isMongoConfigured } from '../../../../../lib/mongodb';
import { requireCronOrApiKey, requireApiKey } from '../../../../../lib/api-auth';
import { getAllBrandConfigs } from '../../../../lib/brand';
import {
  GMAIL_SYNC_RUN_BUDGET_MS, orderBrandsForGmailSync, pollGmailForBrand, type GmailBrandPollOptions,
} from '../../../../lib/gmail-sync-store';
import { pollOutlookForBrand } from '../../../../lib/outlook-sync-store';
import { runWithCronHeartbeat } from '../../../../../lib/cron-heartbeats';

export const maxDuration = 300;

const TENANT_ID = 'default'; // matches cadence-tick's own convention

// Issue #216 — periodic Gmail poll, one brand's single Gmail connection per
// tick (see app/lib/gmail-sync-store.ts's own header comment on why this is
// per-brand, not per-rep — a disclosed scope note against the issue's own
// "every rep" framing). Mirrors app/api/admin/cadence-tick/route.ts's exact
// shape: requireCronOrApiKey gate, a per-brand loop via getAllBrandConfigs(),
// and a failure in one brand never blocks another.
export async function GET(request: NextRequest) {
  const authResponse = requireCronOrApiKey(request);
  if (authResponse) return authResponse;
  return runSync();
}

export async function POST(request: NextRequest) {
  const authResponse = requireApiKey(request);
  if (authResponse) return authResponse;
  return runSync();
}

async function runSync() {
  if (!isMongoConfigured()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });

  const client = await clientPromise;
  const db = client.db();

  return runWithCronHeartbeat(db, 'gmail-sync', async () => {
    const startedAt = Date.now();
    const deadline = startedAt + GMAIL_SYNC_RUN_BUDGET_MS;
    const allBrandConfigs = await getAllBrandConfigs();
    const brands = await orderBrandsForGmailSync(db, Object.keys(allBrandConfigs));
    const contexts: NonNullable<GmailBrandPollOptions['contexts']> = new Map();
    // Issue 426: each brand's lead addresses are read once per run, for Gmail and Outlook.
    const addresses: NonNullable<GmailBrandPollOptions['addresses']> = new Map();

    let processed = 0;
    let ingested = 0;
    let skipped = 0;
    const failures: Array<{ brand: string; reason: string }> = [];
    const notReached: string[] = [];
    let deferred = 0;
    const brandMs: Record<string, number> = {};

    // Pass 1: new mail of every brand, least recently polled first.
    for (const brand of brands) {
      if (Date.now() >= deadline) {
        notReached.push(brand);
        continue;
      }
      processed++;
      const brandStart = Date.now();
      try {
        const gmailResult = await pollGmailForBrand(db, brand, TENANT_ID, { deadline, mode: 'forward', contexts, addresses });
        ingested += gmailResult.ingested;
        skipped += gmailResult.skipped;
        deferred += gmailResult.deferred || 0;
        if (gmailResult.failure) failures.push({ brand, reason: gmailResult.failure });
      } catch (error: any) {
        failures.push({ brand, reason: error?.message || 'unexpected_error' });
      }
      if (Date.now() < deadline) {
        try {
          const outlookResult = await pollOutlookForBrand(db, brand, TENANT_ID, { addresses });
          ingested += outlookResult.ingested;
          skipped += outlookResult.skipped;
          if (outlookResult.failure) failures.push({ brand, reason: `outlook:${outlookResult.failure}` });
        } catch (error: any) {
          failures.push({ brand, reason: `outlook:${error?.message || 'unexpected_error'}` });
        }
      } else {
        deferred++;
      }
      brandMs[brand] = Date.now() - brandStart;
    }

    // Pass 2: the history pull of registered lead addresses (issue 395), with the time left.
    let historyBrands = 0;
    for (const brand of brands) {
      if (notReached.includes(brand)) continue;
      if (Date.now() >= deadline) {
        deferred++;
        continue;
      }
      historyBrands++;
      const brandStart = Date.now();
      try {
        const historyResult = await pollGmailForBrand(db, brand, TENANT_ID, { deadline, mode: 'history', contexts, addresses });
        ingested += historyResult.ingested;
        skipped += historyResult.skipped;
        deferred += historyResult.deferred || 0;
      } catch (error: any) {
        failures.push({ brand, reason: `history:${error?.message || 'unexpected_error'}` });
      }
      brandMs[brand] = (brandMs[brand] || 0) + (Date.now() - brandStart);
    }

    const durationMs = Date.now() - startedAt;
    console.info('[gmail-sync]', JSON.stringify({
      durationMs, processed, historyBrands, ingested, skipped, deferred, notReached, brandMs, failures: failures.length,
    }));
    return NextResponse.json({
      ranAt: new Date().toISOString(), processed, ingested, skipped, failures, deferred, notReached, durationMs,
    });
  });
}

export const dynamic = 'force-dynamic';
