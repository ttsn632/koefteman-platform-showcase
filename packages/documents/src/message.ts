// A received e-mail as the Belege keep it (docs/BELEGE.md "E-Mails"): the mail itself becomes its own record ("E-Mail")
// with subject, sender, date, Message-ID and its text, and each attachment that is a document becomes a Beleg linked to
// it. Same shape for an internet mail (.eml, parsed with postal-mime in inbound.ts) and an Outlook file (.msg, msg.ts).
// The text is the plain-text body, else the HTML body turned into clean text here: no markup, no scripts, styles or
// hidden parts, entities decoded, links reduced to their text. Nothing here renders HTML or fetches anything.
import { parseMsg, type MsgMessage } from './msg';

// Same limit as a document's recognized text (accounting_documents.text_content).
export const MAX_MAIL_TEXT_CHARS = 200000;
// Mails attached to a mail (forwarded "as attachment") are opened up to this depth.
export const MAX_MAIL_NESTING = 3;

export interface MailAttachment { filename: string | null; mimeType: string; content: Uint8Array; inline: boolean }
export interface MailContent {
  messageId: string | null;
  subject: string | null;
  fromAddress: string | null;
  fromName: string | null;
  // ISO 8601 (the Date header or Outlook's send time), or null.
  date: string | null;
  text: string | null;
  attachments: MailAttachment[];
  // Subjects of the mails attached to this one (all levels): the sensitive-letter rule reads them like the subject.
  attachedSubjects: string[];
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '', zwj: '',
  euro: '€', copy: '©', reg: '®', trade: '™', sect: '§', deg: '°', middot: '·', bull: '•', hellip: '…', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', times: '×', divide: '÷',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á',
  ccedil: 'ç', Ccedil: 'Ç', scedil: 'ş', Scedil: 'Ş', iuml: 'ï', ntilde: 'ñ', oslash: 'ø', aring: 'å', para: '¶', micro: 'µ', frac12: '½',
};

export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});?/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED[entity] ?? match;
  });
}

const BLOCK = /^(p|div|section|article|header|footer|main|aside|nav|blockquote|pre|h[1-6]|ul|ol|dl|dt|dd|table|thead|tbody|tfoot|tr|form|fieldset|address|figure|figcaption|hr|center)$/;

// An HTML mail body as plain text: paragraphs and line breaks kept, list items with a dash, table cells separated by a
// tab, everything else (head, scripts, styles, comments, hidden blocks, images) dropped.
export function htmlToText(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<(head|script|style|title|template|noscript|object|svg|xml)\b[\s\S]*?<\/\1\s*>/gi, '')
    // Outlook's and others' hidden preheaders and tracking blocks.
    .replace(/<([a-z][a-z0-9]*)\b[^>]*\bstyle\s*=\s*["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    // Line breaks in the source mean nothing in HTML; the tags below make the lines.
    .replace(/[ \t\r\n\f]+/g, ' ');
  text = text.replace(/<\/?([a-z][a-z0-9]*)\b[^>]*>/gi, (tag, name: string) => {
    const n = name.toLowerCase(), closing = tag[1] === '/';
    if (n === 'br') return '\n';
    if (n === 'li') return closing ? '' : '\n- ';
    if (n === 'td' || n === 'th') return closing ? '\t' : '';
    if (BLOCK.test(n)) return '\n\n';
    return '';
  });
  text = decodeEntities(text.replace(/<[^>]*>/g, '')).replace(/[ \u00a0]*\n[ \u00a0]*/g, '\n').replace(/[ \u00a0]{2,}/g, ' ')
    // Nested blocks (</p></div><p>) make one empty line, not several.
    .replace(/\n{3,}/g, '\n\n');
  return cleanText(text) ?? '';
}

// Line ends normalized, control characters other than tab and line feed removed, trailing spaces and long runs of empty
// lines cut, at most MAX_MAIL_TEXT_CHARS characters; null when nothing is left.
export function cleanText(text: string | null | undefined): string | null {
  if (!text) return null;
  const cleaned = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  return cleaned ? cleaned.slice(0, MAX_MAIL_TEXT_CHARS) : null;
}

// The text of a mail: its plain-text body, or the HTML body as text when the plain one is missing or empty.
export function mailBodyText({ text, html }: { text?: string | null; html?: string | null }): string | null {
  return cleanText(text) ?? (html ? cleanText(htmlToText(html)) : null);
}

const formatDate = (iso: string | null) => {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }).format(date);
};

// A mail attached to the mail, appended to its text with its own header lines so the reader sees where it starts.
export function attachedMailText(inner: Pick<MailContent, 'subject' | 'fromAddress' | 'fromName' | 'date' | 'text'>): string {
  const from = inner.fromName && inner.fromAddress ? `${inner.fromName} <${inner.fromAddress}>` : inner.fromName ?? inner.fromAddress;
  return ['---------- Angehängte E-Mail ----------', from && `Von: ${from}`, formatDate(inner.date) && `Datum: ${formatDate(inner.date)}`,
    inner.subject && `Betreff: ${inner.subject}`, '', inner.text ?? '(ohne Text)'].filter(line => line !== null && line !== undefined).join('\n');
}

export const joinTexts = (texts: Array<string | null>) => cleanText(texts.filter(Boolean).join('\n\n'));

// An Outlook message as MailContent: its attachments and those of the mails attached to it, its text followed by theirs.
export function msgMailContent(message: MsgMessage): MailContent {
  const attachments: MailAttachment[] = [...message.attachments];
  const texts: Array<string | null> = [mailBodyText(message)];
  const attachedSubjects: string[] = [];
  for (const inner of message.messages) {
    const content = msgMailContent(inner);
    attachments.push(...content.attachments);
    texts.push(attachedMailText(content));
    attachedSubjects.push(...[content.subject].filter((v): v is string => Boolean(v)), ...content.attachedSubjects);
  }
  return {
    messageId: message.messageId?.trim().slice(0, 300) || null,
    subject: oneLine(message.subject),
    fromAddress: message.fromAddress?.toLowerCase() ?? null,
    fromName: oneLine(message.fromName)?.slice(0, 200) ?? null,
    date: message.date,
    text: joinTexts(texts),
    attachments,
    attachedSubjects,
  };
}

// Why an uploaded Outlook file was refused, in German for the uploader.
export const MAIL_UPLOAD_REFUSALS = {
  mail_unreadable: 'Diese Outlook-Datei (.msg) konnte nicht gelesen werden. Bitte die E-Mail in Outlook neu speichern oder an die Belege-Adresse weiterleiten.',
  mail_too_large: 'Die E-Mail ist größer als 25 MB.',
} as const;

export const oneLine = (value: string | null | undefined) => value?.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300) || null;

// An uploaded or attached Outlook file (.msg). Throws MsgError ('not_msg' for another Compound File such as an old Word
// document, 'corrupt' for a damaged one).
export const readMsgMail = (bytes: Uint8Array) => msgMailContent(parseMsg(bytes));
