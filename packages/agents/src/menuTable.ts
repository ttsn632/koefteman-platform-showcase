// A menu the person gives as a table (pasted from Word or Excel, a Word file the Worker read as text with " | " between
// cells, a Markdown or CSV table): its rows, read here by code, never by the model. Two uses (docs/USTA_SORTIMENT.md
// "Speisekarte als Tabelle"):
// * completeness: after the draft, the rows of the table are compared with the products of the draft, and Usta says
//   plainly "N von M Zeilen übernommen – fehlend: …" when a row is missing or still has no price (sortiment.ts);
// * the purchase price of a row: a column headed KV, EK, Kosten, Einkauf, Einkaufspreis or Wareneinsatz (any case,
//   "EK netto", "KV (brutto)", "Bruttoeinkaufspreis", "KV in €" too) is the purchase price as given, gross or net
//   (costBasis.ts reads which from the header or asks), a column headed Preis, VK, Verkaufspreis or Brutto the gross
//   selling price; so is a "Fester Preis" (Festpreis, fixer Preis, owner's word of 04.11.2026: Wasser, Çay, Red Bull):
//   a row with one keeps that price, the formula is not applied, and its EK is still stored.
// * A column headed Pfand ("Pfand", "Pfand €", "Pfand (brutto)", "Flaschenpfand", owner's decision of 04.11.2026,
//   docs/PFAND.md) is the row's deposit, never a price or a cost: a product gets it as its own field (depositCents,
//   migration 202611032302), "0" or "0,00" means no deposit, an empty cell or "-" says nothing. A product's own row
//   with a price or cost decides its price, whatever number the model wrote (menuDraft.ts): it is the person's text,
//   nothing is made up.
// A column headed Beschreibung, Erklärung ("Erklärung für den Kunden"), Erläuterung or Info is the row's description:
// taken word for word (a claim word in it is taken out by the draft, the rest kept).
// Only a table with a header row naming the product column (Produkt, Name, Artikel, Gericht, Bezeichnung …) counts;
// anything else gives null and the draft is checked as before.

import { cents, MAX_PRICE_CENTS, words } from './catalogText';
import { costWord } from './costBasis';

export interface MenuTableRow { name: string; category?: string; costCents?: number; priceCents?: number; description?: string; depositCents?: number }
// deposit: the table has a Pfand column (its numbers are the rows' depositCents).
export interface MenuTable { rows: MenuTableRow[]; deposit?: true }

export const MAX_TABLE_ROWS = 400;
const NAME_HEADERS = new Set(['produkt', 'produkte', 'produktname', 'name', 'artikel', 'artikelname', 'gericht', 'speise', 'bezeichnung', 'position']);
const CATEGORY_HEADERS = new Set(['kategorie', 'kategorien', 'gruppe', 'warengruppe', 'rubrik']);
const PRICE_WORDS = new Set(['preis', 'preise', 'vk', 'vkpreis', 'verkaufspreis', 'verkauf', 'brutto', 'bruttopreis', 'festpreis', 'fixpreis']);
const DEPOSIT_WORDS = /^(pfand|pfandbetrag|pfandpreis|flaschenpfand|dosenpfand)$/;
const DESCRIPTION_HEADERS = new Set(['beschreibung', 'produktbeschreibung', 'erklärung', 'erklaerung', 'erläuterung', 'info', 'infos', 'details']);

type Column = 'name' | 'category' | 'cost' | 'price' | 'description' | 'deposit' | 'other';
// What a header cell names: "EK (netto)", "KV (brutto)", "KV in €", "Einkaufspreis netto" are the cost; "VK-Preis",
// "Preis €", "Brutto" the price.
export function headerColumn(cell: string): Column {
  const w = words(cell).replace(/\b(ek|vk) preis\b/g, '$1preis').split(' ').filter(Boolean);
  if (!w.length) return 'other';
  if (NAME_HEADERS.has(w.join(''))) return 'name';
  if (CATEGORY_HEADERS.has(w[0])) return 'category';
  // "Pfand", "Pfand (brutto)": never a price or a cost.
  if (w.some(x => DEPOSIT_WORDS.test(x))) return 'deposit';
  if (w.some(x => costWord(x))) return 'cost';
  if (w.some(x => PRICE_WORDS.has(x))) return 'price';
  if (NAME_HEADERS.has(w[0])) return 'name';
  if (DESCRIPTION_HEADERS.has(w[0])) return 'description';
  return 'other';
}

// The separator of a line: tab, "|" (also a Markdown row "| a | b |") or ";", in that order; null when it has none.
const separatorOf = (line: string) => line.includes('\t') ? '\t' : line.includes('|') ? '|' : line.includes(';') ? ';' : null;
// The cells of a line split by sep; null when the line has fewer than two.
function cellsOf(line: string, sep: string): string[] | null {
  const cells = line.split(sep).map(c => c.trim());
  // A Markdown row starts and ends with "|"; otherwise an empty first cell is a merged cell (the category above).
  if (sep === '|' && /^\|.*\|$/.test(line.trim())) { cells.shift(); cells.pop(); }
  return cells.length >= 2 ? cells : null;
}

// One amount of a cell ("2,10", "2,10 €", "€ 2.10", "0,1", "2,-", "2"): in cents within 0,01–1.000 €, else undefined
// (empty, "-", text, or two numbers such as "0,10–0,30").
export function cellCents(cell: string, zero = false): number | undefined {
  const found = cell.replace(/(\d),-/g, '$1').match(/\d+(?:[.,]\d{1,2})?(?!\d)/g);
  if (!found || found.length !== 1) return undefined;
  const value = Number(found[0].replace(',', '.'));
  const c = cents(value, zero);
  return c !== null && c <= MAX_PRICE_CENTS ? c : undefined;
}
// A Pfand cell: 0–100 € ("0,25", "0,25 €", "25 ct" as 0,25 €; "0" is no deposit), else undefined.
export const MAX_DEPOSIT_CENTS = 10000;
export function depositCellCents(cell: string): number | undefined {
  const ct = cell.trim().match(/^(\d{1,4})\s*(?:ct|cent)\.?$/i);
  const c = ct ? Number(ct[1]) : cellCents(cell, true);
  return c !== undefined && c <= MAX_DEPOSIT_CENTS ? c : undefined;
}

// The table of the person's text, or null. Several tables (a repeated header) are read one after the other; a line
// without cells between rows (a heading such as "Soßen") names the category when the table has no category column.
export function menuTableIn(said: string): MenuTable | null {
  const rows: MenuTableRow[] = [];
  let columns: Column[] | null = null;
  let tableSep: string | null = null;
  let heading: string | undefined;
  let lastCategory: string | undefined;
  let deposit = false;
  for (const line of said.split(/\r?\n/)) {
    // Not trimmed before the split: a row pasted from Excel may start with a tab (an empty first cell).
    const trimmed = line.trim();
    if (!trimmed) continue;
    const row = line.replace(/^ +| +$/g, '');
    // After a header, a line is a row only with the header's separator ("Hinweis: Preise gerundet; Soßen extra" under a
    // "|" table is no row); a repeated header may use any.
    const sep: string | null = tableSep && row.includes(tableSep) ? tableSep : separatorOf(row);
    const cells = sep ? cellsOf(row, sep) : null;
    if (!cells) {
      if (columns && !columns.includes('category') && trimmed.length <= 60 && !/\d/.test(trimmed)) heading = trimmed.replace(/[:：]$/, '').trim();
      continue;
    }
    if (cells.every(c => /^:?-{2,}:?$/.test(c) || c === '')) continue;
    const kinds = cells.map(headerColumn);
    if (kinds.filter(k => k === 'name').length === 1 && kinds.some(k => k === 'category' || k === 'cost' || k === 'price')) {
      columns = kinds; tableSep = sep; heading = undefined; lastCategory = undefined;
      if (kinds.includes('deposit')) deposit = true;
      continue;
    }
    if (!columns || sep !== tableSep) continue;
    const at = (k: Column) => { const i = columns!.indexOf(k); return i >= 0 ? (cells[i] ?? '').trim() : ''; };
    const name = at('name').replace(/\s+/g, ' ');
    if (!name || !/\p{L}/u.test(name)) continue;
    const categoryCell = at('category');
    if (categoryCell) lastCategory = categoryCell;
    const category = columns.includes('category') ? lastCategory : heading;
    const costCents = columns.includes('cost') ? cellCents(at('cost')) : undefined;
    const priceCents = columns.includes('price') ? cellCents(at('price')) : undefined;
    const description = at('description').replace(/\s+/g, ' ');
    const depositCents = columns.includes('deposit') ? depositCellCents(at('deposit')) : undefined;
    rows.push({ name, ...(category ? { category } : {}), ...(costCents !== undefined ? { costCents } : {}), ...(priceCents !== undefined ? { priceCents } : {}),
      ...(description ? { description } : {}), ...(depositCents !== undefined ? { depositCents } : {}) });
    if (rows.length >= MAX_TABLE_ROWS) break;
  }
  return rows.length >= 2 ? { rows, ...(deposit ? { deposit: true as const } : {}) } : null;
}

// An allergen list as a table ("Kategorie | Produkt | Allergene", docs/USTA_SORTIMENT.md "Allergene"): a header row with
// a product column, an allergen column and no cost or price column. It is no menu: sortiment.ts reads it without the
// menu-table hint, the coverage and the parts.
const ALLERGEN_HEADERS = new Set(['allergene', 'allergen', 'kennzeichnung', 'kennzeichnungen']);
export function allergenTableIn(said: string): boolean {
  return said.split(/\r?\n/).some(line => {
    const row = line.replace(/^ +| +$/g, '');
    const sep = separatorOf(row);
    const cells = sep ? cellsOf(row, sep) : null;
    if (!cells) return false;
    const kinds = cells.map(headerColumn);
    return kinds.filter(k => k === 'name').length === 1 && !kinds.some(k => k === 'cost' || k === 'price')
      && cells.some(c => ALLERGEN_HEADERS.has(words(c).split(' ')[0]));
  });
}

// The key of a product name: its letters and digits, any case ("Cola 0,33l" and "cola 0,33 l" are one). The rows of a
// table, the parts of a draft (mergeDraftParts) and the coverage compare names by it.
export const tableKey = (name: string) => words(name).replace(/ /g, '');
// The row of a product name (by tableKey), first match.
export function tableRowOf(table: MenuTable | null | undefined, name: string): MenuTableRow | undefined {
  if (!table) return undefined;
  const key = tableKey(name);
  return key ? table.rows.find(r => tableKey(r.name) === key) : undefined;
}
