export type PipedriveActivityType = 'call' | 'email' | 'task';

export interface PipedriveActivityEventInput {
  eventKey: string;
  subject: string;
  activityType: PipedriveActivityType;
  dueDate?: string; // YYYY-MM-DD or ISO string
  done?: boolean;
  note?: string;
}

export interface PipedriveSyncState {
  orgId?: number;
  personId?: number;
  dealId?: number;
  companyDomain?: string;
  dealUrl?: string;
  status: 'synced' | 'failed';
  lastSyncedAt?: string;
  lastAttemptAt: string;
  lastError?: string | null;
  syncedActivityMap?: Record<string, number>;
  pendingRetryPayload?: PipedriveActivityEventInput;
}
