import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { connectionStatuses, disconnect, findSite } from '@/lib/site-connections';

// Disconnect (issue #415): hands the key back to the site (RFC 7009) and forgets it here, even
// when the site cannot be reached; the answer says which.
export async function POST(request: NextRequest, { params }: { params: Promise<{ site: string }> }) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  if (!isMongoConfigured()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  const { site: siteId } = await params;
  const site = findSite(siteId);
  if (!site) return NextResponse.json({ error: 'Unknown site' }, { status: 404 });
  const client = await clientPromise;
  const db = client.db();
  const { revokedAtSite } = await disconnect(db, site, claimsOrResponse.email || claimsOrResponse.sub);
  return NextResponse.json({ revokedAtSite, sites: await connectionStatuses(db) });
}
