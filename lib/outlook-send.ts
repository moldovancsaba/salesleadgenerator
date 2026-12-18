import { fetchWithRetry } from './integration-http';

// Issue 388 — Microsoft Graph v1.0 MIME transport for sending outbound emails
// directly from a sales rep's authenticated Microsoft 365 / Outlook mailbox.
//
// Verified against Microsoft Graph v1.0 documentation (POST /v1.0/me/sendMail):
// Sending with Content-Type: text/plain and a standard Base64-encoded RFC 2822/5322
// MIME payload preserves custom Message-ID, In-Reply-To, References threading headers,
// From/To/Cc display names, and multipart/mixed binary attachments, returns 202 Accepted,
// and saves the sent message to the user's Outlook Sent Items folder automatically.

export const MICROSOFT_GRAPH_SEND_MAIL_URL = 'https://graph.microsoft.com/v1.0/me/sendMail';

export function encodeOutlookMimeBase64(rawMime: string | Buffer): string {
  const buf = typeof rawMime === 'string' ? Buffer.from(rawMime, 'utf8') : rawMime;
  return buf.toString('base64');
}

export function buildOutlookExternalId(rfcMessageId: string): string {
  const clean = rfcMessageId.trim().replace(/^<|>$/g, '');
  return `outlook:${clean}`;
}

export type OutlookSendResult = {
  id: string;
  threadId?: string;
};

export async function sendOutlookMimeMessage(params: {
  accessToken: string;
  rawMime: string;
  rfcMessageId: string;
  threadId?: string;
}): Promise<OutlookSendResult> {
  const encodedMime = encodeOutlookMimeBase64(params.rawMime);

  const res = await fetchWithRetry(MICROSOFT_GRAPH_SEND_MAIL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'text/plain',
    },
    body: encodedMime,
  });

  if (!res.ok) {
    let detail = '';
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          detail = parsed?.error?.message || parsed?.error?.code || text;
        } catch {
          detail = text;
        }
      }
    } catch {
      // ignore body read error
    }
    throw new Error(detail ? `Microsoft Graph sendMail failed (${res.status}): ${detail}` : `Microsoft Graph sendMail failed: ${res.status}`);
  }

  return {
    id: buildOutlookExternalId(params.rfcMessageId),
    ...(params.threadId ? { threadId: params.threadId } : {}),
  };
}
