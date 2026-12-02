import type { NextRequest } from 'next/server';

type Bucket = { count: number; resetAtMs: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5_000;

export function extractClientIp(request: NextRequest | Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first.slice(0, 80);
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 80);
  return 'unknown';
}

/**
 * Bounded per-IP sliding window limiter for stateless public asset/pass routes
 * (`/api/badge`, `/api/wallet/pass`) that do not open a MongoDB connection.
 */
export function checkPublicIpRateLimit(
  scope: string,
  ip: string,
  opts: { maxRequests?: number; windowMs?: number; nowMs?: number } = {}
): { allowed: boolean; retryAfterSeconds: number } {
  const maxRequests = opts.maxRequests ?? 40;
  const windowMs = opts.windowMs ?? 60_000;
  const nowMs = opts.nowMs ?? Date.now();
  const key = `${scope}:${ip}`;

  if (buckets.size > MAX_BUCKETS) {
    for (const [k, b] of buckets.entries()) {
      if (b.resetAtMs <= nowMs) buckets.delete(k);
    }
    if (buckets.size > MAX_BUCKETS) buckets.clear();
  }

  const existing = buckets.get(key);
  if (!existing || existing.resetAtMs <= nowMs) {
    buckets.set(key, { count: 1, resetAtMs: nowMs + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function capPublicField(value: string | null | undefined, maxLen = 200): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}
