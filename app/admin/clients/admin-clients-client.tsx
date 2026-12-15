'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Box, Title, Text, Button, Group, Stack, Paper, TextInput, Select, MultiSelect,
  TagsInput, Pill, Loader, Alert, SimpleGrid, Badge, Switch,
} from '@mantine/core'
import { CountBadge } from '@sovereignsquad/gds-core/client'
import { AdminDataTable, AdminFormStatus, AdminModal, AdminResourceEmptyState } from '@sovereignsquad/gds-admin/client'
import {
  IconPlus, IconAlertTriangle, IconPencil, IconTrash, IconCheck,
  IconLayoutKanban, IconSettings, IconEdit, IconRefresh,
} from '@tabler/icons-react'
import {
  CLIENT_SLUG_RE, formatClientDate, slugifyClientName, normalizeClientSlugInput,
} from '@/lib/admin-client-input'
import { CURRENCY_CODE_OPTIONS, MANAGEMENT_SERVICE_CLIENTS } from '@/app/lib/brand-constants'
import { CUSTOMER_TYPE_OPTIONS, BUYER_ROLE_OPTIONS } from '@/app/lib/sales-settings'
import { useAuth } from '@/app/components/AuthProvider'

type BrandRow = {
  slug: string
  label: string
  dbCollection: string
  currency: string
  aliases: string[]
  ownNameTerms: string[]
  forecastModel: 'dealSizeBand' | 'custom'
  fromEmail?: string
  salesVocabulary?: { customerTypes: string[]; buyerRoles: string[] }
  needsLeadGeneration?: boolean
  needsEnrichment?: boolean
  connectedManagementService?: string
  createdAt?: string
  createdBy?: string
}

const FORECAST_MODEL_OPTIONS = [
  { value: 'dealSizeBand', label: 'Standard (deal-size bands)' },
  { value: 'custom', label: 'Custom — requires engineering' },
]

const EMPTY_FORM = {
  slug: '',
  label: '',
  currency: 'USD',
  aliases: [] as string[],
  ownNameTerms: [] as string[],
  forecastModel: 'dealSizeBand' as 'dealSizeBand' | 'custom',
  customerTypes: [] as string[],
  buyerRoles: [] as string[],
  fromEmail: '',
  needsLeadGeneration: true,
  needsEnrichment: true,
  connectedManagementEnabled: false,
  connectedManagementService: 'racket-land',
}

const MODAL_COMBOBOX_PROPS = { zIndex: 400 }

export function AdminClientsClient() {
  const { refresh: refreshAuth } = useAuth()

  const [brands, setBrands] = useState<BrandRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [persisted, setPersisted] = useState(true)
  const [missingBuiltins, setMissingBuiltins] = useState<string[]>([])
  const [syncingBuiltins, setSyncingBuiltins] = useState(false)
  const [recentCreated, setRecentCreated] = useState<{ slug: string; label: string } | null>(null)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingSlug, setEditingSlug] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BrandRow | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')

  const [form, setForm] = useState(EMPTY_FORM)
  const [slugTouched, setSlugTouched] = useState(false)
  const [aliasesTouched, setAliasesTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const loadBrands = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/clients')
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || `Failed to load clients (${res.status})`)
      }
      const data = await res.json()
      setBrands(data.brands || [])
      setPersisted(data.persisted !== false)
      setMissingBuiltins(Array.isArray(data.missingBuiltins) ? data.missingBuiltins : [])
    } catch (err: any) {
      setError(err?.message || 'Failed to load clients')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadBrands()
  }, [loadBrands])

  function resetForm() {
    setForm(EMPTY_FORM)
    setSlugTouched(false)
    setAliasesTouched(false)
    setSaveError(null)
  }

  function openCreate() {
    resetForm()
    setEditingSlug(null)
    setDialogOpen(true)
  }

  function openEdit(row: BrandRow) {
    setEditingSlug(row.slug)
    setSlugTouched(true)
    setAliasesTouched(true)
    setSaveError(null)
    setForm({
      slug: row.slug,
      label: row.label,
      currency: row.currency,
      aliases: row.aliases,
      ownNameTerms: row.ownNameTerms,
      forecastModel: row.forecastModel,
      customerTypes: row.salesVocabulary?.customerTypes ?? [],
      buyerRoles: row.salesVocabulary?.buyerRoles ?? [],
      fromEmail: row.fromEmail ?? '',
      needsLeadGeneration: row.connectedManagementService ? false : (row.needsLeadGeneration ?? true),
      needsEnrichment: row.needsEnrichment ?? true,
      connectedManagementEnabled: Boolean(row.connectedManagementService),
      connectedManagementService: row.connectedManagementService || MANAGEMENT_SERVICE_CLIENTS[0]?.value || 'racket-land',
    })
    setDialogOpen(true)
  }

  function closeDialog() {
    if (saving) return
    setDialogOpen(false)
    resetForm()
    setEditingSlug(null)
  }

  async function handleSyncBuiltins() {
    setSyncingBuiltins(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/clients/sync-builtin', { method: 'POST' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Failed to sync built-in workspaces (${res.status})`)
      }
      await loadBrands()
      await refreshAuth()
    } catch (err: any) {
      setError(err?.message || 'Failed to sync built-in workspaces')
    } finally {
      setSyncingBuiltins(false)
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError(null)
    try {
      const res = await fetch(`/api/admin/clients/${encodeURIComponent(deleteTarget.slug)}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Failed to delete client (${res.status})`)
      }
      if (recentCreated?.slug === deleteTarget.slug) {
        setRecentCreated(null)
      }
      setDeleteTarget(null)
      setDeleteConfirmText('')
      await loadBrands()
      await refreshAuth()
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete client')
    } finally {
      setDeleting(false)
    }
  }

  // Typing Display Name auto-derives a valid kebab-case slug and conventional
  // `<slug>`/`<slug>sales` aliases until the admin explicitly edits Slug or
  // Aliases, making 1-field client creation effortless on mobile and desktop (issue 368).
  function updateLabel(value: string) {
    setForm((f) => {
      if (editingSlug || slugTouched) {
        return { ...f, label: value }
      }
      const derivedSlug = slugifyClientName(value)
      return {
        ...f,
        label: value,
        slug: derivedSlug,
        aliases: aliasesTouched ? f.aliases : (derivedSlug ? [derivedSlug, `${derivedSlug}sales`] : []),
      }
    })
  }

  function updateSlug(rawValue: string) {
    setSlugTouched(rawValue.trim().length > 0)
    const normalized = normalizeClientSlugInput(rawValue)
    const cleanForAliases = normalized.replace(/-+$/, '')
    setForm((f) => {
      if (editingSlug) {
        const preserved = cleanForAliases
          ? Array.from(new Set([cleanForAliases, editingSlug, ...f.aliases]))
          : f.aliases
        return {
          ...f,
          slug: normalized,
          aliases: preserved,
        }
      }
      return {
        ...f,
        slug: normalized,
        aliases: aliasesTouched ? f.aliases : (cleanForAliases ? [cleanForAliases, `${cleanForAliases}sales`] : []),
      }
    })
  }

  const finalSlug = form.slug.trim().toLowerCase().replace(/-+$/, '')
  const slugValid = CLIENT_SLUG_RE.test(finalSlug)
  const labelValid = form.label.trim().length > 0
  const canSave = slugValid && labelValid
  const isRenamingExistingSlug = Boolean(editingSlug && finalSlug && finalSlug !== editingSlug)

  async function saveBrand() {
    setSaving(true)
    setSaveError(null)
    try {
      const common = {
        label: form.label.trim(),
        currency: form.currency,
        aliases: form.aliases,
        ownNameTerms: form.ownNameTerms,
        forecastModel: form.forecastModel,
        salesVocabulary: { customerTypes: form.customerTypes, buyerRoles: form.buyerRoles },
        fromEmail: form.fromEmail.trim() || undefined,
        needsLeadGeneration: form.connectedManagementEnabled ? false : form.needsLeadGeneration,
        needsEnrichment: form.needsEnrichment,
        connectedManagementService: form.connectedManagementEnabled ? form.connectedManagementService : '',
      }
      const res = editingSlug
        ? await fetch(`/api/admin/clients/${encodeURIComponent(editingSlug)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...common,
              fromEmail: form.fromEmail.trim(),
              ...(finalSlug !== editingSlug ? { newSlug: finalSlug } : {}),
            }),
          })
        : await fetch('/api/admin/clients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...common, slug: finalSlug }),
          })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Failed to ${editingSlug ? 'update' : 'create'} client (${res.status})`)
      }
      const wasCreateOrRename = !editingSlug || finalSlug !== editingSlug
      const readyInfo = wasCreateOrRename ? { slug: finalSlug, label: form.label.trim() } : null
      setDialogOpen(false)
      setEditingSlug(null)
      resetForm()
      await loadBrands()
      await refreshAuth()
      if (readyInfo) {
        setRecentCreated(readyInfo)
      }
    } catch (err: any) {
      setSaveError(err?.message || `Failed to ${editingSlug ? 'update' : 'create'} client`)
    } finally {
      setSaving(false)
    }
  }

  const hasMissingDates = persisted && brands.some((b) => formatClientDate(b.createdAt) === '—')

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Admin — Clients</Title>
              <CountBadge value={brands.length} size="md" srLabel="Total clients" />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Add, edit, and remove client/brand organizations across navigation, sales settings, and forecasting.
            </Text>
          </div>
          <Group gap="xs" wrap="wrap">
            {(!persisted || missingBuiltins.length > 0 || hasMissingDates) && (
              <Button
                variant="light"
                color="indigo"
                leftSection={<IconRefresh size={16} />}
                loading={syncingBuiltins}
                onClick={handleSyncBuiltins}
              >
                {!persisted ? 'Persist built-in clients' : 'Sync built-in workspaces'}
              </Button>
            )}
            <Button leftSection={<IconPlus size={16} />} onClick={openCreate}>
              New client
            </Button>
          </Group>
        </Group>

        {recentCreated && (
          <Alert
            icon={<IconCheck size={16} />}
            color="teal"
            variant="light"
            withCloseButton
            onClose={() => setRecentCreated(null)}
            title={`Client "${recentCreated.label}" (${recentCreated.slug}) created and ready`}
          >
            <Stack gap="xs">
              <Text size="xs">
                Workspace navigation, default sales settings, admin access, and starter research prompts are provisioned.
              </Text>
              <Group gap="xs" wrap="wrap">
                <Button
                  component={Link}
                  href={`/sales/${recentCreated.slug}`}
                  size="xs"
                  variant="filled"
                  color="teal"
                  leftSection={<IconLayoutKanban size={14} />}
                >
                  Open Pipeline
                </Button>
                <Button
                  component={Link}
                  href={`/salessettings/${recentCreated.slug}`}
                  size="xs"
                  variant="light"
                  color="teal"
                  leftSection={<IconSettings size={14} />}
                >
                  Configure Sales Settings
                </Button>
                <Button
                  component={Link}
                  href={`/admin/prompts/${recentCreated.slug}`}
                  size="xs"
                  variant="light"
                  color="gray"
                  leftSection={<IconEdit size={14} />}
                >
                  Research Prompts
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {!persisted && (
          <Alert icon={<IconAlertTriangle size={16} />} color="yellow" variant="light" title="Built-in client list">
            No clients are stored in the registry yet, so the built-in list is shown read-only. Tap{' '}
            <Text span fw={600}>Persist built-in clients</Text> above before creating a new client so all existing
            built-in workspaces remain active alongside your new client.
          </Alert>
        )}

        {persisted && missingBuiltins.length > 0 && (
          <Alert icon={<IconAlertTriangle size={16} />} color="blue" variant="light" title="Unregistered built-in workspaces available">
            Built-in workspace{missingBuiltins.length > 1 ? 's' : ''} ({missingBuiltins.join(', ')}) can be added to the
            live registry with one tap via <Text span fw={600}>Sync built-in workspaces</Text>.
          </Alert>
        )}

        {loading ? (
          <Group justify="center" py="xl">
            <Loader />
          </Group>
        ) : error ? (
          <AdminFormStatus state="error" title="Something went wrong" description={error} />
        ) : brands.length === 0 ? (
          <AdminResourceEmptyState
            title="No clients configured"
            description="Use New client to create the first one."
          />
        ) : (
          <>
            {/* Mobile-first card list so phone users never have to horizontal-scroll a wide table */}
            <Stack gap="sm" hiddenFrom="sm">
              {brands.map((row) => (
                <Paper key={row.slug} withBorder radius="md" p="sm">
                  <Stack gap="xs">
                    <Group justify="space-between" align="flex-start" wrap="nowrap">
                      <div>
                        <Text fw={700} size="sm">{row.label}</Text>
                        <Text size="xs" c="dimmed" ff="monospace">{row.slug}</Text>
                      </div>
                      <Group gap={6} wrap="nowrap">
                        <Badge size="sm" variant="light" color="indigo">{row.currency}</Badge>
                        <Badge size="sm" variant="outline" color="gray">
                          {row.forecastModel === 'dealSizeBand' ? 'Standard' : 'Custom'}
                        </Badge>
                      </Group>
                    </Group>
                    <Group justify="space-between" wrap="wrap" gap={4}>
                      <Text size="xs" c="dimmed">Collection: <Text span ff="monospace">{row.dbCollection}</Text></Text>
                      <Text size="xs" c="dimmed">Created: {formatClientDate(row.createdAt)}</Text>
                    </Group>
                    <Group gap="xs" wrap="wrap">
                      <Button
                        component={Link}
                        href={`/sales/${row.slug}`}
                        size="compact-xs"
                        variant="light"
                        color="indigo"
                        leftSection={<IconLayoutKanban size={13} />}
                      >
                        Pipeline
                      </Button>
                      <Button
                        component={Link}
                        href={`/salessettings/${row.slug}`}
                        size="compact-xs"
                        variant="light"
                        color="gray"
                        leftSection={<IconSettings size={13} />}
                      >
                        Settings
                      </Button>
                      <Button
                        size="compact-xs"
                        variant="light"
                        leftSection={<IconPencil size={13} />}
                        disabled={!persisted}
                        onClick={() => openEdit(row)}
                      >
                        Edit
                      </Button>
                      <Button
                        size="compact-xs"
                        variant="light"
                        color="red"
                        leftSection={<IconTrash size={13} />}
                        disabled={!persisted}
                        onClick={() => { setDeleteError(null); setDeleteConfirmText(''); setDeleteTarget(row) }}
                      >
                        Delete
                      </Button>
                    </Group>
                  </Stack>
                </Paper>
              ))}
            </Stack>

            {/* Desktop / Tablet data table */}
            <Box visibleFrom="sm">
              <AdminDataTable<BrandRow>
                rows={brands}
                caption="Configured clients"
                columns={[
                  {
                    key: 'label',
                    header: 'Client',
                    rowHeader: true,
                    width: 220,
                    accessor: (row) => (
                      <Stack gap={0}>
                        <Text fw={600} size="sm">{row.label}</Text>
                        <Text size="xs" c="dimmed">{row.slug}</Text>
                      </Stack>
                    ),
                  },
                  { key: 'currency', header: 'Currency', width: 100, accessor: (row) => row.currency },
                  {
                    key: 'forecastModel',
                    header: 'Forecast model',
                    width: 140,
                    accessor: (row) => (row.forecastModel === 'dealSizeBand' ? 'Standard' : 'Custom'),
                  },
                  { key: 'dbCollection', header: 'Collection', width: 180, accessor: (row) => row.dbCollection },
                  {
                    key: 'automation',
                    header: 'OpenClaw',
                    width: 220,
                    accessor: (row) => (
                      <Group gap={4}>
                        {row.connectedManagementService ? (
                          <Badge size="xs" variant="light" color="grape">Mgmt: {row.connectedManagementService}</Badge>
                        ) : (
                          <Badge size="xs" variant="light" color={row.needsLeadGeneration !== false ? 'teal' : 'gray'}>
                            {row.needsLeadGeneration !== false ? 'Lead gen' : 'No lead gen'}
                          </Badge>
                        )}
                        <Badge size="xs" variant="light" color={row.needsEnrichment !== false ? 'blue' : 'gray'}>
                          {row.needsEnrichment !== false ? 'Enrich' : 'No enrich'}
                        </Badge>
                      </Group>
                    ),
                  },
                  { key: 'createdAt', header: 'Created', width: 130, accessor: (row) => formatClientDate(row.createdAt) },
                  {
                    key: 'actions',
                    header: 'Actions',
                    width: 300,
                    align: 'end',
                    accessor: (row) => (
                      <Group gap={6} justify="flex-end" wrap="nowrap">
                        <Button
                          component={Link}
                          href={`/sales/${row.slug}`}
                          size="xs"
                          variant="subtle"
                          color="indigo"
                          leftSection={<IconLayoutKanban size={14} />}
                        >
                          Pipeline
                        </Button>
                        <Button
                          component={Link}
                          href={`/salessettings/${row.slug}`}
                          size="xs"
                          variant="subtle"
                          color="gray"
                          leftSection={<IconSettings size={14} />}
                        >
                          Settings
                        </Button>
                        <Button size="xs" variant="light" leftSection={<IconPencil size={14} />} disabled={!persisted} onClick={() => openEdit(row)}>
                          Edit
                        </Button>
                        <Button size="xs" variant="light" color="red" leftSection={<IconTrash size={14} />} disabled={!persisted} onClick={() => { setDeleteError(null); setDeleteConfirmText(''); setDeleteTarget(row) }}>
                          Delete
                        </Button>
                      </Group>
                    ),
                  },
                ]}
                getRowKey={(row) => row.slug}
              />
            </Box>
          </>
        )}
      </Stack>

      <AdminModal
        opened={dialogOpen}
        onClose={closeDialog}
        title={editingSlug ? `Edit client — ${editingSlug}` : 'New client'}
        size="lg"
      >
        <div>
          <Stack gap="sm">
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <TextInput
                label="Display name"
                description="Human-readable client or workspace name"
                value={form.label}
                onChange={(e) => updateLabel(e.currentTarget.value)}
                placeholder="Acme Sports"
                required
              />
              <TextInput
                label="Slug"
                description={
                  editingSlug
                    ? 'Used in workspace URLs — lead collection stays intact and previous slug is kept as an alias'
                    : 'Auto-generated from name (2–32 lowercase letters, numbers, or hyphens)'
                }
                value={form.slug}
                onChange={(e) => updateSlug(e.currentTarget.value)}
                placeholder="acme-sports"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                error={form.slug.trim() && !slugValid ? 'Start with a letter; 2–32 lowercase letters, numbers, or hyphens' : undefined}
              />
            </SimpleGrid>

            {isRenamingExistingSlug && (
              <Alert color="blue" variant="light">
                Renaming slug from <Text span ff="monospace" fw={600}>{editingSlug}</Text> to{' '}
                <Text span ff="monospace" fw={600}>{finalSlug}</Text> updates workspace settings, prompts, and user
                permissions automatically while keeping existing leads safely in their current database collection and
                retaining <Text span ff="monospace">{editingSlug}</Text> in Aliases.
              </Alert>
            )}

            <Select
              label="Reporting currency"
              data={CURRENCY_CODE_OPTIONS}
              value={form.currency}
              onChange={(v) => setForm((f) => ({ ...f, currency: v || 'USD' }))}
              comboboxProps={MODAL_COMBOBOX_PROPS}
            />

            <TagsInput
              label="Aliases"
              description="Alternate slugs this brand is also reachable under (press Enter or comma to add)"
              value={form.aliases}
              onChange={(value) => { setAliasesTouched(true); setForm((f) => ({ ...f, aliases: value })) }}
              splitChars={[',']}
              clearable
              comboboxProps={MODAL_COMBOBOX_PROPS}
              renderPill={({ option, onRemove, disabled }) => (
                <Pill withRemoveButton onRemove={onRemove} disabled={disabled} removeButtonProps={{ 'aria-label': `Remove alias ${option.value}` }}>
                  {option.value}
                </Pill>
              )}
            />

            <TagsInput
              label="Own name / competitor-adjacent terms"
              description="This brand's own name, spellings, and distinctive product vocabulary — automatically forbidden in every other brand's leads and battlecards, and vice versa"
              value={form.ownNameTerms}
              onChange={(value) => setForm((f) => ({ ...f, ownNameTerms: value }))}
              placeholder={finalSlug || 'brandname'}
              splitChars={[',']}
              clearable
              comboboxProps={MODAL_COMBOBOX_PROPS}
              renderPill={({ option, onRemove, disabled }) => (
                <Pill withRemoveButton onRemove={onRemove} disabled={disabled} removeButtonProps={{ 'aria-label': `Remove term ${option.value}` }}>
                  {option.value}
                </Pill>
              )}
            />

            <Select
              label="Forecast model"
              data={FORECAST_MODEL_OPTIONS}
              value={form.forecastModel}
              onChange={(v) => setForm((f) => ({ ...f, forecastModel: (v as 'dealSizeBand' | 'custom') || 'dealSizeBand' }))}
              comboboxProps={MODAL_COMBOBOX_PROPS}
            />
            {form.forecastModel === 'custom' && (
              <Alert icon={<IconAlertTriangle size={16} />} color="yellow" variant="light">
                This brand&apos;s Forecast page will show no data until a developer implements a matching custom
                model in <Text span ff="monospace" size="sm">app/lib/forecast.ts</Text> — &quot;Custom&quot; only
                flags the need, it doesn&apos;t build one.
              </Alert>
            )}

            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
              <MultiSelect
                label="Additional customer types (optional)"
                description="Beyond the universal set every brand already gets"
                data={CUSTOMER_TYPE_OPTIONS}
                value={form.customerTypes}
                onChange={(value) => setForm((f) => ({ ...f, customerTypes: value }))}
                clearable
                comboboxProps={MODAL_COMBOBOX_PROPS}
              />
              <MultiSelect
                label="Additional buyer roles (optional)"
                description="Beyond the universal set every brand already gets"
                data={BUYER_ROLE_OPTIONS}
                value={form.buyerRoles}
                onChange={(value) => setForm((f) => ({ ...f, buyerRoles: value }))}
                clearable
                comboboxProps={MODAL_COMBOBOX_PROPS}
              />
            </SimpleGrid>

            <TextInput
              label="Outreach from-address (optional)"
              description="Leave blank to use the default domain-based address"
              value={form.fromEmail}
              onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, fromEmail: v })) }}
              placeholder={`Sales <${finalSlug || 'client'}@haho.ai>`}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />

            <Paper withBorder p="sm" radius="sm">
              <Stack gap="xs">
                <Text size="sm" fw={600}>OpenClaw Research &amp; Management Sync</Text>
                <Switch
                  label="Connected Management Service"
                  description="When active, leads come from the Management engine only (no separate SLG lead generation), while enrichment improves shared fields two-way."
                  checked={form.connectedManagementEnabled}
                  onChange={(e) => {
                    const checked = e.currentTarget.checked
                    setForm((f) => ({
                      ...f,
                      connectedManagementEnabled: checked,
                      needsLeadGeneration: checked ? false : f.needsLeadGeneration,
                    }))
                  }}
                />
                {form.connectedManagementEnabled && (
                  <Select
                    label="Management Client"
                    data={MANAGEMENT_SERVICE_CLIENTS}
                    value={form.connectedManagementService}
                    onChange={(v) => setForm((f) => ({ ...f, connectedManagementService: v || MANAGEMENT_SERVICE_CLIENTS[0]?.value || 'racket-land' }))}
                    comboboxProps={MODAL_COMBOBOX_PROPS}
                  />
                )}
                <Switch
                  label="Needs Lead Generation"
                  description="Enable OpenClaw discovery to find new leads for this client"
                  disabled={form.connectedManagementEnabled}
                  checked={form.connectedManagementEnabled ? false : form.needsLeadGeneration}
                  onChange={(e) => { const checked = e.currentTarget.checked; setForm((f) => ({ ...f, needsLeadGeneration: checked })) }}
                />
                <Switch
                  label="Needs Enrichment"
                  description="Enable OpenClaw enrichment for this client (two-way when Management is connected)"
                  checked={form.needsEnrichment}
                  onChange={(e) => { const checked = e.currentTarget.checked; setForm((f) => ({ ...f, needsEnrichment: checked })) }}
                />
              </Stack>
            </Paper>

            <Group justify="space-between">
              <div />
              <Group gap="xs">
                <Button variant="light" onClick={closeDialog} disabled={saving}>
                  Cancel
                </Button>
                <Button leftSection={editingSlug ? <IconPencil size={16} /> : <IconPlus size={16} />} onClick={saveBrand} loading={saving} disabled={!canSave}>
                  {editingSlug ? 'Save changes' : 'Create client'}
                </Button>
              </Group>
            </Group>

            {!canSave && (
              <Text size="xs" c="dimmed">
                {editingSlug
                  ? 'Enter a valid 2–32 character slug and a display name to save.'
                  : 'Enter a display name (2+ characters) to auto-generate the slug and enable Create client.'}
              </Text>
            )}
            {saveError && <Text c="red" size="sm" role="alert">{saveError}</Text>}
          </Stack>
        </div>

      </AdminModal>

      <AdminModal
        opened={!!deleteTarget}
        onClose={() => { if (!deleting) { setDeleteTarget(null); setDeleteConfirmText(''); setDeleteError(null) } }}
        title="Delete client?"
        size="sm"
      >
        <Stack gap="sm">
          <Text size="sm">
            This removes <Text span fw={700}>{deleteTarget?.label}</Text> from the client registry. It is refused while
            the client still has leads. Type <Text span ff="monospace" fw={700}>{deleteTarget?.slug}</Text> to confirm.
          </Text>
          <TextInput
            value={deleteConfirmText}
            onChange={(e) => setDeleteConfirmText(e.currentTarget.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Type the client slug to confirm deletion"
          />
          {deleteError && <Text c="red" size="sm" role="alert">{deleteError}</Text>}
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => { setDeleteTarget(null); setDeleteConfirmText(''); setDeleteError(null) }} disabled={deleting}>Cancel</Button>
            <Button color="red" onClick={confirmDelete} loading={deleting} disabled={deleteConfirmText.trim().toLowerCase() !== deleteTarget?.slug}>Delete client</Button>
          </Group>
        </Stack>
      </AdminModal>
    </Box>
  )
}
