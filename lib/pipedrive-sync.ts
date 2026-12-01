import { ObjectId, type Db } from 'mongodb';
import { getBrandConfig } from '@/app/lib/brand';
import { getActiveConnectionByProvider, getValidCredential } from '@/app/lib/integration-store';
import { fetchWithRetry } from './integration-http';
import { tenantFilter } from './tenant';
import type {
  PipedriveActivityEventInput,
  PipedriveActivityType,
  PipedriveSyncState,
} from './pipedrive-sync-shared';

export type {
  PipedriveActivityEventInput,
  PipedriveActivityType,
  PipedriveSyncState,
};

export type PipedriveFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const PIPEDRIVE_API_BASE = 'https://api.pipedrive.com/v1';

export function resolvePipedriveDealStatus(kanbanColumn?: string | null): 'open' | 'won' | 'lost' {
  const col = (kanbanColumn || '').trim().toUpperCase();
  if (col === 'WON') return 'won';
  if (col === 'LOST') return 'lost';
  return 'open';
}

function toPipedriveDateString(rawDate?: string | null, fallbackDate?: Date): string {
  if (typeof rawDate === 'string' && rawDate.trim()) {
    const trimmed = rawDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  }
  return (fallbackDate ?? new Date()).toISOString().slice(0, 10);
}

async function pipedriveRequest(
  apiToken: string,
  path: string,
  init: RequestInit = {},
  fetchFn: PipedriveFetchFn = fetchWithRetry
): Promise<{ ok: true; data: any } | { ok: false; error: string }> {
  const url = path.startsWith('http') ? path : `${PIPEDRIVE_API_BASE}${path}`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      ...init,
      headers: {
        'x-api-token': apiToken,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
    });
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error reaching Pipedrive API' };
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.success === false) {
    const msg =
      body?.error ||
      body?.error_info ||
      `Pipedrive API error (HTTP ${res.status})`;
    return { ok: false, error: String(msg) };
  }

  return { ok: true, data: body?.data };
}

function deriveDefaultActivityFromLead(lead: Record<string, any>): PipedriveActivityEventInput | undefined {
  const active = lead.activeCadence;
  if (active && active.waitingForTask) {
    const channel = String(active.stepChannel || 'task');
    const activityType: PipedriveActivityType =
      channel === 'call' ? 'call' : channel === 'email' ? 'email' : 'task';
    return {
      eventKey: `cadence:${active.cadenceId}:step:${active.currentStepIndex}`,
      subject: active.approvalRequired
        ? `Approve sequence email draft — ${lead.entity_name || 'Lead'}`
        : active.reminderNote || `Sequence ${channel} step — ${lead.entity_name || 'Lead'}`,
      activityType,
      dueDate: active.taskDueAt || active.stepDueAt,
      done: false,
      note: active.whatsappDraftText || active.reminderNote || undefined,
    };
  }

  if (typeof lead.nextActionDueAt === 'string' && lead.nextActionDueAt.trim()) {
    const dateKey = lead.nextActionDueAt.trim().slice(0, 10);
    return {
      eventKey: `followup:${dateKey}`,
      subject: lead.nextActionNote || `Follow up with ${lead.entity_name || 'Lead'}`,
      activityType: 'task',
      dueDate: dateKey,
      done: false,
      note: lead.nextActionNote || undefined,
    };
  }

  return undefined;
}

export interface PipedriveSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  pipedriveSync?: PipedriveSyncState;
  activityAction?: 'created' | 'updated' | 'none';
}

/**
 * Synchronizes a Sales Haho lead & primary contact to Pipedrive Organization, Person, Deal,
 * and (when present) due or completed Activities (#17).
 *
 * Guarantees:
 * 1. Idempotency: `syncedActivityMap[eventKey]` ensures replaying the same sequence/follow-up/reply
 *    event updates the existing Pipedrive activity (`PUT /v1/activities/{id}`) and never creates a duplicate.
 * 2. Field ownership: Haho pushes agreed firmographic, engagement-status (`open`/`won`/`lost`), and
 *    outreach activity fields; Pipedrive owns canonical `orgId`, `personId`, and `dealId`.
 * 3. Non-destructive error handling: failures never break local Haho mutations; they are recorded on
 *    `lead.pipedriveSync` (`status: 'failed'`, `lastError`, `pendingRetryPayload`) for 1-click retry.
 */
export async function syncLeadWithPipedrive(
  db: Db,
  params: {
    brand: string;
    tenantId?: string;
    leadId: string;
    activityEvent?: PipedriveActivityEventInput;
    useDefaultActivityFromLead?: boolean;
    fetchFn?: PipedriveFetchFn;
    now?: Date;
  }
): Promise<PipedriveSyncResult> {
  const fetchFn = params.fetchFn ?? fetchWithRetry;
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const tenantId = params.tenantId || 'default';

  const config = await getBrandConfig(params.brand as any);
  if (!config) {
    return { ok: false, skipped: true, reason: 'invalid_brand' };
  }

  let conn = await getActiveConnectionByProvider(db, params.brand, tenantId, 'pipedrive');
  if (!conn && tenantId !== 'default') {
    conn = await getActiveConnectionByProvider(db, params.brand, 'default', 'pipedrive');
  }
  if (!conn || conn.status !== 'active') {
    return { ok: true, skipped: true, reason: 'not_connected' };
  }

  let leadObjId: ObjectId;
  try {
    leadObjId = new ObjectId(params.leadId.trim());
  } catch {
    return { ok: false, skipped: true, reason: 'invalid_lead_id' };
  }

  const col = db.collection(config.dbCollection);
  const lead = await col.findOne({ _id: leadObjId, ...tenantFilter(tenantId) });
  if (!lead) {
    return { ok: false, skipped: true, reason: 'lead_not_found' };
  }

  const prevSync: Partial<PipedriveSyncState> =
    lead.pipedriveSync && typeof lead.pipedriveSync === 'object'
      ? (lead.pipedriveSync as Partial<PipedriveSyncState>)
      : {};

  const effectiveEvent =
    params.activityEvent ??
    prevSync.pendingRetryPayload ??
    (params.useDefaultActivityFromLead ? deriveDefaultActivityFromLead(lead) : undefined);

  const persistFailure = async (errorMessage: string): Promise<PipedriveSyncResult> => {
    const failedState: PipedriveSyncState = {
      ...(prevSync.orgId ? { orgId: prevSync.orgId } : {}),
      ...(prevSync.personId ? { personId: prevSync.personId } : {}),
      ...(prevSync.dealId ? { dealId: prevSync.dealId } : {}),
      ...(prevSync.companyDomain ? { companyDomain: prevSync.companyDomain } : {}),
      ...(prevSync.dealUrl ? { dealUrl: prevSync.dealUrl } : {}),
      ...(prevSync.lastSyncedAt ? { lastSyncedAt: prevSync.lastSyncedAt } : {}),
      ...(prevSync.syncedActivityMap ? { syncedActivityMap: prevSync.syncedActivityMap } : {}),
      ...(effectiveEvent ? { pendingRetryPayload: effectiveEvent } : {}),
      status: 'failed',
      lastAttemptAt: nowIso,
      lastError: errorMessage,
    };
    await col.updateOne({ _id: leadObjId }, { $set: { pipedriveSync: failedState } });
    return {
      ok: false,
      reason: errorMessage,
      pipedriveSync: failedState,
    };
  };

  let apiToken: string;
  try {
    apiToken = await getValidCredential(db, conn);
  } catch (err: any) {
    return persistFailure(err?.message || 'Pipedrive API token unavailable');
  }

  let companyDomain = prevSync.companyDomain;
  if (!companyDomain) {
    const meRes = await pipedriveRequest(apiToken, '/users/me', {}, fetchFn);
    if (!meRes.ok) {
      return persistFailure(meRes.error);
    }
    companyDomain =
      typeof meRes.data?.company_domain === 'string' && meRes.data.company_domain.trim()
        ? meRes.data.company_domain.trim()
        : undefined;
  }

  // 1. Upsert Organization
  const orgName = String(lead.entity_name || 'Unnamed Organization').trim();
  const orgAddress = [lead.address, lead.cityName, lead.country].filter(Boolean).join(', ') || undefined;
  let orgId = prevSync.orgId;

  if (orgId) {
    const updOrg = await pipedriveRequest(
      apiToken,
      `/organizations/${orgId}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          name: orgName,
          ...(orgAddress ? { address: orgAddress } : {}),
        }),
      },
      fetchFn
    );
    if (!updOrg.ok) return persistFailure(updOrg.error);
  } else {
    const searchOrg = await pipedriveRequest(
      apiToken,
      `/organizations/search?term=${encodeURIComponent(orgName)}&exact_match=true`,
      {},
      fetchFn
    );
    const foundOrgId = searchOrg.ok ? searchOrg.data?.items?.[0]?.item?.id : undefined;
    if (typeof foundOrgId === 'number') {
      orgId = foundOrgId;
    } else {
      const createOrg = await pipedriveRequest(
        apiToken,
        '/organizations',
        {
          method: 'POST',
          body: JSON.stringify({
            name: orgName,
            ...(orgAddress ? { address: orgAddress } : {}),
          }),
        },
        fetchFn
      );
      if (!createOrg.ok || typeof createOrg.data?.id !== 'number') {
        return persistFailure(createOrg.ok ? 'Pipedrive organization response missing id' : createOrg.error);
      }
      orgId = createOrg.data.id;
    }
  }

  // 2. Upsert Primary Contact Person (when contact exists)
  const primaryContact = Array.isArray(lead.contacts) && lead.contacts[0] ? lead.contacts[0] : null;
  let personId = prevSync.personId;

  if (primaryContact && (primaryContact.name || primaryContact.email || primaryContact.phone)) {
    const personPayload: Record<string, any> = {
      name: String(primaryContact.name || primaryContact.email || orgName).trim(),
      org_id: orgId,
    };
    if (primaryContact.email) {
      personPayload.email = [{ value: String(primaryContact.email).trim(), primary: true, label: 'work' }];
    }
    if (primaryContact.phone) {
      personPayload.phone = [{ value: String(primaryContact.phone).trim(), primary: true, label: 'work' }];
    }

    if (personId) {
      const updPerson = await pipedriveRequest(
        apiToken,
        `/persons/${personId}`,
        { method: 'PUT', body: JSON.stringify(personPayload) },
        fetchFn
      );
      if (!updPerson.ok) return persistFailure(updPerson.error);
    } else {
      const searchTerm = String(primaryContact.email || primaryContact.name || '').trim();
      const searchPerson =
        searchTerm.length >= 2
          ? await pipedriveRequest(
              apiToken,
              `/persons/search?term=${encodeURIComponent(searchTerm)}`,
              {},
              fetchFn
            )
          : { ok: false as const, error: 'skip' };
      const foundPersonId = searchPerson.ok ? searchPerson.data?.items?.[0]?.item?.id : undefined;
      if (typeof foundPersonId === 'number') {
        personId = foundPersonId;
        await pipedriveRequest(
          apiToken,
          `/persons/${personId}`,
          { method: 'PUT', body: JSON.stringify(personPayload) },
          fetchFn
        );
      } else {
        const createPerson = await pipedriveRequest(
          apiToken,
          '/persons',
          { method: 'POST', body: JSON.stringify(personPayload) },
          fetchFn
        );
        if (!createPerson.ok || typeof createPerson.data?.id !== 'number') {
          return persistFailure(createPerson.ok ? 'Pipedrive person response missing id' : createPerson.error);
        }
        personId = createPerson.data.id;
      }
    }
  }

  // 3. Upsert Deal & Agreed Status / Value Fields
  const dealStatus = resolvePipedriveDealStatus(lead.kanbanColumn);
  const dealValue =
    (Array.isArray(lead.deals) && typeof lead.deals[0]?.value === 'number' ? lead.deals[0].value : undefined) ??
    (typeof lead.ticketSizeEstimate?.expected === 'number' ? lead.ticketSizeEstimate.expected : undefined) ??
    (typeof lead.estimated_annual_revenue_usd === 'number' && lead.estimated_annual_revenue_usd > 0
      ? lead.estimated_annual_revenue_usd
      : undefined);
  const dealCurrency =
    (Array.isArray(lead.deals) && lead.deals[0]?.currency) ||
    lead.ticketSizeEstimate?.currency ||
    config.currency ||
    'USD';

  const dealPayload: Record<string, any> = {
    title: `${orgName} — ${config.label}`,
    org_id: orgId,
    ...(personId ? { person_id: personId } : {}),
    status: dealStatus,
    ...(typeof dealValue === 'number' ? { value: dealValue, currency: dealCurrency } : {}),
  };

  let dealId = prevSync.dealId;
  if (dealId) {
    const updDeal = await pipedriveRequest(
      apiToken,
      `/deals/${dealId}`,
      { method: 'PUT', body: JSON.stringify(dealPayload) },
      fetchFn
    );
    if (!updDeal.ok) return persistFailure(updDeal.error);
  } else {
    const createDeal = await pipedriveRequest(
      apiToken,
      '/deals',
      { method: 'POST', body: JSON.stringify(dealPayload) },
      fetchFn
    );
    if (!createDeal.ok || typeof createDeal.data?.id !== 'number') {
      return persistFailure(createDeal.ok ? 'Pipedrive deal response missing id' : createDeal.error);
    }
    dealId = createDeal.data.id;
  }

  // 4. Create or Update Activity Idempotently via `syncedActivityMap[eventKey]`
  const syncedActivityMap: Record<string, number> = {
    ...(prevSync.syncedActivityMap || {}),
  };
  let activityAction: 'created' | 'updated' | 'none' = 'none';

  if (effectiveEvent && effectiveEvent.eventKey) {
    const existingActId = syncedActivityMap[effectiveEvent.eventKey];
    const activityPayload: Record<string, any> = {
      subject: effectiveEvent.subject.slice(0, 255),
      type: effectiveEvent.activityType,
      due_date: toPipedriveDateString(effectiveEvent.dueDate, now),
      done: effectiveEvent.done ? 1 : 0,
      deal_id: dealId,
      org_id: orgId,
      ...(personId ? { person_id: personId } : {}),
      ...(effectiveEvent.note ? { note: effectiveEvent.note.slice(0, 2000) } : {}),
    };

    if (typeof existingActId === 'number') {
      const updAct = await pipedriveRequest(
        apiToken,
        `/activities/${existingActId}`,
        { method: 'PUT', body: JSON.stringify(activityPayload) },
        fetchFn
      );
      if (!updAct.ok) return persistFailure(updAct.error);
      activityAction = 'updated';
    } else {
      const createAct = await pipedriveRequest(
        apiToken,
        '/activities',
        { method: 'POST', body: JSON.stringify(activityPayload) },
        fetchFn
      );
      if (!createAct.ok || typeof createAct.data?.id !== 'number') {
        return persistFailure(createAct.ok ? 'Pipedrive activity response missing id' : createAct.error);
      }
      syncedActivityMap[effectiveEvent.eventKey] = createAct.data.id;
      activityAction = 'created';
    }
  }

  const dealUrl = companyDomain
    ? `https://${companyDomain}.pipedrive.com/deal/${dealId}`
    : `https://app.pipedrive.com/deal/${dealId}`;

  const syncedState: PipedriveSyncState = {
    orgId,
    ...(personId ? { personId } : {}),
    dealId,
    ...(companyDomain ? { companyDomain } : {}),
    dealUrl,
    status: 'synced',
    lastSyncedAt: nowIso,
    lastAttemptAt: nowIso,
    lastError: null,
    syncedActivityMap,
  };

  await col.updateOne(
    { _id: leadObjId },
    {
      $set: {
        pipedriveSync: syncedState,
      },
    }
  );

  return {
    ok: true,
    pipedriveSync: syncedState,
    activityAction,
  };
}
