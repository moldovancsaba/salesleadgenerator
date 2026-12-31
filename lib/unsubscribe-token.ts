import crypto from 'crypto';

export interface UnsubscribeTokenPayload {
  brand: string;
  email: string;
  tenantId?: string;
}

export type VerifiedUnsubscribeToken =
  | { ok: true; brand: string; email: string; tenantId: string }
  | { ok: false; error: string };

interface WirePayload {
  v: 1;
  b: string;
  e: string;
  t: string;
}

export function resolveUnsubscribeSecret(explicitSecret?: string): string {
  const candidate =
    explicitSecret ??
    process.env.UNSUBSCRIBE_TOKEN_SECRET ??
    process.env.INTEGRATION_CREDENTIALS_ENCRYPTION_KEY ??
    process.env.SLG_API_KEY ??
    '';
  return candidate.trim();
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(input: string): Buffer | null {
  if (!input || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  try {
    return Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
}

function computeHmac(secret: string, bodyPart: string): Buffer {
  return crypto.createHmac('sha256', secret).update(`unsub.v1.${bodyPart}`, 'utf8').digest();
}

export function signUnsubscribeToken(
  payload: UnsubscribeTokenPayload,
  explicitSecret?: string
): string | null {
  const secret = resolveUnsubscribeSecret(explicitSecret);
  if (!secret) return null;

  const brand = (payload.brand || '').trim().toLowerCase();
  const email = (payload.email || '').trim().toLowerCase();
  const tenantId = (payload.tenantId || 'default').trim() || 'default';
  if (!brand || !email || !email.includes('@')) return null;

  const wire: WirePayload = { v: 1, b: brand, e: email, t: tenantId };
  const bodyPart = toBase64Url(JSON.stringify(wire));
  const sigPart = toBase64Url(computeHmac(secret, bodyPart));
  return `v1.${bodyPart}.${sigPart}`;
}

export function verifyUnsubscribeToken(
  token: string | null | undefined,
  explicitSecret?: string
): VerifiedUnsubscribeToken {
  const secret = resolveUnsubscribeSecret(explicitSecret);
  if (!secret) {
    return { ok: false, error: 'Unsubscribe signing secret is not configured' };
  }
  if (!token || typeof token !== 'string' || token.length > 1024) {
    return { ok: false, error: 'Invalid unsubscribe token' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return { ok: false, error: 'Malformed unsubscribe token' };
  }

  const [, bodyPart, sigPart] = parts;
  const givenSig = fromBase64Url(sigPart);
  if (!givenSig) {
    return { ok: false, error: 'Invalid token signature encoding' };
  }

  const expectedSig = computeHmac(secret, bodyPart);
  if (givenSig.length !== expectedSig.length || !crypto.timingSafeEqual(givenSig, expectedSig)) {
    return { ok: false, error: 'Unsubscribe token signature mismatch' };
  }

  const decodedBuf = fromBase64Url(bodyPart);
  if (!decodedBuf) {
    return { ok: false, error: 'Invalid token payload encoding' };
  }

  try {
    const parsed = JSON.parse(decodedBuf.toString('utf8')) as Partial<WirePayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.b !== 'string' ||
      !parsed.b.trim() ||
      typeof parsed.e !== 'string' ||
      !parsed.e.includes('@')
    ) {
      return { ok: false, error: 'Invalid token payload claims' };
    }
    const tenantId = typeof parsed.t === 'string' && parsed.t.trim() ? parsed.t.trim() : 'default';
    return {
      ok: true,
      brand: parsed.b.trim().toLowerCase(),
      email: parsed.e.trim().toLowerCase(),
      tenantId,
    };
  } catch {
    return { ok: false, error: 'Corrupted token payload' };
  }
}

export function maskUnsubscribeEmail(email: string): string {
  const clean = (email || '').trim().toLowerCase();
  const atIndex = clean.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = clean.slice(0, atIndex);
  const domain = clean.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

export interface UnsubscribeLinks {
  token: string;
  pageUrl: string;
  apiUrl: string;
  headers: {
    'List-Unsubscribe': string;
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click';
  };
}

export function buildUnsubscribeLinks(
  baseUrl: string,
  payload: UnsubscribeTokenPayload & { lang?: 'hu' | 'en' },
  explicitSecret?: string
): UnsubscribeLinks | null {
  const token = signUnsubscribeToken(payload, explicitSecret);
  if (!token) return null;
  const cleanBase = (baseUrl || 'https://sales.haho.ai').replace(/\/$/, '');
  const encoded = encodeURIComponent(token);
  const langQuery = payload.lang ? `&lang=${encodeURIComponent(payload.lang)}` : '';
  const pageUrl = `${cleanBase}/unsubscribe?token=${encoded}${langQuery}`;
  const apiUrl = `${cleanBase}/api/unsubscribe?token=${encoded}`;
  return {
    token,
    pageUrl,
    apiUrl,
    headers: {
      'List-Unsubscribe': `<${apiUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
