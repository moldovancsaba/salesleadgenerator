import fs from 'fs';
import path from 'path';
import { describe, it, expect, vi } from 'vitest';
import {
  CRON_HEARTBEATS_COLLECTION,
  CRON_JOB_SPECS,
  evaluateCronHeartbeatsHealth,
  runWithCronHeartbeat,
} from '@/lib/cron-heartbeats';
import { GMAIL_SYNC_CURSORS_COLLECTION } from '@/app/lib/gmail-sync-store';
import { INTEGRATION_CONNECTIONS_COLLECTION } from '@/app/lib/integration-store';

function createHeartbeatMockDb() {
  const store: Record<string, any[]> = {
    [CRON_HEARTBEATS_COLLECTION]: [],
    [INTEGRATION_CONNECTIONS_COLLECTION]: [],
    [GMAIL_SYNC_CURSORS_COLLECTION]: [],
  };

  return {
    store,
    collection(name: string) {
      if (!store[name]) store[name] = [];
      const arr = store[name];
      return {
        createIndex: vi.fn().mockResolvedValue('ok'),
        find: (q: any = {}) => ({
          toArray: async () => {
            return arr.filter((doc) => {
              if (q.provider && doc.provider !== q.provider) return false;
              if (q.status && doc.status !== q.status) return false;
              if (q.connectionId?.$in && !q.connectionId.$in.includes(doc.connectionId)) return false;
              return true;
            });
          },
        }),
        updateOne: async (filter: any, update: any, opts?: { upsert?: boolean }) => {
          const idx = arr.findIndex((d) => d.jobId === filter.jobId);
          if (idx >= 0) {
            arr[idx] = { ...arr[idx], ...(update.$set || {}) };
            return { matchedCount: 1 };
          }
          if (opts?.upsert) {
            arr.push({ ...(update.$setOnInsert || {}), ...(update.$set || {}) });
            return { upsertedCount: 1 };
          }
          return { matchedCount: 0 };
        },
      };
    },
  };
}

describe('Wave 2 autonomous operations — crons, heartbeats & schedules (issue 365)', () => {
  it('vercel.json schedules all 9 hourly crons on staggered minutes and matches CRON_JOB_SPECS (hub-link-tick, racket-land-sync-tick, hub-leads-tick added for hubs)', () => {
    const raw = fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed.crons).toHaveLength(11);

    const schedules = parsed.crons.map((c: any) => c.schedule);
    const hourlyMinutes = schedules
      .filter((s: string) => s.endsWith(' * * * *'))
      .map((s: string) => s.split(' ')[0]);

    // 9 hourly crons, each on a distinct staggered minute
    expect(hourlyMinutes).toHaveLength(9);
    expect(new Set(hourlyMinutes).size).toBe(9);
    expect(Object.keys(CRON_JOB_SPECS)).toHaveLength(11);
  });

  it('a run the platform stopped (start written, no outcome) reads as failed once it is older than the time limit', async () => {
    const mockDb = createHeartbeatMockDb();
    const now = new Date('2026-12-28T12:05:00.000Z');
    mockDb.store[CRON_HEARTBEATS_COLLECTION].push(
      // Killed at 300 s: only the start was written.
      { jobId: 'hub-link-tick', lastStartedAt: '2026-12-28T11:50:41.632Z', lastSuccessAt: null, lastError: null, lastDurationMs: 0, updatedAt: '2026-12-28T11:50:41.632Z' },
      // Earlier success, then a killed run.
      { jobId: 'cadence-tick', lastStartedAt: '2026-12-28T11:45:00.000Z', lastSuccessAt: '2026-12-28T10:45:03.000Z', lastError: null, lastDurationMs: 3000, updatedAt: '2026-12-28T11:45:00.000Z' },
      // Still inside its time limit: not judged yet.
      { jobId: 'racket-land-sync-tick', lastStartedAt: '2026-12-28T11:57:00.000Z', lastSuccessAt: '2026-12-28T10:57:01.000Z', lastError: null, lastDurationMs: 1000, updatedAt: '2026-12-28T11:57:00.000Z' },
      // Finished normally.
      { jobId: 'reports-tick', lastStartedAt: '2026-12-28T11:00:00.000Z', lastSuccessAt: '2026-12-28T11:00:02.000Z', lastError: null, lastDurationMs: 2000, updatedAt: '2026-12-28T11:00:02.000Z' },
    );
    const health = await evaluateCronHeartbeatsHealth(mockDb as any, now);
    expect(health.jobs['hub-link-tick'].state).toBe('failed');
    expect(health.jobs['hub-link-tick'].lastError).toMatch(/did not finish/);
    expect(health.jobs['cadence-tick'].state).toBe('failed');
    expect(health.jobs['racket-land-sync-tick'].state).toBe('healthy');
    expect(health.jobs['reports-tick'].state).toBe('healthy');
    expect(health.staleOrFailedJobs).toEqual(expect.arrayContaining(['hub-link-tick', 'cadence-tick']));
    expect(health.overall).toBe('degraded');
  });

  it('runWithCronHeartbeat records success and failure states and evaluateCronHeartbeatsHealth detects stale jobs & Gmail cursors', async () => {
    const mockDb = createHeartbeatMockDb();

    const res = await runWithCronHeartbeat(mockDb as any, 'cadence-tick', async () => 'done_ok');
    expect(res).toBe('done_ok');

    const freshHealth = await evaluateCronHeartbeatsHealth(mockDb as any, new Date());
    expect(freshHealth.overall).toBe('ok');
    expect(freshHealth.jobs['cadence-tick'].state).toBe('healthy');
    expect(freshHealth.jobs['reports-tick'].state).toBe('never');

    // Simulate a failed job run
    await expect(
      runWithCronHeartbeat(mockDb as any, 'webhook-delivery-tick', async () => {
        throw new Error('webhook_worker_boom');
      })
    ).rejects.toThrow('webhook_worker_boom');

    const failedHealth = await evaluateCronHeartbeatsHealth(mockDb as any, new Date());
    expect(failedHealth.overall).toBe('degraded');
    expect(failedHealth.staleOrFailedJobs).toContain('webhook-delivery-tick');
    expect(failedHealth.jobs['webhook-delivery-tick'].state).toBe('failed');

    // Clear job failure, then simulate an active Gmail connection stuck > 3 hours
    mockDb.store[CRON_HEARTBEATS_COLLECTION] = [];
    const now = new Date('2026-12-02T12:00:00.000Z');
    mockDb.store[INTEGRATION_CONNECTIONS_COLLECTION].push({
      id: 'conn_gmail_1',
      provider: 'gmail',
      status: 'active',
    });
    mockDb.store[GMAIL_SYNC_CURSORS_COLLECTION].push({
      connectionId: 'conn_gmail_1',
      lastSuccessAt: '2026-12-02T08:00:00.000Z', // 4h old (> 2.5h threshold)
    });

    const staleGmailHealth = await evaluateCronHeartbeatsHealth(mockDb as any, now);
    expect(staleGmailHealth.overall).toBe('degraded');
    expect(staleGmailHealth.staleGmailConnections).toBe(1);
  });
});
