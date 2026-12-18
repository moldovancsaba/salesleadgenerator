'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import {
  Box,
  Title,
  Text,
  Group,
  Stack,
  Paper,
  ActionIcon,
  TextInput,
  SegmentedControl,
  Button,
  Divider,
  Collapse,
  Tooltip,
  Container,
  Grid,
  Loader,
} from '@mantine/core';
import { LabelTag, StatusBadge } from '@sovereignsquad/gds-core/client';
import {
  IconSparkles,
  IconCalendar,
  IconSearch,
  IconX,
  IconLink,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconRocket,
  IconBug,
  IconShieldLock,
  IconFileText,
  IconArrowLeft,
  IconArrowUp,
} from '@tabler/icons-react';
import type { ReleaseNote, ReleaseCategory, ReleaseItem } from '@/lib/release-notes-parser';
import { filterReleaseNotes } from '@/lib/release-notes-parser';
import { APP_VERSION } from '@/lib/release-notes-dates';

interface WhatsNewClientProps {
  initialNotes: ReleaseNote[];
  brand: string;
  label: string;
}

export function WhatsNewClient({ initialNotes, brand, label }: WhatsNewClientProps) {
  const [notes, setNotes] = useState<ReleaseNote[]>(initialNotes);
  const [loadingFallback, setLoadingFallback] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ReleaseCategory>('all');
  const [visibleCount, setVisibleCount] = useState(15);
  const [expandedVersions, setExpandedVersions] = useState<Record<string, boolean>>({});
  const [copiedVersion, setCopiedVersion] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('slg_seen_version', APP_VERSION);
    } catch {
      // Safe fallback
    }
  }, []);

  useEffect(() => {
    if (initialNotes && initialNotes.length > 0) {
      setNotes(initialNotes);
      return;
    }
    let mounted = true;
    setLoadingFallback(true);
    fetch('/api/release-notes?limit=100')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (mounted && Array.isArray(data?.notes) && data.notes.length > 0) {
          setNotes(data.notes);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoadingFallback(false);
      });
    return () => {
      mounted = false;
    };
  }, [initialNotes]);

  // Filter notes in memory
  const filteredNotes = useMemo(() => {
    return filterReleaseNotes(notes, { query, category });
  }, [notes, query, category]);

  const displayedNotes = useMemo(() => {
    return filteredNotes.slice(0, visibleCount);
  }, [filteredNotes, visibleCount]);

  const hasMore = visibleCount < filteredNotes.length;

  const toggleExpand = (version: string) => {
    setExpandedVersions((prev) => ({ ...prev, [version]: !prev[version] }));
  };

  const copyReleaseLink = (version: string) => {
    const slug = `v${version.replace(/\./g, '-')}`;
    const url = `${window.location.origin}/whats-new#${slug}`;
    navigator.clipboard?.writeText(url).then(() => {
      setCopiedVersion(version);
      setTimeout(() => setCopiedVersion(null), 2000);
    });
  };

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <Box
      style={{
        position: 'relative',
        background: 'var(--color-cloud)',
        minHeight: 'calc(100vh - 48px)',
        paddingBottom: '60px',
        overflow: 'hidden',
      }}
    >
      <div className="page-waves" aria-hidden="true" />
      {/* Hero Header */}
      <Box
        style={{
          position: 'relative',
          zIndex: 6,
          background: 'var(--color-surface)',
          borderBottom: '1px solid var(--color-line)',
          padding: '24px 16px',
        }}
      >
        <Container size="lg">
          <Group justify="space-between" align="flex-start" wrap="wrap" gap="md">
            <Stack gap={6}>
              <Group gap="xs">
                <Button
                  component={Link}
                  href={brand ? `/sales/${brand}` : '/'}
                  variant="subtle"
                  size="compact-xs"
                  color="gray"
                  leftSection={<IconArrowLeft size={14} />}
                >
                  {brand ? `Back to ${label}` : 'Back to Home'}
                </Button>
                <LabelTag tone="info" size="sm" label="Changelog & Updates" />
              </Group>
              <Title order={2} style={{ fontSize: '24px', fontWeight: 800 }}>
                What&apos;s New in Sales Lead Generator
              </Title>
              <Text size="sm" c="dimmed">
                Detailed release notes, newly shipped capabilities, and continuous improvements ordered from newest to oldest.
              </Text>
            </Stack>

            <Group gap="xs" align="center">
              <Paper
                withBorder
                p="xs"
                radius="md"
                style={{
                  background: 'var(--color-white)',
                  borderColor: 'var(--color-line)',
                }}
              >
                <Group gap="xs">
                  <IconSparkles size={16} color="var(--color-accent)" />
                  <Stack gap={0}>
                    <Text size="xs" fw={700} style={{ color: 'var(--color-navy)' }}>
                      Latest: v{notes[0]?.version || APP_VERSION}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {notes[0]?.formattedDate || 'October 22, 2026'}
                    </Text>
                  </Stack>
                </Group>
              </Paper>
            </Group>
          </Group>

          {/* Filter Bar */}
          <Divider my="md" />
          <Grid gap="md" align="center">
            <Grid.Col span={{ base: 12, sm: 6, md: 5 }}>
              <TextInput
                placeholder="Search releases (e.g. inbox, sso, encoding, contacts)..."
                value={query}
                onChange={(e) => {
                  setQuery(e.currentTarget.value);
                  setVisibleCount(15);
                }}
                leftSection={<IconSearch size={16} />}
                rightSection={
                  query ? (
                    <ActionIcon size="xs" variant="subtle" onClick={() => setQuery('')} aria-label="Clear search">
                      <IconX size={14} />
                    </ActionIcon>
                  ) : null
                }
                radius="md"
                size="sm"
              />
            </Grid.Col>

            <Grid.Col span={{ base: 12, sm: 6, md: 7 }}>
              <Group gap="xs" justify="flex-end" wrap="wrap">
                <SegmentedControl
                  size="xs"
                  value={category}
                  onChange={(val) => {
                    setCategory(val as ReleaseCategory);
                    setVisibleCount(15);
                  }}
                  data={[
                    { label: 'All Updates', value: 'all' },
                    { label: '🚀 What\'s New', value: 'new' },
                    { label: '🛠️ What\'s Fixed', value: 'fix' },
                    { label: '🔒 Security', value: 'security' },
                  ]}
                />
              </Group>
            </Grid.Col>
          </Grid>
        </Container>
      </Box>

      {/* Main Content Area */}
      <Container size="lg" mt="lg" style={{ position: 'relative', zIndex: 6 }}>
        <Grid gap="xl">
          {/* Main Feed: Blog Cards */}
          <Grid.Col span={{ base: 12, md: 8, lg: 9 }}>
            {loadingFallback ? (
              <Paper withBorder p="xl" radius="lg" style={{ textAlign: 'center', background: 'var(--color-white)' }}>
                <Loader size="sm" color="navy" style={{ margin: '0 auto 12px' }} />
                <Text size="sm" c="dimmed">Loading release notes...</Text>
              </Paper>
            ) : displayedNotes.length === 0 ? (
              <Paper withBorder p="xl" radius="lg" style={{ textAlign: 'center', background: 'var(--color-white)' }}>
                <IconSearch size={36} color="var(--color-muted)" style={{ margin: '0 auto 12px' }} />
                <Title order={4} mb="xs">No releases match your search</Title>
                <Text size="sm" c="dimmed" mb="md">
                  No release notes found for &quot;{query}&quot; in the &quot;{category}&quot; category.
                </Text>
                <Button
                  variant="light"
                  size="xs"
                  onClick={() => {
                    setQuery('');
                    setCategory('all');
                  }}
                >
                  Reset filters
                </Button>
              </Paper>
            ) : (
              <Stack gap="lg">
                {displayedNotes.map((note, index) => {
                  const isLatest = index === 0 && !query && category === 'all';
                  const slug = `v${note.version.replace(/\./g, '-')}`;
                  const isExpanded = !!expandedVersions[note.version];

                  return (
                    <Paper
                      key={note.version}
                      id={slug}
                      withBorder
                      radius="lg"
                      p="lg"
                      style={{
                        background: 'var(--color-white)',
                        borderColor: isLatest ? 'var(--color-navy)' : 'var(--color-line)',
                        borderWidth: isLatest ? '2px' : '1px',
                        transition: 'box-shadow 0.2s ease',
                      }}
                    >
                      {/* Release Card Header */}
                      <Group justify="space-between" align="flex-start" wrap="wrap" gap="xs" mb="sm">
                        <Group gap="xs" wrap="wrap" align="center">
                          <LabelTag
                            size="sm"
                            tone={isLatest ? 'info' : 'neutral'}
                            label={`v${note.version}`}
                          />

                          {isLatest && (
                            <StatusBadge size="xs" status="success">
                              Latest Release
                            </StatusBadge>
                          )}

                          <Group gap={4} c="dimmed" wrap="nowrap">
                            <IconCalendar size={14} />
                            <Text size="xs" fw={500}>
                              {note.formattedDate}
                            </Text>
                          </Group>

                          <LabelTag size="xs" tone="neutral" label={note.relativeAge} />
                        </Group>

                        <Group gap={6}>
                          {note.newCount > 0 && (
                            <StatusBadge size="xs" status="success">
                              {`${note.newCount} New`}
                            </StatusBadge>
                          )}
                          {note.fixCount > 0 && (
                            <StatusBadge size="xs" status="info">
                              {`${note.fixCount} Fixed`}
                            </StatusBadge>
                          )}
                          {note.securityCount > 0 && (
                            <StatusBadge size="xs" status="warning">
                              {`${note.securityCount} Security`}
                            </StatusBadge>
                          )}
                          <Tooltip label={copiedVersion === note.version ? 'Link copied!' : 'Copy direct link to release'}>
                            <ActionIcon
                              size="sm"
                              variant="subtle"
                              color={copiedVersion === note.version ? 'teal' : 'gray'}
                              onClick={() => copyReleaseLink(note.version)}
                              aria-label="Copy link to release"
                            >
                              {copiedVersion === note.version ? <IconCheck size={14} /> : <IconLink size={14} />}
                            </ActionIcon>
                          </Tooltip>
                        </Group>
                      </Group>

                      {/* Release Title */}
                      <Title
                        order={3}
                        style={{
                          fontSize: '18px',
                          fontWeight: 700,
                          lineHeight: 1.3,
                          marginBottom: '12px',
                        }}
                      >
                        {note.title}
                      </Title>

                      {/* Itemized Highlights */}
                      <Stack gap="sm" mt="sm">
                        {note.items.map((item: ReleaseItem, itemIdx: number) => {
                          const isNew = item.type === 'new';
                          const isFix = item.type === 'fix';
                          const isSec = item.type === 'security';
                          const isDoc = item.type === 'doc';

                          const badgeColor = isNew
                            ? 'teal'
                            : isFix
                              ? 'blue'
                              : isSec
                                ? 'violet'
                                : isDoc
                                  ? 'gray'
                                  : 'indigo';

                          const badgeLabel = isNew
                            ? 'NEW'
                            : isFix
                              ? 'FIX'
                              : isSec
                                ? 'SECURITY'
                                : isDoc
                                  ? 'DOCS'
                                  : 'UPDATE';

                          const IconComponent = isNew
                            ? IconRocket
                            : isFix
                              ? IconBug
                              : isSec
                                ? IconShieldLock
                                : IconFileText;

                          return (
                            <Box
                              key={itemIdx}
                              p="xs"
                              style={{
                                background: 'var(--mantine-color-gray-0)',
                                borderLeft: `3px solid var(--mantine-color-${badgeColor}-6)`,
                                borderRadius: '4px',
                              }}
                            >
                              <Group gap="xs" align="flex-start" wrap="nowrap">
                                <Group gap={4} wrap="nowrap" style={{ flexShrink: 0, marginTop: '2px' }}>
                                  <IconComponent size={13} color={`var(--mantine-color-${badgeColor}-6)`} />
                                  <StatusBadge
                                    size="xs"
                                    status={isNew ? 'success' : isFix ? 'info' : isSec ? 'warning' : 'neutral'}
                                  >
                                    {badgeLabel}
                                  </StatusBadge>
                                </Group>

                                <Box style={{ flex: 1, minWidth: 0 }}>
                                  <Text size="sm" fw={600} style={{ wordBreak: 'break-word' }}>
                                    {item.title}
                                  </Text>

                                  {item.details.length > 0 && (
                                    <Stack gap={4} mt={6}>
                                      {item.details.map((detail, dIdx) => (
                                        <Group key={dIdx} gap="xs" align="flex-start" wrap="nowrap">
                                          <Text size="xs" c="dimmed" style={{ flexShrink: 0, marginTop: '2px' }}>
                                            •
                                          </Text>
                                          <Text size="xs" c="dimmed" style={{ lineHeight: 1.45, wordBreak: 'break-word' }}>
                                            {detail}
                                          </Text>
                                        </Group>
                                      ))}
                                    </Stack>
                                  )}
                                </Box>
                              </Group>
                            </Box>
                          );
                        })}
                      </Stack>

                      {/* Expandable Technical Notes */}
                      <Divider my="sm" />
                      <Group justify="space-between" align="center">
                        <Button
                          variant="subtle"
                          size="compact-xs"
                          color="gray"
                          onClick={() => toggleExpand(note.version)}
                          rightSection={isExpanded ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                        >
                          {isExpanded ? 'Hide raw changelog markdown' : 'Show raw changelog markdown'}
                        </Button>
                        <Text size="xs" c="dimmed">
                          {note.items.length} update{note.items.length === 1 ? '' : 's'}
                        </Text>
                      </Group>

                      <Collapse expanded={isExpanded}>
                        <Paper
                          p="sm"
                          mt="xs"
                          radius="sm"
                          style={{
                            background: 'var(--mantine-color-dark-8)',
                            color: 'var(--mantine-color-gray-1)',
                            fontFamily: 'monospace',
                            fontSize: '11px',
                            whiteSpace: 'pre-wrap',
                            overflowX: 'auto',
                          }}
                        >
                          {note.rawMarkdown}
                        </Paper>
                      </Collapse>
                    </Paper>
                  );
                })}

                {/* Load More Button */}
                {hasMore && (
                  <Button
                    variant="light"
                    color="indigo"
                    size="md"
                    fullWidth
                    onClick={() => setVisibleCount((prev) => prev + 15)}
                    mt="md"
                  >
                    Load older releases ({filteredNotes.length - visibleCount} more available)
                  </Button>
                )}
              </Stack>
            )}
          </Grid.Col>

          {/* Right Sidebar: Quick Navigation Jump */}
          <Grid.Col span={{ base: 12, md: 4, lg: 3 }} visibleFrom="md">
            <Box
              style={{
                position: 'sticky',
                top: '64px',
                maxHeight: 'calc(100vh - 80px)',
                overflowY: 'auto',
              }}
            >
              <Paper withBorder p="md" radius="lg" style={{ background: 'var(--color-white)' }}>
                <Group justify="space-between" mb="xs">
                  <Text size="xs" fw={700} tt="uppercase" c="dimmed">
                    Recent Releases
                  </Text>
                  <LabelTag size="xs" tone="neutral" label={`${notes.length} total`} />
                </Group>
                <Divider mb="sm" />

                <Stack gap={4}>
                  {notes.slice(0, 20).map((n) => {
                    const slug = `v${n.version.replace(/\./g, '-')}`;
                    return (
                      <Box
                        key={n.version}
                        component="a"
                        href={`#${slug}`}
                        p="xs"
                        style={{
                          borderRadius: '6px',
                          textDecoration: 'none',
                          color: 'inherit',
                          display: 'block',
                          transition: 'background 0.15s ease',
                        }}
                      >
                        <Group justify="space-between" wrap="nowrap">
                          <Text size="xs" fw={600} truncate>
                            v{n.version}
                          </Text>
                          <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                            {n.relativeAge}
                          </Text>
                        </Group>
                        <Text size="xs" c="dimmed" lineClamp={1} mt={2}>
                          {n.title}
                        </Text>
                      </Box>
                    );
                  })}
                </Stack>

                <Divider my="sm" />
                <Button
                  variant="subtle"
                  size="compact-xs"
                  color="indigo"
                  fullWidth
                  leftSection={<IconArrowUp size={14} />}
                  onClick={scrollToTop}
                >
                  Back to top
                </Button>
              </Paper>
            </Box>
          </Grid.Col>
        </Grid>
      </Container>
    </Box>
  );
}
