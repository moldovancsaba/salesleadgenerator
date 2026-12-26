// Pure, zero-dependency vCard (.vcf) parser supporting vCard 3.0 and 4.0 (issue 405).
// Maps BEGIN:VCARD ... END:VCARD blocks directly into RawContactListRow[].

import type { RawContactListRow } from './contact-list-match';

function unfoldVcardLines(text: string): string[] {
  const normalized = (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  const unfolded: string[] = [];
  for (const line of rawLines) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += line.slice(1);
    } else {
      unfolded.push(line);
    }
  }
  return unfolded;
}

function unescapeVcardValue(value: string): string {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function decodeQuotedPrintable(value: string): string {
  const joined = value.replace(/=\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i += 1) {
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i));
    }
  }
  try {
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  } catch {
    return value;
  }
}

export function parseVcardToContactListRows(rawText: string): RawContactListRow[] {
  const lines = unfoldVcardLines(rawText);
  const rows: RawContactListRow[] = [];
  let current: RawContactListRow | null = null;
  let nextIndex = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();

    if (upper === 'BEGIN:VCARD') {
      current = { rowIndex: nextIndex };
      continue;
    }

    if (upper === 'END:VCARD') {
      if (current && (current.name || current.firstName || current.lastName || current.email || current.phone || current.company)) {
        rows.push(current);
        nextIndex += 1;
      }
      current = null;
      continue;
    }

    if (!current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx < 0) continue;

    const rawKey = line.slice(0, colonIdx);
    const keyParts = rawKey.split(';');
    // Strip optional vCard item prefix (e.g. "item1.EMAIL").
    const propName = (keyParts[0].split('.').pop() || '').toUpperCase();
    const paramsUpper = keyParts.slice(1).join(';').toUpperCase();
    const rawValue = line.slice(colonIdx + 1);
    const decoded = paramsUpper.includes('QUOTED-PRINTABLE')
      ? decodeQuotedPrintable(rawValue)
      : rawValue;
    const value = unescapeVcardValue(decoded);
    if (!value) continue;

    switch (propName) {
      case 'FN':
        if (!current.name) current.name = value;
        break;
      case 'N': {
        const parts = decoded.split(';').map(unescapeVcardValue);
        const last = parts[0] || '';
        const first = parts[1] || '';
        if (last && !current.lastName) current.lastName = last;
        if (first && !current.firstName) current.firstName = first;
        if (!current.name && (first || last)) {
          current.name = [first, last].filter(Boolean).join(' ');
        }
        break;
      }
      case 'ORG': {
        const orgParts = decoded.split(';').map(unescapeVcardValue).filter(Boolean);
        if (orgParts[0] && !current.company) current.company = orgParts[0];
        if (orgParts[1] && !current.department) current.department = orgParts[1];
        break;
      }
      case 'TITLE':
        if (!current.title) current.title = value;
        break;
      case 'EMAIL':
        if (!current.email) current.email = value;
        else if (!current.secondaryEmail && value.toLowerCase() !== current.email.toLowerCase()) {
          current.secondaryEmail = value;
        }
        break;
      case 'TEL':
        if (!current.phone) current.phone = value;
        break;
      case 'URL': {
        const lower = value.toLowerCase();
        if (lower.includes('linkedin.com/in/')) {
          if (!current.linkedin) current.linkedin = value;
        } else if (lower.includes('linkedin.com/company/')) {
          if (!current.companyLinkedin) current.companyLinkedin = value;
        } else if (!current.companyWebsite) {
          current.companyWebsite = value;
        }
        break;
      }
      case 'ADR': {
        // ADR:POBox;Ext;Street;City;Region;PostalCode;Country
        const parts = decoded.split(';').map(unescapeVcardValue);
        const country = parts[6] || '';
        if (country && !current.country) current.country = country;
        break;
      }
      case 'NOTE':
        if (!current.notes) current.notes = value;
        break;
      default:
        break;
    }
  }

  return rows;
}
