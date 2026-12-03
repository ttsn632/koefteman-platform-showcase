// The ⌘K palette "Suchen oder fragen" (UX v2): what it offers for a query and a scope. Pages come from the navigation
// model, commands from the role, records (orders, products, customers, receipts) from the reads the pages already make.
// The Wissen scope and its answer card are built as in v2 but say "Noch nicht aktiv": no question leaves the system
// until the knowledge search is switched on. Pure: no browser, no network.
import type { CommandIntent } from './commandIntent';
import type { Customer } from './customerModel';
import { TYPE_LABELS, formatCents, formatDate, type AccountingDocument } from './documentsModel';
import { canManageOrderAcceptance } from './orderAcceptanceModel';
import { showsPrices, type DisplayMode } from './orderDisplay';
import { money, statusLabel, typeLabel, type Order } from './orderModel';
import { isManager, type Role, type View } from './roleModel';
import type { IconName } from './ui/Icon';

export type PaletteScope = 'all' | 'knowledge' | 'pages' | 'orders' | 'products' | 'customers' | 'receipts';
export const SCOPE_LABELS: Record<PaletteScope, string> = {
  all: 'Alles', knowledge: 'Wissen', pages: 'Seiten', orders: 'Bestellungen', products: 'Produkte', customers: 'Kunden', receipts: 'Belege',
};

// mode: the board the palette opens over; on the kitchen board, as for the kitchen role, rows show no prices (showsPrices).
export type PaletteAccess = { role: Role | null | undefined; allowed: readonly View[]; mode?: DisplayMode };

// The scopes a role gets, in v2's order. Customers and receipts are owner/admin data (list_customers_v1 and
// list_accounting_documents_v1 refuse everyone else); the knowledge search will answer from receipts, so it follows them.
export function paletteScopes({ role, allowed }: PaletteAccess): PaletteScope[] {
  const manager = isManager(role);
  return (['all', 'knowledge', 'pages', 'orders', 'products', 'customers', 'receipts'] as const).filter(scope => {
    switch (scope) {
      case 'knowledge': return manager;
      case 'orders': return allowed.includes('orders');
      case 'products': return allowed.includes('products');
      case 'customers': return manager && allowed.includes('customers');
      case 'receipts': return manager && allowed.includes('documents');
      default: return true;
    }
  });
}

// What a row does when chosen. null: shown, but nothing to do yet.
export type PaletteAction =
  | { kind: 'view'; view: View }
  | { kind: 'order'; id: string }
  | { kind: 'command'; command: CommandIntent; view: View | null }
  | { kind: 'ask'; question: string };
export type PaletteEntry = { key: string; icon: IconName; title: string; meta: string; action: PaletteAction | null };
export type PaletteSection = { label: string; entries: PaletteEntry[] };

export type PalettePage = { view: View; label: string; group: string };

type Command = { id: CommandIntent; title: string; meta: string; icon: IconName; view: View | null; may: (access: PaletteAccess) => boolean };
// v2's "Aktionen". Each lands where the work is done and opens it there (commandIntent.ts); nothing is changed from
// the palette itself, so pausing still asks how long in the Bestellannahme panel.
export const PALETTE_COMMANDS: readonly Command[] = [
  { id: 'newProduct', title: 'Neues Produkt anlegen', meta: 'Sortiment', icon: 'plus', view: 'products', may: a => isManager(a.role) && a.allowed.includes('products') },
  { id: 'pauseAcceptance', title: 'Bestellannahme pausieren', meta: 'Betrieb', icon: 'pause', view: null, may: a => canManageOrderAcceptance(a.role ?? null) },
  { id: 'newCoupon', title: 'Coupon erstellen', meta: 'Aktionen', icon: 'promotions', view: 'promotions', may: a => isManager(a.role) && a.allowed.includes('promotions') },
  { id: 'scanReceipt', title: 'Beleg scannen', meta: 'Belege', icon: 'scanReceipt', view: 'documents', may: a => isManager(a.role) && a.allowed.includes('documents') },
  { id: 'inviteMember', title: 'Teammitglied einladen', meta: 'Team', icon: 'invite', view: 'team', may: a => isManager(a.role) && a.allowed.includes('team') },
];

// Example questions for the knowledge search. Choosing one only puts it into the field; the answer card then says
// that the search is not active yet. Never a made-up answer.
export const KNOWLEDGE_EXAMPLES: readonly string[] = [
  'Wie viel Umsatz hatten wir letzte Woche mit Lieferungen?',
  'Welche Produkte enthalten Milch?',
  'Wann können wir den Vertrag mit unserem Getränkelieferanten kündigen?',
  'Was steht in unseren AGB zur Stornierung?',
];

export type OrderHit = Pick<Order, 'id' | 'order_number' | 'customer_name' | 'status' | 'order_type' | 'channel' | 'total_cents' | 'created_at'>;
export type ProductHit = { id: string; name: string; price_cents: number; sku?: string | null; ean?: string | null };
export type CustomerHit = Pick<Customer, 'customerId' | 'name' | 'kind' | 'orders' | 'email' | 'phone'>;
export type ReceiptHit = Pick<AccountingDocument, 'id' | 'supplierName' | 'fileName' | 'documentType' | 'documentDate' | 'createdAt' | 'totalCents' | 'currency'
  | 'category' | 'invoiceNumber'>;
// customers are searched on the server (list_customers_v1 matches name, e-mail and phone) and come for the query given.
export type PaletteRecords = { orders?: OrderHit[]; products?: ProductHit[]; receipts?: ReceiptHit[]; customers?: CustomerHit[] };

// A question goes to the knowledge search, a word to the lists (v2: a question mark at the end or a question word first).
export function isQuestion(query: string) {
  return /\?\s*$|^(wie|was|wann|welche|welcher|welches|warum|wo|wer|zeig|gib)\b/i.test(query.trim());
}

const fold = (text: string) => text.toLocaleLowerCase('de-DE').normalize('NFD').replace(/\p{M}/gu, '');
// Every word of the query occurs in the text, ignoring case and accents ("Nr. 48236", "#48236", "48236 deniz").
export function matchesQuery(text: string, query: string) {
  const words = fold(query.replace(/#/g, ' ')).split(/\s+/).filter(Boolean);
  const haystack = fold(text);
  return words.every(word => haystack.includes(word));
}

const RECORD_LIMIT = 3;
const joinMeta = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

function orderEntry(o: OrderHit, prices: boolean): PaletteEntry {
  return { key: `order:${o.id}`, icon: 'orders', title: `Nr. ${o.order_number} · ${o.customer_name}`,
    meta: joinMeta(statusLabel(o), typeLabel(o), prices && money(o.total_cents)), action: { kind: 'order', id: o.id } };
}
function productEntry(p: ProductHit, prices: boolean): PaletteEntry {
  return { key: `product:${p.id}`, icon: 'products', title: p.name, meta: joinMeta(prices && money(p.price_cents), p.sku), action: { kind: 'view', view: 'products' } };
}
function customerEntry(c: CustomerHit, n: number): PaletteEntry {
  return { key: `customer:${c.customerId ?? `${c.name}:${n}`}`, icon: 'customer', title: c.name,
    meta: joinMeta(`${c.orders} ${c.orders === 1 ? 'Bestellung' : 'Bestellungen'}`, c.kind === 'account' ? 'Kundenkonto' : 'Gast'), action: { kind: 'view', view: 'customers' } };
}
function receiptEntry(d: ReceiptHit, prices: boolean): PaletteEntry {
  return { key: `receipt:${d.id}`, icon: 'documents', title: `${d.documentType ? TYPE_LABELS[d.documentType] : 'Beleg'} · ${d.supplierName ?? d.fileName}`,
    meta: joinMeta(formatDate(d.documentDate ?? d.createdAt), d.category, prices && d.totalCents !== null && formatCents(d.totalCents, d.currency)), action: { kind: 'view', view: 'documents' } };
}

export type PaletteView = {
  scopes: PaletteScope[];
  // The answer card of the knowledge search ("Noch nicht aktiv") for a question.
  answer: boolean;
  // The input shows sparkles instead of the magnifier while the query reads as a question.
  question: boolean;
  sections: PaletteSection[];
  // A query without any row or answer: "Nichts gefunden".
  empty: boolean;
};

export function paletteView({ query, scope, access, pages, records = {} }:
  { query: string; scope: PaletteScope; access: PaletteAccess; pages: readonly PalettePage[]; records?: PaletteRecords }): PaletteView {
  const scopes = paletteScopes(access);
  const active: PaletteScope = scopes.includes(scope) ? scope : 'all';
  const q = query.trim();
  const knowledge = scopes.includes('knowledge');
  const prices = showsPrices(access.role, access.mode);
  const asks = isQuestion(q) || active === 'knowledge';
  const answer = knowledge && q !== '' && asks;
  const sections: PaletteSection[] = [];
  const add = (label: string, entries: PaletteEntry[]) => { if (entries.length) sections.push({ label, entries }); };
  const has = (s: PaletteScope) => scopes.includes(s) && (active === 'all' || active === s);
  if (knowledge && !q) add('Frag dein Unternehmen', KNOWLEDGE_EXAMPLES.map((question, n) => ({ key: `ask:${n}`, icon: 'sparkles', title: question, meta: 'Wissen', action: { kind: 'ask', question } })));
  if (has('pages')) add('Seiten', pages.filter(p => matchesQuery(`${p.label} ${p.group}`, q)).slice(0, q ? 5 : 4)
    .map(p => ({ key: `page:${p.view}`, icon: p.view, title: p.label, meta: p.group, action: { kind: 'view', view: p.view } })));
  if (q) {
    if (has('orders')) add('Bestellungen', (records.orders ?? []).filter(o => matchesQuery(`Nr. ${o.order_number} ${o.customer_name}`, q)).slice(0, RECORD_LIMIT).map(o => orderEntry(o, prices)));
    if (has('products')) add('Produkte', (records.products ?? []).filter(p => matchesQuery([p.name, p.sku, p.ean].filter(Boolean).join(' '), q)).slice(0, RECORD_LIMIT).map(p => productEntry(p, prices)));
    if (has('customers')) add('Kunden', (records.customers ?? []).slice(0, RECORD_LIMIT).map(customerEntry));
    if (has('receipts')) add('Belege', (records.receipts ?? []).filter(d => matchesQuery([d.supplierName, d.fileName, d.invoiceNumber, d.category,
      d.documentType && TYPE_LABELS[d.documentType]].filter(Boolean).join(' '), q)).slice(0, RECORD_LIMIT).map(d => receiptEntry(d, prices)));
  } else if (active === 'all') {
    add('Aktionen', PALETTE_COMMANDS.filter(c => c.may(access))
      .map(c => ({ key: `command:${c.id}`, icon: c.icon, title: c.title, meta: c.meta, action: { kind: 'command', command: c.id, view: c.view } })));
  }
  return { scopes, answer, question: answer, sections, empty: q !== '' && !answer && sections.length === 0 };
}
