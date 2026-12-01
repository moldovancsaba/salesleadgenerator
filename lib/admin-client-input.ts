import { CURRENCY_CODES, type CurrencyCode, type ForecastModel, type BrandSalesVocabulary } from '@/app/lib/brand-constants';

export const CLIENT_SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;
export const CLIENT_FORECAST_MODELS: ForecastModel[] = ['dealSizeBand', 'custom'];

export function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value.filter((v): v is string => typeof v === 'string').map((v) => v.trim().toLowerCase()).filter(Boolean)
  ));
}

export function parseCurrency(value: unknown): CurrencyCode | null {
  return typeof value === 'string' && (CURRENCY_CODES as string[]).includes(value) ? (value as CurrencyCode) : null;
}

export function parseSalesVocabulary(value: unknown): BrandSalesVocabulary | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  return {
    customerTypes: sanitizeStringArray(v.customerTypes),
    buyerRoles: sanitizeStringArray(v.buyerRoles),
  };
}

// Display-safe date: a missing or unparseable timestamp renders as an em dash
// instead of "Invalid Date".
export function formatClientDate(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString();
}
