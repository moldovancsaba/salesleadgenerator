#!/usr/bin/env npx tsx
// Production migration for issue #45's hard cutover. Imports the real
// algorithm from lib/migrate-decision-maker.ts directly (run via tsx,
// already a devDependency — see tests/smoke/*.smoke.ts for the same
// pattern) rather than re-implementing it, so there's exactly one copy of
// this logic.
//
// Already run successfully against production on 2026-07-24 (515 documents
// migrated) via a temporary admin endpoint, since removed — see
// lib/migrate-decision-maker.ts's header for the confirmed result. This
// script is kept for any future environment (e.g. staging) that needs the
// same migration; it's a no-op against a database that's already been
// migrated (idempotent — see below).
//
// Requires a real MONGODB_URI in .env.local — this sandbox never had
// direct network access to MongoDB Atlas or the deployed app itself, both
// confirmed blocked by direct test, which is why the temporary admin
// endpoint was used instead of running this script directly.
//
// Usage:
//   npx tsx scripts/migrate-decision-maker-to-contacts.ts            # dry run (default)
//   npx tsx scripts/migrate-decision-maker-to-contacts.ts --apply    # writes changes
//
// Idempotent: safe to re-run. Once a document's old fields are cleared,
// it's skipped on subsequent runs.

import path from 'path';
import dotenv from 'dotenv';
dotenv.config({ path: path.join(__dirname, '../.env.local') });

import { MongoClient } from 'mongodb';
import { migrateDecisionMakerCollection } from '../lib/migrate-decision-maker';
import { getAllBrandConfigs } from '../app/lib/brand';

const APPLY = process.argv.includes('--apply');

async function run() {
  if (!process.env.MONGODB_URI) {
    console.error('ERROR: MONGODB_URI not found in .env.local');
    process.exit(1);
  }

  // Issue #147 — derived from BRAND_CONFIG's own dbCollection values, not a
  // hardcoded 2-brand array, so a future brand is picked up automatically.
  const COLLECTIONS = Object.values(await getAllBrandConfigs()).map((c) => c.dbCollection);

  console.log(APPLY ? 'Running in APPLY mode — this will write changes.' : 'Running in DRY-RUN mode — no changes will be written. Pass --apply to write.');
  console.log('Connecting to MongoDB...');
  const mongoClient = new MongoClient(process.env.MONGODB_URI);
  await mongoClient.connect();
  console.log('Connected.\n');

  const db = mongoClient.db();
  const totals = { scanned: 0, merged: 0, alreadyRepresented: 0, clearedOnly: 0 };

  for (const collectionName of COLLECTIONS) {
    console.log(`--- ${collectionName} ---`);
    const result = await migrateDecisionMakerCollection(db, collectionName, { apply: APPLY });
    for (const d of result.docs) {
      console.log(`${APPLY ? 'UPDATE' : 'DRY-RUN'} ${collectionName}/${d.id}: ${d.outcome}`);
    }
    console.log(`${collectionName}: scanned=${result.scanned} merged=${result.merged} alreadyRepresented=${result.alreadyRepresented} clearedOnly=${result.clearedOnly}\n`);
    totals.scanned += result.scanned;
    totals.merged += result.merged;
    totals.alreadyRepresented += result.alreadyRepresented;
    totals.clearedOnly += result.clearedOnly;
  }

  console.log('=== Totals ===');
  console.log(`Documents scanned: ${totals.scanned}`);
  console.log(`New contacts[] entries merged: ${totals.merged}`);
  console.log(`Already represented (dedup skipped): ${totals.alreadyRepresented}`);
  console.log(`Cleared with nothing to merge: ${totals.clearedOnly}`);

  if (!APPLY && totals.scanned > 0) {
    console.log('\nThis was a dry run. Re-run with --apply to write these changes.');
  }

  await mongoClient.close();
}

run().catch((err) => {
  console.error('Migration error:', err);
  process.exit(1);
});
