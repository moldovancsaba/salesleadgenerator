import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomBytes } from 'crypto';

// Setup required encryption key before importing integration-store
process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://example.com/callback';

import { pollSingleGmailConnection, pollGmailForBrand, pollUserGmail, orderBrandsForGmailSync } from '../../app/lib/gmail-sync-store';
import { encryptCredentials } from '../../lib/integration-crypto';
import type { IntegrationConnection } from '../../lib/integration-connections';

describe('Gmail Sync Store (Issue 216 & 249)', () => {
  let mockDb: any;
  let activityLogs: any[];
  let cursors: any[];
  let leads: any[];
  let connections: any[];

  beforeEach(() => {
    activityLogs = [];
    cursors = [];
    leads = [];
    connections = [];

    mockDb = {
      collection: (name: string) => {
        if (name === 'gmailSyncCursors') {
          return {
            createIndex: vi.fn().mockResolvedValue('idx_cursors'),
            findOne: vi.fn().mockImplementation((q: any) => {
              return Promise.resolve(cursors.find((c) => c.connectionId === q.connectionId && c.brand === q.brand) || null);
            }),
            updateOne: vi.fn().mockImplementation((q: any, update: any) => {
              const existing = cursors.find((c) => c.connectionId === q.connectionId && c.brand === q.brand);
              if (existing) {
                Object.assign(existing, update.$set);
              } else {
                cursors.push({ ...q, ...update.$set });
              }
              return Promise.resolve({ acknowledged: true });
            }),
          };
        }
        if (name === 'activityLog') {
          return {
            createIndex: vi.fn().mockResolvedValue('idx_activity'),
            findOne: vi.fn().mockImplementation((q: any) => {
              if (q.externalId) {
                return Promise.resolve(activityLogs.find((a) => a.externalId === q.externalId) || null);
              }
              if (q.fallbackHash) {
                return Promise.resolve(activityLogs.find((a) => a.fallbackHash === q.fallbackHash) || null);
              }
              return Promise.resolve(null);
            }),
            insertOne: vi.fn().mockImplementation((doc: any) => {
              activityLogs.push(doc);
              return Promise.resolve({ insertedId: `act-${activityLogs.length}` });
            }),
          };
        }
        if (name === 'integration_connections') {
          return {
            find: vi.fn().mockImplementation((q: any) => ({
              toArray: vi.fn().mockResolvedValue(
                connections.filter((c) => {
                  if (q.provider && c.provider !== q.provider) return false;
                  if (q.status && c.status !== q.status) return false;
                  if (q.brand && c.brand !== q.brand) return false;
                  return true;
                })
              ),
            })),
            findOne: vi.fn().mockImplementation((q: any) => {
              return Promise.resolve(
                connections.find((c) => {
                  if (q.brand && c.brand !== q.brand) return false;
                  if (q.provider && c.provider !== q.provider) return false;
                  if (q.userId && c.userId !== q.userId) return false;
                  return true;
                }) || null
              );
            }),
          };
        }
        if (name === 'leads' || name === 'leads_cogmap') {
          return {
            createIndex: vi.fn().mockResolvedValue('ok'),
            find: vi.fn().mockImplementation((q: any) => ({
              limit: vi.fn().mockReturnThis(),
              sort: vi.fn().mockReturnThis(),
              toArray: vi.fn().mockImplementation(() => {
                if (q?.contactEmails) {
                  return Promise.resolve(
                    leads
                      .filter((l) => (l.contactEmails || []).includes(q.contactEmails))
                      .map((l) => ({ _id: l._id }))
                  );
                }
                return Promise.resolve(leads.map((l) => ({ contactEmails: l.contactEmails })));
              }),
            })),
            findOne: vi.fn().mockImplementation((q: any) => {
              return Promise.resolve(leads.find((l) => l._id.toString() === q._id?.toString()) || null);
            }),
            updateOne: vi.fn().mockImplementation((q: any, update: any) => {
              const lead = leads.find((l) => l._id.toString() === q._id?.toString());
              if (lead && update.$set) {
                Object.assign(lead, update.$set);
              }
              return Promise.resolve({ modifiedCount: 1 });
            }),
          };
        }
        return {
          createIndex: vi.fn().mockResolvedValue('ok'),
          findOne: vi.fn().mockResolvedValue(null),
          find: vi.fn().mockReturnValue({
            limit: vi.fn().mockReturnThis(),
            sort: vi.fn().mockReturnThis(),
            toArray: vi.fn().mockResolvedValue([]),
          }),
          updateOne: vi.fn().mockResolvedValue({ acknowledged: true }),
        };
      },
    };
  });

  const sampleConnection: IntegrationConnection = {
    id: 'conn-user-1',
    brand: 'cogmap',
    tenantId: 'default',
    provider: 'gmail',
    authMethod: 'oauth2',
    encryptedCredentials: encryptCredentials({ accessToken: 'valid-token', refreshToken: 'refresh-token' }),
    userId: 'user-sso-1',
    userEmail: 'rep.jane@example.com',
    status: 'active',
    connectedBy: 'user-sso-1',
    connectedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };

  const sampleBrandConfig = {
    brand: 'cogmap',
    dbCollection: 'leads_cogmap',
    label: 'CogMap',
    leadModel: 'b2b',
    fromEmail: 'sales@cogmap.com',
    allowedSsoDomains: ['example.com'],
  };

  it('ingests full connected user inbox with CRM match flags while skipping spam/drafts and advancing cursor', async () => {
    const knownEmails = new Set(['lead.decision@prospect.com']);

    const originalFetch = global.fetch;
    const fetchCalls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      fetchCalls.push(url);
      if (url.includes('/settings/sendAs')) {
        return new Response(
          JSON.stringify({
            sendAs: [
              {
                sendAsEmail: 'rep.jane@example.com',
                isPrimary: true,
                isDefault: true,
                signature: '<div>Jane Rep<br/>Sales Director</div>',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages?')) {
        if (url.includes('pageToken=page2')) {
          // Older page (returned second by Gmail newest-first)
          return new Response(JSON.stringify({ messages: [{ id: 'msg-101' }] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            messages: [{ id: 'msg-draft-99' }, { id: 'msg-102' }],
            nextPageToken: 'page2',
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-101?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'msg-101',
            threadId: 'th-101',
            labelIds: ['INBOX', 'UNREAD'],
            payload: {
              headers: [
                { name: 'From', value: 'lead.decision@prospect.com' },
                { name: 'To', value: 'rep.jane@example.com' },
                { name: 'Subject', value: 'Interested in demo' },
                { name: 'Date', value: '2026-10-21T09:00:00Z' },
                { name: 'Message-ID', value: '<msg-101@prospect.com>' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-101?format=full')) {
        return new Response(
          JSON.stringify({
            id: 'msg-101',
            payload: {
              mimeType: 'text/plain',
              body: { data: Buffer.from('Sounds great, let us connect next Tuesday.').toString('base64') },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-102?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'msg-102',
            threadId: 'th-102',
            labelIds: ['INBOX'],
            payload: {
              headers: [
                { name: 'From', value: 'partner@newcompany.org' },
                { name: 'To', value: 'rep.jane@example.com' },
                { name: 'Subject', value: 'Event inquiry' },
                { name: 'Date', value: '2026-11-20T09:05:00Z' },
                { name: 'Message-ID', value: '<msg-102@newcompany.org>' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-102?format=full')) {
        return new Response(
          JSON.stringify({
            id: 'msg-102',
            payload: {
              mimeType: 'text/plain',
              body: { data: Buffer.from('Can we discuss sponsorship?').toString('base64') },
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-draft-99?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'msg-draft-99',
            labelIds: ['DRAFT'],
            payload: {
              headers: [
                { name: 'From', value: 'rep.jane@example.com' },
                { name: 'To', value: 'partner@newcompany.org' },
                { name: 'Subject', value: 'Unsent draft' },
                { name: 'Date', value: '2026-11-24T12:00:00Z' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const result = await pollSingleGmailConnection(
        mockDb,
        sampleConnection,
        'cogmap' as any,
        'default',
        sampleBrandConfig as any,
        knownEmails
      );

      // Both Inbox messages ingested chronologically; DRAFT message skipped without freezing cursor
      expect(result.ingested).toBe(2);
      expect(result.skipped).toBe(1);

      expect(activityLogs.length).toBe(2);
      // Chronological order: msg-101 (Oct 21) first, msg-102 (Nov 20) second
      expect(activityLogs[0].externalId).toBe('gmail:<msg-101@prospect.com>');
      expect(activityLogs[0].threadId).toBe('th-101');
      expect(activityLogs[0].isCrmMatched).toBe(true);
      expect(activityLogs[0].gmailUnread).toBe(true);
      expect(activityLogs[0].bodyExcerpt).toContain('Sounds great');

      expect(activityLogs[1].externalId).toBe('gmail:<msg-102@newcompany.org>');
      expect(activityLogs[1].isCrmMatched).toBeUndefined();
      expect(activityLogs[1].gmailUnread).toBe(false);

      // Cursor advanced all the way past the Nov 24 skipped draft so it never freezes on Oct 21
      expect(cursors.length).toBe(1);
      expect(cursors[0].connectionId).toBe('conn-user-1');
      expect(cursors[0].gmailAddress).toBe('rep.jane@example.com');
      expect(new Date(cursors[0].lastSyncedAt).getTime()).toBeGreaterThanOrEqual(
        new Date('2026-11-24T12:00:00Z').getTime()
      );
      expect(cursors[0].lastError).toBeNull();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('with the lead-mail filter, stores only mail tied to a registered lead or partner (issue 394)', async () => {
    const originalFetch = global.fetch;
    const meta = (id: string, from: string, subject: string) => ({
      id,
      threadId: `th-${id}`,
      labelIds: ['INBOX'],
      payload: {
        headers: [
          { name: 'From', value: from },
          { name: 'To', value: 'rep.jane@example.com' },
          { name: 'Subject', value: subject },
          { name: 'Date', value: '2026-11-20T09:05:00Z' },
          { name: 'Message-ID', value: `<${id}@x.test>` },
        ],
      },
    });
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/settings/sendAs')) return new Response(JSON.stringify({ sendAs: [] }), { status: 200 });
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [{ id: 'm-lead' }, { id: 'm-domain' }, { id: 'm-news' }] }), { status: 200 });
      }
      if (url.includes('/messages/m-lead?format=metadata')) return new Response(JSON.stringify(meta('m-lead', 'maria@prospect.com', 'Hello')), { status: 200 });
      if (url.includes('/messages/m-domain?format=metadata')) return new Response(JSON.stringify(meta('m-domain', 'ceo@prospect.com', 'Same company')), { status: 200 });
      if (url.includes('/messages/m-news?format=metadata')) return new Response(JSON.stringify(meta('m-news', 'news@vendor.com', 'Weekly digest')), { status: 200 });
      if (url.includes('format=full')) {
        return new Response(JSON.stringify({ payload: { mimeType: 'text/plain', body: { data: Buffer.from('body').toString('base64') } } }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const knownEmails = new Set(['maria@prospect.com']);
      const result = await pollSingleGmailConnection(
        mockDb,
        sampleConnection,
        'cogmap' as any,
        'default',
        sampleBrandConfig as any,
        knownEmails,
        {
          leadMailFilter: {
            knownEmails,
            leadDomains: new Set(['prospect.com']),
            sentThreadIds: new Set(),
          },
        }
      );
      expect(result.ingested).toBe(2);
      expect(result.skipped).toBe(1);
      expect(activityLogs.map((a) => a.fromAddress).sort()).toEqual(['ceo@prospect.com', 'maria@prospect.com']);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('history mode lists by lead address with no date limit and never moves the sync cursor (issue 395)', async () => {
    const originalFetch = global.fetch;
    const listUrls: string[] = [];
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/messages?')) {
        listUrls.push(url);
        return new Response(JSON.stringify({ messages: [{ id: 'old-1' }] }), { status: 200 });
      }
      if (url.includes('/messages/old-1?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'old-1',
            threadId: 'th-old-1',
            labelIds: ['INBOX'],
            payload: {
              headers: [
                { name: 'From', value: 'lead.decision@prospect.com' },
                { name: 'To', value: 'rep.jane@example.com' },
                { name: 'Subject', value: 'Last year thread' },
                { name: 'Date', value: '2025-03-02T09:00:00Z' },
                { name: 'Message-ID', value: '<old-1@prospect.com>' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/old-1?format=full')) {
        return new Response(
          JSON.stringify({ payload: { mimeType: 'text/plain', body: { data: Buffer.from('old body').toString('base64') } } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const knownEmails = new Set(['lead.decision@prospect.com']);
      const result = await pollSingleGmailConnection(
        mockDb,
        sampleConnection,
        'cogmap' as any,
        'default',
        sampleBrandConfig as any,
        knownEmails,
        { historyAddresses: ['lead.decision@prospect.com'] }
      );
      expect(result.ingested).toBe(1);
      expect(decodeURIComponent(listUrls[0])).toContain('from:lead.decision@prospect.com');
      expect(decodeURIComponent(listUrls[0])).not.toContain('after:');
      expect(activityLogs[0].createdAt.toISOString()).toBe('2025-03-02T09:00:00.000Z');
      // history mode leaves the forward cursor untouched
      expect(cursors.length).toBe(0);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('stops active cadence sequence when an inbound prospect reply is received', async () => {
    const { ObjectId } = await import('mongodb');
    const leadId = new ObjectId();
    leads.push({
      _id: leadId,
      contactEmails: ['prospect.ceo@target.com'],
      contacts: [{ name: 'Prospect CEO', email: 'prospect.ceo@target.com', isDecisionMaker: true }],
      activeCadence: {
        cadenceId: 'cadence-123',
        currentStepIndex: 1,
        status: 'active',
        stepDueAt: new Date().toISOString(),
        taskStepId: 'calendar-task-step-99',
      },
    });

    const knownEmails = new Set(['prospect.ceo@target.com']);

    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [{ id: 'msg-reply-1' }] }), { status: 200 });
      }
      if (url.includes('/messages/msg-reply-1?format=metadata')) {
        return new Response(
          JSON.stringify({
            id: 'msg-reply-1',
            payload: {
              headers: [
                { name: 'From', value: 'prospect.ceo@target.com' },
                { name: 'To', value: 'rep.jane@example.com' },
                { name: 'Subject', value: 'Re: Partnerships' },
                { name: 'Date', value: '2026-10-14T09:30:00Z' },
                { name: 'Message-ID', value: '<reply-1@target.com>' },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/messages/msg-reply-1?format=full')) {
        return new Response(
          JSON.stringify({
            id: 'msg-reply-1',
            payload: {
              mimeType: 'text/plain',
              body: { data: Buffer.from('Please send me pricing details.').toString('base64') },
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const result = await pollSingleGmailConnection(
        mockDb,
        sampleConnection,
        'cogmap' as any,
        'default',
        sampleBrandConfig as any,
        knownEmails
      );

      expect(result.ingested).toBe(1);

      // Verify the lead's activeCadence was automatically cancelled
      const targetLead = leads.find((l) => l._id.toString() === leadId.toString());
      expect(targetLead.activeCadence).toBeNull();
      expect(targetLead.nextActionDueAt).toBeNull();
      expect(targetLead.nextActionNote).toBe('Sequence stopped: contact replied via Gmail');
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('pollGmailForBrand polls both brand connection and user connections', async () => {
    connections.push({
      id: 'conn-brand-1',
      brand: 'cogmap',
      tenantId: 'default',
      provider: 'gmail',
      authMethod: 'oauth2',
      encryptedCredentials: encryptCredentials({ accessToken: 'brand-token' }),
      status: 'active',
      userEmail: 'team@cogmap.com',
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    connections.push(sampleConnection);

    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const result = await pollGmailForBrand(mockDb, 'cogmap' as any, 'default');
      expect(result.ingested).toBe(0);
      expect(result.skipped).toBe(0);
      expect(result.failure).toBeUndefined();

      // Cursors should be created for BOTH connections
      expect(cursors.length).toBe(2);
      expect(cursors.some((c) => c.connectionId === 'conn-brand-1')).toBe(true);
      expect(cursors.some((c) => c.connectionId === 'conn-user-1')).toBe(true);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('pollUserGmail returns failure when user has no active connection', async () => {
    const result = await pollUserGmail(mockDb, 'non-existent-user', 'cogmap');
    expect(result.ingested).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.failure).toBe('no_active_connection');
  });

  it('pollUserGmail polls the specific user Gmail connection across brand leads', async () => {
    connections.push(sampleConnection);

    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    try {
      const result = await pollUserGmail(mockDb, 'user-sso-1', 'cogmap');
      expect(result.ingested).toBe(0);
      expect(result.skipped).toBe(0);
      expect(result.failure).toBeUndefined();

      expect(cursors.some((c) => c.connectionId === 'conn-user-1')).toBe(true);
    } finally {
      global.fetch = originalFetch;
    }
  });

  // Issue 419: the hourly run's own time limit. Both messages fall inside the first-sync window.
  const OLD_DATE = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const NEW_DATE = new Date(Date.now() - 4 * 86_400_000).toISOString();

  function metadataResponse(id: string, from: string, date: string) {
    return new Response(
      JSON.stringify({
        id,
        threadId: `th-${id}`,
        labelIds: ['INBOX'],
        payload: {
          headers: [
            { name: 'From', value: from },
            { name: 'To', value: 'rep.jane@example.com' },
            { name: 'Subject', value: `Subject ${id}` },
            { name: 'Date', value: date },
            { name: 'Message-ID', value: `<${id}@club.org>` },
          ],
        },
      }),
      { status: 200 }
    );
  }

  function clockedFetch(clock: { now: number }, fetched: string[], stepMs: number) {
    return vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/settings/sendAs')) return new Response(JSON.stringify({ sendAs: [] }), { status: 200 });
      if (url.includes('/messages?')) {
        fetched.push(url.includes('from%3A') || url.includes('from:') ? 'history-list' : 'list');
        // Gmail lists newest first.
        return new Response(JSON.stringify({ messages: [{ id: 'msg-new' }, { id: 'msg-old' }] }), { status: 200 });
      }
      const m = url.match(/\/messages\/(msg-[a-z]+)\?format=metadata/);
      if (m) {
        fetched.push(m[1]);
        clock.now += stepMs;
        return m[1] === 'msg-old'
          ? metadataResponse('msg-old', 'coach@club.org', OLD_DATE)
          : metadataResponse('msg-new', 'coach@club.org', NEW_DATE);
      }
      if (url.includes('format=full')) {
        return new Response(
          JSON.stringify({ payload: { mimeType: 'text/plain', body: { data: Buffer.from('Hello').toString('base64') } } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  }

  it('stops reading messages at the run deadline and saves the cursor at the last message read', async () => {
    const realNow = Date.now();
    const clock = { now: realNow };
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    const fetched: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = clockedFetch(clock, fetched, 10_000);
    try {
      const first = await pollSingleGmailConnection(
        mockDb, sampleConnection, 'cogmap' as any, 'default', sampleBrandConfig as any, new Set(['coach@club.org']),
        { deadline: realNow + 5_000 }
      );
      expect(fetched.filter((f) => f.startsWith('msg-'))).toEqual(['msg-old']);
      expect(first.deferred).toBe(1);
      expect(cursors[0].lastSyncedAt).toBe(OLD_DATE);
      expect(activityLogs.length).toBe(1);

      // The next run reads on from there: the newer message, and the older one is not logged twice.
      const second = await pollSingleGmailConnection(
        mockDb, sampleConnection, 'cogmap' as any, 'default', sampleBrandConfig as any, new Set(['coach@club.org']),
        { deadline: clock.now + 60_000 }
      );
      expect(second.deferred).toBeUndefined();
      expect(activityLogs.length).toBe(2);
      expect(cursors[0].lastSyncedAt).toBe(NEW_DATE);
    } finally {
      global.fetch = originalFetch;
      nowSpy.mockRestore();
    }
  });

  it('a history pull cut by the deadline leaves its addresses unchecked, and the next run reads on from where it stopped', async () => {
    connections.push(sampleConnection);
    leads.push({ _id: 'lead-1', contactEmails: ['coach@club.org'] });
    const historyWrites: any[] = [];
    const progressDocs = new Map<string, any>();
    const baseCollection = mockDb.collection;
    mockDb.collection = (name: string) => {
      const col = baseCollection(name);
      if (name === 'mail_history_progress') {
        const key = (q: any) => `${q.connectionId}|${q.brand}`;
        col.findOne = vi.fn().mockImplementation((q: any) => Promise.resolve(progressDocs.get(key(q)) || null));
        col.updateOne = vi.fn().mockImplementation((q: any, u: any) => {
          progressDocs.set(key(q), { ...q, ...u.$set });
          return Promise.resolve({ acknowledged: true });
        });
        col.deleteOne = vi.fn().mockImplementation((q: any) => {
          progressDocs.delete(key(q));
          return Promise.resolve({ acknowledged: true });
        });
      }
      if (name === 'mail_history_checks') {
        // Issue 426: the checked addresses of one batch are written in one bulk write.
        col.bulkWrite = vi.fn().mockImplementation((ops: any[]) => {
          for (const op of ops) historyWrites.push(op.updateOne.filter);
          return Promise.resolve({ acknowledged: true });
        });
      }
      return col;
    };
    const realNow = Date.now();
    const clock = { now: realNow };
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    const fetched: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = clockedFetch(clock, fetched, 10_000);
    try {
      const cut = await pollGmailForBrand(mockDb, 'cogmap' as any, 'default', { mode: 'history', deadline: realNow + 5_000 });
      expect(fetched).toEqual(['history-list', 'msg-old']);
      expect(cut.deferred).toBe(1);
      expect(historyWrites).toEqual([]);
      expect(cursors.length).toBe(0); // a history pull never moves the new-mail cursor
      expect(progressDocs.get('conn-user-1|sport-listing')?.doneIds).toEqual(['msg-old']);

      fetched.length = 0;
      const rest = await pollGmailForBrand(mockDb, 'cogmap' as any, 'default', { mode: 'history', deadline: clock.now + 60_000 });
      expect(fetched).toEqual(['history-list', 'msg-new']);
      expect(rest.deferred).toBeUndefined();
      expect(historyWrites.map((w) => w.email)).toEqual(['coach@club.org']);
      expect(progressDocs.size).toBe(0);
    } finally {
      global.fetch = originalFetch;
      nowSpy.mockRestore();
    }
  });

  it('the new-mail pass does no history pull, and a connection is not started after the deadline', async () => {
    connections.push(sampleConnection);
    leads.push({ _id: 'lead-1', contactEmails: ['coach@club.org'] });
    const fetched: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = clockedFetch({ now: 0 }, fetched, 0);
    try {
      const forward = await pollGmailForBrand(mockDb, 'cogmap' as any, 'default', { mode: 'forward', deadline: Date.now() + 60_000 });
      expect(fetched).toEqual(['list', 'msg-old', 'msg-new']);
      expect(forward.deferred).toBeUndefined();

      fetched.length = 0;
      const late = await pollGmailForBrand(mockDb, 'cogmap' as any, 'default', { mode: 'all', deadline: Date.now() - 1 });
      expect(fetched).toEqual([]);
      expect(late.deferred).toBe(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('orders brands by their oldest Gmail poll, never-polled brands first, ties in the given order', async () => {
    const db: any = {
      collection: () => ({
        aggregate: () => ({
          toArray: () => Promise.resolve([
            { _id: 'seyu', oldest: '2026-12-29T18:05:00.000Z' },
            { _id: 'cogmap', oldest: '2026-12-29T16:05:00.000Z' },
            { _id: 'bozsik', oldest: '2026-12-29T18:05:00.000Z' },
          ]),
        }),
      }),
    };
    expect(await orderBrandsForGmailSync(db, ['seyu', 'cogmap', 'bozsik', 'sport-listing'])).toEqual(
      ['sport-listing', 'cogmap', 'seyu', 'bozsik']
    );
    const broken: any = { collection: () => ({ aggregate: () => ({ toArray: () => Promise.reject(new Error('down')) }) }) };
    expect(await orderBrandsForGmailSync(broken, ['a', 'b'])).toEqual(['a', 'b']);
  });
});
