import { COMMON_PUBLIC_MAIL_DOMAINS, isInternalOrSystemEmail } from './email-contact-extractor';

// Issue #394 — decides whether a synced mailbox message belongs in SLG at all.
// A message is kept only when an external participant is a registered lead or
// partner: an exact contact address, an address on a registered lead's own
// (non-public) domain, or a participant of a thread SLG itself sent into.

export type LeadMailFilter = {
  knownEmails: Set<string>;
  leadDomains: Set<string>;
  sentThreadIds: Set<string>;
};

export function emailDomain(email: string): string {
  const at = (email || '').lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).toLowerCase().trim();
}

// Registered website/URL -> bare host without "www."; '' when unusable.
export function hostFromUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const value = raw.trim();
  try {
    const host = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`).hostname;
    return host.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

// Public mail providers identify nobody's organisation, so they are never a
// registrable lead domain.
export function registrableLeadDomain(domain: string): string {
  const d = (domain || '').toLowerCase().replace(/^www\./, '').trim();
  if (!d || !d.includes('.') || COMMON_PUBLIC_MAIL_DOMAINS.has(d)) return '';
  return d;
}

export function domainMatchesLead(domain: string, leadDomains: Set<string>): boolean {
  const d = (domain || '').toLowerCase();
  if (!d || COMMON_PUBLIC_MAIL_DOMAINS.has(d)) return false;
  if (leadDomains.has(d)) return true;
  for (const lead of leadDomains) {
    if (d.endsWith(`.${lead}`)) return true;
  }
  return false;
}

export function isLeadRelatedMessage(
  filter: LeadMailFilter,
  message: { participants: string[]; threadId?: string | null },
  options: { brand?: string; ownMailboxes?: string[] } = {}
): boolean {
  if (message.threadId && filter.sentThreadIds.has(message.threadId)) return true;
  const own = new Set((options.ownMailboxes || []).map((m) => (m || '').toLowerCase().trim()));
  for (const raw of message.participants) {
    const email = (raw || '').toLowerCase().trim();
    if (!email || own.has(email)) continue;
    if (isInternalOrSystemEmail(email, { brand: options.brand })) continue;
    if (filter.knownEmails.has(email)) return true;
    if (domainMatchesLead(emailDomain(email), filter.leadDomains)) return true;
  }
  return false;
}
