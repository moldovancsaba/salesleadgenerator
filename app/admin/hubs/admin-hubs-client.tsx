'use client'

import { useCallback, useEffect, useState } from 'react'
import { Box, Title, Text, Stack, Group, Button, Select, MultiSelect, Switch, TagsInput, Paper, ActionIcon, Badge, List } from '@mantine/core'
import { CountBadge } from '@sovereignsquad/gds-core/client'
import { AdminDataTable, AdminFormStatus, AdminResourceEmptyState } from '@sovereignsquad/gds-admin/client'
import { IconTrash, IconDeviceFloppy, IconPlugConnected, IconPlugConnectedX } from '@tabler/icons-react'
import { SPORT_CODES } from '@/lib/lead-taxonomy'
import { RACKET_SPORTS } from '@/lib/hubs'

type HubMember = { brand: string; sendLeads: boolean; receiveLeads: boolean; sharePeople: boolean; getPeople: boolean; giveLeads: boolean; getLeadSports: string[] }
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
type ClientOption = { slug: string; label: string; hubExcluded?: boolean }
type Pauses = { people: boolean; venues: boolean; reason: string }
type SiteStatus = {
  site: string
  name: string
  state: 'connected' | 'not_working' | 'not_connected'
  uses: string[]
  connectedBy: string | null
  connectedAt: string | null
  lastUse: { at: string; ok: boolean; error: string | null } | null
  needsAllow: boolean
  environmentKey: boolean
}
// One row per client of the hub: the home client first, then the members (issue #416).
type ShareRow = { brand: string; home: boolean; member: HubMember | null }

const RACKET_LAND = 'racket-land'
const NO_SPORT = new Set(['unknown', 'not-applicable'])
const SPORT_OPTIONS = [...new Set([...SPORT_CODES.filter((s) => !NO_SPORT.has(s)), ...RACKET_SPORTS])]
  .sort()
  .map((s) => ({ value: s, label: s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, ' ') }))

// What ?connection= says after Connect or the way back from the site's Allow page (issue #415).
const CONNECTION_OUTCOMES: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Connected. The next hourly run uses the new key.' },
  cancelled: { ok: false, text: 'Not connected: Allow was not clicked on the site.' },
  expired: { ok: false, text: 'Not connected: the request was too old or already used. Click Connect again.' },
  other_admin: { ok: false, text: 'Not connected: the same admin must click Connect and Allow.' },
  refused: { ok: false, text: 'Not connected: the site refused the request. Click Connect again.' },
  unreachable: { ok: false, text: 'Not connected: the site could not be reached. Try again in a few minutes.' },
  no_encryption: { ok: false, text: 'Not connected: this app has no encryption key set, so it cannot keep a key safely.' },
  no_database: { ok: false, text: 'Not connected: the database is not reachable.' },
  unknown_site: { ok: false, text: 'Not connected: unknown site.' },
}

const STATE_BADGE: Record<SiteStatus['state'], { label: string; color: string }> = {
  connected: { label: 'Connected', color: 'green' },
  not_working: { label: 'Not working', color: 'red' },
  not_connected: { label: 'Not connected', color: 'gray' },
}

function when(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString()
}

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
  const [pauses, setPauses] = useState<Pauses>({ people: false, venues: false, reason: '' })
  const [sites, setSites] = useState<SiteStatus[]>([])
  const [canConnect, setCanConnect] = useState(true)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState<string | null>(null)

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
      if (data.pauses) setPauses(data.pauses)
      const sitesRes = await fetch('/api/admin/site-connections')
      const sitesData = await sitesRes.json().catch(() => ({}))
      if (sitesRes.ok) {
        setSites(sitesData.sites || [])
        setCanConnect(sitesData.canConnect !== false)
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load hubs')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('connection')
    if (value) setOutcome(value)
  }, [])

  async function disconnectSite(site: SiteStatus) {
    if (!window.confirm(`Disconnect ${site.name}? The hourly sync stops until you connect again.`)) return
    setDisconnecting(site.site)
    setError(null)
    try {
      const res = await fetch(`/api/admin/site-connections/${encodeURIComponent(site.site)}/disconnect`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `Failed to disconnect (${res.status})`)
      setSites(data.sites || [])
      setOutcome(data.revokedAtSite ? null : 'disconnected_here_only')
    } catch (err: any) {
      setError(err?.message || 'Failed to disconnect')
    } finally {
      setDisconnecting(null)
    }
  }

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
      if (data.pauses) setPauses(data.pauses)
      setSavedSlug(hub.slug)
    } catch (err: any) {
      setError(err?.message || 'Failed to save hub')
    } finally {
      setSavingSlug(null)
    }
  }

  const setMember = <K extends keyof Omit<HubMember, 'brand'>>(hubSlug: string, brand: string, key: K, value: HubMember[K]) =>
    update(hubSlug, (h) => ({ ...h, members: h.members.map((m) => (m.brand === brand ? { ...m, [key]: value } : m)) }))

  const always = (text = 'Always') => <Text size="sm" c="dimmed">{text}</Text>
  const note = outcome === 'disconnected_here_only'
    ? { ok: false, text: 'Disconnected here. The site could not be told; its key stops working when the site is reached or you connect again.' }
    : outcome ? CONNECTION_OUTCOMES[outcome] ?? null : null

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        <div>
          <Group gap="xs" align="center">
            <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Admin — Hubs</Title>
            <CountBadge value={hubs.length} size="md" srLabel="Hubs count" />
          </Group>
          <Text size="xs" c="dimmed" mt={2}>
            A hub joins clients of one industry. The table says what each client shares. Talks, stages, notes, deals and
            consents are never shared.
          </Text>
          {clients.some((c) => c.hubExcluded) && (
            <Text size="xs" c="dimmed" mt={2}>
              Excluded from hubs by their own client setting, so they cannot be added as a home or member client:{' '}
              {clients.filter((c) => c.hubExcluded).map((c) => c.label).join(', ')}.
            </Text>
          )}
        </div>

        {note && <AdminFormStatus state={note.ok ? 'success' : 'error'} title={note.ok ? 'Connection' : 'Connection not made'} description={note.text} />}

        <Paper withBorder p="md">
          <Stack gap="sm">
            <div>
              <Text fw={700}>Connected sites</Text>
              <Text size="xs" c="dimmed">
                A site connected here gets its own key, kept in this app&apos;s database, encrypted. You click Connect, then
                Allow on the site&apos;s admin. Nobody copies a key.
              </Text>
            </div>
            {sites.map((site) => {
              const badge = STATE_BADGE[site.state]
              const connected = site.state !== 'not_connected'
              return (
                <Paper key={site.site} withBorder p="sm" radius="sm">
                  <Stack gap={6}>
                    <Group justify="space-between" wrap="wrap" gap="xs">
                      <Group gap="xs">
                        <Text fw={600}>{site.name}</Text>
                        <Badge color={badge.color} variant="light">{badge.label}</Badge>
                      </Group>
                      <Group gap="xs">
                        {canConnect ? (
                          <Button
                            component="a"
                            href={`/api/admin/site-connections/${encodeURIComponent(site.site)}/connect`}
                            size="xs"
                            leftSection={<IconPlugConnected size={14} />}
                            variant={connected ? 'default' : 'filled'}
                          >
                            {connected ? 'Connect again' : `Connect ${site.name}`}
                          </Button>
                        ) : (
                          <Text size="xs" c="dimmed">Connect needs this app&apos;s encryption key, which is not set.</Text>
                        )}
                        {connected && (
                          <Button
                            size="xs"
                            color="red"
                            variant="subtle"
                            leftSection={<IconPlugConnectedX size={14} />}
                            loading={disconnecting === site.site}
                            onClick={() => disconnectSite(site)}
                          >
                            Disconnect
                          </Button>
                        )}
                      </Group>
                    </Group>
                    <List size="xs" spacing={2}>
                      {site.uses.map((u) => <List.Item key={u}>{u}</List.Item>)}
                    </List>
                    {connected && (
                      <Text size="xs" c="dimmed">
                        Connected by {site.connectedBy || 'unknown'}{site.connectedAt ? ` on ${when(site.connectedAt)}` : ''}.
                        {site.lastUse ? ` Last run ${when(site.lastUse.at)}: ${site.lastUse.ok ? 'accepted' : `refused (${site.lastUse.error || 'no reason given'})`}.` : ' Not used yet.'}
                      </Text>
                    )}
                    {site.state === 'not_working' && (
                      <Text size="xs" c="red">The site no longer accepts the key. Click Connect again.</Text>
                    )}
                    {connected && site.needsAllow && (
                      <Text size="xs" c="orange.8">
                        One more permission is needed for the last line above. Click Connect again, then Allow. Everything else keeps working until then.
                      </Text>
                    )}
                    {!connected && site.environmentKey && (
                      <Text size="xs" c="dimmed">Until you connect, the jobs use the old key from the server settings.</Text>
                    )}
                    {connected && site.environmentKey && (
                      <Text size="xs" c="dimmed">The old key in the server settings is no longer used and can be removed.</Text>
                    )}
                  </Stack>
                </Paper>
              )
            })}
          </Stack>
        </Paper>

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
            const addable = clients.filter((c) => !c.hubExcluded && !inHub.has(c.slug)).map((c) => ({ value: c.slug, label: c.label }))
            const rows: ShareRow[] = [
              { brand: hub.homeBrand, home: true, member: null },
              ...hub.members.map((m) => ({ brand: m.brand, home: false, member: m })),
            ]
            const hasRacketLand = inHub.has(RACKET_LAND)
            const paused = [pauses.people ? 'people sharing' : '', hasRacketLand && pauses.venues ? 'new venues for racket.land' : ''].filter(Boolean)
            const toggle = (row: ShareRow, key: Exclude<keyof HubMember, 'brand' | 'getLeadSports'>, text: string) => (
              <Switch
                checked={Boolean(row.member?.[key])}
                onChange={(e) => setMember(hub.slug, row.brand, key, e.currentTarget.checked)}
                aria-label={`${label(row.brand)}: ${text}`}
              />
            )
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
                      data={clients.filter((c) => !c.hubExcluded || c.slug === hub.homeBrand).map((c) => ({ value: c.slug, label: c.label }))}
                      value={hub.homeBrand}
                      onChange={(v) => v && update(hub.slug, (h) => ({ ...h, homeBrand: v, members: h.members.filter((m) => m.brand !== v) }))}
                      style={{ width: 240 }}
                    />
                  </Group>

                  {paused.length > 0 && (
                    <Text size="sm" c="dimmed">
                      Paused: {paused.join(' and ')}, {pauses.reason}
                    </Text>
                  )}

                  <AdminDataTable<ShareRow>
                    rows={rows}
                    getRowKey={(row) => row.brand}
                    caption={`What each client of ${hub.name} shares`}
                    columns={[
                      {
                        key: 'brand', header: 'Client', rowHeader: true, width: 180,
                        accessor: (row) => (
                          <div>
                            <Text fw={600} size="sm">{label(row.brand)}</Text>
                            {row.home && <Text size="xs" c="dimmed">Home of the hub</Text>}
                          </div>
                        ),
                      },
                      {
                        key: 'givesLeads', header: 'Gives leads', width: 110,
                        accessor: (row) => (row.home ? always() : toggle(row, 'giveLeads', `gives leads to ${label(hub.homeBrand)}`)),
                      },
                      {
                        key: 'getsLeads', header: 'Gets leads for', width: 240,
                        accessor: (row) => (row.home ? always('All sports, from every client') : (
                          <MultiSelect
                            size="xs"
                            data={SPORT_OPTIONS}
                            value={row.member?.getLeadSports ?? []}
                            onChange={(v) => setMember(hub.slug, row.brand, 'getLeadSports', v)}
                            placeholder={row.member?.getLeadSports?.length ? undefined : 'No leads'}
                            searchable
                            clearable
                            aria-label={`${label(row.brand)}: sports it gets leads for`}
                          />
                        )),
                      },
                      {
                        key: 'givesPeople', header: pauses.people ? 'Gives people (paused)' : 'Gives people', width: 130,
                        accessor: (row) => (row.home ? always() : toggle(row, 'sharePeople', 'gives people')),
                      },
                      {
                        key: 'getsPeople', header: pauses.people ? 'Gets people (paused)' : 'Gets people', width: 130,
                        accessor: (row) => (row.home ? always() : toggle(row, 'getPeople', 'gets people')),
                      },
                      ...(hasRacketLand ? [{
                        key: 'venues', header: pauses.venues ? 'Venues to racket.land (paused)' : 'Venues to racket.land', width: 140,
                        accessor: (row: ShareRow) => (row.brand === RACKET_LAND
                          ? <Stack gap={2}>{toggle(row, 'receiveLeads', 'takes new venues')}<Text size="xs" c="dimmed">takes them</Text></Stack>
                          : row.home
                            ? always()
                            : toggle(row, 'sendLeads', 'offers its clubs to racket.land')),
                      }] : []),
                      {
                        key: 'doNotContact', header: 'Do-not-contact list', width: 120,
                        accessor: () => always(),
                      },
                      {
                        key: 'remove',
                        header: '',
                        width: 60,
                        accessor: (row) => (row.home ? null : (
                          <ActionIcon
                            variant="subtle"
                            color="red"
                            onClick={() => update(hub.slug, (h) => ({ ...h, members: h.members.filter((m) => m.brand !== row.brand) }))}
                            aria-label={`Remove ${label(row.brand)} from ${hub.name}`}
                          >
                            <IconTrash size={16} />
                          </ActionIcon>
                        )),
                      },
                    ]}
                  />
                  <Text size="xs" c="dimmed">
                    Gives leads: each club becomes a lead of {label(hub.homeBrand)}, with its name, website, address, phone
                    and sport. Gets leads for: clubs of these sports found by the others become its leads.
                    {' '}Gives people: its contacts go to the hub. Gets people: it receives the hub&apos;s contacts for the same
                    clubs, marked as shared by a hub member.{hasRacketLand ? ' Venues to racket.land: clubs racket.land does not list yet are offered to it as cards for its checks.' : ''}
                    {' '}Do-not-contact list: a person who said stop to one client is never contacted by another.
                  </Text>

                  <Select
                    label="Add a client"
                    size="xs"
                    placeholder="Choose a client"
                    data={addable}
                    value={null}
                    onChange={(v) => v && update(hub.slug, (h) => ({
                      ...h,
                      members: [...h.members, { brand: v, sendLeads: true, receiveLeads: true, sharePeople: true, getPeople: true, giveLeads: true, getLeadSports: [] }],
                    }))}
                    disabled={addable.length === 0}
                    style={{ maxWidth: 320 }}
                  />

                  <TagsInput
                    label="Shared industry words"
                    description="Words every client of the hub may use in its own lead text. Brand names stay protected."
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
