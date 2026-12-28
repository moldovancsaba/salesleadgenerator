import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { finishConnection } from '@/lib/site-connections';

// The way back from the site's Allow page (issue #415). The address must equal REDIRECT_URI in
// lib/site-connections.ts, the one the site has on its list. The state is claimed once, by the
// same admin who clicked Connect; the code is traded at the site and the key stored encrypted.
export async function GET(request: NextRequest) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  const back = (outcome: string) => NextResponse.redirect(new URL(`/admin/hubs?connection=${encodeURIComponent(outcome)}`, request.url), 303);
  if (!isMongoConfigured()) return back('no_database');
  const q = request.nextUrl.searchParams;
  const client = await clientPromise;
  const result = await finishConnection(
    client.db(),
    { state: q.get('state') || '', code: q.get('code') || '', error: q.get('error') || '' },
    claimsOrResponse.email || claimsOrResponse.sub
  );
  return back(result.ok ? 'connected' : result.reason);
}
