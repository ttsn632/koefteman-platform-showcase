// Z-Bericht as a Beleg (docs/BELEGE.md "Z-Berichte aus HelloCash"): a one-page A4 PDF built from the figures of one
// HelloCash daily closing (Z-Bon), because HelloCash's API serves the closing only as data. It shows what the owner and
// the bookkeeping need: revenue, cancellations, VAT per rate, payment methods and the receipt number range.
// It never shows per-employee figures: the input type has no field for them (the HelloCash client drops them before
// they get here) and nothing else of the closing is printed. The same lines are the document's text in Belege.
// Deterministic: the same closing gives the same bytes (no "now" anywhere, PDF dates set to the closing time).
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

export interface ZReportInput {
  number: number;
  closedAt: string;
  from: string | null;
  to: string;
  currency: string;
  taxBenefitType: string;
  invoiceCount: number;
  receiptNumbers: { from: number | null; to: number | null };
  totals: { gross: number; subTotalGross: number; discount: number; cancellationsGross: number };
  vat: Array<{ rate: number; gross: number; net: number; tax: number }>;
  payments: Array<{ name: string; count: number; sales: number; tips: number; cancellationsGross: number }>;
  cancellations: Array<{ number: number; gross: number }>;
}
export interface ZReportOptions { businessName: string }

type Align = 'left' | 'right';
export type ZReportLine =
  | { style: 'title' | 'meta' | 'heading' | 'note'; text: string }
  | { style: 'row'; label: string; value: string; strong?: boolean }
  | { style: 'table'; cells: string[]; header?: boolean; strong?: boolean };

const TIME_ZONE = 'Europe/Berlin';
const MAX_PAYMENT_ROWS = 14;
const MAX_LISTED_CANCELLATIONS = 30;
const TAX_REGIMES: Record<string, string> = { small_business: 'Kleinunternehmerregelung', differential_taxation: 'Differenzbesteuerung', other: 'besondere Steuerregelung' };

const dateFormat = new Intl.DateTimeFormat('de-DE', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric' });
const dateTimeFormat = new Intl.DateTimeFormat('de-DE', { timeZone: TIME_ZONE, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isoDateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

const spaces = (s: string) => s.replace(/[  ]/g, ' ');
const instant = (iso: string) => { const d = new Date(iso); if (Number.isNaN(d.getTime())) throw new Error('invalid date'); return d; };
const germanDate = (iso: string) => dateFormat.format(instant(iso));
const germanDateTime = (iso: string) => spaces(dateTimeFormat.format(instant(iso))).replace(',', '');

// The closing's Berlin date as YYYY-MM-DD (the document date in Belege).
export const zReportDate = (report: Pick<ZReportInput, 'closedAt'>) => isoDateFormat.format(instant(report.closedAt));
export const zReportTitle = (report: Pick<ZReportInput, 'number' | 'closedAt'>) => `Z-Bericht Nr. ${report.number}, ${germanDate(report.closedAt)}`;
export const zReportFileName = (report: Pick<ZReportInput, 'number' | 'closedAt'>) => `Z-Bericht ${report.number} ${zReportDate(report)}.pdf`;
export const toCents = (euros: number) => Math.round(euros * 100);

function money(euros: number, currency: string) {
  try {
    return spaces(new Intl.NumberFormat('de-DE', { style: 'currency', currency: /^[A-Z]{3}$/.test(currency) ? currency : 'EUR' }).format(toCents(euros) / 100));
  } catch {
    return `${(toCents(euros) / 100).toFixed(2).replace('.', ',')} ${currency}`;
  }
}
const percent = (rate: number) => `${String(Math.round(rate * 100) / 100).replace('.', ',')} %`;

// The lines of the report, top to bottom; the PDF draws them, the Beleg keeps them as its text.
export function zReportLines(report: ZReportInput, options: ZReportOptions): ZReportLine[] {
  const m = (v: number) => money(v, report.currency);
  const lines: ZReportLine[] = [
    { style: 'title', text: zReportTitle(report) },
    { style: 'meta', text: options.businessName.trim() || 'Betrieb' },
    { style: 'meta', text: `Zeitraum: ${report.from ? `${germanDateTime(report.from)} bis ` : 'bis '}${germanDateTime(report.to || report.closedAt)}` },
    { style: 'meta', text: `Tagesabschluss (Z-Bon) Nr. ${report.number} vom ${germanDateTime(report.closedAt)} aus HelloCash` },
    { style: 'heading', text: 'Umsatz' },
    { style: 'row', label: 'Umsatz brutto (nach Stornos)', value: m(report.totals.gross), strong: true },
    { style: 'row', label: 'Verkäufe brutto (vor Rechnungsrabatt)', value: m(report.totals.subTotalGross) },
    { style: 'row', label: 'Rechnungsrabatt', value: m(-Math.abs(report.totals.discount)) },
    { style: 'row', label: 'Stornos brutto', value: m(-Math.abs(report.totals.cancellationsGross)) },
    { style: 'heading', text: 'Umsatzsteuer' },
    { style: 'table', header: true, cells: ['Satz', 'Netto', 'Umsatzsteuer', 'Brutto'] },
  ];
  const vat = [...report.vat].sort((a, b) => b.rate - a.rate);
  for (const v of vat) lines.push({ style: 'table', cells: [percent(v.rate), m(v.net), m(v.tax), m(v.gross)] });
  if (!vat.length) lines.push({ style: 'table', cells: ['keine Umsätze', '', '', ''] });
  else lines.push({ style: 'table', strong: true, cells: ['Summe', m(vat.reduce((s, v) => s + v.net, 0)), m(vat.reduce((s, v) => s + v.tax, 0)), m(vat.reduce((s, v) => s + v.gross, 0))] });
  if (TAX_REGIMES[report.taxBenefitType]) lines.push({ style: 'note', text: `Steuerregelung laut HelloCash: ${TAX_REGIMES[report.taxBenefitType]}.` });

  lines.push({ style: 'heading', text: 'Zahlarten' });
  const tips = report.payments.some(p => p.tips);
  lines.push({ style: 'table', header: true, cells: ['Zahlart', 'Anzahl', tips ? 'Trinkgeld' : '', 'Umsatz brutto'] });
  const payments = [...report.payments].sort((a, b) => b.sales - a.sales);
  for (const p of payments.slice(0, MAX_PAYMENT_ROWS)) lines.push({ style: 'table', cells: [p.name.trim() || 'ohne Namen', String(p.count), tips ? m(p.tips) : '', m(p.sales)] });
  if (payments.length > MAX_PAYMENT_ROWS) {
    const rest = payments.slice(MAX_PAYMENT_ROWS);
    lines.push({ style: 'table', cells: [`${rest.length} weitere Zahlarten`, String(rest.reduce((s, p) => s + p.count, 0)), tips ? m(rest.reduce((s, p) => s + p.tips, 0)) : '', m(rest.reduce((s, p) => s + p.sales, 0))] });
  }
  if (!payments.length) lines.push({ style: 'table', cells: ['keine Zahlungen', '', '', ''] });

  lines.push({ style: 'heading', text: 'Stornos' });
  const cancelled = report.cancellations;
  lines.push({ style: 'row', label: 'Anzahl Stornobelege', value: String(cancelled.length) });
  lines.push({ style: 'row', label: 'Summe Stornos brutto', value: m(-Math.abs(cancelled.reduce((s, c) => s + Math.abs(c.gross), 0) || report.totals.cancellationsGross)) });
  if (cancelled.length) {
    const numbers = cancelled.slice(0, MAX_LISTED_CANCELLATIONS).map(c => c.number).join(', ');
    lines.push({ style: 'note', text: `Stornobelege Nr. ${numbers}${cancelled.length > MAX_LISTED_CANCELLATIONS ? ` und ${cancelled.length - MAX_LISTED_CANCELLATIONS} weitere` : ''}.` });
  }

  lines.push({ style: 'heading', text: 'Belege' });
  lines.push({ style: 'row', label: 'Belegnummern', value: report.receiptNumbers.from === null ? 'keine' : `${report.receiptNumbers.from} bis ${report.receiptNumbers.to ?? report.receiptNumbers.from}` });
  lines.push({ style: 'row', label: 'Buchungen (Verkäufe und Stornos)', value: String(report.invoiceCount) });
  lines.push({ style: 'note', text: 'Aus den Daten des HelloCash-Tagesabschlusses erstellt, ohne Umsätze je Mitarbeiter. Der Original-Tagesabschluss mit allen Angaben bleibt in HelloCash.' });
  return lines;
}

// The Beleg's text: one line per line of the PDF.
export function zReportText(report: ZReportInput, options: ZReportOptions): string {
  return zReportLines(report, options).map(line => line.style === 'row' ? `${line.label}: ${line.value}`
    : line.style === 'table' ? line.cells.filter(Boolean).join('  ') : line.text).join('\n');
}

// Characters the standard PDF fonts (WinAnsi) can draw; anything else becomes '?'.
const WIN_ANSI = /[\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;
const pdfText = (s: string) => Array.from(spaces(s).replace(/[\t\r\n]+/g, ' ')).map(c => WIN_ANSI.test(c) ? c : '?').join('');

function fit(text: string, font: PDFFont, size: number, width: number) {
  let t = pdfText(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}…`, size) > width) t = t.slice(0, -1);
  return `${t}…`;
}
function wrap(text: string, font: PDFFont, size: number, width: number) {
  const out: string[] = [];
  let line = '';
  for (const word of pdfText(text).split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 56;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.38, 0.38, 0.42);
const RULE = rgb(0.82, 0.82, 0.85);
// Right edges of the table columns 2-4 (column 1 is left-aligned at the margin).
const COLUMNS = [300, 410, A4[0] - MARGIN];

export async function buildZReportPdf(report: ZReportInput, options: ZReportOptions): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const closed = instant(report.closedAt);
  const title = zReportTitle(report);
  pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setAuthor(pdfText(options.businessName.trim() || 'Betrieb'));
  pdf.setSubject('Tagesabschluss (Z-Bon) aus HelloCash');
  pdf.setCreator('Köfteman Admin');
  pdf.setProducer('Köfteman Admin');
  pdf.setLanguage('de-DE');
  pdf.setCreationDate(closed);
  pdf.setModificationDate(closed);
  const page: PDFPage = pdf.addPage(A4);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = A4[0] - 2 * MARGIN;
  let y = A4[1] - MARGIN;
  const text = (s: string, x: number, size: number, font: PDFFont, color = INK, align: Align = 'left') => {
    const t = pdfText(s);
    page.drawText(t, { x: align === 'right' ? x - font.widthOfTextAtSize(t, size) : x, y, size, font, color });
  };
  for (const line of zReportLines(report, options)) {
    if (y < MARGIN) break;
    switch (line.style) {
      case 'title': y -= 4; text(fit(line.text, bold, 20, width), MARGIN, 20, bold); y -= 26; break;
      case 'meta': text(fit(line.text, regular, 10, width), MARGIN, 10, regular, MUTED); y -= 14; break;
      case 'heading':
        y -= 12; text(line.text, MARGIN, 12, bold); y -= 6;
        page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 0.6, color: RULE }); y -= 14; break;
      case 'row': {
        const font = line.strong ? bold : regular;
        text(fit(line.label, font, 10, width - 140), MARGIN, 10, font);
        text(line.value, A4[0] - MARGIN, 10, font, INK, 'right'); y -= 15; break;
      }
      case 'table': {
        const font = line.header || line.strong ? bold : regular, color = line.header ? MUTED : INK, size = line.header ? 9 : 10;
        text(fit(line.cells[0] ?? '', font, size, COLUMNS[0] - MARGIN - 70), MARGIN, size, font, color);
        line.cells.slice(1).forEach((cell, i) => { if (cell) text(cell, COLUMNS[i], size, font, color, 'right'); });
        y -= line.header ? 14 : 15; break;
      }
      case 'note':
        y -= 2;
        for (const part of wrap(line.text, regular, 9, width)) { text(part, MARGIN, 9, regular, MUTED); y -= 12; }
        y -= 2; break;
    }
  }
  return pdf.save({ useObjectStreams: false });
}
