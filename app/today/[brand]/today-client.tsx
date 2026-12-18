'use client';
import { formatSafeDate, formatSafeDateTime } from '@/lib/format-date';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Box,
  Title,
  Text,
  Button,
  Group,
  Stack,
  Paper,
  ActionIcon,
  Modal,
  Loader,
  Menu,
  SegmentedControl,
  Select,
  NumberInput,
  Textarea,
  TextInput,
  SimpleGrid,
  Card,
} from '@mantine/core';
import {
  StatusBadge,
  LabelTag,
  CountBadge,
  InlineAlert,
} from '@sovereignsquad/gds-core/client';
import {
  IconCheck,
  IconClock,
  IconCalendar,
  IconPhone,
  IconBrandLinkedin,
  IconListCheck,
  IconAlertTriangle,
  IconRefresh,
  IconArrowRight,
  IconCalendarPlus,
  IconBuilding,
  IconCoins,
  IconUser,
  IconInbox,
  IconMail,
  IconArrowNarrowRight,
  IconBrandWhatsapp,
  IconSend,
  IconPlayerSkipForward,
  IconExternalLink,
  IconPlugConnected,
} from '@tabler/icons-react';
import type { Brand } from '@/app/lib/brand';
import type {
  TodayCadenceTask,
  TodayFollowUp,
  TodayDealAttention,
  TodayInboundItem,
  TodayUnreadThread,
  TodayAsanaTask,
  TodayViewData,
} from '@/lib/today';

type Props = {
  brand: Brand;
  label: string;
};

const CALL_DISPOSITIONS = [
  { value: 'connected', label: 'Connected / Spoke with prospect' },
  { value: 'voicemail', label: 'Left Voicemail' },
  { value: 'no-answer', label: 'No Answer' },
  { value: 'busy', label: 'Busy Line' },
  { value: 'wrong-number', label: 'Wrong Number' },
  { value: 'not-interested', label: 'Not Interested' },
];

export function TodayClient({ brand, label }: Props) {
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [tab, setTab] = useState<string>('all');
  const [data, setData] = useState<TodayViewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  // Call modal state
  const [callModalLead, setCallModalLead] = useState<{
    id: string;
    entityName: string;
    contactName?: string;
    contactKey?: string;
  } | null>(null);
  const [callDisposition, setCallDisposition] = useState<string>('connected');
  const [callDuration, setCallDuration] = useState<number>(5);
  const [callNotes, setCallNotes] = useState<string>('');
  const [callSubmitting, setCallSubmitting] = useState(false);
  const [calendarSyncingId, setCalendarSyncingId] = useState<string | null>(null);
  const [syncedCalendarIds, setSyncedCalendarIds] = useState<Record<string, boolean>>({});
  const [draftEdits, setDraftEdits] = useState<Record<string, { subject: string; body: string }>>({});
  const [asanaModalOpen, setAsanaModalOpen] = useState(false);
  const [asanaToken, setAsanaToken] = useState('');
  const [asanaConnecting, setAsanaConnecting] = useState(false);
  const [asanaConnectError, setAsanaConnectError] = useState<string | null>(null);

  const fetchTodayData = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const res = await fetch(`/api/today/${brand}?scope=${scope}&timezone=${encodeURIComponent(tz)}`);
      if (!res.ok) {
        throw new Error(`Failed to load Today queue (${res.status})`);
      }
      const json: TodayViewData = await res.json();
      setData(json);
    } catch (err: any) {
      setError(err?.message || 'Error loading Today data');
    } finally {
      setLoading(false);
    }
  }, [brand, scope]);

  useEffect(() => {
    fetchTodayData();
  }, [fetchTodayData]);

  const handleCompleteCadenceStep = async (leadId: string, skipDraft = false) => {
    try {
      setActionInProgress(leadId);
      const res = await fetch(`/api/leads/${leadId}/cadence/complete-step?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          skipDraft
            ? { action: 'skip_draft', note: 'Sequence approval draft skipped on Today dashboard' }
            : { note: 'Completed via Today execution queue' }
        ),
      });
      if (!res.ok) throw new Error('Failed to complete cadence task');
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Action failed');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleApproveCadenceDraft = async (task: TodayCadenceTask) => {
    const edit = draftEdits[task.leadId];
    const subject = edit?.subject ?? task.approvalDraft?.subject ?? '';
    const body = edit?.body ?? task.approvalDraft?.body ?? '';
    try {
      setActionInProgress(`approve-${task.leadId}`);
      const res = await fetch(`/api/leads/${task.leadId}/cadence/approve-draft?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject, body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Failed to approve and send sequence draft');
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Approve & send failed');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleMarkActionDone = async (leadId: string, markInboundReviewed = false) => {
    try {
      setActionInProgress(leadId);
      const res = await fetch(`/api/leads/${leadId}/action-done?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          note: markInboundReviewed
            ? 'Inbound capture reviewed via Today execution queue'
            : 'Marked done via Today execution queue',
          ...(markInboundReviewed ? { markInboundReviewed: true } : {}),
        }),
      });
      if (!res.ok) throw new Error('Failed to mark follow-up completed');
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Action failed');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleSnooze = async (leadId: string, duration: string) => {
    try {
      setActionInProgress(leadId);
      const res = await fetch(`/api/leads/${leadId}/snooze?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ duration }),
      });
      if (!res.ok) throw new Error('Failed to snooze reminder');
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Action failed');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleSyncToCalendar = async (params: {
    taskId: string;
    leadId: string;
    title: string;
    dueAt: string;
    channel?: string;
    contactName?: string;
    contactEmail?: string;
    companyName?: string;
    instructions?: string;
  }) => {
    try {
      setCalendarSyncingId(params.taskId);
      const res = await fetch('/api/calendar/sync-task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand,
          ...params,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.synced) {
        alert(
          json.reason === 'not_connected'
            ? 'Google Calendar is not connected. Connect Google Calendar in Settings → Integrations first.'
            : `Calendar sync skipped: ${json.reason || json.error || 'Unknown reason'}`
        );
        return;
      }
      setSyncedCalendarIds((prev) => ({ ...prev, [params.taskId]: true }));
    } catch (err: any) {
      alert(err?.message || 'Failed to sync reminder to Google Calendar');
    } finally {
      setCalendarSyncingId(null);
    }
  };

  const handleLogCallSubmit = async () => {
    if (!callModalLead) return;
    try {
      setCallSubmitting(true);
      const contactKey = callModalLead.contactKey || callModalLead.contactName || 'Primary Contact';
      const res = await fetch(`/api/leads/${callModalLead.id}/activity?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactKey,
          disposition: callDisposition,
          durationMinutes: callDuration,
          note: callNotes,
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to log call');
      }
      setCallModalLead(null);
      setCallNotes('');
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Failed to log call');
    } finally {
      setCallSubmitting(false);
    }
  };

  // Issue #313: 1-click inline call disposition without blocking modal
  const handleInlineCallDisposition = async (lead: {
    id: string;
    entityName: string;
    contactName?: string;
    contactKey?: string;
  }, disposition: 'connected' | 'voicemail' | 'no-answer') => {
    try {
      setActionInProgress(`call-${lead.id}-${disposition}`);
      const contactKey = lead.contactKey || lead.contactName || 'Primary Contact';
      const dispositionLabels: Record<string, string> = {
        connected: 'Connected / Spoke with prospect (Quick log)',
        voicemail: 'Left Voicemail (Quick log)',
        'no-answer': 'No Answer (Quick log)',
      };
      const res = await fetch(`/api/leads/${lead.id}/activity?brand=${brand}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contactKey,
          disposition,
          durationMinutes: disposition === 'connected' ? 3 : 1,
          note: dispositionLabels[disposition] || 'Call logged via Today quick actions',
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to log quick call');
      }
      await fetchTodayData();
    } catch (err: any) {
      alert(err?.message || 'Failed to log quick call');
    } finally {
      setActionInProgress(null);
    }
  };

  const handleConnectAsanaPat = async () => {
    if (!asanaToken.trim()) return;
    setAsanaConnecting(true);
    setAsanaConnectError(null);
    try {
      const res = await fetch('/api/user/integrations/asana', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: asanaToken.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Could not verify Asana token');
      }
      setAsanaToken('');
      setAsanaModalOpen(false);
      await fetchTodayData();
    } catch (err: any) {
      setAsanaConnectError(err?.message || 'Could not connect Asana');
    } finally {
      setAsanaConnecting(false);
    }
  };

  const handleDisconnectAsana = async () => {
    setAsanaConnecting(true);
    try {
      await fetch('/api/user/integrations/asana', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disconnect' }),
      });
      await fetchTodayData();
    } finally {
      setAsanaConnecting(false);
    }
  };

  const counts = data?.counts ?? {
    total: 0,
    cadenceTasks: 0,
    overdueFollowUps: 0,
    dueTodayFollowUps: 0,
    dealsNeedingAttention: 0,
    inboundQueue: 0,
    asanaTasks: 0,
  };

  const summaryTileStyle = (targetTab: string) => ({
    cursor: 'pointer',
    borderColor: tab === targetTab ? 'var(--color-navy)' : undefined,
    boxShadow: tab === targetTab ? '0 0 0 1px var(--color-navy)' : undefined,
  });

  const handleTileKeyDown = (targetTab: string) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setTab(targetTab);
    }
  };

  const formatDealAmount = (value: number, currency?: string) => {
    const code = (currency || 'EUR').toUpperCase();
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: code,
        maximumFractionDigits: 0,
      }).format(value);
    } catch {
      return `${code} ${value.toLocaleString()}`;
    }
  };

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="lg">
        {/* Compact Application Header matching Contacts reference */}
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>
                {label} Today&apos;s Work
              </Title>
              <CountBadge value={counts.total} size="md" srLabel="Actions pending" />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              {data?.date
                ? formatSafeDate(data.date + 'T12:00:00Z', "—", undefined, {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  })
                : 'Your daily action stream'}
              {data?.timezone ? ` · ${data.timezone}` : ''}
            </Text>
          </div>
          <Group gap="xs">
            <SegmentedControl
              value={scope}
              onChange={(val) => setScope(val as 'mine' | 'all')}
              data={[
                { label: 'My queue', value: 'mine' },
                { label: 'All reps', value: 'all' },
              ]}
              size="xs"
            />
            <ActionIcon
              variant="default"
              size="md"
              aria-label="Refresh today queue"
              onClick={fetchTodayData}
              loading={loading}
            >
              <IconRefresh size={16} />
            </ActionIcon>
          </Group>
        </Group>

        {/* Metric summary strip — every card interactively filters its queue or drills into Inbox */}
        <SimpleGrid cols={{ base: 2, sm: 3, md: 6 }} spacing="md">
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'all'}
            onClick={() => setTab('all')}
            onKeyDown={handleTileKeyDown('all')}
            style={summaryTileStyle('all')}
          >
            <Text size="xs" c="dimmed" fw={600} tt="uppercase">
              Total Queue
            </Text>
            <Title order={3} mt={4}>
              {counts.total}
            </Title>
            <Text size="xs" c="dimmed">
              actions pending
            </Text>
          </Card>
          <Card
            component={Link}
            href={`/inbox/${brand}?stream=inbox&unread=true`}
            withBorder
            padding="sm"
            radius="md"
            style={{ textDecoration: 'none', color: 'inherit' }}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c="dimmed" fw={600} tt="uppercase">
                Unread Inbox
              </Text>
              {data?.inboxSummary?.syncState === 'failed' ? (
                <StatusBadge status="danger" size="xs">
                  Sync Error
                </StatusBadge>
              ) : data?.inboxSummary?.syncState === 'stale' ? (
                <StatusBadge status="warning" size="xs">
                  Stale Sync
                </StatusBadge>
              ) : data?.inboxSummary?.syncState === 'disconnected' ? (
                <StatusBadge status="neutral" size="xs">
                  Disconnected
                </StatusBadge>
              ) : (data?.inboxSummary?.unreadConversations ?? 0) > 0 ? (
                <StatusBadge status="info" size="xs">
                  Unread
                </StatusBadge>
              ) : null}
            </Group>
            <Title order={3} mt={4} c={(data?.inboxSummary?.unreadConversations ?? 0) > 0 ? 'indigo' : undefined}>
              {data?.inboxSummary?.unreadConversations ?? 0}
            </Title>
            <Text size="xs" c="dimmed">
              unread conversations · {data?.inboxSummary?.providerLabel || 'Gmail Inbox'}
            </Text>
            {data?.inboxSummary?.syncState === 'disconnected' ? (
              <Text size="10px" c="dimmed" mt={2}>
                Connect Gmail or Outlook to sync mail
              </Text>
            ) : data?.inboxSummary?.lastSuccessAt ? (
              <Text size="10px" c={data.inboxSummary.isStale ? 'orange' : 'dimmed'} mt={2}>
                Last synced{' '}
                {formatSafeDateTime(data.inboxSummary.lastSuccessAt, "—", undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </Text>
            ) : null}
          </Card>
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'overdue'}
            onClick={() => setTab('overdue')}
            onKeyDown={handleTileKeyDown('overdue')}
            style={summaryTileStyle('overdue')}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c={counts.overdueFollowUps > 0 ? 'red' : 'dimmed'} fw={600} tt="uppercase">
                Overdue
              </Text>
              {counts.overdueFollowUps > 0 && (
                <StatusBadge status="danger" withIcon size="xs">
                  Urgent
                </StatusBadge>
              )}
            </Group>
            <Title order={3} mt={4} c={counts.overdueFollowUps > 0 ? 'red' : undefined}>
              {counts.overdueFollowUps}
            </Title>
            <Text size="xs" c="dimmed">
              past due date
            </Text>
          </Card>
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'due_today'}
            onClick={() => setTab('due_today')}
            onKeyDown={handleTileKeyDown('due_today')}
            style={summaryTileStyle('due_today')}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c="dimmed" fw={600} tt="uppercase">
                Due Today
              </Text>
              {counts.dueTodayFollowUps > 0 && (
                <StatusBadge status="warning" size="xs">
                  Today
                </StatusBadge>
              )}
            </Group>
            <Title order={3} mt={4}>
              {counts.dueTodayFollowUps}
            </Title>
            <Text size="xs" c="dimmed">
              scheduled touches
            </Text>
          </Card>
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'cadence'}
            onClick={() => setTab('cadence')}
            onKeyDown={handleTileKeyDown('cadence')}
            style={summaryTileStyle('cadence')}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c="dimmed" fw={600} tt="uppercase">
                Cadence Steps
              </Text>
              {counts.cadenceTasks > 0 && (
                <StatusBadge status="info" size="xs">
                  Sequences
                </StatusBadge>
              )}
            </Group>
            <Title order={3} mt={4}>
              {counts.cadenceTasks}
            </Title>
            <Text size="xs" c="dimmed">
              manual tasks
            </Text>
          </Card>
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'deals'}
            onClick={() => setTab('deals')}
            onKeyDown={handleTileKeyDown('deals')}
            style={summaryTileStyle('deals')}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c="dimmed" fw={600} tt="uppercase">
                Stale Deals
              </Text>
              {counts.dealsNeedingAttention > 0 && (
                <StatusBadge status="warning" withIcon size="xs">
                  Attention
                </StatusBadge>
              )}
            </Group>
            <Title order={3} mt={4}>
              {counts.dealsNeedingAttention}
            </Title>
            <Text size="xs" c="dimmed">
              past close / inactive
            </Text>
          </Card>
          <Card
            withBorder
            padding="sm"
            radius="md"
            role="button"
            tabIndex={0}
            aria-pressed={tab === 'inbound'}
            onClick={() => setTab('inbound')}
            onKeyDown={handleTileKeyDown('inbound')}
            style={summaryTileStyle('inbound')}
          >
            <Group justify="space-between" align="center">
              <Text size="xs" c="dimmed" fw={600} tt="uppercase">
                Inbound Queue
              </Text>
              {(counts.inboundQueue || 0) > 0 && (
                <StatusBadge status="info" withIcon size="xs">
                  Review
                </StatusBadge>
              )}
            </Group>
            <Title order={3} mt={4} c={(counts.inboundQueue || 0) > 0 ? 'blue' : undefined}>
              {counts.inboundQueue || 0}
            </Title>
            <Text size="xs" c="dimmed">
              forms & captures
            </Text>
          </Card>
        </SimpleGrid>

        {/* Filter tabs */}
        <SegmentedControl
          value={tab}
          onChange={setTab}
          data={[
            { label: `All (${counts.total})`, value: 'all' },
            { label: `Unread Mail (${data?.inboxSummary?.unreadConversations ?? 0})`, value: 'unread_mail' },
            { label: `Inbound (${counts.inboundQueue || 0})`, value: 'inbound' },
            { label: `Overdue (${counts.overdueFollowUps})`, value: 'overdue' },
            { label: `Due Today (${counts.dueTodayFollowUps})`, value: 'due_today' },
            { label: `Cadence Tasks (${counts.cadenceTasks})`, value: 'cadence' },
            { label: `Deals Attention (${counts.dealsNeedingAttention})`, value: 'deals' },
            { label: `Asana (${counts.asanaTasks || 0})`, value: 'asana' },
          ]}
          fullWidth
        />

        {/* Assigned Asana To-Dos (Read-only v1, #04) */}
        {(tab === 'all' || tab === 'asana') && data?.asanaSummary && (
          <Paper withBorder p="md" radius="md">
            <Stack gap="xs">
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Group gap="xs" align="center">
                  <IconListCheck size={18} color="var(--mantine-color-pink-6)" />
                  <Text size="sm" fw={700}>
                    My Assigned Asana To-Dos
                  </Text>
                  {data.asanaSummary.state === 'connected' && (
                    <CountBadge value={data.asanaSummary.tasks.length} size="sm" srLabel="Assigned Asana tasks" />
                  )}
                  {data.asanaSummary.state === 'connected' && data.asanaSummary.connectedAccount && (
                    <LabelTag tone="success" size="xs" label={data.asanaSummary.connectedAccount} />
                  )}
                  {(data.asanaSummary.state === 'expired' || data.asanaSummary.state === 'error') && (
                    <StatusBadge status="danger" size="xs">
                      {data.asanaSummary.state === 'expired' ? 'Reconnect Required' : 'Sync Error'}
                    </StatusBadge>
                  )}
                </Group>

                <Group gap="xs">
                  {data.asanaSummary.state === 'connected' ? (
                    <>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        leftSection={<IconRefresh size={13} />}
                        onClick={() => void fetchTodayData()}
                        loading={loading}
                      >
                        Refresh Asana
                      </Button>
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="gray"
                        onClick={() => void handleDisconnectAsana()}
                        loading={asanaConnecting}
                      >
                        Disconnect
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="xs"
                      variant="light"
                      color={data.asanaSummary.state === 'disconnected' ? 'indigo' : 'red'}
                      leftSection={<IconPlugConnected size={14} />}
                      onClick={() => {
                        setAsanaConnectError(null);
                        setAsanaModalOpen(true);
                      }}
                    >
                      {data.asanaSummary.state === 'disconnected' ? 'Connect Asana' : 'Reconnect Asana'}
                    </Button>
                  )}
                </Group>
              </Group>

              {data.asanaSummary.state === 'disconnected' && (
                <Text size="xs" c="dimmed">
                  Connect your personal Asana account to display your assigned open to-dos, due dates, and source links right alongside your daily CRM queue (read-only).
                </Text>
              )}

              {(data.asanaSummary.state === 'expired' || data.asanaSummary.state === 'error') && (
                <InlineAlert
                  severity="warning"
                  title="Asana connection needs attention"
                  message={
                    data.asanaSummary.lastError ||
                    'Your Asana token expired or was revoked. Reconnect your Asana account to resume syncing assigned to-dos.'
                  }
                />
              )}

              {data.asanaSummary.state === 'connected' && data.asanaSummary.tasks.length === 0 && (
                <Text size="xs" c="dimmed">
                  All clear — no open tasks currently assigned to you in Asana.
                </Text>
              )}

              {data.asanaSummary.state === 'connected' && data.asanaSummary.tasks.length > 0 && (
                <Stack gap={6}>
                  {data.asanaSummary.tasks.map((task: TodayAsanaTask) => (
                    <Paper key={task.gid} withBorder p="xs" radius="sm" bg="var(--mantine-color-gray-0)">
                      <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                        <div style={{ flex: 1, minWidth: 200 }}>
                          <Group gap={6} wrap="wrap" align="center">
                            <Text size="sm" fw={600}>
                              {task.name}
                            </Text>
                            {task.dueOn ? (
                              <StatusBadge
                                size="xs"
                                status={task.isOverdue ? 'danger' : task.isDueToday ? 'warning' : 'neutral'}
                              >
                                {task.isOverdue ? `Overdue · ${task.dueOn}` : task.isDueToday ? `Due Today · ${task.dueOn}` : `Due ${task.dueOn}`}
                              </StatusBadge>
                            ) : (
                              <LabelTag tone="neutral" size="xs" label="No due date" />
                            )}
                            {task.projectNames.map((proj) => (
                              <LabelTag key={proj} tone="info" size="xs" label={proj} />
                            ))}
                          </Group>
                          <Text size="11px" c="dimmed">
                            Asana · {task.workspaceName}
                          </Text>
                        </div>
                        <Button
                          component="a"
                          href={task.permalinkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          size="compact-xs"
                          variant="default"
                          rightSection={<IconExternalLink size={12} />}
                        >
                          Open in Asana
                        </Button>
                      </Group>
                    </Paper>
                  ))}
                </Stack>
              )}
            </Stack>
          </Paper>
        )}

        {/* Content body */}
        {loading && !data ? (
          <Group justify="center" py="xl">
            <Loader size="md" />
            <Text size="sm" c="dimmed">
              Loading today&apos;s queue...
            </Text>
          </Group>
        ) : error ? (
          <InlineAlert severity="error" title="Queue Error" message={error} />
        ) : tab === 'asana' ? null : tab === 'all' &&
          counts.total === 0 &&
          (data?.inboxSummary?.unreadThreads?.length ?? 0) === 0 ? (
          <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
            <ActionIcon color="green" variant="light" size={48} radius="xl" style={{ margin: '0 auto 12px' }}>
              <IconCheck size={28} />
            </ActionIcon>
            <Title order={4} fw={600}>
              You&apos;re all caught up for today!
            </Title>
            <Text size="sm" c="dimmed" mt={4} maw={420} mx="auto">
              No unread inbox replies, overdue follow-ups, pending cadence tasks, or stale deals requiring immediate attention.
            </Text>
          </Paper>
        ) : (
          <Stack gap="md">
            {/* Per-tab connected empty states so selecting any 0-count tab never renders a blank void */}
            {tab === 'unread_mail' && (data?.inboxSummary?.unreadThreads?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>No unread inbox conversations</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  {data?.inboxSummary?.syncState === 'disconnected'
                    ? 'Connect your Google or Microsoft Outlook mailbox in My Account & Integrations to sync incoming correspondence.'
                    : 'Every synced conversation in your connected mailbox has been read.'}
                </Text>
                <Button component={Link} href={`/inbox/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Open Inbox
                </Button>
              </Paper>
            )}
            {tab === 'inbound' && (data?.inboundQueue?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>No unreviewed inbound captures</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  New submissions from public web forms, campaign landing pages, and the LinkedIn capture extension appear here for triage.
                </Text>
                <Button component={Link} href={`/outreach/landing-pages/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Manage Landing Pages &amp; Forms
                </Button>
              </Paper>
            )}
            {tab === 'overdue' && (data?.overdueFollowUps?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>No overdue follow-ups</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  You have zero past-due follow-up commitments. Schedule follow-up dates on any lead card in Pipeline.
                </Text>
                <Button component={Link} href={`/sales/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Open Pipeline
                </Button>
              </Paper>
            )}
            {tab === 'due_today' && (data?.dueTodayFollowUps?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>No follow-ups scheduled for today</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  Schedule a follow-up reminder on any lead in Pipeline to track daily touches here.
                </Text>
                <Button component={Link} href={`/sales/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Open Pipeline
                </Button>
              </Paper>
            )}
            {tab === 'cadence' && (data?.cadenceTasks?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>No due sequence tasks</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  Manual call, LinkedIn, WhatsApp, and approval-draft steps appear here when enrolled leads reach a due step.
                </Text>
                <Button component={Link} href={`/outreach/cadences/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Manage Sequences
                </Button>
              </Paper>
            )}
            {tab === 'deals' && (data?.dealsNeedingAttention?.length ?? 0) === 0 && (
              <Paper p="xl" withBorder style={{ textAlign: 'center' }}>
                <Title order={4} fw={600}>All active pipeline deals are up to date</Title>
                <Text size="sm" c="dimmed" mt={4} mb="md" maw={420} mx="auto">
                  Active opportunities in Qualified, Engaged, or Proposal appear here when past close date or untouched for 7+ days.
                </Text>
                <Button component={Link} href={`/sales/${brand}`} size="xs" variant="default" rightSection={<IconArrowRight size={14} />}>
                  Open Pipeline
                </Button>
              </Paper>
            )}

            {/* Unread Inbox Stream — connects the Unread Inbox tile directly into Today's Work */}
            {(tab === 'all' || tab === 'unread_mail') &&
              data?.inboxSummary?.unreadThreads &&
              data.inboxSummary.unreadThreads.length > 0 && (
                <Stack gap="xs">
                  <Group justify="space-between" align="center" wrap="wrap">
                    <Group gap="xs" align="center">
                      <Text size="sm" fw={700} c="dimmed" tt="uppercase">
                        Unread Inbox Conversations ({data.inboxSummary.unreadConversations})
                      </Text>
                      {(data.inboxSummary.unreadCrmConversations ?? 0) > 0 && (
                        <StatusBadge status="info" size="xs">
                          {data.inboxSummary.unreadCrmConversations} CRM Lead{data.inboxSummary.unreadCrmConversations === 1 ? '' : 's'}
                        </StatusBadge>
                      )}
                    </Group>
                    <Button
                      component={Link}
                      href={`/inbox/${brand}?stream=inbox&unread=true`}
                      size="compact-xs"
                      variant="subtle"
                      rightSection={<IconArrowRight size={12} />}
                    >
                      Open all {data.inboxSummary.unreadConversations} unread in Inbox
                    </Button>
                  </Group>
                  {(tab === 'all'
                    ? data.inboxSummary.unreadThreads.slice(0, 5)
                    : data.inboxSummary.unreadThreads
                  ).map((thread: TodayUnreadThread) => (
                    <Paper key={thread.threadId} withBorder p="md" radius="md">
                      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                        <Group gap="sm" align="flex-start" style={{ flex: 1, minWidth: 220 }}>
                          <ActionIcon variant="light" size="lg" radius="md">
                            <IconMail size={18} />
                          </ActionIcon>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <Group gap="xs" wrap="wrap" align="center">
                              <Text fw={700} size="sm">
                                {thread.senderName}
                              </Text>
                              {thread.isCrmLead && (
                                <StatusBadge status="success" size="xs">
                                  CRM Lead{thread.leadName ? `: ${thread.leadName}` : ''}
                                </StatusBadge>
                              )}
                              {thread.leadStage && (
                                <LabelTag size="xs" tone="neutral" label={thread.leadStage} />
                              )}
                              <Text size="xs" c="dimmed">
                                · {formatSafeDateTime(thread.lastMessageAt, '—')}
                              </Text>
                            </Group>
                            <Text size="xs" fw={600} mt={2} truncate>
                              {thread.subject}
                            </Text>
                            {thread.snippet && (
                              <Text size="xs" c="dimmed" mt={2} lineClamp={1}>
                                {thread.snippet}
                              </Text>
                            )}
                          </div>
                        </Group>
                        <Group gap="xs">
                          {thread.leadId && (
                            <Button
                              component={Link}
                              href={`/sales/${brand}?leadId=${encodeURIComponent(thread.leadId)}`}
                              size="xs"
                              variant="default"
                            >
                              Open Lead
                            </Button>
                          )}
                          <Button
                            component={Link}
                            href={`/inbox/${brand}?thread=${encodeURIComponent(thread.threadId)}`}
                            size="xs"
                            variant="light"
                            rightSection={<IconArrowNarrowRight size={14} />}
                          >
                            Reply in Inbox
                          </Button>
                        </Group>
                      </Group>
                    </Paper>
                  ))}
                </Stack>
              )}

            {/* 0. Inbound Queue */}
            {(tab === 'all' || tab === 'inbound') && data && data.inboundQueue && data.inboundQueue.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" fw={700} c="dimmed" tt="uppercase">
                  Inbound & Extension Captures ({data.inboundQueue.length})
                </Text>
                {data.inboundQueue.map((item: TodayInboundItem) => (
                  <Paper key={item.leadId} withBorder p="md" radius="md">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="sm" align="flex-start">
                        <ActionIcon variant="light" color="blue" size="lg" radius="md">
                          <IconInbox size={20} />
                        </ActionIcon>
                        <div>
                          <Group gap="xs">
                            <Link
                              href={`/sales/${brand}?leadId=${encodeURIComponent(item.leadId)}`}
                              style={{ textDecoration: 'none', color: 'inherit' }}
                            >
                              <Text fw={600} size="sm" className="hover:underline">
                                {item.entityName}
                              </Text>
                            </Link>
                            <StatusBadge status="info" size="xs">
                              {item.source === 'LINKEDIN_EXTENSION'
                                ? 'LinkedIn Capture'
                                : item.campaign || String(item.source || '').toLowerCase().startsWith('landing_')
                                ? `Landing Page${item.campaign ? `: ${item.campaign}` : ''}`
                                : 'Inbound Form'}
                            </StatusBadge>
                            {item.kanbanColumn && item.kanbanColumn !== 'DISCOVERED' && (
                              <LabelTag size="xs" tone="info" label={item.kanbanColumn} />
                            )}
                            {item.buyingRole && (
                              <LabelTag size="xs" tone="neutral" label={item.buyingRole} />
                            )}
                          </Group>
                          <Group gap="xs" mt={2}>
                            {item.contactName && (
                              <Text size="xs" c="dimmed">
                                <IconUser size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                {item.contactName} {item.contactTitle ? `· ${item.contactTitle}` : ''}
                              </Text>
                            )}
                            {item.contactEmail && (
                              <Text size="xs" c="dimmed">
                                <IconMail size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                {item.contactEmail}
                              </Text>
                            )}
                            {item.linkedinUrl && (
                              <Text
                                component="a"
                                href={item.linkedinUrl}
                                target="_blank"
                                rel="noreferrer"
                                size="xs"
                                c="blue"
                              >
                                <IconBrandLinkedin size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                LinkedIn Profile
                              </Text>
                            )}
                          </Group>
                          {item.notes && (
                            <Text size="xs" c="slate" mt={4} style={{ fontStyle: 'italic', maxWidth: '600px' }} lineClamp={2}>
                              &ldquo;{item.notes}&rdquo;
                            </Text>
                          )}
                        </div>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant="default"
                          leftSection={<IconCheck size={14} />}
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleMarkActionDone(item.leadId, true)}
                        >
                          Mark Reviewed
                        </Button>
                        <Button
                          component={Link}
                          href={`/sales/${brand}?leadId=${encodeURIComponent(item.leadId)}`}
                          size="xs"
                          variant="light"
                          rightSection={<IconArrowNarrowRight size={14} />}
                        >
                          Review Lead
                        </Button>
                      </Group>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            )}

            {/* 1. Cadence Tasks */}
            {(tab === 'all' || tab === 'cadence') && data && data.cadenceTasks.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" fw={700} c="dimmed" tt="uppercase">
                  Cadence Manual Tasks ({data.cadenceTasks.length})
                </Text>
                {data.cadenceTasks.map((task: TodayCadenceTask) => (
                  <Paper key={task.leadId} withBorder p="md" radius="md">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="sm" align="flex-start">
                        <ActionIcon
                          variant="light"
                          color={
                            task.approvalRequired
                              ? 'indigo'
                              : task.channel === 'whatsapp'
                              ? 'teal'
                              : task.channel === 'call'
                              ? 'green'
                              : task.channel === 'linkedin'
                              ? 'blue'
                              : 'gray'
                          }
                          size="lg"
                          radius="md"
                        >
                          {task.approvalRequired ? (
                            <IconMail size={20} />
                          ) : task.channel === 'whatsapp' ? (
                            <IconBrandWhatsapp size={20} />
                          ) : task.channel === 'call' ? (
                            <IconPhone size={20} />
                          ) : task.channel === 'linkedin' ? (
                            <IconBrandLinkedin size={20} />
                          ) : (
                            <IconListCheck size={20} />
                          )}
                        </ActionIcon>
                        <div>
                          <Group gap="xs">
                            <Link
                              href={`/sales/${brand}?leadId=${encodeURIComponent(task.leadId)}`}
                              style={{ textDecoration: 'none', color: 'inherit' }}
                            >
                              <Text fw={600} size="sm" className="hover:underline">
                                {task.entityName}
                              </Text>
                            </Link>
                            <LabelTag
                              tone={task.approvalRequired ? 'warning' : 'info'}
                              size="xs"
                              label={task.approvalRequired ? 'APPROVAL DRAFT' : task.channel.toUpperCase()}
                            />
                            {task.preferredReplyChannel && (
                              <LabelTag
                                tone="success"
                                size="xs"
                                label={`Active channel: ${task.preferredReplyChannel.toUpperCase()}`}
                              />
                            )}
                            {task.channelEligibilityIssue === 'missing_phone' && (
                              <StatusBadge size="xs" status="warning">
                                Missing Phone — Fallback
                              </StatusBadge>
                            )}
                            {task.cadenceName && (
                              <LabelTag
                                tone="neutral"
                                size="xs"
                                label={`${task.cadenceName} · Step ${task.stepIndex}${task.totalSteps ? ` of ${task.totalSteps}` : ''}`}
                              />
                            )}
                          </Group>
                          <Group gap="xs" mt={2}>
                            {task.contactName && (
                              <Text size="xs" c="dimmed">
                                <IconUser size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                {task.contactName}
                              </Text>
                            )}
                            {task.contactEmail && (
                              <Text size="xs" c="dimmed">
                                ({task.contactEmail})
                              </Text>
                            )}
                            {task.assignedTo && (
                              <Text size="xs" c="dimmed">
                                · Rep: {task.assignedTo}
                              </Text>
                            )}
                          </Group>
                          {task.reminderNote && (
                            <Text size="xs" c="slate" mt={4} style={{ fontStyle: 'italic' }}>
                              &ldquo;{task.reminderNote}&rdquo;
                            </Text>
                          )}
                        </div>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant={syncedCalendarIds[`cadence-${task.leadId}-${task.stepIndex}`] ? 'light' : 'default'}
                          color={syncedCalendarIds[`cadence-${task.leadId}-${task.stepIndex}`] ? 'green' : undefined}
                          leftSection={<IconCalendar size={14} />}
                          loading={calendarSyncingId === `cadence-${task.leadId}-${task.stepIndex}`}
                          onClick={() =>
                            handleSyncToCalendar({
                              taskId: `cadence-${task.leadId}-${task.stepIndex}`,
                              leadId: task.leadId,
                              title: task.reminderNote || `${task.channel.toUpperCase()} Step ${task.stepIndex} - ${task.entityName}`,
                              dueAt: task.taskDueAt,
                              channel: task.channel,
                              contactName: task.contactName,
                              contactEmail: task.contactEmail,
                              companyName: task.entityName,
                              instructions: task.reminderNote,
                            })
                          }
                        >
                          {syncedCalendarIds[`cadence-${task.leadId}-${task.stepIndex}`] ? 'Synced' : 'Sync Cal'}
                        </Button>
                        {task.channel === 'call' && (
                          <Group gap={4}>
                            <Button
                              size="xs"
                              variant="subtle"
                              color="teal"
                              loading={actionInProgress === `call-${task.leadId}-connected`}
                              onClick={() =>
                                handleInlineCallDisposition(
                                  {
                                    id: task.leadId,
                                    entityName: task.entityName,
                                    contactName: task.contactName,
                                    contactKey: task.contactKey,
                                  },
                                  'connected'
                                )
                              }
                            >
                              Connected
                            </Button>
                            <Button
                              size="xs"
                              variant="subtle"
                              color="gray"
                              loading={actionInProgress === `call-${task.leadId}-voicemail`}
                              onClick={() =>
                                handleInlineCallDisposition(
                                  {
                                    id: task.leadId,
                                    entityName: task.entityName,
                                    contactName: task.contactName,
                                    contactKey: task.contactKey,
                                  },
                                  'voicemail'
                                )
                              }
                            >
                              Voicemail
                            </Button>
                            <Button
                              size="xs"
                              variant="light"
                              color="teal"
                              leftSection={<IconPhone size={14} />}
                              onClick={() =>
                                setCallModalLead({
                                  id: task.leadId,
                                  entityName: task.entityName,
                                  contactName: task.contactName,
                                  contactKey: task.contactKey,
                                })
                              }
                            >
                              Log Call…
                            </Button>
                          </Group>
                        )}
                         {task.channel === 'whatsapp' && task.whatsappUrl && (
                           <Button
                             size="xs"
                             component="a"
                             href={task.whatsappUrl}
                             target="_blank"
                             rel="noopener noreferrer"
                             variant="light"
                             color="teal"
                             leftSection={<IconBrandWhatsapp size={14} />}
                           >
                             Open WhatsApp Draft
                           </Button>
                         )}
                         {task.approvalRequired && task.approvalDraft ? (
                           <Group gap="xs">
                             <Button
                               size="xs"
                               variant="filled"
                               color="teal"
                               leftSection={<IconSend size={14} />}
                               loading={actionInProgress === `approve-${task.leadId}`}
                               onClick={() => void handleApproveCadenceDraft(task)}
                             >
                               Approve & Send
                             </Button>
                             <Button
                               size="xs"
                               variant="subtle"
                               color="gray"
                               leftSection={<IconPlayerSkipForward size={14} />}
                               loading={actionInProgress === task.leadId}
                               onClick={() => void handleCompleteCadenceStep(task.leadId, true)}
                             >
                               Skip Draft
                             </Button>
                           </Group>
                         ) : (
                           <Button
                             size="xs"
                             variant="filled"
                             color="indigo"
                             leftSection={<IconCheck size={14} />}
                             loading={actionInProgress === task.leadId}
                             onClick={() => void handleCompleteCadenceStep(task.leadId, false)}
                           >
                             Complete Step
                           </Button>
                         )}
                       </Group>
                     </Group>
                     {task.approvalRequired && task.approvalDraft && (
                       <Stack gap="xs" mt="sm" pt="xs" style={{ borderTop: '1px solid var(--gds-border-card)' }}>
                         <Textarea
                           size="xs"
                           label="Editable Subject"
                           minRows={1}
                           maxRows={2}
                           autosize
                           value={draftEdits[task.leadId]?.subject ?? task.approvalDraft.subject}
                           onChange={(e) => {
                             const v = e.currentTarget.value;
                             setDraftEdits((prev) => ({
                               ...prev,
                               [task.leadId]: {
                                 subject: v,
                                 body: prev[task.leadId]?.body ?? task.approvalDraft!.body,
                               },
                             }));
                           }}
                         />
                         <Textarea
                           size="xs"
                           label="Editable Email Body"
                           minRows={3}
                           maxRows={6}
                           autosize
                           value={draftEdits[task.leadId]?.body ?? task.approvalDraft.body}
                           onChange={(e) => {
                             const v = e.currentTarget.value;
                             setDraftEdits((prev) => ({
                               ...prev,
                               [task.leadId]: {
                                 subject: prev[task.leadId]?.subject ?? task.approvalDraft!.subject,
                                 body: v,
                               },
                             }));
                           }}
                         />
                       </Stack>
                     )}
                  </Paper>
                ))}
              </Stack>
            )}

            {/* 2. Overdue Follow-ups */}
            {(tab === 'all' || tab === 'overdue') && data && data.overdueFollowUps.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" fw={700} c="red" tt="uppercase">
                  Overdue Follow-ups ({data.overdueFollowUps.length})
                </Text>
                {data.overdueFollowUps.map((item: TodayFollowUp) => (
                  <Paper key={item.leadId} withBorder p="md" radius="md">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="sm" align="flex-start">
                        <ActionIcon variant="light" color="red" size="lg" radius="md">
                          <IconClock size={20} />
                        </ActionIcon>
                        <div>
                          <Group gap="xs">
                            <Link
                              href={`/sales/${brand}?leadId=${encodeURIComponent(item.leadId)}`}
                              style={{ textDecoration: 'none', color: 'inherit' }}
                            >
                              <Text fw={600} size="sm" className="hover:underline">
                                {item.entityName}
                              </Text>
                            </Link>
                            <StatusBadge status="danger" withIcon size="xs">
                              {`${item.overdueDays}d overdue`}
                            </StatusBadge>
                          </Group>
                          <Group gap="xs" mt={2}>
                            {item.contactName && (
                              <Text size="xs" c="dimmed">
                                <IconUser size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                {item.contactName}
                              </Text>
                            )}
                            {item.contactEmail && (
                              <Text size="xs" c="dimmed">
                                ({item.contactEmail})
                              </Text>
                            )}
                            {item.assignedTo && (
                              <Text size="xs" c="dimmed">
                                · Rep: {item.assignedTo}
                              </Text>
                            )}
                          </Group>
                          {item.nextActionNote && (
                            <Text size="xs" c="slate" mt={4} style={{ fontStyle: 'italic' }}>
                              &ldquo;{item.nextActionNote}&rdquo;
                            </Text>
                          )}
                        </div>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant={syncedCalendarIds[`followup-${item.leadId}`] ? 'light' : 'default'}
                          color={syncedCalendarIds[`followup-${item.leadId}`] ? 'green' : undefined}
                          leftSection={<IconCalendar size={14} />}
                          loading={calendarSyncingId === `followup-${item.leadId}`}
                          onClick={() =>
                            handleSyncToCalendar({
                              taskId: `followup-${item.leadId}`,
                              leadId: item.leadId,
                              title: item.nextActionNote || `Follow up with ${item.entityName}`,
                              dueAt: item.nextActionDueAt,
                              contactName: item.contactName,
                              contactEmail: item.contactEmail,
                              companyName: item.entityName,
                              instructions: item.nextActionNote,
                            })
                          }
                        >
                          {syncedCalendarIds[`followup-${item.leadId}`] ? 'Synced' : 'Sync Cal'}
                        </Button>
                        <Button
                          size="xs"
                          variant="light"
                          color="teal"
                          leftSection={<IconPhone size={14} />}
                          onClick={() =>
                            setCallModalLead({
                              id: item.leadId,
                              entityName: item.entityName,
                              contactName: item.contactName,
                              contactKey: item.contactKey,
                            })
                          }
                        >
                          Log Call…
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="gray"
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleSnooze(item.leadId, '1d')}
                        >
                          +1d
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="gray"
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleSnooze(item.leadId, '7d')}
                        >
                          +7d
                        </Button>
                        <Menu shadow="md" width={175}>
                          <Menu.Target>
                            <Button size="xs" variant="default" leftSection={<IconCalendarPlus size={14} />}>
                              Snooze…
                            </Button>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '1d')}>
                              Tomorrow (+1d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '3d')}>
                              In 3 days (+3d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '7d')}>
                              Next week (+7d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '14d')}>
                              In 2 weeks (+14d)
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                        <Button
                          size="xs"
                          variant="filled"
                          color="green"
                          leftSection={<IconCheck size={14} />}
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleMarkActionDone(item.leadId)}
                        >
                          Mark Done
                        </Button>
                      </Group>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            )}

            {/* 3. Due Today Follow-ups */}
            {(tab === 'all' || tab === 'due_today') && data && data.dueTodayFollowUps.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" fw={700} c="dimmed" tt="uppercase">
                  Due Today Follow-ups ({data.dueTodayFollowUps.length})
                </Text>
                {data.dueTodayFollowUps.map((item: TodayFollowUp) => (
                  <Paper key={item.leadId} withBorder p="md" radius="md">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="sm" align="flex-start">
                        <ActionIcon variant="light" color="orange" size="lg" radius="md">
                          <IconCalendar size={20} />
                        </ActionIcon>
                        <div>
                          <Group gap="xs">
                            <Link
                              href={`/sales/${brand}?leadId=${encodeURIComponent(item.leadId)}`}
                              style={{ textDecoration: 'none', color: 'inherit' }}
                            >
                              <Text fw={600} size="sm" className="hover:underline">
                                {item.entityName}
                              </Text>
                            </Link>
                            <StatusBadge status="warning" size="xs">
                              Due Today
                            </StatusBadge>
                          </Group>
                          <Group gap="xs" mt={2}>
                            {item.contactName && (
                              <Text size="xs" c="dimmed">
                                <IconUser size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                                {item.contactName}
                              </Text>
                            )}
                            {item.contactEmail && (
                              <Text size="xs" c="dimmed">
                                ({item.contactEmail})
                              </Text>
                            )}
                            {item.assignedTo && (
                              <Text size="xs" c="dimmed">
                                · Rep: {item.assignedTo}
                              </Text>
                            )}
                          </Group>
                          {item.nextActionNote && (
                            <Text size="xs" c="slate" mt={4} style={{ fontStyle: 'italic' }}>
                              &ldquo;{item.nextActionNote}&rdquo;
                            </Text>
                          )}
                        </div>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant={syncedCalendarIds[`followup-${item.leadId}`] ? 'light' : 'default'}
                          color={syncedCalendarIds[`followup-${item.leadId}`] ? 'green' : undefined}
                          leftSection={<IconCalendar size={14} />}
                          loading={calendarSyncingId === `followup-${item.leadId}`}
                          onClick={() =>
                            handleSyncToCalendar({
                              taskId: `followup-${item.leadId}`,
                              leadId: item.leadId,
                              title: item.nextActionNote || `Follow up with ${item.entityName}`,
                              dueAt: item.nextActionDueAt,
                              contactName: item.contactName,
                              contactEmail: item.contactEmail,
                              companyName: item.entityName,
                              instructions: item.nextActionNote,
                            })
                          }
                        >
                          {syncedCalendarIds[`followup-${item.leadId}`] ? 'Synced' : 'Sync Cal'}
                        </Button>
                        <Button
                          size="xs"
                          variant="light"
                          color="teal"
                          leftSection={<IconPhone size={14} />}
                          onClick={() =>
                            setCallModalLead({
                              id: item.leadId,
                              entityName: item.entityName,
                              contactName: item.contactName,
                              contactKey: item.contactKey,
                            })
                          }
                        >
                          Log Call…
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="gray"
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleSnooze(item.leadId, '1d')}
                        >
                          +1d
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="gray"
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleSnooze(item.leadId, '7d')}
                        >
                          +7d
                        </Button>
                        <Menu shadow="md" width={175}>
                          <Menu.Target>
                            <Button size="xs" variant="default" leftSection={<IconCalendarPlus size={14} />}>
                              Snooze…
                            </Button>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '1d')}>
                              Tomorrow (+1d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '3d')}>
                              In 3 days (+3d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '7d')}>
                              Next week (+7d)
                            </Menu.Item>
                            <Menu.Item onClick={() => handleSnooze(item.leadId, '14d')}>
                              In 2 weeks (+14d)
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                        <Button
                          size="xs"
                          variant="filled"
                          color="green"
                          leftSection={<IconCheck size={14} />}
                          loading={actionInProgress === item.leadId}
                          onClick={() => handleMarkActionDone(item.leadId)}
                        >
                          Mark Done
                        </Button>
                      </Group>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            )}

            {/* 4. Deals Needing Attention */}
            {(tab === 'all' || tab === 'deals') && data && data.dealsNeedingAttention.length > 0 && (
              <Stack gap="xs">
                <Text size="sm" fw={700} c="dimmed" tt="uppercase">
                  Deals Needing Attention ({data.dealsNeedingAttention.length})
                </Text>
                {data.dealsNeedingAttention.map((deal: TodayDealAttention) => (
                  <Paper key={deal.dealId || deal.leadId} withBorder p="md" radius="md">
                    <Group justify="space-between" align="center" wrap="wrap">
                      <Group gap="sm" align="flex-start">
                        <ActionIcon variant="light" color="grape" size="lg" radius="md">
                          <IconCoins size={20} />
                        </ActionIcon>
                        <div>
                          <Group gap="xs">
                            <Link
                              href={`/sales/${brand}?leadId=${encodeURIComponent(deal.leadId)}`}
                              style={{ textDecoration: 'none', color: 'inherit' }}
                            >
                              <Text fw={600} size="sm" className="hover:underline">
                                {deal.dealTitle || deal.entityName}
                              </Text>
                            </Link>
                            {deal.reason === 'past_close_date' ? (
                              <StatusBadge status="danger" withIcon size="xs">
                                {`Past close date (${deal.daysOverdueOrInactive}d ago)`}
                              </StatusBadge>
                            ) : (
                              <StatusBadge status="warning" withIcon size="xs">
                                {`Stale (${deal.daysOverdueOrInactive}d inactive)`}
                              </StatusBadge>
                            )}
                          </Group>
                          <Group gap="xs" mt={2}>
                            <Text size="xs" c="dimmed">
                              <IconBuilding size={12} style={{ display: 'inline', verticalAlign: 'middle', marginRight: 2 }} />
                              {deal.entityName}
                            </Text>
                            {deal.pipelineStage && (
                              <Text size="xs" c="dimmed">
                                · Stage: {deal.pipelineStage}
                              </Text>
                            )}
                            {deal.dealValue !== undefined && (
                              <Text size="xs" fw={600} c="indigo">
                                · {formatDealAmount(deal.dealValue, deal.dealCurrency)}
                              </Text>
                            )}
                            {deal.expectedCloseDate && (
                              <Text size="xs" c="dimmed">
                                · Expected close: {deal.expectedCloseDate}
                              </Text>
                            )}
                          </Group>
                        </div>
                      </Group>
                      <Group gap="xs">
                        <Button
                          size="xs"
                          variant="default"
                          leftSection={<IconCalendarPlus size={14} />}
                          loading={actionInProgress === deal.leadId}
                          onClick={() => handleSnooze(deal.leadId, '1d')}
                        >
                          Schedule Tomorrow
                        </Button>
                        <Button
                          component={Link}
                          href={`/sales/${brand}?leadId=${encodeURIComponent(deal.leadId)}`}
                          size="xs"
                          variant="default"
                          rightSection={<IconArrowRight size={14} />}
                        >
                          View Deal
                        </Button>
                      </Group>
                    </Group>
                  </Paper>
                ))}
              </Stack>
            )}
          </Stack>
        )}
      </Stack>

      {/* Quick Call Log Modal */}
      <Modal
        opened={Boolean(callModalLead)}
        onClose={() => setCallModalLead(null)}
        title={
          <Group gap="xs">
            <ActionIcon color="teal" variant="light" size="sm">
              <IconPhone size={16} />
            </ActionIcon>
            <Text fw={600}>Log Call — {callModalLead?.entityName}</Text>
          </Group>
        }
        size="md"
      >
        <Stack gap="sm">
          {callModalLead?.contactName && (
            <Text size="sm" c="dimmed">
              Contact: <strong>{callModalLead.contactName}</strong>
            </Text>
          )}
          <Select
            label="Call Outcome / Disposition"
            data={CALL_DISPOSITIONS}
            value={callDisposition}
            onChange={(val) => setCallDisposition(val || 'connected')}
            allowDeselect={false}
            required
          />
          <NumberInput
            label="Duration (minutes)"
            min={1}
            max={300}
            value={callDuration}
            onChange={(val) => setCallDuration(typeof val === 'number' ? val : 5)}
          />
          <Textarea
            label="Call Notes"
            placeholder="Summary of discussion, objections, next steps agreed upon..."
            minRows={3}
            value={callNotes}
            onChange={(e) => setCallNotes(e?.target?.value ?? e?.currentTarget?.value ?? '')}
          />
          <Group justify="flex-end" mt="md">
            <Button variant="default" onClick={() => setCallModalLead(null)}>
              Cancel
            </Button>
            <Button
              color="teal"
              leftSection={<IconCheck size={16} />}
              loading={callSubmitting}
              onClick={handleLogCallSubmit}
            >
              Save Call Entry
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Connect / Reconnect Asana Modal (#04) */}
      <Modal
        opened={asanaModalOpen}
        onClose={() => setAsanaModalOpen(false)}
        title={<Text fw={700}>Connect Personal Asana To-Dos</Text>}
        size="md"
        centered
      >
        <Stack gap="sm">
          <Text size="xs" c="dimmed">
            Connect your Asana account to display your open assigned tasks, due dates, and Asana links on your Today dashboard (read-only).
          </Text>

          {data?.asanaSummary?.oauthConfigured ? (
            <Button
              component="a"
              href={`/api/user/integrations/asana/oauth/connect?returnUrl=${encodeURIComponent(`/today/${brand}`)}`}
              variant="light"
              color="indigo"
              fullWidth
            >
              Authorize with Asana OAuth
            </Button>
          ) : (
            <InlineAlert
              severity="info"
              title="Instant Personal Access Token Connection"
              message="Asana OAuth app credentials are not configured on this server, so connect directly with a Personal Access Token from Asana Developer Console below."
            />
          )}

          <Group justify="space-between" align="center">
            <Text size="xs" fw={600}>
              Asana Personal Access Token
            </Text>
            <Button
              component="a"
              href="https://app.asana.com/0/my-apps"
              target="_blank"
              rel="noopener noreferrer"
              size="compact-xs"
              variant="subtle"
              rightSection={<IconExternalLink size={12} />}
            >
              Open Asana Developer Console
            </Button>
          </Group>

          <TextInput
            aria-label="Asana Personal Access Token"
            placeholder="Paste token from app.asana.com/0/my-apps…"
            type="password"
            value={asanaToken}
            onChange={(e) => setAsanaToken(e?.target?.value ?? e?.currentTarget?.value ?? '')}
            description="Create a Personal Access Token in Asana Developer Console (app.asana.com/0/my-apps). Verified immediately against Asana and stored encrypted."
          />

          {asanaConnectError && (
            <InlineAlert severity="error" title="Could not connect Asana" message={asanaConnectError} />
          )}

          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => setAsanaModalOpen(false)} disabled={asanaConnecting}>
              Cancel
            </Button>
            <Button onClick={handleConnectAsanaPat} loading={asanaConnecting} disabled={!asanaToken.trim()}>
              Verify & Connect Asana
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Box>
  );
}
