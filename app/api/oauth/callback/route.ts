import { NextRequest, NextResponse } from 'next/server';
import { exchangeCodeForTokens, getPermission, verifyIdToken } from '@/lib/sso';
import { setSsoSessionCookies } from '@/lib/session';
import clientPromise, { isMongoConfigured } from '@/lib/mongodb';
import { resolveLoginDestination, upsertUserSeen, type SsoUserAccessRecord } from '@/lib/sso-access';
import { getAllBrandConfigs } from '@/app/lib/brand';

function clearOauthCookies(response: NextResponse) {
  const opts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
  };
  response.cookies.set('sso_oauth_state', '', opts);
  response.cookies.set('sso_code_verifier', '', opts);
  response.cookies.set('sso_return_to', '', opts);
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const errorParam = url.searchParams.get('error');

  if (errorParam) {
    const response = NextResponse.redirect(new URL(`/access-denied?reason=${encodeURIComponent(errorParam)}`, request.url));
    clearOauthCookies(response);
    return response;
  }

  const expectedState = request.cookies.get('sso_oauth_state')?.value;
  const codeVerifier = request.cookies.get('sso_code_verifier')?.value;

  if (!code || !state || !expectedState || !codeVerifier || state !== expectedState) {
    const response = NextResponse.json({ error: 'Invalid or missing OAuth state/code' }, { status: 400 });
    clearOauthCookies(response);
    return response;
  }

  try {
    const tokens = await exchangeCodeForTokens(code, codeVerifier);
    const claims = await verifyIdToken(tokens.id_token);
    const permission = await getPermission(claims.sub, tokens.access_token);

    // Issue #103: records every user who has ever signed in, regardless of
    // their DoneIsBetter-level permission status below, so the super admin
    // sees pending/revoked accounts in the admin UI too, not just approved
    // ones. Never blocks the redirect — a DB hiccup here shouldn't turn a
    // successful SSO login into a failed one. The record itself is reused
    // below to decide the redirect, rather than a second DB round trip.
    let userAccessRecord: SsoUserAccessRecord | null = null;
    if (isMongoConfigured() && claims.email) {
      try {
        const client = await clientPromise;
        const db = client.db();
        userAccessRecord = await upsertUserSeen(db, { ssoUserId: claims.sub, email: claims.email, name: claims.name });
      } catch (err) {
        console.error('[api/oauth/callback] upsertUserSeen failed:', err);
      }
    }

    const returnTo = request.cookies.get('sso_return_to')?.value ?? null;
    const allBrands = Object.keys(await getAllBrandConfigs());
    const destination = resolveLoginDestination(permission?.status, claims.email, userAccessRecord?.orgAccess, allBrands, {
      preferredStartScreen: userAccessRecord?.preferredStartScreen,
      returnTo,
    });

    const response = NextResponse.redirect(new URL(destination, request.url));
    clearOauthCookies(response);

    setSsoSessionCookies(response.cookies, tokens);
    return response;
  } catch (error: any) {
    console.error('[api/oauth/callback] error:', error);
    const response = NextResponse.json({ error: 'Authentication failed' }, { status: 500 });
    clearOauthCookies(response);
    return response;
  }
}
