// Issue #395 — mail history for registered leads.
//
// The sync only reads forward from a per-connection cursor (first run: 30
// days). A lead registered later, or mail that arrived before its contact
// address was known, would therefore never reach SLG. These helpers build the
// provider queries that fetch ALL mail with given lead addresses, regardless
// of date.

export const HISTORY_BATCH_SIZE = 10;

const SAFE_ADDRESS = /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function cleanHistoryAddresses(addresses: string[]): string[] {
  return Array.from(
    new Set(addresses.map((a) => (a || '').toLowerCase().trim()).filter((a) => SAFE_ADDRESS.test(a)))
  );
}

// Gmail search: mail sent to, received from or copied to any of the addresses.
export function buildGmailHistoryQuery(addresses: string[]): string {
  const list = cleanHistoryAddresses(addresses);
  if (list.length === 0) return '';
  return `{${list.map((a) => `from:${a} to:${a} cc:${a}`).join(' ')}}`;
}

// Microsoft Graph KQL: `participants:` covers from, to, cc and bcc.
export function buildOutlookHistorySearch(addresses: string[]): string {
  const list = cleanHistoryAddresses(addresses);
  if (list.length === 0) return '';
  return `"${list.map((a) => `participants:${a}`).join(' OR ')}"`;
}

export function pickHistoryBatch(known: Iterable<string>, alreadyChecked: Set<string>, size = HISTORY_BATCH_SIZE): string[] {
  const out: string[] = [];
  for (const email of cleanHistoryAddresses(Array.from(known))) {
    if (alreadyChecked.has(email)) continue;
    out.push(email);
    if (out.length >= size) break;
  }
  return out;
}
