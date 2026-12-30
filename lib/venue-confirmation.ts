// A fact the venue itself confirmed to a salesperson (issue #411, docs/HUBS.md): the website or
// business phone of a lead that is a racket.land listing. A signed-in person says so on the lead,
// and the hourly job sends it to the listing (lib/racket-land-corrections.ts).
//
// Pure rules only, shared by the save path and the form. Nothing personal is ever part of it that
// leaves the app: `by` stays here.

export type VenueField = 'website' | 'phone';
export type ConfirmedHow = 'phone' | 'email';
export const VENUE_FIELDS: readonly VenueField[] = ['website', 'phone'];

export interface VenueFact {
  value: string;
  how: ConfirmedHow;
  confirmedAt: string;
  by: string;
  state: 'waiting' | 'sent' | 'refused';
  /** Why racket.land did not take it (its own code), only when refused. */
  reason?: string;
  answeredAt?: string;
}

export type VenueConfirmation = Partial<Record<VenueField, VenueFact>>;

/** What each refusal means, in the words the lead shows. */
export const REFUSAL_TEXT: Record<string, string> = {
  owner_managed: 'the venue manages its own page there',
  staff_verified: 'the site’s staff already set this',
  erased: 'this detail was removed there on request',
  invalid_value: 'the site cannot use this value',
  newer_confirmation: 'the site holds a newer confirmation',
  not_published: 'the listing is not public now',
  not_found: 'the listing no longer exists',
};

/** The listing behind a lead, or null when it has none on racket.land. */
export function racketLandListingId(lead: any): string | null {
  const source = lead?.externalSource;
  return source?.source === 'padel-africa-directory' && typeof source.listingId === 'string' && source.listingId ? source.listingId : null;
}

/** The website as a full address, or null when it is not a venue's own website. */
export function confirmableWebsite(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const text = raw.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    // A lead without a website carries its own racket.land page as its address.
    return host.includes('.') && host !== 'racket.land' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The phone in international form, or null. The country code must be written: guessing it could publish a wrong number. */
export function confirmablePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!/^\+[\d\s().\/-]+$/.test(text)) return null;
  const digits = text.replace(/\(0\)/g, '').replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
}

export interface ConfirmInput {
  /** The request's `venueConfirmed`. */
  asked: unknown;
  /** The address and phone as this save leaves them. */
  url: unknown;
  companyPhone: unknown;
  lead: any;
  /** Whether the lead belongs to the Racket Land client. */
  racketLand: boolean;
  actor: string | undefined;
  now: Date;
}

/** The lead's next confirmations, `undefined` when nothing changes, or why the request cannot be taken. */
export function nextVenueConfirmation(input: ConfirmInput): { value: VenueConfirmation | undefined } | { error: string; status: number } {
  const { asked, lead, now } = input;
  const current: VenueConfirmation = { ...(lead?.venueConfirmation || {}) };
  let changed = false;

  if (asked !== undefined && asked !== null) {
    const { fields, how } = asked as { fields?: unknown; how?: unknown };
    if (!Array.isArray(fields) || fields.length === 0 || !fields.every((f) => VENUE_FIELDS.includes(f)) || (how !== 'phone' && how !== 'email')) {
      return { error: 'Choose what the venue confirmed, and whether it was by phone or email.', status: 400 };
    }
    // A job's key proves no conversation, so only a signed-in person can say this.
    if (!input.actor) return { error: 'Only a signed-in person can confirm a fact for a venue.', status: 403 };
    if (!input.racketLand || !racketLandListingId(lead)) return { error: 'This lead has no listing on racket.land.', status: 400 };
    for (const field of new Set(fields as VenueField[])) {
      const value = field === 'website' ? confirmableWebsite(input.url) : confirmablePhone(input.companyPhone);
      if (!value) {
        return {
          error: field === 'website'
            ? 'Write the venue’s own website before confirming it.'
            : 'Write the company phone with its country code (for example +36 …) before confirming it.',
          status: 400,
        };
      }
      current[field] = { value, how, confirmedAt: now.toISOString(), by: input.actor, state: 'waiting' };
      changed = true;
    }
  }

  // Changed again without a new confirmation, before it was sent: the old word no longer counts.
  const confirmedNow = new Set(changed ? ((asked as { fields: VenueField[] }).fields) : []);
  for (const field of VENUE_FIELDS) {
    if (current[field]?.state !== 'waiting' || confirmedNow.has(field)) continue;
    const value = field === 'website' ? confirmableWebsite(input.url) : confirmablePhone(input.companyPhone);
    if (value !== current[field]!.value) {
      delete current[field];
      changed = true;
    }
  }
  return { value: changed ? current : undefined };
}
