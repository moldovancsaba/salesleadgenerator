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

async function db() {
  const clientPromise = (await import('../../lib/mongodb')).default;
  return (await clientPromise).db();
}

beforeAll(async () => {
  mongod = await startTestMongo();
  ({ GET: LISTS_GET, POST: LISTS_POST } = await import('../../app/api/contact-lists/route'));
  ({ GET: LIST_GET, DELETE: LIST_DELETE } = await import('../../app/api/contact-lists/[id]/route'));
  ({ POST: ROWS_POST } = await import('../../app/api/contact-lists/[id]/rows/route'));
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
});
