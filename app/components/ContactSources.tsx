'use client';

import { Stack, Text } from '@mantine/core';
import { formatSafeDate } from '@/lib/format-date';
import { contactSources } from '@/lib/field-verifications';

const FIELD_WORDS: Record<string, string> = { title: 'role', linkedin: 'LinkedIn' };

/**
 * Where a contact's details came from, one wrapping line per source (issue #392), so the
 * client can tell the person where their details were found.
 */
export function ContactSources({ verifications, size = '11px' }: { verifications: unknown; size?: string }) {
  const sources = contactSources(verifications);
  if (sources.length === 0) return null;
  return (
    <Stack gap={2}>
      {sources.map((source) => (
        <Text key={`${source.method}|${source.sourceUrl ?? ''}`} size={size} c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          {'Source: '}
          {source.sourceUrl ? (
            <Text span inherit component="a" href={source.sourceUrl} target="_blank" rel="noopener noreferrer" td="underline">
              {source.label}
            </Text>
          ) : (
            source.label
          )}
          {' · '}
          {source.fields.map((field) => FIELD_WORDS[field] ?? field).join(', ')}
          {' · '}
          {formatSafeDate(source.verifiedAt, '—', 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}
        </Text>
      ))}
    </Stack>
  );
}
