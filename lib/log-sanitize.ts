/**
 * Masks an email address for operational/error logs (`j***@example.com`)
 * so server log streams remain debuggable without exposing full prospect PII.
 */
export function maskEmailForLog(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '(empty)';
  const trimmed = raw.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '(redacted)';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visiblePrefix = local.slice(0, 1);
  return `${visiblePrefix}***@${domain}`;
}
