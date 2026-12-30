import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HUBS, normalizeHub, hubPeers, sharedTermsFor, loadHubs, hubPeerBrandValues, saveHub,
} from '../../lib/hubs';
import { isRecipientSuppressed, isPhoneSuppressed } from '../../lib/suppression';
import { getForbiddenTermsFor } from '../../app/lib/brand';

// Minimal in-memory Db: equality, $in on `brand`/`slug`, `aliases` membership,
// $or of {kind,target}, and the expiry clause the suppression queries send.
function matches(doc: any, filter: any): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or') {
      if (!(cond as any[]).some((c) => matches(doc, c))) return false;
    } else if (key === '$and') {
      if (!(cond as any[]).every((c) => matches(doc, c))) return false;
    } else if (cond && typeof cond === 'object' && '$in' in (cond as any)) {
      if (!(cond as any).$in.includes(doc[key])) return false;
    } else if (cond && typeof cond === 'object' && '$exists' in (cond as any)) {
      if ((key in doc) !== (cond as any).$exists) return false;
    } else if (cond && typeof cond === 'object' && '$gt' in (cond as any)) {
      if (!(doc[key] > (cond as any).$gt)) return false;
    } else if (key === 'aliases') {
      if (!Array.isArray(doc.aliases) || !doc.aliases.includes(cond)) return false;
    } else if (cond === null) {
      if (doc[key] !== null && doc[key] !== undefined) return false;
    } else if (doc[key] !== cond) {
      return false;
    }
  }
  return true;
}

function makeDb(seed: Record<string, any[]> = {}) {
  const store: Record<string, any[]> = { ...seed };
  return {
    store,
    collection(name: string) {
      store[name] = store[name] || [];
      const docs = store[name];
      return {
        createIndex: async () => 'ok',
        find: (filter: any = {}) => ({ toArray: async () => docs.filter((d) => matches(d, filter)) }),
        findOne: async (filter: any) => docs.find((d) => matches(d, filter)) || null,
        updateOne: async (filter: any, update: any, opts?: any) => {
          const i = docs.findIndex((d) => matches(d, filter));
          if (i >= 0) {
            if (update.$set) docs[i] = { ...docs[i], ...update.$set };
          } else if (opts?.upsert) {
            docs.push({ ...filter, ...(update.$setOnInsert || {}), ...(update.$set || {}) });
          }
          return { acknowledged: true };
        },
      };
    },
  } as any;
}

const BRANDS = [
  { slug: 'sport-listing', aliases: ['sport-listing', 'cogmap'] },
  { slug: 'seyu', aliases: ['seyu'] },
  { slug: 'racket-land', aliases: ['racket-land', 'padel-africa'] },
  { slug: 'bozsik', aliases: ['bozsik'] },
  { slug: 'dvsc', aliases: ['dvsc'] },
];

function bounce(brand: string, target: string, kind = 'email') {
  return { brand, tenantId: 'default', kind, target, reason: 'bounced', createdAt: '2026-12-28T00:00:00.000Z', expiresAt: null };
}

describe('hub configuration (issue 408)', () => {
  it('ships one Sport hub: home sport-listing, members seyu, racket-land, bozsik; DVSC is not in it', () => {
    expect(DEFAULT_HUBS).toHaveLength(1);
    const sport = DEFAULT_HUBS[0];
    expect(sport.homeBrand).toBe('sport-listing');
    expect(sport.members.map((m) => m.brand)).toEqual(['seyu', 'racket-land', 'bozsik']);
    expect(hubPeers(DEFAULT_HUBS, 'dvsc')).toEqual([]);
    expect(hubPeers(DEFAULT_HUBS, 'seyu').sort()).toEqual(['bozsik', 'racket-land', 'sport-listing']);
  });

  it('normalizes input: drops the home client and duplicates from members, switches default to on', () => {
    const res = normalizeHub({
      slug: 'Sport', name: ' Sport hub ', industry: 'Sport', homeBrand: 'sport-listing',
      members: [{ brand: 'seyu', sharePeople: false }, { brand: 'seyu' }, { brand: 'sport-listing' }],
      sharedTerms: ['Tennis', 'tennis', ' padel '],
    });
    expect('hub' in res && res.hub).toEqual({
      slug: 'sport', name: 'Sport hub', industry: 'sport', homeBrand: 'sport-listing',
      // An older saved member with no getPeople follows sharePeople (issue 416).
      members: [{ brand: 'seyu', sendLeads: true, receiveLeads: true, sharePeople: false, getPeople: false, giveLeads: true, getLeadSports: [] }],
      sharedTerms: ['tennis', 'padel'],
    });
    const split = normalizeHub({ slug: 'sport', name: 'n', industry: 'i', homeBrand: 'h', members: [{ brand: 'seyu', sharePeople: false, getPeople: true }] });
    expect('hub' in split && split.hub.members[0]).toMatchObject({ sharePeople: false, getPeople: true });
    expect(normalizeHub({ slug: 'x', name: 'n', industry: 'i', homeBrand: 'h' })).toEqual({ error: expect.any(String) });
    expect(normalizeHub({ slug: 'ok', name: '', industry: 'i', homeBrand: 'h' })).toEqual({ error: 'name is required' });
  });

  it('uses the built-in hubs while nothing is saved, and the saved ones afterwards', async () => {
    const db = makeDb();
    expect(await loadHubs(db)).toEqual({ hubs: DEFAULT_HUBS, persisted: false });
    const edited = { ...DEFAULT_HUBS[0], members: DEFAULT_HUBS[0].members.filter((m) => m.brand !== 'bozsik') };
    await saveHub(db, edited, 'owner@example.com');
    const after = await loadHubs(db);
    expect(after.persisted).toBe(true);
    expect(after.hubs[0].members.map((m) => m.brand)).toEqual(['seyu', 'racket-land']);
    expect(after.hubs[0].updatedBy).toBe('owner@example.com');
  });

  it('shared words belong only to members', () => {
    expect(sharedTermsFor(DEFAULT_HUBS, 'bozsik')).toContain('tennis');
    expect(sharedTermsFor(DEFAULT_HUBS, 'dvsc')).toEqual([]);
  });
});

describe('one do-not-contact list across the hub (issue 408)', () => {
  it('peer brand values include aliases and resolve an alias caller to its client', async () => {
    const db = makeDb({ brands: BRANDS });
    const fromSeyu = await hubPeerBrandValues(db, 'seyu');
    expect(fromSeyu).toEqual(expect.arrayContaining(['sport-listing', 'cogmap', 'racket-land', 'padel-africa', 'bozsik']));
    expect(fromSeyu).not.toContain('seyu');
    const fromAlias = await hubPeerBrandValues(db, 'cogmap');
    expect(fromAlias).not.toContain('sport-listing');
    expect(fromAlias).toContain('seyu');
    expect(await hubPeerBrandValues(db, 'dvsc')).toEqual([]);
  });

  it('a bounce in one member blocks the address for every member, not for clients outside the hub', async () => {
    const db = makeDb({ brands: BRANDS, suppressed_recipients: [bounce('padel-africa', 'coach@club.example')] });
    for (const brand of ['seyu', 'bozsik', 'sport-listing']) {
      const res = await isRecipientSuppressed(db, brand, 'default', 'Coach@Club.example');
      expect(res).toEqual({ suppressed: true, reason: 'bounced', sharedFrom: 'padel-africa' });
    }
    expect(await isRecipientSuppressed(db, 'dvsc', 'default', 'coach@club.example')).toEqual({ suppressed: false });
  });

  it('a WhatsApp STOP in one member blocks the number for the others', async () => {
    const db = makeDb({ brands: BRANDS, suppressed_recipients: [bounce('bozsik', '+36301234567', 'phone')] });
    const res = await isPhoneSuppressed(db, 'seyu', 'default', '+36 30 123 4567');
    expect(res.suppressed).toBe(true);
    expect(res.sharedFrom).toBe('bozsik');
  });

  it('the client\'s own entry still answers first, without a hub lookup result', async () => {
    const db = makeDb({ brands: BRANDS, suppressed_recipients: [bounce('seyu', 'a@b.example')] });
    expect(await isRecipientSuppressed(db, 'seyu', 'default', 'a@b.example')).toEqual({ suppressed: true, reason: 'bounced' });
  });

  it('an expired peer entry does not block', async () => {
    const db = makeDb({
      brands: BRANDS,
      suppressed_recipients: [{ ...bounce('bozsik', 'old@club.example'), expiresAt: '2026-01-01T00:00:00.000Z' }],
    });
    expect(await isRecipientSuppressed(db, 'seyu', 'default', 'old@club.example', new Date('2026-12-28'))).toEqual({ suppressed: false });
  });
});

describe('shared industry words (issue 408)', () => {
  it('lets hub members use sport words but keeps brand names forbidden', async () => {
    const seyu = await getForbiddenTermsFor('seyu');
    expect(seyu).not.toContain('tennis');
    expect(seyu).not.toContain('padel');
    expect(seyu).toContain('racket.land');
    expect(seyu).toContain('padel africa');
  });

  it('leaves clients outside the hub unchanged', async () => {
    expect(await getForbiddenTermsFor('dvsc')).toEqual(expect.arrayContaining(['tennis', 'padel', 'racket.land']));
  });
});
