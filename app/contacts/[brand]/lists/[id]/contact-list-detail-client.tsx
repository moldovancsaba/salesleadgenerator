'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Box,
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { InlineAlert, StatusBadge } from '@sovereignsquad/gds-core/client';
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconCheck,
  IconRefresh,
  IconTrash,
} from '@tabler/icons-react';
import { showNotification } from '@mantine/notifications';
import type { Brand } from '@/app/lib/brand';
import type { ContactListApplyPlan, ContactListUpdateMode } from '@/lib/contact-list-apply';

type ContactListMeta = {
  _id: string;
  name: string;
  sourceType: string;
  status: 'staging' | 'ready' | 'applied' | 'reverted';
  rowCount: number;
  createdBy: string;
  createdAt: string;
  appliedAt?: string;
  revertedAt?: string;
};

type CandidateItem = {
  rowIndex: number;
  name: string;
  email: string;
  title: string;
  company: string;
  country: string;
  score: number;
  qualifiesForReview: boolean;
  excluded: boolean;
  excludeReason?: string;
  reasons: string[];
};

type BacktestSummary = {
  wonTotal: number;
  wonQualifying: number;
  wonAvgScore: number;
  lostTotal: number;
  lostQualifying: number;
  lostAvgScore: number;
};

type Props = {
  brand: Brand;
  label: string;
  listId: string;
};

function statusTone(status: ContactListMeta['status']): 'neutral' | 'info' | 'success' | 'warning' {
  switch (status) {
    case 'applied':
      return 'success';
    case 'reverted':
      return 'warning';
    case 'ready':
      return 'info';
    default:
      return 'neutral';
  }
}

export function ContactListDetailClient({ brand, label, listId }: Props) {
  const router = useRouter();
  const [list, setList] = useState<ContactListMeta | null>(null);
  const [plan, setPlan] = useState<ContactListApplyPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<ContactListUpdateMode>('fill_blanks');
  const [protectVerified, setProtectVerified] = useState(true);
  const [allowAddPersonToOrg, setAllowAddPersonToOrg] = useState(true);

  const [candidates, setCandidates] = useState<CandidateItem[]>([]);
  const [backtest, setBacktest] = useState<BacktestSummary | null>(null);
  const [selectedRowIndices, setSelectedRowIndices] = useState<number[]>([]);
  const [approving, setApproving] = useState(false);

  const loadMeta = useCallback(async () => {
    const res = await fetch(
      `/api/contact-lists/${encodeURIComponent(listId)}?brand=${encodeURIComponent(brand)}`
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Failed to load contact list');
    }
    const data = await res.json();
    setList(data.list);
  }, [brand, listId]);

  const loadPreview = useCallback(
    async (policy?: {
      mode: ContactListUpdateMode;
      protectVerified: boolean;
      allowAddPersonToOrg: boolean;
    }) => {
      const res = await fetch(`/api/contact-lists/${encodeURIComponent(listId)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand,
          dryRun: true,
          policy: policy ?? { mode, protectVerified, allowAddPersonToOrg },
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to preview changes');
      }
      const data = await res.json();
      setPlan(data.plan);
    },
    [allowAddPersonToOrg, brand, listId, mode, protectVerified]
  );

  const loadCandidates = useCallback(async () => {
    const res = await fetch(
      `/api/contact-lists/${encodeURIComponent(listId)}/candidates?brand=${encodeURIComponent(brand)}`
    );
    if (!res.ok) return;
    const data = await res.json();
    const listItems = Array.isArray(data.candidates) ? (data.candidates as CandidateItem[]) : [];
    setCandidates(listItems);
    setBacktest(data.backtest ?? null);
    setSelectedRowIndices(listItems.filter((c) => c.qualifiesForReview).map((c) => c.rowIndex));
  }, [brand, listId]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([
      loadMeta(),
      loadPreview({ mode: 'fill_blanks', protectVerified: true, allowAddPersonToOrg: true }),
      loadCandidates(),
    ])
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load contact list');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // Initial load only; subsequent refreshes use explicit button / policy changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brand, listId]);

  const handleApproveCandidates = async () => {
    if (selectedRowIndices.length === 0) return;
    setApproving(true);
    setError(null);
    try {
      const res = await fetch(`/api/contact-lists/${encodeURIComponent(listId)}/candidates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, rowIndices: selectedRowIndices }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to approve candidates');
      }
      const data = await res.json();
      showNotification({
        title: 'Leads created',
        message: `Added ${data.createdCount} lead(s) to DISCOVERED (${data.skippedExisting} already matched).`,
        color: 'teal',
      });
      await Promise.all([loadCandidates(), loadPreview()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve candidates');
    } finally {
      setApproving(false);
    }
  };

  const handleRefreshPreview = async () => {
    setRunning(true);
    setError(null);
    try {
      await loadPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh preview');
    } finally {
      setRunning(false);
    }
  };

  const handleApply = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(`/api/contact-lists/${encodeURIComponent(listId)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand,
          dryRun: false,
          policy: { mode, protectVerified, allowAddPersonToOrg },
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to apply contact list');
      }
      const data = await res.json();
      showNotification({
        title: 'Import applied',
        message: `${data.appliedCount} updates written with contact-list provenance.`,
        color: 'teal',
      });
      await loadMeta();
      await loadPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply contact list');
    } finally {
      setRunning(false);
    }
  };

  const handleRevert = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(`/api/contact-lists/${encodeURIComponent(listId)}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to revert import');
      }
      const data = await res.json();
      showNotification({
        title: 'Import reverted',
        message: `Restored ${data.revertedFields} fields and removed ${data.removedContacts} added contacts (${data.skippedFields?.length || 0} skipped).`,
        color: 'orange',
      });
      await loadMeta();
      await loadPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revert import');
    } finally {
      setRunning(false);
    }
  };

  const handleDelete = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/contact-lists/${encodeURIComponent(listId)}?brand=${encodeURIComponent(brand)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to delete contact list');
      }
      showNotification({ title: 'Deleted', message: 'Contact list removed.', color: 'gray' });
      router.push(`/contacts/${encodeURIComponent(brand)}/lists`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete contact list');
      setRunning(false);
    }
  };

  if (loading) {
    return (
      <Box p="xl">
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Loading import preview...
          </Text>
        </Group>
      </Box>
    );
  }

  const totalActions = plan?.actions.length ?? 0;

  return (
    <Box p="md" maw={1120} mx="auto">
      <Stack gap="lg">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <div>
            <Button
              component={Link}
              href={`/contacts/${encodeURIComponent(brand)}/lists`}
              variant="subtle"
              size="xs"
              leftSection={<IconArrowLeft size={14} />}
              mb={4}
            >
              Back to {label} Contact Lists
            </Button>
            <Group gap="xs" align="center">
              <Title order={2}>{list?.name || 'Contact List'}</Title>
              {list && (
                <StatusBadge size="sm" status={statusTone(list.status)}>
                  {list.status}
                </StatusBadge>
              )}
            </Group>
            <Text size="xs" c="dimmed">
              {list?.rowCount ?? 0} staged rows · Uploaded{' '}
              {list?.createdAt ? new Date(list.createdAt).toLocaleString() : '—'}
            </Text>
          </div>
          <Group gap="xs">
            {list?.status === 'applied' && (
              <Button
                variant="light"
                color="orange"
                size="xs"
                leftSection={<IconArrowBackUp size={14} />}
                onClick={handleRevert}
                loading={running}
              >
                Revert Import
              </Button>
            )}
            <Button
              variant="subtle"
              color="red"
              size="xs"
              leftSection={<IconTrash size={14} />}
              onClick={handleDelete}
              disabled={running}
            >
              Delete
            </Button>
          </Group>
        </Group>

        {error && (
          <InlineAlert severity="error" title="Error" message={error} />
        )}

        {plan && (
          <SimpleGrid cols={{ base: 2, sm: 3, md: 6 }} spacing="xs">
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">Update person</Text>
              <Text fw={700} size="lg">{plan.actionCounts.updatePerson}</Text>
            </Paper>
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">Add to org</Text>
              <Text fw={700} size="lg">{plan.actionCounts.addPersonToOrg}</Text>
            </Paper>
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">Update org</Text>
              <Text fw={700} size="lg">{plan.actionCounts.updateOrg}</Text>
            </Paper>
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">Possible match</Text>
              <Text fw={700} size="lg">{plan.summary.counts.possible_match}</Text>
            </Paper>
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">Ambiguous</Text>
              <Text fw={700} size="lg">{plan.summary.counts.ambiguous}</Text>
            </Paper>
            <Paper withBorder p="xs" radius="md">
              <Text size="xs" c="dimmed">New</Text>
              <Text fw={700} size="lg">{plan.summary.counts.new}</Text>
            </Paper>
          </SimpleGrid>
        )}

        <Paper withBorder radius="md" p="md">
          <Stack gap="sm">
            <Group justify="space-between" wrap="wrap">
              <Title order={4}>Update Policy</Title>
              <SegmentedControl
                size="xs"
                value={mode}
                onChange={(val) => setMode(val as ContactListUpdateMode)}
                data={[
                  { label: 'Fill blanks only', value: 'fill_blanks' },
                  { label: 'Overwrite existing', value: 'overwrite' },
                ]}
              />
            </Group>
            <Group gap="lg" wrap="wrap">
              <Checkbox
                size="xs"
                label="Protect already-verified fields (recommended)"
                checked={protectVerified}
                onChange={(e) => setProtectVerified(e.currentTarget.checked)}
              />
              <Checkbox
                size="xs"
                label="Add unmatched people to uniquely matched organizations"
                checked={allowAddPersonToOrg}
                onChange={(e) => setAllowAddPersonToOrg(e.currentTarget.checked)}
              />
            </Group>
            <Group justify="space-between" wrap="wrap">
              <Text size="xs" c="dimmed">
                {plan?.protectedSkippedCount
                  ? `${plan.protectedSkippedCount} verified field(s) protected from overwrite.`
                  : 'Verified fields remain protected unless unchecked.'}
              </Text>
              <Group gap="xs">
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconRefresh size={14} />}
                  onClick={handleRefreshPreview}
                  loading={running}
                >
                  Refresh Preview
                </Button>
                <Button
                  size="xs"
                  leftSection={<IconCheck size={14} />}
                  onClick={handleApply}
                  loading={running}
                  disabled={list?.status === 'applied' || totalActions === 0}
                >
                  Apply {totalActions} Change{totalActions === 1 ? '' : 's'}
                </Button>
              </Group>
            </Group>
          </Stack>
        </Paper>

        <Paper withBorder radius="md" p="md">
          <Stack gap="sm">
            <Title order={4}>Planned Changes (first 100)</Title>
            {!plan || plan.actions.length === 0 ? (
              <Text size="sm" c="dimmed">
                No updates match the current policy. Adjust the policy and refresh preview, or upload a new list.
              </Text>
            ) : (
              <Box style={{ overflowX: 'auto' }}>
                <Table withTableBorder striped fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Action</Table.Th>
                      <Table.Th>Lead</Table.Th>
                      <Table.Th>Matched on</Table.Th>
                      <Table.Th>Changes</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {plan.actions.slice(0, 100).map((action, idx) => (
                      <Table.Tr key={`${action.actionType}-${action.leadId}-${idx}`}>
                        <Table.Td>{action.actionType.replace(/_/g, ' ')}</Table.Td>
                        <Table.Td>{action.leadName}</Table.Td>
                        <Table.Td>{action.matchedOn}</Table.Td>
                        <Table.Td>
                          {action.actionType === 'add_person_to_org' ? (
                            <Text size="xs">
                              Add {action.contact.name || action.contact.email}
                              {action.contact.title ? ` (${action.contact.title})` : ''}
                            </Text>
                          ) : (
                            <Stack gap={2}>
                              {action.changes.map((ch) => (
                                <Text key={ch.field} size="xs">
                                  <Text span fw={600}>{ch.field}:</Text>{' '}
                                  {ch.before || '(empty)'} → {ch.after}
                                </Text>
                              ))}
                              {action.protectedSkipped.length > 0 && (
                                <Text size="xs" c="dimmed">
                                  Protected: {action.protectedSkipped.join(', ')}
                                </Text>
                              )}
                            </Stack>
                          )}
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
          </Stack>
        </Paper>

        <Paper withBorder radius="md" p="md">
          <Stack gap="sm">
            <Group justify="space-between" wrap="wrap">
              <div>
                <Title order={4}>New Fitting Leads (Review Queue)</Title>
                <Text size="xs" c="dimmed">
                  Unmatched contacts scored against this workspace&apos;s Contact Fit criteria in Sales Settings. Approved items are created in DISCOVERED.
                  {backtest && (backtest.wonTotal > 0 || backtest.lostTotal > 0)
                    ? ` Back-test: Won avg ${backtest.wonAvgScore} (${backtest.wonQualifying}/${backtest.wonTotal}), Lost avg ${backtest.lostAvgScore} (${backtest.lostQualifying}/${backtest.lostTotal}).`
                    : ''}
                </Text>
              </div>
              <Button
                size="xs"
                color="teal"
                leftSection={<IconCheck size={14} />}
                disabled={selectedRowIndices.length === 0}
                loading={approving}
                onClick={handleApproveCandidates}
              >
                Approve {selectedRowIndices.length} to Discovered
              </Button>
            </Group>

            {candidates.length === 0 ? (
              <Text size="sm" c="dimmed">
                No unmatched new contacts remaining in this list.
              </Text>
            ) : (
              <Box style={{ overflowX: 'auto' }}>
                <Table withTableBorder striped fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Select</Table.Th>
                      <Table.Th>Fit</Table.Th>
                      <Table.Th>Contact</Table.Th>
                      <Table.Th>Company</Table.Th>
                      <Table.Th>Why</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {candidates.slice(0, 100).map((c) => {
                      const checked = selectedRowIndices.includes(c.rowIndex);
                      return (
                        <Table.Tr key={c.rowIndex}>
                          <Table.Td>
                            <Checkbox
                              size="xs"
                              disabled={c.excluded}
                              checked={checked}
                              onChange={(e) => {
                                const next = e.currentTarget.checked;
                                setSelectedRowIndices((prev) =>
                                  next
                                    ? Array.from(new Set([...prev, c.rowIndex]))
                                    : prev.filter((x) => x !== c.rowIndex)
                                );
                              }}
                            />
                          </Table.Td>
                          <Table.Td>
                            <StatusBadge
                              size="xs"
                              status={c.excluded ? 'danger' : c.qualifiesForReview ? 'success' : 'neutral'}
                            >
                              {c.excluded ? 'Excluded' : `${c.score}`}
                            </StatusBadge>
                          </Table.Td>
                          <Table.Td>
                            <Text size="xs" fw={600}>{c.name || c.email || '—'}</Text>
                            <Text size="xs" c="dimmed">{c.title || c.email || ''}</Text>
                          </Table.Td>
                          <Table.Td>
                            <Text size="xs">{c.company || '—'}</Text>
                            <Text size="xs" c="dimmed">{c.country || ''}</Text>
                          </Table.Td>
                          <Table.Td>
                            <Text size="xs" c="dimmed">
                              {c.excluded ? c.excludeReason : c.reasons.join(' · ') || 'Below review threshold'}
                            </Text>
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Box>
            )}
          </Stack>
        </Paper>
      </Stack>
    </Box>
  );
}
