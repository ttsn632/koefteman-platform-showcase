// Inbound receipt address (docs/BELEGE.md "Belege per E-Mail"): Cloudflare Email Routing hands every mail for
// <local part>@<inbound domain> to the admin Worker. This module decides whether a mail may deliver documents and which
// of its attachments become documents. Three gates keep spam out: the random local part, the tenant's list of allowed
// senders, and the sender's domain authenticated by Cloudflare (DMARC, or SPF/DKIM aligned with that domain). A mail
// that passes still only creates documents "zu prüfen"; nothing is sent without a human approval. The mail's own text
// (plain, else the HTML as text), sender name and date are kept for the mail's record (message.ts); a mail attached to
// it (an Outlook .msg or an .eml, "als Anlage weitergeleitet") is opened: its attachments count as the mail's own and
// its text follows the mail's.
import PostalMime, { type Email } from 'postal-mime';
import { MAX_MAIL_NESTING, attachedMailText, joinTexts, mailBodyText, oneLine, readMsgMail, type MailContent } from './message';
import { MsgError, isCompoundFile } from './msg';
import { sniffDocument } from './files';

export const MAX_INBOUND_MAIL_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MAIL = 10;
// Signature logos and tracking pixels: inline images or tiny images are no receipts.
const MIN_IMAGE_BYTES = 8 * 1024;

export interface InboundAttachment { filename: string | null; mimeType: string; content: Uint8Array }
export interface InboundMail {
  messageId: string | null;
  subject: string | null;
  headerFrom: string | null;
  // The sender's display name, the Date header (ISO 8601) and the text of the mail (with the text of attached mails).
  fromName: string | null;
  date: string | null;
  text: string | null;
  // Subjects of the mails attached to it, for the sensitive-letter rule.
  attachedSubjects: string[];
  authentication: AuthResults | null;
  attachments: InboundAttachment[];
  // Usta's mailbox (docs/USTA_MAIL.md): where a reply goes (Reply-To), the thread (In-Reply-To, References) and whether
  // the mail is bulk (a newsletter, advertising, a list or an automatic answer by its headers, bulkMail below).
  replyTo?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  bulk?: boolean;
}

export interface AuthResults { dmarc: string | null; spf: string | null; spfDomain: string | null; dkimDomains: string[]; headerFromDomain: string | null }

const PARSE_OPTIONS = { attachmentEncoding: 'arraybuffer', maxNestingDepth: 50 } as const;
const bytesOf = (content: ArrayBuffer | Uint8Array | string) =>
  content instanceof Uint8Array ? content : typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content);
// An image by its declared type, or by its bytes when the type is missing or generic (an Outlook attachment without a MIME tag).
const isImage = (a: { mimeType: string; content: Uint8Array }) => {
  if (a.mimeType.startsWith('image/')) return true;
  if (a.mimeType && a.mimeType !== 'application/octet-stream') return false;
  const sniffed = sniffDocument(a.content);
  return sniffed.ok && sniffed.mimeType.startsWith('image/');
};
const isoDate = (value: string | undefined) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
};

// Attachments that may be documents: no inline or tiny images, and attached mails opened (their attachments join the
// list, their texts and subjects are collected). The callers keep at most MAX_ATTACHMENTS_PER_MAIL.
async function documentsOf(content: MailContent | null, email: Email | null, depth: number): Promise<{ attachments: InboundAttachment[]; texts: string[]; subjects: string[] }> {
  const raw = email
    ? email.attachments.map(a => ({ filename: a.filename, mimeType: (a.mimeType || '').toLowerCase(), content: bytesOf(a.content),
      inline: a.disposition === 'inline' || Boolean(a.contentId && a.disposition !== 'attachment') }))
    : content!.attachments;
  const attachments: InboundAttachment[] = [];
  const texts: string[] = [];
  const subjects: string[] = [];
  for (const a of raw) {
    if ((a.inline || a.content.length < MIN_IMAGE_BYTES) && isImage(a)) continue;
    const inner = depth < MAX_MAIL_NESTING ? await attachedMail(a) : null;
    if (inner) {
      texts.push(attachedMailText(inner.content), ...inner.texts);
      attachments.push(...inner.attachments);
      subjects.push(...[inner.content.subject].filter((v): v is string => Boolean(v)), ...inner.content.attachedSubjects, ...inner.subjects);
    } else {
      attachments.push({ filename: a.filename, mimeType: a.mimeType, content: a.content });
    }
  }
  return { attachments, texts, subjects };

  async function attachedMail(a: { filename: string | null; mimeType: string; content: Uint8Array }) {
    if (isCompoundFile(a.content)) {
      let msg: MailContent;
      try { msg = readMsgMail(a.content); } catch (error) { if (error instanceof MsgError) return null; throw error; }
      const inner = await documentsOf(msg, null, depth + 1);
      return { content: msg, ...inner };
    }
    if (a.mimeType === 'message/rfc822' || /\.eml$/i.test(a.filename ?? '')) {
      const parsed = await PostalMime.parse(a.content, PARSE_OPTIONS).catch(() => null);
      if (!parsed) return null;
      const inner = await documentsOf(null, parsed, depth + 1);
      return { content: emlContent(parsed), ...inner };
    }
    return null;
  }
}

// The mail's own fields; its attachments are taken by documentsOf.
function emlContent(email: Email): MailContent {
  const from = email.from && 'address' in email.from && email.from.address ? email.from : null;
  return {
    messageId: email.messageId?.trim().slice(0, 300) || null,
    subject: oneLine(email.subject),
    fromAddress: from?.address?.toLowerCase() ?? null,
    fromName: oneLine(from?.name)?.slice(0, 200) ?? null,
    date: isoDate(email.date),
    text: mailBodyText(email),
    attachments: [],
    attachedSubjects: [],
  };
}

// An uploaded Outlook file (.msg) read like an inbound mail: the same attachment filter, mails attached to it opened, at
// most MAX_ATTACHMENTS_PER_MAIL attachments. Throws MsgError for another or a damaged Compound File.
export async function readUploadedMsg(bytes: Uint8Array): Promise<MailContent> {
  const content = readMsgMail(bytes);
  const { attachments, texts, subjects } = await documentsOf(content, null, 0);
  return { ...content, text: joinTexts([content.text, ...texts]), attachedSubjects: [...content.attachedSubjects, ...subjects],
    attachments: attachments.slice(0, MAX_ATTACHMENTS_PER_MAIL).map(a => ({ ...a, inline: false })) };
}

export async function parseInboundMail(raw: ArrayBuffer | Uint8Array): Promise<InboundMail> {
  const email = await PostalMime.parse(raw, PARSE_OPTIONS);
  const content = emlContent(email);
  const { attachments, texts, subjects } = await documentsOf(null, email, 0);
  return {
    messageId: content.messageId,
    subject: content.subject,
    headerFrom: content.fromAddress,
    fromName: content.fromName,
    date: content.date,
    text: joinTexts([content.text, ...texts]),
    attachedSubjects: subjects,
    authentication: cloudflareAuthResults(email.headers),
    attachments: attachments.slice(0, MAX_ATTACHMENTS_PER_MAIL),
    replyTo: email.replyTo?.map(a => ('address' in a && a.address ? a.address.toLowerCase() : null)).find((a): a is string => Boolean(a && a.includes('@'))) ?? null,
    inReplyTo: email.inReplyTo?.trim().slice(0, 300) || null,
    references: email.references?.replace(/\s+/g, ' ').trim().slice(-1700) || null,
    bulk: bulkMail(email.headers),
  };
}

// A mail sent to many or by a machine, by its headers: a mailing list or newsletter (List-Unsubscribe, List-Id), bulk,
// list or junk precedence, or an automatic answer (Auto-Submitted other than "no", an out-of-office). Usta keeps these
// silently and never reads them with a model (docs/USTA_MAIL.md).
export function bulkMail(headers: Array<{ key: string; value: string }>): boolean {
  const value = (key: string) => headers.find(h => h.key === key)?.value?.trim().toLowerCase() ?? null;
  if (value('list-unsubscribe') || value('list-id')) return true;
  if (/^(bulk|list|junk)$/.test(value('precedence') ?? '')) return true;
  const auto = value('auto-submitted');
  if (auto && auto !== 'no') return true;
  return Boolean(value('x-autoreply') || value('x-autorespond'));
}

// The verdict Cloudflare's mail servers (authserv-id mx.cloudflare.net) wrote on arrival. Only the topmost
// (Authentication-Results or ARC-Authentication-Results) header of that server counts: headers are prepended on the
// way, so a forged copy the sender put into the mail always sits below the real one.
export function cloudflareAuthResults(headers: Array<{ key: string; value: string }>): AuthResults | null {
  const header = headers.find(h => (h.key === 'authentication-results' || h.key === 'arc-authentication-results')
    && /^\s*(i=\d+\s*;\s*)?mx\.cloudflare\.net\s*;/i.test(h.value));
  if (!header) return null;
  const value = header.value.toLowerCase();
  const result = (method: string) => value.match(new RegExp(`(?:^|[;\\s])${method}=([a-z]+)`))?.[1] ?? null;
  const property = (name: string) => value.match(new RegExp(`${name.replace('.', '\\.')}=([^\\s;]+)`))?.[1]?.replace(/^.*@/, '') ?? null;
  const dkimDomains = Array.from(value.matchAll(/dkim=pass[^;]*?header\.(?:d|i)=@?([^\s;]+)/g), m => m[1].replace(/^.*@/, ''));
  return { dmarc: result('dmarc'), spf: result('spf'), spfDomain: property('smtp.mailfrom'), dkimDomains, headerFromDomain: property('header.from') };
}

const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();
// a.example.de is covered by an authenticated example.de (relaxed alignment), not the other way round.
const aligned = (domain: string, authenticated: string | null) => Boolean(authenticated && (domain === authenticated || domain.endsWith(`.${authenticated}`)));

export type SenderVerdict = { ok: true; sender: string } | { ok: false; reason: 'sender_not_allowed' | 'not_authenticated' };

// Whether a mail may deliver documents: one of its sender addresses (envelope or From header) is on the tenant's list
// (an exact address or @domain), and Cloudflare authenticated that address's domain.
export function authorizeSender({ envelopeFrom, headerFrom, authentication, senders }: {
  envelopeFrom: string | null; headerFrom: string | null; authentication: AuthResults | null; senders: readonly string[];
}): SenderVerdict {
  const allowed = (address: string) => senders.some(s => s.startsWith('@') ? domainOf(address) === s.slice(1) : address === s);
  const candidates = [...new Set([envelopeFrom, headerFrom].filter((a): a is string => Boolean(a && a.includes('@'))).map(a => a.toLowerCase()))]
    .filter(allowed);
  if (!candidates.length) return { ok: false, reason: 'sender_not_allowed' };
  const a = authentication;
  for (const address of candidates) {
    const domain = domainOf(address);
    if (!a) break;
    const dmarc = a.dmarc === 'pass' && aligned(domain, a.headerFromDomain) && address === headerFrom?.toLowerCase();
    const spf = a.spf === 'pass' && aligned(domain, a.spfDomain);
    const dkim = a.dkimDomains.some(d => aligned(domain, d));
    if (dmarc || spf || dkim) return { ok: true, sender: address };
  }
  return { ok: false, reason: 'not_authenticated' };
}

// Bounce texts, in German for the person who forwarded the mail.
export const INBOUND_REJECTIONS = {
  not_configured: 'Das Belege-Postfach ist nicht eingerichtet.',
  unknown_address: 'Diese Belege-Adresse gibt es nicht.',
  disabled: 'Diese Belege-Adresse ist ausgeschaltet.',
  too_large: 'Die E-Mail ist größer als 25 MB.',
  sender_not_allowed: 'Dieser Absender ist für diese Belege-Adresse nicht freigegeben. Bitte im Admin unter Belege → Einstellungen eintragen.',
  not_authenticated: 'Der Absender konnte nicht bestätigt werden (SPF/DKIM/DMARC). Bitte direkt aus dem eigenen Postfach weiterleiten.',
  no_documents: 'Kein Beleg im Anhang gefunden (PDF, JPG, PNG, WebP, E-Rechnung als XML, auch in einer angehängten E-Mail).',
  daily_limit: 'Heute sind schon zu viele Belege per E-Mail eingegangen. Bitte morgen erneut senden oder im Admin hochladen.',
  failed: 'Der Beleg konnte gerade nicht gespeichert werden. Bitte später erneut senden.',
} as const;
