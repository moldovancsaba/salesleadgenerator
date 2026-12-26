'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Box,
  Title,
  Text,
  Stack,
  Group,
  Button,
  Paper,
  SimpleGrid,
  Loader,
} from '@mantine/core';
import { IconRefresh, IconPlayerPlay, IconBellRinging, IconSettings } from '@tabler/icons-react';
import { AdminDataTable, AdminFormStatus } from '@sovereignsquad/gds-admin/client';
import { StatusBadge, LabelTag, CountBadge } from '@sovereignsquad/gds-core/client';
import { formatSafeDateTime } from '@/lib/format-date';
import { MicrosoftOAuthConfigModal } from '@/app/components/MicrosoftOAuthConfigModal';

type CronJobRow = {
  jobId: string;
  description: string;
  state: 'healthy' | 'stale' | 'failed' | 'never';
  schedule: string;
  lastStartedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastDurationMs: number | null;
};

type EnvReadinessRow = {
  id: string;
  label: string;
  required: boolean;
  configured: boolean;
  note?: string;
};

type OperationsPayload = {
  status: 'ok' | 'degraded';
  checkedAt: string;
  dbLatencyMs: number | null;
  leadCounts: Record<string, { label: string; count: number }>;
  heartbeats: {
    overall: 'ok' | 'degraded';
    staleOrFailedJobs: string[];
    staleGmailConnections: number;
    jobs: Record<
      string,
      {
        state: 'healthy' | 'stale' | 'failed' | 'never';
        schedule: string;
        lastStartedAt: string | null;
        lastSuccessAt: string | null;
        lastError: string | null;
        lastDurationMs: number | null;
      }
    >;
  };
  jobDescriptions: Record<string, string>;
  alerting: {
    configured: boolean;
    recipientsCount: number;
    state: {
      status: 'ok' | 'degraded';
      lastAlertSentAt: string | null;
      lastRecoveredAt: string | null;
    } | null;
  };
  envReadiness: EnvReadinessRow[];
};

export function AdminOperationsClient() {
  const [data, setData] = useState<OperationsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [sendingTestAlert, setSendingTestAlert] = useState(false);
  const [msConfigModalOpened, setMsConfigModalOpened] = useState(false);
  const [cleanupAll, setCleanupAll] = useState<{
    dryRun: boolean;
    totals: { scanned: number; kept: number; unrelated: number; deleted: number };
    results: Array<{
      brand: string;
      scanned: number;
      kept: number;
      unrelated: number;
      deleted: number;
      mailboxes: Array<{ mailbox: string; scanned: number; unrelated: number }>;
    }>;
  } | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);

  async function runCleanupAll(dryRun: boolean) {
    setCleanupBusy(true);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/inbox-cleanup-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.results) throw new Error(json?.error || `Cleanup failed (${res.status})`);
      setCleanupAll(json);
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Cleanup failed' });
    } finally {
      setCleanupBusy(false);
    }
  }

  const loadOperations = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/operations');
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error || `Failed to load operations status (${res.status})`);
      }
      const json: OperationsPayload = await res.json();
      setData(json);
    } catch (err: any) {
      setError(err?.message || 'Failed to load operations status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOperations();
  }, [loadOperations]);

  async function triggerJob(jobId: string) {
    setRunningJobId(jobId);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_job', jobId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json?.error || `Failed to run ${jobId}`);
      }
      setBanner({ type: 'success', message: `Executed "${jobId}" cleanly.` });
      await loadOperations();
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || `Failed to run ${jobId}` });
    } finally {
      setRunningJobId(null);
    }
  }

  async function triggerTestAlert() {
    setSendingTestAlert(true);
    setBanner(null);
    try {
      const res = await fetch('/api/admin/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send_test_alert' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        throw new Error(json?.error || 'Failed to dispatch test alert email');
      }
      setBanner({
        type: 'success',
        message: 'Test health alert email dispatched to super-admin inbox.',
      });
      await loadOperations();
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to dispatch test alert email' });
    } finally {
      setSendingTestAlert(false);
    }
  }

  const jobRows: (CronJobRow & Record<string, unknown>)[] = data
    ? Object.entries(data.heartbeats.jobs).map(([jobId, info]) => ({
        jobId,
        description: data.jobDescriptions[jobId] || jobId,
        ...info,
      }))
    : [];

  const totalLeads = data
    ? Object.values(data.leadCounts).reduce((acc, b) => acc + Math.max(0, b.count), 0)
    : 0;

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>
                Admin — Operations &amp; Health
              </Title>
              {data && (
                <StatusBadge status={data.status === 'ok' ? 'success' : 'danger'}>
                  {data.status === 'ok' ? 'Healthy' : 'Degraded'}
                </StatusBadge>
              )}
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Live background cron heartbeats, automated email alerting, database health, and environment readiness.
            </Text>
          </div>
          <Group gap="xs" wrap="wrap">
            <Button
              size="xs"
              variant="light"
              leftSection={<IconBellRinging size={14} />}
              loading={sendingTestAlert}
              onClick={triggerTestAlert}
            >
              Send Test Alert
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              onClick={loadOperations}
            >
              Refresh
            </Button>
          </Group>
        </Group>

        {banner && (
          <AdminFormStatus
            state={banner.type}
            title={banner.type === 'success' ? 'Completed' : 'Action failed'}
            description={banner.message}
          />
        )}
        {error && <AdminFormStatus state="error" title="Could not load operations" description={error} />}

        {loading && !data ? (
          <Group justify="center" py="xl">
            <Loader size="sm" />
          </Group>
        ) : data ? (
          <>
            <SimpleGrid cols={{ base: 1, sm: 2, md: 4 }} spacing="sm">
              <Paper withBorder p="md" radius="md">
                <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                  System Status
                </Text>
                <Group gap="xs" mt={6} align="center">
                  <StatusBadge status={data.status === 'ok' ? 'success' : 'danger'}>
                    {data.status === 'ok' ? 'All Systems Operational' : 'Attention Needed'}
                  </StatusBadge>
                </Group>
                <Text size="xs" c="dimmed" mt={6}>
                  Checked {formatSafeDateTime(data.checkedAt)}
                </Text>
              </Paper>

              <Paper withBorder p="md" radius="md">
                <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                  Database &amp; Leads
                </Text>
                <Group gap="xs" mt={6} align="center">
                  <Text fw={700} size="lg">
                    {data.dbLatencyMs !== null ? `${data.dbLatencyMs} ms` : '—'}
                  </Text>
                  <CountBadge value={totalLeads} size="sm" srLabel="Total leads across workspaces" />
                </Group>
                <Text size="xs" c="dimmed" mt={6}>
                  {Object.keys(data.leadCounts).length} active workspaces
                </Text>
              </Paper>

              <Paper withBorder p="md" radius="md">
                <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                  Gmail Sync Freshness
                </Text>
                <Group gap="xs" mt={6} align="center">
                  <StatusBadge status={data.heartbeats.staleGmailConnections === 0 ? 'success' : 'warning'}>
                    {data.heartbeats.staleGmailConnections === 0
                      ? '0 Stale Mailboxes'
                      : `${data.heartbeats.staleGmailConnections} Stale`}
                  </StatusBadge>
                </Group>
                <Text size="xs" c="dimmed" mt={6}>
                  2.5h staleness threshold
                </Text>
              </Paper>

              <Paper withBorder p="md" radius="md">
                <Text size="xs" c="dimmed" tt="uppercase" fw={700}>
                  Self-Monitoring Email Alerts
                </Text>
                <Group gap="xs" mt={6} align="center">
                  <StatusBadge status={data.alerting.configured ? 'success' : 'warning'}>
                    {data.alerting.configured
                      ? `Active (${data.alerting.recipientsCount} admin${data.alerting.recipientsCount === 1 ? '' : 's'})`
                      : 'Not Configured'}
                  </StatusBadge>
                </Group>
                <Text size="xs" c="dimmed" mt={6}>
                  Hourly check (`55 * * * *`) · 6h cooldown
                </Text>
              </Paper>
            </SimpleGrid>

            <Paper withBorder p="md" radius="md">
              <Title order={3} size="h4" mb="xs">
                Scheduled Background Jobs (8)
              </Title>
              <AdminDataTable<CronJobRow & Record<string, unknown>>
                rows={jobRows}
                caption="Scheduled Vercel cron jobs and live heartbeats"
                getRowKey={(row) => row.jobId}
                columns={[
                  {
                    key: 'jobId',
                    header: 'Job',
                    rowHeader: true,
                    width: 220,
                    accessor: (row) => (
                      <Stack gap={2}>
                        <Text fw={600} size="sm">
                          {row.jobId}
                        </Text>
                        <Text size="xs" c="dimmed">
                          {row.description}
                        </Text>
                      </Stack>
                    ),
                  },
                  {
                    key: 'schedule',
                    header: 'Cron (UTC)',
                    width: 110,
                    accessor: (row) => <LabelTag size="xs" tone="neutral" label={row.schedule} />,
                  },
                  {
                    key: 'state',
                    header: 'Health',
                    width: 120,
                    accessor: (row) =>
                      row.state === 'healthy' ? (
                        <StatusBadge status="success">Healthy</StatusBadge>
                      ) : row.state === 'never' ? (
                        <StatusBadge status="neutral">Pending first run</StatusBadge>
                      ) : (
                        <StatusBadge status="danger">{row.state === 'failed' ? 'Failed' : 'Stale'}</StatusBadge>
                      ),
                  },
                  {
                    key: 'lastSuccessAt',
                    header: 'Last Success',
                    width: 180,
                    accessor: (row) => formatSafeDateTime(row.lastSuccessAt),
                  },
                  {
                    key: 'duration',
                    header: 'Duration',
                    width: 100,
                    accessor: (row) =>
                      typeof row.lastDurationMs === 'number' ? `${(row.lastDurationMs / 1000).toFixed(1)}s` : '—',
                  },
                  {
                    key: 'actions',
                    header: '',
                    width: 120,
                    align: 'end',
                    accessor: (row) => (
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={<IconPlayerPlay size={12} />}
                        loading={runningJobId === row.jobId}
                        disabled={Boolean(runningJobId && runningJobId !== row.jobId)}
                        onClick={() => triggerJob(row.jobId)}
                      >
                        Run now
                      </Button>
                    ),
                  },
                ]}
              />
            </Paper>

            <Paper withBorder p="md" radius="md">
              <Title order={3} size="h4" mb="xs">
                Unrelated Synced Mail (All Workspaces)
              </Title>
              <Text size="xs" c="dimmed" mb="sm">
                Checks every workspace’s stored Gmail / Outlook mail against its registered leads and partners. Preview first: nothing is deleted until you confirm. Mail stays in the mailboxes.
              </Text>
              {cleanupAll && (
                <Stack gap={4} mb="sm">
                  <Text size="sm" fw={600}>
                    {cleanupAll.dryRun
                      ? `Preview: ${cleanupAll.totals.scanned} messages checked, ${cleanupAll.totals.kept} tied to leads or partners, ${cleanupAll.totals.unrelated} unrelated.`
                      : `Done: ${cleanupAll.totals.deleted} unrelated messages removed, ${cleanupAll.totals.kept} kept.`}
                  </Text>
                  {cleanupAll.results.map((r) => (
                    <Text key={r.brand} size="xs" c="dimmed">
                      {r.brand}: {r.scanned} checked, {r.kept} kept, {r.unrelated} unrelated
                      {r.mailboxes.length > 0
                        ? ` — by mailbox: ${r.mailboxes.map((m) => `${m.mailbox} ${m.unrelated}/${m.scanned}`).join(', ')}`
                        : ''}
                    </Text>
                  ))}
                </Stack>
              )}
              <Group gap="xs">
                <Button size="xs" variant="light" loading={cleanupBusy} onClick={() => runCleanupAll(true)}>
                  Preview all workspaces
                </Button>
                <Button
                  size="xs"
                  color="red"
                  variant="light"
                  loading={cleanupBusy}
                  disabled={!cleanupAll || !cleanupAll.dryRun || cleanupAll.totals.unrelated === 0}
                  onClick={() => runCleanupAll(false)}
                >
                  {cleanupAll && cleanupAll.dryRun && cleanupAll.totals.unrelated > 0
                    ? `Delete ${cleanupAll.totals.unrelated} unrelated messages`
                    : 'Delete unrelated messages'}
                </Button>
              </Group>
            </Paper>

            <Paper withBorder p="md" radius="md">
              <Title order={3} size="h4" mb="xs">
                Production Environment &amp; Integration Readiness
              </Title>
              <AdminDataTable<EnvReadinessRow & Record<string, unknown>>
                rows={data.envReadiness.map((r) => ({ ...r }))}
                caption="Production environment readiness"
                getRowKey={(row) => row.id}
                columns={[
                  {
                    key: 'label',
                    header: 'Capability / Secret',
                    rowHeader: true,
                    width: 340,
                    accessor: (row) => (
                      <Stack gap={2}>
                        <Text fw={600} size="sm">
                          {row.label}
                        </Text>
                        {row.note && (
                          <Text size="xs" c="dimmed">
                            {row.note}
                          </Text>
                        )}
                      </Stack>
                    ),
                  },
                  {
                    key: 'tier',
                    header: 'Tier',
                    width: 110,
                    accessor: (row) => (
                      <LabelTag
                        size="xs"
                        tone={row.required ? 'info' : 'neutral'}
                        label={row.required ? 'Required' : 'Optional'}
                      />
                    ),
                  },
                  {
                    key: 'configured',
                    header: 'Status',
                    width: 210,
                    accessor: (row) => (
                      <Group gap="xs" wrap="nowrap">
                        {row.configured ? (
                          <StatusBadge status="success">Configured</StatusBadge>
                        ) : row.required ? (
                          <StatusBadge status="danger">Missing</StatusBadge>
                        ) : (
                          <StatusBadge status="neutral">Optional (Off)</StatusBadge>
                        )}
                        {row.id === 'microsoft_oauth' && (
                          <Button
                            size="compact-xs"
                            variant="light"
                            leftSection={<IconSettings size={12} />}
                            onClick={() => setMsConfigModalOpened(true)}
                          >
                            {row.configured ? 'Edit' : 'Configure'}
                          </Button>
                        )}
                      </Group>
                    ),
                  },
                ]}
              />
            </Paper>
          </>
        ) : null}
      </Stack>

      <MicrosoftOAuthConfigModal
        opened={msConfigModalOpened}
        onClose={() => setMsConfigModalOpened(false)}
        canManagePlatform
        canManageBrand={false}
        onSaved={(updated) => {
          setBanner({
            type: 'success',
            message: updated.configured
              ? 'Platform Microsoft OAuth configuration saved and active across all workspaces.'
              : 'Stored platform Microsoft OAuth configuration removed.',
          });
          void loadOperations();
        }}
      />
    </Box>
  );
}
