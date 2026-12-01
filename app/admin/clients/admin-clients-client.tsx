'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  Box, Title, Text, Button, Group, Stack, Paper, TextInput, Select, MultiSelect,
  TagsInput, Pill, Loader, Alert,
} from '@mantine/core'
import { CountBadge } from '@sovereignsquad/gds-core/client'
import { AdminDataTable, AdminFormStatus, AdminModal, AdminResourceEmptyState } from '@sovereignsquad/gds-admin/client'
import { IconPlus, IconAlertTriangle, IconPencil, IconTrash } from '@tabler/icons-react'
import { formatClientDate } from '@/lib/admin-client-input'
import { CURRENCY_CODE_OPTIONS } from '@/app/lib/brand-constants'
import { CUSTOMER_TYPE_OPTIONS, BUYER_ROLE_OPTIONS } from '@/app/lib/sales-settings'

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
}

export function AdminClientsClient() {
  const [brands, setBrands] = useState<BrandRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [persisted, setPersisted] = useState(true)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingSlug, setEditingSlug] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BrandRow | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')

  const [form, setForm] = useState(EMPTY_FORM)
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
    })
    setDialogOpen(true)
  }

  function closeDialog() {
    if (saving) return
    setDialogOpen(false)
    resetForm()
    setEditingSlug(null)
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
      setDeleteTarget(null)
      setDeleteConfirmText('')
      await loadBrands()
    } catch (err: any) {
      setDeleteError(err?.message || 'Failed to delete client')
    } finally {
      setDeleting(false)
    }
  }

  // Suggests the conventional `<slug>`/`<slug>sales` aliases as the admin
  // types a slug, same convention every existing brand already follows
  // (app/lib/brand.ts's FALLBACK_BRAND_CONFIG) — still freely editable, and
  // stops auto-updating the moment the admin touches the Aliases field
  // directly, so it never fights a deliberate edit.
  function updateSlug(value: string) {
    const slug = value.trim().toLowerCase()
    setForm((f) => ({
      ...f,
      slug: value,
      aliases: aliasesTouched ? f.aliases : (slug ? [slug, `${slug}sales`] : []),
    }))
  }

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
      }
      const res = editingSlug
        ? await fetch(`/api/admin/clients/${encodeURIComponent(editingSlug)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            // fromEmail '' clears it server-side
            body: JSON.stringify({ ...common, fromEmail: form.fromEmail.trim() }),
          })
        : await fetch('/api/admin/clients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...common, slug: form.slug.trim().toLowerCase() }),
          })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Failed to ${editingSlug ? 'update' : 'create'} client (${res.status})`)
      }
      setDialogOpen(false)
      setEditingSlug(null)
      resetForm()
      await loadBrands()
    } catch (err: any) {
      setSaveError(err?.message || `Failed to ${editingSlug ? 'update' : 'create'} client`)
    } finally {
      setSaving(false)
    }
  }

  const slugValid = /^[a-z][a-z0-9-]{1,31}$/.test(form.slug.trim().toLowerCase())
  const labelValid = form.label.trim().length > 0
  const canSave = (editingSlug ? true : slugValid) && labelValid

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        {/* Compact Application Header matching Contacts reference */}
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
          <Button leftSection={<IconPlus size={16} />} onClick={openCreate}>
            New client
          </Button>
        </Group>

        {!persisted && (
          <Alert icon={<IconAlertTriangle size={16} />} color="yellow" variant="light" title="Built-in client list">
            No clients are stored in the registry yet, so the built-in list is shown read-only. Creating the first
            client stores it as the registry, and the built-in list is then no longer used — create every client you
            need to keep before relying on it.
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
          <AdminDataTable<BrandRow>
            rows={brands}
            caption="Configured clients"
            columns={[
              {
                key: 'label',
                header: 'Client',
                rowHeader: true,
                width: 240,
                accessor: (row) => (
                  <Stack gap={0}>
                    <Text fw={600} size="sm">{row.label}</Text>
                    <Text size="xs" c="dimmed">{row.slug}</Text>
                  </Stack>
                ),
              },
              { key: 'currency', header: 'Currency', width: 120, accessor: (row) => row.currency },
              {
                key: 'forecastModel',
                header: 'Forecast model',
                width: 160,
                accessor: (row) => (row.forecastModel === 'dealSizeBand' ? 'Standard' : 'Custom'),
              },
              { key: 'dbCollection', header: 'Collection', width: 200, accessor: (row) => row.dbCollection },
              { key: 'createdAt', header: 'Created', width: 140, accessor: (row) => formatClientDate(row.createdAt) },
              {
                key: 'actions',
                header: 'Actions',
                width: 180,
                align: 'end',
                accessor: (row) => (
                  <Group gap="xs" justify="flex-end" wrap="nowrap">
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
            <Group grow align="flex-start">
              <TextInput
                label="Slug"
                description={editingSlug ? 'Fixed after creation — it names the client\'s lead collection' : 'Lowercase letters, numbers, hyphens only — used in URLs and the database'}
                value={form.slug}
                onChange={(e) => updateSlug(e.currentTarget.value)}
                placeholder="rmbd"
                disabled={!!editingSlug}
                error={!editingSlug && form.slug.trim() && !slugValid ? 'Start with a letter; 2–32 lowercase letters, numbers or hyphens' : undefined}
              />
              <TextInput
                label="Display name"
                value={form.label}
                onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, label: v })) }}
                placeholder="RMBD"
              />
            </Group>

            <Select
              label="Reporting currency"
              data={CURRENCY_CODE_OPTIONS}
              value={form.currency}
              onChange={(v) => setForm((f) => ({ ...f, currency: v || 'USD' }))}
            />

            <TagsInput
              label="Aliases"
              description="Alternate slugs this brand is also reachable under (e.g. a legacy SSO org name)"
              value={form.aliases}
              onChange={(value) => { setAliasesTouched(true); setForm((f) => ({ ...f, aliases: value })) }}
              clearable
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
              placeholder={form.slug || 'brandname'}
              clearable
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
            />
            {form.forecastModel === 'custom' && (
              <Alert icon={<IconAlertTriangle size={16} />} color="yellow" variant="light">
                This brand&apos;s Forecast page will show no data until a developer implements a matching custom
                model in <Text span ff="monospace" size="sm">app/lib/forecast.ts</Text> — &quot;Custom&quot; only
                flags the need, it doesn&apos;t build one.
              </Alert>
            )}

            <Group grow align="flex-start">
              <MultiSelect
                label="Additional customer types (optional)"
                description="Beyond the universal set every brand already gets"
                data={CUSTOMER_TYPE_OPTIONS}
                value={form.customerTypes}
                onChange={(value) => setForm((f) => ({ ...f, customerTypes: value }))}
                clearable
              />
              <MultiSelect
                label="Additional buyer roles (optional)"
                description="Beyond the universal set every brand already gets"
                data={BUYER_ROLE_OPTIONS}
                value={form.buyerRoles}
                onChange={(value) => setForm((f) => ({ ...f, buyerRoles: value }))}
                clearable
              />
            </Group>

            <TextInput
              label="Outreach from-address (optional)"
              description="Leave blank to use the default domain-based address"
              value={form.fromEmail}
              onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, fromEmail: v })) }}
              placeholder="Sales <sales@rmbd.example.com>"
            />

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
                {editingSlug ? 'Enter a display name to save.' : 'Enter a valid slug and a display name to enable Create client.'}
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
            aria-label="Type the client slug to confirm deletion"
          />
          {deleteError && <Text c="red" size="sm" role="alert">{deleteError}</Text>}
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => { setDeleteTarget(null); setDeleteConfirmText(''); setDeleteError(null) }} disabled={deleting}>Cancel</Button>
            <Button color="red" onClick={confirmDelete} loading={deleting} disabled={deleteConfirmText.trim() !== deleteTarget?.slug}>Delete client</Button>
          </Group>
        </Stack>
      </AdminModal>
    </Box>
  )
}
