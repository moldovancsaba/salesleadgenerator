import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

function createInMemoryDb() {
  const store = new Map<string, Array<Record<string, any>>>();

  function getRows(name: string) {
    if (!store.has(name)) store.set(name, []);
    return store.get(name)!;
  }

  function matchesFilter(row: Record<string, any>, filter: Record<string, any>): boolean {
    if (!filter || Object.keys(filter).length === 0) return true;
    return Object.entries(filter).every(([k, v]) => {
      if (k === '$or' && Array.isArray(v)) {
        return v.some((clause) => matchesFilter(row, clause));
      }
      const rowVal = row[k];
      if (v && typeof v === 'object' && '$in' in v && Array.isArray(v.$in)) {
        return v.$in.includes(rowVal);
      }
      if (v && typeof v === 'object' && '$regex' in v) {
        const re = new RegExp(v.$regex, v.$options || '');
        return typeof rowVal === 'string' && re.test(rowVal);
      }
      if (Array.isArray(rowVal)) {
        return rowVal.includes(v);
      }
      return rowVal === v;
    });
  }

  return {
    store,
    getRows,
    collection(name: string) {
      const rows = getRows(name);
      return {
        find(filter: Record<string, any> = {}) {
          return {
            async toArray() {
              return rows.filter((r) => matchesFilter(r, filter));
            },
          };
        },
        async findOne(filter: Record<string, any>) {
          return rows.find((r) => matchesFilter(r, filter)) || null;
        },
        async deleteOne(filter: Record<string, any>) {
          const idx = rows.findIndex((r) => matchesFilter(r, filter));
          if (idx === -1) return { deletedCount: 0 };
          rows.splice(idx, 1);
          return { deletedCount: 1 };
        },
        async deleteMany(filter: Record<string, any>) {
          let deletedCount = 0;
          for (let i = rows.length - 1; i >= 0; i--) {
            if (matchesFilter(rows[i], filter)) {
              rows.splice(i, 1);
              deletedCount++;
            }
          }
          return { deletedCount };
        },
        async updateMany(filter: Record<string, any>, update: any) {
          let modifiedCount = 0;
          for (const row of rows) {
            if (!matchesFilter(row, filter)) continue;
            if (update.$pull) {
              for (const [field, val] of Object.entries(update.$pull)) {
                if (Array.isArray(row[field])) {
                  row[field] = row[field].filter((x: unknown) => x !== val);
                }
              }
            }
            if (update.$set) Object.assign(row, update.$set);
            if (update.$unset) {
              for (const field of Object.keys(update.$unset)) delete row[field];
            }
            modifiedCount++;
          }
          return { modifiedCount };
        },
      };
    },
  };
}

let mockDb: ReturnType<typeof createInMemoryDb>;
const requireSuperAdminSessionMock = vi.fn();

vi.mock('@/lib/mongodb', () => ({
  default: Promise.resolve({ db: () => mockDb }),
  isMongoConfigured: () => true,
}));

vi.mock('@/lib/session', () => ({
  requireSuperAdminSession: (...args: any[]) => requireSuperAdminSessionMock(...args),
}));

vi.mock('@/app/lib/brand', () => ({
  getAllBrandConfigs: vi.fn(async () => ({
    cogmap: { label: 'CogMap', dbCollection: 'leads' },
    seyu: { label: 'Seyu', dbCollection: 'seyu_leads' },
  })),
}));

import { DELETE } from '@/app/api/admin/users/[userId]/route';

describe('DELETE /api/admin/users/[userId] and referential cleanup (issue 371)', () => {
  const prevSuperAdmins = process.env.SSO_SUPER_ADMIN_EMAILS;

  beforeEach(() => {
    mockDb = createInMemoryDb();
    process.env.SSO_SUPER_ADMIN_EMAILS = 'owner@example.com,second-admin@example.com';
    requireSuperAdminSessionMock.mockReset();
    requireSuperAdminSessionMock.mockResolvedValue({
      sub: 'owner-sub',
      email: 'owner@example.com',
    });
  });

  afterEach(() => {
    process.env.SSO_SUPER_ADMIN_EMAILS = prevSuperAdmins;
  });

  function deleteReq(userId: string) {
    return DELETE(new NextRequest(`http://localhost/api/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE' }), {
      params: Promise.resolve({ userId }),
    });
  }

  it('rejects non-super-admin callers (403) and returns 404 for unknown users', async () => {
    requireSuperAdminSessionMock.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    );
    expect((await deleteReq('u-missing')).status).toBe(403);

    expect((await deleteReq('u-missing')).status).toBe(404);
  });

  it('refuses self-deletion and refuses deleting any Super Admin account (409)', async () => {
    mockDb.getRows('sso_user_access').push(
      { ssoUserId: 'owner-sub', email: 'owner@example.com', orgAccess: {} },
      { ssoUserId: 'other-super', email: 'second-admin@example.com', orgAccess: {} }
    );

    expect((await deleteReq('owner-sub')).status).toBe(409);
    expect((await deleteReq('other-super')).status).toBe(409);
    expect(mockDb.getRows('sso_user_access')).toHaveLength(2);
  });

  it('deletes a non-super-admin user and cleans up teams, settings, personal integrations, cursors, filters, and assigned leads', async () => {
    mockDb.getRows('sso_user_access').push(
      { ssoUserId: 'owner-sub', email: 'owner@example.com', orgAccess: {} },
      { ssoUserId: 'rep-1', email: 'former.rep@example.com', orgAccess: { cogmap: 'user', seyu: 'admin' } }
    );
    mockDb.getRows('teams').push({
      _id: 'team-1',
      brand: 'seyu',
      name: 'EMEA Squad',
      memberIds: ['rep-1', 'owner-sub'],
      managerIds: ['rep-1'],
    });
    mockDb.getRows('company_settings').push({
      brand: 'seyu',
      tenantId: 'default',
      assignedUserIds: ['rep-1', 'owner-sub'],
      defaultDealOwnerEmail: 'Former.Rep@example.com',
    });
    mockDb.getRows('integration_connections').push(
      { id: 'conn-rep-gmail', brand: 'seyu', provider: 'gmail', userId: 'rep-1', scopeType: 'user' },
      { id: 'conn-brand-pipedrive', brand: 'seyu', provider: 'pipedrive', scopeType: 'brand' }
    );
    mockDb.getRows('gmailSyncCursors').push({ connectionId: 'conn-rep-gmail', brand: 'seyu' });
    mockDb.getRows('user_asana_connections').push({ ssoUserId: 'rep-1' });
    mockDb.getRows('saved_filters').push(
      { id: 'f-priv', ownerId: 'rep-1', visibility: 'private' },
      { id: 'f-shared', ownerId: 'rep-1', visibility: 'workspace' }
    );
    mockDb.getRows('leads').push({ _id: 'l-1', entity_name: 'Club One', assignedTo: 'rep-1' });
    mockDb.getRows('seyu_leads').push({ _id: 'l-2', entity_name: 'Club Two', assignedTo: 'owner-sub' });

    const res = await deleteReq('rep-1');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.deletedUserId).toBe('rep-1');
    expect(body.summary).toEqual({
      teamsUpdated: 1,
      integrationsRemoved: 2,
      leadsUnassigned: 1,
    });

    expect(mockDb.getRows('sso_user_access').map((u) => u.ssoUserId)).toEqual(['owner-sub']);
    expect(mockDb.getRows('teams')[0].memberIds).toEqual(['owner-sub']);
    expect(mockDb.getRows('teams')[0].managerIds).toEqual([]);
    expect(mockDb.getRows('company_settings')[0].assignedUserIds).toEqual(['owner-sub']);
    expect(mockDb.getRows('company_settings')[0].defaultDealOwnerEmail).toBe('');
    expect(mockDb.getRows('integration_connections').map((c) => c.id)).toEqual(['conn-brand-pipedrive']);
    expect(mockDb.getRows('gmailSyncCursors')).toHaveLength(0);
    expect(mockDb.getRows('user_asana_connections')).toHaveLength(0);
    expect(mockDb.getRows('saved_filters').map((f) => f.id)).toEqual(['f-shared']);
    expect(mockDb.getRows('leads')[0].assignedTo).toBeUndefined();
    expect(mockDb.getRows('seyu_leads')[0].assignedTo).toBe('owner-sub');
  });
});
