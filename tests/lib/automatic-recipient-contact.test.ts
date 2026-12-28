import { describe, it, expect } from 'vitest';
import { automaticRecipientContact } from '../../lib/contacts';

describe('automaticRecipientContact (issue 414)', () => {
  const own = { name: 'Own First', email: 'own@club.example' };
  const dm = { name: 'Own Boss', email: 'boss@club.example', isDecisionMaker: true };
  const copied = { name: 'Copied In', email: 'other@elsewhere.example', fieldVerifications: [{ field: 'email', method: 'hub', verifiedAt: '2026-12-28T12:50:00.000Z' }] };

  it('picks the decision maker, else the first contact', () => {
    expect(automaticRecipientContact([own, dm])).toBe(dm);
    expect(automaticRecipientContact([own])).toBe(own);
  });

  it('never picks a contact the hub copied in or filled', () => {
    expect(automaticRecipientContact([copied, own])).toBe(own);
    expect(automaticRecipientContact([{ ...copied, isDecisionMaker: true }, own])).toBe(own);
    expect(automaticRecipientContact([copied])).toBeUndefined();
  });

  it('handles no contacts', () => {
    expect(automaticRecipientContact(undefined)).toBeUndefined();
    expect(automaticRecipientContact([])).toBeUndefined();
  });
});
