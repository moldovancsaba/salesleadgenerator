// Tenant-scoped staging store for contact-list imports (issue 400).
// Raw rows live in contact_list_rows until preview/apply writes approved
// changes into the brand's lead collection.

import { ObjectId, type Db } from 'mongodb';
import type { MatchSummary, RawContactListRow } from '../../lib/contact-list-match';

export const CONTACT_LISTS_COLLECTION = 'contact_lists';
export const CONTACT_LIST_ROWS_COLLECTION = 'contact_list_rows';

export const MAX_CONTACT_LIST_ROWS = 20000;
export const MAX_CONTACT_LIST_CHUNK_SIZE = 500;

export type ContactListSourceType = 'csv' | 'tsv' | 'xlsx' | 'vcard' | 'google_contacts';
export type ContactListStatus = 'staging' | 'ready' | 'applied' | 'reverted';

export type ContactListRecord = {
  _id: string;
  brand: string;
  tenantId: string;
  name: string;
  sourceType: ContactListSourceType;
  status: ContactListStatus;
  columnMapping?: Record<string, string>;
  rowCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  appliedAt?: string;
  revertedAt?: string;
  lastSummary?: MatchSummary;
};

export type ContactListRowRecord = {
  listId: string;
  brand: string;
  tenantId: string;
  rowIndex: number;
  raw: RawContactListRow;
  createdAt: string;
  updatedAt: string;
};

const indexesEnsured = new WeakSet<Db>();

export async function ensureContactListIndexes(db: Db): Promise<void> {
  if (indexesEnsured.has(db)) return;
  try {
    await db
      .collection(CONTACT_LISTS_COLLECTION)
      .createIndex({ brand: 1, tenantId: 1, createdAt: -1 });
    await db
      .collection(CONTACT_LIST_ROWS_COLLECTION)
      .createIndex({ listId: 1, rowIndex: 1 }, { unique: true });
    await db
      .collection(CONTACT_LIST_ROWS_COLLECTION)
      .createIndex({ brand: 1, tenantId: 1, listId: 1 });
    indexesEnsured.add(db);
  } catch (error) {
    console.error('[contact-list-store] index creation failed', error);
  }
}

function serializeList(doc: Record<string, any>): ContactListRecord {
  return {
    _id: String(doc._id),
    brand: String(doc.brand || ''),
    tenantId: String(doc.tenantId || 'default'),
    name: String(doc.name || ''),
    sourceType: (doc.sourceType || 'csv') as ContactListSourceType,
    status: (doc.status || 'staging') as ContactListStatus,
    columnMapping:
      doc.columnMapping && typeof doc.columnMapping === 'object' ? doc.columnMapping : undefined,
    rowCount: typeof doc.rowCount === 'number' ? doc.rowCount : 0,
    createdBy: String(doc.createdBy || ''),
    createdAt: String(doc.createdAt || ''),
    updatedAt: String(doc.updatedAt || ''),
    appliedAt: typeof doc.appliedAt === 'string' ? doc.appliedAt : undefined,
    revertedAt: typeof doc.revertedAt === 'string' ? doc.revertedAt : undefined,
    lastSummary: doc.lastSummary as MatchSummary | undefined,
  };
}

function parseObjectId(id: string): ObjectId | null {
  return ObjectId.isValid(id) ? new ObjectId(id) : null;
}

export async function createContactList(
  db: Db,
  input: {
    brand: string;
    tenantId: string;
    name: string;
    sourceType?: ContactListSourceType;
    columnMapping?: Record<string, string>;
    createdBy?: string;
  }
): Promise<ContactListRecord> {
  await ensureContactListIndexes(db);
  const now = new Date().toISOString();
  const doc = {
    brand: input.brand,
    tenantId: input.tenantId || 'default',
    name: input.name.trim().slice(0, 200),
    sourceType: input.sourceType || 'csv',
    status: 'staging' as ContactListStatus,
    ...(input.columnMapping ? { columnMapping: input.columnMapping } : {}),
    rowCount: 0,
    createdBy: input.createdBy || 'api',
    createdAt: now,
    updatedAt: now,
  };
  const result = await db.collection(CONTACT_LISTS_COLLECTION).insertOne(doc);
  return serializeList({ _id: result.insertedId, ...doc });
}

export async function listContactLists(
  db: Db,
  brand: string,
  tenantId: string,
  limit: number = 50
): Promise<ContactListRecord[]> {
  await ensureContactListIndexes(db);
  const safeLimit = Math.max(1, Math.min(200, limit));
  const docs = await db
    .collection(CONTACT_LISTS_COLLECTION)
    .find({ brand, tenantId: tenantId || 'default' })
    .sort({ createdAt: -1 })
    .limit(safeLimit)
    .toArray();
  return docs.map((d) => serializeList(d as Record<string, any>));
}

export async function getContactList(
  db: Db,
  listId: string,
  brand: string,
  tenantId: string
): Promise<ContactListRecord | null> {
  await ensureContactListIndexes(db);
  const oid = parseObjectId(listId);
  if (!oid) return null;
  const doc = await db.collection(CONTACT_LISTS_COLLECTION).findOne({
    _id: oid,
    brand,
    tenantId: tenantId || 'default',
  });
  return doc ? serializeList(doc as Record<string, any>) : null;
}

export async function upsertContactListRows(
  db: Db,
  listId: string,
  brand: string,
  tenantId: string,
  rows: RawContactListRow[]
): Promise<
  | { ok: true; upsertedCount: number; modifiedCount: number; rowCount: number }
  | { ok: false; code: 'not_found' | 'chunk_too_large' | 'row_limit_exceeded' | 'invalid_rows'; error: string }
> {
  await ensureContactListIndexes(db);
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, code: 'invalid_rows', error: 'rows must be a non-empty array' };
  }
  if (rows.length > MAX_CONTACT_LIST_CHUNK_SIZE) {
    return {
      ok: false,
      code: 'chunk_too_large',
      error: `Chunk exceeds maximum of ${MAX_CONTACT_LIST_CHUNK_SIZE} rows per request`,
    };
  }
  const list = await getContactList(db, listId, brand, tenantId);
  if (!list) {
    return { ok: false, code: 'not_found', error: 'Contact list not found' };
  }

  for (const row of rows) {
    if (!row || typeof row.rowIndex !== 'number' || !Number.isInteger(row.rowIndex) || row.rowIndex < 0) {
      return {
        ok: false,
        code: 'invalid_rows',
        error: 'Each row must include a non-negative integer rowIndex',
      };
    }
  }

  const col = db.collection(CONTACT_LIST_ROWS_COLLECTION);
  const normalizedTenant = tenantId || 'default';
  const now = new Date().toISOString();

  // Compute how many genuinely new rowIndex values this chunk introduces before writing.
  const incomingIndices = Array.from(new Set(rows.map((r) => r.rowIndex)));
  const existingForChunk = await col.countDocuments({
    listId: list._id,
    rowIndex: { $in: incomingIndices },
  });
  const newRowsCount = incomingIndices.length - existingForChunk;
  if (list.rowCount + newRowsCount > MAX_CONTACT_LIST_ROWS) {
    return {
      ok: false,
      code: 'row_limit_exceeded',
      error: `Contact list exceeds maximum of ${MAX_CONTACT_LIST_ROWS} rows`,
    };
  }

  const ops = rows.map((row) => ({
    updateOne: {
      filter: { listId: list._id, rowIndex: row.rowIndex },
      update: {
        $set: {
          brand,
          tenantId: normalizedTenant,
          rowIndex: row.rowIndex,
          raw: row,
          updatedAt: now,
        },
        $setOnInsert: {
          listId: list._id,
          createdAt: now,
        },
      },
      upsert: true,
    },
  }));

  const writeResult = await col.bulkWrite(ops, { ordered: false });
  const rowCount = await col.countDocuments({ listId: list._id });

  await db.collection(CONTACT_LISTS_COLLECTION).updateOne(
    { _id: new ObjectId(list._id), brand, tenantId: normalizedTenant },
    { $set: { rowCount, updatedAt: now } }
  );

  return {
    ok: true,
    upsertedCount: writeResult.upsertedCount,
    modifiedCount: writeResult.modifiedCount,
    rowCount,
  };
}

export async function getContactListRows(
  db: Db,
  listId: string,
  brand: string,
  tenantId: string,
  options: { page?: number; pageSize?: number } = {}
): Promise<{ rows: RawContactListRow[]; total: number; page: number; pageSize: number }> {
  await ensureContactListIndexes(db);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.max(1, Math.min(500, options.pageSize ?? 100));
  const filter = { listId, brand, tenantId: tenantId || 'default' };
  const col = db.collection(CONTACT_LIST_ROWS_COLLECTION);
  const total = await col.countDocuments(filter);
  const docs = await col
    .find(filter, { projection: { raw: 1 } })
    .sort({ rowIndex: 1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .toArray();
  return {
    rows: docs.map((d: any) => d.raw as RawContactListRow),
    total,
    page,
    pageSize,
  };
}

export async function loadAllContactListRows(
  db: Db,
  listId: string,
  brand: string,
  tenantId: string
): Promise<RawContactListRow[]> {
  await ensureContactListIndexes(db);
  const docs = await db
    .collection(CONTACT_LIST_ROWS_COLLECTION)
    .find({ listId, brand, tenantId: tenantId || 'default' }, { projection: { raw: 1 } })
    .sort({ rowIndex: 1 })
    .limit(MAX_CONTACT_LIST_ROWS)
    .toArray();
  return docs.map((d: any) => d.raw as RawContactListRow);
}

export async function deleteContactList(
  db: Db,
  listId: string,
  brand: string,
  tenantId: string
): Promise<boolean> {
  await ensureContactListIndexes(db);
  const oid = parseObjectId(listId);
  if (!oid) return false;
  const normalizedTenant = tenantId || 'default';
  const result = await db.collection(CONTACT_LISTS_COLLECTION).deleteOne({
    _id: oid,
    brand,
    tenantId: normalizedTenant,
  });
  if (result.deletedCount === 0) return false;
  await db.collection(CONTACT_LIST_ROWS_COLLECTION).deleteMany({
    listId,
    brand,
    tenantId: normalizedTenant,
  });
  await db.collection('contact_list_changes').deleteMany({
    listId,
    brand,
    tenantId: normalizedTenant,
  });
  return true;
}
