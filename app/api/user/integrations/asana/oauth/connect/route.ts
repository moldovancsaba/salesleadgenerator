import { NextRequest, NextResponse } from 'next/server';
import { resolveSessionFromIdToken } from '@/lib/session';
import { generateState } from '@/lib/sso';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { isIntegrationEncryptionConfigured } from '@/lib/integration-crypto';
import { buildAsanaAuthorizeUrl, isAsanaOAuthConfigured } from '@/lib/asana-tasks';

export const dynamic = 'force-dynamic';

const ASANA_STATE_COOKIE = 'asana_oauth_state';
const ASANA_STATE_COLLECTION = 'asana_oauth_states';
const MAX_AGE_SECONDS = 600;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
  if (!claims?.sub) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const returnUrl = searchParams.get('returnUrl') || '/today';

  if (!isAsanaOAuthConfigured() || !isIntegrationEncryptionConfigured() || !isMongoConfigured()) {
    const target = new URL(returnUrl, request.url);
    target.searchParams.set('asana_error', 'oauth_not_configured');
    return NextResponse.redirect(target);
  }

  const state = generateState();
  const redirectUri =
    process.env.ASANA_REDIRECT_URI?.trim() ||
    new URL('/api/user/integrations/asana/oauth/callback', request.url).toString();

  const client = await clientPromise;
  const db = client.db();
  await db.collection(ASANA_STATE_COLLECTION).insertOne({
    state,
    ssoUserId: claims.sub,
    returnUrl,
    redirectUri,
    expiresAt: new Date(Date.now() + MAX_AGE_SECONDS * 1000),
  });

  const authorizeUrl = buildAsanaAuthorizeUrl({
    clientId: process.env.ASANA_CLIENT_ID!.trim(),
    redirectUri,
    state,
  });

  const response = NextResponse.redirect(authorizeUrl);
  response.cookies.set(ASANA_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
  return response;
}
