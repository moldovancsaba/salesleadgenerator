import { CURRENCY_CODES, type CurrencyCode, type ForecastModel, type BrandSalesVocabulary } from '@/app/lib/brand-constants';

export const CLIENT_SLUG_RE = /^[a-z][a-z0-9-]{1,31}$/;
export const CLIENT_FORECAST_MODELS: ForecastModel[] = ['dealSizeBand', 'custom'];

// Derives a valid 2..32 char kebab-case client slug from a human display name
// so typing "Acme Sports" or "Café Racket.land" auto-populates "acme-sports"
// or "cafe-racket-land" on desktop and mobile (issue 368).
export function slugifyClientName(label: string): string {
  const ascii = String(label || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const cleaned = ascii
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/-+/g, '-')
    .replace(/-+$/, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return cleaned;
}

// Normalizes raw user input in the Slug field on mobile/desktop: lowercases,
// converts spaces/dots/underscores into hyphens, strips leading non-letters,
// and collapses repeated hyphens while preserving a trailing hyphen mid-typing
// so typing "my-client" never drops the hyphen keystroke (issue 368).
export function normalizeClientSlugInput(raw: string): string {
  const ascii = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return ascii
    .replace(/[\s._]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^[^a-z]+/, '')
    .replace(/-+/g, '-')
    .slice(0, 32);
}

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
