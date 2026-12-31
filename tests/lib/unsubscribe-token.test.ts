import { describe, it, expect } from 'vitest';
import {
  signUnsubscribeToken,
  verifyUnsubscribeToken,
  maskUnsubscribeEmail,
  buildUnsubscribeLinks,
} from '@/lib/unsubscribe-token';
import { isMarketingPromoConsent } from '@/lib/inbound-lead-form';

const SECRET = 'unit-test-unsubscribe-secret-32b';

describe('unsubscribe-token', () => {
  it('signs and verifies a valid token round-trip', () => {
    const token = signUnsubscribeToken(
      { brand: 'CsakEgyMenet', email: 'Reader@Example.com', tenantId: 'default' },
      SECRET
    );
    expect(token).toBeTruthy();

    const verified = verifyUnsubscribeToken(token, SECRET);
    expect(verified).toEqual({
      ok: true,
      brand: 'csakegymenet',
      email: 'reader@example.com',
      tenantId: 'default',
    });
  });

  it('rejects tampered tokens and wrong secrets', () => {
    const token = signUnsubscribeToken(
      { brand: 'csakegymenet', email: 'reader@example.com' },
      SECRET
    )!;
    expect(verifyUnsubscribeToken(token, 'wrong-secret').ok).toBe(false);
    const tampered = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
    expect(verifyUnsubscribeToken(tampered, SECRET).ok).toBe(false);
    expect(verifyUnsubscribeToken('malformed', SECRET).ok).toBe(false);
  });

  it('builds RFC 8058 List-Unsubscribe links and masks emails safely', () => {
    const links = buildUnsubscribeLinks(
      'https://sales.haho.ai/',
      { brand: 'csakegymenet', email: 'aron@example.hu', lang: 'hu' },
      SECRET
    );
    expect(links).not.toBeNull();
    expect(links!.pageUrl).toContain('https://sales.haho.ai/unsubscribe?token=');
    expect(links!.pageUrl).toContain('&lang=hu');
    expect(links!.headers['List-Unsubscribe']).toMatch(/^<https:\/\/sales\.haho\.ai\/api\/unsubscribe\?token=[^>]+>$/);
    expect(links!.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(maskUnsubscribeEmail('aron@example.hu')).toBe('a***n@example.hu');
  });

  it('recognizes Hungarian newsletter opt-ins while excluding privacy-only checkboxes', () => {
    expect(
      isMarketingPromoConsent({
        key: 'hirlevel',
        label: 'Kérek e-mail értesítést az új írásokról (hírlevél)',
        value: true,
      })
    ).toBe(true);

    expect(
      isMarketingPromoConsent({
        key: 'hirlevel_radio',
        label: 'Szeretnél feliratkozni az új írásokra?',
        value: 'Igen',
      })
    ).toBe(true);

    expect(
      isMarketingPromoConsent({
        key: 'gdpr_only',
        label: 'Elfogadom az adatkezelési tájékoztatót és a felhasználási feltételeket',
        value: true,
      })
    ).toBe(false);
  });
});
