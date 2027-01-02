import { describe, it, expect } from 'vitest';
import { hubExclusionError, loadHubExcludedBrands, pruneHubExcluded, type Hub } from '../../lib/hubs';
import { runHubLeadsTick } from '../../lib/hub-leads';
import { runHubLinkTick } from '../../lib/hub-organisations';
import { offerCandidatesToRacketLand } from '../../lib/racket-land-candidates';

// Issue #432 — hub exclusion: a brand flagged in its own client config can
// never be a hub home or member, and the copy ticks prune it both ways.

const member = (brand: string) => ({
  brand, sendLeads: true, receiveLeads: true, sharePeople: true, getPeople: true, giveLeads: true, getLeadSports: [],
});

const hub = (homeBrand: string, members: string[]): Hub => ({
  slug: 'sport', name: 'Sport hub', industry: 'sport', homeBrand,
  members: members.map(member), sharedTerms: [],
});

describe('hubExclusionError', () => {
  it('is null when no involved brand is excluded', () => {
    expect(hubExclusionError(hub('sport-listing', ['seyu']), new Set(['zmb']))).toBeNull();
    expect(hubExclusionError(hub('sport-listing', ['seyu']), new Set())).toBeNull();
  });

  it('names an excluded member', () => {
    expect(hubExclusionError(hub('sport-listing', ['seyu', 'zmb']), new Set(['zmb'])))
      .toContain('zmb');
  });

  it('names an excluded home brand', () => {
    expect(hubExclusionError(hub('zmb', ['seyu']), new Set(['zmb']))).toContain('zmb');
  });
});

/**
 * Minimal stand-in for the reads the exclusion loader and the copy ticks make
 * before their guard: `brands` serves the given docs (or throws), every other
 * collection reads empty (so loadHubs falls back to the built-in hubs).
 */
function fakeDb(brandsDocs: any[] | 'throws') {
  const db: any = {
    command: async () => ({ dataSize: 0, indexSize: 0 }),
    collection(name: string) {
      return {
        createIndex: async () => 'ok',
        find: (filter: any = {}) => {
          if (name === 'brands') {
            if (brandsDocs === 'throws') throw new Error('brand store unreadable');
            const rows = brandsDocs.filter((d) => !('hubExcluded' in filter) || d.hubExcluded === filter.hubExcluded);
            return { toArray: async () => rows };
          }
          return { toArray: async () => [] };
        },
      };
    },
  };
  return db;
}

describe('loadHubExcludedBrands', () => {
  it('returns the slugs whose own doc flags them excluded', async () => {
    const db = fakeDb([{ slug: 'zmb', hubExcluded: true }, { slug: 'seyu' }, { slug: 'dvsc', hubExcluded: false }]);
    expect(await loadHubExcludedBrands(db)).toEqual(new Set(['zmb']));
  });

  it('returns an empty set when nothing is excluded', async () => {
    expect(await loadHubExcludedBrands(fakeDb([{ slug: 'seyu' }]))).toEqual(new Set());
  });

  it('returns null when the brand store cannot be read, so callers fail closed', async () => {
    expect(await loadHubExcludedBrands(fakeDb('throws'))).toBeNull();
  });
});

describe('copy paths fail closed when exclusion settings are unreadable', () => {
  const noCollection = async () => null;

  it('the leads tick copies nothing and reports the early stop', async () => {
    const summary = await runHubLeadsTick(fakeDb('throws'), noCollection, { until: Date.now() + 60_000 });
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.copied).toEqual({});
    expect(summary.refreshed).toBe(0);
  });

  it('the organisation link tick links nothing and reports the early stop', async () => {
    const summary = await runHubLinkTick(fakeDb('throws'), noCollection);
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.linked).toBe(0);
    expect(summary.created).toBe(0);
  });

  it('the racket.land candidate offers send nothing and fail the run', async () => {
    const result = await offerCandidatesToRacketLand(fakeDb('throws'), noCollection, { authHeaders: { 'x-api-key': 'test' } });
    expect(result.ok).toBe(false);
    expect(result.sent).toBe(0);
    expect(result.errors.join(' ')).toContain('exclusion');
  });
});

describe('pruneHubExcluded', () => {
  it('returns the hubs untouched when nothing is excluded', () => {
    const hubs = [hub('sport-listing', ['seyu'])];
    expect(pruneHubExcluded(hubs, new Set())).toBe(hubs);
  });

  it('drops an excluded member but keeps the hub and its other members', () => {
    const [out] = pruneHubExcluded([hub('sport-listing', ['seyu', 'zmb'])], new Set(['zmb']));
    expect(out.homeBrand).toBe('sport-listing');
    expect(out.members.map((m) => m.brand)).toEqual(['seyu']);
  });

  it('removes a hub whose home brand is excluded', () => {
    expect(pruneHubExcluded([hub('zmb', ['seyu'])], new Set(['zmb']))).toEqual([]);
  });
});
