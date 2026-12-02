'use client'
import { formatSafeDate } from '@/lib/format-date';

import { useState, useEffect, useCallback, useRef } from 'react'
import { Box, Container, Title, Text, Button, Group, Stack, Textarea, Select, Loader, Paper, TextInput, TagsInput, Pill, Tooltip, Badge } from '@mantine/core'
import { AdminDataTable, AdminFormStatus, AdminResourceEmptyState } from '@sovereignsquad/gds-admin/client'
import { CountBadge, LabelTag } from '@sovereignsquad/gds-core/client'
import { IconPlus, IconTrash, IconVariable } from '@tabler/icons-react'
import type { Brand } from '@/app/lib/brand'

export const AVAILABLE_TEMPLATE_TOKENS = [
  { token: '{{first_name}}', label: 'First Name', description: 'Contact given name' },
  { token: '{{last_name}}', label: 'Last Name', description: 'Contact family name' },
  { token: '{{contact_name}}', label: 'Full Name', description: 'Complete contact name' },
  { token: '{{company_name}}', label: 'Company', description: 'Organization / entity name' },
  { token: '{{job_title}}', label: 'Job Title', description: 'Professional title / buyer role' },
  { token: '{{industry}}', label: 'Industry', description: 'Vertical / domain' },
  { token: '{{digital_audit_pitch}}', label: 'Digital Audit Pitch', description: 'Automated domain tech-stack hook' },
  { token: '{{company_website}}', label: 'Website', description: 'Domain / company URL' },
] as const;

type Template = {
  id: string
  name: string
  channel: 'email' | 'linkedin'
  industry: string
  subject?: string
  body: string
  variables: string[]
  tags?: string[]
}

// Issue #75: per-template send volume plus WON/LOST conversion attribution,
// from `/api/outreach-templates?mode=analytics`.
type TemplateAnalytics = {
  templateId: string
  name: string
  channel: string
  channels: string[]
  totalLogs: number
  lastUsed: string | null
  won: number
  lost: number
  conversionRate: number
  declineRate: number
}

const EMPTY_TEMPLATE: Omit<Template, 'id'> = {
  name: '',
  channel: 'email',
  industry: '',
  subject: '',
  body: '',
  variables: [],
  tags: [],
}

type Props = {
  brand: Brand;
  label: string;
};

export function OutreachTemplatesClient({ brand, label }: Props) {
  // tenantId is a separate multi-tenancy axis from brand (issue #100 only
  // concerns brand/client mixing) — still override-able via ?tenantId=,
  // unlike brand, which now comes exclusively from the URL path segment.
  const [tenantId, setTenantId] = useState('default')

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('tenantId')) setTenantId(params.get('tenantId') || 'default')
    } catch {}
  }, [])

  const [templates, setTemplates] = useState<Template[]>([])
  const [loading, setLoading] = useState(true)
  const [form, setForm] = useState<Omit<Template, 'id'>>(EMPTY_TEMPLATE)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [lastActiveInput, setLastActiveInput] = useState<'subject' | 'body'>('body')
  const subjectInputRef = useRef<HTMLInputElement>(null)
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null)

  const insertToken = useCallback((token: string) => {
    if (lastActiveInput === 'subject' && form.channel === 'email') {
      const input = subjectInputRef.current;
      if (input) {
        const start = input.selectionStart ?? form.subject?.length ?? 0;
        const end = input.selectionEnd ?? form.subject?.length ?? 0;
        const current = form.subject || '';
        const updated = current.slice(0, start) + token + current.slice(end);
        setForm((f) => ({ ...f, subject: updated }));
        setTimeout(() => {
          input.focus();
          input.setSelectionRange(start + token.length, start + token.length);
        }, 0);
        return;
      }
    }

    const textarea = bodyTextareaRef.current;
    if (textarea) {
      const start = textarea.selectionStart ?? form.body.length;
      const end = textarea.selectionEnd ?? form.body.length;
      const current = form.body;
      const updated = current.slice(0, start) + token + current.slice(end);
      setForm((f) => ({ ...f, body: updated }));
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(start + token.length, start + token.length);
      }, 0);
    } else {
      setForm((f) => ({ ...f, body: f.body ? `${f.body} ${token}` : token }));
    }
  }, [form.body, form.channel, form.subject, lastActiveInput]);

  const [analytics, setAnalytics] = useState<TemplateAnalytics[]>([])
  const [analyticsLoading, setAnalyticsLoading] = useState(true)
  const [analyticsError, setAnalyticsError] = useState<string | null>(null)

  const loadTemplates = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/outreach-templates?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`)
      if (!res.ok) throw new Error('Failed to load templates')
      const data = await res.json()
      setTemplates(data.templates || [])
    } catch (err: any) {
      setError(err?.message || 'Failed to load templates')
    } finally {
      setLoading(false)
    }
  }, [brand, tenantId])

  const loadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true)
    setAnalyticsError(null)
    try {
      const res = await fetch(`/api/outreach-templates?mode=analytics&brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`)
      if (!res.ok) throw new Error('Failed to load template analytics')
      const data = await res.json()
      setAnalytics(data.analytics || [])
    } catch (err: any) {
      setAnalyticsError(err?.message || 'Failed to load template analytics')
    } finally {
      setAnalyticsLoading(false)
    }
  }, [brand, tenantId])

  useEffect(() => {
    loadTemplates()
    loadAnalytics()
  }, [loadTemplates, loadAnalytics])

  function resetForm() {
    setForm(EMPTY_TEMPLATE)
    setEditingId(null)
  }

  async function saveTemplate() {
    setSaving(true)
    setError(null)
    try {
      const payload = {
        ...form,
        brand,
        tenantId,
        variables: (form.variables || []).filter(Boolean),
        tags: (form.tags || []).filter(Boolean),
      }

      const res = await fetch(`/api/outreach-templates?brand=${encodeURIComponent(brand)}&tenantId=${encodeURIComponent(tenantId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || 'Failed to save template')
      }

      resetForm()
      await loadTemplates()
    } catch (err: any) {
      setError(err?.message || 'Failed to save template')
    } finally {
      setSaving(false)
    }
  }

  function startEdit(template: Template) {
    setEditingId(template.id)
    setForm({
      name: template.name,
      channel: template.channel,
      industry: template.industry,
      subject: template.subject || '',
      body: template.body,
      variables: template.variables || [],
      tags: template.tags || [],
    })
  }

  async function deleteTemplate(template: Template) {
    const confirmed = window.confirm(`Delete template "${template.name}"?`)
    if (!confirmed) return

    // Note: backend currently lacks DELETE for templates; leaving a soft-disable
    // placeholder here until that endpoint exists.
    setError('Template deletion is not implemented yet.')
  }

  return (
    <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" style={{ flex: 1, minWidth: 0 }}>
      <Stack gap="md">
        {/* Compact Application Header matching Contacts reference */}
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <div>
            <Group gap="xs" align="center">
              <Title order={2} style={{ fontSize: '1.5rem', fontWeight: 700, margin: 0 }}>Outreach Templates</Title>
              <CountBadge
                value={templates.length}
                size="md"
                srLabel="Total outreach templates"
              />
            </Group>
            <Text size="xs" c="dimmed" mt={2}>
              Manage brand-specific templates for <Text span fw={600}>{label}</Text>, filtered by country and channel.
            </Text>
          </div>
          <Button size="xs" leftSection={<IconPlus size={14} />} onClick={resetForm} variant="light">
            New Template
          </Button>
        </Group>

        <Paper withBorder p="md" radius="md">
          <Stack gap="sm">
            <Group grow>
              <TextInput
                label="Template name"
                value={form.name}
                onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, name: v })); }}
                placeholder="Academy intro email"
              />
              <Select
                label="Channel"
                value={form.channel}
                onChange={(v) => setForm((f) => ({ ...f, channel: (v as Template['channel']) || 'email' }))}
                data={[
                  { value: 'email', label: 'Email' },
                  { value: 'linkedin', label: 'LinkedIn' },
                ]}
              />
            </Group>

            <TextInput
              label="Industry"
              value={form.industry}
              onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, industry: v })); }}
              placeholder="Academy, Federation, Club"
            />

            {/* No native GDS tag/chip input primitive exists (issue #64) — Mantine
                TagsInput, already a transitive dependency, used directly as the
                underlying building block, matching this repo's established
                Mantine-composed-under-GDS pattern. */}
            <TagsInput
              label="Tags"
              placeholder="persona, deal-stage, competitor-mention"
              value={form.tags || []}
              onChange={(value) => setForm((f) => ({ ...f, tags: value }))}
              description="Press Enter or comma to add a tag"
              clearable
              renderPill={({ option, onRemove, disabled }) => (
                <Pill
                  withRemoveButton
                  onRemove={onRemove}
                  disabled={disabled}
                  removeButtonProps={{ 'aria-label': `Remove tag ${option.value}` }}
                >
                  {option.value}
                </Pill>
              )}
            />

            {form.channel === 'email' && (
              <TextInput
                ref={subjectInputRef}
                label="Subject"
                value={form.subject}
                onFocus={() => setLastActiveInput('subject')}
                onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, subject: v })); }}
                placeholder="Cognitive performance for {{company_name}}"
              />
            )}

            <Stack gap={6}>
              <Group justify="space-between" align="center">
                <Text component="label" size="sm" fw={500}>
                  Body
                </Text>
                <Group gap={4} align="center">
                  <IconVariable size={13} color="var(--mantine-color-dimmed)" />
                  <Text size="xs" c="dimmed">Click token to insert:</Text>
                </Group>
              </Group>

              {/* Clickable token insert palette */}
              <Group gap={6} wrap="wrap">
                {AVAILABLE_TEMPLATE_TOKENS.map(({ token, label, description }) => (
                  <Tooltip key={token} label={`${description} (${token})`} withArrow position="top">
                    <Button
                      variant="light"
                      color="blue"
                      size="compact-xs"
                      radius="xl"
                      styles={{
                        root: {
                          fontSize: '11px',
                          fontWeight: 500,
                          padding: '2px 8px',
                          fontFamily: 'monospace',
                        },
                      }}
                      onClick={() => insertToken(token)}
                      aria-label={`Insert token ${token}`}
                    >
                      {token}
                    </Button>
                  </Tooltip>
                ))}
              </Group>

              <Textarea
                ref={bodyTextareaRef}
                value={form.body}
                onFocus={() => setLastActiveInput('body')}
                onChange={(e) => { const v = e.currentTarget.value; setForm((f) => ({ ...f, body: v })); }}
                minRows={5}
                placeholder="Hi {{first_name}}, ..."
                aria-label="Template Body"
              />
            </Stack>

            <Group justify="space-between">
              <Text size="xs" c="dimmed">
                Variables: {form.variables?.length ? form.variables.join(', ') : 'none'}
              </Text>
              <Group gap="xs">
                <Button variant="light" onClick={resetForm} disabled={saving}>
                  Reset
                </Button>
                <Button onClick={saveTemplate} loading={saving} disabled={!form.name || !form.body}>
                  {editingId ? 'Update' : 'Create'} Template
                </Button>
              </Group>
            </Group>

            {error && <Text c="red" size="sm">{error}</Text>}
          </Stack>
        </Paper>

        {loading ? (
          <Group justify="center" py="xl">
            <Loader />
          </Group>
        ) : (
          <Stack gap="sm">
            {templates.map((template) => (
              <Paper key={template.id} withBorder p="md" radius="md">
                <Group justify="space-between" align="flex-start">
                  <Stack gap={4} style={{ flex: 1 }}>
                    <Group gap="xs">
                      <Text fw={600}>{template.name}</Text>
                      <Text size="xs" c="dimmed">
                        {template.channel} · {template.industry || 'General'}
                      </Text>
                    </Group>
                    {template.subject && (
                      <Text size="sm" c="dimmed">Subject: {template.subject}</Text>
                    )}
                    {template.tags && template.tags.length > 0 && (
                      <Group gap={4}>
                        {template.tags.map((tag) => (
                          <LabelTag key={tag} tone="neutral" size="xs" label={tag} />
                        ))}
                      </Group>
                    )}
                    <Text size="sm" lineClamp={3}>
                      {template.body}
                    </Text>
                  </Stack>
                  <Group gap="xs">
                    <Button size="xs" variant="light" onClick={() => startEdit(template)}>
                      Edit
                    </Button>
                    <Button size="xs" color="red" variant="light" onClick={() => deleteTemplate(template)}>
                      <IconTrash size={14} />
                    </Button>
                  </Group>
                </Group>
              </Paper>
            ))}

            {!templates.length && (
              <Text c="dimmed" size="sm">
                No templates yet. Create your first brand-specific template above.
              </Text>
            )}
          </Stack>
        )}

        <div>
          <Title order={3}>Template Performance</Title>
          <Text size="sm" c="dimmed">
            Send volume and WON/LOST conversion attribution (issue #75) — last-touch, 90-day attribution window.
          </Text>
        </div>

        {analyticsError && <AdminFormStatus state="error" title="Something went wrong" description={analyticsError} />}

        {analyticsLoading ? (
          <AdminFormStatus state="loading" title="Loading template performance" />
        ) : analytics.length === 0 ? (
          <AdminResourceEmptyState
            title="No outreach sent yet"
            description="Send outreach using a template to start seeing volume and conversion data here."
          />
        ) : (
          <AdminDataTable<TemplateAnalytics>
            rows={analytics}
            caption="Template send volume and conversion attribution"
            columns={[
              {
                key: 'name',
                header: 'Template',
                rowHeader: true,
                width: 240,
                accessor: (row) => (
                  <Stack gap={0}>
                    <Text fw={600} size="sm">{row.name}</Text>
                    <Text size="xs" c="dimmed">{row.channels.join(', ')}</Text>
                  </Stack>
                ),
              },
              { key: 'sent', header: 'Sent', numeric: true, width: 100, accessor: (row) => row.totalLogs },
              { key: 'won', header: 'Won', numeric: true, width: 100, accessor: (row) => row.won },
              { key: 'lost', header: 'Lost', numeric: true, width: 100, accessor: (row) => row.lost },
              {
                key: 'conversionRate',
                header: 'Conversion rate',
                numeric: true,
                width: 140,
                accessor: (row) => `${(row.conversionRate * 100).toFixed(1)}%`,
              },
              {
                key: 'declineRate',
                header: 'Decline rate',
                numeric: true,
                width: 140,
                accessor: (row) => `${(row.declineRate * 100).toFixed(1)}%`,
              },
              {
                key: 'lastUsed',
                header: 'Last used',
                width: 140,
                accessor: (row) => (row.lastUsed ? formatSafeDate(row.lastUsed) : '—'),
              },
            ]}
            getRowKey={(row) => row.templateId}
          />
        )}
      </Stack>
    </Box>
  )
}
