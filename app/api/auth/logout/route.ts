import { NextRequest, NextResponse } from 'next/server';

function clearAuthCookies(response: NextResponse) {
  const opts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
  };
  response.cookies.set('sso_access_token', '', opts);
  response.cookies.set('sso_id_token', '', opts);
  response.cookies.set('sso_refresh_token', '', opts);
  response.cookies.set('sso_oauth_state', '', opts);
  response.cookies.set('sso_code_verifier', '', opts);
  response.cookies.set('sso_return_to', '', opts);
}

export async function POST(_request: NextRequest) {
  const response = NextResponse.json({ ok: true, redirectTo: '/' });
  clearAuthCookies(response);
  return response;
}

export async function GET(request: NextRequest) {
  const response = NextResponse.redirect(new URL('/', request.url));
  clearAuthCookies(response);
  return response;
}
