import { describe, it, expect } from 'vitest';
import {
  extractOptedInSubscribers,
  buildSubscriberBroadcastEmail,
} from '@/lib/subscriber-broadcast';

describe('subscriber-broadcast', () => {
  it('extracts deduplicated contacts who opted in and excludes non-opted-in or refused contacts', () => {
    const leads = [
      {
        _id: 'lead-1',
        campaign: 'feliratkozas',
        contacts: [{ name: 'Anna Kovács', email: 'Anna@example.hu' }],
        submissionHistory: [
          {
            contactEmail: 'anna@example.hu',
            contactName: 'Anna Kovács',
            campaign: 'feliratkozas',
            submittedAt: '2026-12-31T10:00:00Z',
            consents: [
              {
                key: 'newsletter',
                label: 'Kérek értesítést az új írásokról (hírlevél)',
                value: true,
              },
            ],
          },
        ],
      },
      {
        _id: 'lead-2',
        campaign: 'kapcsolodas',
        contacts: [{ name: 'Anna Kovács', email: 'anna@example.hu' }],
        submissionHistory: [
          {
            contactEmail: 'anna@example.hu',
            contactName: 'Anna Kovács',
            campaign: 'kapcsolodas',
            submittedAt: '2026-12-31T11:00:00Z',
            consents: [],
          },
        ],
      },
      {
        _id: 'lead-3',
        campaign: 'kapcsolodas',
        contacts: [{ name: 'Béla Nagy', email: 'bela@example.hu' }],
        submissionHistory: [
          {
            contactEmail: 'bela@example.hu',
            contactName: 'Béla Nagy',
            campaign: 'kapcsolodas',
            submittedAt: '2026-12-31T12:00:00Z',
            consents: [
              {
                key: 'privacy',
                label: 'Elfogadom az adatkezelési tájékoztatót',
                value: true,
              },
            ],
          },
        ],
      },
      {
        _id: 'lead-4',
        campaign: 'feliratkozas',
        contacts: [{ name: 'Csilla Tóth', email: 'csilla@example.hu' }],
        submissionHistory: [
          {
            contactEmail: 'csilla@example.hu',
            contactName: 'Csilla Tóth',
            campaign: 'feliratkozas',
            submittedAt: '2026-12-31T09:00:00Z',
            consents: [{ key: 'newsletter', label: 'Hírlevél feliratkozás', value: 'Yes' }],
          },
          {
            contactEmail: 'csilla@example.hu',
            contactName: 'Csilla Tóth',
            campaign: 'feliratkozas',
            submittedAt: '2026-12-31T13:00:00Z',
            consents: [{ key: 'newsletter', label: 'Hírlevél feliratkozás', value: 'Nem' }],
          },
        ],
      },
    ];

    const allOptedIn = extractOptedInSubscribers(leads);
    expect(allOptedIn).toHaveLength(1);
    expect(allOptedIn[0]).toMatchObject({
      email: 'anna@example.hu',
      name: 'Anna Kovács',
      leadId: 'lead-1',
    });
  });

  it('renders localized Hungarian broadcast HTML and plain text with unsubscribe link', () => {
    const rendered = buildSubscriberBroadcastEmail({
      brandLabel: 'Csak egy menet',
      recipientName: 'Péter',
      subject: 'II. Csak egy menet — Batmannek kell lennem?',
      greetingPrefix: 'Szia',
      bodyText: 'Megjelent a legújabb írásom.\n\nOlvasd el az oldalon.',
      ctaLabel: 'Elolvasom az írást',
      ctaUrl: 'https://csakegymenet.hu/articles/csak-egy-menet-2-batmannek-kell-lennem.html',
      unsubscribeUrl: 'https://sales.haho.ai/unsubscribe?token=abc&lang=hu',
      lang: 'hu',
    });

    expect(rendered.html).toContain('Szia Péter,');
    expect(rendered.html).toContain('Elolvasom az írást');
    expect(rendered.html).toContain('Leiratkozás az értesítésekről');
    expect(rendered.text).toContain('Leiratkozás az értesítésekről: https://sales.haho.ai/unsubscribe?token=abc&lang=hu');
  });
});
