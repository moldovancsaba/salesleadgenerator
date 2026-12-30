import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { requireSuperAdminSession } from '@/lib/session';
import { getAllBrandConfigs } from '@/app/lib/brand';
import {
  CRON_JOB_SPECS,
  evaluateCronHeartbeatsHealth,
  type CronJobId,
} from '@/lib/cron-heartbeats';
import {
  evaluateAndDispatchHealthAlerts,
  getSystemHealthAlertState,
  resolveHealthAlertRecipients,
} from '@/lib/health-alerting';
import { isAppleWalletConfigured } from '@/lib/apple-wallet';
import { isGoogleWalletConfigured } from '@/lib/google-wallet';
import { isMicrosoftOAuthReady } from '@/app/lib/microsoft-oauth-config';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type EnvReadinessItem = {
  id: string;
  label: string;
  required: boolean;
  configured: boolean;
  note?: string;
};

function computeEnvReadiness(microsoftConfigured: boolean): EnvReadinessItem[] {
  return [
    {
      id: 'mongodb',
      label: 'MongoDB Atlas (MONGODB_URI)',
      required: true,
      configured: Boolean(process.env.MONGODB_URI),
    },
    {
      id: 'sso',
      label: 'SSO Authentication (SSO_BASE_URL / SSO_CLIENT_ID)',
      required: true,
      configured: Boolean(process.env.SSO_BASE_URL && process.env.SSO_CLIENT_ID && process.env.SSO_CLIENT_SECRET),
    },
    {
      id: 'cron_secret',
      label: 'Scheduled Cron Secret (CRON_SECRET)',
      required: true,
      configured: Boolean(process.env.CRON_SECRET),
    },
    {
      id: 'encryption_key',
      label: 'AES-256-GCM Credential Key (INTEGRATION_CREDENTIALS_ENCRYPTION_KEY)',
      required: true,
      configured: Boolean(process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY),
    },
    {
      id: 'google_oauth',
      label: 'Google OAuth2 (Gmail / Calendar / Contacts)',
      required: true,
      configured: Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET),
    },
    {
      id: 'microsoft_oauth',
      label: 'Microsoft OAuth2 (Microsoft 365 / Outlook Mail)',
      required: false,
      configured: microsoftConfigured,
      note: 'Configured via MICROSOFT_OAUTH_CLIENT_ID & MICROSOFT_OAUTH_CLIENT_SECRET or encrypted in-app Integrations setup',
    },
    {
      id: 'resend',
      label: 'Resend Email & Health Alerts (RESEND_API_KEY)',
      required: true,
      configured: Boolean(process.env.RESEND_API_KEY),
    },
    {
      id: 'meeting_assistant_webhook',
      label: 'Meeting-Assistant Webhook Secret (MEETING_ASSISTANT_WEBHOOK_SECRET)',
      required: false,
      configured: Boolean(process.env.MEETING_ASSISTANT_WEBHOOK_SECRET),
      note: 'Authenticates POST /api/webhooks/meeting-assistant via HMAC-SHA256',
    },
    {
      id: 'apple_wallet',
      label: 'Apple Wallet Event Passes (APPLE_PASS_TYPE_IDENTIFIER)',
      required: false,
      configured: isAppleWalletConfigured(),
    },
    {
      id: 'google_wallet',
      label: 'Google Wallet Event Passes (GOOGLE_WALLET_ISSUER_ID)',
      required: false,
      configured: isGoogleWalletConfigured(),
      note: 'Optional Android pass signing (issue 345); falls back to SVG QR badge when unset',
    },
  ];
}

export async function GET(request: NextRequest) {
  const claimsOrRes = await requireSuperAdminSession(request);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const client = await clientPromise;
  const db = client.db();

  let dbLatencyMs: number | null = null;
  try {
    const t0 = Date.now();
    await db.admin().ping();
    dbLatencyMs = Date.now() - t0;
  } catch {
    dbLatencyMs = null;
  }

  const allBrands = await getAllBrandConfigs();
  const leadCounts: Record<string, { label: string; count: number }> = {};
  for (const [slug, cfg] of Object.entries(allBrands)) {
    const count = await db.collection(cfg.dbCollection).countDocuments({}).catch(() => -1);
    leadCounts[slug] = { label: cfg.label, count };
  }

  const heartbeats = await evaluateCronHeartbeatsHealth(db);
  const alertState = await getSystemHealthAlertState(db);
  const alertRecipients = resolveHealthAlertRecipients();
  const microsoftConfigured = await isMicrosoftOAuthReady(db);
  const envReadiness = computeEnvReadiness(microsoftConfigured);

  const status =
    (dbLatencyMs !== null && dbLatencyMs > 2500) || heartbeats.overall === 'degraded'
      ? 'degraded'
      : 'ok';

  return NextResponse.json({
    status,
    checkedAt: new Date().toISOString(),
    dbLatencyMs,
    leadCounts,
    heartbeats,
    jobDescriptions: Object.fromEntries(
      Object.entries(CRON_JOB_SPECS).map(([k, v]) => [k, v.description])
    ),
    alerting: {
      configured: Boolean(process.env.RESEND_API_KEY && alertRecipients.length > 0),
      recipientsCount: alertRecipients.length,
      state: alertState,
    },
    envReadiness,
  });
}

async function invokeCronJobInProcess(jobId: CronJobId): Promise<Response> {
  const headers: Record<string, string> = {};
  if (process.env.CRON_SECRET) {
    headers.authorization = `Bearer ${process.env.CRON_SECRET}`;
  } else if (process.env.SLG_API_KEY) {
    headers['x-api-key'] = process.env.SLG_API_KEY;
  }

  switch (jobId) {
    case 'gmail-sync': {
      const mod = await import('@/app/api/integrations/gmail/sync/route');
      return mod.GET(new NextRequest('http://localhost/api/integrations/gmail/sync', { headers }));
    }
    case 'cadence-tick': {
      const mod = await import('@/app/api/admin/cadence-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/cadence-tick', { headers }));
    }
    case 'racket-land-sync-tick': {
      const mod = await import('@/app/api/admin/racket-land-sync-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/racket-land-sync-tick', { headers }));
    }
    case 'hub-link-tick': {
      const mod = await import('@/app/api/admin/hub-link-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/hub-link-tick', { headers }));
    }
    case 'hub-leads-tick': {
      const mod = await import('@/app/api/admin/hub-leads-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/hub-leads-tick', { headers }));
    }
    case 'webhook-delivery-tick': {
      const mod = await import('@/app/api/admin/webhook-delivery-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/webhook-delivery-tick', { headers }));
    }
    case 'automation-tick': {
      const mod = await import('@/app/api/admin/automation-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/automation-tick', { headers }));
    }
    case 'reports-tick': {
      const mod = await import('@/app/api/admin/reports-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/reports-tick', { headers }));
    }
    case 'health-alert-tick': {
      const mod = await import('@/app/api/admin/health-alert-tick/route');
      return mod.GET(new Request('http://localhost/api/admin/health-alert-tick', { headers }));
    }
    case 'forecast-snapshot': {
      const mod = await import('@/app/api/admin/forecast-snapshot/route');
      return mod.GET(new Request('http://localhost/api/admin/forecast-snapshot', { headers }));
    }
    case 'ticket-size-recalc': {
      const mod = await import('@/app/api/admin/ticket-size-recalc/route');
      return mod.GET(new Request('http://localhost/api/admin/ticket-size-recalc', { headers }));
    }
  }
}

export async function POST(request: NextRequest) {
  const claimsOrRes = await requireSuperAdminSession(request);
  if (claimsOrRes instanceof NextResponse) return claimsOrRes;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  const body = await request.json().catch(() => ({}));
  const action = String(body.action || '');

  if (action === 'send_test_alert') {
    const client = await clientPromise;
    const result = await evaluateAndDispatchHealthAlerts(client.db(), { forceTestAlert: true });
    if (!result.alertDispatched) {
      return NextResponse.json(
        { ok: false, error: result.alertError || 'Could not send test alert email' },
        { status: 400 }
      );
    }
    return NextResponse.json({ ok: true, alertDispatched: true });
  }

  if (action === 'run_job') {
    const jobId = String(body.jobId || '') as CronJobId;
    if (!(jobId in CRON_JOB_SPECS)) {
      return NextResponse.json({ error: 'Invalid cron jobId' }, { status: 400 });
    }
    const res = await invokeCronJobInProcess(jobId);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { ok: false, error: json?.error || `Job ${jobId} failed (${res.status})` },
        { status: res.status }
      );
    }
    return NextResponse.json({ ok: true, jobId, result: json });
  }

  return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}
