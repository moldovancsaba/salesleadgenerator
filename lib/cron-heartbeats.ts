import type { Db } from 'mongodb';
import { GMAIL_SYNC_CURSORS_COLLECTION } from '@/app/lib/gmail-sync-store';
import { INTEGRATION_CONNECTIONS_COLLECTION } from '@/app/lib/integration-store';

export const CRON_HEARTBEATS_COLLECTION = 'cron_heartbeats';

export type CronJobId =
  | 'gmail-sync'
  | 'cadence-tick'
  | 'webhook-delivery-tick'
  | 'automation-tick'
  | 'reports-tick'
  | 'health-alert-tick'
  | 'forecast-snapshot'
  | 'ticket-size-recalc'
  | 'hub-link-tick'
  | 'racket-land-sync-tick'
  | 'hub-leads-tick';

const TWO_POINT_FIVE_HOURS_MS = Math.round(2.5 * 60 * 60 * 1000);
const NINE_DAYS_MS = 9 * 24 * 60 * 60 * 1000;

export const CRON_JOB_SPECS: Record<
  CronJobId,
  { schedule: string; maxStaleMs: number; description: string }
> = {
  'gmail-sync': {
    schedule: '5 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly Gmail inbox/sent sync & signature refresh',
  },
  'cadence-tick': {
    schedule: '15 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly sequence step, decision-timeout & WhatsApp/email execution',
  },
  'webhook-delivery-tick': {
    schedule: '25 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly outbound webhook delivery & retry worker',
  },
  'automation-tick': {
    schedule: '35 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly stale-lead workflow automation evaluator',
  },
  'reports-tick': {
    schedule: '45 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly scheduled analytics report delivery',
  },
  'racket-land-sync-tick': {
    schedule: '40 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly racket.land change feed into Racket Land leads',
  },
  'hub-link-tick': {
    schedule: '50 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly hub organisation linking of new leads (issue 409)',
  },
  'hub-leads-tick': {
    schedule: '58 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly hub leads to the home client and back to members (issue 428)',
  },
  'health-alert-tick': {
    schedule: '55 * * * *',
    maxStaleMs: TWO_POINT_FIVE_HOURS_MS,
    description: 'Hourly system health & cron staleness email alerter',
  },
  'forecast-snapshot': {
    schedule: '0 6 * * 1',
    maxStaleMs: NINE_DAYS_MS,
    description: 'Weekly pipeline & forecast waterfall snapshot',
  },
  'ticket-size-recalc': {
    schedule: '0 7 * * 1',
    maxStaleMs: NINE_DAYS_MS,
    description: 'Weekly deal-size band calibration sweep',
  },
};

export type CronHeartbeatDoc = {
  jobId: CronJobId;
  lastStartedAt: string;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDurationMs: number;
  updatedAt: string;
};

export type CronJobHealthEntry = {
  state: 'healthy' | 'stale' | 'failed' | 'never';
  schedule: string;
  lastStartedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
};

export type CronHeartbeatsHealthSummary = {
  overall: 'ok' | 'degraded';
  staleOrFailedJobs: CronJobId[];
  staleGmailConnections: number;
  jobs: Record<CronJobId, CronJobHealthEntry>;
};

let heartbeatIndexesEnsured = false;
async function ensureCronHeartbeatIndexes(db: Db): Promise<void> {
  if (heartbeatIndexesEnsured) return;
  try {
    const col = db.collection(CRON_HEARTBEATS_COLLECTION);
    if (typeof col?.createIndex === 'function') {
      await col.createIndex({ jobId: 1 }, { unique: true });
      heartbeatIndexesEnsured = true;
    }
  } catch {
    // Non-fatal in mock DBs
  }
}

/**
 * Wraps a scheduled cron job execution, recording start, duration, success,
 * and failure in `cron_heartbeats` without masking the job's return value or errors.
 */
export async function runWithCronHeartbeat<T>(
  db: Db | null | undefined,
  jobId: CronJobId,
  fn: () => Promise<T>
): Promise<T> {
  const startedMs = Date.now();
  const startedIso = new Date(startedMs).toISOString();

  if (db && typeof db.collection === 'function') {
    await ensureCronHeartbeatIndexes(db);
    await db
      .collection(CRON_HEARTBEATS_COLLECTION)
      .updateOne(
        { jobId },
        {
          $set: {
            jobId,
            lastStartedAt: startedIso,
            updatedAt: startedIso,
          },
          $setOnInsert: {
            lastSuccessAt: null,
            lastError: null,
            lastDurationMs: 0,
          },
        },
        { upsert: true }
      )
      .catch(() => {});
  }

  try {
    const result = await fn();
    const finishedMs = Date.now();
    const finishedIso = new Date(finishedMs).toISOString();
    if (db && typeof db.collection === 'function') {
      await db
        .collection(CRON_HEARTBEATS_COLLECTION)
        .updateOne(
          { jobId },
          {
            $set: {
              jobId,
              lastStartedAt: startedIso,
              lastSuccessAt: finishedIso,
              lastError: null,
              lastDurationMs: finishedMs - startedMs,
              updatedAt: finishedIso,
            },
          },
          { upsert: true }
        )
        .catch(() => {});
    }
    return result;
  } catch (err: any) {
    const finishedMs = Date.now();
    const finishedIso = new Date(finishedMs).toISOString();
    if (db && typeof db.collection === 'function') {
      await db
        .collection(CRON_HEARTBEATS_COLLECTION)
        .updateOne(
          { jobId },
          {
            $set: {
              jobId,
              lastStartedAt: startedIso,
              lastError: String(err?.message || err || 'cron_execution_failed').slice(0, 500),
              lastDurationMs: finishedMs - startedMs,
              updatedAt: finishedIso,
            },
          },
          { upsert: true }
        )
        .catch(() => {});
    }
    throw err;
  }
}

/**
 * Evaluates all 7 scheduled cron heartbeats plus active Gmail sync cursors so `/api/health`
 * and `/api/admin/cron-status` surface stuck or failing background jobs immediately.
 */
/** Every scheduled route's `maxDuration` is at most 300 s; a run with no outcome after twice that never finished. */
export const UNFINISHED_RUN_AFTER_MS = 10 * 60_000;

/**
 * True when the latest start wrote no outcome: a finished run (success or failure) always moves `updatedAt` past
 * `lastStartedAt`, and a success also sets `lastSuccessAt` to or after it.
 */
export function runDidNotFinish(rec: Pick<CronHeartbeatDoc, 'lastStartedAt' | 'lastSuccessAt' | 'updatedAt'>, nowMs: number): boolean {
  const startedMs = new Date(rec.lastStartedAt).getTime();
  if (!Number.isFinite(startedMs) || nowMs - startedMs <= UNFINISHED_RUN_AFTER_MS) return false;
  if (rec.lastSuccessAt && rec.lastSuccessAt >= rec.lastStartedAt) return false;
  return !rec.updatedAt || rec.updatedAt <= rec.lastStartedAt;
}

export async function evaluateCronHeartbeatsHealth(
  db: Db,
  now: Date = new Date()
): Promise<CronHeartbeatsHealthSummary> {
  const nowMs = now.getTime();
  const docs = (await db
    .collection(CRON_HEARTBEATS_COLLECTION)
    .find({})
    .toArray()
    .catch(() => [])) as unknown as CronHeartbeatDoc[];

  const byId = new Map<string, CronHeartbeatDoc>();
  for (const d of docs) {
    if (d?.jobId) byId.set(d.jobId, d);
  }

  const jobs = {} as Record<CronJobId, CronJobHealthEntry>;
  const staleOrFailedJobs: CronJobId[] = [];

  for (const [jobId, spec] of Object.entries(CRON_JOB_SPECS) as Array<
    [CronJobId, (typeof CRON_JOB_SPECS)[CronJobId]]
  >) {
    const rec = byId.get(jobId);
    if (!rec) {
      jobs[jobId] = {
        state: 'never',
        schedule: spec.schedule,
        lastStartedAt: null,
        lastSuccessAt: null,
        lastError: null,
        lastDurationMs: null,
      };
      continue;
    }

    let state: CronJobHealthEntry['state'] = 'healthy';
    let lastError = rec.lastError || null;
    if (rec.lastError) {
      state = 'failed';
    } else if (runDidNotFinish(rec, nowMs)) {
      // The platform stopped the run (time limit) or it crashed before either outcome was written (issue 412).
      state = 'failed';
      lastError = `run started ${rec.lastStartedAt} did not finish (stopped at the platform time limit or crashed)`;
    } else if (!rec.lastSuccessAt) {
      const startedAge = nowMs - new Date(rec.lastStartedAt).getTime();
      state = startedAge > spec.maxStaleMs ? 'stale' : 'healthy';
    } else {
      const ageMs = nowMs - new Date(rec.lastSuccessAt).getTime();
      if (Number.isNaN(ageMs) || ageMs > spec.maxStaleMs) {
        state = 'stale';
      }
    }

    if (state === 'stale' || state === 'failed') {
      staleOrFailedJobs.push(jobId);
    }

    jobs[jobId] = {
      state,
      schedule: spec.schedule,
      lastStartedAt: rec.lastStartedAt || null,
      lastSuccessAt: rec.lastSuccessAt || null,
      lastError,
      lastDurationMs: typeof rec.lastDurationMs === 'number' ? rec.lastDurationMs : null,
    };
  }

  let staleGmailConnections = 0;
  try {
    const activeGmailConns = await db
      .collection(INTEGRATION_CONNECTIONS_COLLECTION)
      .find({ provider: 'gmail', status: 'active' }, { projection: { id: 1 } })
      .toArray();

    if (activeGmailConns.length > 0) {
      const connIds = activeGmailConns.map((c: any) => c.id).filter(Boolean);
      const cursors = await db
        .collection(GMAIL_SYNC_CURSORS_COLLECTION)
        .find({ connectionId: { $in: connIds } })
        .toArray();
      const latestByConn = new Map<string, { lastSuccessMs: number; hasError: boolean }>();
      for (const cur of cursors) {
        const cid = String(cur.connectionId || '');
        if (!cid) continue;
        const ts = cur.lastSuccessAt || cur.lastSyncedAt;
        const ms = ts ? new Date(ts).getTime() : 0;
        const prev = latestByConn.get(cid);
        if (!prev || ms > prev.lastSuccessMs) {
          latestByConn.set(cid, {
            lastSuccessMs: Number.isFinite(ms) ? ms : 0,
            hasError: Boolean(cur.lastError),
          });
        }
      }
      for (const [, info] of latestByConn.entries()) {
        if (info.hasError || (info.lastSuccessMs > 0 && nowMs - info.lastSuccessMs > TWO_POINT_FIVE_HOURS_MS)) {
          staleGmailConnections++;
        }
      }
    }
  } catch {
    // Non-fatal
  }

  const overall =
    staleOrFailedJobs.length > 0 || staleGmailConnections > 0 ? 'degraded' : 'ok';

  return {
    overall,
    staleOrFailedJobs,
    staleGmailConnections,
    jobs,
  };
}
