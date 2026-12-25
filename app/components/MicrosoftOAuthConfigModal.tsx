'use client';

import { useEffect, useState } from 'react';
import {
  Modal,
  Stack,
  Group,
  Text,
  TextInput,
  Button,
  Select,
  Paper,
  Anchor,
  CopyButton,
  Code,
} from '@mantine/core';
import { InlineAlert, LabelTag } from '@sovereignsquad/gds-core/client';
import { IconCopy, IconCheck, IconTrash, IconExternalLink } from '@tabler/icons-react';
import type { MicrosoftOAuthPublicStatus } from '@/lib/integration-connections';

type MicrosoftOAuthConfigModalProps = {
  opened: boolean;
  onClose: () => void;
  brand?: string;
  brandLabel?: string;
  canManagePlatform?: boolean;
  canManageBrand?: boolean;
  initialStatus?: MicrosoftOAuthPublicStatus | null;
  onSaved: (updated: MicrosoftOAuthPublicStatus) => void;
};

export function MicrosoftOAuthConfigModal({
  opened,
  onClose,
  brand,
  brandLabel,
  canManagePlatform = false,
  canManageBrand = false,
  initialStatus,
  onSaved,
}: MicrosoftOAuthConfigModalProps) {
  const defaultScope: 'platform' | 'brand' =
    canManagePlatform && (!brand || !initialStatus?.hasBrandOverride) ? 'platform' : 'brand';

  const [scope, setScope] = useState<'platform' | 'brand'>(defaultScope);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [authorityTenant, setAuthorityTenant] = useState('common');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<MicrosoftOAuthPublicStatus | null>(initialStatus || null);

  useEffect(() => {
    if (!opened) return;
    setError(null);
    setClientSecret('');
    const nextScope: 'platform' | 'brand' =
      canManagePlatform && (!brand || !initialStatus?.hasBrandOverride)
        ? 'platform'
        : canManageBrand && brand
        ? 'brand'
        : 'platform';
    setScope(nextScope);
    setLiveStatus(initialStatus || null);
    setClientId(initialStatus?.clientId || '');
    setAuthorityTenant(initialStatus?.authorityTenant || 'common');

    const query = brand ? `?brand=${encodeURIComponent(brand)}` : '';
    fetch(`/api/integrations/outlook/oauth-config${query}`)
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        if (json?.microsoftOAuth) {
          const st: MicrosoftOAuthPublicStatus = json.microsoftOAuth;
          setLiveStatus(st);
          if (st.clientId) setClientId(st.clientId);
          if (st.authorityTenant) setAuthorityTenant(st.authorityTenant);
          if (st.source === 'brand_db' && brand && canManageBrand) {
            setScope('brand');
          } else if (canManagePlatform) {
            setScope('platform');
          }
        }
      })
      .catch(() => {});
  }, [opened, brand, canManagePlatform, canManageBrand, initialStatus]);

  const redirectUri =
    liveStatus?.redirectUri ||
    (typeof window !== 'undefined'
      ? `${window.location.origin}/api/integrations/oauth/callback`
      : 'https://sales.haho.ai/api/integrations/oauth/callback');

  const scopeHasSavedSecret =
    scope === 'brand' ? Boolean(liveStatus?.hasBrandOverride) : Boolean(liveStatus?.hasPlatformConfig);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/integrations/outlook/oauth-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          ...(scope === 'brand' && brand ? { brand } : {}),
          clientId: clientId.trim(),
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          authorityTenant: authorityTenant.trim() || 'common',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setError(json?.error || 'Could not save Microsoft OAuth configuration.');
        return;
      }
      onSaved(json.microsoftOAuth);
      onClose();
    } catch {
      setError('Could not reach server to save Microsoft OAuth configuration.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveStoredConfig() {
    const scopeLabel =
      scope === 'platform'
        ? 'platform-wide Microsoft OAuth configuration'
        : `custom Microsoft OAuth override for ${brandLabel || brand}`;
    if (!window.confirm(`Remove the stored ${scopeLabel}?`)) return;
    setRemoving(true);
    setError(null);
    try {
      const query = new URLSearchParams({ scope });
      if (scope === 'brand' && brand) query.set('brand', brand);
      const res = await fetch(`/api/integrations/outlook/oauth-config?${query.toString()}`, {
        method: 'DELETE',
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        setError(json?.error || 'Could not remove stored Microsoft OAuth configuration.');
        return;
      }
      onSaved(json.microsoftOAuth);
      onClose();
    } catch {
      setError('Could not reach server to remove stored configuration.');
    } finally {
      setRemoving(false);
    }
  }

  const canChooseBothScopes = Boolean(canManagePlatform && canManageBrand && brand);

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Configure Microsoft 365 / Outlook OAuth"
      size="lg"
      zIndex={1100}
    >
      <Stack gap="sm">
        <Paper p="sm" withBorder radius="sm">
          <Stack gap={6}>
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Text size="xs" fw={700}>
                Microsoft Entra App Registration Checklist (2 min)
              </Text>
              <Anchor
                href="https://entra.microsoft.com"
                target="_blank"
                rel="noopener noreferrer"
                size="xs"
              >
                <Group gap={4} wrap="nowrap">
                  <span>Open Microsoft Entra</span>
                  <IconExternalLink size={12} />
                </Group>
              </Anchor>
            </Group>
            <Text size="xs" c="dimmed">
              1. In Microsoft Entra (or Azure Portal) → <strong>App registrations → New registration</strong>, register an app with platform <strong>Web</strong> and this exact Redirect URI:
            </Text>
            <Group gap="xs" align="center" wrap="nowrap">
              <Code style={{ flex: 1, overflowX: 'auto', whiteSpace: 'nowrap' }}>{redirectUri}</Code>
              <CopyButton value={redirectUri} timeout={2000}>
                {({ copied, copy }) => (
                  <Button
                    size="compact-xs"
                    variant="light"
                    leftSection={copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                    onClick={copy}
                  >
                    {copied ? 'Copied' : 'Copy URI'}
                  </Button>
                )}
              </CopyButton>
            </Group>
            <Text size="xs" c="dimmed">
              2. Under <strong>API permissions → Add a permission → Microsoft Graph → Delegated</strong>, add:{' '}
              <Code>User.Read</Code>, <Code>Mail.Read</Code>, <Code>Mail.ReadWrite</Code>,{' '}
              <Code>Mail.Send</Code>, and <Code>offline_access</Code>.
            </Text>
            <Text size="xs" c="dimmed">
              3. Under <strong>Certificates &amp; secrets → New client secret</strong>, copy the{' '}
              <strong>Value</strong> column (not the UUID Secret ID).
            </Text>
          </Stack>
        </Paper>

        {liveStatus?.configured && (
          <Group gap="xs" align="center">
            <LabelTag
              size="xs"
              tone="info"
              label={
                liveStatus.source === 'brand_db'
                  ? `Active: Workspace Override (${brandLabel || brand})`
                  : liveStatus.source === 'platform_db'
                  ? 'Active: Platform Default (Encrypted DB)'
                  : 'Active: Server Environment Variables'
              }
            />
            {liveStatus.clientIdMasked && (
              <Text size="xs" c="dimmed">
                Client ID: {liveStatus.clientIdMasked} · Authority: {liveStatus.authorityTenant}
              </Text>
            )}
          </Group>
        )}

        {canChooseBothScopes && (
          <Select
            label="Configuration Scope"
            description="Platform Default enables Outlook across all workspaces; Workspace Override scopes a client's single-tenant Entra app strictly to this workspace."
            data={[
              { value: 'platform', label: 'All Workspaces (Platform Default)' },
              {
                value: 'brand',
                label: `This Workspace Only (${brandLabel || brand})`,
              },
            ]}
            value={scope}
            onChange={(val) => setScope(val === 'brand' ? 'brand' : 'platform')}
          />
        )}

        <TextInput
          label="Application (client) ID"
          placeholder="11111111-2222-3333-4444-555555555555"
          description="Found on your Microsoft Entra App Registration Overview page."
          value={clientId}
          onChange={(e) => setClientId(e.currentTarget.value)}
          required
        />

        <TextInput
          label={
            scopeHasSavedSecret
              ? 'Client Secret (Value) — leave blank to keep existing encrypted secret'
              : 'Client Secret (Value)'
          }
          type="password"
          placeholder={scopeHasSavedSecret ? '••••••••••••••••••••••••' : 'Paste the Client Secret Value (not Secret ID)'}
          description="Encrypted at rest with AES-256-GCM and never displayed again."
          value={clientSecret}
          onChange={(e) => setClientSecret(e.currentTarget.value)}
          required={!scopeHasSavedSecret}
        />

        <TextInput
          label="Directory (tenant) ID"
          placeholder="common"
          description='Use "common" for multi-tenant + personal Outlook apps, "organizations" for any work/school M365 tenant, or paste a single-tenant Directory (tenant) UUID / domain (e.g. client.onmicrosoft.com).'
          value={authorityTenant}
          onChange={(e) => setAuthorityTenant(e.currentTarget.value)}
        />

        {error && <InlineAlert severity="error" title="Validation Error" message={error} />}

        <Group justify="space-between" align="center" mt="xs">
          <div>
            {scopeHasSavedSecret && (
              <Button
                size="xs"
                variant="subtle"
                color="red"
                leftSection={<IconTrash size={14} />}
                onClick={handleRemoveStoredConfig}
                loading={removing}
                disabled={saving}
              >
                Remove Stored Config
              </Button>
            )}
          </div>
          <Group gap="xs">
            <Button variant="subtle" color="gray" onClick={onClose} disabled={saving || removing}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              loading={saving}
              disabled={
                removing ||
                !clientId.trim() ||
                (!scopeHasSavedSecret && !clientSecret.trim())
              }
            >
              Verify &amp; Save
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
