'use client'
import { formatSafeDateTime } from '@/lib/format-date';

import { useEffect, useState } from 'react'
import {
  Box, Title, Text, Button, Group, Stack, Textarea,
  Paper, Loader, Divider, Tabs, Alert, TextInput, Switch, SimpleGrid, NumberInput,
} from '@mantine/core'
import { LabelTag, StatusBadge } from '@sovereignsquad/gds-core/client'
import { IconCheck } from '@tabler/icons-react'
import type { Brand } from '@/app/lib/brand'
import { useAuth } from '@/app/components/AuthProvider'
import type { WorkspaceResearchTelemetry } from '@/lib/research-telemetry-shared'

export function PromptEditorClient({ brand, label }: { brand: Brand; label: string }) {
  const { isSuperAdmin } = useAuth()
  const [tenantId, setTenantId] = useState<string>(brand)
  const [activeTab, setActiveTab] = useState<string | null>('discovery')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [discEnabled, setDiscEnabled] = useState(true)
  const [enrEnabled, setEnrEnabled] = useState(true)
  const [discoveryContent, setDiscoveryContent] = useState('')
  const [enrichmentContent, setEnrichmentContent] = useState('')
  const [discoverySource, setDiscoverySource] = useState('')
  const [enrichmentSource, setEnrichmentSource] = useState('')
  const [telemetry, setTelemetry] = useState<WorkspaceResearchTelemetry | null>(null)
  const [discIntervalInput, setDiscIntervalInput] = useState<number | ''>(60)
  const [enrIntervalInput, setEnrIntervalInput] = useState<number | ''>(30)
  const [savingInterval, setSavingInterval] = useState(false)

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      setError(null)
      try {
        const [discRes, enrRes, toggleRes, telemetryRes] = await Promise.all([
          fetch(`/api/prompts?brand=${brand}&tenantId=${encodeURIComponent(tenantId)}&type=discovery`),
          fetch(`/api/prompts?brand=${brand}&tenantId=${encodeURIComponent(tenantId)}&type=enrichment`),
          fetch(`/api/admin/toggle?brand=${brand}&tenantId=${encodeURIComponent(tenantId)}`),
          fetch(`/api/admin/research-telemetry?brand=${brand}&tenantId=${encodeURIComponent(tenantId)}`),
        ])

        if (discRes.ok) {
          const discData = await discRes.json()
          if (!cancelled) {
            setDiscoveryContent(typeof discData.prompt === 'string' ? discData.prompt : (discData.prompt?.content || ''))
            setDiscoverySource(discData.source || 'unknown')
          }
        }
        if (enrRes.ok) {
          const enrData = await enrRes.json()
          if (!cancelled) {
            setEnrichmentContent(typeof enrData.prompt === 'string' ? enrData.prompt : (enrData.prompt?.content || ''))
            setEnrichmentSource(enrData.source || 'unknown')
          }
        }
        if (toggleRes.ok) {
          const toggleData = await toggleRes.json()
          if (!cancelled) {
            if (typeof toggleData?.toggles?.discovery === 'boolean') {
              setDiscEnabled(toggleData.toggles.discovery)
            }
            if (typeof toggleData?.toggles?.enrichment === 'boolean') {
              setEnrEnabled(toggleData.toggles.enrichment)
            }
          }
        }
        if (telemetryRes.ok) {
          const telData: WorkspaceResearchTelemetry = await telemetryRes.json()
          if (!cancelled) {
            setTelemetry(telData)
            setDiscIntervalInput(telData.discovery.intervalMinutes)
            setEnrIntervalInput(telData.enrichment.intervalMinutes)
          }
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Failed to load prompts')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [brand, tenantId])

  async function savePrompt(type: 'discovery' | 'enrichment', content: string) {
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      const res = await fetch('/api/prompts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, tenantId, type, content }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to save prompt')
      }
      setSaved(true)
      setTimeout(() => setSaved(false), 3000)
    } catch (err: any) {
      setError(err?.message || 'Failed to save prompt')
    } finally {
      setSaving(false)
    }
  }

  async function toggleOperation(type: 'discovery' | 'enrichment', enabled: boolean) {
    try {
      const res = await fetch('/api/admin/toggle', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, tenantId, operation: type, enabled }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to update toggle')
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to update toggle')
      // Revert the switch on error
      if (type === 'discovery') setDiscEnabled(!enabled)
      else setEnrEnabled(!enabled)
    }
  }

  async function saveOperatingInterval(operation: 'discovery' | 'enrichment', minutes: number) {
    if (!Number.isFinite(minutes) || minutes < 1) return
    setSavingInterval(true)
    try {
      const res = await fetch('/api/admin/research-telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand, tenantId, operation, intervalMinutes: Math.round(minutes) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Failed to save interval')
      if (data.telemetry) setTelemetry(data.telemetry)
    } catch (err: any) {
      setError(err?.message || 'Failed to save operating interval')
    } finally {
      setSavingInterval(false)
    }
  }

  if (loading) {
    return (
      <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%">
        <Loader />
      </Box>
    )
  }

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        {/* Compact Application Header matching Contacts reference */}
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Prompt Editor — {label}</Title>
              <LabelTag tone="info" size="md" label={brand} />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Customize discovery and enrichment system prompts for {label}.
            </Text>
          </div>
        </Group>

        {isSuperAdmin && (
          <Group gap="xs" align="center">
            <Text size="xs" c="dimmed">Tenant ID:</Text>
            <TextInput
              size="xs"
              value={tenantId}
              onChange={(e) => setTenantId(e.currentTarget.value)}
              style={{ maxWidth: 180 }}
            />
          </Group>
        )}

        {error && (
          <Alert color="red" title="Error">{error}</Alert>
        )}

        {saved && (
          <Alert color="green" title="Saved">Prompt saved.</Alert>
        )}

        {telemetry && (
          <Paper withBorder p="sm" radius="md">
            <Stack gap="xs">
              <Group justify="space-between" align="center" wrap="wrap">
                <Text fw={600} size="sm">Unattended Discovery & Enrichment Schedule</Text>
                <Text size="xs" c="dimmed">
                  Tracks autonomous background runs, operating intervals, and last verified activity.
                </Text>
              </Group>
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                {(['discovery', 'enrichment'] as const).map((op) => {
                  const info = telemetry[op]
                  const intervalVal = op === 'discovery' ? discIntervalInput : enrIntervalInput
                  const setIntervalVal = op === 'discovery' ? setDiscIntervalInput : setEnrIntervalInput
                  const isEnabled = op === 'discovery' ? discEnabled : enrEnabled
                  return (
                    <Paper key={op} withBorder p="xs" radius="sm">
                      <Stack gap={4}>
                        <Group justify="space-between" align="center">
                          <Text fw={600} size="xs" tt="capitalize">{op} Runner</Text>
                          <Group gap={6}>
                            <StatusBadge size="xs" status={isEnabled ? 'success' : 'neutral'}>
                              {isEnabled ? 'Scheduled' : 'Paused'}
                            </StatusBadge>
                            <StatusBadge
                              size="xs"
                              status={
                                info.lastRunStatus === 'succeeded'
                                  ? 'success'
                                  : info.lastRunStatus === 'failed'
                                  ? 'danger'
                                  : 'info'
                              }
                            >
                              {info.lastRunStatus === 'succeeded'
                                ? 'Last Run Succeeded'
                                : info.lastRunStatus === 'failed'
                                ? 'Last Run Failed'
                                : 'Awaiting First Run'}
                            </StatusBadge>
                          </Group>
                        </Group>
                        <Text size="xs" c="dimmed">
                          Last run: {info.lastRunAt ? formatSafeDateTime(info.lastRunAt) : 'Never recorded'}
                          {info.lastEntityName ? ` · ${info.lastEntityName}` : ''}
                        </Text>
                        {info.lastError && (
                          <Text size="xs" c="red">Error: {info.lastError}</Text>
                        )}
                        <Group gap="xs" align="flex-end" mt={2}>
                          <NumberInput
                            size="xs"
                            label="Operating interval (min)"
                            min={1}
                            max={10080}
                            value={intervalVal}
                            onChange={(v) => setIntervalVal(typeof v === 'number' ? v : '')}
                            w={160}
                          />
                          <Button
                            size="xs"
                            variant="light"
                            loading={savingInterval}
                            disabled={typeof intervalVal !== 'number' || intervalVal === info.intervalMinutes}
                            onClick={() => typeof intervalVal === 'number' && void saveOperatingInterval(op, intervalVal)}
                          >
                            Save Interval
                          </Button>
                        </Group>
                      </Stack>
                    </Paper>
                  )
                })}
              </SimpleGrid>
            </Stack>
          </Paper>
        )}

        <Tabs value={activeTab} onChange={setActiveTab}>
          <Tabs.List>
            <Tabs.Tab value="discovery">Discovery</Tabs.Tab>
            <Tabs.Tab value="enrichment">Enrichment</Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="discovery" pt="md">
            <Stack gap="sm">
              <Group justify="space-between" align="center">
                <Text size="sm" c="dimmed">Source: {discoverySource}</Text>
                <Group gap="xs">
                  <Switch
                    checked={discEnabled}
                    onChange={(e) => {
                      const val = e.currentTarget.checked
                      setDiscEnabled(val)
                      toggleOperation('discovery', val)
                    }}
                    size="sm"
                    label="Enabled"
                  />
                  <Button
                    size="sm"
                    onClick={() => savePrompt('discovery', discoveryContent)}
                    loading={saving}
                  >
                    Save Discovery
                  </Button>
                </Group>
              </Group>
              <Textarea
                value={discoveryContent}
                onChange={(e) => setDiscoveryContent(e.currentTarget.value)}
                minRows={20}
                maxRows={60}
                placeholder="Discovery prompt for this tenant..."
                style={{ fontFamily: 'monospace', fontSize: 13 }}
              />
            </Stack>
          </Tabs.Panel>

          <Tabs.Panel value="enrichment" pt="md">
            <Stack gap="sm">
              <Group justify="space-between" align="center">
                <Text size="sm" c="dimmed">Source: {enrichmentSource}</Text>
                <Group gap="xs">
                  <Switch
                    checked={enrEnabled}
                    onChange={(e) => {
                      const val = e.currentTarget.checked
                      setEnrEnabled(val)
                      toggleOperation('enrichment', val)
                    }}
                    size="sm"
                    label="Enabled"
                  />
                  <Button
                    size="sm"
                    onClick={() => savePrompt('enrichment', enrichmentContent)}
                    loading={saving}
                  >
                    Save Enrichment
                  </Button>
                </Group>
              </Group>
              <Textarea
                value={enrichmentContent}
                onChange={(e) => setEnrichmentContent(e.currentTarget.value)}
                minRows={20}
                maxRows={60}
                placeholder="Enrichment prompt for this tenant..."
                style={{ fontFamily: 'monospace', fontSize: 13 }}
              />
            </Stack>
          </Tabs.Panel>
        </Tabs>
      </Stack>
    </Box>
  )
}
