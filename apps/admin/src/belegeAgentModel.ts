// Usta in Belege (docs/USTA_BELEGE.md, Stufe 1 "Belege im Chat"): the pure part of the chat. A photo or PDF attached in
// Usta's chat goes to /api/agent/belege/upload and becomes a Beleg as an upload in Belege does; the answer is a card
// with what the receipt AI read (supplier, date, gross, net, VAT and its rates, category, kind). "Bestätigen" approves
// it (approve_accounting_document_v1, without sending, source ai) and "Korrigieren" opens the fields first
// (update_accounting_document_v1, source ai), both under the person's own login; nothing goes to Lexware from the chat.
// Questions about receipts ("Was hat Le Patron diesen Monat gekostet?") go to /api/agent/belege/chat.
// Stufe 2 "Briefe und Dokumente" (docs/USTA_BELEGE.md): a card whose reading says letter or document (or the person's
// "Ist ein Brief") becomes a letter card: Usta's briefing (/api/agent/belege/letter: what it says, the deadline, the
// proposal, the reply as a mail draft or a letter text), "Ablegen" (approve, not sent), the fields and the deadline.
// A receipt card can also "Freigeben und an Lexware senden" (approve with p_send, the person's click) when the Lexware
// receipt address is set. No browser, no network here.
import type { DocumentStatus, DocumentType, Hint } from './documentsModel';
import { blocksApproval, centsInput, formatCents, formatDate, parseEuro, TYPE_LABELS } from './documentsModel';

export const BELEGE_AGENT_STATUS = 'Bereit · Belege';
export const BELEGE_AGENT_EMPTY = 'Fotografier einen Beleg oder Brief (Büroklammer, auch mehrere Seiten): Ich lege ihn unter Belege ab und lese ihn aus. Rechnungen bestätigst du für Lexware, Briefe lege ich ab oder schlage eine Antwort vor. Oder frag nach deinen Ausgaben, z. B. „Was hat Le Patron diesen Monat gekostet?“';
export const BELEGE_AGENT_PLACEHOLDER = 'Beleg anhängen oder fragen, z. B. „Was hat Le Patron diesen Monat gekostet?“';
// Where Usta for the orders answers and receipts can be attached too.
export const ORDERS_WITH_RECEIPTS_PLACEHOLDER = 'Frag nach einer Bestellung oder häng einen Beleg an (Büroklammer)';
export const BELEGE_AGENT_FOOTER = 'Usta schlägt vor, du bestätigst · Nichts geht ohne deinen Klick an Lexware oder raus';
export const BELEGE_AGENT_BUSY = 'Usta sieht in den Belegen nach …';
export const BELEGE_UPLOAD_BUSY = 'Usta legt den Beleg ab …';
export const BELEGE_AGENT_PROMPTS = ['Was haben wir diesen Monat ausgegeben?', 'Welche Belege kamen zuletzt?'];
// The picker of the chat: what the scanner and the upload in Belege take, without a mail (that stays in Belege).
export const RECEIPT_FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,.xml,application/xml,text/xml';
export const RECEIPT_FILE_ATTACH = 'Beleg oder Brief anhängen (Fotos, PDF oder E-Rechnung)';
// Several photos at once are the pages of one document: they become one PDF in the browser (documentImage.ts photosPdf).
export const RECEIPT_PAGES_MAX = 30;
export const RECEIPT_PAGES_MIXED = 'Mehrere Seiten bitte als Fotos (JPG, PNG, WebP) auswählen; ein PDF oder eine E-Rechnung einzeln anhängen.';
export const RECEIPT_PAGES_TOO_MANY = `Höchstens ${RECEIPT_PAGES_MAX} Seiten auf einmal. Bitte in zwei Dokumente aufteilen.`;
export const receiptPagesMessage = (count: number) => `Dokument mit ${count} Seiten angehängt`;
// As MAX_DOCUMENT_BYTES of the Worker (packages/documents/src/files.ts).
export const RECEIPT_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const RECEIPT_FILE_TOO_LARGE = 'Die Datei ist größer als 10 MB. Bitte kleiner fotografieren oder als PDF unter 10 MB anhängen.';
export const BELEGE_QUESTIONS_OFF = 'Fragen zu Belegen beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist. Belege anhängen geht schon.';
export const receiptFileMessage = (name: string) => `Beleg angehängt: ${name}`;

// A question about receipts, asked on a page where Usta answers about the orders: it goes to Usta in Belege instead.
const RECEIPT_WORDS = /\b(belegen?|rechnung(en)?|quittung(en)?|kassenbons?|lieferant\w*|ausgaben|ausgegeben|gekostet|eingekauft|einkäufe|vorsteuer|umsatzsteuer)\b/i;
// A question naming an order (#1234, Nr. 1234, Bestellung 1234) stays with Usta for the orders. In an order's context
// (the last question in this chat went to the orders) only purchase wording goes to Usta in Belege.
const ORDER_REF = /(#\s*\d+|\bnr\.?\s*\d+|\bbestellung\s+(nr\.?\s*)?#?\d+)/i;
const PURCHASE_WORDS = /(lieferant|einkauf|eingekauft|einkäufe|ausgaben|ausgegeben|vorsteuer|\b(diese[nmr]?|letzte[nmr]?|vorige[nmr]?|im|pro)\s+(monat|woche|quartal|jahr|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\b)/i;
export const isReceiptQuestion = (text: string, orderContext = false) =>
  RECEIPT_WORDS.test(text) && !ORDER_REF.test(text) && (!orderContext || PURCHASE_WORDS.test(text));

// sending: the Lexware receipt address is set (the card offers "Freigeben und an Lexware senden").
export type BelegeStatus = { active: boolean; questions: boolean; reading: boolean; sending: boolean };
export function parseBelegeStatus(data: unknown): BelegeStatus {
  const d = data as { active?: unknown; questions?: unknown; reading?: unknown; sending?: unknown } | null;
  return d?.active === true ? { active: true, questions: d.questions === true, reading: d.reading === true, sending: d.sending === true }
    : { active: false, questions: false, reading: false, sending: false };
}

// Usta's reading of a letter (usta_letter_json, migration 202612031301). file: only to be filed; reply: it needs an
// answer (by mail: a draft of Usta's mail, mailDraftId; by post: replyBody, a PDF). masked: the Vorführ-Modus hides
// what it says and the reply.
export type LetterInfo = {
  kind: 'file' | 'reply'; summary: string | null; proposal: string | null; deadline: string | null; status: 'open' | 'answered' | 'done';
  replyChannel: 'mail' | 'letter' | null; replyTo: string | null; replySubject: string | null; replyBody: string | null;
  mailDraftId: string | null; mailDraftStatus: string | null; masked: boolean;
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export function parseLetter(v: unknown): LetterInfo | null {
  const l = v as Record<string, unknown> | null;
  if (!l || typeof l !== 'object' || (l.kind !== 'file' && l.kind !== 'reply')) return null;
  const t = (x: unknown, max: number) => typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : null;
  return {
    kind: l.kind, summary: t(l.summary, 600), proposal: t(l.proposal, 600),
    deadline: typeof l.deadline === 'string' && ISO_DAY.test(l.deadline) ? l.deadline : null,
    status: l.status === 'answered' || l.status === 'done' ? l.status : 'open',
    replyChannel: l.replyChannel === 'mail' || l.replyChannel === 'letter' ? l.replyChannel : null,
    replyTo: t(l.replyTo, 254), replySubject: t(l.replySubject, 300), replyBody: typeof l.replyBody === 'string' && l.replyBody.trim() ? l.replyBody.slice(0, 20000) : null,
    mailDraftId: typeof l.mailDraftId === 'string' && UUID.test(l.mailDraftId) ? l.mailDraftId : null,
    mailDraftStatus: t(l.mailDraftStatus, 20), masked: l.masked === true,
  };
}
export type LetterForm = { supplierName: string; documentDate: string; category: string; deadline: string };
// The categories Usta files letters under (@koefteman/agents/letters LETTER_CATEGORIES); the field takes any other too.
export const LETTER_CATEGORIES_HINT = ['Behörde', 'Finanzamt', 'Versicherung', 'Bank', 'Vermieter', 'Lieferant', 'Kunde', 'Personal', 'Vertrag', 'Werbung', 'Sonstiges'] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type ExtractionStatus = 'none' | 'pending' | 'done' | 'failed' | 'unavailable';
// reading: the receipt AI reads it (the card waits); review: to confirm or correct; editing: the fields open;
// confirmed: approved from the card; closed: someone decided it elsewhere (approved, sent, rejected) or it is gone.
export type ReceiptPhase = 'reading' | 'review' | 'editing' | 'confirmed' | 'closed';
export type ReceiptForm = { supplierName: string; documentDate: string; total: string; vat: string; category: string; documentType: string };
export type ReceiptCard = {
  documentId: string; fileName: string; phase: ReceiptPhase;
  // What the reading called it (the receipt AI's documentType; a letter or document makes it a letter card), Usta's
  // briefing of a letter, and while Usta reads it or why it did not (letterNote). sending: Lexware can get it.
  readKind?: DocumentType | null; letter?: LetterInfo | null; letterState?: 'reading' | 'skipped' | 'failed'; letterNote?: string;
  letterForm?: LetterForm; replyDraft?: string; sending?: boolean; queued?: true;
  // Whether the platform reads receipts at all (DOCUMENT_AI_PROVIDER); off: "Auslesen ist aus", the receipt is filed.
  reading: boolean; extraction: ExtractionStatus; status: DocumentStatus | null; documentType: DocumentType | null;
  supplierName: string | null; documentDate: string | null; totalCents: number | null; vatCents: number | null; netCents: number | null;
  vatRates: number[]; category: string | null; currency: string; sensitive: boolean;
  // The duplicate hint that blocks "Bestätigen" until the person ticks it off.
  duplicate: string | null; ignoreDuplicate: boolean;
  form?: ReceiptForm; error?: string; decidedAt?: string;
};

const EXTRACTION: readonly ExtractionStatus[] = ['none', 'pending', 'done', 'failed', 'unavailable'];
const STATUSES: readonly DocumentStatus[] = ['review', 'approved', 'sent', 'rejected'];
const TYPES = Object.keys(TYPE_LABELS) as DocumentType[];
const int = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
const text = (v: unknown, max = 200) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

// The card from a document as the upload answers it (the Worker's card) or get_accounting_document_v1 returns it.
// Only the fields the card shows are kept; never the path, the text or who uploaded it.
export function receiptCardFrom(doc: unknown, reading: boolean, before?: ReceiptCard, sending = before?.sending ?? false): ReceiptCard | null {
  const d = doc as Record<string, any> | null;
  if (!d || typeof d.id !== 'string' || !UUID.test(d.id)) return null;
  const extraction: ExtractionStatus = EXTRACTION.includes(d.extractionStatus) ? d.extractionStatus : 'none';
  const status = STATUSES.includes(d.status) ? d.status as DocumentStatus : null;
  const suggestion = d.extraction && typeof d.extraction === 'object' ? d.extraction : {};
  const hints: Hint[] = Array.isArray(d.hints) ? d.hints.filter((h: any) => typeof h?.code === 'string' && typeof h?.message === 'string') : [];
  const totalCents = int(d.totalCents), vatCents = int(d.vatCents);
  const net = int(suggestion.netCents) ?? (totalCents !== null && vatCents !== null ? totalCents - vatCents : null);
  const card: ReceiptCard = {
    documentId: d.id, fileName: text(d.fileName, 160) ?? before?.fileName ?? 'Beleg', reading, extraction, status,
    documentType: TYPES.includes(d.documentType) ? d.documentType : null,
    supplierName: text(d.supplierName), documentDate: typeof d.documentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.documentDate) ? d.documentDate : null,
    totalCents, vatCents, netCents: net, vatRates: Array.isArray(suggestion.vatRates) ? suggestion.vatRates.filter((r: unknown) => typeof r === 'number' && r >= 0 && r <= 100).slice(0, 4) : [],
    category: text(d.category, 80), currency: typeof d.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'EUR', sensitive: d.sensitive === true,
    duplicate: hints.find(h => blocksApproval([h]))?.message ?? null, ignoreDuplicate: before?.ignoreDuplicate ?? false,
    phase: 'review', sending,
    readKind: TYPES.includes(suggestion.documentType) ? suggestion.documentType : before?.readKind ?? null,
    letter: parseLetter(d.letter),
  };
  if (!card.letter && before?.letterState && before.letterState !== 'reading') { card.letterState = before.letterState; if (before.letterNote) card.letterNote = before.letterNote; }
  if (before?.letterState === 'reading' && !card.letter) card.letterState = 'reading';
  if (before?.queued) card.queued = true;
  if (before?.replyDraft !== undefined && card.letter?.kind === 'reply') card.replyDraft = before.replyDraft;
  card.phase = before?.phase === 'confirmed' ? 'confirmed'
    : status && status !== 'review' ? 'closed'
    : extraction === 'pending' ? 'reading'
    : before?.phase === 'editing' ? 'editing' : 'review';
  if (card.phase === 'editing' && before?.form) card.form = before.form;
  if (card.phase === 'editing' && before?.letterForm) card.letterForm = before.letterForm;
  if (before?.decidedAt) card.decidedAt = before.decidedAt;
  return card;
}

// The upload's answer: the card, or the refusal's message.
export function parseReceiptUpload(ok: boolean, data: unknown): { card: ReceiptCard } | { error: string } {
  const d = data as { receipt?: unknown; reading?: unknown; error?: unknown } | null;
  const card = ok ? receiptCardFrom(d?.receipt, d?.reading === true) : null;
  if (card) return { card };
  return { error: typeof d?.error === 'string' && d.error.trim() ? d.error : 'Der Beleg konnte nicht abgelegt werden. Bitte erneut versuchen.' };
}

// The line on the card under its title: reading, read, or why nothing was read.
export function receiptNote(c: ReceiptCard): string {
  if (c.phase === 'confirmed') return c.queued ? 'Freigegeben und an Lexware übergeben; der Versand läuft. Den Stand siehst du unter Belege.'
    : 'Bestätigt und freigegeben. Senden an Lexware machst du unter Belege.';
  if (c.phase === 'closed') return c.status === 'rejected' ? 'Unter Belege abgelehnt.' : c.status === 'sent' ? 'Schon an Lexware gesendet.' : 'Unter Belege schon freigegeben.';
  if (c.sensitive) return 'Als sensibel erkannt: wird nicht mit KI gelesen. Bitte die Felder über „Korrigieren“ eintragen.';
  switch (c.extraction) {
    case 'pending': return 'Usta liest den Beleg …';
    case 'done': return 'So habe ich ihn gelesen. Bitte prüfen und bestätigen oder korrigieren.';
    case 'failed': return 'Der Beleg ließ sich nicht lesen. Bitte die Felder über „Korrigieren“ eintragen.';
    case 'unavailable': return 'Dieses Format liest die KI nicht. Bitte die Felder über „Korrigieren“ eintragen.';
    default: return c.reading ? 'Abgelegt. Das Auslesen ist für deinen Betrieb ausgeschaltet; bitte die Felder über „Korrigieren“ eintragen.'
      : 'Abgelegt unter Belege. Auslesen ist aus: Usta liest Belege erst, wenn die KI dafür eingeschaltet ist. Felder über „Korrigieren“.';
  }
}

const rates = (r: number[]) => r.length ? r.map(x => `${String(x).replace('.', ',')} %`).join(' + ') : null;
// The rows of the card, in this order; "–" where nothing is read yet.
export function receiptRows(c: ReceiptCard): Array<{ label: string; value: string }> {
  const amount = (cents: number | null) => cents === null ? '–' : formatCents(cents, c.currency);
  return [
    { label: 'Lieferant', value: c.supplierName ?? '–' },
    { label: 'Datum', value: c.documentDate ? formatDate(c.documentDate) : '–' },
    { label: 'Brutto', value: amount(c.totalCents) },
    { label: 'Netto', value: amount(c.netCents) },
    { label: 'Umsatzsteuer', value: c.vatCents === null ? '–' : `${amount(c.vatCents)}${rates(c.vatRates) ? ` (${rates(c.vatRates)})` : ''}` },
    { label: 'Kategorie', value: c.category ?? '–' },
    { label: 'Art', value: c.documentType ? TYPE_LABELS[c.documentType] : 'noch offen' },
  ];
}

// Why "Bestätigen" is off, or null: still reading, nothing to approve, a duplicate not ticked off, no amount.
export function confirmBlocked(c: ReceiptCard): string | null {
  if (c.phase !== 'review') return c.phase === 'reading' ? 'Usta liest noch.' : 'Erst die Felder speichern.';
  if (c.duplicate && !c.ignoreDuplicate) return 'Sieht aus wie ein Duplikat: bitte ankreuzen, dass er trotzdem gilt.';
  if (c.totalCents === null) return 'Ohne Betrag nicht bestätigen: bitte über „Korrigieren“ eintragen.';
  return null;
}

export const RECEIPT_TYPES: readonly DocumentType[] = ['invoice', 'receipt', 'credit_note', 'receipt_unspecified'];
export const receiptFormFrom = (c: ReceiptCard): ReceiptForm => ({ supplierName: c.supplierName ?? '', documentDate: c.documentDate ?? '',
  total: centsInput(c.totalCents), vat: centsInput(c.vatCents), category: c.category ?? '', documentType: c.documentType ?? 'receipt_unspecified' });

// The changed fields for update_accounting_document_v1, or the error to show.
export function receiptChanges(c: ReceiptCard, form: ReceiptForm): { fields: Record<string, string | number | null> } | { error: string } {
  const total = parseEuro(form.total), vat = parseEuro(form.vat);
  if (total === undefined) return { error: 'Bitte den Betrag als Zahl eingeben, z. B. 119,00.' };
  if (vat === undefined) return { error: 'Bitte die Umsatzsteuer als Zahl eingeben, z. B. 19,00.' };
  if (total !== null && vat !== null && vat > total) return { error: 'Die Umsatzsteuer kann nicht größer sein als der Bruttobetrag.' };
  const date = form.documentDate.trim();
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Bitte das Datum als TT.MM.JJJJ wählen.' };
  if (!(RECEIPT_TYPES as readonly string[]).includes(form.documentType)) return { error: 'Bitte die Art wählen.' };
  const t = (v: string) => v.trim() || null;
  const next: Record<string, string | number | null> = { supplierName: t(form.supplierName), documentDate: date || null, totalCents: total, vatCents: vat,
    category: t(form.category), documentType: form.documentType };
  const current: Record<string, unknown> = { supplierName: c.supplierName, documentDate: c.documentDate, totalCents: c.totalCents, vatCents: c.vatCents,
    category: c.category, documentType: c.documentType };
  return { fields: Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== (current[k] ?? null))) };
}

// What a card keeps in the chat's storage of this tab: the document's id, the file name and whether it was confirmed
// here; the fields are read again (get_accounting_document_v1) when the chat comes back.
export type StoredReceipt = { kind: 'receipt'; id: string; documentId: string; fileName: string; confirmed?: true; decidedAt?: string };
export const storedReceipt = (id: string, c: ReceiptCard): StoredReceipt => ({ kind: 'receipt', id, documentId: c.documentId, fileName: c.fileName,
  ...(c.phase === 'confirmed' ? { confirmed: true as const } : {}), ...(c.decidedAt ? { decidedAt: c.decidedAt } : {}) });
export function restoredReceipt(item: any): ReceiptCard | null {
  if (!item || typeof item.documentId !== 'string' || !UUID.test(item.documentId) || typeof item.fileName !== 'string' || !item.fileName.trim() || item.fileName.length > 160) return null;
  return { documentId: item.documentId, fileName: item.fileName, phase: item.confirmed === true ? 'confirmed' : 'reading', reading: false, extraction: 'pending', status: null,
    documentType: null, supplierName: null, documentDate: null, totalCents: null, vatCents: null, netCents: null, vatRates: [], category: null, currency: 'EUR',
    sensitive: false, duplicate: null, ignoreDuplicate: false,
    ...(typeof item.decidedAt === 'string' && item.decidedAt.length <= 40 ? { decidedAt: item.decidedAt } : {}) };
}

// How long the card waits for the receipt AI: every POLL_MS, at most POLL_TRIES reads (about two minutes).
export const RECEIPT_POLL_MS = 3000;
export const RECEIPT_POLL_TRIES = 40;

// ---------------------------------------------------------------------------------------------
// Briefe und Dokumente (Stufe 2)
// ---------------------------------------------------------------------------------------------
const LETTER_TYPES: readonly (DocumentType | null | undefined)[] = ['letter', 'document'];
const BOOKKEEPING: readonly (DocumentType | null | undefined)[] = ['invoice', 'receipt', 'credit_note'];
// A letter card: the document is a letter or document, or the reading called an open Beleg one, or Usta read it as one.
export const isLetterCard = (c: ReceiptCard) => !BOOKKEEPING.includes(c.documentType)
  && (LETTER_TYPES.includes(c.documentType) || LETTER_TYPES.includes(c.readKind) || !!c.letter || !!c.letterState);
// Usta should brief it now: a letter card the reading is done with, not briefed yet, not sensitive, still open here.
export const letterDue = (c: ReceiptCard) => isLetterCard(c) && !c.letter && !c.letterState && !c.sensitive
  && c.phase !== 'reading' && c.status !== 'rejected';
// The kind a letter is filed as when Usta did not set it: a document when the reading said so, else a letter.
export const letterTypeOf = (c: ReceiptCard): DocumentType => LETTER_TYPES.includes(c.documentType) ? c.documentType!
  : c.readKind === 'document' ? 'document' : 'letter';

// Days from today (YYYY-MM-DD) to a deadline; negative when it is past.
export const daysUntil = (deadline: string, today: string) => Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
export function deadlineText(deadline: string | null, today: string): string {
  if (!deadline) return 'keine';
  const left = daysUntil(deadline, today);
  return `${formatDate(deadline)}${left < 0 ? ' (vorbei)' : left === 0 ? ' (heute)' : left === 1 ? ' (morgen)' : ` (noch ${left} Tage)`}`;
}

export function letterTitle(c: ReceiptCard) {
  return (c.documentType ?? letterTypeOf(c)) === 'document' ? 'Dokument' : 'Brief';
}

// The badge of a letter card.
export function letterBadge(c: ReceiptCard): [string, 'agent' | 'warn' | 'ok' | 'neutral'] {
  if (c.phase === 'reading' || c.letterState === 'reading') return ['Liest …', 'agent'];
  if (c.phase === 'editing') return ['Korrigieren', 'warn'];
  if (c.letter?.status === 'answered') return ['Beantwortet', 'ok'];
  if (c.letter?.status === 'done') return ['Erledigt', 'neutral'];
  if (c.letter?.kind === 'reply') return ['Antwort nötig', 'warn'];
  if (c.phase === 'confirmed' || c.phase === 'closed') return ['Abgelegt', 'ok'];
  return ['Abzulegen', 'warn'];
}

// The line under a letter card's title: reading, briefed, or why Usta did not.
export function letterNote(c: ReceiptCard): string {
  if (c.phase === 'reading') return 'Usta liest den Brief …';
  if (c.letterState === 'reading') return 'Usta fasst den Brief zusammen …';
  if (c.sensitive) return 'Als sensibel markiert: Usta liest ihn nicht. Bitte selbst ansehen und ablegen.';
  if (c.letterNote) return c.letterNote;
  if (c.letter?.masked) return 'Im Vorführ-Modus ausgeblendet.';
  if (c.phase === 'confirmed') return c.letter?.kind === 'reply' && c.letter.status === 'open' ? 'Abgelegt unter Belege. Die Antwort ist noch offen.' : 'Abgelegt unter Belege.';
  if (c.phase === 'closed') return c.status === 'rejected' ? 'Unter Belege abgelehnt.' : 'Unter Belege schon abgelegt.';
  if (!c.letter) return 'Abgelegt unter Belege, noch nicht eingeordnet.';
  return c.letter.kind === 'reply' ? 'Das braucht eine Antwort. Prüf meinen Vorschlag; gesendet wird nur mit deinem Klick.' : 'Nur zum Ablegen. Prüf die Angaben und leg ihn ab.';
}

// The rows of a letter card.
export function letterRows(c: ReceiptCard, today: string): Array<{ label: string; value: string }> {
  return [
    { label: 'Absender', value: c.supplierName ?? '–' },
    { label: 'Datum', value: c.documentDate ? formatDate(c.documentDate) : '–' },
    { label: 'Kategorie', value: c.category ?? '–' },
    ...(c.letter ? [{ label: 'Frist', value: deadlineText(c.letter.deadline, today) }] : []),
    { label: 'Art', value: TYPE_LABELS[c.documentType && LETTER_TYPES.includes(c.documentType) ? c.documentType : letterTypeOf(c)] },
  ];
}

// The reply of a letter, as the card says it: by mail (the draft card below it), by post (text and PDF), or sent.
export function replyNote(c: ReceiptCard): string | null {
  const l = c.letter;
  if (!l || l.kind !== 'reply' || l.masked) return null;
  if (l.status === 'answered' || l.mailDraftStatus === 'sent') return 'Die Antwort ist gesendet.';
  if (l.replyChannel === 'mail') return `Antwort als E-Mail-Entwurf${l.replyTo ? ` an ${l.replyTo}` : ''}: steht als Karte darunter (bzw. unter E-Mails) und geht erst mit „Senden“ raus.`;
  return l.replyBody ? 'Antwort per Post: Text prüfen, als PDF speichern, ausdrucken, unterschreiben und abschicken.'
    : 'Usta konnte keinen sicheren Antworttext schreiben. Bitte selbst antworten.';
}

// Why "Ablegen" is off, or null.
export function fileBlocked(c: ReceiptCard): string | null {
  if (c.phase === 'reading' || c.letterState === 'reading') return 'Usta liest noch.';
  if (c.phase !== 'review') return 'Erst die Felder speichern.';
  if (c.duplicate && !c.ignoreDuplicate) return 'Sieht aus wie ein Duplikat: bitte ankreuzen, dass er trotzdem gilt.';
  return null;
}

export const letterFormFrom = (c: ReceiptCard): LetterForm => ({ supplierName: c.supplierName ?? '', documentDate: c.documentDate ?? '',
  category: c.category ?? '', deadline: c.letter?.deadline ?? '' });

// The changes of a letter's fields: those of the document (update_accounting_document_v1) and the deadline
// (set_usta_letter_v1), or the error to show.
export function letterChanges(c: ReceiptCard, form: LetterForm): { document: Record<string, string | null>; deadline?: string | null } | { error: string } {
  const date = form.documentDate.trim(), deadline = form.deadline.trim();
  if (date && !ISO_DAY.test(date)) return { error: 'Bitte das Datum als TT.MM.JJJJ wählen.' };
  if (deadline && !ISO_DAY.test(deadline)) return { error: 'Bitte die Frist als TT.MM.JJJJ wählen.' };
  if (form.category.trim().length > 60) return { error: 'Die Kategorie ist zu lang (höchstens 60 Zeichen).' };
  const t = (v: string) => v.trim() || null;
  const next: Record<string, string | null> = { supplierName: t(form.supplierName), documentDate: date || null, category: t(form.category) };
  const current: Record<string, string | null> = { supplierName: c.supplierName, documentDate: c.documentDate, category: c.category };
  const document = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== (current[k] ?? null)));
  return c.letter && (deadline || null) !== c.letter.deadline ? { document, deadline: deadline || null } : { document };
}

// "Freigeben und an Lexware senden" on a receipt card: Lexware is set up and the kind is one that is sent.
export const canSendReceipt = (c: ReceiptCard) => !!c.sending && BOOKKEEPING.includes(c.documentType);
