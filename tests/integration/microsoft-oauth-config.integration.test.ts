import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { randomBytes } from 'crypto';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.SSO_SUPER_ADMIN_EMAILS = 'super@haho.ai';
process.env.APP_URL = 'https://sales.haho.ai';

const verifyIdTokenMock = vi.fn();
vi.mock('@/lib/sso', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sso')>();
  return {
    ...actual,
    verifyIdToken: (...args: any[]) => verifyIdTokenMock(...args),
  };
});

const originalFetch = global.fetch;
let mongod: MongoMemoryServer;
let oauthConfigGET: typeof import('../../app/api/integrations/outlook/oauth-config/route').GET;
let oauthConfigPOST: typeof import('../../app/api/integrations/outlook/oauth-config/route').POST;
let oauthConfigDELETE: typeof import('../../app/api/integrations/outlook/oauth-config/route').DELETE;
let userIntegrationsGET: typeof import('../../app/api/user/integrations/route').GET;
let connectionsGET: typeof import('../../app/api/integrations/connections/route').GET;
let connectGET: typeof import('../../app/api/integrations/[provider]/connect/route').GET;
let callbackGET: typeof import('../../app/api/integrations/oauth/callback/route').GET;

beforeAll(async () => {
  mongod = await startTestMongo();
  const cfgMod = await import('../../app/api/integrations/outlook/oauth-config/route');
  oauthConfigGET = cfgMod.GET;
  oauthConfigPOST = cfgMod.POST;
  oauthConfigDELETE = cfgMod.DELETE;
  userIntegrationsGET = (await import('../../app/api/user/integrations/route')).GET;
  connectionsGET = (await import('../../app/api/integrations/connections/route')).GET;
  connectGET = (await import('../../app/api/integrations/[provider]/connect/route')).GET;
  callbackGET = (await import('../../app/api/integrations/oauth/callback/route')).GET;
}, 60_000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

async function getDb() {
  const { getClientPromise } = await import('@/lib/mongodb');
  return (await getClientPromise()).db();
}

beforeEach(async () => {
  delete process.env.MICROSOFT_OAUTH_CLIENT_ID;
  delete process.env.MICROSOFT_OAUTH_CLIENT_SECRET;
  delete process.env.MICROSOFT_OAUTH_REDIRECT_URI;
  delete process.env.MICROSOFT_OAUTH_TENANT_ID;
  verifyIdTokenMock.mockReset();
  verifyIdTokenMock.mockResolvedValue(null);
  const db = await getDb();
  await db.collection('integration_oauth_apps').deleteMany({});
  await db.collection('integration_connections').deleteMany({});
  await db.collection('integration_oauth_states').deleteMany({});
  await db.collection('sso_user_access').deleteMany({});
});

afterEach(() => {
  global.fetch = originalFetch;
});

function sessionReq(path: string, init?: ConstructorParameters<typeof NextRequest>[1]) {
  const headers = new Headers(init?.headers);
  if (!headers.has('cookie')) {
    headers.set('cookie', 'sso_id_token=fake-test-jwt');
  }
  return new NextRequest(`https://sales.haho.ai${path}`, { ...init, headers });
}

describe('Encrypted in-app Microsoft OAuth app configuration & single-tenant PKCE flow (issue 393)', () => {
  it('enforces authorization boundaries: rejects unauthenticated (401), ordinary reps (403), and cross-workspace brand admins (403)', async () => {
    const unauthRes = await oauthConfigGET(new NextRequest('https://sales.haho.ai/api/integrations/outlook/oauth-config?brand=seyu'));
    expect(unauthRes.status).toBe(401);

    const db = await getDb();
    await db.collection('sso_user_access').insertMany([
      {
        ssoUserId: 'rep-ordinary',
        email: 'rep@seyu.com',
        orgAccess: { seyu: 'user' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        ssoUserId: 'admin-seyu',
        email: 'admin@seyu.com',
        orgAccess: { seyu: 'admin' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    // Ordinary rep cannot read or save workspace OAuth app config
    verifyIdTokenMock.mockResolvedValue({ sub: 'rep-ordinary', email: 'rep@seyu.com' });
    const repPost = await oauthConfigPOST(
      sessionReq('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'brand',
          brand: 'seyu',
          clientId: '11111111-2222-3333-4444-555555555555',
          clientSecret: '8Q~validSecretValue123456',
          authorityTenant: 'common',
        }),
      })
    );
    expect(repPost.status).toBe(403);

    // Workspace admin for seyu cannot modify sport-listing or platform-wide config
    verifyIdTokenMock.mockResolvedValue({ sub: 'admin-seyu', email: 'admin@seyu.com' });
    const otherBrandPost = await oauthConfigPOST(
      sessionReq('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'brand',
          brand: 'sport-listing',
          clientId: '11111111-2222-3333-4444-555555555555',
          clientSecret: '8Q~validSecretValue123456',
          authorityTenant: 'common',
        }),
      })
    );
    expect(otherBrandPost.status).toBe(403);

    const platformPost = await oauthConfigPOST(
      sessionReq('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'platform',
          clientId: '11111111-2222-3333-4444-555555555555',
          clientSecret: '8Q~validSecretValue123456',
          authorityTenant: 'common',
        }),
      })
    );
    expect(platformPost.status).toBe(403);
  });

  it('allows workspace admin to configure single-tenant Entra OAuth encrypted in DB (without env vars), blocks Secret ID UUID mistakes, never leaks secrets, and completes PKCE connect + callback', async () => {
    const db = await getDb();
    const tenantGuid = '77777777-6666-5555-4444-333333333333';
    const clientGuid = '22222222-3333-4444-5555-666666666666';

    await db.collection('sso_user_access').insertMany([
      {
        ssoUserId: 'admin-seyu',
        email: 'admin@seyu.com',
        orgAccess: { seyu: 'admin' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        ssoUserId: 'rep-seyu',
        email: 'rep@client-m365.com',
        orgAccess: { seyu: 'user', 'sport-listing': 'user' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    verifyIdTokenMock.mockResolvedValue({ sub: 'admin-seyu', email: 'admin@seyu.com' });

    // 1. Rejects Azure Secret ID UUID pasted into clientSecret before making network calls
    const badSecretRes = await oauthConfigPOST(
      sessionReq('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'brand',
          brand: 'seyu',
          clientId: clientGuid,
          clientSecret: '99999999-aaaa-bbbb-cccc-dddddddddddd',
          authorityTenant: tenantGuid,
        }),
      })
    );
    expect(badSecretRes.status).toBe(400);
    const badBody = await badSecretRes.json();
    expect(badBody.error).toContain('Secret ID');

    // 2. Verifies OpenID metadata against login.microsoftonline.com/<tenantGuid> and stores encrypted secret
    global.fetch = vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === `https://login.microsoftonline.com/${tenantGuid}/v2.0/.well-known/openid-configuration`) {
        return new Response(
          JSON.stringify({
            authorization_endpoint: `https://login.microsoftonline.com/${tenantGuid}/oauth2/v2.0/authorize`,
            token_endpoint: `https://login.microsoftonline.com/${tenantGuid}/oauth2/v2.0/token`,
          }),
          { status: 200 }
        );
      }
      if (url === `https://login.microsoftonline.com/${tenantGuid}/oauth2/v2.0/token`) {
        const bodyText = String(init?.body || '');
        expect(bodyText).toContain(`client_id=${clientGuid}`);
        expect(bodyText).toContain('client_secret=8Q%7ErealEntraClientSecretValue98765');
        return new Response(
          JSON.stringify({
            access_token: 'single-tenant-access-token',
            refresh_token: 'single-tenant-refresh-token',
            expires_in: 3600,
          }),
          { status: 200 }
        );
      }
      if (url.startsWith('https://graph.microsoft.com/v1.0/me/messages')) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      if (url.startsWith('https://graph.microsoft.com/v1.0/me')) {
        return new Response(
          JSON.stringify({
            id: 'entra-user-1',
            displayName: 'M365 Rep',
            mail: 'rep@client-m365.com',
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as any;

    const saveRes = await oauthConfigPOST(
      sessionReq('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'brand',
          brand: 'seyu',
          clientId: clientGuid,
          clientSecret: '8Q~realEntraClientSecretValue98765',
          authorityTenant: tenantGuid,
        }),
      })
    );
    expect(saveRes.status).toBe(200);
    const saveJson = await saveRes.json();
    expect(saveJson.ok).toBe(true);
    expect(saveJson.microsoftOAuth.configured).toBe(true);
    expect(saveJson.microsoftOAuth.source).toBe('brand_db');
    expect(saveJson.microsoftOAuth.authorityTenant).toBe(tenantGuid);
    expect(JSON.stringify(saveJson)).not.toContain('8Q~realEntraClientSecretValue98765');

    // Verify stored MongoDB document is encrypted (not plaintext)
    const rawStored = await db.collection('integration_oauth_apps').findOne({
      provider: 'outlook',
      scope: 'brand',
      brand: 'seyu',
    });
    expect(rawStored).toBeTruthy();
    expect(JSON.stringify(rawStored)).not.toContain('8Q~realEntraClientSecretValue98765');

    // 3. Ordinary rep in seyu sees configured.microsoft === true (no secret leaked), while sport-listing remains false
    verifyIdTokenMock.mockResolvedValue({ sub: 'rep-seyu', email: 'rep@client-m365.com' });
    const userIntegSeyu = await (await userIntegrationsGET(sessionReq('/api/user/integrations?brand=seyu'))).json();
    expect(userIntegSeyu.configured.microsoft).toBe(true);
    expect(userIntegSeyu.microsoftOAuth.canManageBrand).toBe(false);
    expect(JSON.stringify(userIntegSeyu)).not.toContain('8Q~realEntraClientSecretValue98765');

    const connSeyu = await (await connectionsGET(sessionReq('/api/integrations/connections?brand=seyu'))).json();
    expect(connSeyu.configured.microsoft).toBe(true);

    const userIntegSport = await (
      await userIntegrationsGET(sessionReq('/api/user/integrations?brand=sport-listing'))
    ).json();
    expect(userIntegSport.configured.microsoft).toBe(false);

    // 4. Rep connects Outlook mailbox on seyu using single-tenant authority URL with zero env vars
    const connectRes = await connectGET(
      sessionReq('/api/integrations/outlook/connect?brand=seyu&scopeType=user&returnUrl=/inbox/seyu'),
      { params: Promise.resolve({ provider: 'outlook' }) }
    );
    expect(connectRes.status).toBeGreaterThanOrEqual(300);
    expect(connectRes.headers.get('location')).toContain(
      `https://login.microsoftonline.com/${tenantGuid}/oauth2/v2.0/authorize`
    );

    const stateCookie = connectRes.cookies.get('integ_oauth_state')?.value;
    const verifierCookie = connectRes.cookies.get('integ_oauth_verifier')?.value;
    const parsedState = JSON.parse(decodeURIComponent(stateCookie!));

    const callbackRes = await callbackGET(
      sessionReq(
        `/api/integrations/oauth/callback?code=entra-code-123&state=${encodeURIComponent(parsedState.state)}`,
        {
          headers: {
            cookie: `sso_id_token=fake-test-jwt; integ_oauth_state=${stateCookie}; integ_oauth_verifier=${verifierCookie}`,
          },
        }
      )
    );
    expect(callbackRes.status).toBeGreaterThanOrEqual(300);
    expect(callbackRes.headers.get('location')).toContain('connected=outlook');

    const savedConn = await db.collection('integration_connections').findOne({
      provider: 'outlook',
      userId: 'rep-seyu',
    });
    expect(savedConn).toBeTruthy();
    expect(savedConn!.oauthAuthorityTenant).toBe(tenantGuid);
    expect(savedConn!.oauthBrand).toBe('seyu');
    expect(savedConn!.userEmail).toBe('rep@client-m365.com');

    // 5. Workspace admin can remove the custom override cleanly
    verifyIdTokenMock.mockResolvedValue({ sub: 'admin-seyu', email: 'admin@seyu.com' });
    const delRes = await oauthConfigDELETE(
      sessionReq('/api/integrations/outlook/oauth-config?scope=brand&brand=seyu', { method: 'DELETE' })
    );
    expect(delRes.status).toBe(200);
    const delJson = await delRes.json();
    expect(delJson.deleted).toBe(true);
    expect(delJson.microsoftOAuth.configured).toBe(false);
  });
});
