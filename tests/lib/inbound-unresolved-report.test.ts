import { describe, it, expect } from 'vitest';
import { resolveStoredRecipient } from '../../lib/inbound-unresolved-report';

const registry = {
  'sport-listing': { aliases: ['sport-listing', 'cogmap'], dbCollection: 'leads' },
  'racket-land': { aliases: ['racket-land', 'padel-africa'], dbCollection: 'padel_africa_leads' },
  seyu: { aliases: ['seyu'], dbCollection: 'seyu_leads' },
};

describe('resolveStoredRecipient (issue 380)', () => {
  it('attributes a stored To address that uses a previous slug to the current brand', () => {
    expect(resolveStoredRecipient({ toAddresses: ['cogmap@haho.ai'], ccAddresses: [] }, registry))
      .toEqual({ brand: 'sport-listing', address: 'cogmap@haho.ai' });
    expect(resolveStoredRecipient({ toAddresses: ['Padel-Africa@leads.haho.ai'] }, registry))
      .toEqual({ brand: 'racket-land', address: 'padel-africa@leads.haho.ai' });
  });

  it('returns the bare address when the stored recipient carries a display name', () => {
    expect(resolveStoredRecipient({ toAddresses: ['Sales Desk <cogmap@haho.ai>'] }, registry))
      .toEqual({ brand: 'sport-listing', address: 'cogmap@haho.ai' });
  });

  it('falls back to Cc when no To address belongs to a brand', () => {
    expect(resolveStoredRecipient({ toAddresses: ['someone@example.com'], ccAddresses: ['seyu@haho.ai'] }, registry))
      .toEqual({ brand: 'seyu', address: 'seyu@haho.ai' });
  });

  it('prefers a To address over a Cc address', () => {
    expect(resolveStoredRecipient({ toAddresses: ['seyu@haho.ai'], ccAddresses: ['cogmap@haho.ai'] }, registry))
      .toEqual({ brand: 'seyu', address: 'seyu@haho.ai' });
  });

  it('returns null when no stored recipient belongs to a brand', () => {
    expect(resolveStoredRecipient({ toAddresses: ['someone@example.com'], ccAddresses: ['other@example.com'] }, registry)).toBeNull();
  });

  it('returns null for a row without recipient lists', () => {
    expect(resolveStoredRecipient({}, registry)).toBeNull();
  });
});
