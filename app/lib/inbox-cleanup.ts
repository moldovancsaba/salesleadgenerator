import type { Db } from 'mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { isLeadRelatedMessage } from '@/lib/lead-mail-filter';
import { buildLeadMailFilter } from '@/app/lib/lead-mail-filter-store';
import { ACTIVITY_LOG_COLLECTION } from '@/app/lib/activity-log-store';

const SYNC_SOURCES = ['gmail-sync', 'outlook-sync'];

export type InboxCleanupResult = {
  brand: string;
  dryRun: boolean;
  scanned: number;
  kept: number;
  unrelated: number;
  deleted: number;
  // Per synced mailbox: how many stored messages, how many are unrelated.
  mailboxes: Array<{ mailbox: string; scanned: number; unrelated: number }>;
};

function addresses(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === 'string' && value) return value.split(/[;,]/).map((v) => v.trim());
  return [];
}

// Issue 396 — removes already-synced mailbox mail that no registered lead or
// partner is part of. Only rows written by the Gmail/Outlook sync are touched
// (never cadence, manual, webhook or WhatsApp rows) and a row linked to a lead
// is always kept. dryRun counts only.
export async function runInboxCleanup(
  db: Db,
  brand: string,
  tenantId: string,
  dryRun: boolean
): Promise<InboxCleanupResult | null> {
  const config = await getBrandConfig(brand as any);
  if (!config) return null;

  const filter = await buildLeadMailFilter(db, brand, tenantId, config.dbCollection, new Set<string>());
  const leadCursor = db.collection(config.dbCollection).find(
    {},
    { projection: { contactEmails: 1, contacts: 1, general_contact: 1, decision_maker_contact: 1 } }
  );
  for (const doc of (await leadCursor.toArray()) as any[]) {
    const emails: string[] = [
      ...(Array.isArray(doc.contactEmails) ? doc.contactEmails : []),
      ...(Array.isArray(doc.contacts) ? doc.contacts.map((c: any) => c?.email).filter(Boolean) : []),
      ...[doc.general_contact, doc.decision_maker_contact]
        .filter((v) => typeof v === 'string' && v.includes('@'))
        .flatMap((v: string) => v.split(/[;,]/).map((s) => s.trim())),
    ];
    for (const e of emails) {
      const norm = String(e).toLowerCase().trim();
      if (norm.includes('@')) filter.knownEmails.add(norm);
    }
  }

  const rows = await db
    .collection(ACTIVITY_LOG_COLLECTION)
    .find(
      { brand, ...(tenantId ? { tenantId } : {}), source: { $in: SYNC_SOURCES } },
      { projection: { leadId: 1, matchedLeadIds: 1, fromAddress: 1, toAddresses: 1, ccAddresses: 1, threadId: 1, userEmail: 1 } }
    )
    .toArray();

  const removeIds: unknown[] = [];
  const perMailbox = new Map<string, { scanned: number; unrelated: number }>();
  let kept = 0;
  for (const row of rows as any[]) {
    const linked = Boolean(row.leadId) || (Array.isArray(row.matchedLeadIds) && row.matchedLeadIds.length > 0);
    const related =
      linked ||
      isLeadRelatedMessage(
        filter,
        {
          participants: [row.fromAddress, ...addresses(row.toAddresses), ...addresses(row.ccAddresses)].filter(Boolean),
          threadId: row.threadId,
        },
        { brand, ownMailboxes: row.userEmail ? [row.userEmail] : [] }
      );
    const mailbox = String(row.userEmail || 'unknown').toLowerCase();
    const stat = perMailbox.get(mailbox) || { scanned: 0, unrelated: 0 };
    stat.scanned++;
    if (related) {
      kept++;
    } else {
      stat.unrelated++;
      removeIds.push(row._id);
    }
    perMailbox.set(mailbox, stat);
  }

  let deleted = 0;
  if (!dryRun && removeIds.length > 0) {
    const res = await db.collection(ACTIVITY_LOG_COLLECTION).deleteMany({ _id: { $in: removeIds as any[] } });
    deleted = res.deletedCount || 0;
  }

  return {
    brand,
    dryRun,
    scanned: rows.length,
    kept,
    unrelated: removeIds.length,
    deleted,
    mailboxes: Array.from(perMailbox.entries())
      .map(([mailbox, v]) => ({ mailbox, ...v }))
      .sort((a, b) => b.scanned - a.scanned),
  };
}
