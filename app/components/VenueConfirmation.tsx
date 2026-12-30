'use client';

import { Box, Checkbox, Group, Radio, Stack, Text } from '@mantine/core';
import type { Lead } from '../types';
import { formatSafeDate } from '@/lib/format-date';
import { REFUSAL_TEXT, VENUE_FIELDS, type ConfirmedHow, type VenueConfirmation, type VenueField } from '@/lib/venue-confirmation';

const FIELD_LABEL: Record<VenueField, string> = { website: 'Website', phone: 'Phone' };

export type VenueConfirmed = { fields: VenueField[]; how: ConfirmedHow | null };

/** In the edit form of a lead that is a racket.land listing (issue #411). */
export function VenueConfirmationControl({ lead, value, onChange }: { lead: Lead; value: VenueConfirmed; onChange: (next: VenueConfirmed) => void }) {
  const source = lead.externalSource;
  if (source?.ownerManaged) {
    return <Text size="xs" c="dimmed">The venue manages its own page on racket.land, so its website and phone are changed there.</Text>;
  }
  if (source?.listingVisible === false) {
    return <Text size="xs" c="dimmed">This listing is not public on racket.land now, so nothing can be corrected there.</Text>;
  }
  return (
    <Box p="xs" style={{ border: '1px solid var(--mantine-color-default-border)', borderRadius: 'var(--mantine-radius-sm)' }}>
      <Stack gap={8}>
        <div>
          <Text size="sm" fw={600}>Confirmed by the venue</Text>
          <Text size="xs" c="dimmed">
            Tick only what the venue told you itself. After you save, the website or company phone above goes to its public page on racket.land. Nothing else is sent.
          </Text>
        </div>
        <Group gap="lg">
          {VENUE_FIELDS.map((field) => (
            <Checkbox
              key={field}
              label={FIELD_LABEL[field]}
              checked={value.fields.includes(field)}
              onChange={(e) => {
                const fields = e.currentTarget.checked ? [...value.fields, field] : value.fields.filter((f) => f !== field);
                onChange({ ...value, fields });
              }}
            />
          ))}
        </Group>
        {value.fields.length > 0 && (
          <Radio.Group label="How did the venue tell you?" size="sm" value={value.how ?? ''} onChange={(how) => onChange({ ...value, how: how as ConfirmedHow })}>
            <Group gap="lg" mt={4}>
              <Radio value="phone" label="Phone call" />
              <Radio value="email" label="Email" />
            </Group>
          </Radio.Group>
        )}
        {value.fields.includes('phone') && (
          <Text size="xs" c="dimmed">Write the phone with its country code, for example +36 1 234 5678.</Text>
        )}
      </Stack>
    </Box>
  );
}

/** What happened to each confirmed fact. */
export function VenueConfirmationStatus({ confirmation }: { confirmation?: VenueConfirmation }) {
  const rows = VENUE_FIELDS.flatMap((field) => (confirmation?.[field] ? [{ field, fact: confirmation[field]! }] : []));
  if (rows.length === 0) return null;
  return (
    <Stack gap={2} mt={4}>
      {rows.map(({ field, fact }) => (
        <Text key={field} size="xs" c="dimmed">
          {FIELD_LABEL[field]} confirmed by the venue on {formatSafeDate(fact.confirmedAt)} ({fact.how === 'phone' ? 'phone call' : 'email'}):{' '}
          {fact.state === 'waiting' && 'goes to racket.land with the next hourly run.'}
          {fact.state === 'sent' && 'on racket.land.'}
          {fact.state === 'refused' && `racket.land did not take it: ${REFUSAL_TEXT[fact.reason ?? ''] ?? 'no reason given'}.`}
        </Text>
      ))}
    </Stack>
  );
}
