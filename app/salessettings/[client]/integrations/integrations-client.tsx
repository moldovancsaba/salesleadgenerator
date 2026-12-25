'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { Box, Title, Text, Stack, Group, Button, TextInput, Alert, Badge, Select } from '@mantine/core'
import { IconCheck, IconAlertCircle, IconSettings } from '@tabler/icons-react'
import { AdminDataTable, AdminFormStatus, AdminModal } from '@sovereignsquad/gds-admin/client'
import { StatusBadge, CountBadge } from '@sovereignsquad/gds-core/client'
import {
  ALL_PROVIDERS,
  isOAuthProvider,
  PROVIDER_LABELS,
  formatOAuthCallbackErrorMessage,
  type IntegrationProvider,
  type MicrosoftOAuthPublicStatus,
} from '@/lib/integration-connections'
import { MicrosoftOAuthConfigModal } from '@/app/components/MicrosoftOAuthConfigModal'
import { AvailabilitySettings } from './availability-settings'

type ConnectionRow = {
  id: string
  provider: IntegrationProvider
  authMethod: 'oauth2' | 'api_key'
  providerAccountLabel?: string
  status: 'active' | 'expired' | 'revoked' | 'error'
  lastVerifiedAt?: string
  lastSyncError?: string
}

type IntegrationsClientProps = { brand: string; label: string }

function relativeTime(iso: string | undefined): string {
  if (!iso) return 'Never'
  const diffMs = Date.now() - new Date(iso).getTime()
  const hours = Math.floor(diffMs / 3_600_000)
  if (hours < 1) return 'Less than an hour ago'
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

// Issue #217 — one settings surface, consistent Connect/Reconnect/
// Disconnect/Test affordances across every provider (§13). Ships as a
// sub-page of the existing per-brand Sales Settings surface rather than a
// tab inside sales-settings-client.tsx's own 600+-line single form, which
// has no existing tab structure to extend.
export function IntegrationsClient({ brand, label }: IntegrationsClientProps) {
  const searchParams = useSearchParams()
  const router = useRouter()
  const [tenantId, setTenantId] = useState('default')
  const [connections, setConnections] = useState<ConnectionRow[]>([])
  const [configured, setConfigured] = useState<{ google: boolean; microsoft: boolean; encryption: boolean } | null>(null)
  const [microsoftOAuth, setMicrosoftOAuth] = useState<MicrosoftOAuthPublicStatus | null>(null)
  const [msConfigModalOpened, setMsConfigModalOpened] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<Record<string, string>>({})

  const [connectModalProvider, setConnectModalProvider] = useState<IntegrationProvider | null>(null)
  const [apiKeyValue, setApiKeyValue] = useState('')
  const [waVendor, setWaVendor] = useState<'meta_cloud' | 'twilio'>('meta_cloud')
  const [waAccessToken, setWaAccessToken] = useState('')
  const [waPhoneNumberId, setWaPhoneNumberId] = useState('')
  const [waAppSecret, setWaAppSecret] = useState('')
  const [waVerifyToken, setWaVerifyToken] = useState('')
  const [waAccountSid, setWaAccountSid] = useState('')
  const [waAuthToken, setWaAuthToken] = useState('')
  const [waFromNumber, setWaFromNumber] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)

  const [disconnectTarget, setDisconnectTarget] = useState<ConnectionRow | null>(null)
  const [syncingPipedrive, setSyncingPipedrive] = useState(false)

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('tenantId')) setTenantId(params.get('tenantId') || 'default')
    } catch {}
  }, [])

  const loadConnections = useCallback(async (forTenantId: string) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/integrations/connections?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(forTenantId)}`)
      if (!res.ok) throw new Error('Failed to load integration connections')
      const data = await res.json()
      setConnections(data.connections || [])
      if (data.configured) setConfigured(data.configured)
      if (data.microsoftOAuth) setMicrosoftOAuth(data.microsoftOAuth)
    } catch (err: any) {
      setError(err?.message || 'Failed to load integration connections')
    } finally {
      setLoading(false)
    }
  }, [brand])

  useEffect(() => { loadConnections(tenantId) }, [tenantId, loadConnections])

  // Surfaces the OAuth callback route's own redirect outcome (?connected=/
  // ?connect_error=), then strips the query params so a page refresh
  // doesn't re-show a stale banner.
  useEffect(() => {
    const connected = searchParams.get('connected')
    const connectErrorParam = searchParams.get('connect_error')
    const connectProviderParam = searchParams.get('connect_provider')
    if (connected) {
      setBanner({ type: 'success', message: `Connected to ${PROVIDER_LABELS[connected as IntegrationProvider] || connected}.` })
      router.replace(`/salessettings/${brand}/integrations`)
    } else if (connectErrorParam) {
      setBanner({
        type: 'error',
        message: formatOAuthCallbackErrorMessage(connectErrorParam, connectProviderParam),
      })
      router.replace(`/salessettings/${brand}/integrations`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  function openConnect(provider: IntegrationProvider) {
    if (isOAuthProvider(provider)) {
      // A real browser navigation, not a Next.js client-side route
      // transition — this route returns an HTTP redirect to Google's own
      // consent screen, outside this app's routing entirely. Same pattern
      // already established by AuthProvider.tsx's own SSO login redirect.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = `/api/integrations/${provider}/connect?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`
      return
    }
    setApiKeyValue('')
    setWaAccessToken('')
    setWaPhoneNumberId('')
    setWaAppSecret('')
    setWaVerifyToken('')
    setWaAccountSid('')
    setWaAuthToken('')
    setWaFromNumber('')
    setConnectError(null)
    setConnectModalProvider(provider)
  }

  async function submitApiKeyConnect() {
    if (!connectModalProvider) return
    setConnecting(true)
    setConnectError(null)
    try {
      const isWhatsApp = connectModalProvider === 'whatsapp_business'
      const endpoint = isWhatsApp
        ? '/api/integrations/whatsapp/config'
        : `/api/integrations/${connectModalProvider}/connect`
      const payload = isWhatsApp
        ? waVendor === 'meta_cloud'
          ? {
              brand,
              tenantId,
              vendor: 'meta_cloud',
              accessToken: waAccessToken.trim(),
              phoneNumberId: waPhoneNumberId.trim(),
              appSecret: waAppSecret.trim() || undefined,
              webhookVerifyToken: waVerifyToken.trim() || undefined,
            }
          : {
              brand,
              tenantId,
              vendor: 'twilio',
              accountSid: waAccountSid.trim(),
              authToken: waAuthToken.trim(),
              fromNumber: waFromNumber.trim(),
            }
        : { brand, tenantId, apiKey: apiKeyValue.trim() }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Could not verify this key against the provider')
      }
      const connectedProvider = connectModalProvider
      setConnectModalProvider(null)
      setBanner({ type: 'success', message: `Connected to ${PROVIDER_LABELS[connectedProvider]}.` })
      await loadConnections(tenantId)
    } catch (err: any) {
      setConnectError(err?.message || 'Could not verify this key against the provider')
    } finally {
      setConnecting(false)
    }
  }

  async function confirmDisconnect() {
    if (!disconnectTarget) return
    try {
      const res = await fetch(`/api/integrations/connections/${disconnectTarget.id}/disconnect`, { method: 'POST' })
      if (!res.ok) throw new Error('Failed to disconnect')
      setDisconnectTarget(null)
      await loadConnections(tenantId)
    } catch (err: any) {
      setError(err?.message || 'Failed to disconnect')
    }
  }

  async function runTest(row: ConnectionRow) {
    setTestingId(row.id)
    try {
      const res = await fetch(`/api/integrations/connections/${row.id}/test`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      setTestResult((prev) => ({
        ...prev,
        [row.id]: data.status === 'active' ? 'Connection verified.' : `Verification failed: ${data.lastSyncError || 'unknown error'}`,
      }))
      await loadConnections(tenantId)
    } catch {
      setTestResult((prev) => ({ ...prev, [row.id]: 'Verification failed: could not reach the server.' }))
    } finally {
      setTestingId(null)
    }
  }

  const rows = ALL_PROVIDERS.map((provider) => ({
    provider,
    label: PROVIDER_LABELS[provider],
    connection: connections.find((c) => c.provider === provider),
  }))

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        {/* Compact Application Header matching Contacts reference */}
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>{label} — Integrations</Title>
              <CountBadge
                value={connections.filter((c) => c.status === 'active').length}
                size="md"
                srLabel="Connected integrations"
              />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Connect this brand to Google Calendar, Gmail, Google Contacts, Microsoft Outlook, Calendly, Apollo.io, and Pipedrive CRM.
            </Text>
          </div>
        </Group>

        {banner && (
          <AdminFormStatus
            state={banner.type}
            title={banner.type === 'success' ? 'Success' : 'Something went wrong'}
            description={banner.message}
          />
        )}
        {error && <AdminFormStatus state="error" title="Something went wrong" description={error} />}

        {loading ? (
          <Group justify="center" py="xl"><Text c="dimmed" size="sm">Loading…</Text></Group>
        ) : (
          <AdminDataTable<{ provider: IntegrationProvider; label: string; connection?: ConnectionRow } & Record<string, unknown>>
            rows={rows}
            caption={`Integrations for ${label}`}
            columns={[
              { key: 'provider', header: 'Provider', rowHeader: true, width: 200, accessor: (row) => row.label },
              {
                key: 'account',
                header: 'Connected as',
                width: 240,
                accessor: (row) => row.connection && row.connection.status !== 'revoked'
                  ? (row.connection.providerAccountLabel || '(connected)')
                  : 'Not connected',
              },
              {
                key: 'status',
                header: 'Status & Health',
                width: 170,
                accessor: (row) => {
                  const connection = row.connection
                  if (!connection) return <Text size="sm" c="dimmed">Not configured</Text>
                  if (connection.status === 'active') {
                    return (
                      <Group gap={6} align="center">
                        <StatusBadge status="success">Active</StatusBadge>
                        <Badge size="xs" variant="dot" color="teal">Live</Badge>
                      </Group>
                    )
                  }
                  if (connection.status === 'revoked') return <StatusBadge status="neutral">Revoked</StatusBadge>
                  return <StatusBadge status="danger">{connection.status === 'expired' ? 'Expired' : 'Error'}</StatusBadge>
                },
              },
              {
                key: 'lastVerified',
                header: 'Last verified',
                width: 160,
                accessor: (row) => relativeTime(row.connection?.lastVerifiedAt),
              },
              {
                key: 'actions',
                header: '',
                width: 260,
                align: 'end',
                accessor: (row) => {
                  const connection = row.connection
                  const missingProviderEnv =
                    (row.provider === 'outlook' && configured?.microsoft === false) ||
                    ((row.provider === 'gmail' || row.provider === 'google_calendar' || row.provider === 'google_contacts') &&
                      configured?.google === false)
                  const canManageMsOAuth =
                    row.provider === 'outlook' &&
                    Boolean(microsoftOAuth?.canManageBrand || microsoftOAuth?.canManagePlatform) &&
                    configured?.encryption !== false

                  return (
                    <Group gap="xs" justify="flex-end" wrap="nowrap">
                      {canManageMsOAuth && (
                        <Button
                          size="xs"
                          variant={missingProviderEnv ? 'filled' : 'subtle'}
                          leftSection={<IconSettings size={13} />}
                          onClick={() => setMsConfigModalOpened(true)}
                        >
                          {missingProviderEnv ? 'Configure OAuth' : 'OAuth App'}
                        </Button>
                      )}
                      {(!missingProviderEnv || !canManageMsOAuth) && (
                        <Button
                          size="xs"
                          variant="light"
                          disabled={missingProviderEnv || configured?.encryption === false}
                          title={
                            missingProviderEnv
                              ? row.provider === 'outlook'
                                ? 'Ask a workspace administrator to configure Microsoft OAuth'
                                : 'Server setup required (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET)'
                              : undefined
                          }
                          onClick={() => openConnect(row.provider)}
                        >
                          {missingProviderEnv ? 'Setup required' : connection ? 'Reconnect' : 'Connect'}
                        </Button>
                      )}
                      {connection && connection.status !== 'revoked' && (
                        <>
                          <Button size="xs" variant="light" loading={testingId === connection.id} onClick={() => runTest(connection)}>Test</Button>
                          <Button size="xs" variant="light" color="red" onClick={() => setDisconnectTarget(connection)}>Disconnect</Button>
                        </>
                      )}
                    </Group>
                  )
                },
              },
            ]}
            getRowKey={(row) => row.provider}
            empty={<Text c="dimmed" size="sm">No providers.</Text>}
          />
        )}

        {Object.entries(testResult).map(([id, message]) => {
          const isSuccess = message.includes('verified');
          return (
            <Alert
              key={id}
              icon={isSuccess ? <IconCheck size={16} /> : <IconAlertCircle size={16} />}
              title={isSuccess ? 'Integration Connection Verified' : 'Integration Verification Alert'}
              color={isSuccess ? 'teal' : 'red'}
              variant="light"
              radius="md"
              role="status"
              aria-live="polite"
            >
              <Text size="sm">{message}</Text>
            </Alert>
          );
        })}

        {connections.find((c) => c.provider === 'google_calendar')?.status === 'active' && (
          <AvailabilitySettings brand={brand} />
        )}

        {connections.find((c) => c.provider === 'pipedrive')?.status === 'active' && (
          <Box p="md" style={{ border: '1px solid var(--gds-border-card)', borderRadius: '8px', background: 'var(--gds-bg-card)' }}>
            <Group justify="space-between" align="center" wrap="wrap" gap="sm">
              <div>
                <Title order={3} size="h4">Pipedrive CRM Synchronization</Title>
                <Text size="xs" c="dimmed">
                  Maps organizations, primary contacts, deal status/values, and outreach activities idempotently to Pipedrive.
                </Text>
              </div>
              <Button
                size="xs"
                variant="light"
                color="teal"
                loading={syncingPipedrive}
                onClick={async () => {
                  setSyncingPipedrive(true)
                  setBanner(null)
                  try {
                    const res = await fetch('/api/integrations/pipedrive/sync', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ brand, tenantId }),
                    })
                    const json = await res.json().catch(() => ({}))
                    if (!res.ok) throw new Error(json?.error || 'Pipedrive batch sync failed')
                    setBanner({
                      type: 'success',
                      message: `Pipedrive sync finished: ${json.synced ?? 0} lead(s) synced${json.failed ? `, ${json.failed} failed (retryable in Lead Detail)` : ''}.`,
                    })
                  } catch (err: any) {
                    setBanner({ type: 'error', message: err?.message || 'Pipedrive batch sync failed' })
                  } finally {
                    setSyncingPipedrive(false)
                  }
                }}
              >
                Sync Pipeline Leads to Pipedrive
              </Button>
            </Group>
          </Box>
        )}

        {connections.find((c) => c.provider === 'whatsapp_business')?.status === 'active' && (
          <Box p="md" style={{ border: '1px solid var(--gds-border-card)', borderRadius: '8px', background: 'var(--gds-bg-card)' }}>
            <Stack gap={4}>
              <Title order={3} size="h4">WhatsApp Inbound Reply &amp; Delivery Webhook</Title>
              <Text size="xs" c="dimmed">
                Point your Meta App Webhook or Twilio WhatsApp Sandbox/Sender incoming webhook URL to{' '}
                <code>/api/webhooks/whatsapp?brand={brand}</code> to receive delivery receipts, honor STOP opt-outs, and automatically branch active sequences on reply.
              </Text>
            </Stack>
          </Box>
        )}

        <Box p="md" style={{ border: '1px solid var(--gds-border-card)', borderRadius: '8px', background: 'var(--gds-bg-card)' }}>
          <Stack gap={4}>
            <Title order={3} size="h4">Meeting-Assistant Follow-Up Draft Webhook</Title>
            <Text size="xs" c="dimmed">
              Assistants that write directly to Gmail Drafts sync automatically into Inbox → Gmail Drafts. For assistants pushing via webhook, point them to{' '}
              <code>POST https://sales.haho.ai/api/webhooks/meeting-assistant?brand={brand}</code> signed with <code>X-Assistant-Signature</code> (HMAC-SHA256) or a workspace <code>x-api-key</code>.
            </Text>
          </Stack>
        </Box>

        <Box p="md" style={{ border: '1px solid var(--gds-border-card)', borderRadius: '8px', background: 'var(--gds-bg-card)' }}>
          <Stack gap="xs">
            <Title order={3} size="h4">LinkedIn Prospect Capture (Browser Extension)</Title>
            <Text size="sm" c="dimmed">
              Install the lightweight Chrome Extension from the repository (<code>extension/</code> folder) to capture prospective sports clubs, marketing directors, and federation leads into your <strong>{label}</strong> workspace in 1 click.
            </Text>
            <Group gap="sm" mt="xs">
              <Button component="a" href="/admin/api-keys" variant="outline" size="xs">
                Manage API Keys
              </Button>
            </Group>
          </Stack>
        </Box>
      </Stack>

      <AdminModal
        opened={!!connectModalProvider}
        onClose={() => setConnectModalProvider(null)}
        title={`Connect ${connectModalProvider ? PROVIDER_LABELS[connectModalProvider] : ''}`}
        size="sm"
      >
        <Stack gap="sm">
          {connectModalProvider === 'whatsapp_business' ? (
            <>
              <Text size="sm" c="dimmed">
                Connect Meta WhatsApp Business Cloud API (Graph v21.0) or Twilio WhatsApp for opt-in sequence messaging and automatic reply routing.
              </Text>
              <Select
                label="WhatsApp Provider"
                data={[
                  { value: 'meta_cloud', label: 'Meta WhatsApp Business Cloud API' },
                  { value: 'twilio', label: 'Twilio WhatsApp API' },
                ]}
                value={waVendor}
                onChange={(val) => setWaVendor(val === 'twilio' ? 'twilio' : 'meta_cloud')}
              />
              {waVendor === 'meta_cloud' ? (
                <>
                  <TextInput
                    label="Phone Number ID"
                    placeholder="123456789012345"
                    value={waPhoneNumberId}
                    onChange={(e) => setWaPhoneNumberId(e.currentTarget.value)}
                  />
                  <TextInput
                    label="System User Access Token"
                    type="password"
                    value={waAccessToken}
                    onChange={(e) => setWaAccessToken(e.currentTarget.value)}
                  />
                  <TextInput
                    label="Meta App Secret (for X-Hub-Signature-256 webhook verification)"
                    type="password"
                    value={waAppSecret}
                    onChange={(e) => setWaAppSecret(e.currentTarget.value)}
                  />
                  <TextInput
                    label="Webhook Verify Token (hub.verify_token)"
                    value={waVerifyToken}
                    onChange={(e) => setWaVerifyToken(e.currentTarget.value)}
                  />
                </>
              ) : (
                <>
                  <TextInput
                    label="Twilio Account SID"
                    placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                    value={waAccountSid}
                    onChange={(e) => setWaAccountSid(e.currentTarget.value)}
                  />
                  <TextInput
                    label="Twilio Auth Token"
                    type="password"
                    value={waAuthToken}
                    onChange={(e) => setWaAuthToken(e.currentTarget.value)}
                  />
                  <TextInput
                    label="WhatsApp Sender Number (E.164)"
                    placeholder="+14155238886"
                    value={waFromNumber}
                    onChange={(e) => setWaFromNumber(e.currentTarget.value)}
                  />
                </>
              )}
            </>
          ) : (
            <>
              <Text size="sm" c="dimmed">
                {connectModalProvider === 'apollo' ? (
                  <>
                    Generate an API key in Apollo (Settings → Integrations → API → API Keys) and paste it below.
                    Sales Haho verifies account health via <code>x-api-key</code> before saving it encrypted.
                  </>
                ) : connectModalProvider === 'pipedrive' ? (
                  <>
                    Copy your personal API token from Pipedrive (Settings → Personal preferences → API) and paste it below.
                    Sales Haho verifies workspace access via <code>x-api-token</code> against <code>/v1/users/me</code> before storing it encrypted.
                  </>
                ) : (
                  <>
                    Generate a personal access token in Calendly (Integrations → API &amp; Webhooks → Generate new
                    token) and paste it below. Calendly does not display or store it after generation — if it&apos;s
                    lost, generate a new one; there is no recovery. This token acts with the full permission of
                    your Calendly account, broader than a Google connection&apos;s scoped access.
                  </>
                )}
              </Text>
              <TextInput
                label={
                  connectModalProvider === 'apollo'
                    ? 'Apollo API key'
                    : connectModalProvider === 'pipedrive'
                    ? 'Pipedrive API token'
                    : 'Personal access token'
                }
                type="password"
                value={apiKeyValue}
                onChange={(e) => setApiKeyValue(e.currentTarget.value)}
                aria-describedby={connectError ? 'integration-connect-error' : undefined}
              />
            </>
          )}
          {connectError && <Text id="integration-connect-error" c="red" size="sm" role="alert">{connectError}</Text>}
          <Text size="xs" c="dimmed">Verified immediately and stored encrypted — never displayed again after this closes.</Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => setConnectModalProvider(null)} disabled={connecting}>Cancel</Button>
            <Button
              onClick={submitApiKeyConnect}
              loading={connecting}
              disabled={
                connectModalProvider === 'whatsapp_business'
                  ? waVendor === 'meta_cloud'
                    ? !waAccessToken.trim() || !waPhoneNumberId.trim()
                    : !waAccountSid.trim() || !waAuthToken.trim() || !waFromNumber.trim()
                  : !apiKeyValue.trim()
              }
            >
              Connect
            </Button>
          </Group>
        </Stack>
      </AdminModal>

      <AdminModal opened={!!disconnectTarget} onClose={() => setDisconnectTarget(null)} title="Disconnect?" size="sm">
        <Stack gap="sm">
          <Text size="sm">
            Disconnect <Text span fw={700}>{disconnectTarget ? PROVIDER_LABELS[disconnectTarget.provider] : ''}</Text>?
            Any feature relying on it will stop working until it&apos;s reconnected.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="subtle" color="gray" onClick={() => setDisconnectTarget(null)}>Cancel</Button>
            <Button color="red" onClick={confirmDisconnect}>Disconnect</Button>
          </Group>
        </Stack>
      </AdminModal>

      <MicrosoftOAuthConfigModal
        opened={msConfigModalOpened}
        onClose={() => setMsConfigModalOpened(false)}
        brand={brand}
        brandLabel={label}
        canManagePlatform={Boolean(microsoftOAuth?.canManagePlatform)}
        canManageBrand={Boolean(microsoftOAuth?.canManageBrand)}
        initialStatus={microsoftOAuth}
        onSaved={(updated) => {
          setMicrosoftOAuth(updated)
          setConfigured((prev) =>
            prev ? { ...prev, microsoft: updated.configured } : { google: false, microsoft: updated.configured, encryption: true }
          )
          setBanner({
            type: 'success',
            message: updated.configured
              ? 'Microsoft OAuth configuration saved. Click "Connect" on Microsoft Outlook to link an account.'
              : 'Stored Microsoft OAuth configuration removed.',
          })
        }}
      />
    </Box>
  )
}
