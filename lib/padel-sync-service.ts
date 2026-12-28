import type { Db } from 'mongodb';
import { pullRacketLandChanges, type RacketLandPullResult } from './racket-land-change-feed';

/**
 * Racket Land listings → `padel_africa_leads`. Since 2.4.452 this reads racket.land's change feed
 * (`lib/racket-land-change-feed.ts`) instead of opening management's database, so the sales app holds no
 * database credential of the website. Kept as the entry point of `POST /api/integrations/padel-africa/sync`
 * and the `slg_pull_management_listings` tool; the hourly `racket-land-sync-tick` calls the same pull.
 */
export type SyncPadelResult = RacketLandPullResult;

export async function syncPadelListingsToLeads(slgDb: Db, options?: { fetchFn?: typeof fetch }): Promise<SyncPadelResult> {
  return pullRacketLandChanges(slgDb, { collection: 'padel_africa_leads', fetchFn: options?.fetchFn });
}
