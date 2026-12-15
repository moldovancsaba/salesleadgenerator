import { NextRequest, NextResponse } from 'next/server';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isCronRequest } from '@/lib/api-auth';
import { requireSuperAdminSession } from '@/lib/session';
import { getTenantId } from '@/lib/tenant';
import { alignOpenClawWorkspaces } from '@/lib/openclaw-align';

export const dynamic = 'force-dynamic';

// Platform-owner OpenClaw workspace alignment & scoped key provisioning
// (issue 374). Deliberately accepts ONLY `Authorization: Bearer $CRON_SECRET`
// or an interactive `requireSuperAdminSession` cookie — NEVER `x-api-key`, so
// neither a scoped `slg_...` key nor the legacy `SLG_API_KEY` can mint other
// API keys (preserving issue 210 section 17's privilege boundary).
export async function POST(request: NextRequest) {
  let actorEmail = 'cron-secret-admin';
  if (!isCronRequest(request)) {
    const claimsOrResponse = await requireSuperAdminSession(request);
    if (claimsOrResponse instanceof NextResponse) {
      return claimsOrResponse;
    }
    actorEmail = claimsOrResponse.email || 'super-admin';
  }

  if (!isMongoConfigured()) {
    return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const mintKeysFor = Array.isArray(body?.mintKeysFor)
      ? body.mintKeysFor.filter((v: unknown): v is string => typeof v === 'string')
      : [];

    const tenantId = getTenantId(request);
    const client = await clientPromise;
    const db = client.db();

    const result = await alignOpenClawWorkspaces(db, {
      mintKeysFor,
      actorEmail,
      tenantId,
    });

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to align OpenClaw workspaces';
    const isValidation = /Invalid brand/i.test(msg);
    if (!isValidation) {
      console.error('[API:admin/openclaw-align] error:', error);
    }
    return NextResponse.json({ error: msg }, { status: isValidation ? 400 : 500 });
  }
}
