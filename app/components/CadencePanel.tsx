'use client'

import { useEffect, useState } from 'react'
import { Box, Text, Stack, Group, Button, Select, TextInput, Textarea, Paper } from '@mantine/core'
import { StatusBadge, LabelTag } from '@sovereignsquad/gds-core/client'
import { IconBrandWhatsapp, IconCheck, IconPlayerSkipForward, IconSend } from '@tabler/icons-react'
import Link from 'next/link'

type ActiveCadence = {
  cadenceId: string
  currentStepIndex: number
  stepDueAt: string
  enrolledAt: string
  waitingForTask?: boolean
  taskStepId?: string
  taskDueAt?: string
  stepChannel?: 'email' | 'linkedin' | 'call' | 'whatsapp' | 'general' | 'decision'
  reminderNote?: string
  whatsappUrl?: string
  whatsappDraftText?: string
  channelEligibilityIssue?: 'missing_phone' | 'missing_email'
  approvalRequired?: boolean
  approvalDraft?: {
    subject: string
    body: string
    toEmail?: string
    contactName?: string
  }
  preferredReplyChannel?: 'email' | 'whatsapp' | 'linkedin' | 'call'
  status?: string
} | null | undefined

type CadenceSummary = {
  id: string
  name: string
  enabled: boolean
  steps: Array<{
    channel: 'email' | 'linkedin' | 'call' | 'whatsapp' | 'general' | 'decision'
    label?: string
    deliveryMode?: 'auto_send' | 'approval_draft'
  }>
}

type Props = {
  leadId: string
  brand: string
  activeCadence: ActiveCadence
}

const CHANNEL_LABEL: Record<'email' | 'linkedin' | 'call' | 'whatsapp' | 'general' | 'decision', string> = {
  email: 'Email',
  linkedin: 'LinkedIn touch',
  call: 'Call',
  whatsapp: 'WhatsApp (wa.me)',
  general: 'General task',
  decision: 'Decision gate',
}

// Issue #124/#152 — self-fetching, matching ActivityPanel's own established
// pattern (LeadDetailModal itself makes no direct fetch() calls; a child
// component that needs its own read/write is the correct place for that,
// not the modal itself). Enroll/cancel go straight to POST/DELETE
// /api/leads/[id]/cadence rather than through the modal's onAction prop —
// that prop only ever speaks PATCH /api/leads' MODIFY protocol, a genuinely
// different endpoint/method than this feature's own REST routes.
export function CadencePanel({ leadId, brand, activeCadence: initialActiveCadence }: Props) {
  const [activeCadence, setActiveCadence] = useState<ActiveCadence>(initialActiveCadence ?? null)
  const [allCadences, setAllCadences] = useState<CadenceSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedCadenceId, setSelectedCadenceId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [draftSubject, setDraftSubject] = useState('')
  const [draftBody, setDraftBody] = useState('')

  useEffect(() => {
    setActiveCadence(initialActiveCadence ?? null)
    if (initialActiveCadence?.approvalDraft) {
      setDraftSubject(initialActiveCadence.approvalDraft.subject || '')
      setDraftBody(initialActiveCadence.approvalDraft.body || '')
    }
  }, [initialActiveCadence, leadId])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadFailed(false)
    // A refused/failed list (401/403 since issue #227 gated it) surfaces as
    // an error, not as the "no enabled cadences, build one" empty state.
    fetch(`/api/cadences?brand=${encodeURIComponent(brand)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || 'Failed to load cadences')
        return data
      })
      .then((data) => {
        if (!cancelled) setAllCadences(data.cadences || [])
      })
      .catch((err: any) => {
        if (!cancelled) {
          setAllCadences([])
          setLoadFailed(true)
          setError(err?.message || 'Failed to load cadences')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [brand, leadId])

  const enabledCadences = allCadences.filter((c) => c.enabled)
  const currentCadence = activeCadence ? allCadences.find((c) => c.id === activeCadence.cadenceId) : null
  const currentStep = currentCadence && activeCadence ? currentCadence.steps[activeCadence.currentStepIndex] : null

  async function handleEnroll() {
    if (!selectedCadenceId) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/cadence?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cadenceId: selectedCadenceId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Failed to enroll lead in cadence')
      setActiveCadence(data.activeCadence)
      setSelectedCadenceId(null)
    } catch (err: any) {
      setError(err?.message || 'Failed to enroll lead in cadence')
    } finally {
      setBusy(false)
    }
  }

  // A real, slightly destructive action (stops future automated sends for
  // this lead) — confirmed before firing, same risk-tiering as this app's
  // other destructive confirms (delete battlecard, delete cadence).
  async function handleCancel() {
    const confirmed = window.confirm('Cancel this lead’s cadence enrollment? No further automated steps will fire for it.')
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/cadence?brand=${encodeURIComponent(brand)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to cancel cadence')
      }
      setActiveCadence(null)
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel cadence')
    } finally {
      setBusy(false)
    }
  }

  async function handleCompleteTask(skipDraft = false) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/cadence/complete-step?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(skipDraft ? { action: 'skip_draft' } : {}),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Failed to complete task step')
      setActiveCadence(data.activeCadence ?? null)
    } catch (err: any) {
      setError(err?.message || 'Failed to complete task step')
    } finally {
      setBusy(false)
    }
  }

  async function handleApproveAndSendDraft() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/leads/${encodeURIComponent(leadId)}/cadence/approve-draft?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: draftSubject,
          body: draftBody,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || 'Failed to approve and send draft')
      setActiveCadence(data.activeCadence ?? null)
    } catch (err: any) {
      setError(err?.message || 'Failed to approve and send draft')
    } finally {
      setBusy(false)
    }
  }

  // Same red/orange/dimmed due-vs-overdue logic app/card.tsx already uses
  // for nextActionDueAt — copied inline rather than imported since that
  // logic isn't extracted to a shared lib/ helper anywhere in this codebase.
  const now = new Date()
  const dueAt = activeCadence ? new Date(activeCadence.stepDueAt) : null
  const dueValid = dueAt && !Number.isNaN(dueAt.getTime())
  const dueDays = dueValid ? Math.floor((dueAt!.getTime() - now.getTime()) / 86_400_000) : null
  const dueColor = dueDays !== null && dueDays < 0 ? 'red' : dueDays === 0 ? 'orange' : 'dimmed'
  const dueLabel = dueDays === null
    ? ''
    : dueDays < 0
      ? `${Math.abs(dueDays)}d overdue`
      : dueDays === 0
        ? 'Due today'
        : `Due in ${dueDays}d`

  return (
    <Box>
      <Text size="xs" c="dimmed" fw={600} mb={4}>CADENCE</Text>
      {loading ? (
        <Text size="xs" c="dimmed">Loading…</Text>
      ) : activeCadence ? (
        <Stack gap={4}>
          <Group gap="xs" wrap="wrap">
            <Text size="sm" fw={500}>{currentCadence?.name || 'Cadence details unavailable'}</Text>
            {activeCadence.preferredReplyChannel && (
              <LabelTag
                tone="success"
                size="xs"
                label={`Reply channel: ${activeCadence.preferredReplyChannel}`}
              />
            )}
          </Group>
          {currentCadence && (
            <Text size="xs" c="dimmed">
              Step {activeCadence.currentStepIndex + 1} of {currentCadence.steps.length}
              {currentStep ? ` · ${currentStep.label || CHANNEL_LABEL[currentStep.channel]}` : ''}
            </Text>
          )}
          {dueValid && <Text size="xs" c={dueColor}>{dueLabel}</Text>}
          {activeCadence.waitingForTask && activeCadence.approvalRequired && activeCadence.approvalDraft ? (
            <Paper withBorder p="xs" radius="sm" mt={4}>
              <Stack gap="xs">
                <Group justify="space-between" align="center">
                  <StatusBadge size="xs" status="warning">Approval Draft Waiting</StatusBadge>
                  {activeCadence.approvalDraft.toEmail && (
                    <Text size="xs" c="dimmed">To: {activeCadence.approvalDraft.toEmail}</Text>
                  )}
                </Group>
                <TextInput
                  size="xs"
                  label="Subject"
                  value={draftSubject}
                  onChange={(e) => setDraftSubject(e.currentTarget.value)}
                />
                <Textarea
                  size="xs"
                  label="Draft Body"
                  minRows={3}
                  maxRows={8}
                  autosize
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.currentTarget.value)}
                />
                <Group gap="xs">
                  <Button
                    size="xs"
                    color="teal"
                    leftSection={<IconSend size={13} />}
                    loading={busy}
                    disabled={!draftSubject.trim() || !draftBody.trim()}
                    onClick={handleApproveAndSendDraft}
                  >
                    Approve & Send
                  </Button>
                  <Button
                    size="xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<IconPlayerSkipForward size={13} />}
                    loading={busy}
                    onClick={() => handleCompleteTask(true)}
                  >
                    Skip Without Sending
                  </Button>
                </Group>
              </Stack>
            </Paper>
          ) : activeCadence.waitingForTask ? (
            <Stack gap={6} mt={4}>
              {activeCadence.channelEligibilityIssue === 'missing_phone' && (
                <StatusBadge size="xs" status="warning">
                  Missing phone — WhatsApp fallback requires manual outreach
                </StatusBadge>
              )}
              <Group gap="xs" wrap="wrap">
                <Text size="xs" fw={600} c="orange">Task action required</Text>
                {activeCadence.whatsappUrl && (
                  <Button
                    size="xs"
                    component="a"
                    href={activeCadence.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    color="teal"
                    variant="light"
                    leftSection={<IconBrandWhatsapp size={14} />}
                  >
                    Open WhatsApp Draft
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="filled"
                  color="blue"
                  leftSection={<IconCheck size={13} />}
                  onClick={() => handleCompleteTask(false)}
                  loading={busy}
                >
                  Complete Task
                </Button>
              </Group>
            </Stack>
          ) : null}
          <Group gap="xs" mt={4}>
            <Button size="xs" variant="subtle" color="gray" onClick={handleCancel} loading={busy}>
              Cancel cadence
            </Button>
          </Group>
        </Stack>
      ) : loadFailed ? null : enabledCadences.length === 0 ? (
        <Text size="xs" c="dimmed">
          No enabled cadences for this brand yet. <Link href={`/outreach/cadences/${brand}`}>Build one</Link> to enroll leads.
        </Text>
      ) : (
        <Group align="flex-end" gap="xs">
          <Select
            size="xs"
            placeholder="Select a cadence"
            data={enabledCadences.map((c) => ({ value: c.id, label: c.name }))}
            value={selectedCadenceId}
            onChange={setSelectedCadenceId}
            style={{ flex: 1 }}
          />
          <Button size="xs" variant="light" onClick={handleEnroll} loading={busy} disabled={!selectedCadenceId}>
            Enroll
          </Button>
        </Group>
      )}
      {error && <Text size="xs" c="red" mt={4}>{error}</Text>}
    </Box>
  )
}
