import Link from 'next/link';
import { Button, Container, Paper, Stack, Text, Title } from '@mantine/core';
import { BrandLogo } from '@/app/components/BrandLogo';

export const metadata = { title: 'Access Denied' };

const REASON_MESSAGES: Record<string, string> = {
  access_denied: 'You declined to sign in. Reload the page if this was a mistake.',
  unauthorized_client: 'This application is not authorized with the SSO provider.',
};

export default async function AccessDeniedPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const message =
    (reason && REASON_MESSAGES[reason]) ||
    'Your access to this app has been revoked or denied by an SSO administrator.';

  return (
    <div style={{ position: 'relative', minHeight: 'calc(100dvh - 48px)', overflow: 'hidden' }}>
      <div className="page-waves" aria-hidden="true" />
      <Container size="xs" py={64} style={{ position: 'relative', zIndex: 6 }}>
        <Paper p="xl" radius="lg" withBorder>
          <Stack gap="md" align="center" style={{ textAlign: 'center' }}>
            <BrandLogo size={36} />
            <Text
              size="xs"
              fw={700}
              tt="uppercase"
              style={{ color: 'var(--color-accent)', letterSpacing: '0.1em' }}
            >
              Sign-in Status
            </Text>
            <Title order={2}>Access Denied</Title>
            <Text c="dimmed" ta="center">
              {message}
            </Text>
            <Button component={Link} href="/" variant="default" mt="xs">
              Back to Sales Lead Generator
            </Button>
          </Stack>
        </Paper>
      </Container>
    </div>
  );
}
