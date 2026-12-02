import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { formatSafeDate, formatSafeDateTime, formatSafeTime, parseValidDate } from '@/lib/format-date';
import { maskEmailForLog } from '@/lib/log-sanitize';

describe('Wave 3 guardrails — safe dates, PII log masking, CI & env manifest (issue 366)', () => {
  it('formatSafeDate / formatSafeDateTime / formatSafeTime never return Invalid Date', () => {
    expect(parseValidDate(undefined)).toBeNull();
    expect(parseValidDate('')).toBeNull();
    expect(parseValidDate('not-a-timestamp')).toBeNull();

    expect(formatSafeDate(undefined)).toBe('—');
    expect(formatSafeDate('garbage-date', 'Never')).toBe('Never');
    expect(formatSafeDateTime(null)).toBe('—');
    expect(formatSafeTime('')).toBe('—');

    const validIso = '2026-12-02T12:30:00.000Z';
    expect(formatSafeDate(validIso)).not.toContain('Invalid');
    expect(formatSafeDateTime(validIso)).not.toContain('Invalid');
    expect(formatSafeTime(validIso)).not.toContain('Invalid');
  });

  it('maskEmailForLog masks prospect local-parts while preserving domain diagnosability', () => {
    expect(maskEmailForLog('director@fcrapid.example')).toBe('d***@fcrapid.example');
    expect(maskEmailForLog('a@b.co')).toBe('a***@b.co');
    expect(maskEmailForLog('')).toBe('(empty)');
    expect(maskEmailForLog('not-an-email')).toBe('(redacted)');
  });

  it('ships GitHub Actions CI workflow and comprehensive .env.example manifest', () => {
    const ciPath = path.join(process.cwd(), '.github/workflows/ci.yml');
    expect(fs.existsSync(ciPath)).toBe(true);
    const ciContent = fs.readFileSync(ciPath, 'utf8');
    expect(ciContent).toContain('npx tsc --noEmit');
    expect(ciContent).toContain('npm run audit:gds-style');
    expect(ciContent).toContain('npx vitest run');
    expect(ciContent).toContain('npm run vercel-build');

    const envExample = fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8');
    for (const key of [
      'MONGODB_URI=',
      'CRON_SECRET=',
      'SLG_API_KEY=',
      'INTEGRATION_CREDENTIALS_ENCRYPTION_KEY=',
      'RESEND_API_KEY=',
      'MEETING_ASSISTANT_WEBHOOK_SECRET=',
      'ASANA_CLIENT_ID=',
      'GOOGLE_WALLET_ISSUER_ID=',
    ]) {
      expect(envExample).toContain(key);
    }
  });
});
