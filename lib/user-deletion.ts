import 'server-only';
import type { Db } from 'mongodb';
import type { BrandConfig } from '@/app/lib/brand-constants';
import { isSuperAdminEmail, type SsoUserAccessRecord } from '@/lib/sso-access';

const SSO_USER_ACCESS_COLLECTION = 'sso_user_access';

export interface UserDeletionSummary {
  teamsUpdated: number;
  integrationsRemoved: number;
  leadsUnassigned: number;
}

export type DeleteUserResult =
  | {
      ok: true;
      deletedUserId: string;
      deletedEmail: string;
      summary: UserDeletionSummary;
    }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
    };

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Safely deletes a non-super-admin user from `sso_user_access` and cleans up
// dangling references across teams, brand sales settings, personal OAuth
// connections/cursors, Asana/Calendar sync, quota targets, private saved
// filters, and lead assignments while preserving historical audit logs (issue 371).
export async function deleteUserAndCleanupReferences(
  db: Db,
  params: {
    targetUserId: string;
    callerSub: string;
    callerEmail?: string;
    brandConfigs: Record<string, BrandConfig>;
  }
): Promise<DeleteUserResult> {
  const { targetUserId, callerSub, callerEmail, brandConfigs } = params;
  const cleanUserId = String(targetUserId || '').trim();
  if (!cleanUserId) {
    return { ok: false, status: 404, error: 'User not found' };
  }

  const ssoColl = db.collection<SsoUserAccessRecord>(SSO_USER_ACCESS_COLLECTION);
  const target = await ssoColl.findOne({ ssoUserId: cleanUserId });
  if (!target) {
    return { ok: false, status: 404, error: 'User not found' };
  }

  const normalizedCallerEmail = (callerEmail || '').trim().toLowerCase();
  const normalizedTargetEmail = (target.email || '').trim().toLowerCase();

  if (
    target.ssoUserId === callerSub ||
    (normalizedCallerEmail && normalizedCallerEmail === normalizedTargetEmail)
  ) {
    return {
      ok: false,
      status: 409,
      error: 'You cannot delete your own active account',
    };
  }

  if (isSuperAdminEmail(target.email)) {
    return {
      ok: false,
      status: 409,
      error: 'Super Admin accounts configured in SSO_SUPER_ADMIN_EMAILS cannot be deleted',
    };
  }

  // 1. Remove primary user access record (plus any legacy `user_access` mirror)
  await ssoColl.deleteOne({ ssoUserId: cleanUserId });
  try {
    await db.collection('user_access').deleteMany({ ssoUserId: cleanUserId });
  } catch {
    // Non-fatal
  }

  // 2. Pull user from teams (memberIds and managerIds)
  let teamsUpdated = 0;
  try {
    const teamRes = await db.collection('teams').updateMany(
      { $or: [{ memberIds: cleanUserId }, { managerIds: cleanUserId }] },
      { $pull: { memberIds: cleanUserId, managerIds: cleanUserId } as any }
    );
    teamsUpdated = teamRes.modifiedCount || 0;
  } catch {
    // Non-fatal
  }

  // 3. Pull from company_settings.assignedUserIds and clear defaultDealOwnerEmail if matching
  try {
    await db.collection('company_settings').updateMany(
      { assignedUserIds: cleanUserId },
      { $pull: { assignedUserIds: cleanUserId } as any }
    );
    if (normalizedTargetEmail) {
      await db.collection('company_settings').updateMany(
        { defaultDealOwnerEmail: { $regex: `^${escapeRegex(normalizedTargetEmail)}$`, $options: 'i' } },
        { $set: { defaultDealOwnerEmail: '' } }
      );
    }
  } catch {
    // Non-fatal
  }

  // 4. Remove personal OAuth connections & stop background Gmail sync cursors
  let integrationsRemoved = 0;
  try {
    const personalConns = await db
      .collection('integration_connections')
      .find({ userId: cleanUserId }, { projection: { id: 1 } })
      .toArray();
    const connIds = personalConns
      .map((c: any) => c?.id)
      .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
    if (connIds.length > 0) {
      await db.collection('gmailSyncCursors').deleteMany({ connectionId: { $in: connIds } });
    }
    const delConns = await db.collection('integration_connections').deleteMany({ userId: cleanUserId });
    integrationsRemoved += delConns.deletedCount || 0;
  } catch {
    // Non-fatal
  }

  // 5. Clean up pending OAuth states, Asana connections, Calendar sync, quotas & private filters
  for (const [collName, filter] of [
    ['integration_oauth_states', { ssoUserId: cleanUserId }],
    ['user_asana_connections', { ssoUserId: cleanUserId }],
    ['asana_oauth_states', { ssoUserId: cleanUserId }],
    ['calendar_sync_settings', { userId: cleanUserId }],
    ['quota_targets', { userId: cleanUserId }],
    ['saved_filters', { ownerId: cleanUserId, visibility: 'private' }],
  ] as const) {
    try {
      const res = await db.collection(collName).deleteMany(filter);
      if (collName === 'user_asana_connections') {
        integrationsRemoved += res.deletedCount || 0;
      }
    } catch {
      // Non-fatal
    }
  }

  // 6. Unassign leads owned by the deleted user across all brand lead collections
  let leadsUnassigned = 0;
  const uniqueLeadCollections = Array.from(
    new Set(Object.values(brandConfigs).map((cfg) => cfg.dbCollection).filter(Boolean))
  );
  for (const collName of uniqueLeadCollections) {
    try {
      const unassignRes = await db.collection(collName).updateMany(
        { assignedTo: cleanUserId },
        { $unset: { assignedTo: '' } }
      );
      leadsUnassigned += unassignRes.modifiedCount || 0;
    } catch {
      // Non-fatal
    }
  }

  return {
    ok: true,
    deletedUserId: cleanUserId,
    deletedEmail: target.email,
    summary: {
      teamsUpdated,
      integrationsRemoved,
      leadsUnassigned,
    },
  };
}
