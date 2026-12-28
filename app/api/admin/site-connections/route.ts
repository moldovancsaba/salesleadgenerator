import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import { connectionStatuses } from '@/lib/site-connections';

// Connected sites (issue #415): status only. A key is never part of any answer.
export async function GET(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  const client = await clientPromise;
  const sites = await connectionStatuses(client.db());
  return NextResponse.json({ sites, canConnect: isIntegrationEncryptionConfigured() });
}
