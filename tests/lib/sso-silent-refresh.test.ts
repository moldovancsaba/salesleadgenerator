import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { errors as joseErrors } from 'jose';

const verifyIdTokenMock = vi.fn();
const refreshTokensMock = vi.fn();
const getPermissionMock = vi.fn();

vi.mock('@/lib/sso', () => ({
  verifyIdToken: (...args: unknown[]) => verifyIdTokenMock(...args),
  refreshTokens: (...args: unknown[]) => refreshTokensMock(...args),
  getPermission: (...args: unknown[]) => getPermissionMock(...args),
}));

vi.mock('@/lib/mongodb', () => ({
  default: Promise.resolve({ db: () => ({}) }),
  isMongoConfigured: () => false,
  getClientPromise: () => Promise.resolve({ db: () => ({}) }),
}));

vi.mock('@/app/lib/brand', () => ({
  getAllBrandConfigs: async () => ({
    bozsik: { label: 'bozsik', dbCollection: 'bozsik_leads' },
    seyu: { label: 'Seyu', dbCollection: 'seyu_leads' },
  }),
  resolveBrand: async (slug: string) => (slug === 'bozsik' ? 'bozsik' : null),
}));

import {
  resolveSessionFromIdToken,
  clearSessionRefreshCacheForTests,
  SSO_SESSION_COOKIE_MAX_AGE,
} from '@/lib/session';
import { GET as getAuthSession } from '@/app/api/auth/session/route';

describe('Silent SSO refresh across session and API guards (issue 382)', () => {
  beforeEach(() => {
    verifyIdTokenMock.mockReset();
    refreshTokensMock.mockReset();
    getPermissionMock.mockReset();
    clearSessionRefreshCacheForTests();
  });

  it('recovers claims via sso_refresh_token when sso_id_token was dropped after short expires_in', async () => {
    refreshTokensMock.mockResolvedValue({
      access_token: 'fresh-access-1',
      id_token: 'fresh-id-1',
      refresh_token: 'fresh-refresh-1',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    verifyIdTokenMock.mockResolvedValue({
      sub: 'user-bozsik-1',
      email: 'david.bozsik@seyuselfies.com',
      name: 'David Bozsik',
    });

    const claims = await resolveSessionFromIdToken(undefined, 'valid-30d-refresh');
    expect(refreshTokensMock).toHaveBeenCalledTimes(1);
    expect(refreshTokensMock).toHaveBeenCalledWith('valid-30d-refresh');
    expect(verifyIdTokenMock).toHaveBeenCalledWith('fresh-id-1');
    expect(claims).toEqual({
      sub: 'user-bozsik-1',
      email: 'david.bozsik@seyuselfies.com',
      name: 'David Bozsik',
    });
  });

  it('recovers claims via sso_refresh_token when sso_id_token fails with JWTExpired', async () => {
    verifyIdTokenMock
      .mockRejectedValueOnce(new joseErrors.JWTExpired('expired', { exp: 100 }))
      .mockResolvedValueOnce({
        sub: 'user-bozsik-1',
        email: 'david.bozsik@seyuselfies.com',
      });
    refreshTokensMock.mockResolvedValue({
      access_token: 'fresh-access-2',
      id_token: 'fresh-id-2',
      refresh_token: 'fresh-refresh-2',
      token_type: 'Bearer',
      expires_in: 3600,
    });

    const claims = await resolveSessionFromIdToken('expired-id-token', 'valid-refresh-2');
    expect(refreshTokensMock).toHaveBeenCalledTimes(1);
    expect(claims?.email).toBe('david.bozsik@seyuselfies.com');
  });

  it('fails closed without refreshing when sso_id_token is malformed or signature-invalid', async () => {
    verifyIdTokenMock.mockRejectedValueOnce(new joseErrors.JWSSignatureVerificationFailed());

    const claims = await resolveSessionFromIdToken('tampered-id-token', 'valid-refresh-3');
    expect(claims).toBeNull();
    expect(refreshTokensMock).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent refreshes for the same refresh token so rotating tokens are not double-spent', async () => {
    refreshTokensMock.mockResolvedValue({
      access_token: 'fresh-access-shared',
      id_token: 'fresh-id-shared',
      refresh_token: 'rotated-refresh',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    verifyIdTokenMock.mockResolvedValue({
      sub: 'user-shared',
      email: 'david.bozsik@seyuselfies.com',
    });

    const [a, b, c] = await Promise.all([
      resolveSessionFromIdToken(undefined, 'shared-refresh-token'),
      resolveSessionFromIdToken(undefined, 'shared-refresh-token'),
      resolveSessionFromIdToken(undefined, 'shared-refresh-token'),
    ]);

    expect(refreshTokensMock).toHaveBeenCalledTimes(1);
    expect(a?.sub).toBe('user-shared');
    expect(b?.sub).toBe('user-shared');
    expect(c?.sub).toBe('user-shared');
  });

  it('GET /api/auth/session silently refreshes and sets 30-day cookies when only sso_refresh_token remains', async () => {
    refreshTokensMock.mockResolvedValue({
      access_token: 'new-access-cookie',
      id_token: 'new-id-cookie',
      refresh_token: 'new-refresh-cookie',
      token_type: 'Bearer',
      expires_in: 900,
    });
    verifyIdTokenMock.mockResolvedValue({
      sub: 'user-bozsik-1',
      email: 'moldovancsaba@gmail.com',
      name: 'Csaba',
      email_verified: true,
    });
    getPermissionMock.mockResolvedValue({ status: 'approved', role: 'admin' });

    const request = new NextRequest('http://localhost/api/auth/session', {
      headers: {
        cookie: 'sso_refresh_token=surviving-30d-refresh',
      },
    });

    const response = await getAuthSession(request);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.user?.email).toBe('moldovancsaba@gmail.com');

    const setCookies = response.headers.getSetCookie().join('\n');
    expect(setCookies).toContain('sso_id_token=new-id-cookie');
    expect(setCookies).toContain('sso_access_token=new-access-cookie');
    expect(setCookies).toContain('sso_refresh_token=new-refresh-cookie');
    expect(setCookies).toContain(`Max-Age=${SSO_SESSION_COOKIE_MAX_AGE}`);
  });
});
