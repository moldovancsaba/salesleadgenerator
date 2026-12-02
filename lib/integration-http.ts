// Shared outbound-call helper for third-party integrations.
// Enforces explicit timeouts and safe retry semantics:
// - Read/idempotent methods (GET, HEAD, OPTIONS) or requests carrying an
//   `Idempotency-Key` header retry up to `DEFAULT_MAX_RETRIES` (2) on 429/5xx
//   or transient network errors.
// - Non-idempotent write methods (POST, PUT, PATCH, DELETE) without an
//   `Idempotency-Key` default to `maxRetries: 0` (1 attempt) unless the caller
//   explicitly passes `{ retryUnsafeMethods: true }`, preventing duplicate
//   outbound emails, WhatsApp dispatches, or duplicate CRM record creations.

const DEFAULT_READ_TIMEOUT_MS = 10_000;
const DEFAULT_WRITE_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 2;

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasIdempotencyKeyHeader(headers: HeadersInit | undefined): boolean {
  if (!headers) return false;
  if (headers instanceof Headers) {
    return Boolean(headers.get('idempotency-key'));
  }
  if (Array.isArray(headers)) {
    return headers.some(([k, v]) => k.toLowerCase() === 'idempotency-key' && Boolean(v));
  }
  return Object.entries(headers).some(
    ([k, v]) => k.toLowerCase() === 'idempotency-key' && Boolean(v)
  );
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: { maxRetries?: number; timeoutMs?: number; retryUnsafeMethods?: boolean } = {}
): Promise<Response> {
  const method = (init.method || 'GET').toUpperCase();
  const isSafeOrIdempotent =
    SAFE_HTTP_METHODS.has(method) ||
    hasIdempotencyKeyHeader(init.headers) ||
    opts.retryUnsafeMethods === true;

  const maxRetries =
    opts.maxRetries !== undefined
      ? opts.maxRetries
      : isSafeOrIdempotent
      ? DEFAULT_MAX_RETRIES
      : 0;

  const timeoutMs =
    opts.timeoutMs ?? (SAFE_HTTP_METHODS.has(method) ? DEFAULT_READ_TIMEOUT_MS : DEFAULT_WRITE_TIMEOUT_MS);

  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timeout);
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        await sleep(2 ** attempt * 500);
        continue;
      }
      return res;
    } catch (error) {
      clearTimeout(timeout);
      if (attempt < maxRetries) {
        await sleep(2 ** attempt * 500);
        continue;
      }
      throw error;
    }
  }
}
