'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Modal, Stack, Group, Text, Button, Textarea, Select, Loader, Paper, Title, TagsInput, Pill, Tooltip, ActionIcon, Collapse } from '@mantine/core';
import { IconX, IconPaperclip, IconRefresh, IconEye } from '@tabler/icons-react';
import { SectionPanel, StatusBadge, LabelTag } from '@sovereignsquad/gds-core/client';
import { evaluateOutreachRouting } from '../lib/outreach/routing-rules';
import { getDecisionMakerContact, normalizeContact, resolveOutreachTargetContact } from '../../lib/contacts';
import { buildPersonalizationContext } from '../../lib/template-personalization';
import { COMPOSE_TOKENS, insertTokenAtCaret, resolveTokenPreview } from '../../lib/compose-token-insertion';
import { DocumentLibraryPickerModal, formatFileSize } from '../components/DocumentLibraryPickerModal';
import type { DocumentRecord } from '../../lib/documents';


type Props = {
  opened: boolean;
  onClose: () => void;
  lead: {
    _id: string;
    entity_name?: string;
    contacts?: Array<{
      name?: string;
      firstName?: string;
      lastName?: string;
      country?: string;
      title?: string;
      department?: string;
      email?: string;
      phone?: string;
      linkedin?: string;
      isDecisionMaker?: boolean;
    }>;
    value_proposition?: string;
    sport_or_sector?: string;
    industry?: string;
    tags?: string[];
    url?: string;
    companyLinkedin?: string;
    companyPhone?: string;
    country?: string;
    region?: string;
    [key: string]: any;
  };
  brand?: string;
  initialContactEmail?: string;
  initialContactName?: string;
  onSent?: (payload: { leadId: string; templateId?: string; channel: 'email' | 'linkedin'; subject?: string; body: string }) => void;
};

type Template = {
  id: string;
  name: string;
  channel: 'email' | 'linkedin';
  industry: string;
  subject?: string;
  body: string;
  variables: string[];
  tags?: string[];
};

type Battlecard = {
  id: string;
  competitorName: string;
  positioningSummary: string;
  proofPoints: string[];
  objections: Array<{ objection: string; response: string }>;
  tags?: string[];
};

function interpolate(template: string, values: Record<string, any>): string {
  return Object.entries(values).reduce((text, [key, value]) => {
    const safeValue = typeof value === 'string' ? value : String(value ?? '');
    return text.replace(new RegExp(`\\{${key}\\}`, 'g'), safeValue);
  }, template);
}

export function OutreachComposeModal({
  opened,
  onClose,
  lead,
  brand = 'default',
  initialContactEmail,
  initialContactName,
  onSent,
}: Props) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [channel, setChannel] = useState<'email' | 'linkedin'>('email');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [logging, setLogging] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  // Issue #205 — a genuinely distinct busy/error state from "Log outreach"'s
  // own `logging` above; the two buttons must never share state, since they
  // perform two different, distinguishable actions (CLAUDE.md Rule 7).
  const [sendingEmail, setSendingEmail] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Tag-based filter row, additive to the existing industry filter (issue
  // #64). Pre-populated from the lead's own tags when present.
  const [filterTags, setFilterTags] = useState<string[]>([]);
  const [battlecards, setBattlecards] = useState<Battlecard[]>([]);
  const [battlecardsLoading, setBattlecardsLoading] = useState(false);
  const [senderInfo, setSenderInfo] = useState<{ email?: string; provider: 'gmail' | 'outlook' | 'resend'; signatureText?: string }>({ provider: 'resend' });
  const [oauthConfigured, setOauthConfigured] = useState<{ google: boolean; microsoft: boolean }>({ google: true, microsoft: false });
  const [includeSignature, setIncludeSignature] = useState(true);
  const [threadContext, setThreadContext] = useState<{
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    subject?: string;
    lastMessageAt?: string;
  } | null>(null);
  const [replyInThread, setReplyInThread] = useState(true);
  const [attachedDocs, setAttachedDocs] = useState<DocumentRecord[]>([]);
  const [pickerOpened, setPickerOpened] = useState(false);
  const [gmailAccounts, setGmailAccounts] = useState<Array<{ id: string; email: string; label: string; provider: 'gmail' | 'outlook'; signatureText?: string; isDefault?: boolean }>>([]);
  const [selectedGmailAccount, setSelectedGmailAccount] = useState<string | null>(null);
  const [syncingSignature, setSyncingSignature] = useState(false);
  const [showSignaturePreview, setShowSignaturePreview] = useState(false);
  const [selectedContactIndex, setSelectedContactIndex] = useState<string>('__default_dm__');

  useEffect(() => {
    if (!opened) return;
    if (initialContactEmail || initialContactName) {
      const wantEmail = (initialContactEmail || '').trim().toLowerCase();
      const wantName = (initialContactName || '').trim().toLowerCase();
      const contactsList = Array.isArray(lead.contacts) ? lead.contacts : [];
      const foundIdx = contactsList.findIndex((c) => {
        if (wantEmail && (c.email || '').trim().toLowerCase() === wantEmail) return true;
        if (wantName && (c.name || '').trim().toLowerCase() === wantName) return true;
        return false;
      });
      setSelectedContactIndex(foundIdx >= 0 ? String(foundIdx) : '__default_dm__');
    } else {
      setSelectedContactIndex('__default_dm__');
    }
  }, [opened, lead._id, initialContactEmail, initialContactName, lead.contacts]);

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    fetch('/api/user/integrations')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.configured) {
          setOauthConfigured({
            google: Boolean(data.configured.google),
            microsoft: Boolean(data.configured.microsoft),
          });
        }
        const activeConns = (data?.connections || []).filter(
          (c: any) => (c.provider === 'gmail' || c.provider === 'outlook') && c.status === 'active'
        );
        const accounts: Array<{
          id: string;
          email: string;
          label: string;
          provider: 'gmail' | 'outlook';
          signatureText?: string;
          isDefault?: boolean;
        }> = [];
        const seenEmails = new Set<string>();
        for (const c of activeConns) {
          const connProvider: 'gmail' | 'outlook' = c.provider === 'outlook' ? 'outlook' : 'gmail';
          const providerSuffix = connProvider === 'outlook' ? ' [Outlook]' : '';
          const primaryEmail = (c.userEmail || c.providerAccountLabel || '').trim().toLowerCase();
          const sendAsMap = c.sendAsSignatures && typeof c.sendAsSignatures === 'object' ? c.sendAsSignatures : {};
          const sendAsEntries = Object.values(sendAsMap) as Array<{
            email?: string;
            displayName?: string;
            signatureText?: string;
            isDefault?: boolean;
          }>;
          for (const entry of sendAsEntries) {
            const aliasEmail = (entry.email || '').trim().toLowerCase();
            if (!aliasEmail || seenEmails.has(aliasEmail)) continue;
            seenEmails.add(aliasEmail);
            const isDefaultIdentity = Boolean(c.isDefault && (entry.isDefault || aliasEmail === primaryEmail));
            accounts.push({
              id: c.id,
              email: aliasEmail,
              label: entry.displayName
                ? `${entry.displayName} <${aliasEmail}>${providerSuffix}${isDefaultIdentity ? ' (Default)' : ''}`
                : `${aliasEmail}${providerSuffix}${isDefaultIdentity ? ' (Default)' : ''}`,
              provider: connProvider,
              signatureText: entry.signatureText ?? c.signatureText,
              isDefault: isDefaultIdentity,
            });
          }
          if (primaryEmail && !seenEmails.has(primaryEmail)) {
            seenEmails.add(primaryEmail);
            accounts.push({
              id: c.id,
              email: primaryEmail,
              label: `${primaryEmail}${providerSuffix}${c.isDefault ? ' (Default)' : ''}`,
              provider: connProvider,
              signatureText: c.signatureText,
              isDefault: Boolean(c.isDefault),
            });
          }
        }
        setGmailAccounts(accounts);
        if (accounts.length > 0) {
          const defaultAcc = accounts.find((a) => a.isDefault) || accounts[0];
          setSelectedGmailAccount(defaultAcc.email);
          setSenderInfo({
            email: defaultAcc.email,
            provider: defaultAcc.provider,
            signatureText: defaultAcc.signatureText,
          });
        } else {
          setSelectedGmailAccount(null);
          setSenderInfo({ provider: 'resend' });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGmailAccounts([]);
          setSelectedGmailAccount(null);
          setSenderInfo({ provider: 'resend' });
        }
      });

    fetch(`/api/leads/${lead._id}/thread-context?brand=${encodeURIComponent(brand)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.threadAvailable && data?.threadContext) {
          setThreadContext(data.threadContext);
          setReplyInThread(true);
          if (data.threadContext.subject) {
            const cleanSub = data.threadContext.subject.replace(/^(\s*(re|fwd|fw)\s*:\s*)+/gi, '').trim();
            setSubject((prev) => (prev ? prev : `Re: ${cleanSub}`));
          }
        } else {
          setThreadContext(null);
        }
      })
      .catch(() => {
        if (!cancelled) setThreadContext(null);
      });

    return () => {
      cancelled = true;
    };
  }, [opened, lead._id, brand]);

  const industry = lead.industry || lead.sport_or_sector || '';
  // Template placeholder {contact_name} resolves from the contact flagged
  // isDecisionMaker (lib/contacts.ts) — templates no longer reference a
  // top-level decision_maker_name field, which doesn't exist (issue #45).
  // Memoized so its identity is stable across renders where `lead` itself
  // hasn't changed — a fresh object every render would make the effects
  // below that depend on it re-fire every render (setState -> re-render loop).
  const explicitSelectedContact = useMemo(() => {
    if (selectedContactIndex === '__default_dm__') return null;
    const idx = parseInt(selectedContactIndex, 10);
    const raw = Array.isArray(lead.contacts) && Number.isFinite(idx) ? lead.contacts[idx] : undefined;
    return raw ? normalizeContact(raw) : null;
  }, [lead.contacts, selectedContactIndex]);

  const activeTargetContact = useMemo(() => {
    if (explicitSelectedContact) return explicitSelectedContact;
    if (initialContactEmail || initialContactName) {
      const matched = resolveOutreachTargetContact(lead.contacts, {
        email: initialContactEmail,
        name: initialContactName,
      });
      if (matched) return matched;
    }
    return getDecisionMakerContact(lead.contacts);
  }, [explicitSelectedContact, initialContactEmail, initialContactName, lead.contacts]);

  const interpolationValues = useMemo(() => {
    const personalization = buildPersonalizationContext({ lead, contact: activeTargetContact });
    return {
      ...lead,
      contact_name: activeTargetContact?.name || '',
      ...personalization,
    };
  }, [lead, activeTargetContact]);

  // Caret position & active input tracking for merge token inserter (issue #242)
  const [activeField, setActiveField] = useState<'subject' | 'body'>('body');
  const subjectRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const caretRef = useRef<{ field: 'subject' | 'body'; start: number; end: number }>({
    field: 'body',
    start: 0,
    end: 0,
  });

  const updateCaret = (field: 'subject' | 'body', e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const target = e.currentTarget;
    setActiveField(field);
    caretRef.current = {
      field,
      start: target.selectionStart ?? 0,
      end: target.selectionEnd ?? 0,
    };
  };

  const handleInsertToken = (token: string) => {
    const targetField = activeField === 'subject' && channel === 'email' ? 'subject' : 'body';
    const targetRef = targetField === 'subject' ? subjectRef : bodyRef;
    const currentVal = targetField === 'subject' ? subject : body;

    let start = currentVal.length;
    let end = currentVal.length;
    if (caretRef.current.field === targetField) {
      start = caretRef.current.start;
      end = caretRef.current.end;
    } else if (targetRef.current) {
      start = targetRef.current.selectionStart ?? currentVal.length;
      end = targetRef.current.selectionEnd ?? currentVal.length;
    }

    const result = insertTokenAtCaret(currentVal, token, start, end);
    if (targetField === 'subject') {
      setSubject(result.text);
    } else {
      setBody(result.text);
    }

    caretRef.current = {
      field: targetField,
      start: result.caretIndex,
      end: result.caretIndex,
    };

    if (typeof window !== 'undefined' && window.requestAnimationFrame) {
      window.requestAnimationFrame(() => {
        if (targetRef.current) {
          targetRef.current.focus();
          targetRef.current.setSelectionRange(result.caretIndex, result.caretIndex);
        }
      });
    }
  };
  const isExplicitContactSelection = Boolean(explicitSelectedContact || initialContactEmail || initialContactName);
  const routeResult = evaluateOutreachRouting(
    channel,
    lead,
    body,
    isExplicitContactSelection && activeTargetContact ? { selectedContact: activeTargetContact } : undefined
  );
  const channelBlockReason = routeResult.allowed ? undefined : routeResult.reason;
  const hasSubjectOrThreadFallback = subject.trim().length > 0 || Boolean(replyInThread && threadContext?.subject);
  const canSendEmail = channel === 'email' && routeResult.allowed && body.trim().length > 0 && hasSubjectOrThreadFallback;
  const canSendLinkedIn = channel === 'linkedin' && routeResult.allowed && body.trim().length > 0;
  const canSend = channel === 'email' ? canSendEmail : canSendLinkedIn;

  // Reset the tag filter to the lead's own tags whenever the modal opens
  // for a (possibly new) lead — interpolationValues already tracks lead
  // identity via its `[lead]` memo dependency.
  useEffect(() => {
    if (opened) setFilterTags(interpolationValues.tags || []);
  }, [opened, interpolationValues]);

  const hasTagMatch = filterTags.length === 0 || templates.some((t) =>
    (t.tags || []).some((tag) => filterTags.some((ft) => ft.toLowerCase() === tag.toLowerCase()))
  );

  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setLoading(true);
    const tagsParam = filterTags.length ? `&tags=${encodeURIComponent(filterTags.join(','))}` : '';
    fetch(`/api/outreach-templates?brand=${encodeURIComponent(brand)}${industry ? `&industry=${encodeURIComponent(industry)}` : ''}${tagsParam}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        const items: Template[] = data.templates || [];
        setTemplates(items);
        if (items.length > 0) {
          // If the lead has filter tags, only auto-select if a template actually matches the tags.
          // Otherwise, if no templates match the tags, leave templateId null (freeform compose)
          // so we never unexpectedly auto-fill an unrelated template into the user's message.
          const matchingTemplate = filterTags.length > 0
            ? items.find((t) => (t.tags || []).some((tag) => filterTags.some((ft) => ft.toLowerCase() === tag.toLowerCase())))
            : items[0];

          if (matchingTemplate) {
            setTemplateId(matchingTemplate.id);
            setChannel(matchingTemplate.channel);
            setSubject(matchingTemplate.subject || '');
            setBody(interpolate(matchingTemplate.body, interpolationValues));
          } else {
            setTemplateId(null);
            setSubject('');
            setBody('');
          }
        } else {
          setTemplateId(null);
          setSubject('');
          setBody('');
        }
      })
      .catch(() => {
        if (cancelled) return;
        setTemplates([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      })

    return () => {
      cancelled = true;
    }
  }, [opened, brand, industry, interpolationValues, filterTags])

  // Battlecards re-query on the same tag filter templates already use — one
  // tag row drives both panels, rather than a second independent filter UI
  // (issue #65's own pseudocode: candidateTags derived from the lead, same
  // source templates already query on).
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    setBattlecardsLoading(true);
    const tagsParam = filterTags.length ? `&tags=${encodeURIComponent(filterTags.join(','))}` : '';
    fetch(`/api/battlecards?brand=${encodeURIComponent(brand)}${tagsParam}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setBattlecards(data.battlecards || []);
      })
      .catch(() => {
        if (cancelled) return;
        setBattlecards([]);
      })
      .finally(() => {
        if (!cancelled) setBattlecardsLoading(false);
      })

    return () => {
      cancelled = true;
    }
  }, [opened, brand, filterTags])

  useEffect(() => {
    const found = templates.find((t) => t.id === templateId)
    if (!found) return;
    setChannel(found.channel)
    setSubject(found.subject || '')
    setBody(interpolate(found.body, interpolationValues))
  }, [templateId, templates, interpolationValues])

  async function handleSend() {
    if (!body.trim()) return;
    if (channel === 'email' && !subject.trim()) {
      return;
    }
    setLogging(true);
    setLogError(null);
    try {
      const res = await fetch(`/api/outreach-logs?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: lead._id,
          templateId: templateId || undefined,
          channel,
          subject: channel === 'email' ? subject : undefined,
          body,
          contacts: lead.contacts,
          targetContactEmail: isExplicitContactSelection ? activeTargetContact?.email : undefined,
          targetContactName: isExplicitContactSelection ? activeTargetContact?.name : undefined,
          url: lead.url,
          industry: lead.industry,
          sport_or_sector: lead.sport_or_sector,
          documentIds: attachedDocs.length > 0 ? attachedDocs.map((d) => d.id) : undefined,
        }),
      })
      // Issue #227 — a rejected log (401/403/400) stays open with the reason
      // shown, instead of closing as if the outreach had been recorded.
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setLogError(data.error || 'Log failed');
        return;
      }
      onSent?.({ leadId: lead._id, templateId: templateId || undefined, channel, subject, body })
      onClose()
    } catch (err) {
      console.error('Outreach log failed', err);
      setLogError('Network error — the outreach may not have been logged.');
    } finally {
      setLogging(false);
    }
  }

  // Issue #205 — the first genuinely functional "send" affordance in this
  // app's compose modal; every prior click here only ever wrote a record
  // (see handleSend above). window.confirm() before the network
  // call, naming the real recipient, matches this repo's own established
  // destructive/irreversible-action pattern (cadences/battlecards/templates
  // delete, cadence-cancel).
  async function handleSendEmail() {
    if (!canSendEmail) return;
    const recipient = activeTargetContact;
    const activeEmail = selectedGmailAccount || senderInfo.email;
    const senderDescription = senderInfo.provider === 'gmail' && activeEmail
      ? `your connected Gmail (${activeEmail})`
      : 'the system default email sender';
    const confirmed = window.confirm(
      `Send this email to ${recipient?.name || 'the selected contact'} <${recipient?.email || ''}> from ${senderDescription} now? This sends a real email immediately and cannot be undone.`
    );
    if (!confirmed) return;
    setSendingEmail(true);
    setSendError(null);
    // Generated once per click, reused across the disable-race window below
    // (never regenerated per attempt within this same click) — a rep
    // double-clicking before the button disables sends at most one real
    // email, since both requests would carry the same idempotencyKey and
    // Resend itself dedupes on it.
    const idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `manual-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      // Recipients and lead fields are loaded server-side from the stored
      // lead (issue #227), so only the rep's own message goes in the body.
      const res = await fetch(`/api/outreach-send?brand=${encodeURIComponent(brand)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadId: lead._id,
          templateId: templateId || undefined,
          subject,
          body,
          idempotencyKey,
          senderEmail: activeEmail,
          targetContactEmail: isExplicitContactSelection ? activeTargetContact?.email : undefined,
          targetContactName: isExplicitContactSelection ? activeTargetContact?.name : undefined,
          includeSignature: senderInfo.signatureText ? includeSignature : undefined,
          replyInThread: Boolean(threadContext && replyInThread),
          threadId: replyInThread ? threadContext?.threadId : undefined,
          inReplyTo: replyInThread ? threadContext?.inReplyTo : undefined,
          references: replyInThread ? threadContext?.references : undefined,
          documentIds: attachedDocs.length > 0 ? attachedDocs.map((d) => d.id) : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSendError(data.error || 'Send failed');
        return;
      }
      if (data.sent === false) {
        setSendError(data.reason || 'Send failed');
        return;
      }
      onSent?.({ leadId: lead._id, templateId: templateId || undefined, channel: 'email', subject, body });
      onClose();
    } catch (err) {
      // The email may or may not have actually gone out — a network error
      // after the request left the browser is genuinely ambiguous, so this
      // says so explicitly rather than implying either outcome.
      setSendError('Network error — the email may or may not have sent. Check the lead\'s Activity tab before retrying.');
    } finally {
      setSendingEmail(false);
    }
  }

  return (
    <Modal opened={opened} onClose={onClose} title={<Title order={4}>Outreach</Title>} size="xl" zIndex={1200} centered>
      <Stack gap="sm">
        {/* No native GDS tag/chip input primitive exists (issue #64) — Mantine
            TagsInput, already a transitive dependency, used directly as the
            underlying building block, matching this repo's established
            Mantine-composed-under-GDS pattern. Additive to the existing
            industry filter, pre-populated from the lead's own tags. */}
        <TagsInput
          label="Filter by tag"
          placeholder="Add a tag to filter templates"
          value={filterTags}
          onChange={setFilterTags}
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
        <Text size="xs" c="dimmed" aria-live="polite">
          {loading ? 'Loading templates…' : `${templates.length} template${templates.length === 1 ? '' : 's'} found`}
        </Text>
        {!loading && filterTags.length > 0 && !hasTagMatch && (
          <Text size="xs" c="orange">No templates match these tags — compose a freeform message below or select a template.</Text>
        )}

        {/* Reference-only competitor/objection content (issue #65) — never
            auto-inserted into `body`, so a rep reads it and writes their own
            words rather than the message silently including hidden text. */}
        <SectionPanel title="Battlecards" description="Competitor positioning and objection responses for this lead.">
          {battlecardsLoading ? (
            <Group gap="sm"><Loader size="xs" /> <Text size="sm">Loading battlecards…</Text></Group>
          ) : battlecards.length === 0 ? (
            <Text size="sm" c="dimmed">No matching battlecards for this lead.</Text>
          ) : (
            <Stack gap="sm">
              {battlecards.map((bc) => (
                <Paper key={bc.id} withBorder p="sm" radius="sm">
                  <Group justify="space-between" align="flex-start" wrap="nowrap">
                    <Text fw={600}>{bc.competitorName}</Text>
                    {bc.tags && bc.tags.length > 0 && (
                      <Group gap={4}>
                        {bc.tags.map((tag) => (
                          <LabelTag key={tag} tone="neutral" size="xs" label={tag} />
                        ))}
                      </Group>
                    )}
                  </Group>
                  <Text size="sm" mt={4}>{bc.positioningSummary}</Text>
                  {bc.proofPoints.length > 0 && (
                    <Stack gap={2} mt="xs">
                      {bc.proofPoints.map((point, i) => (
                        <Text key={i} size="xs" c="dimmed">• {point}</Text>
                      ))}
                    </Stack>
                  )}
                  {bc.objections.length > 0 && (
                    <Stack gap={4} mt="xs">
                      {bc.objections.map((entry, i) => (
                        <div key={i}>
                          <Text size="xs" fw={600}>{entry.objection}</Text>
                          <Text size="xs" c="dimmed">{entry.response}</Text>
                        </div>
                      ))}
                    </Stack>
                  )}
                </Paper>
              ))}
            </Stack>
          )}
        </SectionPanel>

        {loading ? (
          <Paper p="md" withBorder>
            <Group gap="sm"><Loader size="xs" /> <Text size="sm">Loading templates…</Text></Group>
          </Paper>
        ) : templates.length === 0 ? (
          <Paper p="xs" withBorder>
            <Text size="xs" c="dimmed">
              No matching templates for {industry || 'this lead'} — compose a freeform outreach message below.
            </Text>
          </Paper>
        ) : (
          <Select
            label="Template (optional)"
            placeholder="Freeform message (no template)"
            clearable
            data={templates.map((t) => ({ value: t.id, label: t.name }))}
            value={templateId}
            onChange={(value) => setTemplateId(value || null)}
          />
        )}

        {(lead.contacts?.length ?? 0) > 0 && (
          <Select
            label="Target Contact"
            aria-label="Target contact for outreach"
            value={selectedContactIndex}
            onChange={(val) => setSelectedContactIndex(val || '__default_dm__')}
            data={[
              {
                value: '__default_dm__',
                label: (() => {
                  const dm = getDecisionMakerContact(lead.contacts);
                  return dm
                    ? `Decision Maker: ${dm.name}${dm.email ? ` <${dm.email}>` : ''}`
                    : 'Decision Maker (not set — select a contact below)';
                })(),
              },
              ...(lead.contacts || []).map((c, idx) => {
                const norm = normalizeContact(c);
                const meta = [
                  norm.title || null,
                  norm.department !== 'Unknown' ? norm.department : null,
                  norm.country || lead.country || null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return {
                  value: String(idx),
                  label: `${norm.name || 'Unnamed'}${norm.email ? ` <${norm.email}>` : ' (no email)'}${meta ? ` — ${meta}` : ''}`,
                };
              }),
            ]}
          />
        )}

        <Select
          label="Outreach Channel"
          data={[
            { value: 'email', label: 'Email (Gmail / System)' },
            { value: 'linkedin', label: 'LinkedIn' },
          ]}
          value={channel}
          onChange={(val) => {
            if (val === 'email' || val === 'linkedin') setChannel(val);
          }}
        />

        <Textarea
          ref={subjectRef}
          label={channel === 'email' ? 'Subject' : 'Channel'}
          value={channel === 'email' ? subject : channel.toUpperCase()}
          onChange={(e) => {
            if (channel === 'email') setSubject(e.target.value);
            updateCaret('subject', e);
          }}
          onFocus={(e) => updateCaret('subject', e)}
          onSelect={(e) => updateCaret('subject', e)}
          onClick={(e) => updateCaret('subject', e)}
          onKeyUp={(e) => updateCaret('subject', e)}
          disabled={channel !== 'email'}
        />
        <Stack gap={4}>
          <Group justify="space-between" align="center">
            <Text size="xs" fw={500} c="dimmed">
              Insert merge variable {activeField === 'subject' && channel === 'email' ? '(into Subject)' : '(into Message)'}:
            </Text>
            <Text size="xs" c="dimmed">
              Click to insert at cursor
            </Text>
          </Group>
          <Group gap={6} wrap="wrap" role="toolbar" aria-label="Template merge variables">
            {COMPOSE_TOKENS.map((item) => {
              const preview = resolveTokenPreview(item.key, interpolationValues);
              const tooltipText = preview ? `Resolves to: "${preview}"` : `No ${item.label.toLowerCase()} for this lead`;
              return (
                <Tooltip key={item.token} label={tooltipText} withArrow position="top">
                  <Button
                    size="compact-xs"
                    variant="light"
                    color="indigo"
                    role="button"
                    aria-label={`Insert ${item.token} merge variable`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleInsertToken(item.token)}
                  >
                    {item.token}
                  </Button>
                </Tooltip>
              );
            })}
          </Group>
        </Stack>
        <Textarea
          ref={bodyRef}
          label="Message"
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            updateCaret('body', e);
          }}
          onFocus={(e) => updateCaret('body', e)}
          onSelect={(e) => updateCaret('body', e)}
          onClick={(e) => updateCaret('body', e)}
          onKeyUp={(e) => updateCaret('body', e)}
          rows={8}
          description="Variables are pre-filled from the lead."
        />
        {channel === 'email' && (
          <Stack gap={4}>
            <Group justify="space-between" align="center">
              <Text size="xs" fw={500} c="dimmed">
                Attachments:
              </Text>
              <Button
                size="compact-xs"
                variant="light"
                color="indigo"
                leftSection={<IconPaperclip size={14} />}
                onClick={() => setPickerOpened(true)}
              >
                Attach from Library
              </Button>
            </Group>
            {attachedDocs.length > 0 ? (
              <Group gap={6} wrap="wrap">
                {attachedDocs.map((doc) => (
                  <Group key={doc.id} gap={4} wrap="nowrap" style={{ border: '1px solid var(--gds-border-card, var(--mantine-color-gray-3))', borderRadius: 4, padding: '2px 6px' }}>
                    <LabelTag tone="info" size="xs" label={`${doc.displayName} (${formatFileSize(doc.sizeBytes)})`} />
                    <ActionIcon
                      size="xs"
                      color="gray"
                      variant="subtle"
                      onClick={() => setAttachedDocs((prev) => prev.filter((d) => d.id !== doc.id))}
                      aria-label={`Remove ${doc.displayName}`}
                    >
                      <IconX size={10} />
                    </ActionIcon>
                  </Group>
                ))}
              </Group>
            ) : (
              <Text size="xs" c="dimmed">
                No library documents attached. Click above to attach collateral.
              </Text>
            )}
          </Stack>
        )}
        {channel === 'email' && (senderInfo.provider === 'gmail' || senderInfo.provider === 'outlook') && includeSignature && senderInfo.signatureText && (
          <Collapse expanded={showSignaturePreview}>
            <Paper p="xs" radius="sm" withBorder style={{ backgroundColor: 'var(--mantine-color-gray-0)' }}>
              <Text size="10px" fw={700} c="dimmed" tt="uppercase" mb={2}>
                {senderInfo.provider === 'outlook' ? 'Outlook' : 'Gmail'} Signature Preview ({selectedGmailAccount || senderInfo.email})
              </Text>
              <Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
                -- {'\n'}
                {senderInfo.signatureText}
              </Text>
            </Paper>
          </Collapse>
        )}
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Group gap="xs">
            {senderInfo.provider === 'gmail' || senderInfo.provider === 'outlook' ? (
              gmailAccounts.length > 1 ? (
                <Select
                  size="xs"
                  aria-label="Select sender mailbox account"
                  data={gmailAccounts.map((a) => ({
                    value: a.email,
                    label: a.label,
                  }))}
                  value={selectedGmailAccount}
                  onChange={(val) => {
                    if (!val) return;
                    setSelectedGmailAccount(val);
                    const chosen = gmailAccounts.find((a) => a.email === val);
                    if (chosen) {
                      setSenderInfo({
                        email: chosen.email,
                        provider: chosen.provider,
                        signatureText: chosen.signatureText,
                      });
                    }
                  }}
                  comboboxProps={{ withinPortal: true }}
                  w={260}
                />
              ) : (
                <StatusBadge status="success" size="xs">
                  {senderInfo.provider === 'outlook' ? 'Outlook Connected' : 'Gmail Connected'}:{' '}
                  {senderInfo.email || (senderInfo.provider === 'outlook' ? 'Personal Outlook' : 'Personal Gmail')}
                </StatusBadge>
              )
            ) : (
              <>
                <StatusBadge status="neutral" size="xs">
                  Sending via: System Email (Resend)
                </StatusBadge>
                {oauthConfigured.google && (
                  <Button
                    size="compact-xs"
                    variant="light"
                    color="indigo"
                    component="a"
                    href={`/api/integrations/gmail/connect?brand=${encodeURIComponent(brand)}&scopeType=user&returnUrl=${encodeURIComponent(typeof window !== 'undefined' ? window.location.pathname + window.location.search : `/sales/${brand}`)}`}
                  >
                    Connect Gmail
                  </Button>
                )}
                {oauthConfigured.microsoft && (
                  <Button
                    size="compact-xs"
                    variant="light"
                    component="a"
                    href={`/api/integrations/outlook/connect?brand=${encodeURIComponent(brand)}&scopeType=user&returnUrl=${encodeURIComponent(typeof window !== 'undefined' ? window.location.pathname + window.location.search : `/sales/${brand}`)}`}
                  >
                    Connect Outlook
                  </Button>
                )}
              </>
            )}
            {(senderInfo.provider === 'gmail' || senderInfo.provider === 'outlook') && channel === 'email' && (
              <>
                {senderInfo.signatureText && (
                  <>
                    <Button
                      size="compact-xs"
                      variant={includeSignature ? 'light' : 'subtle'}
                      color={includeSignature ? 'indigo' : 'gray'}
                      onClick={() => setIncludeSignature((v) => !v)}
                      title={includeSignature ? 'Click to exclude signature' : 'Click to include signature'}
                    >
                      {includeSignature ? 'Signature attached' : 'No signature'}
                    </Button>
                    {includeSignature && (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        color="gray"
                        leftSection={<IconEye size={12} />}
                        onClick={() => setShowSignaturePreview((v) => !v)}
                      >
                        {showSignaturePreview ? 'Hide preview' : 'Preview signature'}
                      </Button>
                    )}
                  </>
                )}
                {senderInfo.provider === 'gmail' && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="gray"
                    loading={syncingSignature}
                    leftSection={<IconRefresh size={12} />}
                    onClick={async () => {
                      setSyncingSignature(true);
                      try {
                        const activeAcc = gmailAccounts.find((a) => a.email === selectedGmailAccount) || gmailAccounts[0];
                        const res = await fetch('/api/user/integrations/gmail/signature/sync', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ id: activeAcc?.id || selectedGmailAccount || undefined }),
                        });
                        const data = await res.json().catch(() => ({}));
                        if (res.ok && data.ok) {
                          const sendAsMap = data.sendAsSignatures && typeof data.sendAsSignatures === 'object' ? data.sendAsSignatures : {};
                          setGmailAccounts((prev) =>
                            prev.map((acc) => {
                              const entry = sendAsMap[acc.email];
                              if (entry && typeof entry.signatureText === 'string') {
                                return { ...acc, signatureText: entry.signatureText };
                              }
                              if (acc.id === activeAcc?.id && typeof data.signatureText === 'string') {
                                return { ...acc, signatureText: data.signatureText };
                              }
                              return acc;
                            })
                          );
                          const nextSig =
                            (selectedGmailAccount && sendAsMap[selectedGmailAccount]?.signatureText) ??
                            data.signatureText ??
                            '';
                          setSenderInfo((prev) => ({ ...prev, signatureText: nextSig }));
                        }
                      } catch {
                        // non-fatal
                      } finally {
                        setSyncingSignature(false);
                      }
                    }}
                  >
                    Sync signature
                  </Button>
                )}
              </>
            )}
            {threadContext && channel === 'email' && (
              <Button
                size="compact-xs"
                variant={replyInThread ? 'light' : 'subtle'}
                color={replyInThread ? 'blue' : 'gray'}
                onClick={() => {
                  const next = !replyInThread;
                  setReplyInThread(next);
                  if (next && threadContext?.subject) {
                    const cleanSub = threadContext.subject.replace(/^(\s*(re|fwd|fw)\s*:\s*)+/gi, '').trim();
                    setSubject((prev) => (prev ? prev : `Re: ${cleanSub}`));
                  }
                }}
                title={replyInThread ? 'Click to start a new distinct thread' : 'Click to reply in existing thread'}
                aria-label="Send as reply in existing thread"
              >
                {replyInThread ? '↩ Reply in thread' : 'New thread'}
              </Button>
            )}
          </Group>
          <Group justify="flex-end" gap="sm">
            <Button variant="light" onClick={onClose} disabled={logging || sendingEmail}>Cancel</Button>
            {/* Issue #205 — "Log outreach" only ever writes a record (never
                sends); its busy label reads "Logging…", distinct from "Send
                email"'s own "Sending…" below — CLAUDE.md Rule 7: no label
                may imply a different interaction than the one it performs. */}
            <Button variant="light" onClick={handleSend} disabled={!canSend || logging || sendingEmail}>
              {logging ? 'Logging…' : 'Log outreach'}
            </Button>
            {channel === 'email' && (
              <Button color="red" onClick={handleSendEmail} disabled={!canSendEmail || logging || sendingEmail} loading={sendingEmail}>
                {senderInfo.provider === 'outlook'
                  ? 'Send via Outlook'
                  : senderInfo.provider === 'gmail'
                  ? 'Send via Gmail'
                  : 'Send email'}
              </Button>
            )}
          </Group>
        </Group>
        {channelBlockReason && (
          <Text size="xs" c="red">{channelBlockReason}</Text>
        )}
        {logError && (
          <Text size="xs" c="red" aria-live="polite">{logError}</Text>
        )}
        {sendError && (
          <Text size="xs" c="red" aria-live="polite">{sendError}</Text>
        )}

        <DocumentLibraryPickerModal
          opened={pickerOpened}
          onClose={() => setPickerOpened(false)}
          brand={brand}
          selectedDocumentIds={attachedDocs.map((d) => d.id)}
          onToggleDocument={(doc) => {
            setAttachedDocs((prev) =>
              prev.some((d) => d.id === doc.id)
                ? prev.filter((d) => d.id !== doc.id)
                : [...prev, doc]
            );
          }}
        />
      </Stack>
    </Modal>
  );
}
