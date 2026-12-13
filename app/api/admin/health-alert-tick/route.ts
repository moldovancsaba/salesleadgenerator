import { NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '../../../../lib/mongodb';
import { requireCronOrApiKey, requireApiKey } from '../../../../lib/api-auth';
import { runWithCronHeartbeat } from '../../../../lib/cron-heartbeats';
import { evaluateAndDispatchHealthAlerts } from '../../../../lib/health-alerting';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function runHealthTick() {
  const client = await clientPromise;
  const db = client.db();
  return runWithCronHeartbeat(db, 'health-alert-tick', async () => {
    return evaluateAndDispatchHealthAlerts(db);
  });
}

export async function GET(request: Request) {
  const authError = requireCronOrApiKey(request);
  if (authError) return authError;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  try {
    const result = await runHealthTick();
    return NextResponse.json({ ranAt: new Date().toISOString(), ...result });
  } catch (error: any) {
    console.error('[API:admin/health-alert-tick] GET error:', error);
    return NextResponse.json({ error: 'Failed to run health alert tick' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authError = requireApiKey(request);
  if (authError) return authError;

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  try {
    const result = await runHealthTick();
    return NextResponse.json({ ranAt: new Date().toISOString(), ...result });
  } catch (error: any) {
    console.error('[API:admin/health-alert-tick] POST error:', error);
    return NextResponse.json({ error: 'Failed to run health alert tick' }, { status: 500 });
  }
}
