import { describe, it, expect } from 'vitest';
import {
  isBulkSenderAddress,
  domainMatchesLead,
  emailDomain,
  hostFromUrl,
  isLeadRelatedMessage,
  registrableLeadDomain,
  type LeadMailFilter,
} from '../../lib/lead-mail-filter';

function filter(over: Partial<LeadMailFilter> = {}): LeadMailFilter {
  return {
    knownEmails: new Set(['maria@fcexample.org']),
    leadDomains: new Set(['fcexample.org', 'clubhorizon.com']),
    sentThreadIds: new Set(['thread-sent-1']),
    ...over,
  };
}

describe('lead mail filter (issue 394)', () => {
  it('derives hosts and domains', () => {
    expect(hostFromUrl('https://www.ClubHorizon.com/about')).toBe('clubhorizon.com');
    expect(hostFromUrl('clubhorizon.com')).toBe('clubhorizon.com');
    expect(hostFromUrl('')).toBe('');
    expect(hostFromUrl(undefined)).toBe('');
    expect(emailDomain('A@B.org')).toBe('b.org');
    expect(emailDomain('nope')).toBe('');
  });

  it('never registers a public mail provider as a lead domain', () => {
    expect(registrableLeadDomain('gmail.com')).toBe('');
    expect(registrableLeadDomain('outlook.com')).toBe('');
    expect(registrableLeadDomain('localhost')).toBe('');
    expect(registrableLeadDomain('www.club.org')).toBe('club.org');
    expect(domainMatchesLead('gmail.com', new Set(['gmail.com']))).toBe(false);
  });

  it('matches exact contact address, lead domain and subdomain', () => {
    const f = filter();
    const rep = { ownMailboxes: ['rep@seyuselfies.com'] };
    expect(isLeadRelatedMessage(f, { participants: ['maria@fcexample.org', 'rep@seyuselfies.com'] }, rep)).toBe(true);
    expect(isLeadRelatedMessage(f, { participants: ['someone.else@fcexample.org'] }, rep)).toBe(true);
    expect(isLeadRelatedMessage(f, { participants: ['x@mail.clubhorizon.com'] }, rep)).toBe(true);
  });

  it('keeps replies inside a thread SLG sent into, whoever answers', () => {
    expect(isLeadRelatedMessage(filter(), { participants: ['assistant@unknown.io'], threadId: 'thread-sent-1' })).toBe(true);
  });

  it('rejects mail with no registered participant', () => {
    const f = filter();
    const rep = { ownMailboxes: ['rep@seyuselfies.com'] };
    expect(isLeadRelatedMessage(f, { participants: ['newsletter@vendor.com', 'rep@seyuselfies.com'] }, rep)).toBe(false);
    expect(isLeadRelatedMessage(f, { participants: ['friend@gmail.com', 'rep@seyuselfies.com'] }, rep)).toBe(false);
    expect(isLeadRelatedMessage(f, { participants: ['x@notfcexample.org'] }, rep)).toBe(false);
    expect(isLeadRelatedMessage(f, { participants: [] }, rep)).toBe(false);
  });

  it('does not count the rep or internal addresses as a match', () => {
    const f = filter({ knownEmails: new Set(['rep@seyuselfies.com']) });
    expect(
      isLeadRelatedMessage(f, { participants: ['rep@seyuselfies.com', 'colleague@seyuselfies.com'] }, { ownMailboxes: ['rep@seyuselfies.com'], brand: 'seyu' })
    ).toBe(false);
  });

  it('never treats shared platforms as a lead domain (a lead whose website is a Google or social link)', () => {
    expect(registrableLeadDomain('google.com')).toBe('');
    expect(registrableLeadDomain('sites.google.com')).toBe('');
    expect(registrableLeadDomain('facebook.com')).toBe('');
    expect(registrableLeadDomain('someclub.wixsite.com')).toBe('');
    expect(registrableLeadDomain('someclub.org')).toBe('someclub.org');
  });

  it('recognises automated senders and does not let them match on domain alone', () => {
    for (const a of ['noreply@x.org', 'no-reply@x.org', 'do-not-reply@x.org', 'notifications@x.org', 'newsletter@x.org', 'billing@x.org']) {
      expect(isBulkSenderAddress(a)).toBe(true);
    }
    expect(isBulkSenderAddress('maria@x.org')).toBe(false);
    const f = filter();
    expect(isLeadRelatedMessage(f, { participants: ['noreply@fcexample.org'] })).toBe(false);
    // an exact registered address matches even when its name is role-style
    const exact = filter({ knownEmails: new Set(['info@fcexample.org']) });
    expect(isLeadRelatedMessage(exact, { participants: ['info@fcexample.org'] })).toBe(true);
  });
});
