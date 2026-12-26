import type { Db } from 'mongodb';
import { tenantFilter } from '../../lib/tenant';
import { normalizeEmail } from '../../lib/contacts';
import {
  emailDomain,
  hostFromUrl,
  registrableLeadDomain,
  MAX_LEADS_PER_DOMAIN,
  type LeadMailFilter,
} from '../../lib/lead-mail-filter';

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

export async function markHistoryAddressesChecked(db: Db, connectionId: string, brand: string, emails: string[]): Promise<void> {
  if (emails.length === 0) return;
  const col = db.collection(MAIL_HISTORY_CHECKS_COLLECTION);
  const now = new Date().toISOString();
  try {
    await col.createIndex({ connectionId: 1, brand: 1, email: 1 }, { unique: true });
  } catch {
    // index creation is best effort
  }
  for (const email of emails) {
    await col
      .updateOne({ connectionId, brand, email }, { $set: { checkedAt: now } }, { upsert: true })
      .catch(() => {});
  }
}

// Issue 394 — per-workspace switch, stored with the other inbox policy flags
// in company_settings.inboxSettings. Default ON: only mail tied to a
// registered lead or partner is kept. Only an explicit `false` turns it off.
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
      { projection: { url: 1, website: 1, contacts: 1, contactEmails: 1 } }
    );
    const docs = await (typeof (cursor as any).limit === 'function'
      ? (cursor as any).limit(20000).toArray()
      : cursor.toArray());
    for (const doc of docs as any[]) {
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
