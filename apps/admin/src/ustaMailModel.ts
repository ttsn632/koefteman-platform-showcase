// Usta and the business's mail (docs/USTA_MAIL.md): the pure parts shared by the admin Worker (ustaMailApi.ts) and the
// screens (UstaMail.tsx, MailDraftCard.tsx, the owner app). No network, no storage.

// Usta's own questions back when a mail request lacks the recipient or the subject. The same strings as
// packages/agents/src/mailQuestions.ts (composeMail asks them); the screens import this module without the agents package,
// so it keeps its own copy, and apps/admin/tests/usta-mail-model.test.mjs checks that both are the same.
export const MAIL_RECIPIENT_QUESTION = 'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?';
export const MAIL_SUBJECT_QUESTION = 'Welchen Betreff soll die E-Mail haben?';

export const MAIL_CATEGORIES = ['inquiry', 'reservation', 'order', 'supplier', 'invoice', 'complaint', 'application', 'authority', 'other',
  'newsletter', 'spam'] as const;
export type MailCategory = typeof MAIL_CATEGORIES[number];
export const MAIL_CATEGORY_LABELS: Record<MailCategory, string> = {
  inquiry: 'Anfrage', reservation: 'Reservierung', order: 'Bestellung', supplier: 'Lieferant', invoice: 'Rechnung', complaint: 'Beschwerde',
  application: 'Bewerbung', authority: 'Amt/Bank', other: 'Sonstiges', newsletter: 'Werbung', spam: 'Spam',
};
// Kept silently: no event, no push, not read by a model (docs/USTA_MAIL.md "Werbung und Spam").
export const SILENT_CATEGORIES: readonly MailCategory[] = ['newsletter', 'spam'];
export const isMailCategory = (v: unknown): v is MailCategory => typeof v === 'string' && (MAIL_CATEGORIES as readonly string[]).includes(v);

export type MailAnalysis = 'model' | 'no_model' | 'credentials' | 'sensitive' | 'bulk' | 'invoice' | 'failed' | 'spam';
// What the person reads where a summary would be when Usta did not read the mail with the model.
export const ANALYSIS_NOTES: Record<MailAnalysis, string> = {
  model: '',
  no_model: 'Usta hat diese E-Mail nicht gelesen (Usta-Modell aus oder Tagesbudget aufgebraucht).',
  credentials: 'Enthält Zugangsdaten oder einen geheimen Link – nicht an Usta gegeben. Bitte selbst im Postfach lesen.',
  sensitive: 'Vertrauliche E-Mail – nicht an Usta gegeben. Bitte selbst im Postfach lesen.',
  bulk: 'Werbung oder Newsletter – still abgelegt.',
  invoice: 'Rechnung – der Anhang liegt unter Belege zur Prüfung.',
  failed: 'Usta konnte diese E-Mail gerade nicht lesen.',
  spam: 'Absender nicht bestätigt (SPF/DKIM/DMARC) – still abgelegt.',
};

export const MAX_RECIPIENTS = 10;
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAIL_TEXT_DAYS = 30;
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// One plain address (lower case), or null.
export function mailAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const a = value.trim().replace(/^<|>$/g, '').toLowerCase();
  return a.length <= 254 && EMAIL.test(a) ? a : null;
}

// "a@x.de, b@y.de; c@z.de" as the person types it: the addresses, and whether one of them is not an address.
export function parseRecipients(text: string): { addresses: string[]; invalid: string[] } {
  const parts = text.split(/[,;\s]+/).map(p => p.trim()).filter(Boolean);
  const addresses: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    const a = mailAddress(p);
    if (!a) invalid.push(p);
    else if (!addresses.includes(a)) addresses.push(a);
  }
  return { addresses, invalid };
}

// USTA_MAIL_FORWARD (a Worker var or secret, set by the operator; docs/USTA_MAIL.md): where each domain's mail is
// delivered unchanged, e.g. "koefteman.de=inhaber@gmail.example". Several pairs separated by commas. The target must be a
// verified destination address of Cloudflare Email Routing. Null: this recipient's domain has no target (the Worker
// then refuses the mail with a bounce rather than losing it).
export function forwardTarget(setting: string | undefined, recipient: string): string | null {
  const domain = recipient.trim().toLowerCase().split('@')[1];
  if (!setting || !domain) return null;
  for (const pair of setting.split(',')) {
    const [d, target] = pair.split('=').map(v => v?.trim().toLowerCase());
    if (d && target && d === domain) return mailAddress(target);
  }
  return null;
}

// A mail that probably brings a supplier invoice: its subject, file names or the start of its text name one. Only
// mails with a document attachment and an authenticated sender are asked (ustaMailApi.ts).
const INVOICE_WORDS = /\b(rechnung|rechnungen|invoice|faktura|fattura|fatura|beleg|gutschrift|credit\s*note|quittung|lieferschein|abrechnung|mahnung|zahlungserinnerung|e-?rechnung|xrechnung|zugferd)\b/i;
export function looksLikeInvoice(subject: string | null, fileNames: readonly (string | null)[], text: string | null): boolean {
  return INVOICE_WORDS.test(subject ?? '') || fileNames.some(n => INVOICE_WORDS.test((n ?? '').replace(/[_.-]+/g, ' ')))
    || INVOICE_WORDS.test((text ?? '').slice(0, 1500));
}

// A chat question that asks Usta to write a mail (the Worker answers it with a draft card instead of the orders' answer).
// "Schreib Le Patron eine Mail …", "Antworte Le Patron, dass …" (an imperative at the start), "E-Mail an events@… wegen …".
// A question about mails ("Welche Mails kamen heute?") is no draft request.
const MAIL_WORD = /\b(e-?mail|mail|nachricht)s?\b/i;
const WRITE = /\b(schreib\w*|verfass\w*|formulier\w*|entw[iu]rf\w*|antwort\w*|beantwort\w*|send\w*|schick\w*)\b/i;
const MAIL_TO = /\b(e-?mail|mail)\s+(an|für)\b/i;
export function mailIntent(question: unknown): boolean {
  if (typeof question !== 'string') return false;
  const q = question.trim();
  if (!q || q.length > 2000) return false;
  if (/^(welche|wie ?viele|wann|was|zeig\w*|liste?)\b/i.test(q) && !WRITE.test(q.split(/[,.]/)[0] ?? '')) return false;
  return (MAIL_WORD.test(q) && WRITE.test(q)) || MAIL_TO.test(q) || /^(bitte\s+)?(be)?antworte\b/i.test(q);
}

// Whether a text answers Usta's own question back: an address to the recipient question, a subject that is not itself a
// question to the subject question. Anything else is a new question for its own Usta.
export function answersQuestion(asked: string, text: string): boolean {
  return asked === MAIL_RECIPIENT_QUESTION ? /[^\s@<>,;]+@[^\s@<>,;]+\.[a-z]{2,}/i.test(text)
    : asked === MAIL_SUBJECT_QUESTION ? !/\?\s*$/.test(text) && !/^(welche|wie|wann|was|wer|wo|zeig\w*|liste?)\b/i.test(text)
    : false;
}

// A chat question that belongs to the mail path (the kitchen chat), not to Usta in Statistik, Öffnungszeiten or Belege:
// a mail request, or the answer to Usta's own question back.
export function staysInMailChat(question: string, messages: readonly { kind: string; text?: string; streaming?: boolean }[]): boolean {
  if (mailIntent(question)) return true;
  const asked = [...messages].reverse().find(m => m.kind === 'agent' && !m.streaming)?.text?.trim();
  return !!asked && answersQuestion(asked, question.trim());
}

// The reason of a mail event in the owner app's feed while customer data is masked (Vorführ-Modus).
export const MAIL_EVENT_MASKED = 'Neue E-Mail an den Betrieb.';

// What the owner app shows for a received mail (record_usta_mail_v1's event): the category and the summary, no address.
export function mailEvent(category: MailCategory, summary: string | null, subject: string | null): { title: string; reason: string; severity: 'warning' | 'info' } {
  const label = MAIL_CATEGORY_LABELS[category];
  const reason = (summary || subject || 'Neue E-Mail an den Betrieb.').replace(/\s+/g, ' ').trim();
  return {
    title: `Neue E-Mail: ${label}`,
    reason: reason.length > 300 ? `${reason.slice(0, 299)}…` : reason,
    severity: category === 'complaint' ? 'warning' : 'info',
  };
}

// The id of the mail behind an event of the owner app ("mail_new:<id>").
export function mailIdOfEvent(eventKey: unknown): string | null {
  const m = typeof eventKey === 'string' ? /^mail_new:([0-9a-f-]{36})$/i.exec(eventKey) : null;
  return m ? m[1] : null;
}

// ---------------------------------------------------------------------------------------------
// Drafts as the screens show them (usta_mail_draft_json)
// ---------------------------------------------------------------------------------------------
export type DraftStatus = 'draft' | 'sending' | 'sent' | 'failed' | 'discarded';
export type MailAttachment = { documentId: string; fileName: string; mimeType: string; sizeBytes: number };
export type MailDraft = {
  id: string; mailId: string | null; status: DraftStatus; from: string; fromName: string | null; to: string[]; cc: string[];
  bcc: string | null; sentCopyTo: string | null; subject: string; body: string | null; attachments: MailAttachment[]; inReplyTo: boolean;
  source: 'ai' | 'admin_ui' | 'api'; createdAt: string | null; updatedAt: string | null; sentAt: string | null; errorCode: string | null;
  // Vorführ-Modus: recipients, subject, text and file names come masked; nothing can be sent, changed or discarded.
  masked: boolean;
};
export type ReceivedMail = {
  id: string; from: string | null; fromName: string | null; replyTo: string | null; to: string | null; subject: string | null; receivedAt: string;
  category: MailCategory; analysis: MailAnalysis; summary: string | null; silent: boolean; attachmentNames: string[]; documentIds: string[];
  status: 'open' | 'done'; hasText: boolean;
};
export type MailSettings = { fromAddress: string; fromName: string | null; sentCopyTo: string | null; addresses: string[] };
export type MailOverview = { enabled: boolean; masked: boolean; settings: MailSettings | null; mails: ReceivedMail[]; drafts: MailDraft[]; log: MailDraft[] };

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const STATUSES: readonly DraftStatus[] = ['draft', 'sending', 'sent', 'failed', 'discarded'];

export function parseDraft(v: unknown): MailDraft | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  const id = str(d.id);
  const status = STATUSES.includes(d.status as DraftStatus) ? d.status as DraftStatus : null;
  if (!id || !status || !str(d.from) || !str(d.subject)) return null;
  return {
    id, mailId: str(d.mailId), status, from: str(d.from)!, fromName: str(d.fromName), to: strs(d.to), cc: strs(d.cc), bcc: str(d.bcc),
    sentCopyTo: str(d.sentCopyTo), subject: str(d.subject)!, body: str(d.body),
    attachments: (Array.isArray(d.attachments) ? d.attachments : []).flatMap(a => {
      const x = a as Record<string, unknown>;
      return x && str(x.documentId) && str(x.fileName) ? [{ documentId: str(x.documentId)!, fileName: str(x.fileName)!, mimeType: str(x.mimeType) ?? '', sizeBytes: Number(x.sizeBytes) || 0 }] : [];
    }),
    inReplyTo: d.inReplyTo === true, source: d.source === 'ai' || d.source === 'api' ? d.source : 'admin_ui',
    createdAt: str(d.createdAt), updatedAt: str(d.updatedAt), sentAt: str(d.sentAt), errorCode: str(d.errorCode), masked: d.masked === true,
  };
}

export function parseMail(v: unknown): ReceivedMail | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  const id = str(m.id);
  if (!id || !str(m.receivedAt)) return null;
  return {
    id, from: str(m.from), fromName: str(m.fromName), replyTo: str(m.replyTo), to: str(m.to), subject: str(m.subject), receivedAt: str(m.receivedAt)!,
    category: isMailCategory(m.category) ? m.category : 'other', analysis: (str(m.analysis) ?? 'no_model') as MailAnalysis, summary: str(m.summary),
    silent: m.silent === true, attachmentNames: strs(m.attachmentNames), documentIds: strs(m.documentIds), status: m.status === 'done' ? 'done' : 'open',
    hasText: m.hasText === true,
  };
}

export function parseOverview(v: unknown): MailOverview | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const s = o.settings as Record<string, unknown> | null;
  return {
    enabled: o.enabled === true,
    masked: o.masked === true,
    settings: s && str(s.fromAddress) ? { fromAddress: str(s.fromAddress)!, fromName: str(s.fromName), sentCopyTo: str(s.sentCopyTo), addresses: strs(s.addresses) } : null,
    mails: (Array.isArray(o.mails) ? o.mails : []).map(parseMail).filter((m): m is ReceivedMail => !!m),
    drafts: (Array.isArray(o.drafts) ? o.drafts : []).map(parseDraft).filter((d): d is MailDraft => !!d),
    log: (Array.isArray(o.log) ? o.log : []).map(parseDraft).filter((d): d is MailDraft => !!d),
  };
}

// The list Eingang: newest first; advertising, newsletters and spam only when asked for (they come without a push).
export function inboxMails(mails: readonly ReceivedMail[], showSilent: boolean): ReceivedMail[] {
  return mails.filter(m => showSilent || !m.silent).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

export const senderLine = (d: Pick<MailDraft, 'from' | 'fromName'>) => (d.fromName ? `${d.fromName} <${d.from}>` : d.from);
export const fromLine = (m: Pick<ReceivedMail, 'from' | 'fromName'>) => (m.fromName && m.from ? `${m.fromName} <${m.from}>` : m.fromName || m.from || 'Unbekannter Absender');
export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Usta's line above a draft card (chat, compose route, a stored draft shown again).
export const DRAFT_READY = 'Hier ist mein Entwurf. Es geht nichts raus, bevor du auf „Senden“ tippst.';
export const MAIL_DEMO_MODE = 'Im Vorführ-Modus entwirft und sendet Usta keine E-Mails.';
// A draft that answers this received mail and is still open (Entwürfe: draft, sending, failed), newest first.
export function openReplyDraft(drafts: readonly MailDraft[], mailId: string): MailDraft | null {
  return drafts.filter(d => d.mailId === mailId && (d.status === 'draft' || d.status === 'sending' || d.status === 'failed'))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0] ?? null;
}

// The refusals of the mail RPCs and the send route, in German for the card.
export const MAIL_REFUSALS: Record<string, string> = {
  agent_off: 'E-Mails mit Usta sind für diesen Betrieb noch ausgeschaltet.',
  role_not_released: 'E-Mails mit Usta sind nur für Inhaber und Admins.',
  read_only: 'E-Mails mit Usta sind nur für Inhaber und Admins.',
  mail_not_configured: 'Für diesen Betrieb ist noch kein Absender eingerichtet.',
  invalid_recipients: 'Bitte gültige Empfänger eintragen (1 bis 10 Adressen, keine Namen).',
  invalid_subject: 'Bitte einen Betreff eintragen (höchstens 300 Zeichen).',
  invalid_body: 'Bitte einen Text eintragen.',
  too_many_attachments: 'Höchstens 5 Anhänge.',
  invalid_attachment: 'Ein Anhang ist kein Beleg dieses Betriebs (mehr).',
  attachments_too_large: 'Die Anhänge sind zusammen größer als 10 MB.',
  invalid_status: 'Diese E-Mail wurde inzwischen gesendet oder verworfen. Bitte neu laden.',
  already_sent: 'Diese E-Mail wurde schon gesendet.',
  send_pending: 'Diese E-Mail wird gerade gesendet.',
  confirm_required: 'Senden geht nur mit deinem Klick auf „Senden“.',
  not_found: 'Diese E-Mail gibt es nicht (mehr). Bitte neu laden.',
  not_configured: 'Der Versand ist auf der Plattform noch nicht eingerichtet.',
  attachment_unavailable: 'Ein Anhang konnte nicht gelesen werden. Bitte ohne ihn senden oder später erneut versuchen.',
  send_failed: 'Die E-Mail konnte nicht gesendet werden. Bitte prüfen und erneut senden.',
  send_unconfirmed: 'Die E-Mail wurde möglicherweise schon gesendet. Bitte im Gesendet-Ordner prüfen.',
  demo_mode: MAIL_DEMO_MODE,
  provider_rejected: 'Der Mail-Dienst hat die E-Mail abgelehnt (z. B. Absender-Domain nicht bestätigt). Bitte prüfen und erneut senden.',
};
export const refusalText = (code: unknown) => (typeof code === 'string' && MAIL_REFUSALS[code]) || 'Das hat gerade nicht geklappt. Bitte erneut versuchen.';
