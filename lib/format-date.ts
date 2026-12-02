// Browser-safe date/time display helpers (zero Node.js dependencies).
// Prevents literal "Invalid Date" strings from ever rendering in the UI when
// legacy or imported records carry missing or malformed timestamp values.

export function parseValidDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value.trim());
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function formatSafeDate(
  value: unknown,
  fallback = '—',
  locales?: Intl.LocalesArgument,
  options?: Intl.DateTimeFormatOptions
): string {
  const d = parseValidDate(value);
  if (!d) return fallback;
  return d.toLocaleDateString(locales, options);
}

export function formatSafeDateTime(
  value: unknown,
  fallback = '—',
  locales?: Intl.LocalesArgument,
  options?: Intl.DateTimeFormatOptions
): string {
  const d = parseValidDate(value);
  if (!d) return fallback;
  return d.toLocaleString(locales, options);
}

export function formatSafeTime(
  value: unknown,
  fallback = '—',
  locales?: Intl.LocalesArgument,
  options?: Intl.DateTimeFormatOptions
): string {
  const d = parseValidDate(value);
  if (!d) return fallback;
  return d.toLocaleTimeString(locales, options);
}
