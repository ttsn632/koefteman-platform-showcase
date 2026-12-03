// HTML fiscal receipt for Star PassPRNT url= (docs/THEKE.md). Built from HelloCash GET /invoices/{id} JSON
// (items, taxes, payment methods, TSE signature.qr_code_data + receipt_lines). No external assets.
// PassPRNT iOS Data Spec 1.9.0 §3.3.24: url= accepts HTML or PDF; field evidence after PDF narrowing still blank
// on mPOP, so Theke serves narrow HTML instead of the fiscal PDF.
import { renderSVG } from './vendor-uqr';

/** CSS width matching PassPRNT size=2 printable area (384 dots / ~48 mm on mPOP). */
export const RECEIPT_PRINT_WIDTH_CSS = '384px';

export interface ReceiptPrintCompany {
  name: string;
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  uidNumber: string | null;
}

export interface ReceiptPrintItem {
  name: string;
  quantity: number;
  grossUnitPrice: number;
  taxRate: number;
}

export interface ReceiptPrintTax {
  rate: number;
  gross: number;
  net: number;
  tax: number;
}

export interface ReceiptPrintSignature {
  qrCodeData: string | null;
  text: string | null;
  lines: Array<{ label: string; value: string }>;
}

export interface ReceiptPrintInvoice {
  number: string | null;
  status: string;
  mode: string;
  grossTotal: number;
  netTotal: number | null;
  taxTotal: number | null;
  currency: string | null;
  note: string | null;
  createdAt: string | null;
  company: ReceiptPrintCompany | null;
  items: ReceiptPrintItem[];
  taxes: ReceiptPrintTax[];
  paymentMethods: Array<{ name: string; total: number }>;
  signature: ReceiptPrintSignature | null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(value: number, currency: string | null): string {
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'EUR';
  try {
    return new Intl.NumberFormat('de-DE', { style: 'currency', currency: code }).format(value);
  } catch {
    return `${value.toFixed(2)} ${code}`;
  }
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return escapeHtml(iso);
  return escapeHtml(new Intl.DateTimeFormat('de-DE', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Berlin',
  }).format(new Date(ms)));
}

function addressLines(company: ReceiptPrintCompany): string[] {
  const lines = [company.name];
  const street = [company.street, company.houseNumber].filter(Boolean).join(' ').trim();
  if (street) lines.push(street);
  const city = [company.postalCode, company.city].filter(Boolean).join(' ').trim();
  if (city) lines.push(city);
  if (company.country) lines.push(company.country);
  if (company.uidNumber) lines.push(`USt-IdNr. ${company.uidNumber}`);
  return lines;
}

function qrSvg(payload: string): string {
  // HelloCash returns the DSFinV-K V0 string in signature.qr_code_data; encode unchanged.
  const svg = renderSVG(payload, {
    ecc: 'M',
    border: 1,
    pixelSize: 4,
    whiteColor: '#ffffff',
    blackColor: '#000000',
  });
  return svg.replace('<svg ', '<svg width="100%" style="max-width:280px;height:auto;display:block;margin:8px auto;" ');
}

/** Narrow HTML receipt (text/html, UTF-8) for PassPRNT url= on 58 mm / size=2 (384 px). */
export function buildReceiptHtml(invoice: ReceiptPrintInvoice): string {
  const currency = invoice.currency;
  const parts: string[] = [];
  parts.push('<!DOCTYPE html><html><head><meta charset="utf-8">');
  parts.push('<meta name="viewport" content="width=384,initial-scale=1">');
  parts.push(`<title>Beleg ${escapeHtml(invoice.number ?? '')}</title>`);
  parts.push('<style>');
  // size=2 printable area is 384 dots; width:100% fills that WebView (fixed max-width left a half-blank roll).
  parts.push(`html,body{margin:0;padding:0;width:100%;}`);
  parts.push('*,*::before,*::after{box-sizing:border-box;}');
  parts.push('body{padding:6px;width:100%;');
  parts.push('font-family:ui-monospace,Menlo,Consolas,monospace;font-size:24px;line-height:1.25;color:#000;background:#fff;}');
  parts.push('h1{font-size:24px;margin:0 0 6px;font-weight:700;text-align:center;}');
  parts.push('.muted{font-size:18px;text-align:center;}');
  parts.push('.row{display:flex;justify-content:space-between;gap:8px;width:100%;}');
  parts.push('table{width:100%;border-collapse:collapse;}');
  parts.push('.sep{border:0;border-top:1px dashed #000;margin:8px 0;width:100%;}');
  parts.push('.right{text-align:right;} .center{text-align:center;}');
  parts.push('.item-name{flex:1;min-width:0;word-break:break-word;} .qty{white-space:nowrap;}');
  parts.push('.order-no,.total{font-size:32px;font-weight:700;}');
  parts.push('.tse{font-size:18px;word-break:break-all;width:100%;}');
  parts.push('.test{font-weight:700;text-align:center;margin:6px 0;}');
  parts.push('</style></head><body>');

  if (invoice.mode === 'test' || invoice.mode === 'demo') {
    parts.push(`<div class="test">*** ${escapeHtml(invoice.mode.toUpperCase())}-BELEG ***</div>`);
  }

  if (invoice.company) {
    parts.push(`<h1>${escapeHtml(invoice.company.name)}</h1>`);
    for (const line of addressLines(invoice.company).slice(1)) {
      parts.push(`<div class="muted">${escapeHtml(line)}</div>`);
    }
  }

  parts.push('<hr class="sep">');
  if (invoice.number) parts.push(`<div class="row order-no"><span>Beleg</span><span>${escapeHtml(invoice.number)}</span></div>`);
  if (invoice.createdAt) parts.push(`<div class="row"><span>Datum</span><span>${formatDate(invoice.createdAt)}</span></div>`);
  if (invoice.note) parts.push(`<div class="center" style="margin-top:6px">${escapeHtml(invoice.note)}</div>`);

  parts.push('<hr class="sep">');
  for (const item of invoice.items) {
    const lineGross = item.quantity * item.grossUnitPrice;
    parts.push('<div class="row">');
    parts.push(`<span class="item-name">${escapeHtml(item.name)}</span>`);
    parts.push(`<span class="right">${escapeHtml(money(lineGross, currency))}</span>`);
    parts.push('</div>');
    parts.push('<div class="row muted">');
    parts.push(`<span class="qty">${escapeHtml(String(item.quantity))} × ${escapeHtml(money(item.grossUnitPrice, currency))} · ${escapeHtml(String(item.taxRate))}%</span>`);
    parts.push('<span></span></div>');
  }

  parts.push('<hr class="sep">');
  if (invoice.netTotal != null) {
    parts.push(`<div class="row"><span>Netto</span><span>${escapeHtml(money(invoice.netTotal, currency))}</span></div>`);
  }
  for (const tax of invoice.taxes) {
    parts.push(`<div class="row"><span>MwSt ${escapeHtml(String(tax.rate))}%</span><span>${escapeHtml(money(tax.tax, currency))}</span></div>`);
  }
  if (invoice.taxTotal != null && invoice.taxes.length === 0) {
    parts.push(`<div class="row"><span>MwSt</span><span>${escapeHtml(money(invoice.taxTotal, currency))}</span></div>`);
  }
  parts.push(`<div class="row total"><span>Summe</span><span>${escapeHtml(money(invoice.grossTotal, currency))}</span></div>`);

  if (invoice.paymentMethods.length) {
    parts.push('<hr class="sep">');
    for (const pay of invoice.paymentMethods) {
      parts.push(`<div class="row"><span>${escapeHtml(pay.name)}</span><span>${escapeHtml(money(pay.total, currency))}</span></div>`);
    }
  }

  const sig = invoice.signature;
  if (sig && (sig.lines.length || sig.qrCodeData || sig.text)) {
    parts.push('<hr class="sep">');
    parts.push('<div class="center" style="font-weight:700;margin-bottom:4px">TSE</div>');
    for (const line of sig.lines) {
      parts.push(`<div class="tse"><div>${escapeHtml(line.label)}</div><div>${escapeHtml(line.value)}</div></div>`);
    }
    if (sig.text && !sig.lines.length) {
      parts.push(`<div class="tse">${escapeHtml(sig.text)}</div>`);
    }
    if (sig.qrCodeData) {
      parts.push(qrSvg(sig.qrCodeData));
    }
  }

  parts.push('</body></html>');
  return parts.join('');
}
