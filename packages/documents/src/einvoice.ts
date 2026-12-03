// E-invoices (XRechnung in UBL syntax, ZUGFeRD/Factur-X in CII syntax) carry their fields as data, so they need no AI:
// this reads supplier, number, date, currency, totals and VAT rates as suggestions. A plain scan of the elements (no
// XML parser with entity expansion; files with a DOCTYPE never get here, see files.ts). Namespace prefixes vary between
// producers, so elements are matched by their local name.
import type { Suggestion } from './extraction';

const decode = (value: string) => value
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, entity: string) => {
    const name = entity.toLowerCase();
    if (!name.startsWith('#')) return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[name];
    const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  })
  .replace(/\s+/g, ' ').trim();

// The inner XML of the first element with this local name (inside `scope` when given), or null.
function element(xml: string, name: string): string | null {
  const match = xml.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`));
  return match ? match[1] : null;
}
const text = (xml: string | null, name: string) => {
  const inner = xml === null ? null : element(xml, name);
  if (inner === null) return undefined;
  const value = decode(inner.replace(/<[^>]+>/g, ' '));
  return value || undefined;
};
const all = (xml: string, name: string) => Array.from(xml.matchAll(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]*)</`, 'g')), m => decode(m[1]));

function cents(value: string | undefined) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return undefined;
  const result = Math.round(Number(value) * 100);
  return Number.isSafeInteger(result) && Math.abs(result) < 1e11 ? result : undefined;
}
function rates(values: string[]) {
  const unique = [...new Set(values.map(Number).filter(n => Number.isFinite(n) && n >= 0 && n <= 100))];
  return unique.length ? unique.slice(0, 5) : undefined;
}
// A YYYY-MM-DD date that exists in the calendar (2026-02-30 does not), or undefined.
export function isoDate(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value ? value : undefined;
}

export function parseEInvoice(xml: string): Suggestion | null {
  const root = xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').trimStart().match(/^<(?:[\w.-]+:)?([\w.-]+)/)?.[1];
  if (root === 'Invoice' || root === 'CreditNote') return ubl(xml, root === 'CreditNote');
  if (root === 'CrossIndustryInvoice') return cii(xml);
  return null;
}

function ubl(xml: string, creditNote: boolean): Suggestion {
  const supplier = element(xml, 'AccountingSupplierParty');
  const totals = element(xml, 'LegalMonetaryTotal');
  const taxTotal = element(xml, 'TaxTotal');
  // The document's own ID is the first cbc:ID before any party or line.
  const head = xml.split(/<(?:[\w.-]+:)?(AccountingSupplierParty|InvoiceLine|CreditNoteLine)[\s>]/)[0];
  return clean({
    supplierName: text(supplier, 'RegistrationName') ?? text(supplier, 'Name'),
    invoiceNumber: text(head, 'ID'),
    documentDate: isoDate(text(xml, 'IssueDate')),
    currency: text(xml, 'DocumentCurrencyCode'),
    totalCents: cents(text(totals, 'TaxInclusiveAmount') ?? text(totals, 'PayableAmount')),
    netCents: cents(text(totals, 'TaxExclusiveAmount')),
    vatCents: cents(text(taxTotal, 'TaxAmount')),
    vatRates: rates(all(xml, 'Percent')),
    documentType: creditNote ? 'credit_note' : 'invoice',
  });
}

function cii(xml: string): Suggestion {
  const exchanged = element(xml, 'ExchangedDocument');
  const seller = element(xml, 'SellerTradeParty');
  const summation = element(xml, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  const issued = text(exchanged, 'DateTimeString');
  return clean({
    supplierName: text(seller, 'Name'),
    invoiceNumber: text(exchanged, 'ID'),
    documentDate: isoDate(issued && /^\d{8}$/.test(issued) ? `${issued.slice(0, 4)}-${issued.slice(4, 6)}-${issued.slice(6, 8)}` : issued),
    currency: text(xml, 'InvoiceCurrencyCode'),
    totalCents: cents(text(summation, 'GrandTotalAmount')),
    netCents: cents(text(summation, 'TaxBasisTotalAmount')),
    vatCents: cents(text(summation, 'TaxTotalAmount')),
    vatRates: rates(all(xml, 'RateApplicablePercent')),
    documentType: text(exchanged, 'TypeCode') === '381' ? 'credit_note' : 'invoice',
  });
}

function clean(fields: Omit<Suggestion, 'provider'>): Suggestion {
  const result: Suggestion = { provider: 'einvoice', confidence: 1 };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) (result as unknown as Record<string, unknown>)[key] = value;
  if (result.currency && !/^[A-Z]{3}$/.test(result.currency)) delete result.currency;
  if (result.supplierName) result.supplierName = result.supplierName.slice(0, 200);
  if (result.invoiceNumber) result.invoiceNumber = result.invoiceNumber.slice(0, 100);
  return result;
}
