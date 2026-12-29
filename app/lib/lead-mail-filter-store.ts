import { createHash } from 'crypto';
import type { Db } from 'mongodb';
import { tenantFilter } from '../../lib/tenant';
import { normalizeEmail } from '../../lib/contacts';
import { isInternalOrSystemEmail } from '../../lib/email-contact-extractor';
import {
  emailDomain,
  hostFromUrl,
  registrableLeadDomain,
  MAX_LEADS_PER_DOMAIN,
  type LeadMailFilter,
} from '../../lib/lead-mail-filter';
import { pickHistoryBatch } from '../../lib/lead-mail-history';

export const MAIL_HISTORY_CHECKS_COLLECTION = 'mail_history_checks';

// Issue 395: which lead addresses have already had their full mail history
// pulled for a connection + workspace. A newly registered address is simply
// not in this set yet, so it is picked up on the next sync.
export async function loadCheckedHistoryAddresses(db: Db, connectionId: string, brand: string): Promise<Set<string>> {
  try {
    const docs = await db
      .collection(MAIL_HISTORY_CHECKS_COLLECTION)
      .find({ connectionId, brand }, { projection: { email: 1 } })
      .toArray();
    return new Set(docs.map((d: any) => String(d.email)));
  } catch {
    return new Set();
  }
}

let checkedIndexEnsured = false;

export async function markHistoryAddressesChecked(db: Db, connectionId: string, brand: string, emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const col = db.collection(MAIL_HISTORY_CHECKS_COLLECTION);
  const now = new Date().toISOString();
  if (!checkedIndexEnsured) {
    try {
      await col.createIndex({ connectionId: 1, brand: 1, email: 1 }, { unique: true });
      checkedIndexEnsured = true;
    } catch {
      // index creation is best effort
    }
  }
  // Issue 426: one write for the whole batch, not one per address.
  await col
    .bulkWrite(
      emails.map((email) => ({
        updateOne: { filter: { connectionId, brand, email }, update: { $set: { checkedAt: now } }, upsert: true },
      })),
      { ordered: false }
    )
    .catch(() => {});
}

// Issue 426: the checked list grows with every address whose history was ever pulled, and
// reading it every hour cost more than the pull itself. A brand's address set is summed up
// in one mark; when a pick found nothing left to pull for that exact set, the mark is kept
// and the next runs skip the checked list until an address is added or removed.
export const MAIL_HISTORY_MARKS_COLLECTION = 'mail_history_marks';

export function historyAddressMark(known: Iterable<string>): string {
  return createHash('sha256').update(Array.from(new Set(known)).sort().join('\n')).digest('hex');
}

export async function nextHistoryBatch(
  db: Db, connectionId: string, brand: string, knownEmails: Set<string>
): Promise<string[]> {
  const mark = historyAddressMark(knownEmails);
  const marks = db.collection<{ _id: string; mark?: string }>(MAIL_HISTORY_MARKS_COLLECTION);
  const id = `${connectionId}:${brand}`;
  try {
    const saved = await marks.findOne({ _id: id });
    if (saved?.mark === mark) return [];
  } catch {
    // an unreadable mark only means the checked list is read as before
  }
  const batch = pickHistoryBatch(knownEmails, await loadCheckedHistoryAddresses(db, connectionId, brand));
  if (batch.length === 0) {
    try {
      await marks.updateOne(
        { _id: id },
        { $set: { connectionId, brand, mark, at: new Date().toISOString() } },
        { upsert: true }
      );
    } catch {
      // best effort: without it the next run reads the checked list again
    }
  }
  return batch;
}

// Issue 394 — per-workspace switch, stored with the other inbox policy flags
// in company_settings.inboxSettings. Default ON: only mail tied to a
// registered lead or partner is kept. Only an explicit `false` turns it off.
export const MAIL_HISTORY_PROGRESS_COLLECTION = 'mail_history_progress';

// Issue 419: a history pull cut by the hourly run's time limit keeps its batch of addresses and
// the Gmail message ids it already read, so the next run goes on from there instead of reading
// the same first messages again and being cut at the same place every hour.
export type HistoryProgress = { batch: string[]; doneIds: string[] };

export async function loadHistoryProgress(db: Db, connectionId: string, brand: string): Promise<HistoryProgress | null> {
  try {
    const doc: any = await db.collection(MAIL_HISTORY_PROGRESS_COLLECTION).findOne({ connectionId, brand });
    if (!doc || !Array.isArray(doc.batch) || doc.batch.length === 0) return null;
    return { batch: doc.batch.map(String), doneIds: Array.isArray(doc.doneIds) ? doc.doneIds.map(String) : [] };
  } catch {
    return null;
  }
}

export async function saveHistoryProgress(db: Db, connectionId: string, brand: string, progress: HistoryProgress): Promise<void> {
  try {
    await db.collection(MAIL_HISTORY_PROGRESS_COLLECTION).updateOne(
      { connectionId, brand },
      { $set: { batch: progress.batch, doneIds: progress.doneIds, updatedAt: new Date().toISOString() } },
      { upsert: true }
    );
  } catch {
    // best effort: without it the next run starts the batch over
  }
}

export async function clearHistoryProgress(db: Db, connectionId: string, brand: string): Promise<void> {
  try {
    await db.collection(MAIL_HISTORY_PROGRESS_COLLECTION).deleteOne({ connectionId, brand });
  } catch {
    // best effort: a stale record only repeats a finished batch once
  }
}

// Issue 423: the mail sync needs the addresses on a lead, not the people. Reading
// `contacts.email` sends each contact's email and nothing else (no names, roles,
// phones or notes). Contacts are 40-60% of a lead's bytes for clients with people;
// their emails are about 1-2% of that. Both lead reads below use this rule.
const LEAD_ADDRESS_FIELDS = {
  contactEmails: 1, 'contacts.email': 1, general_contact: 1, decision_maker_contact: 1,
} as const;

// Every address in a To/From/Cc header or a free-text contact field, lower case, once each.
export function parseAddressList(value: string | undefined): string[] {
  if (!value) return [];
  const emails: string[] = [];
  const regex = /(?:<([^\s<>@]+@[^\s<>@]+)>|([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    const addr = (match[1] || match[2] || '').trim().toLowerCase();
    if (addr && addr.includes('@') && !emails.includes(addr)) {
      emails.push(addr);
    }
  }
  return emails;
}

// The addresses on one lead: its contact emails and any address in its free-text contact
// fields, lower case, without internal or system addresses.
function addLeadContactEmails(doc: any, brand: string, into: Set<string>): void {
  const add = (raw: unknown) => {
    const norm = normalizeEmail(raw as string);
    if (norm && !isInternalOrSystemEmail(norm, { brand })) into.add(norm);
  };
  if (Array.isArray(doc.contactEmails)) for (const email of doc.contactEmails) add(email);
  if (Array.isArray(doc.contacts)) {
    for (const c of doc.contacts) if (c && c.email) add(c.email);
  }
  for (const field of [doc.general_contact, doc.decision_maker_contact]) {
    if (typeof field === 'string' && field.includes('@')) {
      for (const e of parseAddressList(field)) add(e);
    }
  }
}

// The registrable domains one lead owns (its website and its contacts' address domains),
// each counted once per lead.
function countLeadDomains(doc: any, leadsPerDomain: Map<string, number>): void {
  const own = new Set<string>();
  for (const raw of [doc.url, doc.website]) {
    const host = registrableLeadDomain(hostFromUrl(raw));
    if (host) own.add(host);
  }
  const emails: string[] = [
    ...(Array.isArray(doc.contactEmails) ? doc.contactEmails : []),
    ...(Array.isArray(doc.contacts) ? doc.contacts.map((c: any) => c?.email).filter(Boolean) : []),
  ];
  for (const e of emails) {
    const d = registrableLeadDomain(emailDomain(normalizeEmail(String(e))));
    if (d) own.add(d);
  }
  for (const d of own) leadsPerDomain.set(d, (leadsPerDomain.get(d) || 0) + 1);
}

// The leads that can hold an address at all.
function leadsWithAddressesFilter(tenantId: string) {
  return {
    $and: [
      tenantFilter(tenantId) as any,
      {
        $or: [
          { 'contactEmails.0': { $exists: true } },
          { 'contacts.0': { $exists: true } },
          { general_contact: { $exists: true, $ne: '' } },
          { decision_maker_contact: { $exists: true, $ne: '' } },
        ],
      },
    ],
  };
}

const LEAD_READ_LIMIT = 20000;
const OUTREACH_READ_LIMIT = 5000;

async function readAll(cursor: any, sort: Record<string, 1 | -1> | null, limit: number): Promise<any[]> {
  if (sort && typeof cursor.sort === 'function') return cursor.sort(sort).limit(limit).toArray();
  if (typeof cursor.limit === 'function') return cursor.limit(limit).toArray();
  return cursor.toArray();
}

// The brand's known lead addresses: contact emails on its leads, plus the recipients
// of its own outreach. Shared by the Gmail and Outlook syncs.
export async function collectKnownLeadEmails(
  db: Db,
  brand: string,
  tenantId: string,
  leadsCollectionName: string
): Promise<Set<string>> {
  const knownEmails = new Set<string>();
  const leadCursor = db.collection(leadsCollectionName).find(leadsWithAddressesFilter(tenantId), {
    projection: LEAD_ADDRESS_FIELDS,
  });
  const docs = await readAll(leadCursor, null, LEAD_READ_LIMIT).catch(() => [] as any[]);
  for (const doc of docs) addLeadContactEmails(doc, brand, knownEmails);

  const outreachCursor = db
    .collection('outreach_logs')
    .find({ brand, ...(tenantId ? { tenantId } : {}) }, { projection: { to: 1 } });
  const outreachDocs = await readAll(outreachCursor, { createdAt: -1 }, OUTREACH_READ_LIMIT).catch(() => [] as any[]);
  for (const o of outreachDocs) {
    for (const e of parseAddressList(o.to)) {
      const norm = normalizeEmail(e);
      if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
    }
  }

  return knownEmails;
}

export type LeadMailAddresses = { knownEmails: Set<string>; leadMailFilter?: LeadMailFilter };

/**
 * Issue 426: what the mail sync knows about a brand's lead addresses, from one read of its
 * leads and one read of its outreach log. It gives exactly what `collectKnownLeadEmails` and
 * `buildLeadMailFilter` give together (they read the same leads twice), for a brand with at
 * most LEAD_READ_LIMIT leads. `cache` keeps the answer for the rest of one sync run, so the
 * Gmail passes and the Outlook poll of the same brand share it.
 */
export async function loadLeadMailAddresses(
  db: Db,
  brand: string,
  tenantId: string,
  leadsCollectionName: string,
  cache?: Map<string, LeadMailAddresses>
): Promise<LeadMailAddresses> {
  const key = `${tenantId}:${brand}`;
  const cached = cache?.get(key);
  if (cached) return cached;

  const withFilter = await isLeadMailFilterEnabled(db, brand, tenantId);
  const knownEmails = new Set<string>();
  const leadsPerDomain = new Map<string, number>();
  const sentThreadIds = new Set<string>();

  try {
    const cursor = db.collection(leadsCollectionName).find(
      withFilter ? (tenantFilter(tenantId) as any) : leadsWithAddressesFilter(tenantId),
      { projection: withFilter ? { _id: 0, ...LEAD_ADDRESS_FIELDS, url: 1, website: 1 } : { _id: 0, ...LEAD_ADDRESS_FIELDS } }
    );
    for (const doc of await readAll(cursor, null, LEAD_READ_LIMIT)) {
      addLeadContactEmails(doc, brand, knownEmails);
      if (withFilter) countLeadDomains(doc, leadsPerDomain);
    }
  } catch {
    // an unreadable lead list must not widen the filter; outreach addresses still apply
  }

  try {
    const cursor = db
      .collection('outreach_logs')
      .find(
        { brand, ...(tenantId ? { tenantId } : {}) },
        { projection: withFilter ? { _id: 0, to: 1, gmailThreadId: 1, threadId: 1 } : { _id: 0, to: 1 } }
      );
    for (const o of await readAll(cursor, { createdAt: -1 }, OUTREACH_READ_LIMIT)) {
      for (const e of parseAddressList(o.to)) {
        const norm = normalizeEmail(e);
        if (norm && !isInternalOrSystemEmail(norm, { brand })) knownEmails.add(norm);
      }
      if (withFilter) {
        if (o.gmailThreadId) sentThreadIds.add(String(o.gmailThreadId));
        if (o.threadId) sentThreadIds.add(String(o.threadId));
      }
    }
  } catch {
    // ignore, as the separate reads did
  }

  const leadDomains = new Set<string>();
  for (const [d, n] of leadsPerDomain) if (n < MAX_LEADS_PER_DOMAIN) leadDomains.add(d);
  const result: LeadMailAddresses = withFilter
    ? { knownEmails, leadMailFilter: { knownEmails, leadDomains, sentThreadIds } }
    : { knownEmails };
  cache?.set(key, result);
  return result;
}

export async function isLeadMailFilterEnabled(db: Db, brand: string, tenantId: string): Promise<boolean> {
  try {
    const col = db.collection('company_settings');
    if (typeof col?.findOne !== 'function') return true;
    const doc = await col.findOne({ brand, ...(tenantId ? { tenantId } : {}) });
    return (doc as any)?.inboxSettings?.onlyLeadCorrespondence !== false;
  } catch {
    return true;
  }
}

// Registered lead domains (website + non-public contact-address domains) and
// the threads SLG itself sent into. `knownEmails` is the set the sync stores
// already build, passed in so it is not rebuilt.
export async function buildLeadMailFilter(
  db: Db,
  brand: string,
  tenantId: string,
  leadsCollectionName: string,
  knownEmails: Set<string>
): Promise<LeadMailFilter> {
  const leadDomains = new Set<string>();
  const leadsPerDomain = new Map<string, number>();
  const sentThreadIds = new Set<string>();

  try {
    const cursor = db.collection(leadsCollectionName).find(
      tenantFilter(tenantId) as any,
      { projection: { url: 1, website: 1, 'contacts.email': 1, contactEmails: 1 } }
    );
    const docs = await (typeof (cursor as any).limit === 'function'
      ? (cursor as any).limit(20000).toArray()
      : cursor.toArray());
    for (const doc of docs as any[]) countLeadDomains(doc, leadsPerDomain);
    for (const [d, n] of leadsPerDomain) {
      if (n < MAX_LEADS_PER_DOMAIN) leadDomains.add(d);
    }
  } catch {
    // an unreadable lead list must not widen the filter; exact emails still apply
  }

  try {
    const cursor = db
      .collection('outreach_logs')
      .find({ brand, ...(tenantId ? { tenantId } : {}) }, { projection: { gmailThreadId: 1, threadId: 1 } });
    const docs = await (typeof (cursor as any).sort === 'function'
      ? (cursor as any).sort({ createdAt: -1 }).limit(5000).toArray()
      : cursor.toArray());
    for (const o of docs as any[]) {
      if (o.gmailThreadId) sentThreadIds.add(String(o.gmailThreadId));
      if (o.threadId) sentThreadIds.add(String(o.threadId));
    }
  } catch {
    // ignore
  }

  return { knownEmails, leadDomains, sentThreadIds };
}
