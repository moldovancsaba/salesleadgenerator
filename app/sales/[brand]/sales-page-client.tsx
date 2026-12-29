'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Group, Text, Paper, Loader, Box, TextInput, UnstyledButton, ActionIcon, Tooltip, Select, SegmentedControl, Title, Button, Stack } from '@mantine/core';
import { showNotification } from '@mantine/notifications';
import { IconChecklist, IconX, IconPlus, IconSearch, IconSettings, IconDownload, IconUpload, IconLayoutKanban, IconTable, IconChartBar } from '@tabler/icons-react';
import { useCommandLauncher, CountBadge, LabelTag } from '@sovereignsquad/gds-core/client';
import type { CommandDef } from '@sovereignsquad/gds-core/client';
import type { Lead } from '@/app/types';
import type { CurrencyCode } from '@/app/lib/brand';
import { KanbanBoard } from '@/app/kanban';
import { LeadDetailModal } from '@/app/detail';
import { TableView } from '@/app/table';
import { SearchLearningPanel } from '@/app/search-learning';
import { MetricsPanel } from '@/app/metrics';
import { FilterBar } from '@/app/components/FilterBar';
import { AddLeadModal } from '@/app/components/AddLeadModal';
import { PipelineManagerModal } from '@/app/components/PipelineManagerModal';
import { LeadExportModal } from '@/app/components/LeadExportModal';
import { LeadImportModal } from '@/app/components/LeadImportModal';
import { BACKLOG_COLUMN_DEF } from '@/app/constants';
import type { Pipeline } from '@/lib/pipelines';
import { isDefaultPipelineId } from '@/lib/pipelines';
import type { LeadFilter } from '@/lib/saved-filters';
import { TOUR_SELECTOR } from '@/app/lib/tour/selectors';
import { ErrorBoundary } from '@/app/components/ErrorBoundary';
import { useAuth } from '@/app/components/AuthProvider';
import { useIsFinePointer } from '@/app/lib/use-is-fine-pointer';
import { buildSalesBoardCommandDescriptors } from '@/lib/command-palette-commands';
import { matchesQuickFilterPreset, type QuickFilterPreset } from '@/lib/quick-filter-presets';

// Issue #126 — 'backlog' mounts the exact same KanbanBoard component as
// 'kanban', just with a single-column columnDefs (BACKLOG_COLUMN_DEF) —
// same Select mode, same bulk actions, same filters, no separate view
// implementation.
type ViewMode = 'kanban' | 'table' | 'metrics' | 'search' | 'backlog';

type Props = {
  brand: string;
  // Issue #195 — resolved server-side by this component's own page.tsx
  // (async, Mongo-backed) and threaded down here purely to reach
  // app/detail.tsx's LeadDetailModal below, which can't resolve it itself
  // (a Client Component).
  currency?: CurrencyCode;
};

export function SalesPageClient({ brand, currency }: Props) {
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  // View is driven by the ?view= URL param (set by the hamburger nav's View
  // section, app/components/AppNav.tsx) rather than an in-page dropdown —
  // the on-page "Kanban ▾" Select was removed because it duplicated the
  // hamburger's job and was visually competing with it (issue #95).
  const searchParams = useSearchParams();
  const router = useRouter();
  const viewParam = searchParams.get('view');
  // Issue #139 — the Contacts view links to a specific lead via
  // `?leadId=`, so a lead can be opened directly from outside the board
  // (previously the only way to open the detail modal was clicking a
  // card/row already rendered on this page). Fetched once per leadId value;
  // cleared from the URL on close so refreshing after dismissing the modal
  // doesn't reopen it.
  const leadIdParam = searchParams.get('leadId') || searchParams.get('lead');
  useEffect(() => {
    if (!leadIdParam) return;
    let cancelled = false;
    fetch(`/api/leads/${encodeURIComponent(leadIdParam)}?brand=${encodeURIComponent(brand)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Lead not found (${res.status})`);
        return res.json();
      })
      .then((lead) => {
        if (!cancelled) setSelectedLead(lead);
      })
      .catch((err) => console.error('Failed to open lead from leadId param:', err));
    return () => { cancelled = true; };
  }, [leadIdParam, brand]);
  const view: ViewMode = viewParam === 'table' || viewParam === 'metrics' || viewParam === 'search' || viewParam === 'backlog'
    ? viewParam
    : 'kanban';
  const [boardMeta, setBoardMeta] = useState<{
    brand: string; label: string; totalLeads: number;
    columnCounts: Record<string, number>; regionCounts: Record<string, number>;
    forecast: any; updatedAt: string;
  } | null>(null)
  const [metaLoading, setMetaLoading] = useState(true)
  const [tableLeads, setTableLeads] = useState<Lead[]>([])
  const [tableLoading, setTableLoading] = useState(true)
  // Issue #71: shared across kanban and table view (both mount the same
  // FilterBar), so switching views mid-session keeps the same active filter.
  const [leadFilter, setLeadFilter] = useState<LeadFilter>({})
  const [quickPreset, setQuickPreset] = useState<QuickFilterPreset>('all')
  // Issue #70/#53 follow-up: owned here (not inside KanbanBoard) so the
  // toggle sits in the same slim toolbar row as the Filters trigger, rather
  // than each control mounting its own separate row.
  const [selectMode, setSelectMode] = useState(false)
  // Issue #127 — bumped after a manual Add Lead create so the header count,
  // the active Kanban/Backlog board, and Table view all pick up the new
  // lead. KanbanBoard has no external "refresh" hook of its own (it manages
  // its own column state internally) — remounting it via `key` is the
  // simplest correct way to force a full reload without adding one.
  const [refreshKey, setRefreshKey] = useState(0)
  const [addLeadOpen, setAddLeadOpen] = useState(false)
  const [pipelineManagerOpen, setPipelineManagerOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<Lead[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const searchBlurTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [visibleLeads, setVisibleLeads] = useState<Lead[]>([])

  const handleVisibleLeadsChange = useCallback((leads: Lead[]) => {
    setVisibleLeads((prev) => {
      if (prev.length === leads.length && prev.every((l, i) => l._id === leads[i]._id)) {
        return prev
      }
      return leads
    })
  }, [])

  // Load board metadata (header, counts, forecast) from DB
  useEffect(() => {
    let cancelled = false
    setMetaLoading(true)
    fetch(`/api/boards/${encodeURIComponent(brand)}?tenantId=default`)
      .then(r => r.json())
      .then(data => {
        if (!cancelled && !data.error) setBoardMeta(data)
      })
      .catch(console.error)
      .finally(() => { if (!cancelled) setMetaLoading(false) })
    return () => { cancelled = true }
  }, [brand, refreshKey])

  // Multi-pipeline support (issue #235, CRM ingestion Handoff 09): load pipelines for brand
  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  useEffect(() => {
    let cancelled = false
    fetch(`/api/pipelines?brand=${encodeURIComponent(brand)}`)
      .then(r => r.json())
      .then(data => {
        if (!cancelled && Array.isArray(data.pipelines)) setPipelines(data.pipelines)
      })
      .catch(err => console.error('Failed to load pipelines:', err))
    return () => { cancelled = true }
  }, [brand, refreshKey])

  const pipelineParam = searchParams.get('pipeline')
  const activePipeline = useMemo(() => {
    if (pipelineParam) {
      const found = pipelines.find(p => p.id === pipelineParam)
      if (found) return found
    }
    return pipelines.find(p => p.isDefault) || pipelines[0] || null
  }, [pipelines, pipelineParam])

  const pipelineColumnDefs = useMemo(() => {
    if (!activePipeline || !Array.isArray(activePipeline.stages) || activePipeline.stages.length === 0) return undefined
    return activePipeline.stages.map(st => ({
      key: st.key as any,
      label: st.label,
      description: st.description || '',
      color: st.color || 'gray',
      icon: st.isWon ? '🏆' : st.isLost ? '✕' : '⚡',
    }))
  }, [activePipeline])

  // Load table data server-side when needed. Cursor-paginated (not a single
  // capped fetch) so a brand exceeding one page's worth of leads doesn't get
  // silently truncated — loops until the server reports no more pages.
  useEffect(() => {
    if (view !== 'table') return
    let cancelled = false
    setTableLoading(true)

    async function loadAllPages() {
      const collected: Lead[] = []
      let cursor: string | undefined
      for (;;) {
        const url = new URL('/api/leads', window.location.origin)
        url.searchParams.set('brand', brand)
        url.searchParams.set('tenantId', 'default')
        url.searchParams.set('limit', '500')
        if (cursor) url.searchParams.set('cursor', cursor)
        if (leadFilter.region) url.searchParams.set('region', leadFilter.region)
        if (leadFilter.industry?.trim()) url.searchParams.set('industry', leadFilter.industry.trim())
        if (leadFilter.tags && leadFilter.tags.length > 0) url.searchParams.set('tags', leadFilter.tags.join(','))
        if (leadFilter.assignedTo) url.searchParams.set('assignedTo', leadFilter.assignedTo)

        const res = await fetch(url.toString())
        if (!res.ok) throw new Error(`${res.status}`)
        const data = await res.json()
        collected.push(...((data.leads || []) as Lead[]))
        if (cancelled || !data.hasMore || !data.nextCursor) break
        cursor = data.nextCursor
      }
      if (!cancelled) setTableLeads(collected)
    }

    loadAllPages()
      .catch(console.error)
      .finally(() => { if (!cancelled) setTableLoading(false) })
    return () => { cancelled = true }
  }, [view, brand, leadFilter.region, leadFilter.industry, leadFilter.tags, leadFilter.assignedTo, refreshKey])

  const handleAction = useCallback(async (leadId: string, action: string, payload?: any) => {
    try {
      const url = new URL('/api/leads', window.location.origin)
      url.searchParams.set('brand', brand)
      url.searchParams.set('tenantId', 'default')
      url.searchParams.set('id', leadId)

      const res = await fetch(url.toString(), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: leadId, action, ...payload }),
      })

      if (!res.ok) {
        // Rethrow rather than swallow (issue #91's investigation): the
        // callers of onAction (app/detail.tsx's handleAccept/handleDecline/
        // etc.) already have a try/catch that shows a failure notification
        // — but only if this actually throws. Swallowing it here meant a
        // genuinely failed action still showed a false "success" toast.
        const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        throw new Error(body.error || `HTTP ${res.status}`);
      }

      const { lead } = await res.json()
      setTableLeads((prev) => prev.map((l) => (l._id === leadId ? { ...l, ...lead } : l)))
      if (action === 'ACCEPT' || action === 'DECLINE') {
        setSelectedLead(null);
        showNotification({
          message:
            action === 'ACCEPT'
              ? `Accepted${lead?.entity_name ? ` ${lead.entity_name}` : ''} — moved to ${lead?.kanbanColumn || 'QUALIFIED'}.`
              : `Declined${lead?.entity_name ? ` ${lead.entity_name}` : ''} — moved to LOST.`,
          color: action === 'ACCEPT' ? 'teal' : 'gray',
          autoClose: 4000,
        });
      } else {
        setSelectedLead((prev) => (prev && prev._id === leadId ? { ...prev, ...lead } : (lead || null)));
      }
      setRefreshKey((k) => k + 1);
    } catch (err) {
      console.error('Action error:', err)
      throw err
    }
  }, [brand])

  const handleDelete = useCallback(async (leadId: string) => {
    try {
      // Targets /api/leads/[id] (the real DELETE handler) — this previously
      // called DELETE /api/leads?id=..., a route with no DELETE handler at
      // all, always failing regardless of auth (found investigating #91).
      const url = new URL(`/api/leads/${encodeURIComponent(leadId)}`, window.location.origin)
      url.searchParams.set('brand', brand)
      url.searchParams.set('tenantId', 'default')
      const res = await fetch(url.toString(), { method: 'DELETE' })
      if (!res.ok) throw new Error(`Delete failed: ${res.status}`)
      setTableLeads((prev) => prev.filter((l) => l._id !== leadId))
      setSelectedLead(null)
    } catch (err) {
      console.error('Delete error:', err)
      throw err
    }
  }, [brand])

  // Table view shows the full brand list server-fetched above; filtered by any active Quick Filter pill.
  const { registerCommands } = useCommandLauncher()
  const { user, accessibleBrands, brandLabels } = useAuth()
  const isFinePointer = useIsFinePointer()

  const handleSelectQuickPreset = useCallback((preset: QuickFilterPreset) => {
    setQuickPreset(preset)
    if (preset === 'my_leads') {
      setLeadFilter((prev) => ({ ...prev, assignedTo: 'me' }))
    } else if (preset === 'unassigned') {
      setLeadFilter((prev) => ({ ...prev, assignedTo: 'unassigned' }))
    } else {
      setLeadFilter((prev) => {
        if (prev.assignedTo === 'me' || prev.assignedTo === 'unassigned') {
          const next = { ...prev }
          delete next.assignedTo
          return next
        }
        return prev
      })
    }
  }, [])

  const handleInlineValueSave = useCallback(async (leadId: string, expectedValue: number) => {
    await handleAction(leadId, 'MODIFY', {
      manualTicketSizeExpected: expectedValue,
      manualTicketSizeReason: 'Inline table deal value edit',
    })
  }, [handleAction])

  const filteredLeads = useMemo(() => {
    if (view !== 'table') return []
    if (quickPreset === 'all') return tableLeads
    return tableLeads.filter((lead) =>
      matchesQuickFilterPreset(lead, quickPreset, {
        currentUserId: user?.id,
        currentUserEmail: user?.email,
      })
    )
  }, [tableLeads, view, quickPreset, user?.id, user?.email])

  // Live predictive search: debounced fetch against /api/search as the user
  // types, results shown in a plain dropdown below an always-editable input.
  useEffect(() => {
    clearTimeout(searchDebounceRef.current)
    const query = searchQuery.trim()
    if (!query) {
      setSearchResults([])
      setSearchLoading(false)
      return
    }
    setSearchLoading(true)
    searchDebounceRef.current = setTimeout(async () => {
      try {
        const url = new URL('/api/search', window.location.origin)
        url.searchParams.set('q', query)
        url.searchParams.set('brand', brand)
        url.searchParams.set('limit', '8')
        const res = await fetch(url.toString())
        if (!res.ok) throw new Error(`Search failed: ${res.status}`)
        const data = await res.json()
        setSearchResults((data.leads || []) as Lead[])
      } catch (err) {
        console.error('Search error:', err)
        setSearchResults([])
      } finally {
        setSearchLoading(false)
      }
    }, 250)
    return () => clearTimeout(searchDebounceRef.current)
  }, [searchQuery, brand])

  const handleSearchResultClick = useCallback((lead: Lead) => {
    clearTimeout(searchBlurTimeoutRef.current)
    setSelectedLead(lead)
    setSearchQuery('')
    setSearchResults([])
    setSearchOpen(false)
  }, [])

  const handleSearchBlur = useCallback(() => {
    // Delay closing so a click on a dropdown result registers before the
    // dropdown unmounts (blur fires before click otherwise).
    searchBlurTimeoutRef.current = setTimeout(() => setSearchOpen(false), 150)
  }, [])

  const registerCommandsRef = useRef(registerCommands)
  useEffect(() => {
    registerCommandsRef.current = registerCommands
  })

  useEffect(() => {
    if (!isFinePointer) {
      registerCommandsRef.current([])
      return
    }

    const descriptors = buildSalesBoardCommandDescriptors({
      accessibleBrands,
      brandLabels,
      currentBrand: brand,
      loadedLeads: visibleLeads.map((l) => ({ _id: l._id, entity_name: l.entity_name, industry: l.industry, sport_or_sector: l.sport_or_sector })),
    })

    const commands: CommandDef[] = descriptors.map((d) => {
      switch (d.kind) {
        case 'add-lead':
          return { id: 'add-lead', label: 'Add Lead', group: 'Actions', run: () => setAddLeadOpen(true) }
        case 'toggle-select-mode':
          return { id: 'toggle-select-mode', label: 'Toggle Select Mode', group: 'Actions', run: () => setSelectMode((prev) => !prev) }
        case 'switch-brand':
          return { id: `switch-brand:${d.brand}`, label: `Switch to ${d.label}`, group: 'Organizations', run: () => router.push(`/sales/${d.brand}`) }
        case 'jump-to-lead':
          return {
            id: `lead:${d.leadId}`,
            label: d.label,
            group: 'Leads',
            keywords: d.keywords,
            run: () => {
              const lead = visibleLeads.find((l) => l._id === d.leadId)
              if (lead) setSelectedLead(lead)
            },
          }
      }
    })

    registerCommandsRef.current(commands)
    return () => registerCommandsRef.current([])
  }, [isFinePointer, accessibleBrands, brandLabels, brand, visibleLeads, router])

  const isKanbanViewportLocked = view === 'kanban';

  return (
    <Box
      px={{ base: 'sm', sm: 'md', md: 'lg' }}
      py="md"
      w="100%"
      data-sales-view={view}
      style={{
        flex: isKanbanViewportLocked ? '0 0 auto' : 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        ...(isKanbanViewportLocked
          ? {
              height: 'calc(100dvh - 48px)',
              maxHeight: 'calc(100dvh - 48px)',
              minHeight: 480,
              overflow: 'hidden',
            }
          : undefined),
      }}
    >
      <Stack gap="md" style={{ flex: 1, minHeight: 0, overflow: isKanbanViewportLocked ? 'hidden' : undefined }}>
        {/* Compact Application Header matching Contacts reference */}
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>
                {boardMeta?.label || brand}
              </Title>
              {typeof boardMeta?.totalLeads === 'number' && (
                <CountBadge value={boardMeta.totalLeads} size="md" srLabel="Total leads" />
              )}
              {typeof boardMeta?.forecast?.totalWeightedRevenue === 'number' && !isNaN(boardMeta.forecast.totalWeightedRevenue) && (
                <LabelTag
                  tone="info"
                  size="md"
                  label={`${(boardMeta.forecast.currency || currency) === 'EUR' ? '€' : '$'}${Math.round(boardMeta.forecast.totalWeightedRevenue).toLocaleString()}`}
                />
              )}
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Sales pipeline and deal execution for <Text span fw={600}>{boardMeta?.label || brand}</Text>.
            </Text>
          </div>
          <Group gap="xs">
            <Button
              size="xs"
              variant="default"
              leftSection={<IconUpload size={14} />}
              onClick={() => setImportOpen(true)}
            >
              Import
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconDownload size={14} />}
              onClick={() => setExportOpen(true)}
            >
              Export
            </Button>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconPlus size={14} />}
              onClick={() => setAddLeadOpen(true)}
              data-tour={TOUR_SELECTOR.addLeadTrigger}
            >
              Add Lead
            </Button>
            {(view === 'kanban' || view === 'backlog') && (
              <Button
                size="xs"
                variant={selectMode ? 'filled' : 'default'}
                color={selectMode ? 'indigo' : undefined}
                leftSection={selectMode ? <IconX size={14} /> : <IconChecklist size={14} />}
                onClick={() => setSelectMode((prev) => !prev)}
              >
                {selectMode ? 'Cancel Selection' : 'Select'}
              </Button>
            )}
          </Group>
        </Group>

        {/* High-Density Unified Toolbar matching Contacts reference */}
        <Paper withBorder p="xs" radius="md">
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Group gap="xs" style={{ flex: 1, minWidth: 280 }} align="center">
              <Box style={{ flex: 1, minWidth: 220, position: 'relative' }}>
                <TextInput
                  size="xs"
                  value={searchQuery}
                  onChange={(event) => {
                    const q = event?.target?.value ?? event?.currentTarget?.value ?? ''
                    setSearchQuery(q)
                    setSearchOpen(true)
                  }}
                  onFocus={() => { if (searchQuery.trim()) setSearchOpen(true) }}
                  onBlur={handleSearchBlur}
                  placeholder="Search leads by name, industry…"
                  aria-label="Search leads"
                  leftSection={<IconSearch size={14} />}
                  rightSection={
                    searchQuery ? (
                      <ActionIcon size="xs" variant="subtle" color="gray" onClick={() => setSearchQuery('')} aria-label="Clear search">
                        <IconX size={12} />
                      </ActionIcon>
                    ) : null
                  }
                />
                {searchOpen && searchQuery.trim() && (
                  <Paper
                    withBorder
                    shadow="md"
                    style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, maxHeight: 320, overflowY: 'auto', zIndex: 1000 }}
                  >
                    {searchLoading ? (
                      <Group justify="center" p="sm"><Loader size="xs" /></Group>
                    ) : searchResults.length === 0 ? (
                      <Text size="sm" c="dimmed" p="sm">No matching leads</Text>
                    ) : (
                      searchResults.map((lead) => (
                        <UnstyledButton
                          key={lead._id}
                          onClick={() => handleSearchResultClick(lead)}
                          style={{ display: 'block', width: '100%', padding: '0.5rem 0.75rem', textAlign: 'left' }}
                        >
                          <Text size="sm" fw={500}>{lead.entity_name}</Text>
                          {(lead.industry || lead.sport_or_sector) && (
                            <Text size="xs" c="dimmed">{lead.industry || lead.sport_or_sector}</Text>
                          )}
                        </UnstyledButton>
                      ))
                    )}
                  </Paper>
                )}
              </Box>

              {(view === 'kanban' || view === 'table' || view === 'backlog') && (
                <FilterBar brand={brand} value={leadFilter} onChange={setLeadFilter} />
              )}

              {pipelines.length >= 1 && (
                <Select
                  size="xs"
                  w={180}
                  aria-label="Select pipeline"
                  value={activePipeline?.id || ''}
                  data={pipelines.map((p) => ({ value: p.id, label: p.name }))}
                  onChange={(val) => {
                    const url = new URL(window.location.href);
                    if (val && !isDefaultPipelineId(val, brand)) {
                      url.searchParams.set('pipeline', val);
                    } else {
                      url.searchParams.delete('pipeline');
                    }
                    router.replace(`${url.pathname}${url.search}`);
                  }}
                />
              )}

              <Button
                size="xs"
                variant="light"
                color="indigo"
                leftSection={<IconSettings size={14} />}
                onClick={() => setPipelineManagerOpen(true)}
                aria-label="Manage Pipelines"
              >
                Manage Pipelines
              </Button>
            </Group>

            <SegmentedControl
              size="sm"
              radius="md"
              value={view === 'backlog' ? 'kanban' : view}
              onChange={(val) => {
                const url = new URL(window.location.href);
                if (val === 'kanban') {
                  url.searchParams.delete('view');
                } else {
                  url.searchParams.set('view', val);
                }
                router.replace(`${url.pathname}${url.search}`);
              }}
              data={[
                {
                  label: (
                    <Group gap={6} wrap="nowrap" align="center" style={{ minHeight: 28, padding: '0 4px' }}>
                      <IconLayoutKanban size={16} />
                      <span>Board</span>
                    </Group>
                  ),
                  value: 'kanban',
                },
                {
                  label: (
                    <Group gap={6} wrap="nowrap" align="center" style={{ minHeight: 28, padding: '0 4px' }}>
                      <IconTable size={16} />
                      <span>Table</span>
                    </Group>
                  ),
                  value: 'table',
                },
                {
                  label: (
                    <Group gap={6} wrap="nowrap" align="center" style={{ minHeight: 28, padding: '0 4px' }}>
                      <IconChartBar size={16} />
                      <span>Metrics</span>
                    </Group>
                  ),
                  value: 'metrics',
                },
              ]}
            />
          </Group>

          {(view === 'kanban' || view === 'table' || view === 'backlog') && (
            <Group className="quick-filters-scroll" gap={6} mt="xs" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }} wrap="wrap">
              <Text size="xs" c="dimmed" fw={600} mr={4}>
                Quick Filters:
              </Text>
              {([
                { key: 'all', label: 'All Leads' },
                { key: 'my_leads', label: 'My Leads' },
                { key: 'needs_followup', label: 'Needs Follow-up' },
                { key: 'high_value', label: 'High Value (≥ €25k)' },
                { key: 'unassigned', label: 'Unassigned' },
              ] as { key: QuickFilterPreset; label: string }[]).map((pill) => (
                <Button
                  key={pill.key}
                  size="compact-xs"
                  radius="xl"
                  variant={quickPreset === pill.key ? 'filled' : 'light'}
                  color={quickPreset === pill.key ? 'indigo' : 'gray'}
                  onClick={() => handleSelectQuickPreset(pill.key)}
                >
                  {pill.label}
                </Button>
              ))}
            </Group>
          )}

          {/* Active Filter Summary Chips */}
          {(leadFilter.region || leadFilter.industry || (leadFilter.tags && leadFilter.tags.length > 0) || leadFilter.assignedTo || searchQuery.trim()) && (
            <Group gap={6} mt="xs" pt="xs" style={{ borderTop: '1px dashed var(--mantine-color-default-border)' }} wrap="wrap" align="center">
              <Text size="xs" fw={600} c="dimmed">
                Active:
              </Text>

              {searchQuery.trim() && (
                <Button
                  size="compact-xs"
                  variant="light"
                  color="blue"
                  radius="xl"
                  rightSection={<IconX size={11} />}
                  onClick={() => setSearchQuery('')}
                  title="Clear search filter"
                >
                  Search: &ldquo;{searchQuery.trim()}&rdquo;
                </Button>
              )}

              {leadFilter.region && (
                <Button
                  size="compact-xs"
                  variant="light"
                  color="indigo"
                  radius="xl"
                  rightSection={<IconX size={11} />}
                  onClick={() => setLeadFilter((prev) => { const next = { ...prev }; delete next.region; return next; })}
                  title="Remove region filter"
                >
                  Region: {leadFilter.region}
                </Button>
              )}

              {leadFilter.industry && (
                <Button
                  size="compact-xs"
                  variant="light"
                  color="teal"
                  radius="xl"
                  rightSection={<IconX size={11} />}
                  onClick={() => setLeadFilter((prev) => { const next = { ...prev }; delete next.industry; return next; })}
                  title="Remove industry filter"
                >
                  Industry: {leadFilter.industry}
                </Button>
              )}

              {leadFilter.assignedTo && (
                <Button
                  size="compact-xs"
                  variant="light"
                  color="violet"
                  radius="xl"
                  rightSection={<IconX size={11} />}
                  onClick={() => setLeadFilter((prev) => { const next = { ...prev }; delete next.assignedTo; return next; })}
                  title="Remove owner filter"
                >
                  Owner: {leadFilter.assignedTo === 'me' ? 'My Leads' : leadFilter.assignedTo === 'unassigned' ? 'Unassigned' : leadFilter.assignedTo}
                </Button>
              )}

              {(leadFilter.tags || []).map((t) => (
                <Button
                  key={t}
                  size="compact-xs"
                  variant="light"
                  color="cyan"
                  radius="xl"
                  rightSection={<IconX size={11} />}
                  onClick={() => setLeadFilter((prev) => ({ ...prev, tags: (prev.tags || []).filter((tag) => tag !== t) }))}
                  title={`Remove tag filter: ${t}`}
                >
                  Tag: {t}
                </Button>
              ))}

              <Button
                size="compact-xs"
                variant="subtle"
                color="red"
                onClick={() => {
                  setLeadFilter({});
                  setSearchQuery('');
                  setQuickPreset('all');
                }}
              >
                Clear all
              </Button>
            </Group>
          )}
        </Paper>

        <Box
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: isKanbanViewportLocked ? 'hidden' : undefined,
          }}
        >
          {view === 'kanban' && (
            <ErrorBoundary
              fallback={
                <Box py="xl">
                  <Text c="dimmed" ta="center">Unable to display the pipeline board. Please try reloading.</Text>
                </Box>
              }
            >
              <KanbanBoard
                key={`kanban-${refreshKey}-${activePipeline?.id || 'default'}-${(activePipeline?.stages || []).map((s) => `${s.key}:${s.label}:${s.color}`).join(',')}`}
                brand={brand}
                columnDefs={pipelineColumnDefs}
                onOpenLead={setSelectedLead}
                forecast={boardMeta?.forecast?.pipeline || null}
                forecastCurrency={(boardMeta?.forecast?.currency || currency) === 'EUR' ? 'EUR' : 'USD'}
                filter={leadFilter}
                selectMode={selectMode}
                onAction={handleAction}
                onVisibleLeadsChange={handleVisibleLeadsChange}
                quickPreset={quickPreset}
                currentUserId={user?.id}
                currentUserEmail={user?.email}
              />
            </ErrorBoundary>
          )}

          {view === 'backlog' && (
            // Issue 126 — Backlog is excluded entirely from Forecast (no
            // `forecast` prop passed), same component otherwise.
            <ErrorBoundary
              fallback={
                <Box py="xl">
                  <Text c="dimmed" ta="center">Unable to display the backlog board. Please try reloading.</Text>
                </Box>
              }
            >
              <KanbanBoard
                key={`backlog-${refreshKey}`}
                brand={brand}
                onOpenLead={setSelectedLead}
                filter={leadFilter}
                selectMode={selectMode}
                columnDefs={BACKLOG_COLUMN_DEF}
                onAction={handleAction}
                quickPreset={quickPreset}
                currentUserId={user?.id}
                currentUserEmail={user?.email}
              />
            </ErrorBoundary>
          )}

          {view === 'table' && (
            tableLoading
              ? <Box py="xl"><Group justify="center"><Loader /></Group></Box>
              : (
                <TableView
                  leads={filteredLeads}
                  onOpenLead={setSelectedLead}
                  onAction={handleAction}
                  onInlineValueSave={handleInlineValueSave}
                  stageOptions={
                    activePipeline?.stages?.length
                      ? activePipeline.stages.map((s) => ({ value: s.key, label: s.label }))
                      : undefined
                  }
                />
              )
          )}

          {view === 'metrics' && <MetricsPanel brand={brand} tenantId="default" />}
          {view === 'search' && <SearchLearningPanel />}
        </Box>
      </Stack>

      {selectedLead && (
        <LeadDetailModal
          lead={selectedLead}
          brand={brand}
          currency={currency}
          pipelineStages={activePipeline?.stages}
          opened
          onClose={() => {
            setSelectedLead(null);
            if (leadIdParam) {
              const url = new URL(window.location.href);
              url.searchParams.delete('leadId');
              router.replace(`${url.pathname}${url.search}`);
            }
          }}
          onAction={handleAction}
          onDelete={handleDelete}
          onUpdated={() => setSelectedLead(null)}
        />
      )}

      <AddLeadModal
        brand={brand}
        opened={addLeadOpen}
        onClose={() => setAddLeadOpen(false)}
        onCreated={() => setRefreshKey((k) => k + 1)}
      />

      <PipelineManagerModal
        opened={pipelineManagerOpen}
        onClose={() => setPipelineManagerOpen(false)}
        brand={brand}
        pipelines={pipelines}
        selectedPipelineId={activePipeline?.id || null}
        onPipelinesChanged={(updated, nextActiveId) => {
          setPipelines(updated);
          if (nextActiveId) {
            const url = new URL(window.location.href);
            if (!isDefaultPipelineId(nextActiveId, brand)) {
              url.searchParams.set('pipeline', nextActiveId);
            } else {
              url.searchParams.delete('pipeline');
            }
            router.replace(`${url.pathname}${url.search}`);
          }
          setRefreshKey((k) => k + 1);
        }}
      />

      <LeadExportModal
        opened={exportOpen}
        onClose={() => setExportOpen(false)}
        brand={brand}
        totalPipelineLeads={boardMeta?.totalLeads}
        filteredLeads={view === 'table' ? tableLeads : visibleLeads}
      />

      <LeadImportModal
        opened={importOpen}
        onClose={() => setImportOpen(false)}
        brand={brand}
        onImportCompleted={() => setRefreshKey((k) => k + 1)}
      />
    </Box>
  );
}
