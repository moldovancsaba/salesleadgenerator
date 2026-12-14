import { describe, it, expect, beforeEach } from 'vitest';
import { validateAndRenameClientSlug } from '@/lib/client-slug-rename';
import type { BrandRecord } from '@/app/lib/brand-constants';

function createInMemoryDb() {
  const store = new Map<string, Array<Record<string, any>>>();

  function getRows(name: string) {
    if (!store.has(name)) store.set(name, []);
    return store.get(name)!;
  }

  return {
    store,
    getRows,
    collection(name: string) {
      const rows = getRows(name);
      return {
        async findOne(query: Record<string, any>) {
          return (
            rows.find((row) =>
              Object.entries(query).every(([k, v]) => {
                if (v && typeof v === 'object' && '$ne' in v) return row[k] !== v.$ne;
                return row[k] === v;
              })
            ) || null
          );
        },
        async updateOne(filter: Record<string, any>, update: any) {
          const row = rows.find((r) => Object.entries(filter).every(([k, v]) => r[k] === v));
          if (!row) return { matchedCount: 0, modifiedCount: 0 };
          if (update.$set) Object.assign(row, update.$set);
          if (update.$unset) {
            for (const k of Object.keys(update.$unset)) delete row[k];
          }
          return { matchedCount: 1, modifiedCount: 1 };
        },
        async updateMany(filter: Record<string, any>, update: any) {
          let modifiedCount = 0;
          for (const row of rows) {
            const matches = Object.entries(filter).every(([k, v]) => {
              if (k.includes('.')) {
                const [parent, child] = k.split('.');
                const exists = row[parent] && Object.prototype.hasOwnProperty.call(row[parent], child);
                if (v && typeof v === 'object' && '$exists' in v) return Boolean(exists) === Boolean(v.$exists);
                return row[parent]?.[child] === v;
              }
              return row[k] === v;
            });
            if (!matches) continue;
            if (update.$rename) {
              for (const [fromPath, toPath] of Object.entries(update.$rename as Record<string, string>)) {
                const [fromParent, fromChild] = fromPath.split('.');
                const [toParent, toChild] = toPath.split('.');
                if (row[fromParent] && Object.prototype.hasOwnProperty.call(row[fromParent], fromChild)) {
                  const val = row[fromParent][fromChild];
                  delete row[fromParent][fromChild];
                  row[toParent] = { ...(row[toParent] || {}), [toChild]: val };
                }
              }
            }
            if (update.$set) Object.assign(row, update.$set);
            modifiedCount++;
          }
          return { modifiedCount };
        },
      };
    },
  };
}

describe('validateAndRenameClientSlug (issue 370)', () => {
  const cogmapRecord: BrandRecord = {
    slug: 'cogmap',
    label: 'CogMap',
    dbCollection: 'leads',
    apiPrefix: '/api/leads',
    currency: 'USD',
    aliases: ['cogmap', 'cogmapsales'],
    ownNameTerms: ['cogmap'],
    forecastModel: 'dealSizeBand',
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'owner@example.com',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  const seyuRecord: BrandRecord = {
    slug: 'seyu',
    label: 'Seyu',
    dbCollection: 'seyu_leads',
    apiPrefix: '/api/leads',
    currency: 'EUR',
    aliases: ['seyu', 'seyusales'],
    ownNameTerms: ['seyu'],
    forecastModel: 'custom',
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'owner@example.com',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  let db: ReturnType<typeof createInMemoryDb>;

  beforeEach(() => {
    db = createInMemoryDb();
    db.getRows('brands').push({ ...cogmapRecord }, { ...seyuRecord });
    db.getRows('company_settings').push(
      { brand: 'cogmap', tenantId: 'default', companyName: 'CogMap' },
      { brand: 'seyu', tenantId: 'default', companyName: 'Seyu', inboundFormSlug: 'fan-selfie' }
    );
    db.getRows('prompts').push({
      brand: 'cogmap',
      tenantId: 'cogmap',
      type: 'discovery',
      content: 'Find clubs',
    });
    db.getRows('sso_user_access').push({
      ssoUserId: 'u-1',
      email: 'rep@example.com',
      orgAccess: { cogmap: 'admin', seyu: 'user' },
      hideNeedsReplyByBrand: { cogmap: true },
    });
  });

  it('renames slug while keeping dbCollection unchanged, retaining oldSlug in aliases, and cascading brand records', async () => {
    const res = await validateAndRenameClientSlug(db as any, {
      current: cogmapRecord,
      allRecords: [cogmapRecord, seyuRecord],
      rawNewSlug: 'cogmap-pro',
      update: { label: 'CogMap Pro' },
      now: '2026-12-14T15:00:00.000Z',
    });

    expect(res).toEqual({ ok: true, newSlug: 'cogmap-pro' });

    const renamed = db.getRows('brands').find((b) => b.slug === 'cogmap-pro')!;
    expect(renamed.label).toBe('CogMap Pro');
    expect(renamed.dbCollection).toBe('leads');
    expect(renamed.aliases).toContain('cogmap-pro');
    expect(renamed.aliases).toContain('cogmap');

    expect(db.getRows('company_settings')[0].brand).toBe('cogmap-pro');
    expect(db.getRows('prompts')[0]).toMatchObject({ brand: 'cogmap-pro', tenantId: 'cogmap-pro' });
    expect(db.getRows('sso_user_access')[0].orgAccess).toEqual({ 'cogmap-pro': 'admin', seyu: 'user' });
    expect(db.getRows('sso_user_access')[0].hideNeedsReplyByBrand).toEqual({ 'cogmap-pro': true });
  });

  it('rejects malformed slugs (400), colliding brand slugs/aliases (409), and colliding custom form slugs (409)', async () => {
    const bad = await validateAndRenameClientSlug(db as any, {
      current: cogmapRecord,
      allRecords: [cogmapRecord, seyuRecord],
      rawNewSlug: '1bad_slug',
      update: {},
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.status).toBe(400);

    const takenAlias = await validateAndRenameClientSlug(db as any, {
      current: cogmapRecord,
      allRecords: [cogmapRecord, seyuRecord],
      rawNewSlug: 'seyusales',
      update: {},
    });
    expect(takenAlias.ok).toBe(false);
    if (!takenAlias.ok) expect(takenAlias.status).toBe(409);

    const takenFormSlug = await validateAndRenameClientSlug(db as any, {
      current: cogmapRecord,
      allRecords: [cogmapRecord, seyuRecord],
      rawNewSlug: 'fan-selfie',
      update: {},
    });
    expect(takenFormSlug.ok).toBe(false);
    if (!takenFormSlug.ok) expect(takenFormSlug.status).toBe(409);
  });
});
