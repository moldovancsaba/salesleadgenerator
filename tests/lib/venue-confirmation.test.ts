import { describe, expect, it } from 'vitest';
import { confirmablePhone, confirmableWebsite, nextVenueConfirmation, racketLandListingId } from '../../lib/venue-confirmation';

const now = new Date('2026-12-30T10:00:00.000Z');
const lead = { externalSource: { source: 'padel-africa-directory', listingId: 'l-a' } };
const base = { url: 'club.example', companyPhone: '+36 1 234 5678', lead, racketLand: true, actor: 'rep@example.test', now };

describe('venue confirmation rules', () => {
  it('takes a venue website and never the racket.land page a lead falls back to', () => {
    expect(confirmableWebsite('club.example')).toBe('https://club.example/');
    for (const bad of ['', 'https://racket.land/listing/l-a', 'https://www.racket.land/', 'not a site', undefined]) expect(confirmableWebsite(bad)).toBeNull();
  });
  it('takes a phone only with its country code', () => {
    expect(confirmablePhone('+36 (1) 234-5678')).toBe('+3612345678');
    expect(confirmablePhone('+44 (0)20 7946 0000')).toBe('+442079460000');
    for (const bad of ['06 1 234 5678', '0123456789', '+36 12', '+36 1 234 5678 ext 4', '', undefined]) expect(confirmablePhone(bad)).toBeNull();
  });
  it('knows a listing lead', () => {
    expect(racketLandListingId(lead)).toBe('l-a');
    expect(racketLandListingId({ externalSource: { source: 'csv', listingId: 'x' } })).toBeNull();
    expect(racketLandListingId({})).toBeNull();
  });
  it('records what was confirmed, how, when and by whom', () => {
    expect(nextVenueConfirmation({ ...base, asked: { fields: ['website', 'phone'], how: 'phone' } })).toEqual({ value: {
      website: { value: 'https://club.example/', how: 'phone', confirmedAt: now.toISOString(), by: 'rep@example.test', state: 'waiting' },
      phone: { value: '+3612345678', how: 'phone', confirmedAt: now.toISOString(), by: 'rep@example.test', state: 'waiting' },
    } });
  });
  it('refuses a job, a lead without a listing, another client, a missing "how" and an unusable value', () => {
    const asked = { fields: ['phone'], how: 'email' };
    expect(nextVenueConfirmation({ ...base, asked, actor: undefined })).toMatchObject({ status: 403 });
    expect(nextVenueConfirmation({ ...base, asked, lead: {} })).toMatchObject({ status: 400 });
    expect(nextVenueConfirmation({ ...base, asked, racketLand: false })).toMatchObject({ status: 400 });
    expect(nextVenueConfirmation({ ...base, asked: { fields: ['phone'], how: null } })).toMatchObject({ status: 400 });
    expect(nextVenueConfirmation({ ...base, asked: { fields: ['email'], how: 'phone' } })).toMatchObject({ status: 400 });
    expect(nextVenueConfirmation({ ...base, asked, companyPhone: '06 1 234 5678' })).toMatchObject({ status: 400 });
  });
  it('an edit before it is sent takes the word back; one after it is sent does not', () => {
    const fact = { value: 'https://club.example/', how: 'phone' as const, confirmedAt: now.toISOString(), by: 'x' };
    const with_ = (state: string) => ({ ...lead, venueConfirmation: { website: { ...fact, state } } });
    expect(nextVenueConfirmation({ ...base, asked: undefined, lead: with_('waiting'), url: 'https://other.example' })).toEqual({ value: {} });
    expect(nextVenueConfirmation({ ...base, asked: undefined, lead: with_('waiting') })).toEqual({ value: undefined });
    expect(nextVenueConfirmation({ ...base, asked: undefined, lead: with_('sent'), url: 'https://other.example' })).toEqual({ value: undefined });
  });
});
