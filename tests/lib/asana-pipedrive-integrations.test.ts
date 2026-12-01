import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ObjectId } from 'mongodb';
import {
  verifyAndSaveAsanaPat,
  fetchUserAssignedAsanaTasks,
  disconnectUserAsana,
  USER_ASANA_CONNECTIONS_COLLECTION,
} from '@/lib/asana-tasks';
import {
  syncLeadWithPipedrive,
  resolvePipedriveDealStatus,
} from '@/lib/pipedrive-sync';
import { encryptCredentials } from '@/lib/integration-crypto';
import {
  API_KEY_PROVIDERS,
  apiKeyConfigFor,
  buildApiKeyVerifyHeaders,
  PROVIDER_LABELS,
} from '@/lib/integration-connections';

const TEST_ENC_KEY = Buffer.alloc(32, 7).toString('base64');

function createInMemoryDb(initialCollections: Record<string, Record<string, any>[]> = {}) {
  const store = new Map<string, Record<string, any>[]>();
  for (const [k, docs] of Object.entries(initialCollections)) {
    store.set(k, docs.map((d) => ({ ...d })));
  }

  const matches = (doc: Record<string, any>, filter: Record<string, any>): boolean => {
    for (const [key, val] of Object.entries(filter)) {
      if (key === '$or' && Array.isArray(val)) {
        if (!val.some((clause) => matches(doc, clause))) return false;
        continue;
      }
      if (key === '$and' && Array.isArray(val)) {
        if (!val.every((clause) => matches(doc, clause))) return false;
        continue;
      }
      const docVal = doc[key];
      if (val && typeof val === 'object' && !(val instanceof ObjectId) && !Array.isArray(val)) {
        if ('$ne' in val) {
          if (docVal === val.$ne) return false;
          continue;
        }
        if ('$exists' in val) {
          if (Boolean(docVal !== undefined) !== Boolean(val.$exists)) return false;
          continue;
        }
      }
      if (docVal instanceof ObjectId && val instanceof ObjectId) {
        if (!docVal.equals(val)) return false;
      } else if (docVal !== val) {
        return false;
      }
    }
    return true;
  };

  return {
    collection: (name: string) => {
      if (!store.has(name)) store.set(name, []);
      const list = store.get(name)!;
      return {
        createIndex: vi.fn(async () => 'ok'),
        findOne: vi.fn(async (filter: Record<string, any>) => list.find((d) => matches(d, filter)) ?? null),
        updateOne: vi.fn(async (filter: Record<string, any>, update: Record<string, any>, opts?: { upsert?: boolean }) => {
          const idx = list.findIndex((d) => matches(d, filter));
          if (idx >= 0) {
            if (update.$set) Object.assign(list[idx], update.$set);
            return { matchedCount: 1, modifiedCount: 1 };
          }
          if (opts?.upsert) {
            const created = { ...(update.$setOnInsert || {}), ...(update.$set || {}) };
            list.push(created);
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
          }
          return { matchedCount: 0, modifiedCount: 0 };
        }),
      };
    },
    _dump: (name: string) => store.get(name) || [],
  } as any;
}

describe('Asana Today tasks & live Pipedrive CRM integration (issue 362)', () => {
  beforeEach(() => {
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY = TEST_ENC_KEY;
  });

  describe('Asana assigned to-dos on Today (item 04)', () => {
    it('connects PAT, deduplicates assigned open tasks across workspaces, reflects completions on refresh, and flags expired tokens for reconnect', async () => {
      const db = createInMemoryDb();

      let task1Completed = false;
      let tokenRevoked = false;

      const mockAsanaFetch = vi.fn(async (url: string) => {
        if (tokenRevoked) {
          return new Response(JSON.stringify({ errors: [{ message: 'Not Authorized' }] }), { status: 401 });
        }
        if (url.includes('/users/me')) {
          return new Response(
            JSON.stringify({
              data: {
                gid: 'u_asana_1',
                name: 'Alex Rep',
                email: 'alex@company.example.com',
                workspaces: [
                  { gid: 'ws_1', name: 'Sales HQ' },
                  { gid: 'ws_2', name: 'Client Delivery' },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes('workspace=ws_1')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  gid: 'task_100',
                  name: 'Send Q4 sponsorship deck',
                  completed: task1Completed,
                  due_on: '2026-11-30',
                  permalink_url: 'https://app.asana.com/0/10/task_100',
                  projects: [{ name: 'Outbound Deals' }],
                },
                {
                  gid: 'task_200',
                  name: 'Prepare discovery call notes',
                  completed: false,
                  due_on: '2026-12-01',
                  permalink_url: 'https://app.asana.com/0/10/task_200',
                  projects: [{ name: 'Pipeline' }],
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              // Duplicate GID across workspace response must never duplicate on Today
              {
                gid: 'task_200',
                name: 'Prepare discovery call notes',
                completed: false,
                due_on: '2026-12-01',
                permalink_url: 'https://app.asana.com/0/10/task_200',
                projects: [{ name: 'Pipeline' }],
              },
            ],
          }),
          { status: 200 }
        );
      });

      const saved = await verifyAndSaveAsanaPat(db, {
        ssoUserId: 'sso_alex',
        token: '1/123456789:asana_pat_secret',
        fetchFn: mockAsanaFetch,
        now: new Date('2026-12-01T09:00:00Z'),
      });
      expect(saved.ok).toBe(true);
      expect(db._dump(USER_ASANA_CONNECTIONS_COLLECTION)).toHaveLength(1);

      const firstLoad = await fetchUserAssignedAsanaTasks(db, 'sso_alex', {
        todayDateStr: '2026-12-01',
        fetchFn: mockAsanaFetch,
        now: new Date('2026-12-01T09:05:00Z'),
      });
      expect(firstLoad.state).toBe('connected');
      expect(firstLoad.tasks).toHaveLength(2);
      expect(firstLoad.tasks[0].gid).toBe('task_100');
      expect(firstLoad.tasks[0].isOverdue).toBe(true);
      expect(firstLoad.tasks[0].permalinkUrl).toBe('https://app.asana.com/0/10/task_100');
      expect(firstLoad.tasks[1].gid).toBe('task_200');
      expect(firstLoad.tasks[1].isDueToday).toBe(true);

      // Completing task_100 in Asana removes it cleanly on refresh
      task1Completed = true;
      const afterComplete = await fetchUserAssignedAsanaTasks(db, 'sso_alex', {
        todayDateStr: '2026-12-01',
        fetchFn: mockAsanaFetch,
        now: new Date('2026-12-01T09:10:00Z'),
      });
      expect(afterComplete.state).toBe('connected');
      expect(afterComplete.tasks.map((t) => t.gid)).toEqual(['task_200']);

      // Expired / revoked token transitions to 'expired' so UI prompts Reconnect
      tokenRevoked = true;
      const expired = await fetchUserAssignedAsanaTasks(db, 'sso_alex', {
        todayDateStr: '2026-12-01',
        fetchFn: mockAsanaFetch,
        now: new Date('2026-12-01T09:15:00Z'),
      });
      expect(expired.state).toBe('expired');
      expect(expired.tasks).toEqual([]);

      await disconnectUserAsana(db, 'sso_alex');
      const disconnected = await fetchUserAssignedAsanaTasks(db, 'sso_alex');
      expect(disconnected.state).toBe('disconnected');
    });
  });

  describe('Live Pipedrive CRM sync, idempotency, and retry (item 17)', () => {
    it('registers pipedrive x-api-token provider in integration-connections', () => {
      expect(API_KEY_PROVIDERS).toContain('pipedrive');
      expect(PROVIDER_LABELS.pipedrive).toBe('Pipedrive CRM');
      const cfg = apiKeyConfigFor('pipedrive')!;
      expect(cfg.verifyUrl).toBe('https://api.pipedrive.com/v1/users/me');
      expect(buildApiKeyVerifyHeaders(cfg, 'pd_tok_1')).toEqual({
        'x-api-token': 'pd_tok_1',
        Accept: 'application/json',
      });
      expect(resolvePipedriveDealStatus('ENGAGED')).toBe('open');
      expect(resolvePipedriveDealStatus('WON')).toBe('won');
      expect(resolvePipedriveDealStatus('LOST')).toBe('lost');
    });

    it('maps org/person/deal, creates at most one Pipedrive activity on replay, updates completion/deal status, and recovers from failed writes on retry', async () => {
      const leadObjId = new ObjectId();
      const db = createInMemoryDb({
        integration_connections: [
          {
            id: 'int_pd_1',
            brand: 'cogmap',
            tenantId: 'default',
            provider: 'pipedrive',
            authMethod: 'api_key',
            encryptedCredentials: encryptCredentials({ apiKey: 'pd_live_token' }),
            status: 'active',
          },
        ],
        leads: [
          {
            _id: leadObjId,
            tenantId: 'default',
            entity_name: 'Valencia CF',
            country: 'ES',
            cityName: 'Valencia',
            kanbanColumn: 'ENGAGED',
            estimated_annual_revenue_usd: 40000,
            contacts: [
              {
                name: 'Javier Solis',
                email: 'javier@valenciacf.example.es',
                phone: '+34 96 337 2626',
                title: 'Corporate Director',
              },
            ],
          },
        ],
      });

      let activityPostCount = 0;
      let activityPutCount = 0;
      let lastActivityPutPayload = null as Record<string, any> | null;
      let lastDealPutPayload = null as Record<string, any> | null;
      let failNextRequest = false;

      const mockPipedriveFetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (failNextRequest) {
          return new Response(JSON.stringify({ success: false, error: 'Temporary Pipedrive 503' }), {
            status: 503,
          });
        }
        const method = init?.method || 'GET';
        if (url.endsWith('/users/me')) {
          return new Response(
            JSON.stringify({ success: true, data: { id: 1, name: 'Sales Ops', company_domain: 'hahotest' } }),
            { status: 200 }
          );
        }
        if (url.includes('/organizations/search')) {
          return new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 });
        }
        if (url.endsWith('/organizations') && method === 'POST') {
          return new Response(JSON.stringify({ success: true, data: { id: 501 } }), { status: 201 });
        }
        if (url.includes('/organizations/501') && method === 'PUT') {
          return new Response(JSON.stringify({ success: true, data: { id: 501 } }), { status: 200 });
        }
        if (url.includes('/persons/search')) {
          return new Response(JSON.stringify({ success: true, data: { items: [] } }), { status: 200 });
        }
        if (url.endsWith('/persons') && method === 'POST') {
          return new Response(JSON.stringify({ success: true, data: { id: 601 } }), { status: 201 });
        }
        if (url.includes('/persons/601') && method === 'PUT') {
          return new Response(JSON.stringify({ success: true, data: { id: 601 } }), { status: 200 });
        }
        if (url.endsWith('/deals') && method === 'POST') {
          return new Response(JSON.stringify({ success: true, data: { id: 701 } }), { status: 201 });
        }
        if (url.includes('/deals/701') && method === 'PUT') {
          lastDealPutPayload = JSON.parse(String(init?.body || '{}'));
          return new Response(JSON.stringify({ success: true, data: { id: 701 } }), { status: 200 });
        }
        if (url.endsWith('/activities') && method === 'POST') {
          activityPostCount++;
          return new Response(JSON.stringify({ success: true, data: { id: 901 } }), { status: 201 });
        }
        if (url.includes('/activities/901') && method === 'PUT') {
          activityPutCount++;
          lastActivityPutPayload = JSON.parse(String(init?.body || '{}'));
          return new Response(JSON.stringify({ success: true, data: { id: 901 } }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
      });

      // 1. Initial due cadence task sync -> creates Org 501, Person 601, Deal 701, Activity 901 (done: 0)
      const first = await syncLeadWithPipedrive(db, {
        brand: 'cogmap',
        tenantId: 'default',
        leadId: leadObjId.toString(),
        activityEvent: {
          eventKey: 'cadence:cad_1:step:0',
          subject: 'Call Javier Solis',
          activityType: 'call',
          dueDate: '2026-12-01',
          done: false,
        },
        fetchFn: mockPipedriveFetch,
        now: new Date('2026-12-01T10:00:00Z'),
      });
      expect(first.ok).toBe(true);
      expect(first.activityAction).toBe('created');
      expect(activityPostCount).toBe(1);
      expect(first.pipedriveSync?.dealUrl).toBe('https://hahotest.pipedrive.com/deal/701');

      // 2. Replaying / completing the exact same eventKey updates Activity 901 (done: 1) and NEVER creates a second activity
      db._dump('leads')[0].kanbanColumn = 'WON';
      const completed = await syncLeadWithPipedrive(db, {
        brand: 'cogmap',
        tenantId: 'default',
        leadId: leadObjId.toString(),
        activityEvent: {
          eventKey: 'cadence:cad_1:step:0',
          subject: 'Call Javier Solis',
          activityType: 'call',
          dueDate: '2026-12-01',
          done: true,
        },
        fetchFn: mockPipedriveFetch,
        now: new Date('2026-12-01T11:00:00Z'),
      });
      expect(completed.ok).toBe(true);
      expect(completed.activityAction).toBe('updated');
      expect(activityPostCount).toBe(1); // Strictly at most one created!
      expect(activityPutCount).toBe(1);
      expect(lastActivityPutPayload?.done).toBe(1);
      expect(lastDealPutPayload?.status).toBe('won');

      // 3. Simulated transient Pipedrive 503 failure records visible failed state + pendingRetryPayload
      failNextRequest = true;
      const failedAttempt = await syncLeadWithPipedrive(db, {
        brand: 'cogmap',
        tenantId: 'default',
        leadId: leadObjId.toString(),
        activityEvent: {
          eventKey: 'reply:gmail:msg_99',
          subject: 'Customer replied via Gmail',
          activityType: 'email',
          dueDate: '2026-12-01',
          done: true,
        },
        fetchFn: mockPipedriveFetch,
        now: new Date('2026-12-01T12:00:00Z'),
      });
      expect(failedAttempt.ok).toBe(false);
      expect(db._dump('leads')[0].pipedriveSync.status).toBe('failed');
      expect(db._dump('leads')[0].pipedriveSync.lastError).toContain('Temporary Pipedrive 503');

      // 4. Operator clicks Retry Pipedrive Sync (no explicit activityEvent needed; replays pendingRetryPayload!)
      failNextRequest = false;
      const retried = await syncLeadWithPipedrive(db, {
        brand: 'cogmap',
        tenantId: 'default',
        leadId: leadObjId.toString(),
        fetchFn: mockPipedriveFetch,
        now: new Date('2026-12-01T12:05:00Z'),
      });
      expect(retried.ok).toBe(true);
      expect(retried.pipedriveSync?.status).toBe('synced');
      expect(retried.pipedriveSync?.lastError).toBeNull();
      expect(retried.pipedriveSync?.syncedActivityMap?.['reply:gmail:msg_99']).toBe(901);
    });
  });
});
