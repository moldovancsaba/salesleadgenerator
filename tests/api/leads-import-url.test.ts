import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/leads/import/route';
import { buildFingerprint } from '../../lib/fingerprint';

vi.mock('@/lib/mongodb', () => ({
  isMongoConfigured: vi.fn(() => true),
  getClientPromise: vi.fn(async () => ({ db: () => ({ collection: () => collection }) })),
}));
vi.mock('@/app/lib/brand', () => ({
  resolveBrand: vi.fn(async (b: string) => b),
  getBrandConfig: vi.fn(async () => ({ label: 'Test', dbCollection: 'leads_test' })),
}));
vi.mock('@/lib/require-brand-access-api', () => ({ requireBrandAccessApi: vi.fn(async () => null) }));
vi.mock('@/app/lib/ticket-size-store', () => ({ computeTicketSizeForLead: vi.fn(async () => undefined) }));

interface StoredLead {
  entity_name: string;
  url: string;
  region: string;
  fingerprint: string;
}

let stored: StoredLead[] = [];
const collection = {
  findOne: vi.fn(async (query: { $or: Array<{ fingerprint?: string }> }) =>
    stored.find(lead => query.$or.some(clause => clause.fingerprint === lead.fingerprint)) ?? null),
  countDocuments: vi.fn(async () => stored.length),
  insertOne: vi.fn(async (doc: StoredLead) => { stored.push(doc); }),
};

async function importLead(lead: Record<string, unknown>) {
  const response = await POST(new NextRequest('http://localhost/api/leads/import', {
    method: 'POST',
    body: JSON.stringify({ brand: 'test', leads: [lead] }),
  }));
  return response.json();
}

beforeEach(() => { stored = []; });

describe('POST /api/leads/import website address (issue 430)', () => {
  it.each([
    ['missing', {}],
    ['empty', { url: '' }],
    ['only spaces', { url: '   ' }],
  ])('keeps the address empty when it is %s', async (_case, input) => {
    const result = await importLead({ entity_name: 'Example Partner Kft.', country: 'HU', ...input });

    expect(result).toMatchObject({ created: 1, errors: [] });
    expect(stored[0].url).toBe('');
  });

  it('stores a given address as sent, without outer spaces', async () => {
    await importLead({ entity_name: 'Example Partner Kft.', country: 'HU', url: ' https://partner.example/hu ' });

    expect(stored[0].url).toBe('https://partner.example/hu');
  });

  it('builds the fingerprint from the stored address and finds the lead again', async () => {
    const lead = { entity_name: 'Example Partner Kft.', country: 'HU' };
    await importLead(lead);
    const second = await importLead(lead);

    expect(stored[0].fingerprint).toBe(buildFingerprint('Example Partner Kft.', '', stored[0].region));
    expect(second).toMatchObject({ created: 0, skipped: 1 });
    expect(stored).toHaveLength(1);
  });
});
