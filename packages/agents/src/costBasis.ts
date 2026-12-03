// Gross or net: what the purchase prices (EK) the person names are (docs/USTA_SORTIMENT.md "Einkaufspreis brutto oder
// netto"). The owner's word of 04.11.2026: "du musst ... den bruttopreis nehmen für wareneinsatz, da wir die
// bruttopreise vom Zulieferer bekommen". A gross EK goes into the price formula as given, no VAT added on top (a net
// one is made gross first, priceFormula.ts); the product stores the net purchase price, the gross EK without the VAT of
// the purchase (priceFormula.ts netFromGross: food 7 %, drinks 19 %, milk drinks 7 %, vatRule.ts).
// Read here by code, never by the model, from the person's own messages, the newest that says it first:
// * a cell or line naming the purchase price together with brutto or netto: a table header "KV (brutto)", "EK netto",
//   "Brutto-EK", "Bruttoeinkaufspreis", a sentence "KV ist der Netto-Einkaufspreis", "Einkaufspreise inkl. MwSt.";
//   a header cell "Brutto" alone is the selling price (menuTable.ts), not the EK;
// * a short answer without a number ("brutto", "Die sind netto"): the answer to Usta's one question (COST_BASIS_QUESTION).
// Nothing found: null; a menu draft then asks once before it prices anything from an EK (menuDraft.ts), a single
// proposal takes the EK as gross (sortiment.ts); the admin keeps the answer for the rest of the conversation.

import { words } from './catalogText';

export type CostBasis = 'gross' | 'net';

// The words of a purchase price column or statement (menuTable.ts headerColumn uses them too).
export const COST_WORDS = new Set(['kv', 'ek', 'ekpreis', 'ekpreise', 'kvpreis', 'kvpreise', 'kosten', 'einkauf', 'einkaufspreis', 'einkaufspreise', 'einkaufskosten', 'wareneinsatz', 'warenkosten']);
const BASIS_PREFIX = /^(brutto|netto)(.+)$/;
const BASIS_SUFFIX = /^(.+?)(brutto|netto)$/;

// A word naming the purchase price, also joined with brutto/netto ("bruttoek", "nettoeinkaufspreis", "ekbrutto"); with
// the basis it carries.
export function costWord(w: string): { basis: CostBasis | null } | null {
  if (COST_WORDS.has(w)) return { basis: null };
  const pre = BASIS_PREFIX.exec(w), suf = BASIS_SUFFIX.exec(w);
  if (pre && COST_WORDS.has(pre[2])) return { basis: pre[1] === 'brutto' ? 'gross' : 'net' };
  if (suf && COST_WORDS.has(suf[1])) return { basis: suf[2] === 'brutto' ? 'gross' : 'net' };
  return null;
}

// What a marker word says: brutto/netto, or "inkl./inklusive/mit MwSt." (gross), "ohne/zzgl./exkl. MwSt." (net).
const TAX_WORDS = new Set(['mwst', 'ust', 'mehrwertsteuer', 'umsatzsteuer', 'steuer']);
const GROSS_BEFORE_TAX = new Set(['inkl', 'inklusive', 'incl', 'mit']);
const NET_BEFORE_TAX = new Set(['ohne', 'zzgl', 'zuzüglich', 'exkl', 'exklusive', 'excl']);
function markerAt(w: string[], i: number): CostBasis | null {
  if (w[i] === 'brutto') return 'gross';
  if (w[i] === 'netto') return 'net';
  if (TAX_WORDS.has(w[i + 1] ?? '')) {
    if (GROSS_BEFORE_TAX.has(w[i])) return 'gross';
    if (NET_BEFORE_TAX.has(w[i])) return 'net';
  }
  return null;
}

// The basis one piece of text (a table cell, or a line without cells) states for the purchase price: a cost word with
// brutto/netto in it or a marker at most NEAR words away, with no selling-price word between them (nor an amount, unless
// the marker follows the cost's own amount: "EK 0,80 € netto") and no
// selling-price word nearer to the marker ("VK brutto 8,50, KV 2,00" names no basis for the KV); null when it says none
// or both.
const NEAR = 4;
const SELLING_WORDS = new Set(['preis', 'preise', 'vk', 'vkpreis', 'verkaufspreis', 'verkaufspreise', 'verkauf', 'bruttopreis', 'nettopreis', 'festpreis', 'fixpreis']);
const isSellingOrAmount = (x: string) => SELLING_WORDS.has(x) || /^\d/.test(x);
const tokens = (text: string) =>
  words(text.toLocaleLowerCase('de').replace(/\b(ek|kv)(?:\s*-\s*|\s+)(preise?)\b/g, '$1$2')).split(' ').filter(Boolean);
function segmentBasis(segment: string): CostBasis | null {
  const w = tokens(segment);
  const found = new Set<CostBasis>();
  w.forEach((x, i) => {
    const cost = costWord(x);
    if (!cost) return;
    if (cost.basis) { found.add(cost.basis); return; }
    for (let j = Math.max(0, i - NEAR); j <= Math.min(w.length - 1, i + NEAR); j++) {
      const m = j === i ? null : markerAt(w, j);
      if (!m) continue;
      const d = Math.abs(j - i);
      if (w.slice(Math.min(i, j) + 1, Math.max(i, j)).some(j > i ? (x => SELLING_WORDS.has(x)) : isSellingOrAmount)) continue;
      if (w.some((x, k) => SELLING_WORDS.has(x) && Math.abs(k - j) < d)) continue;
      found.add(m);
    }
  });
  return found.size === 1 ? [...found][0] : null;
}

// The basis one message of the person states, or null: its last line that says one (a table row is split into its
// cells at |, tab, ; or a run of spaces of aligned columns, so "Produkt | Brutto | KV" names no basis for the KV; a line
// without cells into its clauses at a comma or sentence end, so "Spalten: Name, EK, Preis brutto" names none either);
// else, for a short message without a number, a question mark, cells or a selling-price word, the answer "brutto" or
// "netto" alone ("EK: brutto").
const SHORT_ANSWER = 80;
const CELL = /[|\t;]| {2,}/;
const CLAUSE = /,\s+|(?<!\b(?:inkl|incl|zzgl|exkl|excl))\.(?:\s+|$)|[:!?]/;
export function messageCostBasis(message: string): CostBasis | null {
  let basis: CostBasis | null = null;
  for (const line of message.split(/\r?\n/)) {
    const cells = line.split(CELL.test(line) ? CELL : CLAUSE);
    const said = new Set(cells.map(segmentBasis).filter((b): b is CostBasis => !!b));
    if (said.size === 1) basis = [...said][0];
  }
  if (basis) return basis;
  const trimmed = message.trim();
  const w = tokens(trimmed);
  if (trimmed.length > SHORT_ANSWER || /[\d?]/.test(trimmed) || CELL.test(trimmed)) return null;
  if (w.some(x => SELLING_WORDS.has(x))) return null;
  const gross = w.includes('brutto'), net = w.includes('netto');
  return gross !== net ? (gross ? 'gross' : 'net') : null;
}

// The basis of the conversation: the newest of the person's messages (oldest first) that states one, else null.
export function costBasisIn(messages: readonly string[]): CostBasis | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const b = messageCostBasis(messages[i]);
    if (b) return b;
  }
  return null;
}

// Usta's one question when the person names purchase prices without saying which (sortiment.ts, menuDraft.ts), and the
// one-click answers under it (the admin sends them as the person's next message).
export const COST_BASIS_QUESTION = 'Sind deine Einkaufspreise (EK) brutto, also inklusive MwSt. wie vom Lieferanten, oder netto? Bitte kurz antworten, dann rechne ich die Preise aus dem EK.';
export const COST_BASIS_REPLIES = ['EK sind brutto', 'EK sind netto'] as const;
export const costBasisLabel = (b: CostBasis) => b === 'gross' ? 'brutto' : 'netto';
