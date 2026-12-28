import { describe, it, expect } from 'vitest';
import { orgKeysForLead, linkLeadToHub, runHubLinkTick, HUB_ORGS_COLLECTION } from '../../lib/hub-organisations';
import { DEFAULT_HUBS } from '../../lib/hubs';

function get(doc: any, path: string) {
  return path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc);
}

function matches(doc: any, filter: any): boolean {
  return Object.entries(filter).every(([key, cond]: [string, any]) => {
    const value = get(doc, key);
    if (cond && typeof cond === 'object' && '$in' in cond) {
      return Array.isArray(value) ? value.some((v) => cond.$in.includes(v)) : cond.$in.includes(value);
    }
    if (cond && typeof cond === 'object' && '$exists' in cond) return (value !== undefined) === cond.$exists;
    return value === cond;
  });
}

function makeDb(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = { ...seed };
  return {
    store,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = store[name];
      const cursor = (rows: any[]) => ({
        sort: () => cursor([...rows].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))),
        limit: (n: number) => cursor(rows.slice(0, n)),
        toArray: async () => rows,
      });
      const self: any = {
        createIndex: async () => 'ok',
        find: (filter: any = {}) => cursor(docs.filter((d) => matches(d, filter))),
        findOne: async (filter: any) => docs.find((d) => matches(d, filter)) || null,
        insertOne: async (doc: any) => { docs.push(doc); return { acknowledged: true }; },
        bulkWrite: async (ops: any[]) => {
          for (const op of ops) {
            if (op.insertOne) docs.push(op.insertOne.document);
            if (op.updateOne) await (self as any).updateOne(op.updateOne.filter, op.updateOne.update);
          }
          return { ok: 1 };
        },
        updateOne: async (filter: any, update: any) => {
          const doc = docs.find((d) => matches(d, filter));
          if (!doc) return { acknowledged: true };
          for (const [k, v] of Object.entries(update.$set || {})) {
            const parts = k.split('.');
            let o = doc;
            for (const p of parts.slice(0, -1)) o = o[p] = o[p] || {};
            o[parts[parts.length - 1]] = v;
          }
          for (const [k, v] of Object.entries(update.$addToSet || {}) as [string, any][]) {
            doc[k] = doc[k] || [];
            const items = v && typeof v === 'object' && '$each' in v ? v.$each : [v];
            for (const item of items) {
              if (!doc[k].some((x: any) => JSON.stringify(x) === JSON.stringify(item))) doc[k].push(item);
            }
          }
          return { acknowledged: true };
        },
      };
      return self;
    },
  } as any;
}

const sport = DEFAULT_HUBS[0];

describe('organisation keys (issue #409)', () => {
  it('uses the listing id first, then the website host without www', () => {
    expect(orgKeysForLead({
      url: 'https://www.TennisClub.example/contact',
      externalSource: { source: 'padel-africa-directory', listingId: 'l-42' },
    })).toEqual(['listing:padel-africa-directory:l-42', 'domain:tennisclub.example']);
  });

  it('never uses a shared host or a chain branch page as a whole-site key', () => {
    expect(orgKeysForLead({ url: 'https://facebook.com/someclub' })).toEqual(['page:facebook.com/someclub']);
    expect(orgKeysForLead({ url: 'https://facebook.com/' })).toEqual([]);
    expect(orgKeysForLead({ url: 'https://chain.example/locations/budapest' })).toEqual(['page:chain.example/locations/budapest']);
  });

  it('has no key without a website or listing: a name alone never matches', () => {
    expect(orgKeysForLead({ entity_name: 'City Tennis Club' })).toEqual([]);
    expect(orgKeysForLead({ url: 'not a url' })).toEqual([]);
  });
});

describe('linking leads to one organisation (issue #409)', () => {
  it('the same website in two clients gives the same organisation id', async () => {
    const db = makeDb();
    const a = await linkLeadToHub(db, sport, 'seyu', { _id: 's1', url: 'https://club.example', entity_name: 'Club', country: 'hu' });
    const b = await linkLeadToHub(db, sport, 'bozsik', { _id: 'b1', url: 'http://www.club.example/about', entity_name: 'Club SE' });
    expect(a.created).toBe(true);
    expect(b).toEqual({ hubOrgId: a.hubOrgId, created: false, possibleSame: [] });
    const org = db.store[HUB_ORGS_COLLECTION][0];
    expect(org.members).toEqual([{ brand: 'seyu', leadId: 's1' }, { brand: 'bozsik', leadId: 'b1' }]);
    expect(org.names).toEqual(['Club', 'Club SE']);
    expect(org.countries).toEqual(['HU']);
  });

  it('two leads with the same name and no website stay apart', async () => {
    const db = makeDb();
    const a = await linkLeadToHub(db, sport, 'seyu', { _id: 's1', entity_name: 'City Tennis Club' });
    const b = await linkLeadToHub(db, sport, 'bozsik', { _id: 'b1', entity_name: 'City Tennis Club' });
    expect(a.hubOrgId).not.toBe(b.hubOrgId);
  });

  it('a lead whose keys point at two organisations joins the oldest and records the other for review', async () => {
    const db = makeDb({
      [HUB_ORGS_COLLECTION]: [
        { hubOrgId: 'org_old', hub: 'sport', keys: ['listing:padel-africa-directory:l-1'], members: [], createdAt: '2026-01-01' },
        { hubOrgId: 'org_new', hub: 'sport', keys: ['domain:club.example'], members: [], createdAt: '2026-06-01' },
      ],
    });
    const res = await linkLeadToHub(db, sport, 'racket-land', {
      _id: 'r1', url: 'https://club.example', externalSource: { source: 'padel-africa-directory', listingId: 'l-1' },
    });
    expect(res).toEqual({ hubOrgId: 'org_old', created: false, possibleSame: ['org_new'] });
  });

  it('a batch costs one read and one write, and leads in the same batch share a new organisation', async () => {
    const db = makeDb();
    const calls = { find: 0, bulk: 0 };
    const coll = db.collection(HUB_ORGS_COLLECTION);
    const find = coll.find; const bulk = coll.bulkWrite;
    db.collection = ((orig: any) => (name: string) => {
      const c = orig.call(db, name);
      if (name !== HUB_ORGS_COLLECTION) return c;
      return { ...c, find: (...a: any[]) => { calls.find += 1; return c.find(...a); }, bulkWrite: (...a: any[]) => { calls.bulk += 1; return c.bulkWrite(...a); } };
    })(db.collection);
    void find; void bulk;
    const { linkLeadsToHub } = await import('../../lib/hub-organisations');
    const res = await linkLeadsToHub(db, sport, 'seyu', [
      { _id: 's1', url: 'https://club.example' },
      { _id: 's2', url: 'https://www.club.example/x' },
      { _id: 's3', entity_name: 'No site' },
    ]);
    expect(calls).toEqual({ find: 1, bulk: 1 });
    expect(res[0].created).toBe(true);
    expect(res[1]).toEqual({ hubOrgId: res[0].hubOrgId, created: false, possibleSame: [] });
    expect(res[2].hubOrgId).not.toBe(res[0].hubOrgId);
    expect(db.store[HUB_ORGS_COLLECTION]).toHaveLength(2);
    expect(db.store[HUB_ORGS_COLLECTION][0].members).toEqual([{ brand: 'seyu', leadId: 's1' }, { brand: 'seyu', leadId: 's2' }]);
  });

  it('the tick stops between chunks once its time budget is spent', async () => {
    const db = makeDb({ seyu_leads: [{ _id: 's1', url: 'https://a.example' }] });
    const summary = await runHubLinkTick(db, async (b) => (b === 'seyu' ? 'seyu_leads' : null), 2000, -1);
    expect(summary).toMatchObject({ linked: 0, stoppedEarly: true });
  });

  it('the hourly tick links unlinked leads of every hub client and skips clients outside the hub', async () => {
    const db = makeDb({
      leads: [{ _id: 'sl1', url: 'https://club.example' }],
      seyu_leads: [{ _id: 's1', url: 'https://club.example' }, { _id: 's2', url: 'https://other.example', hubOrgIds: { sport: 'org_x' } }],
      padel_africa_leads: [{ _id: 'r1', url: 'https://venue.example' }],
      dvsc_leads: [{ _id: 'd1', url: 'https://club.example' }],
    });
    const collections: Record<string, string> = {
      'sport-listing': 'leads', seyu: 'seyu_leads', 'racket-land': 'padel_africa_leads', dvsc: 'dvsc_leads',
    };
    const summary = await runHubLinkTick(db, async (b) => collections[b] || null);
    expect(summary.linked).toBe(3);
    expect(summary.created).toBe(2);
    expect(db.store.leads[0].hubOrgIds.sport).toBe(db.store.seyu_leads[0].hubOrgIds.sport);
    expect(db.store.seyu_leads[1].hubOrgIds.sport).toBe('org_x');
    expect(db.store.dvsc_leads[0].hubOrgIds).toBeUndefined();
  });
});

describe('largestHubOrganisations (issue 414)', () => {
  it('reports totals and the largest organisations with member counts per client, count-only', async () => {
    const { largestHubOrganisations } = await import('../../lib/hub-organisations');
    const calls: any[] = [];
    const db: any = {
      collection: () => ({
        aggregate: (pipeline: any[]) => {
          calls.push(pipeline);
          const grouped = pipeline.some((st) => st.$group);
          return { toArray: async () => grouped
            ? [{ organisations: 10, over5Members: 1, leadsInOver5: 40, peopleInOver5: 300 }]
            : [{ hubOrgId: 'org_big', members: 40, people: 300, keys: ['domain:erasmus-plus.ec.europa.eu'], memberBrands: ['bozsik', 'bozsik', 'seyu'] }] };
        },
      }),
    };
    const r = await largestHubOrganisations(db);
    expect(r).toMatchObject({ organisations: 10, over5Members: 1, leadsInOver5: 40, peopleInOver5: 300 });
    expect(r.top[0]).toEqual({ hubOrgId: 'org_big', members: 40, people: 300, keys: ['domain:erasmus-plus.ec.europa.eu'], brands: { bozsik: 2, seyu: 1 } });
    expect(calls).toHaveLength(2);
  });
});
