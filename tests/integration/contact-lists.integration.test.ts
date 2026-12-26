import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { startTestMongo, stopTestMongo } from './helpers/mongo-test-server';

const requireBrandAccessApiMock = vi.fn();
vi.mock('@/lib/require-brand-access-api', () => ({
  requireBrandAccessApi: (...args: any[]) => requireBrandAccessApiMock(...args),
}));

vi.mock('@/lib/session', () => ({
  resolveSessionFromIdToken: async () => ({ sub: 'u1', email: 'rep@seyuselfies.com' }),
}));

let mongod: MongoMemoryServer;
let LISTS_GET: typeof import('../../app/api/contact-lists/route').GET;
let LISTS_POST: typeof import('../../app/api/contact-lists/route').POST;
let LIST_GET: typeof import('../../app/api/contact-lists/[id]/route').GET;
let LIST_DELETE: typeof import('../../app/api/contact-lists/[id]/route').DELETE;
let ROWS_POST: typeof import('../../app/api/contact-lists/[id]/rows/route').POST;
let APPLY_POST: typeof import('../../app/api/contact-lists/[id]/apply/route').POST;
let REVERT_POST: typeof import('../../app/api/contact-lists/[id]/revert/route').POST;
let CANDIDATES_GET: typeof import('../../app/api/contact-lists/[id]/candidates/route').GET;
let CANDIDATES_POST: typeof import('../../app/api/contact-lists/[id]/candidates/route').POST;

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

beforeAll(async () => {
  mongod = await startTestMongo();
  ({ GET: LISTS_GET, POST: LISTS_POST } = await import('../../app/api/contact-lists/route'));
  ({ GET: LIST_GET, DELETE: LIST_DELETE } = await import('../../app/api/contact-lists/[id]/route'));
  ({ POST: ROWS_POST } = await import('../../app/api/contact-lists/[id]/rows/route'));
  ({ POST: APPLY_POST } = await import('../../app/api/contact-lists/[id]/apply/route'));
  ({ POST: REVERT_POST } = await import('../../app/api/contact-lists/[id]/revert/route'));
  ({ GET: CANDIDATES_GET, POST: CANDIDATES_POST } = await import('../../app/api/contact-lists/[id]/candidates/route'));
}, 60000);

afterAll(async () => {
  await stopTestMongo(mongod);
});

beforeEach(async () => {
  requireBrandAccessApiMock.mockReset();
  requireBrandAccessApiMock.mockResolvedValue(null);
  const d = await db();
  await d.collection('contact_lists').deleteMany({});
  await d.collection('contact_list_rows').deleteMany({});
  await d.collection('contact_list_changes').deleteMany({});
});

describe('contact-lists staging API (issue 400)', () => {
  it('creates a list, upserts rows idempotently, isolates brands, paginates, and deletes', async () => {
    const createRes = await LISTS_POST(
      new NextRequest('http://localhost/api/contact-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', name: 'Apollo Q4 Export', sourceType: 'csv' }),
      })
    );
    expect(createRes.status).toBe(201);
    const { list } = await createRes.json();
    expect(list.name).toBe('Apollo Q4 Export');
    expect(list.rowCount).toBe(0);
    expect(list.createdBy).toBe('rep@seyuselfies.com');

    // Stage 2 rows
    const firstChunk = await ROWS_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'seyu',
          rows: [
            { rowIndex: 0, name: 'Jane Doe', email: 'jane@acme.org' },
            { rowIndex: 1, name: 'Mark Lee', email: 'mark@beta.org' },
          ],
        }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(firstChunk.status).toBe(200);
    expect(await firstChunk.json()).toMatchObject({ upsertedCount: 2, rowCount: 2 });

    // Retry same rowIndex -> idempotent overwrite, rowCount stays 2
    const retryChunk = await ROWS_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'seyu',
          rows: [{ rowIndex: 0, name: 'Jane Doe', email: 'jane@acme.org', phone: '+14155550101' }],
        }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(retryChunk.status).toBe(200);
    expect(await retryChunk.json()).toMatchObject({ rowCount: 2 });

    // Cross-brand access returns 404
    const wrongBrand = await LIST_GET(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}?brand=dvsc`),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(wrongBrand.status).toBe(404);

    // Paginated read with rows
    const pageRes = await LIST_GET(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}?brand=seyu&includeRows=1&page=1&pageSize=1`),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(pageRes.status).toBe(200);
    const pageJson = await pageRes.json();
    expect(pageJson.total).toBe(2);
    expect(pageJson.rows).toHaveLength(1);
    expect(pageJson.rows[0].phone).toBe('+14155550101');

    // Listing returns the created list
    const listAll = await (
      await LISTS_GET(new NextRequest('http://localhost/api/contact-lists?brand=seyu'))
    ).json();
    expect(listAll.lists).toHaveLength(1);

    // Delete removes list and rows
    const delRes = await LIST_DELETE(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}?brand=seyu`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(delRes.status).toBe(200);
    expect(await (await db()).collection('contact_list_rows').countDocuments({})).toBe(0);
  });

  it('rejects chunks larger than 500 rows', async () => {
    const createRes = await LISTS_POST(
      new NextRequest('http://localhost/api/contact-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', name: 'Too Big Chunk' }),
      })
    );
    const { list } = await createRes.json();
    const bigRows = Array.from({ length: 501 }, (_, i) => ({ rowIndex: i, email: `u${i}@example.org` }));
    const res = await ROWS_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', rows: bigRows }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('chunk_too_large');
  });

  it('previews, applies with list_import provenance, and reverts only unchanged fields (issue 401)', async () => {
    const d = await db();
    const { getBrandConfig } = await import('../../app/lib/brand');
    const seyu = await getBrandConfig('seyu' as any);
    const leadsCol = d.collection(seyu!.dbCollection);
    await leadsCol.deleteMany({});

    const { insertedId } = await leadsCol.insertOne({
      entity_name: 'Acme Club',
      url: 'https://acme-club.example',
      tenantId: 'default',
      contacts: [
        {
          name: 'Jane Doe',
          firstName: 'Jane',
          lastName: 'Doe',
          email: 'jane@acme-club.example',
          title: 'Director',
          phone: '',
        },
      ],
      contactEmails: ['jane@acme-club.example'],
    });

    const createRes = await LISTS_POST(
      new NextRequest('http://localhost/api/contact-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', name: 'Event Contacts' }),
      })
    );
    const { list } = await createRes.json();

    await ROWS_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'seyu',
          rows: [
            { rowIndex: 0, name: 'Jane Doe', email: 'jane@acme-club.example', phone: '+14155550101', title: 'VP' },
            { rowIndex: 1, name: 'Sam New', email: 'sam@acme-club.example', title: 'CFO' },
          ],
        }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );

    // Dry run (default) does not modify leads
    const dryRes = await APPLY_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', policy: { mode: 'overwrite', protectVerified: true } }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(dryRes.status).toBe(200);
    const dryJson = await dryRes.json();
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.plan.actionCounts).toEqual({ updatePerson: 1, addPersonToOrg: 1, updateOrg: 0 });
    const untouched = await leadsCol.findOne({ _id: insertedId });
    expect(untouched?.contacts).toHaveLength(1);
    expect(untouched?.contacts[0].phone).toBe('');

    // Real apply writes updates + list_import provenance
    const applyRes = await APPLY_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'seyu',
          dryRun: false,
          policy: { mode: 'overwrite', protectVerified: true },
        }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(applyRes.status).toBe(200);
    const appliedJson = await applyRes.json();
    expect(appliedJson.appliedCount).toBe(2);

    const afterApply = await leadsCol.findOne({ _id: insertedId });
    expect(afterApply?.contacts).toHaveLength(2);
    expect(afterApply?.contacts[0].phone).toBe('+14155550101');
    expect(afterApply?.contacts[0].title).toBe('VP');
    expect(afterApply?.contacts[0].fieldVerifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'phone', method: 'list_import' }),
        expect.objectContaining({ field: 'title', method: 'list_import' }),
      ])
    );

    // Simulate a rep manually editing Jane's title after import
    await leadsCol.updateOne({ _id: insertedId }, { $set: { 'contacts.0.title': 'SVP Commercial' } });

    // Revert restores phone and removes Sam, but skips manually-edited title
    const revertRes = await REVERT_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu' }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(revertRes.status).toBe(200);
    const revertJson = await revertRes.json();
    expect(revertJson.revertedFields).toBe(1);
    expect(revertJson.removedContacts).toBe(1);
    expect(revertJson.skippedFields).toHaveLength(1);
    expect(revertJson.skippedFields[0].field).toBe('contacts.title');

    const afterRevert = await leadsCol.findOne({ _id: insertedId });
    expect(afterRevert?.contacts).toHaveLength(1);
    expect(afterRevert?.contacts[0].phone).toBeUndefined();
    expect(afterRevert?.contacts[0].title).toBe('SVP Commercial');
  });

  it('scores new fitting candidates against fitCriteria and approves once into DISCOVERED (issue 404)', async () => {
    const d = await db();
    const { getBrandConfig } = await import('../../app/lib/brand');
    const seyu = await getBrandConfig('seyu' as any);
    const leadsCol = d.collection(seyu!.dbCollection);
    await leadsCol.deleteMany({});
    await d.collection('company_settings').deleteMany({});
    await d.collection('company_settings').insertOne({
      brand: 'seyu',
      tenantId: 'default',
      fitCriteria: {
        countries: ['US'],
        industries: ['sports'],
        roleKeywords: ['partnerships'],
        excludedDomains: ['skip.example'],
        requireCompanySignal: true,
        minReviewScore: 60,
      },
    });

    const createRes = await LISTS_POST(
      new NextRequest('http://localhost/api/contact-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', name: 'Prospects List' }),
      })
    );
    const { list } = await createRes.json();
    await ROWS_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/rows`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand: 'seyu',
          rows: [
            {
              rowIndex: 0,
              name: 'Alex Fit',
              email: 'alex@goodfit.example',
              title: 'Head of Partnerships',
              company: 'GoodFit Sports',
              companyWebsite: 'https://goodfit.example',
              industry: 'Sports Marketing',
              country: 'US',
            },
            {
              rowIndex: 1,
              name: 'Blocked Bob',
              email: 'bob@skip.example',
              company: 'Skip Co',
              companyWebsite: 'https://skip.example',
            },
          ],
        }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );

    const candRes = await CANDIDATES_GET(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/candidates?brand=seyu`),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(candRes.status).toBe(200);
    const candJson = await candRes.json();
    expect(candJson.qualifyingCount).toBe(1);
    expect(candJson.excludedCount).toBe(1);
    expect(candJson.candidates[0]).toMatchObject({ rowIndex: 0, score: 100, qualifiesForReview: true });

    const approve1 = await CANDIDATES_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', rowIndices: [0] }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(approve1.status).toBe(200);
    expect(await approve1.json()).toMatchObject({ createdCount: 1, skippedExisting: 0 });

    // Approving again does not duplicate
    const approve2 = await CANDIDATES_POST(
      new NextRequest(`http://localhost/api/contact-lists/${list._id}/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: 'seyu', rowIndices: [0] }),
      }),
      { params: Promise.resolve({ id: list._id }) }
    );
    expect(await approve2.json()).toMatchObject({ createdCount: 0, skippedExisting: 1 });
    expect(await leadsCol.countDocuments({ kanbanColumn: 'DISCOVERED', source: 'contact_list' })).toBe(1);
  });
});
