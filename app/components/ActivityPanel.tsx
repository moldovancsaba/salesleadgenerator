'use client'
import { formatSafeDateTime, formatSafeTime } from '@/lib/format-date';

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Box, Text, Stack, Loader, Group, Button, Select, NumberInput, Textarea, Tooltip } from '@mantine/core'
import { StatusBadge, LabelTag } from '@sovereignsquad/gds-core/client'
import { showNotification } from '@mantine/notifications'
import { IconInbox, IconSparkles, IconPlus } from '@tabler/icons-react'
import {
  analyzeTranscript,
  type BattlecardForAnalysis,
  type TranscriptAnalysisResult,
} from '@/lib/transcript-intelligence'

// Issue #200 — closed set, mirrors app/lib/activity-log-store.ts's own
// CallDisposition (not imported directly — this file already keeps its own
// local ActivityEntry type independent of the server module, same as
// before this change).
const CALL_DISPOSITIONS = ['connected', 'voicemail', 'no-answer', 'busy', 'wrong-number', 'not-interested'] as const
type CallDisposition = typeof CALL_DISPOSITIONS[number]
const DISPOSITION_LABEL: Record<CallDisposition, string> = {
  connected: 'Connected',
  voicemail: 'Voicemail',
  'no-answer': 'No answer',
  busy: 'Busy',
  'wrong-number': 'Wrong number',
  'not-interested': 'Not interested',
}

type ActivityEntry = {
  id: string
  type: 'email-outbound' | 'email-inbound' | 'note' | 'system' | 'call' | 'meeting-scheduled' | 'whatsapp' | 'imessage' | 'sms'
  direction: 'outbound' | 'inbound' | null
  subject?: string
  bodyExcerpt?: string
  source: 'inbound-webhook' | 'manual' | 'outreach-log' | 'gmail-sync' | 'calendar-sync'
  createdAt: string
  callDisposition?: CallDisposition
  callDurationMinutes?: number
  loggedBy?: string
  dealId?: string
  dealLabel?: string
  meetingStartAt?: string
  meetingEndAt?: string
  meetingBookedByEmail?: string
  emailStatus?: string
  cancelReasonLabel?: string
  replyClass?: string
  openCount?: number
  clickCount?: number
  isHistorical?: boolean
}

function getEmailStatusVariant(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  switch (status) {
    case 'bounced':
      return 'danger';
    case 'replied':
    case 'opened':
      return 'success';
    case 'scheduled':
      return 'warning';
    case 'clicked':
    case 'sent':
      return 'info';
    default:
      return 'neutral';
  }
}

const EMAIL_STATUS_LABEL: Record<string, string> = {
  cancelled: 'Cancelled',
  bounced: 'Bounced',
  replied: 'Replied',
  clicked: 'Clicked',
  opened: 'Opened',
  sent: 'Sent',
  scheduled: 'Scheduled',
}

type ActivityContact = { name?: string; email?: string; phone?: string }

export type ActivityDeal = {
  id: string
  label?: string
  value?: number
  currency?: string
}

// Mirrors lib/contacts.ts's contactKey() exactly (name+phone, else
// name+email, else bare name, all lowercased) — duplicated rather than
// imported so this client component never pulls in lib/contacts.ts's own
// server-oriented dependency chain (title-normalization, field-verifications,
// etc.). lead.contacts[] returned by the API is already normalized/deduped
// server-side, so this reduction is safe to compute directly on it.
function computeContactKey(c: ActivityContact): string {
  const name = (c.name || '').toLowerCase().trim()
  if (!name) return ''
  if (c.phone) return `${name}|${c.phone}`
  if (c.email) return `${name}|${c.email.toLowerCase()}`
  return name
}

// Issue #142 — a suggested contacts[] update from a matched inbound reply's
// signature block. Never auto-applied; accept/reject are the only way its
// fields ever reach contacts[].
type ContactSuggestion = {
  id: string
  matchedContactKey: string
  current: { name?: string; title?: string; phone?: string }
  suggested: { name?: string; title?: string; phone?: string }
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: string
}

const SUGGESTION_FIELD_LABEL: Record<string, string> = { name: 'Name', title: 'Title', phone: 'Phone' }

type Props = {
  leadId: string
  brand: string
  // Issue #200 — the lead's current contacts[], for the "who did you call"
  // picker. Optional so this component's existing two call sites that don't
  // pass it (if any) keep compiling; the picker/button simply behaves as
  // the zero-contacts case (disabled) when omitted.
  contacts?: ActivityContact[]
  deals?: ActivityDeal[]
  refreshKey?: number
  onOpenCompose?: () => void
  onContactUpdated?: () => void
  onAddChecklistItem?: (text: string) => Promise<void>
  onSetFollowUpNote?: (note: string) => Promise<void>
}

const TYPE_LABEL: Record<ActivityEntry['type'], string> = {
  'email-outbound': 'Outbound email',
  'email-inbound': 'Inbound reply',
  note: 'Note',
  system: 'System',
  call: 'Call',
  'meeting-scheduled': 'Meeting scheduled',
  whatsapp: 'WhatsApp',
  imessage: 'iMessage',
  sms: 'SMS',
}

// Issue #140 — the first genuinely unified per-lead activity timeline in this
// app. Self-fetching, matching app/outreach/compose-modal.tsx's own
// established pattern (LeadDetailModal itself makes no direct fetch() calls
// — every data mutation there goes through the onAction/onDelete/onUpdated
// callback props its parent supplies; a child component that needs its own
// read is the correct place for that fetch, not the modal itself). Mounted
// unconditionally inside LeadDetailModal's content, which only ever renders
// while the modal is open (LeadDetailModal returns null when !opened), so
// this naturally only fetches while the lead detail is actually visible.
export function ActivityPanel({
  leadId,
  brand,
  contacts = [],
  deals = [],
  refreshKey = 0,
  onOpenCompose,
  onContactUpdated,
  onAddChecklistItem,
  onSetFollowUpNote,
}: Props) {
  const [activity, setActivity] = useState<ActivityEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([])
  const [resolvingState, setResolvingState] = useState<{ id: string; action: 'ACCEPT' | 'REJECT' } | null>(null)
  const [showHistorical, setShowHistorical] = useState(false)
  const [historicalCount, setHistoricalCount] = useState(0)
  const [syncingGmail, setSyncingGmail] = useState(false)

  // Call & Meeting Transcript Analyzer (issue #281)
  const [analyzerOpen, setAnalyzerOpen] = useState(false)
  const [transcriptInput, setTranscriptInput] = useState('')
  const [battlecards, setBattlecards] = useState<BattlecardForAnalysis[]>([])
  const [analysisResult, setAnalysisResult] = useState<TranscriptAnalysisResult | null>(null)
  const [savingTranscriptNote, setSavingTranscriptNote] = useState(false)

  // Deal association state (predecessor CRM roadmap §CRM line 20)
  const [callDealId, setCallDealId] = useState<string | null>(null)
  const [noteDealId, setNoteDealId] = useState<string | null>(null)
  const [selectedDealFilter, setSelectedDealFilter] = useState<string | null>(null)

  // Issue #200 — manual call-logging form state, kept inline in this same
  // component (a 4-field form, well within what one component can hold
  // clearly) rather than a sibling component, so this stays the one place
  // that owns and refreshes activity[] after a submit — a second component
  // would need its own callback wiring back into this one for that.
  const [callFormOpen, setCallFormOpen] = useState(false)
  const [callContactKey, setCallContactKey] = useState<string | null>(null)
  const [callDisposition, setCallDisposition] = useState<CallDisposition | null>(null)
  const [callDuration, setCallDuration] = useState<number | ''>('')
  const [callNotes, setCallNotes] = useState('')
  const [callFieldErrors, setCallFieldErrors] = useState<{ contact?: string; disposition?: string; duration?: string }>({})
  const [loggingCall, setLoggingCall] = useState(false)
  const contactSelectRef = useRef<HTMLInputElement>(null)
  const dispositionSelectRef = useRef<HTMLInputElement>(null)
  const durationInputRef = useRef<HTMLInputElement>(null)

  // Internal note logging form state
  const [noteFormOpen, setNoteFormOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [loggingNote, setLoggingNote] = useState(false)
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null)

  const contactOptions = contacts
    .map((c) => ({ value: computeContactKey(c), label: c.name || c.email || c.phone || 'Unnamed contact' }))
    .filter((o) => o.value)

  const dealSelectOptions = [
    { value: '', label: 'General / All deals' },
    ...deals.map((d) => ({
      value: d.id,
      label: d.label
        ? `${d.label} (${d.currency || '$'}${Math.round(d.value || 0).toLocaleString()})`
        : `Deal ${d.id.slice(0, 8)} (${d.currency || '$'}${Math.round(d.value || 0).toLocaleString()})`,
    })),
  ]

  function loadActivity(includeHist = showHistorical) {
    setLoading(true)
    setError(null)
    return fetch(`/api/leads/${encodeURIComponent(leadId)}/activity?brand=${encodeURIComponent(brand)}&includeHistorical=${includeHist}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load activity (${res.status})`)
        return res.json()
      })
      .then((data) => {
        setActivity(data.activity || [])
        setHistoricalCount(data.historicalCount || 0)
      })
      .catch((err) => {
        setError(err?.message || 'Failed to load activity')
      })
      .finally(() => {
        setLoading(false)
      })
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(`/api/leads/${encodeURIComponent(leadId)}/activity?brand=${encodeURIComponent(brand)}&includeHistorical=${showHistorical}`)
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load activity (${res.status})`)
        return res.json()
      })
      .then((data) => {
        if (!cancelled) {
          setActivity(data.activity || [])
          setHistoricalCount(data.historicalCount || 0)
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Failed to load activity')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [leadId, brand, showHistorical, refreshKey])

  useEffect(() => {
    let cancelled = false
    fetch(`/api/contact-suggestions?leadId=${encodeURIComponent(leadId)}&brand=${encodeURIComponent(brand)}`)
      .then((res) => (res.ok ? res.json() : { suggestions: [] }))
      .then((data) => {
        if (!cancelled) setSuggestions(data.suggestions || [])
      })
      .catch(() => {
        // Non-fatal — the activity timeline above is the primary content;
        // a failed suggestions fetch just means no badge shows this pass.
      })
    return () => { cancelled = true }
  }, [leadId, brand])

  useEffect(() => {
    if (!analyzerOpen || battlecards.length > 0) return
    let cancelled = false
    fetch(`/api/battlecards?brand=${encodeURIComponent(brand)}`)
      .then((res) => (res.ok ? res.json() : { battlecards: [] }))
      .then((data) => {
        if (!cancelled && Array.isArray(data.battlecards)) {
          setBattlecards(data.battlecards)
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [analyzerOpen, brand, battlecards.length])

  function handleRunTranscriptAnalysis() {
    const res = analyzeTranscript(transcriptInput, battlecards)
    setAnalysisResult(res)
  }

  function handleSaveTranscriptAsNote() {
    const trimmed = transcriptInput.trim()
    if (!trimmed) return
    setSavingTranscriptNote(true)
    fetch(`/api/leads/${encodeURIComponent(leadId)}/activity?brand=${encodeURIComponent(brand)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'note',
        text: `[Call / Meeting Transcript]\n${trimmed}`,
      }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('Failed to save transcript note')
        showNotification({ message: 'Transcript saved to activity timeline', color: 'teal' })
        loadActivity()
      })
      .catch((err) => {
        showNotification({ message: err?.message || 'Failed to save transcript', color: 'red' })
      })
      .finally(() => setSavingTranscriptNote(false))
  }

  function resolveSuggestion(id: string, action: 'ACCEPT' | 'REJECT') {
    setResolvingState({ id, action })
    fetch(`/api/contact-suggestions/${encodeURIComponent(id)}?brand=${encodeURIComponent(brand)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(data?.error || `Failed to ${action.toLowerCase()} suggestion (${res.status})`)
        }
        setSuggestions((prev) => prev.filter((s) => s.id !== id))
        showNotification({
          message: action === 'ACCEPT' ? 'Contact details updated' : 'Suggestion dismissed',
          color: action === 'ACCEPT' ? 'teal' : 'gray',
        })
        if (action === 'ACCEPT') {
          onContactUpdated?.()
        }
      })
      .catch((err) => {
        showNotification({
          message: err?.message || `Failed to ${action.toLowerCase()} suggestion`,
          color: 'red',
          autoClose: 5000,
        })
      })
      .finally(() => setResolvingState(null))
  }

  // Issue #200 — server re-validates contactKey/disposition/duration
  // regardless; this client-side pass exists only so a rep gets immediate,
  // field-level feedback and focus moves to the first invalid field,
  // per this issue's own Accessibility requirement.
  function handleLogCall() {
    const errors: typeof callFieldErrors = {}
    if (!callContactKey) errors.contact = 'Select who you called'
    if (!callDisposition) errors.disposition = 'Select an outcome'
    if (callDuration !== '' && (typeof callDuration !== 'number' || !Number.isFinite(callDuration) || callDuration <= 0)) {
      errors.duration = 'Duration must be a positive number'
    }
    setCallFieldErrors(errors)
    if (errors.contact) { contactSelectRef.current?.focus(); return }
    if (errors.disposition) { dispositionSelectRef.current?.focus(); return }
    if (errors.duration) { durationInputRef.current?.focus(); return }

    setLoggingCall(true)
    fetch(`/api/leads/${encodeURIComponent(leadId)}/activity?brand=${encodeURIComponent(brand)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contactKey: callContactKey,
        disposition: callDisposition,
        durationMinutes: callDuration === '' ? undefined : callDuration,
        notes: callNotes || undefined,
        dealId: callDealId || undefined,
      }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data.error || `Failed to log call (${res.status})`)
        }
        return res.json()
      })
      .then(() => {
        showNotification({ message: 'Call logged.', color: 'teal' })
        setCallFormOpen(false)
        setCallContactKey(null)
        setCallDisposition(null)
        setCallDuration('')
        setCallNotes('')
        setCallDealId(null)
        setCallFieldErrors({})
        loadActivity()
      })
      .catch((err) => {
        // Entered values are deliberately preserved (not cleared) on
        // failure — the rep shouldn't have to retype after a transient
        // network/server error.
        showNotification({ message: err?.message || 'Failed to log call', color: 'red', autoClose: 5000 })
      })
      .finally(() => setLoggingCall(false))
  }

  function handleSaveNote() {
    const trimmed = noteText.trim()
    if (!trimmed) {
      setNoteError('Note text is required')
      noteTextareaRef.current?.focus()
      return
    }
    setNoteError(null)
    setLoggingNote(true)

    fetch(`/api/leads/${encodeURIComponent(leadId)}/activity?brand=${encodeURIComponent(brand)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'note',
        text: trimmed,
        dealId: noteDealId || undefined,
      }),
    })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          throw new Error(data.error || `Failed to save note (${res.status})`)
        }
        return res.json()
      })
      .then(() => {
        showNotification({ message: 'Note saved.', color: 'teal' })
        setNoteFormOpen(false)
        setNoteText('')
        setNoteDealId(null)
        setNoteError(null)
        loadActivity()
      })
      .catch((err) => {
        showNotification({ message: err?.message || 'Failed to save note', color: 'red', autoClose: 5000 })
      })
      .finally(() => setLoggingNote(false))
  }

  async function handleSyncGmail() {
    setSyncingGmail(true)
    try {
      const res = await fetch(`/api/user/integrations/gmail/sync?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.ok) {
        const msg = data.ingested > 0
          ? `Synced ${data.ingested} new message${data.ingested === 1 ? '' : 's'} from your Gmail inbox.`
          : 'Gmail inbox checked — no new correspondence for this lead.'
        showNotification({ message: msg, color: 'teal' })
        loadActivity()
      } else {
        showNotification({ message: data.error || 'Connect Gmail in Email & Integrations to sync correspondence.', color: 'orange' })
      }
    } catch {
      showNotification({ message: 'Could not reach server to sync Gmail.', color: 'red' })
    } finally {
      setSyncingGmail(false)
    }
  }

  return (
    <Box>
      {suggestions.length > 0 && (
        <Box mb="sm">
          <Text size="xs" c="dimmed" fw={600} mb={4}>SUGGESTED CONTACT UPDATES</Text>
          <Stack gap="xs">
            {suggestions.map((s) => (
              <Box key={s.id} p="xs" style={{ border: '1px solid var(--mantine-color-yellow-4)', borderRadius: 6, background: 'var(--mantine-color-yellow-0)' }}>
                <Stack gap={2} mb="xs">
                  {(Object.keys(s.suggested) as Array<keyof typeof s.suggested>).map((field) => (
                    <Text size="xs" key={field}>
                      <Text span fw={600}>{SUGGESTION_FIELD_LABEL[field] || field}:</Text>{' '}
                      {s.current[field] ? <Text span td="line-through" c="dimmed">{s.current[field]}</Text> : null}{' '}
                      {s.current[field] ? '→ ' : ''}{s.suggested[field]}
                    </Text>
                  ))}
                </Stack>
                <Group gap="xs">
                  <Button
                    size="xs"
                    className="card-action-accept"
                    loading={resolvingState?.id === s.id && resolvingState.action === 'ACCEPT'}
                    disabled={resolvingState !== null}
                    onClick={() => resolveSuggestion(s.id, 'ACCEPT')}
                  >
                    Accept
                  </Button>
                  <Button
                    size="xs"
                    className="card-action-decline"
                    loading={resolvingState?.id === s.id && resolvingState.action === 'REJECT'}
                    disabled={resolvingState !== null}
                    onClick={() => resolveSuggestion(s.id, 'REJECT')}
                  >
                    Reject
                  </Button>
                </Group>
              </Box>
            ))}
          </Stack>
        </Box>
      )}
      <Group justify="space-between" align="center" mb={4} wrap="wrap">
        <Group gap="xs" align="center">
          <Text size="xs" c="dimmed" fw={600}>ACTIVITY</Text>
          {deals.length > 0 && (
            <Select
              size="xs"
              placeholder="All deals"
              data={[{ value: '', label: 'All deals' }, ...deals.map((d) => ({ value: d.id, label: d.label || `Deal ${d.id.slice(0, 8)}` }))]}
              value={selectedDealFilter || ''}
              onChange={(val) => setSelectedDealFilter(val || null)}
              clearable
              style={{ width: 130 }}
              aria-label="Filter activity by deal"
            />
          )}
        </Group>
        <Group gap="xs">
          {onOpenCompose && (
            <Button
              size="xs"
              variant="light"
              color="indigo"
              onClick={onOpenCompose}
            >
              Compose / Log Outreach
            </Button>
          )}
          <Button
            size="xs"
            variant="light"
            color="indigo"
            component={Link}
            href={`/inbox/${encodeURIComponent(brand)}?search=${encodeURIComponent(leadId)}`}
            leftSection={<IconInbox size={14} />}
          >
            Open in Inbox
          </Button>
          <Button
            size="xs"
            variant="light"
            color="teal"
            loading={syncingGmail}
            onClick={handleSyncGmail}
          >
            Sync Gmail
          </Button>
          <Button
            size="xs"
            variant="light"
            color="yellow"
            onClick={() => { setNoteFormOpen((v) => !v); setCallFormOpen(false); setAnalyzerOpen(false); }}
          >
            Add note
          </Button>
          <Button
            size="xs"
            variant="light"
            color="grape"
            leftSection={<IconSparkles size={13} />}
            onClick={() => { setAnalyzerOpen((v) => !v); setNoteFormOpen(false); setCallFormOpen(false); }}
          >
            Analyze Call Notes
          </Button>
          {/* Issue #200 — disabled with a reason (not hidden) when the lead
              has zero contacts, per CLAUDE.md Rule 7: no live-looking control
              that would just open a form with an unusable, empty picker. */}
          <Tooltip label="Add a contact to this lead first" disabled={contactOptions.length > 0}>
            <Button
              size="xs"
              variant="light"
              disabled={contactOptions.length === 0}
              onClick={() => { setCallFormOpen((v) => !v); setNoteFormOpen(false); setAnalyzerOpen(false); }}
            >
              Log a call
            </Button>
          </Tooltip>
        </Group>
      </Group>

      {analyzerOpen && (
        <Box
          mb="sm"
          p="xs"
          style={{
            border: '1px solid var(--gds-border-card, var(--mantine-color-gray-3))',
            borderRadius: 6,
            backgroundColor: 'var(--gds-bg-card)',
          }}
        >
          <Stack gap="xs">
            <Text size="xs" fw={600}>
              Call &amp; Meeting Transcript Intelligence
            </Text>
            <Text size="xs" c="dimmed">
              Paste raw meeting notes or a call transcript to automatically surface competitor Battlecards, action items, budget/timeline signals, and objections.
            </Text>
            <Textarea
              placeholder="Paste call notes or transcript here (e.g. 'Spoke with Commercial Director. They are comparing us with Hudl. Budget is €30k for Q3. I will send the ROI deck tomorrow…')"
              value={transcriptInput}
              onChange={(e) => setTranscriptInput(e.currentTarget.value)}
              minRows={3}
              maxRows={8}
              autosize
            />
            <Group gap="xs">
              <Button
                size="xs"
                color="indigo"
                leftSection={<IconSparkles size={13} />}
                disabled={!transcriptInput.trim()}
                onClick={handleRunTranscriptAnalysis}
              >
                Extract Signals &amp; Battlecards
              </Button>
              <Button
                size="xs"
                variant="light"
                color="teal"
                loading={savingTranscriptNote}
                disabled={!transcriptInput.trim()}
                onClick={handleSaveTranscriptAsNote}
              >
                Save to Timeline
              </Button>
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                onClick={() => {
                  setAnalyzerOpen(false);
                  setAnalysisResult(null);
                }}
              >
                Close
              </Button>
            </Group>

            {analysisResult && (
              <Stack gap="xs" mt="xs">
                <Group gap="xs">
                  <Text size="xs" fw={600}>
                    Detected Sentiment:
                  </Text>
                  <StatusBadge
                    size="xs"
                    status={
                      analysisResult.sentiment === 'positive'
                        ? 'success'
                        : analysisResult.sentiment === 'cautious'
                          ? 'warning'
                          : 'info'
                    }
                  >
                    {analysisResult.sentiment.toUpperCase()}
                  </StatusBadge>
                </Group>

                {analysisResult.matchedBattlecards.length > 0 && (
                  <Box>
                    <Text size="xs" fw={600} mb={4}>
                      Matched Competitor Battlecards ({analysisResult.matchedBattlecards.length})
                    </Text>
                    <Stack gap={4}>
                      {analysisResult.matchedBattlecards.map((bc) => (
                        <Box
                          key={bc.battlecardId}
                          p="xs"
                          style={{
                            border: '1px solid var(--gds-border-card)',
                            borderRadius: 6,
                          }}
                        >
                          <Group gap="xs" mb={2}>
                            <StatusBadge size="xs" status="warning">
                              Competitor: {bc.competitorName}
                            </StatusBadge>
                          </Group>
                          <Text size="xs">{bc.positioningSummary}</Text>
                          {bc.topObjectionRebuttal && (
                            <Text size="xs" c="dimmed" mt={2}>
                              <Text span fw={600}>Rebuttal:</Text> {bc.topObjectionRebuttal.response}
                            </Text>
                          )}
                        </Box>
                      ))}
                    </Stack>
                  </Box>
                )}

                {analysisResult.actionItems.length > 0 && (
                  <Box>
                    <Text size="xs" fw={600} mb={4}>
                      Extracted Action Items ({analysisResult.actionItems.length})
                    </Text>
                    <Stack gap={4}>
                      {analysisResult.actionItems.map((act, idx) => (
                        <Group key={idx} justify="space-between" wrap="nowrap" gap="xs">
                          <Text size="xs" style={{ flex: 1 }}>
                            • {act}
                          </Text>
                          <Group gap={4} wrap="nowrap">
                            {onAddChecklistItem && (
                              <Button
                                size="compact-xs"
                                variant="light"
                                leftSection={<IconPlus size={11} />}
                                onClick={() => onAddChecklistItem(act)}
                              >
                                Checklist
                              </Button>
                            )}
                            {onSetFollowUpNote && (
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                onClick={() => onSetFollowUpNote(act)}
                              >
                                Set Follow-up
                              </Button>
                            )}
                          </Group>
                        </Group>
                      ))}
                    </Stack>
                  </Box>
                )}

                {analysisResult.signals.length > 0 && (
                  <Box>
                    <Text size="xs" fw={600} mb={4}>
                      Commercial &amp; Qualification Signals
                    </Text>
                    <Stack gap={4}>
                      {analysisResult.signals.map((sig, idx) => (
                        <Group key={idx} gap="xs" wrap="nowrap">
                          <LabelTag
                            size="xs"
                            tone={
                              sig.category === 'budget' || sig.category === 'buying_intent'
                                ? 'success'
                                : sig.category === 'objection'
                                  ? 'warning'
                                  : 'info'
                            }
                            label={sig.category.replace('_', ' ').toUpperCase()}
                          />
                          <Text size="xs" c="dimmed" style={{ flex: 1 }}>
                            {sig.snippet}
                          </Text>
                        </Group>
                      ))}
                    </Stack>
                  </Box>
                )}

                {analysisResult.matchedBattlecards.length === 0 &&
                  analysisResult.actionItems.length === 0 &&
                  analysisResult.signals.length === 0 && (
                    <Text size="xs" c="dimmed">
                      No specific competitor names, action verbs, or budget/timeline signals detected in this excerpt.
                    </Text>
                  )}
              </Stack>
            )}
          </Stack>
        </Box>
      )}

      {noteFormOpen && (
        <Box mb="sm" p="xs" style={{ border: '1px solid var(--mantine-color-yellow-4)', borderRadius: 6, background: 'var(--mantine-color-yellow-0)' }}>
          <Stack gap="xs">
            <Textarea
              ref={noteTextareaRef}
              label="Internal note"
              placeholder="Record context, meeting recap, or next steps for this lead…"
              value={noteText}
              onChange={(e) => { setNoteText(e.currentTarget.value); if (noteError) setNoteError(null); }}
              error={noteError}
              aria-label="Lead note content"
              autosize
              minRows={2}
              maxRows={8}
              required
            />
            {deals.length > 0 && (
              <Select
                label="Associated deal (optional)"
                placeholder="General / All deals"
                data={dealSelectOptions}
                value={noteDealId || ''}
                onChange={(val) => setNoteDealId(val || null)}
                clearable
                aria-label="Associated deal for note"
              />
            )}
            <Group gap="xs">
              <Button size="xs" color="yellow" loading={loggingNote} onClick={handleSaveNote}>Save note</Button>
              <Button size="xs" variant="subtle" color="gray" disabled={loggingNote} onClick={() => { setNoteFormOpen(false); setNoteError(null); }}>Cancel</Button>
            </Group>
          </Stack>
        </Box>
      )}

      {callFormOpen && (
        <Box mb="sm" p="xs" style={{ border: '1px solid var(--mantine-color-gray-3)', borderRadius: 6 }}>
          <Stack gap="xs">
            <Select
              ref={contactSelectRef}
              label="Contact"
              placeholder="Who did you call?"
              data={contactOptions}
              value={callContactKey}
              onChange={(v) => { setCallContactKey(v); setCallFieldErrors((e) => ({ ...e, contact: undefined })) }}
              error={callFieldErrors.contact}
              aria-label="Contact called"
              required
            />
            <Select
              ref={dispositionSelectRef}
              label="Outcome"
              placeholder="Select an outcome"
              data={CALL_DISPOSITIONS.map((d) => ({ value: d, label: DISPOSITION_LABEL[d] }))}
              value={callDisposition}
              onChange={(v) => { setCallDisposition(v as CallDisposition | null); setCallFieldErrors((e) => ({ ...e, disposition: undefined })) }}
              error={callFieldErrors.disposition}
              aria-label="Call outcome"
              required
            />
            <NumberInput
              ref={durationInputRef}
              label="Duration (minutes)"
              placeholder="Optional"
              min={1}
              value={callDuration}
              onChange={(v) => { setCallDuration(typeof v === 'number' ? v : ''); setCallFieldErrors((e) => ({ ...e, duration: undefined })) }}
              error={callFieldErrors.duration}
              aria-label="Call duration in minutes"
            />
            {deals.length > 0 && (
              <Select
                label="Associated deal (optional)"
                placeholder="General / All deals"
                data={dealSelectOptions}
                value={callDealId || ''}
                onChange={(val) => setCallDealId(val || null)}
                clearable
                aria-label="Associated deal for call"
              />
            )}
            <Textarea
              label="Notes"
              placeholder="Optional"
              value={callNotes}
              onChange={(e) => setCallNotes(e.currentTarget.value)}
              aria-label="Call notes"
              autosize
              minRows={2}
            />
            <Group gap="xs">
              <Button size="xs" color="teal" loading={loggingCall} onClick={handleLogCall}>Save call</Button>
              <Button size="xs" variant="subtle" color="gray" disabled={loggingCall} onClick={() => setCallFormOpen(false)}>Cancel</Button>
            </Group>
          </Stack>
        </Box>
      )}

      {historicalCount > 0 && (
        <Box
          mb="xs"
          p="xs"
          style={{
            border: '1px solid var(--mantine-color-gray-3)',
            borderRadius: 6,
            background: 'var(--mantine-color-gray-0)',
          }}
        >
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Text size="xs" c="dimmed">
              {showHistorical
                ? `Showing ${historicalCount} older message${historicalCount === 1 ? '' : 's'} prior to lead creation`
                : `${historicalCount} older message${historicalCount === 1 ? '' : 's'} prior to lead creation hidden`}
            </Text>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              onClick={() => setShowHistorical((v) => !v)}
              aria-expanded={showHistorical}
              aria-label={showHistorical ? 'Hide historical pre-lead correspondence' : 'Show historical pre-lead correspondence'}
            >
              {showHistorical ? 'Hide' : 'Show'}
            </Button>
          </Group>
        </Box>
      )}

      {loading ? (
        <Group gap="xs"><Loader size="xs" /><Text size="xs" c="dimmed">Loading…</Text></Group>
      ) : error ? (
        <Text size="xs" c="red">{error}</Text>
      ) : (selectedDealFilter ? activity.filter((a) => a.dealId === selectedDealFilter) : activity).length === 0 ? (
        <Text size="xs" c="dimmed">{selectedDealFilter ? 'No activity associated with this deal yet.' : 'No activity yet.'}</Text>
      ) : (
        <Stack gap="xs">
          {(selectedDealFilter ? activity.filter((a) => a.dealId === selectedDealFilter) : activity).map((entry) => (
            <Box key={entry.id} p="xs" style={{ border: '1px solid var(--gds-border-card, var(--mantine-color-gray-3))', borderRadius: 6 }}>
              <Group justify="space-between" gap="xs" wrap="nowrap">
                <Group gap={4}>
                  <LabelTag
                    tone={
                      entry.type === 'whatsapp'
                        ? 'success'
                        : entry.type === 'imessage' || entry.type === 'sms'
                        ? 'info'
                        : entry.direction === 'inbound'
                        ? 'success'
                        : entry.type === 'call'
                        ? 'warning'
                        : 'info'
                    }
                    size="xs"
                    label={TYPE_LABEL[entry.type] || entry.type}
                  />
                  {entry.source === 'gmail-sync' && (
                    <LabelTag tone="neutral" size="xs" label="Gmail" />
                  )}
                  {entry.isHistorical && (
                    <LabelTag tone="neutral" size="xs" label="Historical" />
                  )}
                  {(entry.dealLabel || entry.dealId) && (
                    <LabelTag tone="info" size="xs" label={entry.dealLabel || `Deal ${entry.dealId?.slice(0, 8)}`} />
                  )}
                  {entry.callDisposition && (
                    <LabelTag tone="neutral" size="xs" label={DISPOSITION_LABEL[entry.callDisposition]} />
                  )}
                  {entry.emailStatus && (
                    <StatusBadge size="xs" status={getEmailStatusVariant(entry.emailStatus)}>
                      {EMAIL_STATUS_LABEL[entry.emailStatus] || entry.emailStatus}
                    </StatusBadge>
                  )}
                  {entry.cancelReasonLabel && (
                    <StatusBadge size="xs" status="danger">
                      {entry.cancelReasonLabel}
                    </StatusBadge>
                  )}
                  {entry.replyClass === 'out_of_office' && (
                    <StatusBadge size="xs" status="warning" withIcon>
                      Out of office
                    </StatusBadge>
                  )}
                </Group>
                <Text size="xs" c="dimmed">{formatSafeDateTime(entry.createdAt)}</Text>
              </Group>
              {entry.subject && <Text size="sm" fw={500} mt={2}>{entry.subject}</Text>}
              {entry.bodyExcerpt && (
                <Text
                  size="xs"
                  c={entry.type === 'note' ? undefined : 'dimmed'}
                  mt={2}
                  style={entry.type === 'note' ? { whiteSpace: 'pre-wrap' } : undefined}
                  lineClamp={entry.type === 'note' ? undefined : 2}
                >
                  {entry.bodyExcerpt}
                </Text>
              )}
              {entry.type === 'note' && entry.loggedBy && (
                <Text size="xs" c="dimmed" mt={2}>
                  Added by {entry.loggedBy}
                </Text>
              )}
              {entry.type === 'call' && (
                <Text size="xs" c="dimmed" mt={2}>
                  {entry.callDurationMinutes ? `${entry.callDurationMinutes} min` : null}
                  {entry.callDurationMinutes && entry.loggedBy ? ' · ' : null}
                  {entry.loggedBy ? `Logged by ${entry.loggedBy}` : null}
                </Text>
              )}
              {entry.type === 'meeting-scheduled' && entry.meetingStartAt && (
                <Text size="xs" c="dimmed" mt={2}>
                  {formatSafeDateTime(entry.meetingStartAt)}
                  {entry.meetingEndAt ? ` – ${formatSafeTime(entry.meetingEndAt)}` : ''}
                  {entry.meetingBookedByEmail ? ` · Booked by ${entry.meetingBookedByEmail}` : ''}
                </Text>
              )}
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  )
}
