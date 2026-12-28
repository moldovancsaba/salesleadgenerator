'use client'

import { useCallback, useEffect, useState } from 'react'
import { Box, Title, Text, Stack, Group, Button, Select, Switch, TagsInput, Paper, ActionIcon } from '@mantine/core'
import { CountBadge } from '@sovereignsquad/gds-core/client'
import { AdminDataTable, AdminFormStatus, AdminResourceEmptyState } from '@sovereignsquad/gds-admin/client'
import { IconTrash, IconDeviceFloppy } from '@tabler/icons-react'

type HubMember = { brand: string; sendLeads: boolean; receiveLeads: boolean; sharePeople: boolean }
type Hub = {
  slug: string
  name: string
  industry: string
  homeBrand: string
  members: HubMember[]
  sharedTerms: string[]
  updatedAt?: string
  updatedBy?: string
}
type ClientOption = { slug: string; label: string }

const SWITCHES: { key: keyof Omit<HubMember, 'brand'>; label: string }[] = [
  { key: 'sendLeads', label: 'Sends leads' },
  { key: 'receiveLeads', label: 'Receives leads' },
  { key: 'sharePeople', label: 'Shares people' },
]

// Industry hubs (issue #408, docs/HUBS.md). Each hub is edited as a draft and
// saved as a whole; nothing changes until Save succeeds.
export function AdminHubsClient() {
  const [hubs, setHubs] = useState<Hub[]>([])
  const [clients, setClients] = useState<ClientOption[]>([])
  const [persisted, setPersisted] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [savedSlug, setSavedSlug] = useState<string | null>(null)
  const [savingSlug, setSavingSlug] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/hubs')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Failed to load hubs (${res.status})`)
      setHubs(data.hubs || [])
      setClients(data.clients || [])
      setPersisted(Boolean(data.persisted))
    } catch (err: any) {
      setError(err?.message || 'Failed to load hubs')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const label = (slug: string) => clients.find((c) => c.slug === slug)?.label || slug

  function update(slug: string, change: (hub: Hub) => Hub) {
    setSavedSlug(null)
    setHubs((prev) => prev.map((h) => (h.slug === slug ? change(h) : h)))
  }

  async function save(hub: Hub) {
    setSavingSlug(hub.slug)
    setError(null)
    try {
      const res = await fetch('/api/admin/hubs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hub),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Failed to save hub (${res.status})`)
      setHubs(data.hubs || [])
      setPersisted(Boolean(data.persisted))
      setSavedSlug(hub.slug)
    } catch (err: any) {
      setError(err?.message || 'Failed to save hub')
    } finally {
      setSavingSlug(null)
    }
  }

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        <div>
          <Group gap="xs" align="center">
            <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Admin — Hubs</Title>
            <CountBadge value={hubs.length} size="md" srLabel="Hubs count" />
          </Group>
          <Text size="xs" c="dimmed" mt={2}>
            Clients in one hub share do-not-contact entries, industry words and one id per organisation. Clients with
            Shares people on give their people to the hub and get the hub&apos;s people for the same organisations, every
            hour; the home client always shares. Consents, stages, notes and deals are never shared.
          </Text>
        </div>

        {!persisted && !loading && (
          <AdminFormStatus
            state="readonly"
            title="Built-in hub in use"
            description="Nothing is saved yet. The first Save stores it, and it is edited here from then on."
          />
        )}
        {error && <AdminFormStatus state="error" title="Something went wrong" description={error} />}

        {loading ? (
          <AdminFormStatus state="loading" title="Loading hubs" />
        ) : hubs.length === 0 ? (
          <AdminResourceEmptyState title="No hubs" description="No hub is configured." />
        ) : (
          hubs.map((hub) => {
            const inHub = new Set([hub.homeBrand, ...hub.members.map((m) => m.brand)])
            const addable = clients.filter((c) => !inHub.has(c.slug)).map((c) => ({ value: c.slug, label: c.label }))
            return (
              <Paper key={hub.slug} withBorder p="md">
                <Stack gap="sm">
                  <Group justify="space-between" align="flex-end" wrap="wrap">
                    <div>
                      <Text fw={700}>{hub.name}</Text>
                      <Text size="xs" c="dimmed">
                        Industry: {hub.industry}
                        {hub.updatedBy ? ` · last saved by ${hub.updatedBy}` : ''}
                      </Text>
                    </div>
                    <Select
                      label="Home client"
                      size="xs"
                      data={clients.map((c) => ({ value: c.slug, label: c.label }))}
                      value={hub.homeBrand}
                      onChange={(v) => v && update(hub.slug, (h) => ({ ...h, homeBrand: v, members: h.members.filter((m) => m.brand !== v) }))}
                      style={{ width: 240 }}
                    />
                  </Group>

                  <AdminDataTable<HubMember>
                    rows={hub.members}
                    getRowKey={(row) => row.brand}
                    caption={`Members of ${hub.name}`}
                    columns={[
                      { key: 'brand', header: 'Client', rowHeader: true, width: 200, accessor: (row) => <Text fw={600} size="sm">{label(row.brand)}</Text> },
                      ...SWITCHES.map((s) => ({
                        key: s.key,
                        header: s.label,
                        width: 140,
                        accessor: (row: HubMember) => (
                          <Switch
                            checked={row[s.key]}
                            onChange={(e) => {
                              const checked = e.currentTarget.checked
                              update(hub.slug, (h) => ({
                                ...h,
                                members: h.members.map((m) => (m.brand === row.brand ? { ...m, [s.key]: checked } : m)),
                              }))
                            }}
                            aria-label={`${label(row.brand)}: ${s.label}`}
                          />
                        ),
                      })),
                      {
                        key: 'remove',
                        header: '',
                        width: 60,
                        accessor: (row) => (
                          <ActionIcon
                            variant="subtle"
                            color="red"
                            onClick={() => update(hub.slug, (h) => ({ ...h, members: h.members.filter((m) => m.brand !== row.brand) }))}
                            aria-label={`Remove ${label(row.brand)} from ${hub.name}`}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        ),
                      },
                    ]}
                  />

                  <Select
                    label="Add a member"
                    size="xs"
                    placeholder="Choose a client"
                    data={addable}
                    value={null}
                    onChange={(v) => v && update(hub.slug, (h) => ({
                      ...h,
                      members: [...h.members, { brand: v, sendLeads: true, receiveLeads: true, sharePeople: true }],
                    }))}
                    disabled={addable.length === 0}
                    style={{ maxWidth: 320 }}
                  />

                  <TagsInput
                    label="Shared industry words"
                    description="Words every member may use in its own lead text. Brand names stay protected."
                    value={hub.sharedTerms}
                    onChange={(v) => update(hub.slug, (h) => ({ ...h, sharedTerms: v }))}
                    clearable
                  />

                  <Group gap="sm">
                    <Button leftSection={<IconDeviceFloppy size={14} />} onClick={() => save(hub)} loading={savingSlug === hub.slug}>
                      Save
                    </Button>
                    {savedSlug === hub.slug && <Text size="sm" c="dimmed">Saved.</Text>}
                  </Group>
                </Stack>
              </Paper>
            )
          })
        )}
      </Stack>
    </Box>
  )
}
