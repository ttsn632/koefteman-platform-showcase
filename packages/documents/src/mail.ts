// Sending an approved document to the bookkeeping system's receipt address (Lexware Office "Belege per E-Mail"): one
// mail per document with the original attached, through Resend. Resend's idempotency key makes a retried request of the
// same send deliver one mail only; a new send (a human's "Erneut senden") has a new key.
import { toBase64 } from './files';

export interface MailDocument {
  id: string; fileName: string; supplierName: string | null; invoiceNumber: string | null; documentDate: string | null;
  totalCents: number | null; currency: string;
  // 'hellocash': a Z-Bericht the admin built from a HelloCash daily closing and approved on its own.
  source?: string;
}

const money = (cents: number, currency: string) => {
  try { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
};
const germanDate = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso;
const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

export function documentMailText(document: MailDocument, tenantName: string) {
  const parts = [document.supplierName, document.invoiceNumber && `Nr. ${document.invoiceNumber}`, document.documentDate && germanDate(document.documentDate),
    document.totalCents !== null && money(document.totalCents, document.currency)].filter(Boolean) as string[];
  const zReport = document.source === 'hellocash';
  const subject = oneLine(`${zReport ? 'Z-Bericht' : 'Beleg'}: ${parts.length ? parts.join(', ') : document.fileName}`).slice(0, 200);
  const text = (zReport ? `Z-Bericht (Tagesabschluss aus HelloCash) von ${oneLine(tenantName || 'Betrieb')}, automatisch erstellt und gesendet.\n\n`
    : `Beleg von ${oneLine(tenantName || 'Betrieb')}, im Admin geprüft und freigegeben.\n\n`)
    + (parts.length ? `${parts.join('\n')}\n\n` : '')
    + `Datei: ${oneLine(document.fileName)}\n`;
  return { subject, text };
}

export type MailFailure = { kind: 'rate_limited'; retryAfterSeconds: number; code: string } | { kind: 'rejected' | 'temporary' | 'unavailable'; code: string };

export async function sendDocumentMail({ fetch: fetchImpl = fetch, apiKey, from, to, replyTo, subject, text, fileName, mimeType, bytes, idempotencyKey, timeoutMs = 30000 }: {
  fetch?: typeof fetch; apiKey: string; from: string; to: string; replyTo?: string | null; subject: string; text: string; fileName: string; mimeType: string;
  bytes: Uint8Array; idempotencyKey: string; timeoutMs?: number;
}): Promise<{ ok: true; id: string | null } | { ok: false; failure: MailFailure }> {
  let response: Response;
  try {
    response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify({
        from, to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}),
        attachments: [{ filename: fileName, content: toBase64(bytes), content_type: mimeType }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, failure: { kind: 'temporary', code: 'resend_unreachable' } };
  }
  const payload = await response.json().catch(() => ({})) as { id?: string; name?: string };
  if (response.ok) return { ok: true, id: typeof payload.id === 'string' ? payload.id : null };
  const code = `resend_${response.status}${typeof payload.name === 'string' && /^[a-z_]{1,40}$/.test(payload.name) ? `_${payload.name}` : ''}`;
  if (response.status === 429) {
    const wait = Number(response.headers.get('retry-after'));
    return { ok: false, failure: { kind: 'rate_limited', retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : 60, code } };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, failure: { kind: 'unavailable', code } };
  // 409: the same idempotency key with another body (should not happen) or a request still running: try again later.
  if (response.status === 409 || response.status >= 500) return { ok: false, failure: { kind: 'temporary', code } };
  return { ok: false, failure: { kind: 'rejected', code } };
}

export const MAIL_FAILURE_MESSAGES: Record<MailFailure['kind'], string> = {
  rejected: 'Der Mailversand hat den Beleg abgelehnt (z. B. Empfängeradresse ungültig). Bitte die Belege-Adresse prüfen und erneut senden.',
  temporary: 'Der Mailversand war gerade nicht erreichbar. Es wird automatisch erneut versucht.',
  rate_limited: 'Der Mailversand bittet um eine Pause. Es wird automatisch erneut versucht.',
  unavailable: 'Der Mailversand ist auf der Plattform nicht richtig eingerichtet. Es wird erneut versucht, sobald er wieder geht.',
};
