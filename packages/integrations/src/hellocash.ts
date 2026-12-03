// HelloCash API v2 client (docs/HELLOCASH.md). Reference: https://myhellocash.com/docs/api, machine-readable
// https://myhellocash.com/docs/api.json (OpenAPI 3.1, "helloCash" 2.0.0). Only the endpoints the integration uses
// are typed here: company, articles, article categories and tax rates, for receipts invoices, parked invoices,
// payment methods and employees, and the daily closing reports (Z-Bon, reports:read) for the Z-Bericht in Belege.
// * Authentication: one Bearer token per cash register, created in HelloCash under Einstellungen -> Allgemein ->
//   helloCash API with the scopes the integration needs. The token is passed in by the caller and never logged,
//   never part of an error.
// * Errors become HelloCashError with a kind the callers decide on (retry, wait, ask a human) and the provider's
//   error code plus the names of rejected fields; the provider's message text is dropped, it may echo data.
// * 429 carries Retry-After (seconds); the rate limit itself is not published.
// * Responses are checked against the documented shape; anything else is 'invalid_response' (v2 is young).
// * HelloCash has no idempotency key. Article updates (PUT) are idempotent; creating an article is not, so callers
//   create only on an explicit human action. Creating an invoice or parking one is a fiscal event signed by the
//   register's TSE: a repeated request is a second receipt, so the receipt module never repeats one blindly
//   (hellocashReceipts.ts). A second checkout of the same parked invoice answers 409 ('conflict').

export const HELLOCASH_BASE_URL = 'https://myhellocash.com/api/v2';
const PAGE_LIMIT = 250;
const MAX_PAGES = 40;

export type HelloCashErrorKind =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'conflict' | 'validation' | 'rate_limited' | 'tse_required' | 'unavailable' | 'invalid_response' | 'network';

export class HelloCashError extends Error {
  override name = 'HelloCashError';
  constructor(
    readonly kind: HelloCashErrorKind,
    readonly status: number,
    readonly code: string,
    readonly retryAfterSeconds: number | null = null,
    readonly fields: string[] = [],
  ) {
    super(`HelloCash ${status || 'request'} ${code}`);
  }

  // Worth another attempt later without anybody changing anything.
  get temporary() {
    return this.kind === 'rate_limited' || this.kind === 'unavailable' || this.kind === 'network' || this.kind === 'invalid_response';
  }
}

export type ArticleStatus = 'active' | 'inactive';
export interface HelloCashCompany { id: number; name: string; countryCode: string; currency: string }
export interface HelloCashArticleSummary {
  id: number; name: string; code: string; ean: string; grossSellingPrice: number; taxRate: number; status: ArticleStatus;
}
export interface HelloCashArticle extends HelloCashArticleSummary {
  categoryId: number | null;
  takeAwayPriceDiffers: boolean;
  takeAwayGrossSellingPrice: number | null;
  takeAwayTaxRate: number | null;
  updatedAt: string | null;
}
export interface HelloCashCategory { id: number; name: string; status: ArticleStatus }
export interface HelloCashTaxRate { id: number; taxRate: number; status: ArticleStatus; isDefault: boolean }

// Request bodies use the API's own field names. HelloCash derives net prices from gross price and rate and answers
// 422 when a sent one is more than 0.01 off; it still requires them where a price is set (net_selling_price on
// create, take_away_net_selling_price whenever take_away_price_differs is on), so callers send the derived value.
export interface HelloCashArticleUpdate {
  name?: string;
  category_id?: number | null;
  status?: ArticleStatus;
  take_away_price_differs?: boolean;
  take_away_gross_selling_price?: number | null;
  take_away_tax_rate?: number | null;
  take_away_net_selling_price?: number | null;
}
export interface HelloCashArticleCreate extends HelloCashArticleUpdate {
  name: string;
  tax_rate: number;
  gross_selling_price: number;
  net_selling_price: number;
  code?: string | null;
  ean_code?: string | null;
  // 0 = track stock and warn at the minimum, 1 = track stock (HelloCash's default), 2 = do not track stock.
  stock_status?: 0 | 1 | 2;
}

// Receipts. Prices are gross per unit in euros (parked invoices document it, invoices follow the same rule; checked in
// the register's test mode), the tax rate must be active in the company. A discount is absolute on the whole line.
export interface HelloCashInvoiceItem {
  name: string;
  quantity: number;
  price: number;
  tax_rate: number;
  article_id?: number;
  discount_unit?: 'absolute';
  discount_value?: number;
}
export interface HelloCashInvoiceCreate {
  items: HelloCashInvoiceItem[];
  // The name of an active payment method of the company ('Bar' is built in).
  payment_method: string;
  // Printed on the receipt; carries our order number, which is how an unclear request is found again.
  text?: string;
  cashier_id?: number;
  test_mode: boolean;
  output_format: 'json' | 'digital';
  locale?: 'de_DE';
}
export interface HelloCashSignature { qrCodeData: string | null; text: string | null; lines: Array<{ label: string; value: string }> }
export interface HelloCashInvoiceCompany {
  name: string;
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  country: string | null;
  uidNumber: string | null;
}
export interface HelloCashInvoiceLine {
  name: string;
  quantity: number;
  grossUnitPrice: number;
  taxRate: number;
}
export interface HelloCashInvoice {
  id: number;
  number: string | null;
  // 'completed', 'cancelled' or 'draft'.
  status: string;
  // 'default' (live), 'test' or 'demo'.
  mode: string;
  grossTotal: number;
  netTotal: number | null;
  taxTotal: number | null;
  currency: string | null;
  note: string | null;
  taxes: Array<{ rate: number; gross: number; net: number; tax: number }>;
  company: HelloCashInvoiceCompany | null;
  items: HelloCashInvoiceLine[];
  paymentMethods: Array<{ name: string; total: number }>;
  signature: HelloCashSignature | null;
  cancellationSignature: HelloCashSignature | null;
  cancellationNumber: number | null;
  createdAt: string | null;
}
export interface HelloCashInvoiceSummary { id: number; number: string | null; status: string; grossTotal: number; createdAt: string | null }
// The digital receipt: the page the customer opens (13 weeks) and the same link as a QR code (SVG data URI).
export interface HelloCashReceiptOutput { link: string | null; qr: string | null }
export interface HelloCashParkedInvoice { id: number; name: string; totalGross: number | null }
export interface HelloCashPaymentMethod { id: number; name: string; type: string; status: string }
export interface HelloCashEmployee { id: number; name: string }

// Daily closing reports (Z-Bon). id is HelloCash's stable identity of a closing; number counts per cash register and may
// repeat after a number-sequence reset (GET /reports/daily-reports/{number} then serves the newest closing). Amounts in
// euros, gross, net of cancellations unless named otherwise.
export interface HelloCashDailyReportSummary { id: number; number: number; closedAt: string; grossSales: number | null; currency: string }
// The figures of one closing that go into the Z-Bericht. The API's per-employee turnover (employees), the employee who
// closed (employee), the register's cash book, the sold positions and the categories are deliberately not read: they
// never leave this client, so they can never reach a document.
export interface HelloCashDailyReport {
  id: number;
  number: number;
  closedAt: string;
  // Start of the period (null for old accounts); to equals closedAt.
  from: string | null;
  to: string;
  currency: string;
  // none, small_business, differential_taxation or other.
  taxBenefitType: string;
  invoiceCount: number;
  receiptNumbers: { from: number | null; to: number | null };
  totals: { gross: number; subTotalGross: number; discount: number; cancellationsGross: number };
  vat: Array<{ rate: number; gross: number; net: number; tax: number }>;
  payments: Array<{ name: string; count: number; sales: number; tips: number; cancellationsGross: number }>;
  cancellations: Array<{ number: number; gross: number }>;
}

export interface HelloCashClient {
  getCompany(): Promise<HelloCashCompany>;
  listArticles(status?: 'active' | 'inactive' | 'all'): Promise<HelloCashArticleSummary[]>;
  getArticle(id: number | string): Promise<HelloCashArticle>;
  updateArticle(id: number | string, change: HelloCashArticleUpdate): Promise<HelloCashArticle>;
  createArticle(article: HelloCashArticleCreate): Promise<HelloCashArticle>;
  listCategories(status?: 'active' | 'inactive' | 'all'): Promise<HelloCashCategory[]>;
  createCategory(name: string): Promise<HelloCashCategory>;
  listTaxRates(): Promise<HelloCashTaxRate[]>;
  // Whether the token may read p_path (a probe for a missing read scope): false on 403, errors otherwise.
  canRead(path: '/articles' | '/article-categories' | '/tax-rates'): Promise<boolean>;
  // Receipts (invoices:read/write, parked_invoices:read/write, payment_methods:read/write, employees:read).
  createInvoice(input: HelloCashInvoiceCreate): Promise<{ invoice: HelloCashInvoice; output: HelloCashReceiptOutput }>;
  getInvoice(id: number | string): Promise<HelloCashInvoice>;
  // PDF of an already booked invoice (does not create a second invoice). invoices:read.
  getInvoicePdf(id: number | string, locale?: 'de_DE'): Promise<Uint8Array>;
  // Invoices of whole days (from/to as YYYY-MM-DD) of the register's active mode (live, test or demo).
  listInvoices(query: { from: string; to: string }): Promise<HelloCashInvoiceSummary[]>;
  cancelInvoice(id: number | string, input: { reason: string; cashier_id?: number }): Promise<HelloCashInvoice>;
  parkInvoice(input: { name: string; items: HelloCashInvoiceItem[] }): Promise<HelloCashParkedInvoice>;
  listParkedInvoices(): Promise<HelloCashParkedInvoice[]>;
  checkoutParkedInvoice(id: number | string, input: { payment_method: string; output_format: 'json' | 'digital'; cashier_id?: number }):
    Promise<{ invoice: HelloCashInvoice; output: HelloCashReceiptOutput }>;
  discardParkedInvoice(id: number | string, input: { employee_id: number; reason: string }): Promise<void>;
  listPaymentMethods(): Promise<HelloCashPaymentMethod[]>;
  createPaymentMethod(input: { name: string; type: 'other' }): Promise<HelloCashPaymentMethod>;
  listEmployees(): Promise<HelloCashEmployee[]>;
  // Z-Bon (reports:read): the closings of whole days (from/to as YYYY-MM-DD), newest first, and one closing by its number.
  listDailyReports(query: { from: string; to: string }): Promise<HelloCashDailyReportSummary[]>;
  getDailyReport(number: number | string): Promise<HelloCashDailyReport>;
}

export interface HelloCashClientOptions {
  token: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

const CODE = /^[a-z0-9_.:-]{1,64}$/;
const FIELD = /^[A-Za-z0-9_.]{1,64}$/;

function retryAfter(value: string | null): number | null {
  if (!value) return null;
  if (/^\d{1,6}$/.test(value.trim())) return Number(value.trim());
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function errorKind(status: number): HelloCashErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 451) return 'tse_required';
  if (status >= 500) return 'unavailable';
  return 'validation';
}

const invalid = (what: string) => new HelloCashError('invalid_response', 200, `invalid_${what}`);
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const int = (v: unknown, what: string) => { if (!Number.isInteger(v)) throw invalid(what); return v as number; };
const num = (v: unknown, what: string) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw invalid(what); return v; };
const numOrNull = (v: unknown, what: string) => (v === null || v === undefined ? null : num(v, what));
const str = (v: unknown, what: string) => { if (v === null || v === undefined) return ''; if (typeof v !== 'string') throw invalid(what); return v; };
const status = (v: unknown, what: string): ArticleStatus => { if (v !== 'active' && v !== 'inactive') throw invalid(what); return v; };

function company(raw: unknown): HelloCashCompany {
  if (!isObject(raw)) throw invalid('company');
  return { id: int(raw.id, 'company'), name: str(raw.name, 'company'), countryCode: str(raw.country_code, 'company'), currency: str(raw.currency, 'company') };
}

function articleSummary(raw: unknown): HelloCashArticleSummary {
  if (!isObject(raw)) throw invalid('article');
  return {
    id: int(raw.id, 'article'), name: str(raw.name, 'article'), code: str(raw.code, 'article'), ean: str(raw.ean_code, 'article'),
    grossSellingPrice: num(raw.gross_selling_price, 'article'), taxRate: num(raw.tax_rate, 'article'), status: status(raw.status, 'article'),
  };
}

function article(raw: unknown): HelloCashArticle {
  if (!isObject(raw)) throw invalid('article');
  const updatedAt = raw.updated_at;
  if (updatedAt !== null && updatedAt !== undefined && typeof updatedAt !== 'string') throw invalid('article');
  const categoryId = raw.category_id;
  if (categoryId !== null && categoryId !== undefined && !Number.isInteger(categoryId)) throw invalid('article');
  if (typeof raw.take_away_price_differs !== 'boolean') throw invalid('article');
  return {
    ...articleSummary(raw),
    categoryId: (categoryId ?? null) as number | null,
    takeAwayPriceDiffers: raw.take_away_price_differs,
    takeAwayGrossSellingPrice: numOrNull(raw.take_away_gross_selling_price, 'article'),
    takeAwayTaxRate: numOrNull(raw.take_away_tax_rate, 'article'),
    updatedAt: (updatedAt ?? null) as string | null,
  };
}

function category(raw: unknown): HelloCashCategory {
  if (!isObject(raw)) throw invalid('category');
  return { id: int(raw.id, 'category'), name: str(raw.name, 'category'), status: status(raw.status, 'category') };
}

function taxRate(raw: unknown): HelloCashTaxRate {
  if (!isObject(raw)) throw invalid('tax_rate');
  return { id: int(raw.id, 'tax_rate'), taxRate: num(raw.tax_rate, 'tax_rate'), status: status(raw.status, 'tax_rate'), isDefault: raw.is_default === true };
}

const strOrNull = (v: unknown, what: string) => { if (v === null || v === undefined) return null; if (typeof v !== 'string') throw invalid(what); return v; };

function signature(raw: unknown): HelloCashSignature | null {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw)) throw invalid('signature');
  const lines = raw.receipt_lines;
  if (lines !== null && lines !== undefined && !Array.isArray(lines)) throw invalid('signature');
  return {
    qrCodeData: strOrNull(raw.qr_code_data, 'signature'), text: strOrNull(raw.text, 'signature'),
    lines: (lines ?? []).map((l: unknown) => {
      if (!isObject(l)) throw invalid('signature');
      return { label: str(l.label, 'signature'), value: str(l.value, 'signature') };
    }),
  };
}

function invoiceCompany(raw: unknown): HelloCashInvoiceCompany | null {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw)) throw invalid('invoice');
  return {
    name: str(raw.name, 'invoice'),
    street: strOrNull(raw.street, 'invoice'),
    houseNumber: strOrNull(raw.house_number, 'invoice'),
    postalCode: strOrNull(raw.postal_code, 'invoice'),
    city: strOrNull(raw.city, 'invoice'),
    country: strOrNull(raw.country, 'invoice'),
    uidNumber: strOrNull(raw.uid_number, 'invoice'),
  };
}

function invoice(raw: unknown): HelloCashInvoice {
  if (!isObject(raw)) throw invalid('invoice');
  const taxes = raw.taxes ?? [];
  if (!Array.isArray(taxes)) throw invalid('invoice');
  const items = raw.items ?? [];
  if (!Array.isArray(items)) throw invalid('invoice');
  const paymentMethods = raw.payment_methods ?? [];
  if (!Array.isArray(paymentMethods)) throw invalid('invoice');
  const number = raw.invoice_number;
  const cancellation = raw.cancellation;
  if (cancellation !== null && cancellation !== undefined && !isObject(cancellation)) throw invalid('invoice');
  const sig = raw.signature;
  if (sig !== null && sig !== undefined && !isObject(sig)) throw invalid('invoice');
  return {
    id: int(raw.id, 'invoice'),
    number: number === null || number === undefined ? null : String(number),
    status: str(raw.status, 'invoice'), mode: str(raw.mode, 'invoice'), grossTotal: num(raw.gross_total, 'invoice'),
    netTotal: numOrNull(raw.net_total, 'invoice'),
    taxTotal: numOrNull(raw.tax_total, 'invoice'),
    currency: strOrNull(raw.currency, 'invoice'),
    note: strOrNull(raw.note, 'invoice'),
    taxes: taxes.map((t: unknown) => {
      if (!isObject(t)) throw invalid('invoice');
      return { rate: num(t.rate, 'invoice'), gross: num(t.gross, 'invoice'), net: num(t.net, 'invoice'), tax: num(t.tax, 'invoice') };
    }),
    company: invoiceCompany(raw.company),
    items: items.map((item: unknown) => {
      if (!isObject(item)) throw invalid('invoice');
      return {
        name: str(item.name, 'invoice'),
        quantity: num(item.quantity, 'invoice'),
        grossUnitPrice: num(item.gross_unit_price, 'invoice'),
        taxRate: num(item.tax_rate, 'invoice'),
      };
    }),
    paymentMethods: paymentMethods.map((pm: unknown) => {
      if (!isObject(pm)) throw invalid('invoice');
      return { name: str(pm.name, 'invoice'), total: num(pm.total, 'invoice') };
    }),
    signature: sig ? signature(sig) : null,
    cancellationSignature: sig ? signature((sig as Record<string, unknown>).cancellation) : null,
    cancellationNumber: isObject(cancellation) && Number.isInteger(cancellation.number) ? cancellation.number as number : null,
    createdAt: strOrNull(raw.created_at, 'invoice'),
  };
}

function invoiceSummary(raw: unknown): HelloCashInvoiceSummary {
  if (!isObject(raw)) throw invalid('invoice');
  const number = raw.invoice_number;
  return { id: int(raw.id, 'invoice'), number: number === null || number === undefined ? null : String(number), status: str(raw.status, 'invoice'),
    grossTotal: num(raw.gross_total, 'invoice'), createdAt: strOrNull(raw.created_at, 'invoice') };
}

// The digital receipt of an answer: only an https link and an SVG data URI are kept.
function receiptOutput(raw: unknown): HelloCashReceiptOutput {
  if (!isObject(raw)) return { link: null, qr: null };
  const link = typeof raw.link === 'string' && /^https:\/\/\S{1,1990}$/.test(raw.link) ? raw.link : null;
  const qr = typeof raw.qr === 'string' && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(raw.qr) && raw.qr.length <= 200000 ? raw.qr : null;
  return { link, qr };
}

function created(payload: unknown) {
  if (!isObject(payload) || !('data' in payload)) throw invalid('envelope');
  return { invoice: invoice(payload.data), output: receiptOutput(payload.output) };
}

function parked(raw: unknown): HelloCashParkedInvoice {
  if (!isObject(raw)) throw invalid('parked_invoice');
  return { id: int(raw.id, 'parked_invoice'), name: str(raw.name, 'parked_invoice'), totalGross: numOrNull(raw.total_gross, 'parked_invoice') };
}

function paymentMethod(raw: unknown): HelloCashPaymentMethod {
  if (!isObject(raw)) throw invalid('payment_method');
  return { id: int(raw.id, 'payment_method'), name: str(raw.name, 'payment_method'), type: str(raw.type, 'payment_method'), status: str(raw.status, 'payment_method') };
}

function employee(raw: unknown): HelloCashEmployee {
  if (!isObject(raw)) throw invalid('employee');
  return { id: int(raw.id, 'employee'), name: str(raw.name, 'employee') };
}

function dailyReportSummary(raw: unknown): HelloCashDailyReportSummary {
  if (!isObject(raw)) throw invalid('daily_report');
  const closedAt = str(raw.closed_at, 'daily_report');
  if (!closedAt) throw invalid('daily_report');
  return { id: int(raw.id, 'daily_report'), number: int(raw.number, 'daily_report'), closedAt,
    grossSales: numOrNull(raw.gross_sales, 'daily_report'), currency: str(raw.currency, 'daily_report') };
}

const intOrNull = (v: unknown, what: string) => (v === null || v === undefined ? null : int(v, what));
const list = (v: unknown, what: string) => { if (v === null || v === undefined) return []; if (!Array.isArray(v)) throw invalid(what); return v as unknown[]; };

// Only the fields listed in HelloCashDailyReport are copied; everything else of the answer is dropped here.
function dailyReport(raw: unknown): HelloCashDailyReport {
  const what = 'daily_report';
  if (!isObject(raw)) throw invalid(what);
  const closedAt = str(raw.closed_at, what);
  if (!closedAt) throw invalid(what);
  const totals = raw.totals;
  if (!isObject(totals)) throw invalid(what);
  const receipts = isObject(raw.receipt_numbers) ? raw.receipt_numbers : {};
  return {
    id: int(raw.id, what),
    number: int(raw.number, what),
    closedAt,
    from: strOrNull(raw.from, what),
    to: str(raw.to, what) || closedAt,
    currency: str(raw.currency, what) || 'EUR',
    taxBenefitType: str(raw.tax_benefit_type, what) || 'none',
    invoiceCount: int(raw.invoice_count ?? 0, what),
    receiptNumbers: { from: intOrNull(receipts.from, what), to: intOrNull(receipts.to, what) },
    totals: { gross: num(totals.gross, what), subTotalGross: num(totals.sub_total_gross ?? totals.gross, what),
      discount: num(totals.discount ?? 0, what), cancellationsGross: num(totals.cancellations_gross ?? 0, what) },
    vat: list(raw.vat, what).map(v => {
      if (!isObject(v)) throw invalid(what);
      return { rate: num(v.rate, what), gross: num(v.gross, what), net: num(v.net, what), tax: num(v.tax, what) };
    }),
    payments: list(raw.payments, what).map(p => {
      if (!isObject(p)) throw invalid(what);
      return { name: str(p.name, what), count: int(p.count ?? 0, what), sales: num(p.sales, what), tips: num(p.tips ?? 0, what),
        cancellationsGross: num(p.cancellations_gross ?? 0, what) };
    }),
    cancellations: list(raw.cancellations, what).map(c => {
      if (!isObject(c)) throw invalid(what);
      return { number: int(c.number, what), gross: num(c.gross, what) };
    }),
  };
}

const data = (payload: unknown) => { if (!isObject(payload) || !('data' in payload)) throw invalid('envelope'); return payload.data; };

export function createHelloCashClient({ token, fetch: fetchImpl = fetch, baseUrl = HELLOCASH_BASE_URL, timeoutMs = 10000 }: HelloCashClientOptions): HelloCashClient {
  const base = baseUrl.replace(/\/+$/, '');

  async function request(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, empty = false): Promise<unknown> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        // JSON.stringify leaves non-ASCII characters unescaped, which the HelloCash firewall expects.
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      throw new HelloCashError('network', 0, name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_error');
    }
    const text = await res.text().catch(() => '');
    let payload: unknown = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (res.ok) {
      if (payload === null && empty && !text) return null;
      if (payload === null) throw new HelloCashError('invalid_response', res.status, 'invalid_json');
      return payload;
    }
    const err = isObject(payload) && isObject(payload.error) ? payload.error : {};
    const code = typeof err.code === 'string' && CODE.test(err.code) ? err.code : `http_${res.status}`;
    const fields = isObject(err.details) ? Object.keys(err.details).filter(k => FIELD.test(k)).slice(0, 10) : [];
    throw new HelloCashError(errorKind(res.status), res.status, code, res.status === 429 ? retryAfter(res.headers.get('retry-after')) ?? 60 : null, fields);
  }

  async function listAll<T>(path: string, map: (raw: unknown) => T, query: Record<string, string> = {}): Promise<T[]> {
    const items: T[] = [];
    for (let page = 0, offset = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ ...query, limit: String(PAGE_LIMIT), offset: String(offset) });
      const payload = await request('GET', `${path}?${params}`);
      const list = data(payload);
      if (!Array.isArray(list)) throw invalid('list');
      items.push(...list.map(map));
      const pagination = isObject(payload) ? (payload as Record<string, any>).pagination : null;
      if (!isObject(pagination) || pagination.has_more !== true || !list.length) return items;
      offset += list.length;
    }
    throw new HelloCashError('invalid_response', 200, 'too_many_pages');
  }

  const id = (value: number | string) => {
    const text = String(value);
    if (!/^[0-9]{1,20}$/.test(text)) throw new HelloCashError('validation', 0, 'invalid_id');
    return text;
  };

  return {
    getCompany: async () => company(data(await request('GET', '/company'))),
    listArticles: (articleStatus = 'all') => listAll('/articles', articleSummary, { status: articleStatus }),
    getArticle: async articleId => article(data(await request('GET', `/articles/${id(articleId)}`))),
    updateArticle: async (articleId, change) => article(data(await request('PUT', `/articles/${id(articleId)}`, change))),
    createArticle: async input => article(data(await request('POST', '/articles', input))),
    listCategories: (categoryStatus = 'all') => listAll('/article-categories', category, { status: categoryStatus }),
    createCategory: async name => category(data(await request('POST', '/article-categories', { name, status: 'active' }))),
    listTaxRates: () => listAll('/tax-rates', taxRate, { status: 'all' }),
    createInvoice: async input => created(await request('POST', '/invoices', input)),
    getInvoice: async invoiceId => invoice(data(await request('GET', `/invoices/${id(invoiceId)}`))),
    async getInvoicePdf(invoiceId, locale = 'de_DE') {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/invoices/${id(invoiceId)}/pdf?locale=${encodeURIComponent(locale)}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}`, accept: 'application/pdf' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        throw new HelloCashError('network', 0, name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_error');
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        let payload: unknown = null;
        try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
        const err = isObject(payload) && isObject(payload.error) ? payload.error : {};
        const code = typeof err.code === 'string' && CODE.test(err.code) ? err.code : `http_${res.status}`;
        throw new HelloCashError(errorKind(res.status), res.status, code, res.status === 429 ? retryAfter(res.headers.get('retry-after')) ?? 60 : null);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d) {
        throw new HelloCashError('invalid_response', res.status, 'invalid_pdf');
      }
      return bytes;
    },
    listInvoices: async ({ from, to }) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HelloCashError('validation', 0, 'invalid_date');
      return listAll('/invoices', invoiceSummary, { status: 'all', from, to });
    },
    cancelInvoice: async (invoiceId, input) => invoice(data(await request('POST', `/invoices/${id(invoiceId)}/cancellation`, input))),
    parkInvoice: async input => parked(data(await request('POST', '/parked-invoices', input))),
    listParkedInvoices: () => listAll('/parked-invoices', parked),
    checkoutParkedInvoice: async (parkedId, input) => created(await request('POST', `/parked-invoices/${id(parkedId)}/checkout`, input)),
    discardParkedInvoice: async (parkedId, input) => { await request('POST', `/parked-invoices/${id(parkedId)}/discard`, input, true); },
    listPaymentMethods: () => listAll('/payment-methods', paymentMethod, { status: 'active' }),
    createPaymentMethod: async input => paymentMethod(data(await request('POST', '/payment-methods', { ...input, status: 'active' }))),
    listEmployees: () => listAll('/employees', employee),
    listDailyReports: async ({ from, to }) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HelloCashError('validation', 0, 'invalid_date');
      return listAll('/reports/daily-reports', dailyReportSummary, { from, to });
    },
    getDailyReport: async reportNumber => dailyReport(data(await request('GET', `/reports/daily-reports/${id(reportNumber)}`))),
    async canRead(path) {
      try {
        await request('GET', `${path}?limit=1`);
        return true;
      } catch (error) {
        if (error instanceof HelloCashError && error.kind === 'forbidden') return false;
        throw error;
      }
    },
  };
}

// The German sentence for a temporary error after the last attempt: nothing retries on its own any more.
export function helloCashGaveUpMessage(error: unknown): string {
  const cause = !(error instanceof HelloCashError) ? 'Unerwarteter Fehler bei der Verbindung zu HelloCash'
    : error.kind === 'invalid_response' ? 'HelloCash hat unerwartet geantwortet'
    : error.code === 'timeout' ? 'HelloCash hat nicht rechtzeitig geantwortet'
    : 'HelloCash war nicht erreichbar';
  return `${cause}; Übertragung abgebrochen. Bitte erneut versuchen.`;
}

// What a validation error code means, for the codes the article and category endpoints document (REST spec, MCP tool
// schemas). The code itself stays in the sentence for support.
const VALIDATION_REASONS: Record<string, string> = {
  take_away_required: 'Für einen eigenen Außer-Haus-Preis braucht HelloCash Preis, Netto-Preis und Steuersatz außer Haus',
  net_selling_price_mismatch: 'Der Netto-Preis passt nicht zu Preis und Steuersatz im Haus',
  take_away_net_selling_price_mismatch: 'Der Netto-Preis außer Haus passt nicht zu Außer-Haus-Preis und -Steuersatz',
  tax_rate_not_found: 'Diesen Steuersatz gibt es in HelloCash nicht als aktiven Satz. Bitte in HelloCash unter Steuersätze aktivieren',
  payment_method_not_found: 'Diese Zahlungsart gibt es in HelloCash nicht als aktive Zahlungsart. Bitte in HelloCash unter Zahlungsarten anlegen oder aktivieren',
};

// German names of the article and category fields HelloCash names in a refusal.
const FIELD_NAMES: Record<string, string> = {
  name: 'Name', code: 'Artikelnummer', ean_code: 'EAN', category_id: 'Kategorie', status: 'Status',
  tax_rate: 'Steuersatz im Haus', gross_selling_price: 'Preis im Haus', net_selling_price: 'Netto-Preis im Haus',
  take_away_price_differs: 'Außer-Haus-Preis abweichend', take_away_gross_selling_price: 'Außer-Haus-Preis',
  take_away_tax_rate: 'Außer-Haus-Steuersatz', take_away_net_selling_price: 'Netto-Preis außer Haus',
};

function validationMessage(error: HelloCashError): string {
  const fields = error.fields.map(field => FIELD_NAMES[field] ?? field);
  const unique = error.fields.some(field => field === 'ean_code' || field === 'code');
  const reason = VALIDATION_REASONS[error.code]
    ?? (fields.length ? `Ungültiger Wert bei ${fields.join(', ')}${unique ? ' (falsch oder in HelloCash schon vergeben)' : ''}` : 'Die übertragenen Daten sind ungültig');
  return `HelloCash hat die Änderung abgelehnt: ${reason}. (${error.code}${error.fields.length ? `: ${error.fields.join(', ')}` : ''})`;
}

// The German sentence for an error, for the admin and the sync history. Names the scope to check where it helps.
export function helloCashErrorMessage(error: unknown, scope?: string): string {
  if (!(error instanceof HelloCashError)) return 'Unerwarteter Fehler bei der Verbindung zu HelloCash.';
  switch (error.kind) {
    case 'unauthorized': return 'HelloCash lehnt den Token ab. Er ist falsch kopiert, gelöscht oder wurde durch einen neuen Token ersetzt.';
    case 'forbidden': return `HelloCash verweigert den Zugriff: Dem Token fehlt eine Berechtigung${scope ? ` (${scope})` : ''}, oder die API ist im Tarif nicht freigeschaltet (nur Premium und Gastro).`;
    case 'not_found': return 'Diesen Eintrag gibt es in HelloCash nicht (mehr).';
    case 'conflict': return 'HelloCash hat den Eintrag schon weiterverarbeitet (z. B. an der Kasse kassiert oder verworfen).';
    case 'validation': return validationMessage(error);
    case 'rate_limited': return `HelloCash bremst gerade die Anfragen. Neuer Versuch in ${error.retryAfterSeconds ?? 60} Sekunden.`;
    case 'tse_required': return 'Für diese HelloCash-Firma ist keine TSE aktiv. Belege können erst gebucht werden, wenn die TSE in HelloCash aktiv ist.';
    case 'unavailable': return 'HelloCash ist gerade nicht erreichbar. Es wird automatisch erneut versucht.';
    case 'network': return error.code === 'timeout' ? 'HelloCash hat nicht rechtzeitig geantwortet. Es wird automatisch erneut versucht.' : 'HelloCash ist gerade nicht erreichbar. Es wird automatisch erneut versucht.';
    case 'invalid_response': return 'HelloCash hat unerwartet geantwortet. Es wird automatisch erneut versucht.';
  }
}
