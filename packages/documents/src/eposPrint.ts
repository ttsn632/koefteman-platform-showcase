// Text receipts for Epson network printers (docs/EPSON_NETZDRUCK.md): ePOS-Print XML, printed by the printer's own fonts
// instead of a raster image, so the paper width only changes the number of columns (80 mm: 48, 58 mm: 30, font A). The
// Server Direct Print envelope (PrintRequestInfo) wraps one job per request; the printer's SetResponse
// (PrintResponseInfo) is read back by parseSdpResponse. Characters: the printer converts UTF-8 text with lang="en"
// (code page PC437: German umlauts and ß, no euro or multiplication sign), so amounts are "2,50 EUR" and quantities "2x …". No external assets.
import type { ReceiptPrintCompany, ReceiptPrintInvoice } from './receiptPrint';

export const EPOS_NAMESPACE = 'http://www.epson-pos.com/schemas/2011/03/epos-print';

/** Characters per line in font A. */
export function eposColumns(paperWidthMm: number): number {
  return paperWidthMm === 58 ? 30 : 48;
}

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// One printable line: no control characters, narrow and non-breaking spaces become plain spaces, the euro sign the
// code page lacks becomes "EUR" (e.g. the amount on the Fahrer-Bon).
function clean(value: string): string {
  return value.replace(/×/g, 'x').replace(/€/g, 'EUR').replace(/[   ]/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+$/g, '');
}

/** Breaks text into lines of at most width characters, at spaces where possible. */
export function wrapText(value: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of clean(value).split(/\s*\n\s*/)) {
    let line = '';
    for (let word of paragraph.split(/ +/).filter(Boolean)) {
      while (word.length > width) {
        if (line) { lines.push(line); line = ''; }
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!word) continue;
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else { lines.push(line); line = word; }
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [''];
}

/** Text on the left, an amount right-aligned on the first line; the text wraps in front of the amount. */
export function columnRow(left: string, right: string, width: number): string[] {
  const amount = clean(right);
  const lines = wrapText(left, Math.max(8, width - amount.length - 1));
  const first = lines[0]!;
  return [first + ' '.repeat(Math.max(1, width - first.length - amount.length)) + amount, ...lines.slice(1)];
}

type Style = { em?: boolean; dw?: boolean; dh?: boolean; reverse?: boolean };
type Align = 'left' | 'center' | 'right';

// Builds the body of one <epos-print> document. Every style is set explicitly per block and reset afterwards.
class Epos {
  private parts: string[] = [];
  constructor(readonly columns: number) {
    this.parts.push('<text lang="en" smooth="true"/>');
  }
  private block(lines: string[], align: Align, style: Style) {
    this.parts.push(`<text align="${align}"/>`);
    this.parts.push(`<text em="${style.em ? 'true' : 'false'}" dw="${style.dw ? 'true' : 'false'}" dh="${style.dh ? 'true' : 'false'}" reverse="${style.reverse ? 'true' : 'false'}"/>`);
    this.parts.push(`<text>${xml(lines.join('\n')).replace(/\n/g, '&#10;')}&#10;</text>`);
    if (style.em || style.dw || style.dh || style.reverse) this.parts.push('<text em="false" dw="false" dh="false" reverse="false"/>');
    if (align !== 'left') this.parts.push('<text align="left"/>');
  }
  text(value: string, align: Align = 'left', style: Style = {}) {
    this.block(wrapText(value, style.dw ? Math.floor(this.columns / 2) : this.columns), align, style);
  }
  row(left: string, right: string, style: Style = {}) {
    this.block(columnRow(left, right, style.dw ? Math.floor(this.columns / 2) : this.columns), 'left', style);
  }
  indented(value: string, indent: number, style: Style = {}) {
    const pad = ' '.repeat(indent);
    this.block(wrapText(value, this.columns - indent).map(line => pad + line), 'left', style);
  }
  rule() { this.block(['-'.repeat(this.columns)], 'left', {}); }
  feed(lines = 1) { this.parts.push(`<feed line="${lines}"/>`); }
  qr(data: string) {
    this.parts.push('<text align="center"/>');
    this.parts.push(`<symbol type="qrcode_model_2" level="level_m" width="${this.columns >= 48 ? 4 : 3}" height="0" size="0">${xml(data)}</symbol>`);
    this.parts.push('<feed/><text align="left"/>');
  }
  done(): string {
    this.parts.push('<feed line="3"/><cut type="feed"/>');
    return `<epos-print xmlns="${EPOS_NAMESPACE}">${this.parts.join('')}</epos-print>`;
  }
}

function money(value: number, currency: string | null): string {
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'EUR';
  const amount = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  return `${amount} ${code}`;
}

function rate(value: number): string {
  return `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(value)} %`;
}

/** Date and time in Berlin, e.g. "23.10.2026, 12:00:05". */
export function printDate(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Berlin' }).format(new Date(ms));
}

function addressLines(company: ReceiptPrintCompany): string[] {
  const lines: string[] = [];
  const street = [company.street, company.houseNumber].filter(Boolean).join(' ').trim();
  if (street) lines.push(street);
  const city = [company.postalCode, company.city].filter(Boolean).join(' ').trim();
  if (city) lines.push(city);
  if (company.country) lines.push(company.country);
  if (company.uidNumber) lines.push(`USt-IdNr. ${company.uidNumber}`);
  return lines;
}

/** The fiscal till receipt of a booked HelloCash invoice (same content as the PassPRNT HTML receipt), TSE text and QR. */
export function buildFiscalReceiptEpos(invoice: ReceiptPrintInvoice, paperWidthMm: number): string {
  const p = new Epos(eposColumns(paperWidthMm));
  const currency = invoice.currency;
  if (invoice.mode === 'test' || invoice.mode === 'demo') p.text(`*** ${invoice.mode.toUpperCase()}-BELEG ***`, 'center', { em: true });
  if (invoice.company) {
    p.text(invoice.company.name, 'center', { em: true, dw: true, dh: true });
    for (const line of addressLines(invoice.company)) p.text(line, 'center');
  }
  p.rule();
  if (invoice.number) p.row('Beleg', invoice.number, { em: true });
  if (invoice.createdAt) p.row('Datum', printDate(invoice.createdAt));
  if (invoice.note) p.text(invoice.note, 'center');
  p.rule();
  for (const item of invoice.items) {
    p.row(item.name, money(item.quantity * item.grossUnitPrice, currency));
    p.indented(`${item.quantity} x ${money(item.grossUnitPrice, currency)}, MwSt ${rate(item.taxRate)}`, 2);
  }
  p.rule();
  if (invoice.netTotal != null) p.row('Netto', money(invoice.netTotal, currency));
  for (const tax of invoice.taxes) p.row(`MwSt ${rate(tax.rate)}`, money(tax.tax, currency));
  if (invoice.taxTotal != null && invoice.taxes.length === 0) p.row('MwSt', money(invoice.taxTotal, currency));
  p.row('Summe', money(invoice.grossTotal, currency), { em: true, dh: true });
  if (invoice.paymentMethods.length) {
    p.rule();
    for (const pay of invoice.paymentMethods) p.row(pay.name, money(pay.total, currency));
  }
  const sig = invoice.signature;
  if (sig && (sig.lines.length || sig.qrCodeData || sig.text)) {
    p.rule();
    p.text('TSE', 'center', { em: true });
    for (const line of sig.lines) {
      p.text(line.label);
      p.indented(line.value, 2);
    }
    if (sig.text && !sig.lines.length) p.text(sig.text);
    // HelloCash returns the DSFinV-K V0 string in signature.qr_code_data; encoded unchanged.
    if (sig.qrCodeData) { p.feed(); p.qr(sig.qrCodeData); }
  }
  return p.done();
}

export interface KitchenTicketItem {
  title: string;
  reward: string | null;
  lines: Array<{ text: string; level: 1 | 2 }>;
  note: string | null;
}

/** The Fahrer-Bon of a phone delivery, printed on its kitchen ticket: who, where and what to collect at the door. */
export interface KitchenTicketDelivery {
  name: string;
  phone: string | null;
  address: string[];
  payment: string;
}

export interface KitchenTicket {
  number: string;
  meta: string;
  items: KitchenTicketItem[];
  orderNote: string | null;
  /** Absent or null: no Fahrer-Bon (every ticket but a phone delivery's). */
  delivery?: KitchenTicketDelivery | null;
}

/** Non-fiscal kitchen ticket (same content as the PassPRNT HTML kitchen ticket): no prices, no register. */
export function buildKitchenTicketEpos(ticket: KitchenTicket, paperWidthMm: number): string {
  const p = new Epos(eposColumns(paperWidthMm));
  p.text('Küchenbon - kein Beleg', 'center', { em: true, reverse: true });
  p.feed();
  p.text(`Nr. ${ticket.number}`, 'center', { em: true, dw: true, dh: true });
  p.text(ticket.meta, 'center');
  p.rule();
  if (ticket.delivery) {
    p.text('Fahrer-Bon - Lieferung', 'left', { em: true, reverse: true });
    if (ticket.delivery.name) p.text(ticket.delivery.name, 'left', { em: true });
    for (const line of ticket.delivery.address) p.text(line, 'left', { em: true, dh: true });
    if (ticket.delivery.phone) p.text(`Tel. ${ticket.delivery.phone}`, 'left', { em: true });
    p.text(ticket.delivery.payment, 'left', { em: true, dh: true });
    p.rule();
  }
  for (const item of ticket.items) {
    p.text(item.title, 'left', { em: true, dh: true });
    if (item.reward) p.indented(`Treueprämie: ${item.reward}`, 2);
    for (const line of item.lines) p.indented(line.text, line.level * 2);
    if (item.note) p.indented(`Hinweis: ${item.note}`, 2, { em: true });
    p.rule();
  }
  if (ticket.orderNote) p.text(`Bestellhinweis: ${ticket.orderNote}`, 'left', { em: true });
  return p.done();
}

/** Test page: who printed, the paper width as a column ruler, the character set and a QR code. */
export function buildTestPrintEpos(input: { tenantName: string; printerLabel: string; paperWidthMm: number; printedAt: string }): string {
  const p = new Epos(eposColumns(input.paperWidthMm));
  p.text('Testdruck', 'center', { em: true, dw: true, dh: true });
  p.text(input.tenantName, 'center');
  p.rule();
  p.row('Drucker', input.printerLabel);
  p.row('Papier', `${input.paperWidthMm} mm`);
  p.row('Zeit', printDate(input.printedAt));
  p.rule();
  p.text(Array.from({ length: p.columns }, (_, i) => String((i + 1) % 10)).join(''));
  p.text('Umlaute: ÄÖÜ äöü ß');
  p.row('Betrag', money(12.5, 'EUR'), { em: true });
  p.rule();
  p.text('Server Direct Print funktioniert.', 'center');
  p.feed();
  p.qr('Testdruck OK');
  return p.done();
}

/** The answer to a GetRequest: one job as PrintRequestInfo. printjobid comes back in the SetResponse. */
export function sdpPrintRequest(printjobid: string, eposPrint: string): string {
  if (!/^[A-Za-z0-9]{1,30}$/.test(printjobid)) throw new Error('invalid printjobid');
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<PrintRequestInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><timeout>10000</timeout>'
    + `<printjobid>${printjobid}</printjobid></Parameter><PrintData>${eposPrint}</PrintData></ePOSPrint></PrintRequestInfo>`;
}

export interface SdpResult {
  printjobid: string;
  success: boolean;
  code: string;
  status: string | null;
}

function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[2] ?? m[3] ?? '') : null;
}

/** The results of a SetResponse (ResponseFile): one per ePOSPrint block that names a printjobid and a response. */
export function parseSdpResponse(file: string): SdpResult[] {
  const results: SdpResult[] = [];
  for (const block of file.match(/<ePOSPrint\b[\s\S]*?<\/ePOSPrint>/gi) ?? []) {
    const printjobid = /<printjobid>\s*([A-Za-z0-9]{1,30})\s*<\/printjobid>/i.exec(block)?.[1];
    const response = /<response\b[^>]*>/i.exec(block)?.[0];
    if (!printjobid || !response) continue;
    const code = attribute(response, 'code') ?? '';
    results.push({ printjobid, success: attribute(response, 'success') === 'true', code: /^[A-Za-z0-9_.:-]{0,64}$/.test(code) ? code : 'unknown',
      status: attribute(response, 'status') });
  }
  return results;
}
