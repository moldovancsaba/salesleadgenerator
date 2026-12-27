'use client';

import { useState, useEffect, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import { Modal, Box, Stack, Group, Title, Text, Button, Paper, Divider, Loader, Switch, NumberInput, Select, TextInput, Textarea } from '@mantine/core';
import { StatusBadge, LabelTag, InlineAlert } from '@sovereignsquad/gds-core/client';
import { IconMail, IconBrandGoogle, IconBrandWindows, IconCheck, IconAlertTriangle, IconRefresh, IconUnlink, IconCalendar, IconPlus, IconSettings } from '@tabler/icons-react';
import { useAuth } from './AuthProvider';
import { MicrosoftOAuthConfigModal } from './MicrosoftOAuthConfigModal';
import { formatOAuthCallbackErrorMessage, type MicrosoftOAuthPublicStatus } from '@/lib/integration-connections';

type SafeConnection = {
  id: string;
  provider: string;
  authMethod: string;
  providerAccountLabel?: string;
  userEmail?: string;
  isDefault?: boolean;
  status: 'active' | 'expired' | 'revoked' | 'error';
  lastVerifiedAt?: string;
  lastSyncError?: string;
  signatureText?: string;
  signatureSyncedAt?: string;
};

type CalendarSyncSettings = {
  syncEnabled: boolean;
  defaultDurationMinutes: number;
  autoSyncCadenceTasks: boolean;
};

const DEFAULT_CALENDAR_SETTINGS: CalendarSyncSettings = {
  syncEnabled: true,
  defaultDurationMinutes: 30,
  autoSyncCadenceTasks: true,
};

type Props = {
  opened: boolean;
  onClose: () => void;
  brand?: string;
  // 'page' renders inline like any other app screen (no overlay).
  variant?: 'modal' | 'page';
};

function AccountShell({
  page,
  opened,
  onClose,
  children,
}: {
  page: boolean;
  opened: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (page) {
    return (
      <Box px={{ base: 'sm', sm: 'md', md: 'lg' }} py="md" w="100%" maw={860} style={{ flex: 1, minWidth: 0 }}>
        <Title order={2} mb="md" style={{ fontSize: '1.5rem', fontWeight: 700 }}>My Account &amp; Integrations</Title>
        {children}
      </Box>
    );
  }
  return (
    <Modal opened={opened} onClose={onClose} title={<Title order={4}>My Account &amp; Integrations</Title>} size="md" centered>
      {children}
    </Modal>
  );
}

function formatRelativeTime(iso: string | undefined): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function UserSettingsModal({ opened, onClose, brand = 'sport-listing', variant = 'modal' }: Props) {
  const { user, isSuperAdmin, preferredStartScreen, hideNeedsReplyByBrand, refresh } = useAuth();
  const pathname = usePathname();
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [connections, setConnections] = useState<SafeConnection[]>([]);
  const [configured, setConfigured] = useState<{ google: boolean; microsoft?: boolean; encryption: boolean } | null>(null);
  const [microsoftOAuth, setMicrosoftOAuth] = useState<MicrosoftOAuthPublicStatus | null>(null);
  const [msConfigModalOpened, setMsConfigModalOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingSignatureId, setSyncingSignatureId] = useState<string | null>(null);
  const [outlookSignatureDrafts, setOutlookSignatureDrafts] = useState<Record<string, string>>({});
  const [savingOutlookSignatureId, setSavingOutlookSignatureId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [settingDefaultId, setSettingDefaultId] = useState<string | null>(null);
  const [calendarSettings, setCalendarSettings] = useState<CalendarSyncSettings>(DEFAULT_CALENDAR_SETTINGS);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarSaving, setCalendarSaving] = useState(false);
  const [asanaConn, setAsanaConn] = useState<{ status: string; asanaUserName?: string; asanaUserEmail?: string; lastError?: string | null } | null>(null);
  const [asanaPatInput, setAsanaPatInput] = useState('');
  const [asanaBusy, setAsanaBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const loadAsanaConnection = useCallback(async () => {
    try {
      const res = await fetch('/api/user/integrations/asana');
      if (res.ok) {
        const json = await res.json();
        setAsanaConn(json.connection || null);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadConnections = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/user/integrations?brand=${encodeURIComponent(brand)}`);
      if (res.ok) {
        const data = await res.json();
        const list: SafeConnection[] = data.connections || [];
        setConnections(list);
        setOutlookSignatureDrafts((prev) => {
          const next = { ...prev };
          for (const c of list) {
            if (c.provider === 'outlook' && next[c.id] === undefined) {
              next[c.id] = c.signatureText || '';
            }
          }
          return next;
        });
        if (data.configured) {
          setConfigured(data.configured);
        }
        if (data.microsoftOAuth) {
          setMicrosoftOAuth(data.microsoftOAuth);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, [brand]);

  const loadCalendarSettings = useCallback(async () => {
    setCalendarLoading(true);
    try {
      const res = await fetch(`/api/calendar/sync-settings?brand=${encodeURIComponent(brand)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.settings) {
          setCalendarSettings({
            syncEnabled: typeof data.settings.syncEnabled === 'boolean' ? data.settings.syncEnabled : true,
            defaultDurationMinutes: typeof data.settings.defaultDurationMinutes === 'number' ? data.settings.defaultDurationMinutes : 30,
            autoSyncCadenceTasks: typeof data.settings.autoSyncCadenceTasks === 'boolean' ? data.settings.autoSyncCadenceTasks : true,
          });
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setCalendarLoading(false);
    }
  }, [brand]);

  useEffect(() => {
    if (opened) {
      loadConnections();
      loadCalendarSettings();
      loadAsanaConnection();

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const err = params.get('error') || params.get('connect_error');
        const providerHint = params.get('connect_provider');
        const conn = params.get('connected');
        if (conn === 'gmail') {
          setFeedback({ type: 'success', message: 'Google account successfully connected!' });
        } else if (conn === 'outlook') {
          setFeedback({ type: 'success', message: 'Microsoft Outlook account successfully connected!' });
        } else if (err) {
          setFeedback({
            type: 'error',
            message: formatOAuthCallbackErrorMessage(err, providerHint),
          });
        }
        if (conn || err || providerHint) {
          params.delete('connected');
          params.delete('error');
          params.delete('connect_error');
          params.delete('connect_provider');
          const nextSearch = params.toString();
          const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
          window.history.replaceState(null, '', nextUrl);
        }
      }
    }
  }, [opened, loadConnections, loadCalendarSettings, loadAsanaConnection]);

  const gmailConnections = connections.filter((c) => c.provider === 'gmail' && c.status !== 'revoked');
  const outlookConnections = connections.filter((c) => c.provider === 'outlook' && c.status !== 'revoked');

  function handleConnectOutlook() {
    if (configured && configured.microsoft === false) {
      setFeedback({
        type: 'error',
        message: 'Microsoft OAuth is not configured on the server yet. An administrator must configure MICROSOFT_OAUTH_CLIENT_ID and MICROSOFT_OAUTH_CLIENT_SECRET.',
      });
      return;
    }
    if (configured && !configured.encryption) {
      setFeedback({
        type: 'error',
        message: 'Credential encryption is not configured on the server. INTEGRATION_CREDENTIALS_ENCRYPTION_KEY is required.',
      });
      return;
    }
    const returnUrl = typeof window !== 'undefined' ? window.location.pathname + window.location.search : pathname;
    const relativeUrl = `/api/integrations/outlook/connect?brand=${encodeURIComponent(brand)}&scopeType=user&returnUrl=${encodeURIComponent(returnUrl)}`;
    const fullUrl = new URL(relativeUrl, window.location.origin).toString();
    window.location.assign(fullUrl);
  }

  async function handleSetDefaultMailbox(provider: 'gmail' | 'outlook', id: string) {
    setSettingDefaultId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/user/integrations/${provider}/default`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({ type: 'success', message: 'Default sender mailbox updated.' });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to set default account.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to set default account.' });
    } finally {
      setSettingDefaultId(null);
    }
  }

  async function handleSyncMailbox(provider: 'gmail' | 'outlook', id?: string) {
    setSyncingId(id || `${provider}-all`);
    setFeedback(null);
    try {
      const url = `/api/user/integrations/${provider}/sync?brand=${encodeURIComponent(brand)}${id ? `&id=${encodeURIComponent(id)}` : ''}`;
      const res = await fetch(url, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const msg = data.ingested > 0
          ? `Synced ${data.ingested} new message${data.ingested === 1 ? '' : 's'} from your inbox!`
          : `Inbox checked — no new replies from CRM contacts (${data.skipped} messages skipped).`;
        setFeedback({ type: 'success', message: msg });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Sync could not be completed.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to sync messages.' });
    } finally {
      setSyncingId(null);
    }
  }

  async function handleTestMailbox(provider: 'gmail' | 'outlook', id: string) {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/user/integrations/${provider}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({
          type: 'success',
          message: provider === 'outlook' ? 'Microsoft Outlook connection verified and active.' : 'Gmail connection verified and active.',
        });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Verification failed. Reconnection may be required.' });
        await loadConnections();
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to test connection.' });
    } finally {
      setTestingId(null);
    }
  }

  async function handleSaveOutlookSignature(id: string) {
    setSavingOutlookSignatureId(id);
    setFeedback(null);
    try {
      const signatureText = outlookSignatureDrafts[id] ?? '';
      const res = await fetch('/api/user/integrations/outlook/signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, signatureText }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({
          type: 'success',
          message: data.signatureText ? 'Outlook signature saved.' : 'Outlook signature cleared.',
        });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save signature.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to save signature.' });
    } finally {
      setSavingOutlookSignatureId(null);
    }
  }

  async function handleDisconnectMailbox(provider: 'gmail' | 'outlook', id: string, label?: string) {
    const accountDesc = label ? ` (${label})` : '';
    const providerName = provider === 'outlook' ? 'Microsoft Outlook' : 'Google';
    if (!window.confirm(`Disconnect your ${providerName} account${accountDesc}? You will no longer be able to send or receive emails from this address.`)) {
      return;
    }
    setDisconnectingId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/user/integrations/${provider}/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        setFeedback({ type: 'success', message: `${providerName} account disconnected.` });
        setConnections((prev) => prev.filter((c) => c.id !== id));
        await loadConnections();
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'error', message: data.error || 'Failed to disconnect account.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Network error while disconnecting.' });
    } finally {
      setDisconnectingId(null);
    }
  }

  function handleConnectGmail() {
    if (configured && !configured.google) {
      setFeedback({
        type: 'error',
        message: 'Google OAuth is not configured on the server yet. An administrator must configure GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.',
      });
      return;
    }
    if (configured && !configured.encryption) {
      setFeedback({
        type: 'error',
        message: 'Credential encryption is not configured on the server. INTEGRATION_CREDENTIALS_ENCRYPTION_KEY is required.',
      });
      return;
    }
    const returnUrl = typeof window !== 'undefined'
      ? (() => {
          const clean = new URLSearchParams(window.location.search);
          clean.delete('connected');
          clean.delete('error');
          clean.delete('connect_error');
          clean.delete('connect_provider');
          const qs = clean.toString();
          return `${window.location.pathname}${qs ? `?${qs}` : ''}`;
        })()
      : pathname;
    const relativeUrl = `/api/integrations/gmail/connect?brand=${encodeURIComponent(brand)}&scopeType=user&returnUrl=${encodeURIComponent(returnUrl)}`;
    const fullUrl = new URL(relativeUrl, window.location.origin).toString();
    window.location.assign(fullUrl);
  }

  async function handleSetDefaultGmail(id: string) {
    setSettingDefaultId(id);
    setFeedback(null);
    try {
      const res = await fetch('/api/user/integrations/gmail/default', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({ type: 'success', message: 'Default Gmail sender account updated.' });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to set default account.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to set default account.' });
    } finally {
      setSettingDefaultId(null);
    }
  }

  async function handleSyncGmail(id?: string) {
    setSyncingId(id || 'all');
    setFeedback(null);
    try {
      const url = `/api/user/integrations/gmail/sync?brand=${encodeURIComponent(brand)}${id ? `&id=${encodeURIComponent(id)}` : ''}`;
      const res = await fetch(url, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const msg = data.ingested > 0
          ? `Synced ${data.ingested} new message${data.ingested === 1 ? '' : 's'} from your inbox!`
          : `Inbox checked — no new replies from CRM contacts (${data.skipped} messages skipped).`;
        setFeedback({ type: 'success', message: msg });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Sync could not be completed.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to sync messages.' });
    } finally {
      setSyncingId(null);
    }
  }

  async function handleTestGmail(id: string) {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await fetch('/api/user/integrations/gmail/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({ type: 'success', message: 'Gmail connection verified and active.' });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Verification failed. Reconnection may be required.' });
        await loadConnections();
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to test connection.' });
    } finally {
      setTestingId(null);
    }
  }

  async function handleRefreshSignature(id: string) {
    setSyncingSignatureId(id);
    setFeedback(null);
    try {
      const res = await fetch('/api/user/integrations/gmail/signature/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({
          type: 'success',
          message: data.signatureText ? 'Gmail signature synchronized successfully.' : 'Signature refreshed (no signature configured in Gmail).',
        });
        await loadConnections();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to sync signature.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to sync signature.' });
    } finally {
      setSyncingSignatureId(null);
    }
  }

  async function handleDisconnectGmail(id: string, label?: string) {
    const accountDesc = label ? ` (${label})` : '';
    if (!window.confirm(`Disconnect your Google account${accountDesc}? You will no longer be able to send or receive emails from this address.`)) {
      return;
    }
    setDisconnectingId(id);
    setFeedback(null);
    try {
      const res = await fetch('/api/user/integrations/gmail/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) {
        setFeedback({ type: 'success', message: 'Google account disconnected.' });
        setConnections((prev) => prev.filter((c) => c.id !== id));
        await loadConnections();
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback({ type: 'error', message: data.error || 'Failed to disconnect account.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Network error while disconnecting.' });
    } finally {
      setDisconnectingId(null);
    }
  }

  async function handleUpdateUserPreferences(patch: {
    preferredStartScreen?: string | null;
    hideNeedsReply?: { brand: string; hide: boolean };
  }) {
    setPrefsSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/user/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFeedback({ type: 'success', message: 'Workspace preference saved.' });
        await refresh();
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save workspace preference.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to update preferences.' });
    } finally {
      setPrefsSaving(false);
    }
  }

  async function handleUpdateCalendarSettings(patch: Partial<CalendarSyncSettings>) {
    setCalendarSaving(true);
    setFeedback(null);
    const updated = { ...calendarSettings, ...patch };
    setCalendarSettings(updated);
    try {
      const res = await fetch('/api/calendar/sync-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brand,
          ...updated,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setFeedback({ type: 'success', message: 'Google Calendar sync settings saved.' });
      } else {
        setFeedback({ type: 'error', message: data.error || 'Failed to save calendar settings.' });
      }
    } catch {
      setFeedback({ type: 'error', message: 'Could not reach server to update calendar settings.' });
    } finally {
      setCalendarSaving(false);
    }
  }

  const isGoogleConnected = gmailConnections.some((c) => c.status === 'active');
  const isAnyBusy = Boolean(testingId || syncingId || syncingSignatureId || savingOutlookSignatureId || disconnectingId || settingDefaultId);

  return (
    <AccountShell page={variant === 'page'} opened={opened} onClose={onClose}>
      <Stack gap="md">
        <Paper p="sm" withBorder radius="sm">
          <Group justify="space-between" align="center">
            <div>
              <Text size="sm" fw={600}>{user?.name || user?.email || 'User'}</Text>
              <Text size="xs" c="dimmed">{user?.email || 'No email associated'}</Text>
            </div>
            <LabelTag tone="info" size="xs" label={isSuperAdmin ? 'Super Admin' : 'Sales Rep'} />
          </Group>
          <Divider my="xs" />
          <Stack gap="xs">
            <Group justify="space-between" align="center" wrap="nowrap">
              <div>
                <Text size="sm" fw={500}>Default Start Screen</Text>
                <Text size="xs" c="dimmed">Where you land right after login</Text>
              </div>
              <Select
                size="xs"
                w={170}
                aria-label="Default Start Screen"
                value={preferredStartScreen || 'default'}
                disabled={prefsSaving}
                data={[
                  { value: 'default', label: 'Default (Forecast)' },
                  { value: 'today', label: 'Dashboard (Today)' },
                  { value: 'sales', label: 'Deals (Pipeline)' },
                  { value: 'inbox', label: 'Inbox' },
                ]}
                onChange={(val) =>
                  handleUpdateUserPreferences({
                    preferredStartScreen: val === 'default' || !val ? null : val,
                  })
                }
              />
            </Group>
            <Group justify="space-between" align="center" wrap="nowrap">
              <div>
                <Text size="sm" fw={500}>Hide &ldquo;Needs Reply&rdquo; queue in {brand}</Text>
                <Text size="xs" c="dimmed">Keep unread counts while hiding the Needs Reply filter and badge</Text>
              </div>
              <Switch
                aria-label={`Hide Needs Reply in ${brand}`}
                checked={Boolean(hideNeedsReplyByBrand?.[brand])}
                disabled={prefsSaving}
                color="indigo"
                onChange={(e) =>
                  handleUpdateUserPreferences({
                    hideNeedsReply: { brand, hide: e.currentTarget.checked },
                  })
                }
              />
            </Group>
          </Stack>
        </Paper>

        <div>
          <Title order={5} mb={4}>Personal Mailboxes (Google / Gmail)</Title>
          <Text size="xs" c="dimmed" mb={4}>
            Connect one or more Google accounts to send outreach emails directly from your personal or brand mailboxes and automatically sync lead replies.
          </Text>
          <Text size="xs" c="dimmed">
            By connecting, you authorize message sending and sync under our{' '}
            <Text component="a" href="/privacy" target="_blank" rel="noopener noreferrer" size="xs" c="indigo" inherit style={{ textDecoration: 'underline' }}>
              Privacy Policy
            </Text>{' '}
            and{' '}
            <Text component="a" href="/terms" target="_blank" rel="noopener noreferrer" size="xs" c="indigo" inherit style={{ textDecoration: 'underline' }}>
              Terms of Service
            </Text>. Google User Data is never used for AI/ML training or sold.
          </Text>
        </div>

        {loading ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        ) : gmailConnections.length > 0 ? (
          <Stack gap="sm">
            {gmailConnections.map((conn) => {
              const isConnActive = conn.status === 'active';
              const isTestingThis = testingId === conn.id;
              const isSyncingThis = syncingId === conn.id;
              const isSyncingSigThis = syncingSignatureId === conn.id;
              const isDisconnectingThis = disconnectingId === conn.id;
              const isSettingDefaultThis = settingDefaultId === conn.id;

              return (
                <Paper
                  key={conn.id}
                  p="sm"
                  withBorder
                  radius="sm"
                  style={{
                    borderColor: 'var(--gds-border-card, var(--mantine-color-gray-3))',
                  }}
                >
                  <Stack gap="xs">
                    <Group justify="space-between" align="center">
                      <Group gap="xs">
                        <IconBrandGoogle size={20} color={isConnActive ? 'red' : 'gray'} />
                        <div>
                          <Group gap={6} align="center">
                            <Text size="sm" fw={600}>
                              {conn.userEmail || conn.providerAccountLabel || user?.email || 'Connected Account'}
                            </Text>
                            {conn.isDefault && (
                              <LabelTag tone="info" size="xs" label="Default Sender" />
                            )}
                          </Group>
                          <Text size="xs" c="dimmed">
                            Verified: {formatRelativeTime(conn.lastVerifiedAt)}
                          </Text>
                        </div>
                      </Group>
                      <Group gap="xs">
                        {!conn.isDefault && isConnActive && (
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            color="blue"
                            onClick={() => handleSetDefaultGmail(conn.id)}
                            loading={isSettingDefaultThis}
                            disabled={isAnyBusy}
                          >
                            Set as Default
                          </Button>
                        )}
                        <StatusBadge status={isConnActive ? 'success' : 'danger'} size="xs">
                          {isConnActive ? 'Connected' : conn.status}
                        </StatusBadge>
                      </Group>
                    </Group>

                    {conn.lastSyncError && (
                      <Text size="xs" c="red">
                        Error: {conn.lastSyncError}
                      </Text>
                    )}

                    <Divider my={4} />

                    <Stack gap={6}>
                      <Group justify="space-between" align="center">
                        <Text size="xs" fw={600} c="dimmed">Gmail Signature</Text>
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          color="indigo"
                          leftSection={<IconRefresh size={12} />}
                          onClick={() => handleRefreshSignature(conn.id)}
                          loading={isSyncingSigThis}
                          disabled={isAnyBusy}
                        >
                          Refresh Signature
                        </Button>
                      </Group>
                      {conn.signatureText ? (
                        <Paper p="xs" withBorder bg="var(--mantine-color-gray-0)" radius="xs">
                          <Text size="xs" ff="monospace" style={{ whiteSpace: 'pre-wrap', maxHeight: 80, overflowY: 'auto' }}>
                            {conn.signatureText}
                          </Text>
                          {conn.signatureSyncedAt && (
                            <Text size="10px" c="dimmed" mt={4}>
                              Synced: {formatRelativeTime(conn.signatureSyncedAt)}
                            </Text>
                          )}
                        </Paper>
                      ) : (
                        <Text size="xs" c="dimmed">
                          No signature found in Gmail. Click Refresh Signature to sync.
                        </Text>
                      )}
                    </Stack>

                    <Divider my={4} />

                    <Group justify="flex-end" gap="xs">
                      <Button
                        size="xs"
                        variant="light"
                        color="blue"
                        leftSection={<IconRefresh size={14} />}
                        onClick={() => handleSyncGmail(conn.id)}
                        loading={isSyncingThis}
                        disabled={isAnyBusy}
                      >
                        Sync Emails Now
                      </Button>
                      <Button
                        size="xs"
                        variant="light"
                        color="gray"
                        leftSection={<IconCheck size={14} />}
                        onClick={() => handleTestGmail(conn.id)}
                        loading={isTestingThis}
                        disabled={isAnyBusy}
                      >
                        Test
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        color="red"
                        leftSection={<IconUnlink size={14} />}
                        onClick={() => handleDisconnectGmail(conn.id, conn.userEmail || conn.providerAccountLabel)}
                        loading={isDisconnectingThis}
                        disabled={isAnyBusy}
                      >
                        Disconnect
                      </Button>
                    </Group>
                  </Stack>
                </Paper>
              );
            })}

            <Button
              size="xs"
              variant="light"
              color="indigo"
              leftSection={<IconPlus size={14} />}
              onClick={handleConnectGmail}
              disabled={configured?.google === false || configured?.encryption === false || isAnyBusy}
            >
              + Connect another Google Account
            </Button>
          </Stack>
        ) : (
          <Paper p="sm" withBorder radius="sm">
            <Stack gap="xs">
              <Group justify="space-between" align="center">
                <Group gap="xs">
                  <IconBrandGoogle size={20} color="gray" />
                  <div>
                    <Text size="sm" fw={500}>Google / Gmail</Text>
                    <Text size="xs" c="dimmed">Not connected</Text>
                  </div>
                </Group>
                <StatusBadge status="neutral" size="xs">Not Connected</StatusBadge>
              </Group>

              {configured?.google === false && (
                <InlineAlert
                  severity="warning"
                  title="Google OAuth Setup Required"
                  message="Google OAuth credentials are not configured in this deployment environment."
                />
              )}

              {configured?.google && configured?.encryption === false && (
                <InlineAlert
                  severity="warning"
                  title="Encryption Key Required"
                  message="Credential encryption key is missing in this deployment environment."
                />
              )}

              <Button
                size="sm"
                color="indigo"
                leftSection={<IconBrandGoogle size={16} />}
                onClick={handleConnectGmail}
                mt="xs"
                disabled={configured?.google === false || configured?.encryption === false}
              >
                {configured?.google === false
                  ? 'Google OAuth Setup Required'
                  : configured?.encryption === false
                  ? 'Encryption Key Setup Required'
                  : 'Connect with Google'}
              </Button>
            </Stack>
          </Paper>
        )}

        <Divider my="xs" />

        <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
          <div style={{ flex: 1, minWidth: 220 }}>
            <Title order={5} mb={4}>Personal Mailboxes (Microsoft 365 / Outlook)</Title>
            <Text size="xs" c="dimmed">
              Connect one or more Microsoft 365, Exchange Online, or Outlook.com accounts to send outreach via Microsoft Graph and sync lead replies automatically.
            </Text>
          </div>
          {(isSuperAdmin || microsoftOAuth?.canManageBrand || microsoftOAuth?.canManagePlatform) && (
            <Button
              size="compact-xs"
              variant="light"
              leftSection={<IconSettings size={13} />}
              onClick={() => setMsConfigModalOpened(true)}
            >
              {configured?.microsoft ? 'OAuth App Settings' : 'Configure Microsoft OAuth'}
            </Button>
          )}
        </Group>

        {loading ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        ) : outlookConnections.length > 0 ? (
          <Stack gap="sm">
            {outlookConnections.map((conn) => {
              const isConnActive = conn.status === 'active';
              const isTestingThis = testingId === conn.id;
              const isSyncingThis = syncingId === conn.id;
              const isSavingSigThis = savingOutlookSignatureId === conn.id;
              const isDisconnectingThis = disconnectingId === conn.id;
              const isSettingDefaultThis = settingDefaultId === conn.id;
              const sigDraft = outlookSignatureDrafts[conn.id] ?? conn.signatureText ?? '';

              return (
                <Paper
                  key={conn.id}
                  p="sm"
                  withBorder
                  radius="sm"
                  style={{
                    borderColor: 'var(--gds-border-card, var(--mantine-color-gray-3))',
                  }}
                >
                  <Stack gap="xs">
                    <Group justify="space-between" align="center">
                      <Group gap="xs">
                        <IconBrandWindows size={20} color="var(--color-accent-icon)" />
                        <div>
                          <Group gap={6} align="center">
                            <Text size="sm" fw={600}>
                              {conn.userEmail || conn.providerAccountLabel || user?.email || 'Connected Outlook Account'}
                            </Text>
                            {conn.isDefault && (
                              <LabelTag tone="info" size="xs" label="Default Sender" />
                            )}
                          </Group>
                          <Text size="xs" c="dimmed">
                            Verified: {formatRelativeTime(conn.lastVerifiedAt)}
                          </Text>
                        </div>
                      </Group>
                      <Group gap="xs">
                        {!conn.isDefault && isConnActive && (
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            onClick={() => handleSetDefaultMailbox('outlook', conn.id)}
                            loading={isSettingDefaultThis}
                            disabled={isAnyBusy}
                          >
                            Set as Default
                          </Button>
                        )}
                        <StatusBadge status={isConnActive ? 'success' : 'danger'} size="xs">
                          {isConnActive ? 'Connected' : conn.status}
                        </StatusBadge>
                      </Group>
                    </Group>

                    {conn.lastSyncError && (
                      <Text size="xs" c="red">
                        Error: {conn.lastSyncError}
                      </Text>
                    )}

                    <Divider my={4} />

                    <Stack gap={6}>
                      <Group justify="space-between" align="center">
                        <Text size="xs" fw={600} c="dimmed">Outlook Signature (Plain Text)</Text>
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          onClick={() => handleSaveOutlookSignature(conn.id)}
                          loading={isSavingSigThis}
                          disabled={isAnyBusy}
                        >
                          Save Signature
                        </Button>
                      </Group>
                      <Textarea
                        size="xs"
                        minRows={2}
                        maxRows={4}
                        autosize
                        aria-label={`Outlook signature for ${conn.userEmail || 'mailbox'}`}
                        placeholder="Optional signature appended to outbound Outlook emails…"
                        value={sigDraft}
                        onChange={(e) => {
                          const val = e.currentTarget.value;
                          setOutlookSignatureDrafts((prev) => ({ ...prev, [conn.id]: val }));
                        }}
                      />
                    </Stack>

                    <Divider my={4} />

                    <Group justify="flex-end" gap="xs">
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={<IconRefresh size={14} />}
                        onClick={() => handleSyncMailbox('outlook', conn.id)}
                        loading={isSyncingThis}
                        disabled={isAnyBusy}
                      >
                        Sync Emails Now
                      </Button>
                      <Button
                        size="xs"
                        variant="light"
                        leftSection={<IconCheck size={14} />}
                        onClick={() => handleTestMailbox('outlook', conn.id)}
                        loading={isTestingThis}
                        disabled={isAnyBusy}
                      >
                        Test
                      </Button>
                      <Button
                        size="xs"
                        variant="subtle"
                        color="red"
                        leftSection={<IconUnlink size={14} />}
                        onClick={() => handleDisconnectMailbox('outlook', conn.id, conn.userEmail || conn.providerAccountLabel)}
                        loading={isDisconnectingThis}
                        disabled={isAnyBusy}
                      >
                        Disconnect
                      </Button>
                    </Group>
                  </Stack>
                </Paper>
              );
            })}

            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlus size={14} />}
              onClick={handleConnectOutlook}
              disabled={configured?.microsoft === false || configured?.encryption === false || isAnyBusy}
            >
              + Connect another Microsoft Account
            </Button>
          </Stack>
        ) : (
          <Paper p="sm" withBorder radius="sm">
            <Stack gap="xs">
              <Group justify="space-between" align="center">
                <Group gap="xs">
                  <IconBrandWindows size={20} color="var(--color-text-muted)" />
                  <div>
                    <Text size="sm" fw={500}>Microsoft 365 / Outlook</Text>
                    <Text size="xs" c="dimmed">Not connected</Text>
                  </div>
                </Group>
                <StatusBadge status="neutral" size="xs">Not Connected</StatusBadge>
              </Group>

              {configured?.microsoft === false && (
                <InlineAlert
                  severity="warning"
                  title="Microsoft OAuth Setup Required"
                  message={
                    isSuperAdmin || microsoftOAuth?.canManageBrand || microsoftOAuth?.canManagePlatform
                      ? 'Add your Microsoft Entra Application (client) ID and Client Secret below (or configure MICROSOFT_OAUTH_CLIENT_ID and MICROSOFT_OAUTH_CLIENT_SECRET in Vercel) to enable Outlook connections.'
                      : 'Ask your workspace administrator to configure Microsoft OAuth in Settings -> Integrations before connecting an Outlook mailbox.'
                  }
                />
              )}

              {configured?.microsoft && configured?.encryption === false && (
                <InlineAlert
                  severity="warning"
                  title="Encryption Key Required"
                  message="Credential encryption key is missing in this deployment environment."
                />
              )}

              {configured?.microsoft === false &&
              (isSuperAdmin || microsoftOAuth?.canManageBrand || microsoftOAuth?.canManagePlatform) &&
              configured?.encryption !== false ? (
                <Button
                  size="sm"
                  variant="light"
                  leftSection={<IconSettings size={16} />}
                  onClick={() => setMsConfigModalOpened(true)}
                  mt="xs"
                >
                  Configure Microsoft OAuth App
                </Button>
              ) : (
                <Button
                  size="sm"
                  leftSection={<IconMail size={16} />}
                  onClick={handleConnectOutlook}
                  mt="xs"
                  disabled={configured?.microsoft === false || configured?.encryption === false}
                >
                  {configured?.microsoft === false
                    ? 'Microsoft OAuth Setup Required'
                    : configured?.encryption === false
                    ? 'Encryption Key Setup Required'
                    : 'Connect with Microsoft'}
                </Button>
              )}
            </Stack>
          </Paper>
        )}

        <MicrosoftOAuthConfigModal
          opened={msConfigModalOpened}
          onClose={() => setMsConfigModalOpened(false)}
          brand={brand}
          canManagePlatform={Boolean(isSuperAdmin || microsoftOAuth?.canManagePlatform)}
          canManageBrand={Boolean(isSuperAdmin || microsoftOAuth?.canManageBrand)}
          initialStatus={microsoftOAuth}
          onSaved={(updated) => {
            setMicrosoftOAuth(updated);
            setConfigured((prev) =>
              prev ? { ...prev, microsoft: updated.configured } : { google: false, microsoft: updated.configured, encryption: true }
            );
            setFeedback({
              type: 'success',
              message: updated.configured
                ? 'Microsoft OAuth configuration saved! You can now click "Connect with Microsoft".'
                : 'Stored Microsoft OAuth configuration removed.',
            });
          }}
        />

        <Divider my="xs" />

        <div>
          <Group gap="xs" align="center" mb={4}>
            <IconCalendar size={18} color="var(--mantine-color-indigo-6)" />
            <Title order={5}>Google Calendar Task Reminders</Title>
          </Group>
          <Text size="xs" c="dimmed">
            Sync scheduled CRM cadence tasks (phone calls, LinkedIn steps, follow-ups) directly to your Google Calendar.
          </Text>
        </div>

        <Paper p="sm" withBorder radius="sm">
          <Stack gap="sm">
            <Group justify="space-between" align="center">
              <div>
                <Text size="sm" fw={500}>Calendar Sync Active</Text>
                <Text size="xs" c="dimmed">Create and update reminder events for your assigned tasks</Text>
              </div>
              <Switch
                checked={calendarSettings.syncEnabled}
                onChange={(e) => handleUpdateCalendarSettings({ syncEnabled: e.currentTarget.checked })}
                disabled={!isGoogleConnected || calendarSaving || calendarLoading}
                color="indigo"
              />
            </Group>

            <Divider />

            <Group justify="space-between" align="center">
              <div>
                <Text size="sm" fw={500}>Auto-sync Cadence Tasks</Text>
                <Text size="xs" c="dimmed">Automatically generate timed calendar reminders when sequence steps mature</Text>
              </div>
              <Switch
                checked={calendarSettings.autoSyncCadenceTasks}
                onChange={(e) => handleUpdateCalendarSettings({ autoSyncCadenceTasks: e.currentTarget.checked })}
                disabled={!isGoogleConnected || !calendarSettings.syncEnabled || calendarSaving || calendarLoading}
                color="indigo"
              />
            </Group>

            <Divider />

            <Group justify="space-between" align="center">
              <div>
                <Text size="sm" fw={500}>Default Reminder Duration</Text>
                <Text size="xs" c="dimmed">Timed events start at the task scheduled due time</Text>
              </div>
              <NumberInput
                value={calendarSettings.defaultDurationMinutes}
                onChange={(val) => {
                  const num = typeof val === 'number' ? val : parseInt(val as string, 10);
                  if (!isNaN(num)) {
                    handleUpdateCalendarSettings({ defaultDurationMinutes: Math.max(5, Math.min(480, num)) });
                  }
                }}
                min={5}
                max={480}
                step={5}
                disabled={!isGoogleConnected || !calendarSettings.syncEnabled || calendarSaving || calendarLoading}
                size="xs"
                w={90}
                rightSection={<Text size="10px" c="dimmed" pr={4}>min</Text>}
              />
            </Group>

            {!isGoogleConnected ? (
              <InlineAlert
                severity="warning"
                title="Google Account Required"
                message="Connect your Google account above to enable Google Calendar reminder synchronization."
              />
            ) : (
              <InlineAlert
                severity="info"
                title="Calendar Reminders"
                message="Google Calendar events serve as personal reminders. Sequence progression and deal movement always depend on completing tasks in the CRM."
              />
            )}
          </Stack>
        </Paper>

        <Paper p="sm" withBorder radius="sm">
          <Stack gap="xs">
            <Group justify="space-between" align="center">
              <div>
                <Text size="sm" fw={600}>Personal Asana To-Dos (Today Dashboard)</Text>
                <Text size="xs" c="dimmed">
                  {asanaConn && asanaConn.status === 'active'
                    ? `Connected as ${asanaConn.asanaUserEmail || asanaConn.asanaUserName || 'Asana user'}`
                    : 'Read-only assigned open tasks on your Today dashboard'}
                </Text>
              </div>
              {asanaConn && asanaConn.status === 'active' ? (
                <StatusBadge status="success" size="xs">Connected</StatusBadge>
              ) : asanaConn && (asanaConn.status === 'expired' || asanaConn.status === 'error') ? (
                <StatusBadge status="danger" size="xs">Reconnect Needed</StatusBadge>
              ) : (
                <StatusBadge status="neutral" size="xs">Disconnected</StatusBadge>
              )}
            </Group>
            {asanaConn?.lastError && (
              <Text size="xs" c="red">{asanaConn.lastError}</Text>
            )}
            <Group gap="xs" align="flex-end">
              <TextInput
                size="xs"
                style={{ flex: 1 }}
                type="password"
                placeholder="Paste Asana Personal Access Token…"
                value={asanaPatInput}
                onChange={(e) => setAsanaPatInput(e.currentTarget.value)}
              />
              <Button
                size="xs"
                variant="light"
                loading={asanaBusy}
                disabled={!asanaPatInput.trim()}
                onClick={async () => {
                  setAsanaBusy(true);
                  setFeedback(null);
                  try {
                    const res = await fetch('/api/user/integrations/asana', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ token: asanaPatInput.trim() }),
                    });
                    const json = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(json?.error || 'Could not verify Asana token');
                    setAsanaPatInput('');
                    await loadAsanaConnection();
                    setFeedback({ type: 'success', message: 'Asana connected — your assigned to-dos now appear on Today.' });
                  } catch (err: any) {
                    setFeedback({ type: 'error', message: err?.message || 'Failed to connect Asana' });
                  } finally {
                    setAsanaBusy(false);
                  }
                }}
              >
                {asanaConn ? 'Reconnect' : 'Connect'}
              </Button>
              {asanaConn && (
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  loading={asanaBusy}
                  onClick={async () => {
                    setAsanaBusy(true);
                    try {
                      await fetch('/api/user/integrations/asana', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'disconnect' }),
                      });
                      setAsanaConn(null);
                      setFeedback({ type: 'success', message: 'Asana disconnected.' });
                    } finally {
                      setAsanaBusy(false);
                    }
                  }}
                >
                  Disconnect
                </Button>
              )}
            </Group>
          </Stack>
        </Paper>

        {feedback && (
          <Paper p="xs" radius="sm" bg={feedback.type === 'success' ? 'green.0' : 'red.0'}>
            <Group gap="xs">
              {feedback.type === 'success' ? (
                <IconCheck size={16} color="green" />
              ) : (
                <IconAlertTriangle size={16} color="red" />
              )}
              <Text size="xs" c={feedback.type === 'success' ? 'green.9' : 'red.9'}>
                {feedback.message}
              </Text>
            </Group>
          </Paper>
        )}

        <Group justify="space-between" align="center" mt="xs">
          <Group gap="xs">
            <Text component="a" href="/privacy" target="_blank" rel="noopener noreferrer" size="xs" c="dimmed">
              Privacy Policy
            </Text>
            <Text size="xs" c="dimmed">•</Text>
            <Text component="a" href="/terms" target="_blank" rel="noopener noreferrer" size="xs" c="dimmed">
              Terms of Service
            </Text>
          </Group>
          {variant !== 'page' && (
            <Button variant="default" onClick={onClose} size="sm">
              Close
            </Button>
          )}
        </Group>
      </Stack>
    </AccountShell>
  );
}
