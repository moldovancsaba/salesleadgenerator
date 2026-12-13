import { describe, it, expect, vi } from 'vitest';
import {
  CRON_HEARTBEATS_COLLECTION,
  runWithCronHeartbeat,
} from '@/lib/cron-heartbeats';
import {
  SYSTEM_HEALTH_ALERTS_COLLECTION,
  evaluateAndDispatchHealthAlerts,
  resolveHealthAlertRecipients,
} from '@/lib/health-alerting';
import { INTEGRATION_CONNECTIONS_COLLECTION } from '@/app/lib/integration-store';
import { GMAIL_SYNC_CURSORS_COLLECTION } from '@/app/lib/gmail-sync-store';

function createAlertMockDb() {
  const store: Record<string, any[]> = {
    [CRON_HEARTBEATS_COLLECTION]: [],
    [SYSTEM_HEALTH_ALERTS_COLLECTION]: [],
    [INTEGRATION_CONNECTIONS_COLLECTION]: [],
    [GMAIL_SYNC_CURSORS_COLLECTION]: [],
  };

  return {
    store,
    admin: () => ({
      ping: async () => ({ ok: 1 }),
    }),
    collection(name: string) {
      if (!store[name]) store[name] = [];
      const arr = store[name];
      return {
        createIndex: vi.fn().mockResolvedValue('ok'),
        findOne: async (q: any) => arr.find((d) => (q.id ? d.id === q.id : d.jobId === q.jobId)) || null,
        find: (q: any = {}) => ({
          toArray: async () =>
            arr.filter((d) => {
              if (q.provider && d.provider !== q.provider) return false;
              if (q.status && d.status !== q.status) return false;
              if (q.connectionId?.$in && !q.connectionId.$in.includes(d.connectionId)) return false;
              return true;
            }),
        }),
        updateOne: async (filter: any, update: any, opts?: { upsert?: boolean }) => {
          const idx = arr.findIndex((d) =>
            filter.id ? d.id === filter.id : d.jobId === filter.jobId
          );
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

describe('native health alerting and recovery notifications (issue 367)', () => {
  it('parses and deduplicates super-admin alert recipients cleanly', () => {
    expect(resolveHealthAlertRecipients(' Admin@Example.com, ops@example.com; admin@example.com ')).toEqual([
      'admin@example.com',
      'ops@example.com',
    ]);
    expect(resolveHealthAlertRecipients('')).toEqual([]);
  });

  it('dispatches degradation alert once, enforces 6h cooldown, and sends recovery email when healthy again', async () => {
    const mockDb = createAlertMockDb();
    const sentEmails: Array<{ to: string[]; subject: string; text: string }> = [];
    const sendMock = vi.fn(async (p: { to: string[]; subject: string; text: string }) => {
      sentEmails.push(p);
      return { sent: true };
    });

    // 1. Healthy baseline -> zero emails
    const t0 = new Date('2026-12-13T10:00:00.000Z');
    const healthy = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      now: t0,
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
    });
    expect(healthy.status).toBe('ok');
    expect(healthy.alertDispatched).toBe(false);
    expect(sentEmails).toHaveLength(0);

    // 2. Simulate failed cadence-tick -> sends 1 degradation alert
    await expect(
      runWithCronHeartbeat(mockDb as any, 'cadence-tick', async () => {
        throw new Error('upstream_timeout');
      })
    ).rejects.toThrow('upstream_timeout');

    const t1 = new Date('2026-12-13T11:00:00.000Z');
    const firstDegraded = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      now: t1,
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
    });
    expect(firstDegraded.status).toBe('degraded');
    expect(firstDegraded.alertDispatched).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].subject).toContain('Production health degraded');

    // 3. Re-check 1h later while still degraded -> suppressed by 6h cooldown
    const t2 = new Date('2026-12-13T12:00:00.000Z');
    const suppressedRepeat = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      now: t2,
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
    });
    expect(suppressedRepeat.status).toBe('degraded');
    expect(suppressedRepeat.alertDispatched).toBe(false);
    expect(sentEmails).toHaveLength(1);

    // 4. Re-check 7h after first alert -> cooldown expired, re-alerts
    const t3 = new Date('2026-12-13T18:05:00.000Z');
    const afterCooldown = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      now: t3,
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
    });
    expect(afterCooldown.alertDispatched).toBe(true);
    expect(sentEmails).toHaveLength(2);

    // 5. Job succeeds -> sends recovery notification
    await runWithCronHeartbeat(mockDb as any, 'cadence-tick', async () => 'recovered');
    const nowRecovered = new Date();
    const recovered = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      now: nowRecovered,
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
    });
    expect(recovered.status).toBe('ok');
    expect(recovered.recoveryDispatched).toBe(true);
    expect(sentEmails).toHaveLength(3);
    expect(sentEmails[2].subject).toContain('All background crons and syncs are healthy');
  });

  it('supports manual forceTestAlert without marking system state degraded', async () => {
    const mockDb = createAlertMockDb();
    const sendMock = vi.fn(async () => ({ sent: true }));
    const res = await evaluateAndDispatchHealthAlerts(mockDb as any, {
      recipients: ['owner@example.com'],
      sendEmailFn: sendMock,
      forceTestAlert: true,
    });
    expect(res.alertDispatched).toBe(true);
    expect(res.status).toBe('ok');
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
