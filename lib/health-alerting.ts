import type { Db } from 'mongodb';
import { Resend } from 'resend';
import {
  evaluateCronHeartbeatsHealth,
  type CronHeartbeatsHealthSummary,
  type CronJobId,
} from './cron-heartbeats';

export const SYSTEM_HEALTH_ALERTS_COLLECTION = 'system_health_alerts';
const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
const DB_LATENCY_DEGRADED_MS = 2_500;

export type SystemHealthAlertState = {
  id: 'singleton';
  status: 'ok' | 'degraded';
  activeIssues: string[];
  lastIncidentFingerprint: string | null;
  lastAlertSentAt: string | null;
  lastRecoveredAt: string | null;
  lastCheckedAt: string;
  updatedAt: string;
};

export type SendAlertEmailFn = (params: {
  to: string[];
  subject: string;
  text: string;
}) => Promise<{ sent: boolean; error?: string }>;

export function resolveHealthAlertRecipients(envRaw = process.env.SSO_SUPER_ADMIN_EMAILS): string[] {
  if (!envRaw || typeof envRaw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of envRaw.split(/[,;\s]+/)) {
    const email = part.trim().toLowerCase();
    if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !seen.has(email)) {
      seen.add(email);
      out.push(email);
    }
  }
  return out;
}

async function defaultSendAlertEmail(params: {
  to: string[];
  subject: string;
  text: string;
}): Promise<{ sent: boolean; error?: string }> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey || params.to.length === 0) {
    return { sent: false, error: !apiKey ? 'RESEND_API_KEY_UNSET' : 'NO_ALERT_RECIPIENTS' };
  }
  const domain = (process.env.RESEND_OUTBOUND_DOMAIN || 'haho.ai').trim();
  const from = `Sales Haho Operations <ops@${domain}>`;
  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send({
    from,
    to: params.to,
    subject: params.subject,
    text: params.text,
  });
  if (error) {
    return { sent: false, error: error.message || error.name };
  }
  return { sent: true };
}

export async function getSystemHealthAlertState(db: Db): Promise<SystemHealthAlertState | null> {
  const doc = await db
    .collection(SYSTEM_HEALTH_ALERTS_COLLECTION)
    .findOne({ id: 'singleton' })
    .catch(() => null);
  return (doc as unknown as SystemHealthAlertState | null) || null;
}

/**
 * Evaluates system health (cron heartbeats, active Gmail sync cursors, and DB latency)
 * and sends deduplicated degradation / recovery emails to super-admin operators (issue 367).
 */
export async function evaluateAndDispatchHealthAlerts(
  db: Db,
  opts: {
    now?: Date;
    recipients?: string[];
    sendEmailFn?: SendAlertEmailFn;
    forceTestAlert?: boolean;
  } = {}
): Promise<{
  status: 'ok' | 'degraded';
  dbLatencyMs: number | null;
  activeIssues: string[];
  alertDispatched: boolean;
  recoveryDispatched: boolean;
  alertError?: string;
  heartbeats: CronHeartbeatsHealthSummary;
}> {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const recipients = opts.recipients ?? resolveHealthAlertRecipients();
  const sendEmail = opts.sendEmailFn ?? defaultSendAlertEmail;
  const appUrl = (process.env.APP_URL || 'https://sales.haho.ai').replace(/\/+$/, '');

  let dbLatencyMs: number | null = null;
  try {
    if (typeof (db as any).admin === 'function') {
      const t0 = Date.now();
      await db.admin().ping();
      dbLatencyMs = Date.now() - t0;
    }
  } catch {
    dbLatencyMs = null;
  }

  const heartbeats = await evaluateCronHeartbeatsHealth(db, now);
  const degradedJobs = heartbeats.staleOrFailedJobs.filter(
    (j): j is CronJobId => j !== 'health-alert-tick'
  );

  const activeIssues: string[] = [];
  for (const jobId of degradedJobs) {
    const info = heartbeats.jobs[jobId];
    activeIssues.push(
      `Cron "${jobId}" is ${info.state}${info.lastError ? ` (${info.lastError})` : ''}${
        info.lastSuccessAt ? ` [last success: ${info.lastSuccessAt}]` : ''
      }`
    );
  }
  if (heartbeats.staleGmailConnections > 0) {
    activeIssues.push(
      `${heartbeats.staleGmailConnections} active Gmail connection(s) have a stale or failed sync cursor (>2.5h)`
    );
  }
  if (dbLatencyMs !== null && dbLatencyMs > DB_LATENCY_DEGRADED_MS) {
    activeIssues.push(`MongoDB ping latency elevated (${dbLatencyMs}ms > ${DB_LATENCY_DEGRADED_MS}ms)`);
  }

  const isDegraded = activeIssues.length > 0;
  const prevState = await getSystemHealthAlertState(db);

  let alertDispatched = false;
  let recoveryDispatched = false;
  let alertError: string | undefined;

  if (opts.forceTestAlert) {
    const res = await sendEmail({
      to: recipients,
      subject: '[Sales Haho] Test Operations Health Alert — Channel Verified',
      text: [
        'This is a manual test notification from Sales Haho Operations.',
        `Status: ${isDegraded ? 'DEGRADED' : 'HEALTHY'}`,
        `Checked at: ${nowIso}`,
        `Operations Cockpit: ${appUrl}/admin/operations`,
      ].join('\n'),
    });
    alertDispatched = res.sent;
    alertError = res.error;
  } else if (isDegraded) {
    const fingerprint = [
      ...degradedJobs.sort(),
      heartbeats.staleGmailConnections > 0 ? `gmail:${heartbeats.staleGmailConnections}` : '',
      dbLatencyMs !== null && dbLatencyMs > DB_LATENCY_DEGRADED_MS ? 'db:slow' : '',
    ]
      .filter(Boolean)
      .join('|');

    const lastSentMs = prevState?.lastAlertSentAt ? new Date(prevState.lastAlertSentAt).getTime() : 0;
    const cooldownElapsed = !lastSentMs || nowMs - lastSentMs >= ALERT_COOLDOWN_MS;
    const fingerprintChanged = fingerprint !== (prevState?.lastIncidentFingerprint || '');
    const shouldAlert = prevState?.status !== 'degraded' || fingerprintChanged || cooldownElapsed;

    if (shouldAlert && recipients.length > 0) {
      const res = await sendEmail({
        to: recipients,
        subject: `[Sales Haho Alert] Production health degraded (${activeIssues.length} issue${
          activeIssues.length === 1 ? '' : 's'
        })`,
        text: [
          'Sales Haho detected degraded background operations:',
          '',
          ...activeIssues.map((i) => `- ${i}`),
          '',
          `Checked at: ${nowIso}`,
          `Inspect & trigger jobs on mobile: ${appUrl}/admin/operations`,
        ].join('\n'),
      });
      alertDispatched = res.sent;
      alertError = res.error;
    }

    await db
      .collection(SYSTEM_HEALTH_ALERTS_COLLECTION)
      .updateOne(
        { id: 'singleton' },
        {
          $set: {
            id: 'singleton',
            status: 'degraded',
            activeIssues,
            lastIncidentFingerprint: fingerprint,
            lastAlertSentAt: alertDispatched ? nowIso : prevState?.lastAlertSentAt || null,
            lastRecoveredAt: prevState?.lastRecoveredAt || null,
            lastCheckedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      )
      .catch(() => {});
  } else {
    if (prevState?.status === 'degraded' && recipients.length > 0) {
      const res = await sendEmail({
        to: recipients,
        subject: '[Sales Haho Resolved] All background crons and syncs are healthy',
        text: [
          'All previously degraded Sales Haho background jobs and sync cursors have recovered.',
          '',
          `Resolved at: ${nowIso}`,
          `Operations Cockpit: ${appUrl}/admin/operations`,
        ].join('\n'),
      });
      recoveryDispatched = res.sent;
      alertError = res.error;
    }

    await db
      .collection(SYSTEM_HEALTH_ALERTS_COLLECTION)
      .updateOne(
        { id: 'singleton' },
        {
          $set: {
            id: 'singleton',
            status: 'ok',
            activeIssues: [],
            lastIncidentFingerprint: null,
            lastAlertSentAt: prevState?.lastAlertSentAt || null,
            lastRecoveredAt: prevState?.status === 'degraded' ? nowIso : prevState?.lastRecoveredAt || null,
            lastCheckedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      )
      .catch(() => {});
  }

  return {
    status: isDegraded ? 'degraded' : 'ok',
    dbLatencyMs,
    activeIssues,
    alertDispatched,
    recoveryDispatched,
    ...(alertError ? { alertError } : {}),
    heartbeats,
  };
}
