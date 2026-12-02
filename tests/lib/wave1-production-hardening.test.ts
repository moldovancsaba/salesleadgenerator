import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { fetchWithRetry } from '@/lib/integration-http';
import { buildRfc2822Message } from '@/lib/gmail-send';
import {
  normalizeSuppressionTarget,
  isPhoneSuppressed,
  suppressRecipient,
} from '@/lib/suppression';
import { checkPublicIpRateLimit } from '@/lib/public-rate-limit';
import { POST as managementWebhookPost } from '@/app/api/webhooks/management-listing/route';
import { POST as whatsappWebhookPost } from '@/app/api/webhooks/whatsapp/route';

vi.mock('@/lib/mongodb', () => ({
  isMongoConfigured: vi.fn().mockReturnValue(true),
  getClientPromise: vi.fn().mockImplementation(async () => ({
    db: () => ({
      collection: () => ({
        findOne: vi.fn().mockResolvedValue(null),
        insertOne: vi.fn().mockResolvedValue({ insertedId: '1' }),
        updateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
        createIndex: vi.fn().mockResolvedValue('ok'),
      }),
    }),
  })),
  default: Promise.resolve({
    db: () => ({
      collection: () => ({
        findOne: vi.fn().mockResolvedValue(null),
        insertOne: vi.fn().mockResolvedValue({ insertedId: '1' }),
        updateOne: vi.fn().mockResolvedValue({ matchedCount: 1 }),
        createIndex: vi.fn().mockResolvedValue('ok'),
      }),
    }),
  }),
}));

describe('Wave 1 production hardening (issue 364)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('fetchWithRetry does NOT retry non-idempotent POST on 502 unless Idempotency-Key is supplied', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('Bad Gateway', { status: 502 }));

    const unsafeRes = await fetchWithRetry('https://api.example.com/send', {
      method: 'POST',
      body: '{"hello":1}',
    });
    expect(unsafeRes.status).toBe(502);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();
    await fetchWithRetry(
      'https://api.example.com/send',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': 'idem-123' },
        body: '{"hello":1}',
      },
      { maxRetries: 1 }
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('buildRfc2822Message embeds binary Document Library attachments as RFC 2046 multipart/mixed MIME', () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 sample deck content', 'utf8');
    const { messageText } = buildRfc2822Message({
      from: { name: 'Alex Rep', email: 'alex@haho.ai' },
      to: { name: 'Sam Buyer', email: 'sam@club.example' },
      subject: 'Partnership Deck',
      bodyText: 'Please find our deck attached.',
      attachments: [
        {
          filename: 'Sponsorship_Deck.pdf',
          mimeType: 'application/pdf',
          content: pdfBuffer,
        },
      ],
    });

    expect(messageText).toContain('Content-Type: multipart/mixed; boundary="slg_part_');
    expect(messageText).toContain('Content-Disposition: attachment; filename="Sponsorship_Deck.pdf"');
    expect(messageText).toContain(pdfBuffer.toString('base64'));
  });

  it('normalizes and suppresses E.164 phone targets centrally across leads', async () => {
    expect(normalizeSuppressionTarget('whatsapp:+36 30 555 9999')).toEqual({
      kind: 'phone',
      target: '+36305559999',
    });

    const docs: any[] = [];
    const mockDb: any = {
      collection: () => ({
        createIndex: vi.fn().mockResolvedValue('ok'),
        updateOne: vi.fn(async (_f: any, u: any) => {
          docs.push(u.$set);
          return { upsertedCount: 1 };
        }),
        findOne: vi.fn(async (q: any) =>
          docs.find((d) => d.kind === q.kind && d.target === q.target) || null
        ),
      }),
    };

    await suppressRecipient(mockDb, {
      brand: 'cogmap',
      tenantId: 'default',
      target: '+36 30 555 9999',
      reason: 'unsubscribed',
    });

    const check = await isPhoneSuppressed(mockDb, 'cogmap', 'default', 'whatsapp:+36305559999');
    expect(check.suppressed).toBe(true);
    expect(check.reason).toBe('unsubscribed');
  });

  it('management-listing webhook fails closed (401) in production when secret is unset', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.MANAGEMENT_WEBHOOK_SECRET;
    const prevApiKey = process.env.SLG_API_KEY;
    try {
      (process.env as any).NODE_ENV = 'production';
      delete process.env.MANAGEMENT_WEBHOOK_SECRET;
      delete process.env.SLG_API_KEY;

      const req = new NextRequest('https://sales.haho.ai/api/webhooks/management-listing', {
        method: 'POST',
        body: JSON.stringify({ listing: { id: '123', name: 'Club' } }),
      });
      const res = await managementWebhookPost(req);
      expect(res.status).toBe(401);
    } finally {
      (process.env as any).NODE_ENV = prevNodeEnv;
      if (prevSecret !== undefined) process.env.MANAGEMENT_WEBHOOK_SECRET = prevSecret;
      if (prevApiKey !== undefined) process.env.SLG_API_KEY = prevApiKey;
    }
  });

  it('Twilio WhatsApp webhook verifies X-Twilio-Signature against public x-forwarded-host URL behind Vercel proxy', async () => {
    const prevTwilio = process.env.TWILIO_AUTH_TOKEN;
    process.env.TWILIO_AUTH_TOKEN = 'twilio_live_proxy_secret';
    try {
      const publicUrl = 'https://sales.haho.ai/api/webhooks/whatsapp?brand=cogmap';
      const internalVercelUrl =
        'https://salesleadgenerator-internal-xyz.vercel.app/api/webhooks/whatsapp?brand=cogmap';
      const bodyParams = new URLSearchParams({
        Body: 'Interested!',
        From: 'whatsapp:+36301112233',
        MessageSid: 'SM_PROXY_TEST_1',
      });
      const sigData =
        publicUrl + 'BodyInterested!Fromwhatsapp:+36301112233MessageSidSM_PROXY_TEST_1';
      const validSig = crypto
        .createHmac('sha1', 'twilio_live_proxy_secret')
        .update(sigData, 'utf8')
        .digest('base64');

      const req = new NextRequest(internalVercelUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'sales.haho.ai',
          'x-twilio-signature': validSig,
        },
        body: bodyParams.toString(),
      });

      const res = await whatsappWebhookPost(req);
      expect(res.status).toBe(200);
    } finally {
      if (prevTwilio !== undefined) process.env.TWILIO_AUTH_TOKEN = prevTwilio;
      else delete process.env.TWILIO_AUTH_TOKEN;
    }
  });

  it('enforces per-IP sliding window rate limits for stateless public pass endpoints', () => {
    const first = checkPublicIpRateLimit('test_scope', '203.0.113.9', {
      maxRequests: 2,
      windowMs: 60_000,
      nowMs: 1000,
    });
    const second = checkPublicIpRateLimit('test_scope', '203.0.113.9', {
      maxRequests: 2,
      windowMs: 60_000,
      nowMs: 1001,
    });
    const third = checkPublicIpRateLimit('test_scope', '203.0.113.9', {
      maxRequests: 2,
      windowMs: 60_000,
      nowMs: 1002,
    });
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });
});
