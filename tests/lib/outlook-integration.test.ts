import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomBytes } from 'crypto';
import {
  OAUTH_PROVIDERS,
  isKnownProvider,
  isOAuthProvider,
  isMailboxProvider,
  buildOAuthAuthorizeUrl,
  buildMicrosoftAuthorizeUrl,
  buildMicrosoftTokenUrl,
  formatOAuthCallbackErrorMessage,
  PROVIDER_LABELS,
} from '../../lib/integration-connections';
import {
  getPublicMicrosoftOAuthStatus,
  resolveMicrosoftOAuthConfig,
  upsertMicrosoftOAuthAppConfig,
  validateMicrosoftOAuthAppInput,
} from '../../app/lib/microsoft-oauth-config';
import { buildRfc2822Message } from '../../lib/gmail-send';
import {
  MICROSOFT_GRAPH_SEND_MAIL_URL,
  buildOutlookExternalId,
  encodeOutlookMimeBase64,
  sendOutlookMimeMessage,
} from '../../lib/outlook-send';
import { encryptCredentials } from '../../lib/integration-crypto';
import {
  isMicrosoftOAuthConfigured,
  resolveMicrosoftRedirectUri,
  getOAuthClientCredentials,
  getValidCredential,
  testConnection,
  disconnectConnection,
} from '../../app/lib/integration-store';
import { pollSingleOutlookConnection } from '../../app/lib/outlook-sync-store';
import { listUserOutlookDrafts, sendUserOutlookDraft } from '../../lib/outlook-drafts';

const originalFetch = global.fetch;
const originalEnv = { ...process.env };

function createInMemoryDb(initial: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = {};
  for (const [k, v] of Object.entries(initial)) {
    store[k] = v.map((item) => ({ ...item }));
  }

  function matchesFilter(doc: any, filter: any): boolean {
    if (!filter || Object.keys(filter).length === 0) return true;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or' && Array.isArray(cond)) {
        if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      if (key === '$and' && Array.isArray(cond)) {
        if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
        continue;
      }
      const val = key.includes('.')
        ? key.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), doc)
        : doc[key];

      if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
        if ('$in' in cond && Array.isArray((cond as any).$in)) {
          const arr = (cond as any).$in;
          if (Array.isArray(val)) {
            if (!val.some((v) => arr.includes(v))) return false;
          } else if (!arr.includes(val)) {
            return false;
          }
          continue;
        }
        if ('$ne' in cond) {
          if (val === (cond as any).$ne) return false;
          continue;
        }
        if ('$gte' in cond || '$lte' in cond) {
          const ts = val instanceof Date ? val.getTime() : new Date(val).getTime();
          if ('$gte' in cond && ts < new Date((cond as any).$gte).getTime()) return false;
          if ('$lte' in cond && ts > new Date((cond as any).$lte).getTime()) return false;
          continue;
        }
      }
      if (Array.isArray(val)) {
        if (!val.includes(cond)) return false;
      } else if (String(val) !== String(cond)) {
        return false;
      }
    }
    return true;
  }

  return {
    store,
    collection(name: string) {
      if (!store[name]) store[name] = [];
      return {
        createIndex: async () => 'idx',
        indexes: async () => [],
        find(filter: any = {}) {
          const results = store[name].filter((d) => matchesFilter(d, filter));
          const cursor = {
            sort: () => cursor,
            limit: (n: number) => ({
              toArray: async () => results.slice(0, n),
              next: async () => results[0] ?? null,
            }),
            toArray: async () => results,
          };
          return cursor;
        },
        findOne: async (filter: any = {}) => store[name].find((d) => matchesFilter(d, filter)) ?? null,
        insertOne: async (doc: any) => {
          if (name === 'activityLog' && doc.externalId) {
            const dup = store[name].find((d) => d.externalId === doc.externalId);
            if (dup) {
              const err: any = new Error('Duplicate externalId');
              err.code = 11000;
              throw err;
            }
          }
          const insertedId = doc._id || `id_${store[name].length + 1}`;
          store[name].push({ ...doc, _id: insertedId });
          return { insertedId };
        },
        updateOne: async (filter: any, update: any, opts?: { upsert?: boolean }) => {
          const idx = store[name].findIndex((d) => matchesFilter(d, filter));
          if (idx >= 0) {
            const next = { ...store[name][idx], ...(update.$set || {}) };
            if (update.$unset) {
              for (const k of Object.keys(update.$unset)) delete next[k];
            }
            store[name][idx] = next;
            return { matchedCount: 1, modifiedCount: 1 };
          }
          if (opts?.upsert) {
            store[name].push({
              ...filter,
              ...(update.$setOnInsert || {}),
              ...(update.$set || {}),
            });
            return { matchedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        },
        updateMany: async (filter: any, update: any) => {
          let count = 0;
          store[name] = store[name].map((d) => {
            if (matchesFilter(d, filter)) {
              count++;
              return { ...d, ...(update.$set || {}) };
            }
            return d;
          });
          return { matchedCount: count, modifiedCount: count };
        },
      };
    },
  } as any;
}

describe('Microsoft 365 / Outlook native mailbox integration (issue 388)', () => {
  beforeEach(() => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    process.env.MICROSOFT_OAUTH_CLIENT_ID = 'ms-client-id-test';
    process.env.MICROSOFT_OAUTH_CLIENT_SECRET = 'ms-client-secret-test';
    delete process.env.MICROSOFT_OAUTH_REDIRECT_URI;
    process.env.APP_URL = 'https://sales.haho.ai';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('registers outlook in OAUTH_PROVIDERS and builds a valid Microsoft Identity Platform v2.0 PKCE authorize URL', () => {
    expect(isKnownProvider('outlook')).toBe(true);
    expect(isOAuthProvider('outlook')).toBe(true);
    expect(isMailboxProvider('outlook')).toBe(true);
    expect(isMailboxProvider('gmail')).toBe(true);
    expect(isMailboxProvider('pipedrive')).toBe(false);
    expect(OAUTH_PROVIDERS).toContain('outlook');
    expect(PROVIDER_LABELS.outlook).toBe('Microsoft Outlook');

    const url = new URL(
      buildOAuthAuthorizeUrl({
        provider: 'outlook',
        clientId: 'ms-client-id-test',
        redirectUri: 'https://sales.haho.ai/api/integrations/oauth/callback',
        state: 'state-123',
        codeChallenge: 'challenge-xyz',
      })
    );
    expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(url.searchParams.get('client_id')).toBe('ms-client-id-test');
    expect(url.searchParams.get('redirect_uri')).toBe('https://sales.haho.ai/api/integrations/oauth/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('response_mode')).toBe('query');
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-xyz');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const scopes = (url.searchParams.get('scope') || '').split(' ');
    expect(scopes).toEqual(
      expect.arrayContaining(['offline_access', 'User.Read', 'Mail.Read', 'Mail.ReadWrite', 'Mail.Send'])
    );
  });

  it('derives MICROSOFT_OAUTH_REDIRECT_URI from APP_URL when omitted and refreshes/verifies tokens with Bearer auth', async () => {
    expect(resolveMicrosoftRedirectUri()).toBe('https://sales.haho.ai/api/integrations/oauth/callback');
    expect(isMicrosoftOAuthConfigured()).toBe(true);
    expect(getOAuthClientCredentials('outlook')).toEqual({
      clientId: 'ms-client-id-test',
      clientSecret: 'ms-client-secret-test',
      redirectUri: 'https://sales.haho.ai/api/integrations/oauth/callback',
    });

    const expiredConn: any = {
      id: 'intconn_ms_1',
      brand: 'seyu',
      tenantId: 'default',
      provider: 'outlook',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({
        accessToken: 'expired-ms-access',
        refreshToken: 'valid-ms-refresh',
      }),
      accessTokenExpiresAt: new Date(Date.now() - 10_000).toISOString(),
      connectedBy: 'rep-1',
      connectedAt: new Date().toISOString(),
      status: 'active',
      updatedAt: new Date().toISOString(),
      userId: 'rep-1',
      userEmail: 'rep@client.onmicrosoft.com',
    };

    const db = createInMemoryDb({ integration_connections: [expiredConn] });
    const seenRequests: Array<{ url: string; headers?: any; body?: string }> = [];

    global.fetch = vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      seenRequests.push({
        url,
        headers: init?.headers,
        body: init?.body ? String(init.body) : undefined,
      });
      if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
        return new Response(
          JSON.stringify({
            access_token: 'fresh-ms-access-token',
            refresh_token: 'rotated-ms-refresh-token',
            expires_in: 3600,
          }),
          { status: 200 }
        );
      }
      if (url.startsWith('https://graph.microsoft.com/v1.0/me')) {
        return new Response(
          JSON.stringify({ id: 'ms-user-1', mail: 'rep@client.onmicrosoft.com' }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    const refreshedToken = await getValidCredential(db, expiredConn);
    expect(refreshedToken).toBe('fresh-ms-access-token');
    expect(seenRequests[0].body).toContain('client_id=ms-client-id-test');
    expect(seenRequests[0].body).toContain('Mail.Send');

    const storedAfterRefresh = db.store.integration_connections[0];
    const verifyOutcome = await testConnection(db, storedAfterRefresh);
    expect(verifyOutcome.status).toBe('active');
    const graphVerifyCall = seenRequests.find((r) => r.url.startsWith('https://graph.microsoft.com/v1.0/me'));
    expect(graphVerifyCall?.headers?.Authorization).toBe('Bearer fresh-ms-access-token');

    await disconnectConnection(db, storedAfterRefresh);
    expect(db.store.integration_connections[0].status).toBe('revoked');
  });

  it('sends Base64-encoded RFC 2822 MIME with threading headers and attachments via Microsoft Graph sendMail', async () => {
    const { messageText, messageId } = buildRfc2822Message({
      from: { name: 'Alex Rep', email: 'alex@client.com' },
      to: { name: 'Partner Lead', email: 'partner@club.org' },
      subject: 'Re: Sponsorship Proposal',
      bodyText: 'Attached is our sponsorship deck.\n\n--\nAlex Rep',
      inReplyTo: '<prior-msg-1@club.org>',
      references: '<prior-msg-1@club.org>',
      attachments: [
        {
          filename: 'deck.pdf',
          mimeType: 'application/pdf',
          content: Buffer.from('%PDF-1.4 sample payload', 'utf8'),
        },
      ],
    });

    let capturedInit: any = null;
    global.fetch = vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      expect(url).toBe(MICROSOFT_GRAPH_SEND_MAIL_URL);
      capturedInit = init;
      // Microsoft Graph sendMail returns 202 Accepted with empty body
      return new Response(null, { status: 202 });
    }) as any;

    const res = await sendOutlookMimeMessage({
      accessToken: 'graph-bearer-token',
      rawMime: messageText,
      rfcMessageId: messageId,
      threadId: 'AAQk-conv-1',
    });

    expect(res.id).toBe(buildOutlookExternalId(messageId));
    expect(res.threadId).toBe('AAQk-conv-1');
    expect(capturedInit.headers.Authorization).toBe('Bearer graph-bearer-token');
    expect(capturedInit.headers['Content-Type']).toBe('text/plain');
    expect(capturedInit.body).toBe(encodeOutlookMimeBase64(messageText));

    const decodedMime = Buffer.from(capturedInit.body, 'base64').toString('utf8');
    expect(decodedMime).toContain('In-Reply-To: <prior-msg-1@club.org>');
    expect(decodedMime).toContain('References: <prior-msg-1@club.org>');
    expect(decodedMime).toContain('filename="deck.pdf"');
  });

  it('syncs inbound Outlook messages into activityLog, skips drafts/internal mail, deduplicates, and triggers stop-on-reply', async () => {
    const conn: any = {
      id: 'intconn_ms_sync',
      brand: 'seyu',
      tenantId: 'default',
      provider: 'outlook',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({
        accessToken: 'valid-graph-token',
        refreshToken: 'valid-refresh',
      }),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      connectedBy: 'rep-1',
      connectedAt: new Date().toISOString(),
      status: 'active',
      updatedAt: new Date().toISOString(),
      userId: 'rep-1',
      userEmail: 'rep@clientcorp.com',
    };

    const leadDoc = {
      _id: '507f1f77bcf86cd799439011',
      tenantId: 'default',
      entity_name: 'FC Example',
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      contactEmails: ['commercial@fcexample.org'],
      contacts: [{ name: 'Maria Director', email: 'commercial@fcexample.org', isDecisionMaker: true }],
      activeCadence: {
        cadenceId: 'cad_1',
        currentStepIndex: 1,
        enrolledAt: '2026-12-10T10:00:00.000Z',
        stepDueAt: '2026-12-20T10:00:00.000Z',
      },
    };

    const db = createInMemoryDb({
      seyu_leads: [leadDoc],
      activityLog: [],
      gmailSyncCursors: [],
    });

    global.fetch = vi.fn(async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      expect(url).toContain('https://graph.microsoft.com/v1.0/me/messages');
      expect(url).toContain('%24orderby=receivedDateTime+asc');
      return new Response(
        JSON.stringify({
          value: [
            {
              id: 'msg-draft-1',
              isDraft: true,
              receivedDateTime: '2026-12-18T10:00:00Z',
              subject: 'Unsent draft',
              from: { emailAddress: { address: 'rep@clientcorp.com' } },
              toRecipients: [{ emailAddress: { address: 'commercial@fcexample.org' } }],
            },
            {
              id: 'msg-inbound-1',
              isDraft: false,
              isRead: false,
              conversationId: 'conv-fc-1',
              internetMessageId: '<reply-99@fcexample.org>',
              receivedDateTime: '2026-12-18T11:00:00Z',
              subject: 'Re: Fan Engagement Partnership',
              body: {
                contentType: 'html',
                content: '<p>Hi! Yes, let us schedule a call next Tuesday.</p>',
              },
              from: { emailAddress: { name: 'Maria Director', address: 'commercial@fcexample.org' } },
              toRecipients: [{ emailAddress: { address: 'rep@clientcorp.com' } }],
              ccRecipients: [],
              hasAttachments: false,
            },
          ],
        }),
        { status: 200 }
      );
    }) as any;

    const brandConfig: any = {
      key: 'seyu',
      label: 'Seyu',
      dbCollection: 'seyu_leads',
    };
    const knownEmails = new Set(['commercial@fcexample.org']);

    const firstPoll = await pollSingleOutlookConnection(
      db,
      conn,
      'seyu',
      'default',
      brandConfig,
      knownEmails
    );
    expect(firstPoll.ingested).toBe(1);
    expect(firstPoll.skipped).toBe(1);
    expect(db.store.activityLog).toHaveLength(1);
    expect(db.store.activityLog[0]).toMatchObject({
      brand: 'seyu',
      leadId: '507f1f77bcf86cd799439011',
      type: 'email-inbound',
      direction: 'inbound',
      source: 'outlook-sync',
      externalId: 'outlook:reply-99@fcexample.org',
      threadId: 'conv-fc-1',
      gmailUnread: true,
      isCrmMatched: true,
    });
    expect(db.store.activityLog[0].bodyExcerpt).toContain('let us schedule a call next Tuesday');

    // Second poll against same message deduplicates cleanly
    const secondPoll = await pollSingleOutlookConnection(
      db,
      conn,
      'seyu',
      'default',
      brandConfig,
      knownEmails
    );
    expect(secondPoll.ingested).toBe(0);
    expect(db.store.activityLog).toHaveLength(1);
  });

  it('Outlook history mode searches by lead participant, ingests old mail and leaves the cursor alone (issue 395)', async () => {
    const conn: any = {
      id: 'intconn_ms_hist',
      brand: 'seyu',
      tenantId: 'default',
      provider: 'outlook',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({ accessToken: 'valid-graph-token', refreshToken: 'r' }),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      connectedBy: 'rep-1',
      connectedAt: new Date().toISOString(),
      status: 'active',
      updatedAt: new Date().toISOString(),
      userId: 'rep-1',
      userEmail: 'rep@clientcorp.com',
    };
    const db = createInMemoryDb({ seyu_leads: [], activityLog: [], gmailSyncCursors: [] });
    let seenUrl = '';
    global.fetch = vi.fn(async (input: any) => {
      seenUrl = typeof input === 'string' ? input : input.url;
      return new Response(
        JSON.stringify({
          value: [
            {
              id: 'msg-old-1',
              isDraft: false,
              conversationId: 'conv-old',
              internetMessageId: '<old-9@fcexample.org>',
              receivedDateTime: '2025-02-01T10:00:00Z',
              subject: 'Earlier talks',
              body: { contentType: 'text', content: 'From last year' },
              from: { emailAddress: { address: 'commercial@fcexample.org' } },
              toRecipients: [{ emailAddress: { address: 'rep@clientcorp.com' } }],
              hasAttachments: false,
            },
          ],
        }),
        { status: 200 }
      );
    }) as any;

    const known = new Set(['commercial@fcexample.org']);
    const res = await pollSingleOutlookConnection(
      db,
      conn,
      'seyu',
      'default',
      { key: 'seyu', label: 'Seyu', dbCollection: 'seyu_leads' } as any,
      known,
      { historyAddresses: ['commercial@fcexample.org'] }
    );
    expect(res.ingested).toBe(1);
    const parsed = new URL(seenUrl);
    expect(parsed.searchParams.get('$search')).toBe('"participants:commercial@fcexample.org"');
    expect(parsed.searchParams.get('$filter')).toBeNull();
    expect(parsed.searchParams.get('$orderby')).toBeNull();
    expect(db.store.activityLog).toHaveLength(1);
    expect(db.store.gmailSyncCursors).toHaveLength(0);
  });

  it('lists Outlook Drafts matched to CRM leads and sends + deletes the draft idempotently', async () => {
    const conn: any = {
      id: 'intconn_ms_drafts',
      brand: 'seyu',
      tenantId: 'default',
      provider: 'outlook',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({
        accessToken: 'valid-graph-token',
        refreshToken: 'valid-refresh',
      }),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      connectedBy: 'rep-1',
      connectedAt: new Date().toISOString(),
      status: 'active',
      updatedAt: new Date().toISOString(),
      userId: 'rep-1',
      userEmail: 'rep@clientcorp.com',
      signatureText: 'Best regards,\nRep',
    };

    const db = createInMemoryDb({
      integration_connections: [conn],
      seyu_leads: [
        {
          _id: 'lead_fc_1',
          tenantId: 'default',
          entity_name: 'FC Draft Match',
          contactEmails: ['ceo@fcdraft.org'],
          contacts: [{ name: 'John CEO', email: 'ceo@fcdraft.org' }],
        },
      ],
      gmail_draft_dispatches: [],
      activityLog: [],
      outreach_logs: [],
    });

    const calledEndpoints: Array<{ method: string; url: string }> = [];
    global.fetch = vi.fn(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      calledEndpoints.push({ method, url });

      if (method === 'GET' && url.includes('/mailFolders/drafts/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'outlook-draft-42',
                conversationId: 'conv-42',
                internetMessageId: '<draft-42@clientcorp.com>',
                subject: 'Follow-up after demo',
                bodyPreview: 'Great speaking with you today',
                body: { contentType: 'text', content: 'Great speaking with you today.' },
                from: { emailAddress: { address: 'rep@clientcorp.com' } },
                toRecipients: [{ emailAddress: { address: 'ceo@fcdraft.org' } }],
                ccRecipients: [],
                lastModifiedDateTime: '2026-12-18T12:00:00Z',
                isDraft: true,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (method === 'POST' && url === MICROSOFT_GRAPH_SEND_MAIL_URL) {
        return new Response(null, { status: 202 });
      }
      if (method === 'DELETE' && url.includes('/messages/outlook-draft-42')) {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${method} ${url}`);
    }) as any;

    const listed = await listUserOutlookDrafts(db, 'seyu', 'default', {
      userId: 'rep-1',
      userEmail: 'rep@clientcorp.com',
    });
    expect(listed.connected).toBe(true);
    expect(listed.drafts).toHaveLength(1);
    expect(listed.drafts[0]).toMatchObject({
      draftId: 'outlook-draft-42',
      connectionId: 'intconn_ms_drafts',
      sourceProvider: 'outlook',
      isCrmLead: true,
      matchedLeadName: 'FC Draft Match',
    });

    const sent = await sendUserOutlookDraft(
      db,
      'seyu',
      'default',
      {
        draftId: 'outlook-draft-42',
        connectionId: 'intconn_ms_drafts',
        to: ['ceo@fcdraft.org'],
        subject: 'Follow-up after demo',
        body: 'Great speaking with you today — sending the summary.',
        includeSignature: true,
      },
      { userId: 'rep-1', userEmail: 'rep@clientcorp.com', userName: 'Rep' }
    );
    expect(sent.ok).toBe(true);
    expect(sent.provider).toBe('outlook');
    expect(calledEndpoints.some((c) => c.method === 'POST' && c.url === MICROSOFT_GRAPH_SEND_MAIL_URL)).toBe(true);
    expect(calledEndpoints.some((c) => c.method === 'DELETE' && c.url.includes('/messages/outlook-draft-42'))).toBe(true);
    expect(db.store.activityLog).toHaveLength(1);
    expect(db.store.outreach_logs[0].source).toBe('outlook');
    expect(db.store.outreach_logs[0].body).toContain('Best regards,');

    // Replaying sendUserOutlookDraft for the same draft is an idempotent no-op
    const countBeforeReplay = calledEndpoints.length;
    const replay = await sendUserOutlookDraft(
      db,
      'seyu',
      'default',
      {
        draftId: 'outlook-draft-42',
        connectionId: 'intconn_ms_drafts',
        to: ['ceo@fcdraft.org'],
        subject: 'Follow-up after demo',
        body: 'Great speaking with you today — sending the summary.',
      },
      { userId: 'rep-1', userEmail: 'rep@clientcorp.com' }
    );
    expect(replay.ok).toBe(true);
    expect(calledEndpoints.length).toBe(countBeforeReplay);
  });

  it('dispatches 1:1 outreach email via Microsoft Graph MIME sendMail when the rep has an active Outlook connection', async () => {
    const { dispatchOutreachEmail } = await import('../../lib/outreach-send');
    const integrationStore = await import('../../app/lib/integration-store');

    const db = createInMemoryDb({
      activityLog: [],
      outreach_logs: [],
      documents: [],
    });

    vi.spyOn(integrationStore, 'getUserConnection').mockImplementation(async (_db, _uid, provider) => {
      if (provider === 'outlook') {
        return {
          id: 'conn-outlook-1',
          provider: 'outlook',
          status: 'active',
          isDefault: true,
          userEmail: 'alex@clientcorp.onmicrosoft.com',
          signatureText: 'Alex Outlook\nCommercial Director',
        } as any;
      }
      return null;
    });
    vi.spyOn(integrationStore, 'getValidCredential').mockResolvedValue('outlook-bearer-123');

    let capturedGraphUrl = '';
    let capturedGraphMimeB64 = '';
    global.fetch = vi.fn(async (input: any, init?: any) => {
      capturedGraphUrl = typeof input === 'string' ? input : input.url;
      capturedGraphMimeB64 = String(init?.body || '');
      return new Response(null, { status: 202 });
    }) as any;

    const result = await dispatchOutreachEmail(
      db,
      {
        _id: 'lead-ms-1',
        entity_name: 'Club Horizon',
        contacts: [{ name: 'Elena Novak', email: 'elena@clubhorizon.org', isDecisionMaker: true }],
      } as any,
      {
        id: 'tpl-ms',
        name: 'Intro',
        channel: 'email',
        industry: '',
        subject: 'Partnership opportunity',
        body: 'Hi Elena,\n\nWould love to connect this week.',
        variables: [],
      },
      { brand: 'seyu', tenantId: 'default' },
      {
        kind: 'manual',
        idempotencyKey: 'idem-ms-1',
        senderUserId: 'rep-ms-1',
        senderEmail: 'alex@clientcorp.onmicrosoft.com',
        includeSignature: true,
      }
    );

    expect(result.sent).toBe(true);
    expect(capturedGraphUrl).toBe(MICROSOFT_GRAPH_SEND_MAIL_URL);
    const decoded = Buffer.from(capturedGraphMimeB64, 'base64').toString('utf8');
    expect(decoded).toContain('From: alex@clientcorp.onmicrosoft.com');
    expect(decoded).toContain('To: "Elena Novak" <elena@clubhorizon.org>');
    expect(decoded).toContain('Commercial Director');
    expect(db.store.outreach_logs[0].source).toBe('outlook');
    expect(db.store.activityLog[0].externalId).toMatch(/^outlook:/);
  });

  it('validates Microsoft OAuth inputs, rejects Azure Secret ID UUIDs, supports single-tenant authority URLs, and resolves encrypted DB config when env vars are unset (issue 393)', async () => {
    delete process.env.MICROSOFT_OAUTH_CLIENT_ID;
    delete process.env.MICROSOFT_OAUTH_CLIENT_SECRET;
    delete process.env.MICROSOFT_OAUTH_REDIRECT_URI;
    delete process.env.MICROSOFT_OAUTH_TENANT_ID;
    delete process.env.APP_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;

    expect(resolveMicrosoftRedirectUri()).toBe('https://sales.haho.ai/api/integrations/oauth/callback');

    const badSecretCheck = validateMicrosoftOAuthAppInput({
      clientId: '11111111-2222-3333-4444-555555555555',
      clientSecret: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      requireSecret: true,
      authorityTenant: 'common',
    });
    expect(badSecretCheck.ok).toBe(false);
    if (!badSecretCheck.ok) {
      expect(badSecretCheck.error).toContain('Secret ID');
    }

    const tenantUuid = '99999999-8888-7777-6666-555555555555';
    const goodCheck = validateMicrosoftOAuthAppInput({
      clientId: '11111111-2222-3333-4444-555555555555',
      clientSecret: '8Q~realClientSecretValueFromEntraPortal99',
      requireSecret: true,
      authorityTenant: tenantUuid,
    });
    expect(goodCheck.ok).toBe(true);

    expect(buildMicrosoftAuthorizeUrl(tenantUuid)).toBe(
      `https://login.microsoftonline.com/${tenantUuid}/oauth2/v2.0/authorize`
    );
    expect(buildMicrosoftTokenUrl(tenantUuid)).toBe(
      `https://login.microsoftonline.com/${tenantUuid}/oauth2/v2.0/token`
    );

    const authUrl = new URL(
      buildOAuthAuthorizeUrl({
        provider: 'outlook',
        clientId: '11111111-2222-3333-4444-555555555555',
        redirectUri: 'https://sales.haho.ai/api/integrations/oauth/callback',
        state: 'st-single',
        codeChallenge: 'ch-single',
        authorityTenant: tenantUuid,
      })
    );
    expect(authUrl.origin + authUrl.pathname).toBe(
      `https://login.microsoftonline.com/${tenantUuid}/oauth2/v2.0/authorize`
    );

    const db = createInMemoryDb();
    await upsertMicrosoftOAuthAppConfig(db, {
      scope: 'platform',
      clientId: '11111111-2222-3333-4444-555555555555',
      clientSecret: '8Q~platformSecretValue1234567890',
      authorityTenant: 'common',
      updatedBy: 'super-1',
    });
    await upsertMicrosoftOAuthAppConfig(db, {
      scope: 'brand',
      brand: 'seyu',
      clientId: '22222222-3333-4444-5555-666666666666',
      clientSecret: '8Q~seyuTenantSecretValue1234567890',
      authorityTenant: tenantUuid,
      updatedBy: 'brand-admin-1',
    });

    const seyuCfg = await resolveMicrosoftOAuthConfig(db, { brand: 'seyu' });
    expect(seyuCfg.configured).toBe(true);
    expect(seyuCfg.source).toBe('brand_db');
    expect(seyuCfg.clientId).toBe('22222222-3333-4444-5555-666666666666');
    expect(seyuCfg.authorityTenant).toBe(tenantUuid);

    const otherBrandCfg = await resolveMicrosoftOAuthConfig(db, { brand: 'sport-listing' });
    expect(otherBrandCfg.configured).toBe(true);
    expect(otherBrandCfg.source).toBe('platform_db');
    expect(otherBrandCfg.clientId).toBe('11111111-2222-3333-4444-555555555555');
    expect(otherBrandCfg.authorityTenant).toBe('common');

    const publicStatus = await getPublicMicrosoftOAuthStatus(db, { brand: 'seyu' });
    expect(publicStatus).not.toHaveProperty('clientSecret');
    expect(publicStatus).not.toHaveProperty('encryptedSecret');
    expect(publicStatus.hasStoredSecret).toBe(true);

    const expiredSingleTenantConn: any = {
      id: 'intconn_ms_single_1',
      brand: 'seyu',
      oauthBrand: 'seyu',
      oauthAuthorityTenant: tenantUuid,
      tenantId: 'default',
      provider: 'outlook',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({
        accessToken: 'expired-single-access',
        refreshToken: 'valid-single-refresh',
      }),
      accessTokenExpiresAt: new Date(Date.now() - 5_000).toISOString(),
      connectedBy: 'rep-single',
      connectedAt: new Date().toISOString(),
      status: 'active',
      updatedAt: new Date().toISOString(),
    };
    db.store.integration_connections = [expiredSingleTenantConn];

    let refreshedAgainstUrl = '';
    let refreshedBody = '';
    global.fetch = vi.fn(async (input: any, init?: any) => {
      refreshedAgainstUrl = typeof input === 'string' ? input : input.url;
      refreshedBody = String(init?.body || '');
      return new Response(
        JSON.stringify({
          access_token: 'fresh-single-tenant-token',
          refresh_token: 'rotated-single-tenant-refresh',
          expires_in: 3600,
        }),
        { status: 200 }
      );
    }) as any;

    const freshBearer = await getValidCredential(db, expiredSingleTenantConn);
    expect(freshBearer).toBe('fresh-single-tenant-token');
    expect(refreshedAgainstUrl).toBe(`https://login.microsoftonline.com/${tenantUuid}/oauth2/v2.0/token`);
    expect(refreshedBody).toContain('client_id=22222222-3333-4444-5555-666666666666');

    expect(formatOAuthCallbackErrorMessage('token_exchange_AADSTS7000215_Invalid_client_secret', 'outlook')).toContain(
      'AADSTS7000215'
    );
    expect(formatOAuthCallbackErrorMessage('access_denied_AADSTS50194', 'outlook')).toContain('AADSTS50194');
    expect(formatOAuthCallbackErrorMessage('duplicate_connection', 'outlook')).toContain('Microsoft Outlook');
  });
});
