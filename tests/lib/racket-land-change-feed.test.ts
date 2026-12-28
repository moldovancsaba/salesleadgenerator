import { describe, it, expect } from 'vitest';
import { pullRacketLandChanges, CURSORS_COLLECTION, RACKET_LAND_CURSOR_ID } from '../../lib/racket-land-change-feed';

function get(doc: any, path: string) {
  return path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc);
}

function makeDb(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = { ...seed };
  const matches = (doc: any, filter: any) => Object.entries(filter).every(([k, v]: [string, any]) =>
    v && typeof v === 'object' && '$in' in v ? v.$in.includes(get(doc, k)) : get(doc, k) === v);
  return {
    store,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = store[name];
      return {
        createIndex: async () => 'ok',
        findOne: async (filter: any) => docs.find((d) => matches(d, filter)) || null,
        find: (filter: any = {}) => {
          const cursor: any = {
            rows: docs.filter((d) => matches(d, filter)),
            sort: () => { cursor.rows.sort((a: any, b: any) => (b.id || 0) - (a.id || 0)); return cursor; },
            limit: (n: number) => { cursor.rows = cursor.rows.slice(0, n); return cursor; },
            toArray: async () => cursor.rows,
          };
          return cursor;
        },
        insertOne: async (doc: any) => { docs.push(doc); return { acknowledged: true }; },
        bulkWrite: async (ops: any[]) => {
          for (const op of ops) {
            if (op.insertOne) docs.push(op.insertOne.document);
            if (op.updateOne) {
              const doc = docs.find((d) => matches(d, op.updateOne.filter));
              for (const [k, v] of Object.entries(op.updateOne.update.$set || {})) {
                const parts = k.split('.');
                let o = doc;
                for (const p of parts.slice(0, -1)) o = o[p] = o[p] || {};
                o[parts[parts.length - 1]] = v;
              }
            }
          }
          return { ok: 1 };
        },
        updateOne: async (filter: any, update: any, options?: any) => {
          let doc = docs.find((d) => matches(d, filter));
          if (!doc && options?.upsert) { doc = { ...filter }; docs.push(doc); }
          if (!doc) return { acknowledged: true };
          for (const [k, v] of Object.entries(update.$set || {})) {
            const parts = k.split('.');
            let o = doc;
            for (const p of parts.slice(0, -1)) o = o[p] = o[p] || {};
            o[parts[parts.length - 1]] = v;
          }
          return { acknowledged: true };
        },
      };
    },
  } as any;
}

function feed(pages: any[]) {
  const urls: string[] = [];
  const headers: any[] = [];
  const fetchFn = (async (url: string, init: any) => {
    urls.push(url);
    headers.push(init.headers);
    const page = pages.shift();
    if (page instanceof Error) throw page;
    return { ok: page.status ? page.status < 400 : true, status: page.status || 200, json: async () => page.body ?? page };
  }) as any;
  return { fetchFn, urls, headers };
}

const visible = (id: string, extra: any = {}) => ({
  id, name: `Club ${id}`, website: `https://${id}.example`, phone: '+36 1 234 5678', visible: true,
  updatedAt: '2026-12-28T10:00:00.000Z', venue: { address: { countryCode: 'HU', locality: 'Budapest' } }, ...extra,
});

describe('racket.land change feed → Racket Land leads', () => {
  it('reads nothing and says so when no key is set', async () => {
    const db = makeDb();
    const { fetchFn, urls } = feed([]);
    const res = await pullRacketLandChanges(db, { collection: 'padel_africa_leads', apiKey: '', fetchFn });
    expect(res).toMatchObject({ ok: false, configured: false, pages: 0 });
    expect(urls).toEqual([]);
  });

  it('creates new leads, updates listing fields only, and keeps the stage and an added phone', async () => {
    const db = makeDb({
      padel_africa_leads: [{
        _id: 'x', id: 7, entity_name: 'Old name', kanbanColumn: 'CONTACTED', notes: 'call back Monday',
        contact_phone: '+36 30 111 2222', externalSource: { source: 'padel-africa-directory', listingId: 'l-b' },
      }],
    });
    const { fetchFn, urls, headers } = feed([{
      listings: [visible('l-a'), visible('l-b', { phone: '', name: 'New name' })],
      cursor: '2026-12-28T10:00:00.000Z|l-b', more: false,
    }]);
    const res = await pullRacketLandChanges(db, { collection: 'padel_africa_leads', apiKey: 'k', baseUrl: 'https://racket.land/', fetchFn });
    expect(res).toMatchObject({ ok: true, pages: 1, totalFound: 2, inserted: 1, updated: 1, cursor: '2026-12-28T10:00:00.000Z|l-b' });
    expect(urls).toEqual(['https://racket.land/api/machine/catalog?view=changes']);
    expect(headers[0]['x-api-key']).toBe('k');
    const [b, a] = db.store.padel_africa_leads;
    expect(a).toMatchObject({ id: 8, entity_name: 'Club l-a', kanbanColumn: 'DISCOVERED', externalSource: { listingId: 'l-a', listingVisible: true } });
    expect(b).toMatchObject({ entity_name: 'New name', kanbanColumn: 'CONTACTED', notes: 'call back Monday', contact_phone: '+36 30 111 2222' });
    expect(db.store[CURSORS_COLLECTION][0]).toMatchObject({ _id: RACKET_LAND_CURSOR_ID, cursor: '2026-12-28T10:00:00.000Z|l-b' });
  });

  it('a hidden listing only marks its lead and never creates one', async () => {
    const db = makeDb({ padel_africa_leads: [{ _id: 'x', id: 1, entity_name: 'Club', externalSource: { listingId: 'l-a' } }] });
    const { fetchFn } = feed([{ listings: [{ id: 'l-a', updatedAt: 't1', visible: false }, { id: 'l-z', updatedAt: 't2', visible: false }], cursor: 't2|l-z', more: false }]);
    const res = await pullRacketLandChanges(db, { collection: 'padel_africa_leads', apiKey: 'k', fetchFn });
    expect(res).toMatchObject({ hidden: 1, inserted: 0 });
    expect(db.store.padel_africa_leads).toHaveLength(1);
    expect(db.store.padel_africa_leads[0]).toMatchObject({ entity_name: 'Club', externalSource: { listingVisible: false } });
  });

  it('stops between pages at its deadline and keeps the place for the next run', async () => {
    const db = makeDb();
    const { fetchFn, urls } = feed([
      { listings: [visible('l-1')], cursor: 't1|l-1', more: true },
      { listings: [visible('l-2')], cursor: 't2|l-2', more: false },
    ]);
    const res = await pullRacketLandChanges(db, { collection: 'padel_africa_leads', apiKey: 'k', fetchFn, deadline: Date.now() - 1 });
    expect(urls).toHaveLength(1);
    expect(res).toMatchObject({ ok: true, pages: 1, more: true, cursor: 't1|l-1', inserted: 1 });
  });

  it('follows more pages from the stored cursor and stops when the feed fails, keeping the last good cursor', async () => {
    const db = makeDb({ [CURSORS_COLLECTION]: [{ _id: RACKET_LAND_CURSOR_ID, cursor: 't0|l-0' }] });
    const { fetchFn, urls } = feed([
      { listings: [visible('l-1')], cursor: 't1|l-1', more: true },
      { status: 401, body: { error: 'unauthorized' } },
    ]);
    const res = await pullRacketLandChanges(db, { collection: 'padel_africa_leads', apiKey: 'k', baseUrl: 'https://racket.land', fetchFn });
    expect(urls).toEqual([
      'https://racket.land/api/machine/catalog?view=changes&after=t0%7Cl-0',
      'https://racket.land/api/machine/catalog?view=changes&after=t1%7Cl-1',
    ]);
    expect(res).toMatchObject({ ok: false, pages: 1, inserted: 1, cursor: 't1|l-1' });
    expect(res.errors[0]).toContain('401');
    expect(db.store[CURSORS_COLLECTION][0].cursor).toBe('t1|l-1');
  });
});
