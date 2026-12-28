// Suppression registry (issue #236 — Ingested from CRM Invariant 1).
// Ensures no cadence, automated email, or rep send reaches an address or domain
// that has unsubscribed, bounced, complained, or been marked Do Not Contact.
// Entries are written per client; a client in a hub (lib/hubs.ts, issue #408)
// also honours every hub peer's entries, so one list covers the whole hub.

import type { Db } from 'mongodb';
import { hubPeerBrandValues } from './hubs';

export type SuppressionKind = 'email' | 'domain' | 'phone';

export type SuppressionReason =
  | 'unsubscribed'
  | 'bounced'
  | 'complained'
  | 'manual'
  | 'do_not_contact';

export type SuppressedRecipient = {
  id?: string;
  brand: string;
  tenantId: string;
  kind: SuppressionKind;
  target: string; // normalized lowercase email or domain
  reason: SuppressionReason;
  createdAt: string;
  expiresAt?: string | null;
};

export const SUPPRESSION_COLLECTION = 'suppressed_recipients';

let suppressionIndexesEnsured = false;

export async function ensureSuppressionIndexes(db: Db): Promise<void> {
  if (suppressionIndexesEnsured) return;
  try {
    await db.collection(SUPPRESSION_COLLECTION).createIndex(
      { brand: 1, tenantId: 1, kind: 1, target: 1 },
      { unique: true }
    );
    await db.collection(SUPPRESSION_COLLECTION).createIndex({ expiresAt: 1 });
    suppressionIndexesEnsured = true;
  } catch (error) {
    console.error('[suppression] index creation failed:', error);
  }
}

export function normalizeSuppressionTarget(raw: string): { kind: SuppressionKind; target: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;

  if (trimmed.includes('@')) {
    const parts = trimmed.split('@');
    if (parts.length === 2 && parts[0] && parts[1] && parts[1].includes('.')) {
      return { kind: 'email', target: trimmed };
    }
    return null;
  }

  // Domain format: e.g. "example.com"
  if (trimmed.includes('.') && !trimmed.includes('/') && !trimmed.includes(' ')) {
    return { kind: 'domain', target: trimmed };
  }

  // Phone format (E.164): e.g. "+36305551234" or "whatsapp:+36 30 555 1234"
  const withoutWa = trimmed.replace(/^whatsapp:/i, '').trim();
  const digits = withoutWa.replace(/[^\d]/g, '');
  if (digits.length >= 7 && digits.length <= 15 && /^[+\d\s().-]+$/.test(withoutWa)) {
    return { kind: 'phone', target: `+${digits}` };
  }

  return null;
}

/**
 * Checks whether a phone number (normalized to E.164) is currently suppressed
 * (e.g. after a WhatsApp STOP opt-out across any lead in the workspace).
 */
export async function isPhoneSuppressed(
  db: Db,
  brand: string,
  tenantId: string,
  rawPhone: string | undefined | null,
  now?: Date
): Promise<{ suppressed: boolean; reason?: SuppressionReason; sharedFrom?: string }> {
  if (!rawPhone || typeof rawPhone !== 'string') return { suppressed: false };
  const norm = normalizeSuppressionTarget(rawPhone);
  if (!norm || norm.kind !== 'phone') return { suppressed: false };

  const nowIso = (now ?? new Date()).toISOString();
  await ensureSuppressionIndexes(db);

  const doc = await db.collection(SUPPRESSION_COLLECTION).findOne({
    brand,
    tenantId,
    kind: 'phone',
    target: norm.target,
    $or: [
      { expiresAt: null },
      { expiresAt: { $exists: false } },
      { expiresAt: { $gt: nowIso } },
    ],
  });
  if (doc) {
    return { suppressed: true, reason: doc.reason as SuppressionReason };
  }
  return findHubPeerSuppression(db, brand, [{ kind: 'phone', target: norm.target }], nowIso);
}

// A peer's entry is looked up only after the client's own list, in a separate
// query, so a client outside every hub sees exactly the same behaviour as before.
async function findHubPeerSuppression(
  db: Db,
  brand: string,
  kindTargets: Array<{ kind: SuppressionKind; target: string }>,
  nowIso: string
): Promise<{ suppressed: boolean; reason?: SuppressionReason; sharedFrom?: string }> {
  const peers = await hubPeerBrandValues(db, brand);
  if (peers.length === 0) return { suppressed: false };
  const doc = await db.collection(SUPPRESSION_COLLECTION).findOne({
    brand: { $in: peers },
    $or: kindTargets,
    $and: [
      {
        $or: [
          { expiresAt: null },
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: nowIso } },
        ],
      },
    ],
  });
  if (doc) {
    return { suppressed: true, reason: doc.reason as SuppressionReason, sharedFrom: String(doc.brand) };
  }
  return { suppressed: false };
}

/**
 * Checks whether an email address is currently suppressed by email or domain match.
 */
export async function isRecipientSuppressed(
  db: Db,
  brand: string,
  tenantId: string,
  email: string,
  now?: Date
): Promise<{ suppressed: boolean; reason?: SuppressionReason; sharedFrom?: string }> {
  if (!email || typeof email !== 'string') return { suppressed: false };
  const emailLower = email.trim().toLowerCase();
  if (!emailLower.includes('@')) return { suppressed: false };

  const domain = emailLower.split('@')[1];
  const nowIso = (now ?? new Date()).toISOString();

  await ensureSuppressionIndexes(db);

  const filter: Record<string, any> = {
    brand,
    tenantId,
    $or: [
      { kind: 'email', target: emailLower },
      { kind: 'domain', target: domain },
    ],
    $and: [
      {
        $or: [
          { expiresAt: null },
          { expiresAt: { $exists: false } },
          { expiresAt: { $gt: nowIso } },
        ],
      },
    ],
  };

  const doc = await db.collection(SUPPRESSION_COLLECTION).findOne(filter);
  if (doc) {
    return { suppressed: true, reason: doc.reason as SuppressionReason };
  }

  return findHubPeerSuppression(
    db,
    brand,
    [{ kind: 'email', target: emailLower }, { kind: 'domain', target: domain }],
    nowIso
  );
}

/**
 * Adds an email address or domain to the suppression registry.
 */
export async function suppressRecipient(
  db: Db,
  input: {
    brand: string;
    tenantId: string;
    target: string;
    reason: SuppressionReason;
    expiresAt?: string | null;
    now?: Date;
  }
): Promise<boolean> {
  const norm = normalizeSuppressionTarget(input.target);
  if (!norm) return false;

  await ensureSuppressionIndexes(db);

  const nowIso = (input.now ?? new Date()).toISOString();
  const record: SuppressedRecipient = {
    brand: input.brand,
    tenantId: input.tenantId,
    kind: norm.kind,
    target: norm.target,
    reason: input.reason,
    createdAt: nowIso,
    expiresAt: input.expiresAt ?? null,
  };

  await db.collection(SUPPRESSION_COLLECTION).updateOne(
    { brand: input.brand, tenantId: input.tenantId, kind: norm.kind, target: norm.target },
    { $set: record },
    { upsert: true }
  );

  return true;
}

/**
 * Removes an email address or domain from the suppression registry.
 */
export async function unsuppressRecipient(
  db: Db,
  brand: string,
  tenantId: string,
  target: string
): Promise<boolean> {
  const norm = normalizeSuppressionTarget(target);
  if (!norm) return false;

  await ensureSuppressionIndexes(db);

  const res = await db.collection(SUPPRESSION_COLLECTION).deleteOne({
    brand,
    tenantId,
    kind: norm.kind,
    target: norm.target,
  });

  return res.deletedCount > 0;
}
