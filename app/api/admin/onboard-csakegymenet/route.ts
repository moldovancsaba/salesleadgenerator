import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isCronRequest, requireCronOrApiKey } from '@/lib/api-auth';
import { requireSuperAdminSession } from '@/lib/session';
import { onboardCsakegymenetWorkspace } from '@/lib/csakegymenet-onboarding';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!isCronRequest(request)) {
    const sessionCheck = await requireSuperAdminSession(request);
    if (sessionCheck instanceof NextResponse) {
      const keyErr = requireCronOrApiKey(request);
      if (keyErr) return keyErr;
    }
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'MongoDB not configured' }, { status: 503 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as {
      overwriteLandingCopy?: boolean;
    };
    const client = await clientPromise;
    const result = await onboardCsakegymenetWorkspace(client.db(), {
      overwriteLandingCopy: body.overwriteLandingCopy === true,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    console.error('[API:admin/onboard-csakegymenet] error:', err);
    return NextResponse.json(
      { error: err?.message || 'Failed to onboard csakegymenet workspace' },
      { status: 500 }
    );
  }
}
