import { Container, Paper, Stack, Text, Title } from '@mantine/core';
import { BrandLogo } from '@/app/components/BrandLogo';
import { Heat } from '@/app/components/Heat';

export const metadata = { title: 'Welcome' };

export default function AccessPendingPage() {
  return (
    <div style={{ position: 'relative', minHeight: 'calc(100dvh - 48px)', overflow: 'hidden' }}>
      <div className="page-waves" aria-hidden="true" />
      <Container size="sm" py={56} style={{ position: 'relative', zIndex: 6 }}>
        <Heat variant="soft">
          <Paper p="xl" radius="lg" withBorder>
            <Stack gap="md" align="center" style={{ textAlign: 'center' }}>
              <BrandLogo size={40} />
              <Text
                size="xs"
                fw={700}
                tt="uppercase"
                style={{ color: 'var(--color-accent)', letterSpacing: '0.1em' }}
              >
                Workspace Access
              </Text>
              <Title order={2}>Welcome!</Title>
              <Text c="dimmed" ta="center" maw={420}>
                You&apos;re successfully signed in. We&apos;ll be in touch soon once you have access to your organization.
              </Text>
            </Stack>
          </Paper>
        </Heat>
      </Container>
    </div>
  );
}
