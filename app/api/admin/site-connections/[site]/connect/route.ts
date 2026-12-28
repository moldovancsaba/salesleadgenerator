import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdminSession } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import { findSite, startConnection } from '@/lib/site-connections';

// Connect (issue #415): sends the super admin to the site's Allow page. A browser navigation, so
// every refusal comes back to Admin → Hubs with a reason the page can say in words.
export async function GET(request: NextRequest, { params }: { params: Promise<{ site: string }> }) {
  const claimsOrResponse = await requireSuperAdminSession(request);
  if (claimsOrResponse instanceof NextResponse) return claimsOrResponse;
  const back = (reason: string) => NextResponse.redirect(new URL(`/admin/hubs?connection=${encodeURIComponent(reason)}`, request.url), 303);
  const { site: siteId } = await params;
  const site = findSite(siteId);
  if (!site) return back('unknown_site');
  if (!isMongoConfigured()) return back('no_database');
  if (!isIntegrationEncryptionConfigured()) return back('no_encryption');
  const client = await clientPromise;
  const url = await startConnection(client.db(), site, claimsOrResponse.email || claimsOrResponse.sub);
  return NextResponse.redirect(url, 303);
}
