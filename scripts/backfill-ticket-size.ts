#!/usr/bin/env npx tsx
// Backfill for issue #81: computes and writes ticketSizeEstimate (issue #79)
// for every existing lead written before that shipped. Imports the real
// algorithm from lib/backfill-ticket-size.ts directly — same pattern
// scripts/backfill-title-normalization.ts already established.
//
// Requires a real MONGODB_URI in .env.local — this sandbox has no network
// access to MongoDB Atlas (confirmed blocked, the same documented gap
// affecting every other Mongo-integration path in this repo), so this
// script could not be executed here. It has NOT been run against
// production; that is real, disclosed follow-up work, not something
// claimed as already done. The repo owner has no terminal/CLI access
// (mobile-only, per CLAUDE.md) — see the x-api-key-guarded
// POST /api/admin/ticket-size-backfill route for the path they can
// actually trigger.
//
// Usage:
//   npx tsx scripts/backfill-ticket-size.ts                     # dry run (default), all brands
//   npx tsx scripts/backfill-ticket-size.ts --apply              # writes changes
//   npx tsx scripts/backfill-ticket-size.ts --brand=cogmap        # a single brand only
//
// Idempotent: safe to re-run. A lead whose stored ticketSizeEstimate
// already matches what estimateTicketSize() would derive today is skipped.

import path from 'path';
import dotenv from 'dotenv';
dotenv.config({ path: path.join(__dirname, '../.env.local') });

import { MongoClient } from 'mongodb';
import { backfillTicketSizeCollection } from '../lib/backfill-ticket-size';
import { defaultRevenueTargetCurrency } from '../app/lib/sales-settings';
import { getAllBrandConfigs } from '../app/lib/brand';

const APPLY = process.argv.includes('--apply');
const brandArg = process.argv.find((a) => a.startsWith('--brand='));
const TENANT_ID = 'default';

async function run() {
  if (!process.env.MONGODB_URI) {
    console.error('ERROR: MONGODB_URI not found in .env.local');
    process.exit(1);
  }

  // Issue #147 — derived from BRAND_CONFIG's own entries, not a hardcoded
  // 2-brand array, so a future brand is picked up automatically.
  const ALL_BRANDS: Array<{ brand: string; collection: string; currency: ReturnType<typeof defaultRevenueTargetCurrency> }> = Object.entries(await getAllBrandConfigs())
    .map(([brand, config]) => ({ brand, collection: config.dbCollection, currency: config.currency }));

  const BRANDS = brandArg
    ? ALL_BRANDS.filter((b) => b.brand === brandArg.split('=')[1])
    : ALL_BRANDS;

  console.log(APPLY ? 'Running in APPLY mode — this will write changes.' : 'Running in DRY-RUN mode — no changes will be written. Pass --apply to write.');
  console.log('Connecting to MongoDB...');
  const mongoClient = new MongoClient(process.env.MONGODB_URI);
  await mongoClient.connect();
  console.log('Connected.\n');

  const db = mongoClient.db();
  const totals = { scanned: 0, updated: 0, unchanged: 0 };

  for (const { brand, collection, currency: brandCurrency } of BRANDS) {
    console.log(`--- ${brand} (${collection}) ---`);
    // Issue #169 — read the operator's actual saved currency choice from
    // Sales Settings, not always the brand's fixed default.
    const settingsDoc = await db!.collection('company_settings').findOne({ brand, tenantId: TENANT_ID });
    const currency = (settingsDoc as any)?.revenueTarget?.currency ?? defaultRevenueTargetCurrency(brandCurrency);
    const result = await backfillTicketSizeCollection(db, collection, brand, TENANT_ID, currency, { apply: APPLY });
    for (const d of result.docs) {
      if (d.outcome === 'updated') {
        console.log(`${APPLY ? 'UPDATE' : 'DRY-RUN'} ${collection}/${d.id}: ${d.outcome} (method=${d.method})`);
      }
    }
    console.log(`${collection}: scanned=${result.scanned} updated=${result.updated} unchanged=${result.unchanged}`);
    console.log(`  method breakdown: ${JSON.stringify(result.methodCounts)}\n`);
    totals.scanned += result.scanned;
    totals.updated += result.updated;
    totals.unchanged += result.unchanged;
  }

  console.log('=== Totals ===');
  console.log(`Documents scanned: ${totals.scanned}`);
  console.log(`Documents updated: ${totals.updated}`);
  console.log(`Documents unchanged: ${totals.unchanged}`);

  if (!APPLY && totals.scanned > 0) {
    console.log('\nThis was a dry run. Re-run with --apply to write these changes.');
  }

  await mongoClient.close();
}

run().catch((err) => {
  console.error('Backfill error:', err);
  process.exit(1);
});
