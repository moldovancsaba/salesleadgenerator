'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Container, Paper, Stack, Title, Text, Group, Button } from '@mantine/core';
import { InlineAlert, StatusBadge } from '@sovereignsquad/gds-core/client';
import { IconMailOff, IconCheck } from '@tabler/icons-react';

interface TokenInfo {
  valid: boolean;
  brand?: string;
  brandLabel?: string;
  maskedEmail?: string;
  alreadyUnsubscribed?: boolean;
  error?: string;
}

const COPY = {
  hu: {
    badge: 'E-mail beállítások',
    title: 'Leiratkozás az értesítésekről',
    loading: 'Hivatkozás ellenőrzése…',
    invalidTitle: 'Érvénytelen vagy lejárt leiratkozási hivatkozás',
    invalidMessage: 'Kérjük, nyisd meg közvetlenül az e-mail alján található leiratkozási linket.',
    confirmPrompt: (label: string, email: string) =>
      `Biztosan le szeretnél iratkozni a(z) ${label} értesítéseiről a következő címmel: ${email}?`,
    confirmBtn: 'Leiratkozás megerősítése',
    doneTitle: 'Sikeresen leiratkoztál',
    doneMessage: (label: string, email: string) =>
      `A(z) ${email} címre a továbbiakban nem küldünk értesítéseket a(z) ${label} felületéről.`,
    errorTitle: 'Hiba történt',
    errorFallback: 'A leiratkozást most nem sikerült végrehajtani. Kérjük, próbáld újra.',
  },
  en: {
    badge: 'Email Preferences',
    title: 'Unsubscribe from Emails',
    loading: 'Verifying unsubscribe link…',
    invalidTitle: 'Invalid unsubscribe link',
    invalidMessage: 'Please open the exact unsubscribe link included at the bottom of the email you received.',
    confirmPrompt: (label: string, email: string) =>
      `Confirm that you want to unsubscribe ${email} from future emails sent by ${label}.`,
    confirmBtn: 'Confirm Unsubscribe',
    doneTitle: 'You have been unsubscribed',
    doneMessage: (label: string, email: string) =>
      `${email} will no longer receive automated updates or outreach from ${label}.`,
    errorTitle: 'Unable to complete request',
    errorFallback: 'Could not process the unsubscribe request right now. Please try again.',
  },
} as const;

function UnsubscribeContent() {
  const searchParams = useSearchParams();
  const token = (searchParams.get('token') || '').trim();
  const langParam = (searchParams.get('lang') || '').trim().toLowerCase();

  const [info, setInfo] = useState<TokenInfo | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(token));
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [completed, setCompleted] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setInfo({ valid: false });
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/unsubscribe?token=${encodeURIComponent(token)}`);
        const data = (await res.json().catch(() => ({ valid: false }))) as TokenInfo;
        if (!cancelled) {
          setInfo(data);
          if (data.alreadyUnsubscribed) {
            setCompleted(true);
          }
        }
      } catch {
        if (!cancelled) {
          setInfo({ valid: false });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const useHungarian = langParam === 'hu' || info?.brand === 'csakegymenet';
  const t = useHungarian ? COPY.hu : COPY.en;
  const brandLabel = info?.brandLabel || info?.brand || 'Workspace';
  const maskedEmail = info?.maskedEmail || '';

  const handleConfirm = async () => {
    if (!token) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch('/api/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const data = (await res.json().catch(() => ({}))) as { unsubscribed?: boolean; error?: string };
      if (!res.ok || !data.unsubscribed) {
        setSubmitError(data.error || t.errorFallback);
      } else {
        setCompleted(true);
      }
    } catch {
      setSubmitError(t.errorFallback);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ position: 'relative', minHeight: 'calc(100dvh - 48px)', overflow: 'hidden' }}>
      <div className="page-waves" aria-hidden="true" />
      <Container size="sm" py={56} style={{ position: 'relative', zIndex: 6 }}>
        <Paper p={{ base: 'md', sm: 'xl' }} radius="lg" withBorder>
          <Stack gap="lg">
            <Group justify="space-between" align="center" wrap="wrap">
              <Group gap="xs" align="center">
                <IconMailOff size={20} />
                <Title order={1} size="h3">
                  {t.title}
                </Title>
              </Group>
              <StatusBadge status="neutral" size="xs">
                {t.badge}
              </StatusBadge>
            </Group>

            {loading ? (
              <Text size="sm" c="dimmed">
                {t.loading}
              </Text>
            ) : !info?.valid ? (
              <InlineAlert severity="warning" title={t.invalidTitle} message={t.invalidMessage} />
            ) : completed ? (
              <InlineAlert
                severity="success"
                title={t.doneTitle}
                message={t.doneMessage(brandLabel, maskedEmail)}
              />
            ) : (
              <Stack gap="md">
                <Text size="sm" lh={1.6}>
                  {t.confirmPrompt(brandLabel, maskedEmail)}
                </Text>
                {submitError && (
                  <InlineAlert severity="error" title={t.errorTitle} message={submitError} />
                )}
                <Group>
                  <Button
                    onClick={handleConfirm}
                    loading={submitting}
                    leftSection={<IconCheck size={16} />}
                  >
                    {t.confirmBtn}
                  </Button>
                </Group>
              </Stack>
            )}
          </Stack>
        </Paper>
      </Container>
    </div>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense fallback={null}>
      <UnsubscribeContent />
    </Suspense>
  );
}
