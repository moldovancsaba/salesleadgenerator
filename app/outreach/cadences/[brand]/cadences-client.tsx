'use client'

import { useState, useEffect, useCallback } from 'react'
import {
  Box,
  Title,
  Text,
  Button,
  Group,
  Stack,
  TextInput,
  NumberInput,
  Select,
  Switch,
  ActionIcon,
  Paper,
  SimpleGrid,
  Tooltip,
  Collapse,
  Badge,
} from '@mantine/core'
import {
  IconPlus,
  IconTrash,
  IconInfoCircle,
  IconMailForward,
  IconEye,
  IconCursorText,
  IconArrowBackUp,
  IconAlertCircle,
  IconChevronDown,
  IconChevronUp,
  IconArrowRight,
  IconGitBranch,
  IconBrandWhatsapp,
  IconSparkles,
} from '@tabler/icons-react'
import { AdminTextInput, AdminDataTable, AdminFormStatus } from '@sovereignsquad/gds-admin/client'
import { StatusBadge, LabelTag, CountBadge } from '@sovereignsquad/gds-core/client'
import type { Brand } from '@/app/lib/brand'
import type {
  CadenceDeliveryMode,
  CadenceStepChannel,
  CadenceVariantPerformance,
} from '@/lib/cadences'

type CadenceStep = {
  id: string
  label?: string
  nodeType?: 'action' | 'decision'
  channel: CadenceStepChannel
  deliveryMode?: CadenceDeliveryMode
  waitDaysAfterPrevious: number
  templateId?: string
  variantTemplateId?: string
  reminderNote?: string
  nextStepId?: string
  onReplyStepId?: string
  onTimeoutStepId?: string
  onMissingChannelStepId?: string
  whatsappTemplateName?: string
  whatsappLanguage?: string
}

type Cadence = {
  id: string
  name: string
  steps: CadenceStep[]
  enabled: boolean
  enrolledCount?: number
}

type OutreachTemplate = { id: string; name: string; channel: 'email' | 'linkedin' }

type EngagementRates = {
  totalSentUnique: number
  totalOpensUnique: number
  totalClicksUnique: number
  totalRepliesUnique: number
  totalBouncesUnique: number
  totalCancelledUnique: number
  rawOpenCount: number
  rawClickCount: number
  uniqueOpenRate: number
  uniqueClickRate: number
  uniqueReplyRate: number
  uniqueBounceRate: number
  statusCounts: Record<string, number>
  trackingCaveats: string
}

const CHANNEL_OPTIONS = [
  { value: 'email', label: 'Email (Automatic or Approval Draft)' },
  { value: 'decision', label: 'Decision Gate (Wait + Reply vs Timeout Branch)' },
  { value: 'whatsapp', label: 'WhatsApp Fallback (wa.me manual draft)' },
  { value: 'linkedin', label: 'LinkedIn (Manual task)' },
  { value: 'call', label: 'Call (Manual task)' },
  { value: 'general', label: 'General task (Manual reminder)' },
]

const DELIVERY_MODE_OPTIONS = [
  { value: 'auto_send', label: 'Automatic — send immediately when due' },
  { value: 'approval_draft', label: 'Semi-automatic — create draft for rep approval' },
]

const EMPTY_FORM: Omit<Cadence, 'id' | 'enrolledCount'> = {
  name: '',
  steps: [],
  enabled: false,
}

function makeStepId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `step_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

function formatStepOptionLabel(step: CadenceStep, idx: number): string {
  const title = step.label?.trim() || step.channel.toUpperCase()
  return `Step ${idx + 1}: ${title}`
}

function formatTargetSummary(
  target: string | undefined,
  steps: CadenceStep[],
  defaultLabel: string
): string {
  if (!target) return defaultLabel
  if (target === 'stop') return 'Stop sequence'
  const idx = steps.findIndex((s) => s.id === target)
  if (idx < 0) return 'Unlinked step'
  return formatStepOptionLabel(steps[idx], idx)
}

type Props = {
  brand: Brand
  label: string
}

export function CadencesClient({ brand, label }: Props) {
  const [tenantId, setTenantId] = useState('default')

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('tenantId')) setTenantId(params.get('tenantId') || 'default')
    } catch {}
  }, [])

  const [cadences, setCadences] = useState<Cadence[]>([])
  const [templates, setTemplates] = useState<OutreachTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [form, setForm] = useState<Omit<Cadence, 'id' | 'enrolledCount'>>(EMPTY_FORM)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [engagement, setEngagement] = useState<EngagementRates | null>(null)
  const [variantPerf, setVariantPerf] = useState<CadenceVariantPerformance[]>([])
  const [showCaveats, setShowCaveats] = useState(false)

  const loadCadences = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/cadences?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`)
      if (!res.ok) throw new Error('Failed to load cadences')
      const data = await res.json()
      setCadences(data.cadences || [])
    } catch (err: any) {
      setError(err?.message || 'Failed to load cadences')
    } finally {
      setLoading(false)
    }
  }, [brand, tenantId])

  useEffect(() => {
    loadCadences()
  }, [loadCadences])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/outreach-templates?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setTemplates(data.templates || [])
      })
      .catch(() => {
        if (!cancelled) setTemplates([])
      })
    return () => {
      cancelled = true
    }
  }, [brand, tenantId])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/outreach/engagement?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) {
          if (data.rates) setEngagement(data.rates)
          if (Array.isArray(data.variantPerformance)) setVariantPerf(data.variantPerformance)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEngagement(null)
          setVariantPerf([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [brand, tenantId])

  const incompleteDecisionSteps = form.steps
    .map((s, idx) => ({ step: s, index: idx }))
    .filter(
      ({ step }) =>
        (step.channel === 'decision' || step.nodeType === 'decision') &&
        (!step.onReplyStepId || !step.onTimeoutStepId)
    )
  const hasIncompleteDecisionBranch = incompleteDecisionSteps.length > 0

  function resetForm() {
    setForm(EMPTY_FORM)
    setEditingId(null)
    setError(null)
  }

  function startEdit(cadence: Cadence) {
    setEditingId(cadence.id)
    setForm({
      name: cadence.name,
      steps: cadence.steps || [],
      enabled: cadence.enabled,
    })
  }

  function applyFlowPreset(preset: 'email_decision_whatsapp' | 'approval_call_linkedin') {
    const defaultEmailTemplateId = templates.find((t) => t.channel === 'email')?.id
    if (preset === 'email_decision_whatsapp') {
      const s1 = makeStepId()
      const s2 = makeStepId()
      const s3 = makeStepId()
      const s4 = makeStepId()
      setForm((prev) => ({
        name: prev.name || 'Cold Email → 3d Reply Check → WhatsApp Fallback',
        enabled: false,
        steps: [
          {
            id: s1,
            label: 'Initial Cold Email',
            channel: 'email',
            deliveryMode: 'auto_send',
            waitDaysAfterPrevious: 0,
            templateId: defaultEmailTemplateId,
            nextStepId: s2,
            onReplyStepId: s4,
          },
          {
            id: s2,
            label: '3-Day Reply Check',
            nodeType: 'decision',
            channel: 'decision',
            waitDaysAfterPrevious: 3,
            onReplyStepId: s4,
            onTimeoutStepId: s3,
          },
          {
            id: s3,
            label: 'WhatsApp Follow-up (wa.me)',
            channel: 'whatsapp',
            waitDaysAfterPrevious: 0,
            reminderNote: 'Hi {first_name}, following up on my email regarding {company_name} — open to a quick chat this week?',
            nextStepId: 'stop',
          },
          {
            id: s4,
            label: 'Warm Reply Follow-up Draft',
            channel: 'email',
            deliveryMode: 'approval_draft',
            waitDaysAfterPrevious: 0,
            templateId: defaultEmailTemplateId,
            nextStepId: 'stop',
          },
        ],
      }))
      return
    }

    const a1 = makeStepId()
    const a2 = makeStepId()
    const a3 = makeStepId()
    setForm((prev) => ({
      name: prev.name || 'Approval Draft → Call → LinkedIn Sequence',
      enabled: false,
      steps: [
        {
          id: a1,
          label: 'Personalized Intro (Approval Draft)',
          channel: 'email',
          deliveryMode: 'approval_draft',
          waitDaysAfterPrevious: 0,
          templateId: defaultEmailTemplateId,
        },
        {
          id: a2,
          label: 'Phone Follow-up',
          channel: 'call',
          waitDaysAfterPrevious: 2,
          reminderNote: 'Call primary contact to discuss fit and next steps',
        },
        {
          id: a3,
          label: 'LinkedIn Connection Touch',
          channel: 'linkedin',
          waitDaysAfterPrevious: 3,
          reminderNote: 'Send personalized LinkedIn connection note',
        },
      ],
    }))
  }

  async function saveCadence() {
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: form.name,
        steps: form.steps,
        enabled: hasIncompleteDecisionBranch ? false : form.enabled,
      }

      const url = editingId
        ? `/api/cadences/${editingId}?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`
        : `/api/cadences?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`

      const res = await fetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to save cadence')
      }

      resetForm()
      await loadCadences()
    } catch (err: any) {
      setError(err?.message || 'Failed to save cadence')
    } finally {
      setSaving(false)
    }
  }

  async function deleteCadence(cadence: Cadence) {
    const confirmed = window.confirm(`Delete cadence "${cadence.name}"?`)
    if (!confirmed) return

    setDeletingId(cadence.id)
    setError(null)
    try {
      const res = await fetch(`/api/cadences/${cadence.id}?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'DELETE',
      })
      if (!res.ok && res.status !== 204) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to delete cadence')
      }
      if (editingId === cadence.id) resetForm()
      await loadCadences()
    } catch (err: any) {
      setError(err?.message || 'Failed to delete cadence')
    } finally {
      setDeletingId(null)
    }
  }

  function updateStep(index: number, patch: Partial<CadenceStep>) {
    setForm((f) => {
      const nextSteps = f.steps.map((s, i) => (i === index ? { ...s, ...patch } : s))
      const stillIncomplete = nextSteps.some(
        (s) =>
          (s.channel === 'decision' || s.nodeType === 'decision') &&
          (!s.onReplyStepId || !s.onTimeoutStepId)
      )
      return {
        ...f,
        enabled: stillIncomplete ? false : f.enabled,
        steps: nextSteps,
      }
    })
  }

  function removeStep(index: number) {
    setForm((f) => {
      const removedId = f.steps[index]?.id
      const remaining = f.steps
        .filter((_, i) => i !== index)
        .map((s) => ({
          ...s,
          nextStepId: s.nextStepId === removedId ? undefined : s.nextStepId,
          onReplyStepId: s.onReplyStepId === removedId ? undefined : s.onReplyStepId,
          onTimeoutStepId: s.onTimeoutStepId === removedId ? undefined : s.onTimeoutStepId,
          onMissingChannelStepId: s.onMissingChannelStepId === removedId ? undefined : s.onMissingChannelStepId,
        }))
      const stillIncomplete = remaining.some(
        (s) =>
          (s.channel === 'decision' || s.nodeType === 'decision') &&
          (!s.onReplyStepId || !s.onTimeoutStepId)
      )
      return {
        ...f,
        enabled: stillIncomplete ? false : f.enabled,
        steps: remaining,
      }
    })
  }

  function addStep(channel: CadenceStepChannel = 'email') {
    setForm((f) => {
      const nextSteps: CadenceStep[] = [
        ...f.steps,
        {
          id: makeStepId(),
          channel,
          ...(channel === 'decision' ? { nodeType: 'decision', waitDaysAfterPrevious: 3, onReplyStepId: 'stop' } : { waitDaysAfterPrevious: f.steps.length === 0 ? 0 : 2 }),
        },
      ]
      const incomplete = nextSteps.some(
        (s) =>
          (s.channel === 'decision' || s.nodeType === 'decision') &&
          (!s.onReplyStepId || !s.onTimeoutStepId)
      )
      return {
        ...f,
        enabled: incomplete ? false : f.enabled,
        steps: nextSteps,
      }
    })
  }

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Sales Sequences & Cadences</Title>
              <CountBadge value={cadences.length} size="md" srLabel="Total cadences" />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Visual multi-step outreach sequences with reply/timeout branching, approval drafts, and WhatsApp fallback for <Text span fw={600}>{label}</Text>.
            </Text>
          </div>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={resetForm} variant="light">
            New Sequence
          </Button>
        </Group>

        {/* Email Engagement Analytics & Tracking Caveats */}
        <Paper withBorder p="md" radius="md" style={{ backgroundColor: 'var(--gds-bg-surface, var(--mantine-color-gray-0))' }}>
          <Stack gap="xs">
            <Group justify="space-between" align="center" wrap="wrap">
              <Group gap="xs" align="center">
                <IconMailForward size={18} color="var(--mantine-color-indigo-6)" />
                <Text size="sm" fw={700}>Email Engagement Analytics</Text>
                <LabelTag tone="neutral" size="xs" label="Unique Rates" />
              </Group>
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                leftSection={<IconInfoCircle size={14} />}
                rightSection={showCaveats ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                onClick={() => setShowCaveats((v) => !v)}
              >
                Tracking Caveats (MPP & Probabilistic Opens)
              </Button>
            </Group>

            <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }} spacing="sm">
              <Paper withBorder p="xs" radius="sm" bg="white">
                <Text size="11px" c="dimmed" fw={600} tt="uppercase">Sent</Text>
                <Text size="lg" fw={700}>
                  {engagement ? engagement.totalSentUnique : 0}
                </Text>
                <Text size="10px" c="dimmed">
                  unique recipients ({engagement ? (engagement.totalSentUnique + engagement.totalCancelledUnique) : 0} total)
                </Text>
              </Paper>

              <Paper withBorder p="xs" radius="sm" bg="white">
                <Group justify="space-between" align="center">
                  <Text size="11px" c="dimmed" fw={600} tt="uppercase">Unique Opens</Text>
                  <Tooltip label="Auto-opens: pixel fetches from privacy proxies (e.g. Apple Mail) or within seconds of sending. Display status is 'Opened', never 'Read'." withArrow multiline w={260}>
                    <IconEye size={14} color="var(--mantine-color-blue-6)" style={{ cursor: 'help' }} />
                  </Tooltip>
                </Group>
                <Text size="lg" fw={700} c="blue.7">
                  {engagement ? `${engagement.uniqueOpenRate}%` : '0%'}
                </Text>
                <Text size="10px" c="dimmed">
                  {engagement ? `${engagement.totalOpensUnique} opened (${engagement.rawOpenCount} raw)` : '0 opened'}
                </Text>
              </Paper>

              <Paper withBorder p="xs" radius="sm" bg="white">
                <Group justify="space-between" align="center">
                  <Text size="11px" c="dimmed" fw={600} tt="uppercase">Unique Clicks</Text>
                  <Tooltip label="Links followed by recipients. Security scanner auto-clicks are excluded." withArrow multiline w={260}>
                    <IconCursorText size={14} color="var(--mantine-color-teal-6)" style={{ cursor: 'help' }} />
                  </Tooltip>
                </Group>
                <Text size="lg" fw={700} c="teal.7">
                  {engagement ? `${engagement.uniqueClickRate}%` : '0%'}
                </Text>
                <Text size="10px" c="dimmed">
                  {engagement ? `${engagement.totalClicksUnique} clicked (${engagement.rawClickCount} raw)` : '0 clicked'}
                </Text>
              </Paper>

              <Paper withBorder p="xs" radius="sm" bg="white">
                <Group justify="space-between" align="center">
                  <Text size="11px" c="dimmed" fw={600} tt="uppercase">Human Replies</Text>
                  <Tooltip label="Genuine replies from contacts. Automated Out-Of-Office (OOO) and autoreplies are excluded." withArrow multiline w={260}>
                    <IconArrowBackUp size={14} color="var(--mantine-color-green-6)" style={{ cursor: 'help' }} />
                  </Tooltip>
                </Group>
                <Text size="lg" fw={700} c="green.7">
                  {engagement ? `${engagement.uniqueReplyRate}%` : '0%'}
                </Text>
                <Text size="10px" c="dimmed">
                  {engagement ? `${engagement.totalRepliesUnique} replied` : '0 replied'}
                </Text>
              </Paper>

              <Paper withBorder p="xs" radius="sm" bg="white">
                <Group justify="space-between" align="center">
                  <Text size="11px" c="dimmed" fw={600} tt="uppercase">Bounced</Text>
                  <Tooltip label="Emails rejected by destination mail servers." withArrow>
                    <IconAlertCircle size={14} color="var(--mantine-color-red-6)" style={{ cursor: 'help' }} />
                  </Tooltip>
                </Group>
                <Text size="lg" fw={700} c="red.7">
                  {engagement ? `${engagement.uniqueBounceRate}%` : '0%'}
                </Text>
                <Text size="10px" c="dimmed">
                  {engagement ? `${engagement.totalBouncesUnique} bounced` : '0 bounced'}
                </Text>
              </Paper>
            </SimpleGrid>

            <Collapse expanded={showCaveats}>
              <Paper p="xs" radius="sm" bg="var(--mantine-color-blue-0)" mt={4}>
                <Stack gap={4}>
                  <Group gap="xs" align="flex-start" wrap="nowrap">
                    <IconInfoCircle size={16} color="var(--mantine-color-blue-7)" style={{ marginTop: 2, flexShrink: 0 }} />
                    <Text size="xs" c="blue.9" fw={500}>
                      {engagement?.trackingCaveats || "Open tracking is probabilistic and may be affected by Apple Mail Privacy Protection (MPP), image proxies, caching, and blocked remote images. Rates are calculated per unique recipient over successfully sent messages. Display status is 'Opened', never 'Read'."}
                    </Text>
                  </Group>
                  <Text size="11px" c="blue.8" pl={24}>
                    • <strong>Opened ≠ Read:</strong> Open tracking registers pixel requests, which indicates message retrieval but is not proof a human read the message.<br />
                    • <strong>Auto-opens & MPP:</strong> Privacy proxies (such as Apple Mail MPP) fetch images in advance, inflating open counts.<br />
                    • <strong>Out-of-office preservation:</strong> OOO and auto-responder replies do not stop cadences; only human replies cancel or branch sequences.
                  </Text>
                </Stack>
              </Paper>
            </Collapse>
          </Stack>
        </Paper>

        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Text size="sm" fw={700}>
                {editingId ? 'Edit Visual Sequence' : 'Visual Sequence Builder'}
              </Text>
              <Group gap="xs" wrap="wrap">
                <Button
                  size="compact-xs"
                  variant="light"
                  color="teal"
                  leftSection={<IconSparkles size={13} />}
                  onClick={() => applyFlowPreset('email_decision_whatsapp')}
                >
                  Preset: Email → 3d Decision → WhatsApp Fallback
                </Button>
                <Button
                  size="compact-xs"
                  variant="light"
                  color="indigo"
                  leftSection={<IconSparkles size={13} />}
                  onClick={() => applyFlowPreset('approval_call_linkedin')}
                >
                  Preset: Approval Draft → Call → LinkedIn
                </Button>
              </Group>
            </Group>

            <AdminTextInput
              name="name"
              label="Sequence name"
              value={form.name}
              onChange={(value) => setForm((f) => ({ ...f, name: value }))}
              placeholder="Cold Email → 3d Reply Gate → WhatsApp Fallback"
              required
            />

            <Switch
              checked={form.enabled && !hasIncompleteDecisionBranch}
              disabled={hasIncompleteDecisionBranch}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  enabled: Boolean(e?.target?.checked ?? e?.currentTarget?.checked),
                }))
              }
              label={
                hasIncompleteDecisionBranch
                  ? 'Activation blocked — connect both Reply and Timeout outcomes on every Decision Gate first'
                  : form.enabled
                  ? 'Enabled — running live for enrolled leads'
                  : 'Disabled — saved as draft; no automated step will fire until enabled'
              }
              description="Automatic email steps send when due; semi-automatic steps queue an editable Approval Draft; WhatsApp, Call, and LinkedIn steps create rep action tasks on Today and Lead Detail."
              color="red"
            />

            {/* Visual Connected Sequence Flow Diagram */}
            {form.steps.length > 0 && (
              <Paper
                withBorder
                p="sm"
                radius="md"
                style={{ backgroundColor: 'var(--gds-bg-surface, var(--mantine-color-gray-0))' }}
                aria-label="Visual sequence flow map"
              >
                <Group justify="space-between" align="center" mb="xs" wrap="wrap">
                  <Group gap="xs" align="center">
                    <IconGitBranch size={16} color="var(--mantine-color-indigo-6)" />
                    <Text size="xs" fw={700} tt="uppercase" c="dimmed">
                      Connected Sequence Flow ({form.steps.length} {form.steps.length === 1 ? 'node' : 'nodes'})
                    </Text>
                  </Group>
                  <Text size="11px" c="dimmed">
                    Replies automatically continue on the contact&apos;s reply channel (Email vs WhatsApp) without firing parallel follow-ups.
                  </Text>
                </Group>

                <Group gap="xs" align="stretch" wrap="wrap">
                  {form.steps.map((step, idx) => {
                    const isDecision = step.channel === 'decision' || step.nodeType === 'decision'
                    const incomplete = isDecision && (!step.onReplyStepId || !step.onTimeoutStepId)
                    const nextDefaultLabel =
                      idx < form.steps.length - 1
                        ? `Step ${idx + 2}`
                        : 'Complete sequence'

                    return (
                      <Group key={step.id} gap={6} align="center" wrap="nowrap">
                        {idx > 0 && (
                          <Stack gap={2} align="center">
                            <Badge size="xs" variant="outline" color="gray">
                              +{step.waitDaysAfterPrevious || 0}d
                            </Badge>
                            <IconArrowRight size={14} color="var(--mantine-color-gray-6)" />
                          </Stack>
                        )}
                        <Paper
                          withBorder
                          p="xs"
                          radius="sm"
                          bg="white"
                          style={{
                            minWidth: 205,
                            maxWidth: 260,
                            borderColor: incomplete
                              ? 'var(--mantine-color-orange-5)'
                              : isDecision
                              ? 'var(--mantine-color-violet-4)'
                              : step.channel === 'whatsapp'
                              ? 'var(--mantine-color-teal-5)'
                              : 'var(--mantine-color-blue-4)',
                          }}
                        >
                          <Stack gap={4}>
                            <Group justify="space-between" gap={4} wrap="nowrap">
                              <Badge
                                size="xs"
                                variant="filled"
                                color={
                                  isDecision
                                    ? 'violet'
                                    : step.channel === 'whatsapp'
                                    ? 'teal'
                                    : step.channel === 'email'
                                    ? 'blue'
                                    : 'gray'
                                }
                              >
                                {isDecision ? `Gate ${idx + 1}` : `Step ${idx + 1}`}
                              </Badge>
                              <Text size="11px" c="dimmed">
                                {step.waitDaysAfterPrevious > 0 ? `Wait ${step.waitDaysAfterPrevious}d` : 'Immediate'}
                              </Text>
                            </Group>

                            <Text size="xs" fw={700} lineClamp={1}>
                              {step.label?.trim() || step.channel.toUpperCase()}
                            </Text>

                            <Group gap={4} wrap="wrap">
                              {step.channel === 'email' && (
                                <LabelTag
                                  size="xs"
                                  tone={step.deliveryMode === 'approval_draft' ? 'warning' : 'info'}
                                  label={step.deliveryMode === 'approval_draft' ? 'Approval Draft' : 'Auto Email'}
                                />
                              )}
                              {step.channel === 'whatsapp' && (
                                <LabelTag
                                  size="xs"
                                  tone={step.deliveryMode === 'auto_send' ? 'info' : 'success'}
                                  label={step.deliveryMode === 'auto_send' ? 'Auto WhatsApp' : 'wa.me Draft Task'}
                                />
                              )}
                              {isDecision && (
                                <LabelTag
                                  size="xs"
                                  tone={incomplete ? 'warning' : 'info'}
                                  label={incomplete ? 'Incomplete Branch' : 'Reply vs Timeout'}
                                />
                              )}
                              {(step.channel === 'call' || step.channel === 'linkedin' || step.channel === 'general') && (
                                <LabelTag size="xs" tone="neutral" label={`Manual ${step.channel}`} />
                              )}
                            </Group>

                            {isDecision ? (
                              <Stack gap={2} mt={2}>
                                <Text size="10px" c={step.onReplyStepId ? 'teal.8' : 'orange.8'} fw={600}>
                                  ✓ Reply → {step.onReplyStepId ? formatTargetSummary(step.onReplyStepId, form.steps, 'Unset') : 'Not connected'}
                                </Text>
                                <Text size="10px" c={step.onTimeoutStepId ? 'indigo.8' : 'orange.8'} fw={600}>
                                  ⏱ No reply → {step.onTimeoutStepId ? formatTargetSummary(step.onTimeoutStepId, form.steps, 'Unset') : 'Not connected'}
                                </Text>
                              </Stack>
                            ) : (
                              <Stack gap={2} mt={2}>
                                <Text size="10px" c="dimmed">
                                  → Next: {formatTargetSummary(step.nextStepId, form.steps, nextDefaultLabel)}
                                </Text>
                                {step.onReplyStepId && (
                                  <Text size="10px" c="teal.8" fw={600}>
                                    ✓ On Reply → {formatTargetSummary(step.onReplyStepId, form.steps, 'Stop sequence')}
                                  </Text>
                                )}
                                {step.channel === 'whatsapp' && step.onMissingChannelStepId && (
                                  <Text size="10px" c="orange.8">
                                    ⚠ No Phone → {formatTargetSummary(step.onMissingChannelStepId, form.steps, 'Manual fallback')}
                                  </Text>
                                )}
                              </Stack>
                            )}
                          </Stack>
                        </Paper>
                      </Group>
                    )
                  })}
                </Group>
              </Paper>
            )}

            <Stack gap="xs">
              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                <Text size="sm" fw={600}>Sequence Nodes & Connections</Text>
                <Group gap="xs" wrap="wrap">
                  <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => addStep('email')}>
                    Add Email / Task Node
                  </Button>
                  <Button size="xs" variant="light" color="violet" leftSection={<IconGitBranch size={14} />} onClick={() => addStep('decision')}>
                    Add Decision Gate
                  </Button>
                  <Button size="xs" variant="light" color="teal" leftSection={<IconBrandWhatsapp size={14} />} onClick={() => addStep('whatsapp')}>
                    Add WhatsApp Fallback
                  </Button>
                </Group>
              </Group>

              {form.steps.map((step, i) => {
                const isDecision = step.channel === 'decision' || step.nodeType === 'decision'
                const currentDay = form.steps.slice(0, i + 1).reduce((acc, s) => acc + (s.waitDaysAfterPrevious || 0), 0)
                const stepTemplates = templates.filter((t) => t.channel === (step.channel === 'whatsapp' ? 'linkedin' : step.channel))
                const otherStepOptions = [
                  { value: 'stop', label: 'Stop sequence (complete / handoff to rep)' },
                  ...form.steps
                    .map((candidate, cIdx) => ({ candidate, cIdx }))
                    .filter(({ candidate }) => candidate.id !== step.id)
                    .map(({ candidate, cIdx }) => ({
                      value: candidate.id,
                      label: formatStepOptionLabel(candidate, cIdx),
                    })),
                ]

                return (
                  <Box key={step.id} style={{ position: 'relative' }}>
                    {i < form.steps.length - 1 && (
                      <Box
                        style={{
                          position: 'absolute',
                          left: 20,
                          bottom: -12,
                          width: 2,
                          height: 16,
                          backgroundColor: 'var(--mantine-color-blue-3)',
                          zIndex: 1,
                        }}
                      />
                    )}
                    <Paper withBorder p="sm" radius="sm">
                      <Stack gap={8}>
                        <Group justify="space-between" align="center" wrap="nowrap">
                          <Group gap="xs" align="center" wrap="wrap">
                            <Badge size="sm" variant="filled" color={isDecision ? 'violet' : step.channel === 'whatsapp' ? 'teal' : 'blue'} radius="sm">
                              {isDecision ? `Decision ${i + 1}` : `Step ${i + 1}`}
                            </Badge>
                            <Badge size="sm" variant="light" color={currentDay === 0 ? 'teal' : 'gray'} radius="sm">
                              {currentDay === 0 ? 'Day 0 (Immediate)' : `Day ${currentDay} (+${step.waitDaysAfterPrevious}d wait)`}
                            </Badge>
                            {step.channel === 'email' && step.deliveryMode === 'approval_draft' && (
                              <LabelTag tone="warning" size="xs" label="Approval Required" />
                            )}
                          </Group>
                          <ActionIcon
                            color="red"
                            variant="light"
                            onClick={() => removeStep(i)}
                            aria-label={`Remove step ${i + 1}`}
                          >
                            <IconTrash size={14} />
                          </ActionIcon>
                        </Group>

                        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
                          <TextInput
                            label="Node label"
                            placeholder={isDecision ? '3-Day Reply Check' : 'Initial Outreach'}
                            value={step.label || ''}
                            onChange={(e) => updateStep(i, { label: e?.target?.value ?? e?.currentTarget?.value ?? '' })}
                          />
                          <Select
                            label="Node type / channel"
                            data={CHANNEL_OPTIONS}
                            value={step.channel}
                            onChange={(value) => {
                              if (!value) return
                              const nextChannel = value as CadenceStepChannel
                              updateStep(i, {
                                channel: nextChannel,
                                nodeType: nextChannel === 'decision' ? 'decision' : 'action',
                              })
                            }}
                            allowDeselect={false}
                          />
                          <NumberInput
                            label={isDecision ? 'Wait window before timeout (days)' : 'Days after previous node'}
                            value={step.waitDaysAfterPrevious}
                            onChange={(value) => updateStep(i, { waitDaysAfterPrevious: typeof value === 'number' ? value : 0 })}
                            min={0}
                            max={365}
                          />
                        </SimpleGrid>

                        {step.channel === 'email' && (
                          <>
                            <Select
                              label="Execution mode"
                              data={DELIVERY_MODE_OPTIONS}
                              value={step.deliveryMode || 'auto_send'}
                              onChange={(value) => updateStep(i, { deliveryMode: (value as CadenceDeliveryMode) || 'auto_send' })}
                              allowDeselect={false}
                              description={
                                step.deliveryMode === 'approval_draft'
                                  ? 'Creates an editable draft on Today & Lead Detail when due — never sent until a rep clicks Approve & Send.'
                                  : 'Sent automatically via connected Google Workspace/Gmail (or verified workspace sender) as soon as due.'
                              }
                            />
                            <Group grow wrap="wrap" align="flex-start">
                              <Select
                                label="Primary Template (Variant A)"
                                placeholder={stepTemplates.length ? 'Select a template' : 'No templates for this channel yet'}
                                data={stepTemplates.map((t) => ({ value: t.id, label: t.name }))}
                                value={step.templateId || null}
                                onChange={(value) => updateStep(i, { templateId: value || undefined })}
                                required
                                description="Required — personalizes subject & body for this email step"
                                clearable
                              />
                              <Select
                                label="Variant B Template (Optional 50/50 A/B Test)"
                                placeholder="None — send Variant A to 100% of leads"
                                data={stepTemplates
                                  .filter((t) => t.id !== step.templateId)
                                  .map((t) => ({ value: t.id, label: t.name }))}
                                value={step.variantTemplateId || null}
                                onChange={(value) => updateStep(i, { variantTemplateId: value || undefined })}
                                description="Deterministic 50/50 split across enrolled leads"
                                clearable
                              />
                            </Group>
                          </>
                        )}

                        {step.channel === 'email' && editingId && (() => {
                          const perf = variantPerf.find((p) => p.cadenceId === editingId && p.stepIndex === i)
                          if (!perf || (perf.variantA.sent === 0 && perf.variantB.sent === 0)) return null
                          return (
                            <Paper withBorder p="xs" radius="sm" bg="var(--mantine-color-gray-0)">
                              <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                                <Group gap="xs" align="center">
                                  <LabelTag tone="info" size="xs" label="A/B Split Performance" />
                                  <Text size="xs">
                                    <strong>Variant A:</strong> {perf.variantA.sent} sent · {perf.variantA.openRate}% open · {perf.variantA.replyRate}% reply
                                  </Text>
                                  <Text size="xs" c="dimmed">|</Text>
                                  <Text size="xs">
                                    <strong>Variant B:</strong> {perf.variantB.sent} sent · {perf.variantB.openRate}% open · {perf.variantB.replyRate}% reply
                                  </Text>
                                </Group>
                                {perf.winningVariant !== 'tie' && (
                                  <StatusBadge status="success" size="xs">
                                    Winner: Variant {perf.winningVariant} ({perf.replyLiftPts > 0 ? `+${perf.replyLiftPts}` : perf.replyLiftPts} pts reply lift)
                                  </StatusBadge>
                                )}
                              </Group>
                            </Paper>
                          )
                        })()}

                        {step.channel === 'whatsapp' && (
                          <Stack gap="xs">
                            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                              <Select
                                label="WhatsApp delivery mode"
                                data={[
                                  {
                                    value: 'manual_wame',
                                    label: 'Manual — create pre-filled wa.me draft task (default)',
                                  },
                                  {
                                    value: 'auto_send',
                                    label: 'Automatic — send via WhatsApp Cloud / Twilio (requires opt-in)',
                                  },
                                ]}
                                value={step.deliveryMode === 'auto_send' ? 'auto_send' : 'manual_wame'}
                                onChange={(value) =>
                                  updateStep(i, {
                                    deliveryMode: value === 'auto_send' ? 'auto_send' : 'manual_wame',
                                  })
                                }
                                description="Leads lacking WhatsApp opt-in downgrade safely to a manual wa.me task."
                              />
                              <Select
                                label="Fallback branch if contact has no phone number"
                                placeholder="Keep visible as Missing Phone manual task"
                                data={otherStepOptions}
                                value={step.onMissingChannelStepId || null}
                                onChange={(value) => updateStep(i, { onMissingChannelStepId: value || undefined })}
                                clearable
                                description="Optional step to route to automatically when phone is missing"
                              />
                            </SimpleGrid>
                            {step.deliveryMode === 'auto_send' && (
                              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                                <TextInput
                                  label="Meta approved template name (required outside 24h window)"
                                  placeholder="follow_up_v1"
                                  value={step.whatsappTemplateName || ''}
                                  onChange={(e) =>
                                    updateStep(i, {
                                      whatsappTemplateName: e?.target?.value ?? e?.currentTarget?.value ?? '',
                                    })
                                  }
                                  description="Used by Meta Cloud API when initiating outside a 24h reply window."
                                />
                                <TextInput
                                  label="Template language code"
                                  placeholder="en_US"
                                  value={step.whatsappLanguage || ''}
                                  onChange={(e) =>
                                    updateStep(i, {
                                      whatsappLanguage: e?.target?.value ?? e?.currentTarget?.value ?? '',
                                    })
                                  }
                                  description="Defaults to en_US when omitted."
                                />
                              </SimpleGrid>
                            )}
                            <TextInput
                              label="WhatsApp message body / wa.me fallback draft"
                              placeholder="Hi {first_name}, following up on my email regarding {company_name}…"
                              value={step.reminderNote || ''}
                              onChange={(e) => updateStep(i, { reminderNote: e?.target?.value ?? e?.currentTarget?.value ?? '' })}
                              description="Supports {first_name}, {contact_name}, and {company_name}; used for active 24h conversations, Twilio, and wa.me fallback."
                            />
                          </Stack>
                        )}

                        {(step.channel === 'linkedin' || step.channel === 'call' || step.channel === 'general') && (
                          <TextInput
                            label="Task instructions / reminder note"
                            placeholder="Send a personalized connection request"
                            value={step.reminderNote || ''}
                            onChange={(e) => updateStep(i, { reminderNote: e?.target?.value ?? e?.currentTarget?.value ?? '' })}
                            description="Surfaced on Today & Lead Detail when this manual step comes due"
                          />
                        )}

                        {isDecision ? (
                          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                            <Select
                              label="If contact replies (Email or WhatsApp)"
                              placeholder="Choose reply branch outcome…"
                              data={otherStepOptions}
                              value={step.onReplyStepId || null}
                              onChange={(value) => updateStep(i, { onReplyStepId: value || undefined })}
                              required
                              description="Cancels cold follow-ups and transitions here on human reply"
                              clearable
                            />
                            <Select
                              label="If no reply before wait window expires (Timeout)"
                              placeholder="Choose timeout fallback step (e.g. WhatsApp)…"
                              data={otherStepOptions}
                              value={step.onTimeoutStepId || null}
                              onChange={(value) => updateStep(i, { onTimeoutStepId: value || undefined })}
                              required
                              description="Triggered automatically once the wait window elapses without a reply"
                              clearable
                            />
                          </SimpleGrid>
                        ) : (
                          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                            <Select
                              label="Next node after this step completes"
                              placeholder={i < form.steps.length - 1 ? `Default: Step ${i + 2}` : 'Default: End of sequence'}
                              data={otherStepOptions}
                              value={step.nextStepId || null}
                              onChange={(value) => updateStep(i, { nextStepId: value || undefined })}
                              clearable
                              description="Leave blank for next row, or connect to any step / Stop"
                            />
                            <Select
                              label="When contact replies while waiting on/after this step"
                              placeholder="Default: Stop sequence on human reply"
                              data={otherStepOptions}
                              value={step.onReplyStepId || null}
                              onChange={(value) => updateStep(i, { onReplyStepId: value || undefined })}
                              clearable
                              description="Optional warm-reply branch instead of stopping immediately"
                            />
                          </SimpleGrid>
                        )}
                      </Stack>
                    </Paper>
                  </Box>
                )
              })}
              {form.steps.length === 0 && (
                <Text size="xs" c="dimmed">
                  No nodes yet. Click a preset above or add your first Email, Decision Gate, or WhatsApp Fallback node.
                </Text>
              )}
            </Stack>

            {error && <AdminFormStatus state="error" title="Couldn't save sequence" description={error} />}
            {saving && <AdminFormStatus state="loading" title="Saving…" />}

            <Group justify="flex-end" gap="xs">
              <Button variant="light" onClick={resetForm} disabled={saving}>
                Reset
              </Button>
              <Button onClick={saveCadence} loading={saving} disabled={!form.name || form.steps.length === 0}>
                {editingId ? 'Update' : 'Create'} Sequence
              </Button>
            </Group>
          </Stack>
        </Paper>

        {loading ? (
          <AdminFormStatus state="loading" title="Loading sequences" />
        ) : (
          <AdminDataTable<Cadence>
            rows={cadences}
            caption="Sales Sequences"
            columns={[
              { key: 'name', header: 'Name', rowHeader: true, width: 260 },
              {
                key: 'steps',
                header: 'Nodes & Capabilities',
                width: 240,
                accessor: (row) => {
                  const abCount = row.steps.filter((s) => s.channel === 'email' && s.variantTemplateId).length
                  const hasDecision = row.steps.some((s) => s.channel === 'decision' || s.nodeType === 'decision')
                  const hasWhatsapp = row.steps.some((s) => s.channel === 'whatsapp')
                  const hasApproval = row.steps.some((s) => s.deliveryMode === 'approval_draft')
                  return (
                    <Group gap={6} wrap="wrap">
                      <Text size="sm" fw={600}>{row.steps.length} {row.steps.length === 1 ? 'node' : 'nodes'}</Text>
                      {hasDecision && <LabelTag tone="info" size="xs" label="Branched" />}
                      {hasWhatsapp && <LabelTag tone="success" size="xs" label="wa.me" />}
                      {hasApproval && <LabelTag tone="warning" size="xs" label="Approval Draft" />}
                      {abCount > 0 && <LabelTag tone="info" size="xs" label={`${abCount} A/B`} />}
                    </Group>
                  )
                },
              },
              {
                key: 'enabled',
                header: 'Status',
                width: 160,
                accessor: (row) => (
                  <StatusBadge status={row.enabled ? 'success' : 'neutral'} size="xs">
                    {row.enabled ? 'Enabled (live)' : 'Disabled (draft)'}
                  </StatusBadge>
                ),
              },
              { key: 'enrolledCount', header: 'Leads enrolled', numeric: true, width: 140, accessor: (row) => row.enrolledCount ?? 0 },
              {
                key: 'actions',
                header: '',
                width: 160,
                align: 'end',
                accessor: (row) => (
                  <Group gap="xs" justify="flex-end">
                    <Button size="xs" variant="light" onClick={() => startEdit(row)}>
                      Edit
                    </Button>
                    <Button
                      size="xs"
                      color="red"
                      variant="light"
                      onClick={() => deleteCadence(row)}
                      loading={deletingId === row.id}
                      aria-label={`Delete sequence ${row.name}`}
                    >
                      <IconTrash size={14} />
                    </Button>
                  </Group>
                ),
              },
            ]}
            empty={<Text c="dimmed" size="sm">No sequences yet. Create your first visual sequence above.</Text>}
            getRowKey={(row) => row.id}
          />
        )}
      </Stack>
    </Box>
  )
}
