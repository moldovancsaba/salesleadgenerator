import { NextRequest, NextResponse } from 'next/server';
import { resolveSessionFromIdToken } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { exchangeAsanaOAuthCodeAndSave } from '@/lib/asana-tasks';

export const dynamic = 'force-dynamic';

const ASANA_STATE_COOKIE = 'asana_oauth_state';
const ASANA_STATE_COLLECTION = 'asana_oauth_states';

export async function GET(request: NextRequest): Promise<NextResponse> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const errorParam = url.searchParams.get('error');
  const cookieState = request.cookies.get(ASANA_STATE_COOKIE)?.value;

  const finish = (targetPath: string, query: Record<string, string>) => {
    const dest = new URL(targetPath || '/today', request.url);
    for (const [k, v] of Object.entries(query)) dest.searchParams.set(k, v);
    const res = NextResponse.redirect(dest);
    res.cookies.delete(ASANA_STATE_COOKIE);
    return res;
  };

  if (errorParam) return finish('/today', { asana_error: errorParam });
  if (!code || !state || !cookieState || state !== cookieState || !isMongoConfigured()) {
    return finish('/today', { asana_error: 'invalid_state' });
  }

  const client = await clientPromise;
  const db = client.db();
  const pending = await db.collection(ASANA_STATE_COLLECTION).findOneAndDelete({ state });
  if (!pending || !(pending.expiresAt instanceof Date) || pending.expiresAt.getTime() <= Date.now()) {
    return finish('/today', { asana_error: 'expired_state' });
  }

  const claims = await resolveSessionFromIdToken(request.cookies.get('sso_id_token')?.value);
  if (!claims?.sub || claims.sub !== pending.ssoUserId) {
    return finish(pending.returnUrl || '/today', { asana_error: 'forbidden' });
  }

  const exchanged = await exchangeAsanaOAuthCodeAndSave(db, {
    ssoUserId: claims.sub,
    code,
    redirectUri:
      pending.redirectUri ||
      new URL('/api/user/integrations/asana/oauth/callback', request.url).toString(),
  });

  if (!exchanged.ok) {
    return finish(pending.returnUrl || '/today', { asana_error: 'token_exchange_failed' });
  }

  return finish(pending.returnUrl || '/today', { connected: 'asana' });
}
