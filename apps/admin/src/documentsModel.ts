// Belege in the admin (docs/BELEGE.md): the pure part of the page, i.e. what documents, their status, hints and
// settings mean on screen. Labels, tones, amounts, the changes of the edit form, the overview entry and the German
// messages of the RPCs' refusals. No browser, no network.
import type { StatusTone } from './ui/StatusBadge';

export type DocumentStatus = 'review' | 'approved' | 'sent' | 'rejected';
export type Hint = { code: string; severity: 'danger' | 'warn' | 'info'; message: string };
export type Suggestion = {
  supplierName?: string; invoiceNumber?: string; documentDate?: string; currency?: string; totalCents?: number; netCents?: number; vatCents?: number;
  vatRates?: number[]; category?: string; documentType?: DocumentType; confidence?: number; provider?: string; model?: string; extractedAt?: string;
};
// invoice, receipt, credit_note: bookkeeping documents, sent to Lexware after approval; letter, document: filed only.
// receipt_unspecified: a Beleg whose kind is still open (an upload or scan marked Beleg); read by the AI, which refines it,
// but not sent until the AI or a person sets the kind.
export type DocumentType = 'invoice' | 'receipt' | 'credit_note' | 'receipt_unspecified' | 'letter' | 'document';
export interface AccountingDocument {
  // hellocash: a Z-Bericht built from a HelloCash daily closing, approved and sent on its own (docs/BELEGE.md "Z-Berichte aus HelloCash").
  id: string; source: 'upload' | 'email' | 'hellocash'; status: DocumentStatus; sendState: 'queued' | 'failed' | null; sendError: string | null;
  fileName: string; mimeType: string; sizeBytes: number; path: string;
  supplierName: string | null; invoiceNumber: string | null; documentDate: string | null; totalCents: number | null; vatCents: number | null;
  currency: string; category: string | null; documentType: DocumentType | null; note: string | null;
  // A sensitive letter (health, religion, union, criminal matters): never read by the AI.
  sensitive: boolean;
  extraction: Suggestion | null; extractionStatus: 'none' | 'pending' | 'done' | 'failed' | 'unavailable';
  // The recognized text (docs/BELEGE.md "Text erkennen"): pages separated by a form feed; only in the detail. textPages:
  // the pages of the document; a text with fewer pages covers only the first of them.
  textStatus: TextStatus; textSource: 'device_ocr' | 'pdf_text' | 'ai' | null; textPages: number | null; textAt: string | null; text?: string | null;
  emailFrom: string | null; emailSubject: string | null; receivedAt: string | null; createdAt: string; updatedAt: string; editedAt: string | null;
  // The e-mail the document came with (inbound mail or an uploaded Outlook file); the detail carries it, without its text.
  mailId: string | null; mail?: DocumentMail | null;
  // Usta's reading of a letter photographed in the chat (docs/USTA_BELEGE.md "Briefe und Dokumente"), or null.
  letter?: unknown;
  createdBy: string | null; reviewedAt: string | null; reviewedBy: string | null; rejectReason: string | null; approvedAt: string | null;
  sentAt: string | null; sentTo: string | null; sendNo: number; sentNo: number; hints: Hint[];
  duplicates?: Array<{ id: string; reason: 'same_file' | 'same_number' | 'same_amount'; status: DocumentStatus; fileName: string; supplierName: string | null;
    documentDate: string | null; totalCents: number | null; createdAt: string }>;
  history?: Array<{ at: string; kind: 'action' | 'job'; action: string; source?: string; actor?: string | null; outcome?: string; message?: string | null }>;
}
export type TextStatus = 'none' | 'pending' | 'waiting_ai' | 'done' | 'failed';
export type DocumentCounts = Record<DocumentStatus | 'queued' | 'failed' | 'all', number> & { mails?: number };
// An e-mail (docs/BELEGE.md "E-Mails"): the mail itself, kept with its text, and the documents that came with it. It is
// only filed: never sent, never read by the AI, no booking. A sensitive mail keeps no text.
export interface MailAttachmentRef {
  id: string; fileName: string; mimeType: string; status: DocumentStatus; sendState: 'queued' | 'failed' | null; documentType: DocumentType | null;
  supplierName: string | null; sensitive: boolean;
}
export interface DocumentMail {
  id: string; source: 'upload' | 'email'; subject: string | null; fromAddress: string | null; fromName: string | null; sentAt: string | null;
  sensitive: boolean; hasText: boolean; createdAt: string; updatedAt: string; createdBy: string | null; attachments: MailAttachmentRef[];
  // Detail only.
  text?: string | null; messageId?: string; history?: AccountingDocument['history'];
}
export interface DocumentSettings {
  receiptEmail: string | null; sendingEnabled: boolean; aiExtraction: boolean;
  inbound: { localPart: string; enabled: boolean; senders: string[] } | null; canEdit: boolean;
  inboundAddress: string | null;
  // The sender of the mails to Lexware, to release there under Einstellungen → Belegempfang.
  senderAddress: string | null;
  platform: { mailConfigured: boolean; aiConfigured: boolean; inboundDomain: string | null; categories: string[];
    // Whether the private storage for the originals exists (false: the platform's database update is missing).
    storageReady?: boolean | null;
    // The AI service that reads receipts (today Claude through the Anthropic API), its model and where it processes
    // them; null while AI is not set up (DOCUMENT_AI_PROVIDER off).
    ai: { provider: string; service: string; model: string; location: string } | null };
  // Z-Berichte aus HelloCash (missing until the platform's database update is applied).
  zReports?: ZReportSettings;
}
// Z-Berichte aus HelloCash: every morning each new daily closing becomes a Beleg and goes to Lexware. available: HelloCash
// is connected; the last run (Berlin day, end, error); the newest stored one; unsent:
// stored while no Lexware address was set, waiting for "An Lexware senden".
export interface ZReportSettings {
  available: boolean; runDate: string | null; checkedAt: string | null; errorCode: string | null; error: string | null;
  last: { number: number; closedAt: string; documentId: string; status: DocumentStatus; sendState: 'queued' | 'failed' | null; totalCents: number | null } | null;
  unsent: number;
}

// What the Belege settings and page say about the Z-Berichte: null when there is nothing to say (HelloCash not
// connected, or the database update is missing).
export function zReportState(settings: Pick<DocumentSettings, 'zReports' | 'sendingEnabled'> | null): { tone: 'ok' | 'info' | 'warn' | 'danger'; text: string } | null {
  const z = settings?.zReports;
  if (!z || !z.available) return null;
  if (z.error) return { tone: 'danger', text: `Letzter Abruf${z.checkedAt ? ` am ${formatDateTime(z.checkedAt)}` : ''} fehlgeschlagen: ${z.error}` };
  if (!settings!.sendingEnabled) {
    return { tone: 'warn', text: z.unsent
      ? `${z.unsent === 1 ? 'Ein Z-Bericht ist' : `${z.unsent} Z-Berichte sind`} abgelegt, aber nicht gesendet: Es ist keine Lexware-Adresse eingetragen. Nach dem Eintragen am Beleg „An Lexware senden“ wählen.`
      : 'Z-Berichte werden abgelegt, aber nicht gesendet, solange keine Lexware-Adresse eingetragen ist.' };
  }
  if (z.last) return { tone: 'ok', text: `Zuletzt: Z-Bericht Nr. ${z.last.number} vom ${formatDate(z.last.closedAt)}${z.last.totalCents !== null ? `, ${formatCents(z.last.totalCents)}` : ''}${z.last.status === 'sent' ? ', an Lexware gesendet' : z.last.sendState === 'queued' ? ', wird gesendet' : z.last.sendState === 'failed' ? ', Senden fehlgeschlagen' : ''}.` };
  return { tone: 'info', text: 'Der erste Z-Bericht kommt am nächsten Morgen nach dem Tagesabschluss in HelloCash.' };
}

export const STATUS_LABELS: Record<DocumentStatus, string> = { review: 'Zu prüfen', approved: 'Freigegeben', sent: 'Gesendet', rejected: 'Abgelehnt' };
const STATUS_TONES: Record<DocumentStatus, StatusTone> = { review: 'warn', approved: 'confirmed', sent: 'ok', rejected: 'neutral' };
export const TYPE_LABELS: Record<DocumentType, string> = { invoice: 'Rechnung', receipt: 'Kassenbon / Quittung', credit_note: 'Gutschrift',
  receipt_unspecified: 'Beleg (Art offen)', letter: 'Brief', document: 'Sonstiges Dokument' };
export const SENDABLE_TYPES: readonly DocumentType[] = ['invoice', 'receipt', 'credit_note'];
export const isSendable = (type: DocumentType | null | undefined) => Boolean(type && SENDABLE_TYPES.includes(type));
// The AI reads a Beleg (a bookkeeping kind or one whose kind is open), never a letter, another document or one without a kind.
export const aiReads = (type: DocumentType | null | undefined) => isSendable(type) || type === 'receipt_unspecified';
// The kind still has to be chosen before the document can go to Lexware.
export const typeOpen = (type: DocumentType | null | undefined) => !type || type === 'receipt_unspecified';
// What an upload or scan is (docs/BELEGE.md "KI-Auslesen"): a Beleg (stored as a receipt, read by the AI when it is on)
// or a Brief (filed, never read by the AI). Asked at every upload and scan; Beleg is the default.
export type UploadKind = 'receipt_unspecified' | 'letter';
export const UPLOAD_KINDS: ReadonlyArray<{ value: UploadKind; label: string }> = [{ value: 'receipt_unspecified', label: 'Beleg' }, { value: 'letter', label: 'Brief' }];
// A letter or other document is "abgelegt" once approved; it is never sent.
export const isFiledOnly = (type: DocumentType | null | undefined) => type === 'letter' || type === 'document';

// 'mails' lists the e-mails instead of the documents.
export type Filter = DocumentStatus | 'all' | 'mails';
export const FILTERS: readonly Filter[] = ['review', 'approved', 'sent', 'rejected', 'all', 'mails'];
// The filter choices with their counts as badges (v2); "Zu prüfen" is highlighted while something waits.
export function filterOptions(counts: DocumentCounts | null) {
  return FILTERS.map(f => ({ value: f, label: f === 'all' ? 'Alle' : f === 'mails' ? 'E-Mails' : STATUS_LABELS[f], count: counts ? counts[f] : undefined,
    alert: f === 'review' && !!counts?.review }));
}

// The badge of a document: its status, or the state of its send when one is open or stopped.
export function statusBadge(d: Pick<AccountingDocument, 'status' | 'sendState'> & { documentType?: DocumentType | null }): { label: string; tone: StatusTone } {
  if (d.sendState === 'failed') return { label: 'Senden fehlgeschlagen', tone: 'danger' };
  if (d.sendState === 'queued') return { label: d.status === 'sent' ? 'Wird erneut gesendet' : 'Wird gesendet', tone: 'preparing' };
  if (d.status === 'approved' && isFiledOnly(d.documentType)) return { label: 'Abgelegt', tone: 'ok' };
  return { label: STATUS_LABELS[d.status], tone: STATUS_TONES[d.status] };
}

export function formatCents(cents: number | null | undefined, currency = 'EUR') {
  if (cents === null || cents === undefined) return '–';
  try { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
}
// "119,00", "119", "1.234,5", "-12,30", "119.00" -> cents; '' -> null; anything else -> undefined (invalid).
export function parseEuro(input: string): number | null | undefined {
  const value = input.trim().replace(/\s|€/g, '');
  if (!value) return null;
  let normalized: string;
  if (/^-?\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(value)) normalized = value.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d+(,\d{1,2})?$/.test(value)) normalized = value.replace(',', '.');
  else if (/^-?\d+\.\d{1,2}$/.test(value)) normalized = value;
  else return undefined;
  const cents = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(cents) && Math.abs(cents) < 1e11 ? cents : undefined;
}
export const centsInput = (cents: number | null | undefined) => cents === null || cents === undefined ? '' : (cents / 100).toFixed(2).replace('.', ',');
export function formatDate(iso: string | null | undefined) {
  if (!iso) return '–';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' }).format(date);
}
export function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '–';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
export const formatSize = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

// The list line: supplier (or file name) as title, then date, amount, source.
export function rowTitle(d: AccountingDocument) { return d.supplierName ?? d.fileName; }
export function rowMeta(d: AccountingDocument) {
  return [d.documentType && TYPE_LABELS[d.documentType], d.documentDate ? formatDate(d.documentDate) : formatDateTime(d.createdAt), d.totalCents !== null && formatCents(d.totalCents, d.currency),
    d.source === 'email' ? 'per E-Mail' : d.source === 'hellocash' ? 'aus HelloCash' : d.mailId ? 'aus Outlook-E-Mail' : 'hochgeladen', d.invoiceNumber && `Nr. ${d.invoiceNumber}`, d.sensitive && 'sensibel'].filter(Boolean).join(' · ');
}

// An e-mail in the list and its detail.
export const mailTitle = (m: Pick<DocumentMail, 'subject'>) => m.subject ?? '(ohne Betreff)';
export const mailSender = (m: Pick<DocumentMail, 'fromName' | 'fromAddress'>) =>
  m.fromName && m.fromAddress ? `${m.fromName} <${m.fromAddress}>` : m.fromName ?? m.fromAddress ?? 'Absender unbekannt';
export const attachmentCount = (n: number) => n === 0 ? 'kein Beleg im Anhang' : n === 1 ? '1 Beleg im Anhang' : `${n} Belege im Anhang`;
export function mailMeta(m: DocumentMail) {
  return [m.fromName ?? m.fromAddress, formatDateTime(m.sentAt ?? m.createdAt), attachmentCount(m.attachments.length),
    m.source === 'upload' ? 'Outlook-Datei hochgeladen' : 'per E-Mail', m.sensitive && 'sensibel'].filter(Boolean).join(' · ');
}
// Why the detail shows no text, or null when it does.
export function mailTextNote(m: Pick<DocumentMail, 'sensitive' | 'hasText'>): string | null {
  if (m.sensitive) return 'Sensibel: Der Text dieser E-Mail wird nicht gespeichert.';
  if (!m.hasText) return 'Diese E-Mail hat keinen lesbaren Text.';
  return null;
}
// The answer of an upload that was an Outlook file (.msg) instead of a single document.
export type MailUpload = { mail: DocumentMail | null; documents: AccountingDocument[]; skipped: number; warning?: string };
export const isMailUpload = (result: AccountingDocument | MailUpload): result is MailUpload => Array.isArray((result as MailUpload).documents);
// What an uploaded Outlook file became.
export function mailUploadMessage(result: { documents: readonly unknown[]; skipped: number; warning?: string }) {
  const n = result.documents.length;
  return [n ? `E-Mail gespeichert, ${n === 1 ? 'ihr Anhang ist ein Beleg' : `${n} Anhänge sind Belege`} „Zu prüfen“.` : 'E-Mail gespeichert. Sie hat keinen Beleg im Anhang.',
    result.skipped ? `${result.skipped === 1 ? 'Ein weiterer Anhang ist' : `${result.skipped} weitere Anhänge sind`} kein Beleg (nur PDF, Foto oder E-Rechnung).` : null,
    result.warning ?? null].filter(Boolean).join(' ');
}
export const severest = (hints: readonly Hint[]) => hints.find(h => h.severity === 'danger') ?? hints.find(h => h.severity === 'warn') ?? null;
export const blocksApproval = (hints: readonly Hint[]) => hints.some(h => h.code === 'duplicate_file' || h.code === 'duplicate_invoice');
export const hintTone = (severity: Hint['severity']) => severity === 'danger' ? 'danger' as const : severity === 'warn' ? 'warn' as const : 'info' as const;

// The edit form, as strings; changes() turns it into the fields of update_accounting_document_v1, or an error.
export type FormState = { supplierName: string; invoiceNumber: string; documentDate: string; total: string; vat: string; currency: string; category: string;
  documentType: string; note: string; sensitive: boolean };
export function formFrom(d: AccountingDocument): FormState {
  return { supplierName: d.supplierName ?? '', invoiceNumber: d.invoiceNumber ?? '', documentDate: d.documentDate ?? '', total: centsInput(d.totalCents),
    vat: centsInput(d.vatCents), currency: d.currency, category: d.category ?? '', documentType: d.documentType ?? '', note: d.note ?? '', sensitive: d.sensitive };
}
export function changes(d: AccountingDocument, form: FormState): { fields: Record<string, string | number | boolean | null> } | { error: string } {
  const total = parseEuro(form.total), vat = parseEuro(form.vat);
  if (total === undefined) return { error: 'Bitte den Betrag als Zahl eingeben, z. B. 119,00.' };
  if (vat === undefined) return { error: 'Bitte die Umsatzsteuer als Zahl eingeben, z. B. 19,00.' };
  if (!/^[A-Z]{3}$/.test(form.currency.trim().toUpperCase())) return { error: 'Bitte die Währung als Kürzel eingeben, z. B. EUR.' };
  const text = (v: string) => v.trim() || null;
  const next: Record<string, string | number | boolean | null> = {
    supplierName: text(form.supplierName), invoiceNumber: text(form.invoiceNumber), documentDate: text(form.documentDate), totalCents: total, vatCents: vat,
    currency: form.currency.trim().toUpperCase(), category: text(form.category), documentType: text(form.documentType), note: text(form.note),
    sensitive: form.sensitive,
  };
  const current: Record<string, unknown> = { supplierName: d.supplierName, invoiceNumber: d.invoiceNumber, documentDate: d.documentDate, totalCents: d.totalCents,
    vatCents: d.vatCents, currency: d.currency, category: d.category, documentType: d.documentType, note: d.note, sensitive: d.sensitive };
  return { fields: Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== (current[k] ?? null))) };
}

// Whether a field still shows the AI's (or e-invoice's) suggestion, so the form can mark it "Vorschlag".
export function isSuggested(d: AccountingDocument, field: keyof Suggestion & keyof AccountingDocument) {
  const value = d.extraction?.[field];
  return d.status === 'review' && value !== undefined && value !== null && d[field] === value;
}
// How far the platform's AI is for this tenant: reading ('on'), set up but switched off in the tenant's settings, or not
// set up on the platform (DOCUMENT_AI_PROVIDER off).
export type AiState = 'on' | 'tenant_off' | 'not_configured';
export const aiState = (settings: Pick<DocumentSettings, 'aiExtraction' | 'platform'> | null): AiState =>
  !settings?.platform.aiConfigured ? 'not_configured' : settings.aiExtraction ? 'on' : 'tenant_off';

// Nobody types the fields of a document (docs/BELEGE.md "Felder ohne Tippen"): the AI fills them in. True while it is
// reading them or will read them once it is set up or switched on: a Beleg still to be checked, not sensitive, not an e-invoice, whose fields were never read and nobody has edited. A letter is never read,
// a document without a kind only once someone has classified it as a receipt.
export const fieldsFromAi = (d: Pick<AccountingDocument, 'status' | 'sensitive' | 'mimeType' | 'extractionStatus' | 'editedAt' | 'documentType'>) =>
  d.status === 'review' && !d.sensitive && d.mimeType !== 'application/xml' && aiReads(d.documentType)
  && (d.extractionStatus === 'pending' || (d.extractionStatus === 'none' && !d.editedAt));
// Whether the AI is actually about to fill in the fields: it reads them now, or it is on for the tenant and will.
export const aiFillsFields = (d: Pick<AccountingDocument, 'status' | 'sensitive' | 'mimeType' | 'extractionStatus' | 'editedAt' | 'documentType'>, ai: AiState) =>
  fieldsFromAi(d) && (ai === 'on' || d.extractionStatus === 'pending');
// The hints shown with a document: while the AI will fill in the fields, no "still empty" prompt; the kind is asked for
// unless the AI is actually about to read it (without the AI it decides whether the document can go to Lexware).
export const visibleHints = (d: AccountingDocument, ai: AiState) => fieldsFromAi(d)
  ? d.hints.filter(h => h.code !== 'missing_fields' && (h.code !== 'type_missing' || !aiFillsFields(d, ai))) : d.hints;
// The kinds offered with one click next to the approve buttons when a document still has none and the AI will not
// choose it: picking one makes "Freigeben und senden" available without the form.
export const QUICK_TYPES: readonly DocumentType[] = ['invoice', 'receipt', 'credit_note'];
export const asksForType = (d: AccountingDocument, ai: AiState, sendingEnabled: boolean) =>
  d.status === 'review' && typeOpen(d.documentType) && sendingEnabled && !aiFillsFields(d, ai);

// "Vom Agenten erkannt · Sicherheit n %" (UX v2): the confidence the AI gave its read-out of this document (0–1, from
// the extraction), shown while the fields are its suggestion: still to be checked and at least one field as read out.
// None for an e-invoice (its fields come from the XML), a read-out without a confidence, or a document whose fields were
// all filled by hand.
const READ_FIELDS = ['supplierName', 'invoiceNumber', 'documentDate', 'totalCents', 'vatCents', 'category', 'documentType'] as const;
export function agentRecognition(d: AccountingDocument): number | null {
  const confidence = d.extraction?.confidence;
  if (d.extractionStatus !== 'done' || d.mimeType === 'application/xml' || typeof confidence !== 'number' || !Number.isFinite(confidence)) return null;
  if (!READ_FIELDS.some(field => isSuggested(d, field))) return null;
  return Math.round(Math.min(1, Math.max(0, confidence)) * 100);
}

export function extractionNote(d: AccountingDocument, ai: AiState): string | null {
  if (d.mimeType === 'application/xml' && d.extractionStatus === 'done') return 'Felder aus der E-Rechnung übernommen. Bitte prüfen.';
  if (d.sensitive && d.extractionStatus !== 'done') return 'Sensibel: wird nicht mit KI ausgelesen. Bitte die Felder von Hand ausfüllen.';
  switch (d.extractionStatus) {
    case 'pending': return 'Die KI liest die Felder gerade aus … Nichts eintragen; danach nur prüfen.';
    case 'done': return 'Vorschläge der KI eingetragen. Bitte jedes Feld prüfen; erst die Freigabe sendet den Beleg.';
    case 'failed': return 'Die KI konnte den Beleg nicht auslesen. Bitte die Felder von Hand ausfüllen.';
    case 'unavailable': return 'Kein KI-Auslesen für diesen Beleg (zu groß oder ein Format, das die KI nicht liest). Bitte die Felder von Hand ausfüllen.';
    default:
      if (!fieldsFromAi(d)) return null;
      return ai === 'not_configured' ? 'Felder werden automatisch ausgelesen, sobald die KI eingerichtet ist. Bis dahin muss nichts eingetragen werden.'
        : ai === 'tenant_off' ? 'Felder werden automatisch ausgelesen, sobald das KI-Auslesen in den Einstellungen eingeschaltet ist. Bis dahin muss nichts eingetragen werden.'
        : 'Felder werden gleich automatisch ausgelesen.';
  }
}

// The confirmation after an upload or scan, per file: saved; the fields come from the AI (now or once it is there), from
// an e-invoice itself, or (a letter or sensitive letter, never read by the AI) are filled in when it is checked.
export function savedMessage(saved: ReadonlyArray<Pick<AccountingDocument, 'sensitive' | 'mimeType' | 'extractionStatus' | 'documentType'>>, ai: AiState, { scan = false } = {}) {
  const count = saved.length;
  const einvoices = saved.filter(d => d.mimeType === 'application/xml');
  const sensitive = saved.filter(d => d.mimeType !== 'application/xml' && d.sensitive).length;
  const letters = saved.filter(d => d.mimeType !== 'application/xml' && !d.sensitive && !aiReads(d.documentType)).length;
  const read = count - einvoices.length - sensitive - letters;
  const mixed = [read, einvoices.length, sensitive, letters].filter(Boolean).length > 1;
  const of = (n: number, one: string, many: string) => mixed ? `${n} ${n === 1 ? one : many}: ` : '';
  const unread = einvoices.filter(d => d.extractionStatus !== 'done').length;
  const parts = [
    read && of(read, 'Beleg', 'Belege') + (ai === 'on' ? 'Die KI liest die Felder aus; beim Freigeben nur prüfen.'
      : ai === 'tenant_off' ? 'Die Felder werden automatisch ausgelesen, sobald das KI-Auslesen in den Einstellungen eingeschaltet ist.'
      : 'Felder werden automatisch ausgelesen, sobald die KI eingerichtet ist.'),
    einvoices.length && (mixed ? of(einvoices.length, 'E-Rechnung', 'E-Rechnungen') : 'E-Rechnung: ') + (unread === 0 ? 'Felder aus der Datei übernommen (ohne KI); beim Freigeben nur prüfen.'
      : unread === einvoices.length ? 'nicht lesbar; die Felder beim Prüfen eintragen.' : `Felder übernommen, ${unread} nicht lesbar; dort die Felder beim Prüfen eintragen.`),
    sensitive && (mixed ? `${sensitive} sensibel: ` : 'Sensibel: ') + 'ohne KI und ohne Texterkennung; die Felder beim Prüfen eintragen.',
    letters && (mixed ? `${letters} ${letters === 1 ? 'Brief' : 'Briefe'}: ` : 'Brief: ') + 'nie mit KI ausgelesen; der Text wird auf diesem Gerät erkannt.',
  ].filter(Boolean);
  return [scan ? 'Scan gespeichert.' : count === 1 ? 'Beleg gespeichert.' : `${count} Belege gespeichert.`, ...parts].join(' ');
}

// The text of a document, in words: what is there, what is running, what it waits for. device: recognition is running on
// this device right now (progress "Seite 2 von 3").
export function textNote(d: Pick<AccountingDocument, 'textStatus' | 'textSource' | 'textPages' | 'sensitive' | 'mimeType' | 'text' | 'documentType'>,
  settings: Pick<DocumentSettings, 'aiExtraction' | 'platform'> | null, device?: { progress?: string | null; failed?: boolean } | null): { tone: 'ok' | 'info' | 'warn'; text: string } | null {
  if (d.sensitive) return { tone: 'info', text: 'Sensibel: Es wird kein Text erkannt und nichts mit KI ausgelesen.' };
  if (d.mimeType === 'application/xml') return null;
  if (device && !device.failed && d.textStatus !== 'done') return { tone: 'info', text: `Text wird auf diesem Gerät erkannt …${device.progress ? ` (${device.progress})` : ''}` };
  const source = d.textSource === 'ai' ? 'von der KI ausgelesen' : d.textSource === 'pdf_text' ? 'aus der PDF übernommen' : 'auf dem Gerät erkannt';
  switch (d.textStatus) {
    case 'done': {
      if ('text' in d && !d.text) return { tone: 'info', text: 'Auf diesem Beleg wurde kein Text gefunden.' };
      const read = d.text ? d.text.split('\f').length : 0;
      if (d.textPages && read && read < d.textPages) return { tone: 'warn', text: `Text ${source}: Seiten 1-${read} von ${d.textPages}.` };
      return { tone: 'ok', text: `Text ${source}${d.textPages && d.textPages > 1 ? ` · ${d.textPages} Seiten` : ''}.` };
    }
    case 'pending': return { tone: 'info', text: 'Die KI liest den Text gerade aus …' };
    case 'failed': return { tone: 'warn', text: 'Der Text konnte nicht erkannt werden.' };
    case 'waiting_ai':
      if (!aiReads(d.documentType)) return { tone: 'info', text: (device?.failed ? 'Der Text konnte auf diesem Gerät nicht erkannt werden. ' : '')
        + (d.documentType ? 'Briefe und Dokumente liest die KI nie; der Text wird nur auf dem Gerät erkannt.'
          : 'Der Text wird auf dem Gerät erkannt; mit KI erst, wenn das Dokument als Beleg eingeordnet ist.') };
      return { tone: 'info', text: device?.failed ? 'Der Text konnte auf diesem Gerät nicht erkannt werden. Er wird ausgelesen, sobald KI eingerichtet ist.'
      : settings?.platform.aiConfigured && !settings.aiExtraction ? 'Text wird ausgelesen, sobald das KI-Auslesen eingeschaltet ist.' : 'Text wird ausgelesen, sobald KI eingerichtet ist.' };
    default: return null;
  }
}
// Whether this device may recognize the text now (not sensitive, a PDF or photo, nothing better there or on its way).
export const canRecognizeHere = (d: Pick<AccountingDocument, 'textStatus' | 'sensitive' | 'mimeType'>) =>
  !d.sensitive && d.mimeType !== 'application/xml' && (d.textStatus === 'waiting_ai' || d.textStatus === 'failed');

// What a human may do with a document now (the RPCs enforce the same rules).
// Sending is offered only for bookkeeping documents (invoice, receipt, credit note); letters and documents are filed.
export function actionsFor(d: AccountingDocument, sendingEnabled: boolean) {
  const sendable = isSendable(d.documentType);
  return {
    edit: d.status === 'review',
    approve: d.status === 'review',
    approveAndSend: d.status === 'review' && sendingEnabled && sendable,
    reject: d.status === 'review',
    reopen: (d.status === 'approved' || d.status === 'rejected') && d.sendState !== 'queued',
    send: d.status === 'approved' && d.sendState !== 'queued' && sendingEnabled && sendable,
    resend: d.status === 'sent' && d.sendState !== 'queued' && sendingEnabled && sendable,
    readAgain: d.status === 'review' && d.mimeType !== 'application/xml' && d.extractionStatus !== 'pending' && !d.sensitive && aiReads(d.documentType),
  };
}

export const HISTORY_LABELS: Record<string, string> = {
  'document.uploaded': 'Hochgeladen', 'document.received': 'Per E-Mail eingegangen', 'document.updated': 'Felder geändert', 'document.approved': 'Freigegeben',
  'document.rejected': 'Abgelehnt', 'document.reopened': 'Wieder zu prüfen', 'document.send_requested': 'Senden angefordert',
  'document.resend_requested': 'Erneutes Senden angefordert', 'document.extraction_requested': 'Erneut auslesen angefordert', 'document.send_stopped': 'Senden gestoppt',
  'document.mail': 'Mail an Lexware', 'document.extract': 'KI-Auslesen', 'document.text_recognized': 'Text erkannt',
  'mail.received': 'Per E-Mail eingegangen', 'mail.uploaded': 'Als Outlook-Datei hochgeladen', 'mail.sensitive': 'Als sensibel markiert, Text gelöscht',
};
const OUTCOME_LABELS: Record<string, string> = { succeeded: 'erfolgreich', skipped: 'übersprungen', retry: 'wird wiederholt', deferred: 'wartet', failed: 'fehlgeschlagen',
  cancelled: 'abgebrochen', held: 'wartet auf Entscheidung', info: '' };
export function historyLine(e: NonNullable<AccountingDocument['history']>[number]) {
  const what = HISTORY_LABELS[e.action] ?? e.action;
  if (e.kind === 'job') return [what, OUTCOME_LABELS[e.outcome ?? ''] ?? e.outcome, e.message].filter(Boolean).join(' · ');
  return [what, e.actor].filter(Boolean).join(' · ');
}

// The overview's "Jetzt zu tun" entry: documents to check and sends that stopped. Null when nothing waits.
export function documentsTodo(attention: { review: number; failed: number } | null | undefined) {
  if (!attention || (!attention.review && !attention.failed)) return null;
  const parts = [attention.review && `${attention.review} ${attention.review === 1 ? 'Beleg' : 'Belege'} zu prüfen`,
    attention.failed && `${attention.failed} ${attention.failed === 1 ? 'Beleg' : 'Belege'} nicht gesendet`].filter(Boolean) as string[];
  return { title: attention.failed ? 'Belege prüfen und senden' : 'Belege prüfen', detail: parts.join(' · ') };
}

// The integration card "Lexware Office": sending is on once the receipt address is there.
export const lexwareCardStatus = (settings: Pick<DocumentSettings, 'sendingEnabled'> | null) => settings?.sendingEnabled ? 'Verbunden' : 'Nicht verbunden';

// The RPCs' and the Worker's refusals (hint or code) in German.
const REFUSALS: Record<string, string> = {
  document_not_found: 'Diesen Beleg gibt es nicht (mehr). Bitte die Seite neu laden.',
  invalid_status: 'Der Beleg hat inzwischen einen anderen Status. Bitte die Seite neu laden.',
  target_missing: 'Senden ist ausgeschaltet: Bitte zuerst die Belegempfang-Adresse von Lexware Office in den Einstellungen hinterlegen.',
  send_pending: 'Dieser Beleg wird gerade gesendet.',
  already_sent: 'Dieser Beleg wurde schon gesendet. Erneut senden geht nur ausdrücklich über „Erneut senden“.',
  duplicate: 'Dieser Beleg sieht aus wie ein Duplikat. Bitte prüfen und die Freigabe ausdrücklich bestätigen.',
  not_sendable: 'Nur Rechnungen, Kassenbons und Gutschriften gehen an Lexware. Bitte zuerst die Art wählen; Briefe und Dokumente werden nur abgelegt.',
  ai_disabled: 'KI-Auslesen ist ausgeschaltet. Bitte in den Einstellungen einschalten.',
  sensitive: 'Dieser Beleg ist als sensibel markiert und wird nicht mit KI ausgelesen. Bitte zuerst die Markierung aufheben.',
  not_receipt: 'Nur Rechnungen, Kassenbons und Gutschriften werden mit KI ausgelesen. Bitte zuerst die Art wählen; Briefe nie.',
  invalid_fields: 'Ein Feld ist ungültig. Bitte die Eingaben prüfen.',
  invalid_email: 'Bitte eine gültige E-Mail-Adresse eingeben.',
  invalid_senders: 'Absender bitte als name@firma.de oder @firma.de eingeben (höchstens 20).',
  senders_required: 'Bitte zuerst mindestens einen erlaubten Absender eintragen.',
  invalid_settings: 'Diese Einstellung ist ungültig.',
  mail_not_found: 'Diese E-Mail gibt es nicht (mehr). Bitte die Seite neu laden.',
};
export function documentErrorMessage(error: { code?: string; hint?: string; message?: string } | null | undefined, fallback = 'Das hat nicht geklappt. Bitte erneut versuchen.') {
  if (!error) return fallback;
  if (error.hint && REFUSALS[error.hint]) return REFUSALS[error.hint];
  if (error.code === '42501') return 'Dafür fehlt die Berechtigung (nur Inhaber und Admins eines aktiven Betriebs).';
  // PostgREST does not know the RPC: the platform's database update for Belege is missing.
  if (error.code === 'PGRST202' || error.code === '42883') return 'Belege sind auf dem Server noch nicht eingerichtet (Datenbank-Update der Plattform fehlt).';
  return fallback;
}

// Allowed senders typed one per line or separated by commas.
export const parseSenders = (text: string) => [...new Set(text.split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean))];
