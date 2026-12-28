import { describe, it, expect } from 'vitest';
import { offerCandidatesToRacketLand, candidateText, couldBeVenue } from '../../lib/racket-land-candidates';
import { HUB_ORGS_COLLECTION } from '../../lib/hub-organisations';

function get(doc: any, path: string) {
  return path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), doc);
}
function matches(doc: any, filter: any): boolean {
  return Object.entries(filter).every(([key, cond]: [string, any]) => {
    if (key === '$or') return cond.some((f: any) => matches(doc, f));
    const value = get(doc, key);
    if (cond && typeof cond === 'object' && '$exists' in cond) return (value !== undefined) === cond.$exists;
    if (cond && typeof cond === 'object' && '$type' in cond) return typeof value === cond.$type;
    if (cond && typeof cond === 'object' && '$in' in cond) return Array.isArray(value) ? value.some((v) => cond.$in.includes(v)) : cond.$in.includes(value);
    return value === cond;
  });
}
function makeDb(seed: Record<string, any[]>) {
  const store: Record<string, any[]> = { ...seed };
  return {
    store,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = store[name];
      return {
        find: (filter: any) => ({ toArray: async () => docs.filter((d) => matches(d, filter)) }),
        findOne: async (filter: any) => docs.find((d) => matches(d, filter)) || null,
        updateOne: async (filter: any, update: any) => {
          const doc = docs.find((d) => matches(d, filter));
          if (doc) Object.assign(doc, update.$set);
          return { acknowledged: true };
        },
      };
    },
  } as any;
}

const lead = (id: string, extra: any = {}) => ({
  _id: id, entity_name: `Club ${id}`, url: `https://${id}.example`, address: 'Fő utca 1, Budapest', country: 'HU',
  sportCode: 'tennis', hubOrgIds: { sport: `org_${id}` },
  contacts: [{ name: 'Private Person', email: 'person@example.com', phone: '+36 30 000 0000' }],
  contact_phone: '+36 30 000 0000', general_contact: 'person@example.com', notes: 'met at a fair', kanbanColumn: 'NEGOTIATION',
  ...extra,
});

function setup(leads: Record<string, any[]>, orgs: any[]) {
  return makeDb({ ...leads, [HUB_ORGS_COLLECTION]: orgs });
}
const collections: Record<string, string> = { 'sport-listing': 'leads', seyu: 'seyu_leads', bozsik: 'bozsik_leads', 'racket-land': 'padel_africa_leads' };

function fakeFetch(statuses: number[], body: any = {}) {
  const calls: any[] = [];
  const fetchFn = (async (url: string, init: any) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    const status = statuses.shift() ?? 201;
    return { ok: status < 300, status, json: async () => body };
  }) as any;
  return { fetchFn, calls };
}

describe('sales finds → racket.land candidates', () => {
  it('sends business facts only: no person, email, phone, notes or stage', async () => {
    const db = setup({ seyu_leads: [lead('a')] }, [{ hubOrgId: 'org_a', keys: ['domain:a.example'] }]);
    const { fetchFn, calls } = fakeFetch([201]);
    const res = await offerCandidatesToRacketLand(db, async (b) => collections[b] || null, { apiKey: 'k', baseUrl: 'https://racket.land', fetchFn });
    expect(res).toMatchObject({ ok: true, sent: 1 });
    expect(calls[0].url).toBe('https://racket.land/api/ingest');
    expect(calls[0].body).toEqual({
      id: 'slg-org_a', sourceUrl: 'https://a.example', sourcePool: 'ingest',
      sourceText: 'Name: Club a\nWebsite: https://a.example\nAddress: Fő utca 1, Budapest\nCountry: HU\nSport: tennis',
    });
    const sent = JSON.stringify(calls[0].body);
    for (const secret of ['Private Person', 'person@example.com', '+36 30', 'met at a fair', 'NEGOTIATION']) expect(sent).not.toContain(secret);
    expect(db.store[HUB_ORGS_COLLECTION][0].racketLand).toMatchObject({ cardId: 'slg-org_a', fromBrand: 'seyu' });
  });

  it('skips listings already on racket.land, already sent, other sports, shared pages and Racket Land itself', async () => {
    const db = setup({
      seyu_leads: [lead('listed'), lead('sent'), lead('football', { sportCode: 'football' }), lead('fb', { url: 'https://facebook.com/club' })],
      padel_africa_leads: [lead('own')],
    }, [
      { hubOrgId: 'org_listed', keys: ['listing:padel-africa-directory:l-1', 'domain:listed.example'] },
      { hubOrgId: 'org_sent', keys: ['domain:sent.example'], racketLand: { cardId: 'slg-org_sent' } },
      { hubOrgId: 'org_football', keys: ['domain:football.example'] },
      { hubOrgId: 'org_fb', keys: ['page:facebook.com/club'] },
      { hubOrgId: 'org_own', keys: ['domain:own.example'] },
    ]);
    const { fetchFn, calls } = fakeFetch([]);
    const res = await offerCandidatesToRacketLand(db, async (b) => collections[b] || null, { apiKey: 'k', fetchFn });
    expect(calls).toEqual([]);
    expect(res).toMatchObject({ ok: true, sent: 0, considered: 0 });
  });

  it('offers no lead whose recorded kind is not a place to play; a lead with no kind is offered', async () => {
    const db = setup({
      seyu_leads: [lead('fed', { orgTypeCode: 'federation' }), lead('tour', { orgTypeCode: 'tournament' }),
        lead('brand', { orgTypeCode: undefined, classificationTags: ['#type:brand'] }),
        lead('club', { orgTypeCode: 'club' }), lead('plain'), lead('unk', { orgTypeCode: 'unknown' })],
    }, ['fed', 'tour', 'brand', 'club', 'plain', 'unk'].map((id) => ({ hubOrgId: `org_${id}`, keys: [`domain:${id}.example`] })));
    const { fetchFn, calls } = fakeFetch([]);
    const res = await offerCandidatesToRacketLand(db, async (b) => collections[b] || null, { apiKey: 'k', fetchFn });
    expect(calls.map((c) => c.body.id).sort()).toEqual(['slg-org_club', 'slg-org_plain', 'slg-org_unk']);
    expect(res).toMatchObject({ ok: true, sent: 3, notVenues: 3 });
    expect(couldBeVenue({ orgTypeCode: 'academy' })).toBe(true);
    expect(couldBeVenue({ classificationTags: ['#sport:tennis', '#type:league'] })).toBe(false);
  });

  it('a tag names the sport when the sport code does not', () => {
    expect(candidateText({ entity_name: 'X' }, 'squash')).toBe('Name: X\nSport: squash');
  });

  it('stops at once when the website fences its old write path, and sends nothing without a key', async () => {
    const db = setup({ seyu_leads: [lead('a'), lead('b')] }, [{ hubOrgId: 'org_a', keys: ['domain:a.example'] }, { hubOrgId: 'org_b', keys: ['domain:b.example'] }]);
    const fenced = fakeFetch([409], { code: 'SCOPED_OPERATION_REQUIRED' });
    const res = await offerCandidatesToRacketLand(db, async (b) => collections[b] || null, { apiKey: 'k', fetchFn: fenced.fetchFn });
    expect(fenced.calls).toHaveLength(1);
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toContain('SCOPED_OPERATION_REQUIRED');
    expect(db.store[HUB_ORGS_COLLECTION][0].racketLand).toBeUndefined();

    const none = fakeFetch([]);
    const off = await offerCandidatesToRacketLand(db, async (b) => collections[b] || null, { apiKey: '', fetchFn: none.fetchFn });
    expect(off).toMatchObject({ configured: false, sent: 0 });
    expect(none.calls).toEqual([]);
  });
});
