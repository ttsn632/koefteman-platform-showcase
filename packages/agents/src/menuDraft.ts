// Usta in Sortiment, S2 (docs/USTA_SORTIMENT.md): a whole menu from the person's text as a DRAFT. The model gives the
// draft as one tool call (propose_menu_draft), a large menu in parts (merged here); this module checks it and turns it into the same proposals as a single
// change (agent_proposals): new categories, new products (VAT 7/19 or open with a question), existing products of the
// same name changed, moved, listed or restored, option groups for sizes and extras, and, when the text is the complete
// new menu, "alte Produkte archivieren" per old category. Nothing runs here: the person accepts per category or all.
// Rules (checked here, again in record_agent_proposals_v1, and once more on accept):
// * Names as the person wrote them; a health/allergen/diet word only when the person wrote that name.
// * Every price must appear in the person's text (sizes: each size's price); nothing is made up. Instead of a price the
//   person may name the net purchase price (EK, costEuro), again verbatim from the text: the price is then computed here
//   with the tenant's price formula (priceFormula.ts, the VAT from the rule of vatRule.ts) and the row carries the
//   calculation line; the model never calculates. A product with neither (or whose VAT the formula still needs) stays
//   in the draft as "Preis offen" with a question (open), never silently dropped; a price or EK the text does not
//   contain is named in dropped as well. A new category is proposed only when one of its products is (or it has none).
// * A description only word for word from the text (joiners such as "und", "&", "mit" do not count), else it is left
//   out and named. A claim word in it ("vegetarisch", owner's word of 03.11.2026, option a) is taken out, the rest is
//   kept, and the removed words are named (claim_removed, catalogText.ts withoutClaims). A description that seems to
//   carry allergen information is kept whole with allergenHint (the person chooses on the row, catalogText.ts).
// * Allergens and additives are never part of the draft: every new product is "Allergene offen".
// * Nothing is ever deleted; products still used as an option are not proposed for archiving (named instead).
// Everything left out is named with its reason (dropped) for the hint under the answer.
// * A large menu may come in parts (several propose_menu_draft calls, continues: true until the last; sortiment.ts asks
//   for the next part): mergeDraftParts joins them into one draft before the checks, so it stays one change.
// * A menu given as a table (menuTable.ts): a product's own row with a price or an EK (column KV, EK, Kosten,
//   Einkauf …) decides its price, whatever number the model wrote; entries names every row the draft
//   holds with a price, for the check "N von M Zeilen übernommen" (tableCoverage). A table of an earlier message
//   (sortiment.ts keeps it across the conversation) still supplies its rows, but a number or description the current
//   message states wins.
// * Gross or net EK (costBasis.ts, owner's word of 04.11.2026): a gross EK goes into the formula as given (no VAT
//   added again), a net one is made gross first (priceFormula.ts), the product stores the net purchase price (the gross EK without the VAT of the purchase,
//   the product's rate) and the row names both (costGrossCents; the calculation line starts "EK brutto"). While the person has not said
//   which (context.costBasis 'unknown'), a product with an EK stays "Preis offen" (cost_basis_needed) and the draft asks
//   once (COST_BASIS_QUESTION).

import { CLAIM, cents, euro, folded, inText, isObj, MAX_DESCRIPTION_LENGTH, MAX_PRICE_CENTS, priceInText, sameName, slugify, text, withoutClaims, allergenHint, type Obj } from './catalogText';
import type { AgentTool } from './model';
import type { DroppedProposal, SortimentContext, SortimentProduct, SortimentProposal } from './sortiment';
import { DEFAULT_PRICE_FORMULA, netFromGross, suggestPrice } from './priceFormula';
import { COST_BASIS_QUESTION } from './costBasis';
import { tableKey, tableRowOf, type MenuTable, type MenuTableRow } from './menuTable';

export const MAX_DRAFT_PROPOSALS = 250;
// Pfand (owner's decision of 04.11.2026, docs/PFAND.md): never part of a price or an EK. A Pfand column of a table
// (menuTable.ts) gives each product its deposit (depositCents on the new product, or a change of an existing one); a
// menu that names Pfand only in its text says once where the deposit goes.
export const DEPOSIT_NOTE = 'Pfand lese ich aus einer Spalte „Pfand“ der Tabelle; hier stand keine. Das Pfand bitte im Produkt unter „Pfand (€)“ eintragen oder die Karte als Tabelle mit Spalte „Pfand“ schicken.';
export const MAX_DRAFT_QUESTIONS = 12;
const MAX_ARCHIVE_BATCH = 300;

const NAME = { type: 'string', description: 'Genau wie im Text der Person.' };
const PRICED = (description: string) => ({
  type: 'object',
  properties: { name: NAME, priceEuro: { type: 'number', description } },
  required: ['name', 'priceEuro'],
  additionalProperties: false,
});
const COST = { type: 'number', description: 'Einkaufspreis (EK, brutto oder netto) in Euro genau wie im Text, nur wenn dort statt des Verkaufspreises der EK steht: Das System rechnet den Preis nach der Preisformel (braucht taxRate). Nie selbst rechnen.' };

export const PROPOSE_MENU_DRAFT_TOOL: AgentTool = {
  name: 'propose_menu_draft',
  description: 'Entwurf einer Speisekarte aus dem Text der Person (ganze Karte oder mehrere Kategorien): Kategorien, Produkte mit Verkaufspreis (brutto) oder Einkaufspreis (EK; das System rechnet dann den Preis), Beschreibung, Größen, Optionsgruppen (Extras, Soßen), MwSt.-Vorschlag. Produkte ohne Preis und ohne EK kommen ohne beides in den Entwurf („Preis offen“). Führt nichts aus: Die Person nimmt den Entwurf je Kategorie oder ganz an.',
  inputSchema: {
    type: 'object',
    properties: {
      continues: { type: 'boolean', description: 'true, wenn nach diesem Aufruf noch ein Teil des Entwurfs folgt (große Karte in Teilen, je Teil höchstens 40 Produkte): Das System fragt nach dem nächsten Teil und fügt alle Teile zu einem Entwurf zusammen. Beim letzten Teil weglassen.' },
      replacesMenu: { type: 'boolean', description: 'true nur, wenn die Person sagt, dass dies die komplette neue Speisekarte ist: Dann werden die bisherigen Produkte, die im Entwurf fehlen, zum Archivieren vorgeschlagen.' },
      categories: {
        type: 'array',
        description: 'Kategorien in der Reihenfolge der Karte.',
        items: {
          type: 'object',
          properties: {
            name: NAME,
            products: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: NAME,
                  priceEuro: { type: 'number', description: 'Bruttopreis (Verkaufspreis) genau wie im Text; bei Größen der Preis der kleinsten Größe. Weglassen, wenn im Text nur der EK oder gar kein Preis steht.' },
                  costEuro: COST,
                  description: { type: 'string', description: 'Steht im Text eine Beschreibung des Produkts (z. B. Spalte Beschreibung, Erklärung oder Zutaten, oder der Text unter dem Namen), übernimm sie für jedes Produkt wörtlich; nur wenn keine dasteht, weglassen. Bei einer Tabelle mit Beschreibungsspalte darfst du sie weglassen: Das System übernimmt sie je Zeile selbst. Nichts hinzufügen; ein Wort wie „vegetarisch“ in der Beschreibung der Person nimmt das System heraus.' },
                  taxRate: { type: 'integer', enum: [7, 19], description: 'MwSt.-Vorschlag; weglassen, wenn unklar.' },
                  taxNote: { type: 'string', description: 'Kurz der Grund des MwSt.-Vorschlags, oder die Frage, wenn unklar.' },
                  sizes: { type: 'array', description: 'Nur bei mindestens zwei Größen: jede mit ihrem Bruttopreis oder EK laut Text.', items: {
                    type: 'object',
                    properties: { name: NAME, priceEuro: { type: 'number', description: 'Bruttopreis dieser Größe laut Text.' }, costEuro: COST },
                    required: ['name'],
                    additionalProperties: false,
                  } },
                },
                required: ['name'],
                additionalProperties: false,
              },
            },
          },
          required: ['name', 'products'],
          additionalProperties: false,
        },
      },
      optionGroups: {
        type: 'array',
        description: 'Extras, Soßen, Beilagen zur Wahl usw. (keine Größen: die stehen beim Produkt).',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'z. B. „Extras“, „Soße wählen“.' },
            required: { type: 'boolean', description: 'Muss der Gast wählen?' },
            maxSelections: { type: 'integer', description: '1: nur eine Auswahl; weglassen: beliebig viele.' },
            items: { type: 'array', items: PRICED('Aufpreis laut Text, 0 ohne Aufpreis.') },
            products: { type: 'array', items: { type: 'string' }, description: 'Bei welchen Produkten die Gruppe angeboten wird: Namen aus dem Entwurf oder Kennungen (P…).' },
          },
          required: ['name', 'required', 'items', 'products'],
          additionalProperties: false,
        },
      },
      questions: { type: 'array', items: { type: 'string' }, description: 'Offene Fragen an die Person, z. B. unklare MwSt. (fehlende Preise fragt das System selbst).' },
    },
    required: ['categories'],
    additionalProperties: false,
  },
};

export const PROPOSE_ARCHIVE_TOOL: AgentTool = {
  name: 'propose_product_archive',
  description: 'Schlägt vor, bestehende Produkte zu archivieren: aus dem Shop und aus der Produktliste, nichts wird gelöscht, jederzeit wiederherstellbar. Führt nichts aus.',
  inputSchema: {
    type: 'object',
    properties: { products: { type: 'array', items: { type: 'string' }, description: 'Kennungen der Produkte (P…).' } },
    required: ['products'],
    additionalProperties: false,
  },
};

// A product of the draft without a usable price ("Preis offen"): shown in the draft, not stored as a proposal, asked
// for in questions. reason: no price and no EK in the text (price_missing), a price or EK the text does not contain
// (price_not_in_text, cost_not_in_text), the EK given but the VAT the formula needs open (tax_needed), a price outside
// 0,01–1.000 € (invalid_price), an EK while it is open whether EKs are gross or net (cost_basis_needed). currentCents:
// the price of the existing product of that name.
export type OpenPriceReason = 'price_missing' | 'price_not_in_text' | 'cost_not_in_text' | 'tax_needed' | 'invalid_price' | 'cost_basis_needed';
export interface OpenPrice { name: string; category: string; reason: OpenPriceReason; currentCents?: number; taxNote?: string }
export const MAX_OPEN_PRICES = 250;
// entries: every name the draft holds with a price (products, "<product> <size>", option items), for tableCoverage.
export interface MenuDraftResult { proposals: SortimentProposal[]; dropped: DroppedProposal[]; questions: string[]; replacesMenu: boolean; open: OpenPrice[]; entries: string[] }
type Restore = (value: string) => string | null;

const list = (v: unknown): Obj[] => (Array.isArray(v) ? v : []).filter(isObj);
const NO_CATEGORY = 'Ohne Kategorie';
// A question names at most what fits in 240 characters (the admin keeps questions up to that length).
const MAX_QUESTION_LENGTH = 240;
function namesFitting(names: string[], head: string, tail: string): string {
  const quoted = names.map(n => `„${n}“`);
  for (let k = quoted.length; k >= 1; k--) {
    const more = quoted.length - k;
    const line = `${head}${quoted.slice(0, k).join(', ')}${more ? ` und ${more} weitere` : ''}${tail}`;
    if (line.length <= MAX_QUESTION_LENGTH) return line;
  }
  return `${head}${names.length} Produkte${tail}`.slice(0, MAX_QUESTION_LENGTH);
}

// "alte Produkte archivieren": one proposal per old category (at most 300 products each). Products still offered as
// an option are kept out and named in a question.
function archiveProposals(products: SortimentProduct[], context: SortimentContext, questions: string[]): SortimentProposal[] {
  const kept = products.filter(p => p.isOption);
  if (kept.length) questions.push(`${kept.length === 1 ? '1 Produkt bleibt' : `${kept.length} Produkte bleiben`}, weil ${kept.length === 1 ? 'es' : 'sie'} noch als Option genutzt ${kept.length === 1 ? 'wird' : 'werden'}: ${kept.slice(0, 10).map(p => `„${p.name}“`).join(', ')}${kept.length > 10 ? ' …' : ''}. Bei Bedarf unter Extras & Optionen lösen und dann archivieren.`);
  const byCategory = new Map<string, SortimentProduct[]>();
  const categoryName = new Map([...context.categories.values()].map(c => [c.id, c.name]));
  for (const p of products.filter(x => !x.isOption)) {
    const key = (p.categoryId && categoryName.get(p.categoryId)) || NO_CATEGORY;
    byCategory.set(key, [...(byCategory.get(key) ?? []), p]);
  }
  const out: SortimentProposal[] = [];
  for (const [name, items] of byCategory) {
    for (let i = 0; i < items.length; i += MAX_ARCHIVE_BATCH) {
      out.push({ kind: 'product.archive', payload: { productIds: items.slice(i, i + MAX_ARCHIVE_BATCH).map(p => p.id), categoryName: name } });
    }
  }
  return out;
}

// The parts of a draft (several propose_menu_draft calls of one answer) as one draft: categories of the same name
// joined in the order they first come, a product a later part repeats (same tableKey) replacing the earlier one in its
// place (a part asked again corrects a product left "Preis offen"; a category of the later part that only held such
// replacements is not added), option groups and questions of every part,
// replacesMenu when a part says so.
export function mergeDraftParts(inputs: unknown[]): Obj {
  const categories: Array<{ name: unknown; products: Obj[] }> = [];
  const optionGroups: Obj[] = [];
  const questions: unknown[] = [];
  const placed = new Map<string, { products: Obj[]; index: number; part: number }>();
  let replacesMenu = false;
  for (const [part, input] of inputs.filter(isObj).entries()) {
    if (input.replacesMenu === true) replacesMenu = true;
    for (const c of list(input.categories)) {
      const key = typeof c.name === 'string' ? folded(c.name) : '';
      let target = key ? categories.find(x => typeof x.name === 'string' && folded(x.name) === key) : undefined;
      const fresh = !target;
      if (!target) target = { name: c.name, products: [] };
      for (const p of list(c.products)) {
        const k = typeof p.name === 'string' ? tableKey(p.name) : '';
        const at = k ? placed.get(k) : undefined;
        if (at && at.part < part) { at.products[at.index] = p; at.part = part; continue; }
        if (k && !at) placed.set(k, { products: target.products, index: target.products.length, part });
        target.products.push(p);
      }
      if (fresh && (target.products.length || !list(c.products).length)) categories.push(target);
    }
    optionGroups.push(...list(input.optionGroups));
    if (Array.isArray(input.questions)) questions.push(...input.questions);
  }
  return { categories, optionGroups, questions, replacesMenu };
}

// The rows of a table against the draft: taken = rows the draft holds with a price; missing = the others, open when the
// draft keeps them as "Preis offen" (else they are not in the draft at all).
export interface TableCoverage { rows: number; taken: number; missing: Array<{ name: string; open: boolean }> }
export function tableCoverage(table: MenuTable, entries: string[], open: OpenPrice[]): TableCoverage {
  const have = new Set(entries.map(tableKey));
  const opened = new Set(open.map(o => tableKey(o.name)));
  const missing = table.rows.filter(r => !have.has(tableKey(r.name))).map(r => ({ name: r.name, open: opened.has(tableKey(r.name)) }));
  return { rows: table.rows.length, taken: table.rows.length - missing.length, missing };
}

// propose_product_archive calls: references of this context, not archived yet, each once; per category.
export function archiveFrom(calls: Array<{ input: unknown }>, context: SortimentContext): { proposals: SortimentProposal[]; dropped: DroppedProposal[]; questions: string[] } {
  const dropped: DroppedProposal[] = [];
  const chosen = new Map<string, SortimentProduct>();
  for (const call of calls) {
    if (!isObj(call.input) || !Array.isArray(call.input.products)) { dropped.push({ item: '', reason: 'invalid_proposal' }); continue; }
    for (const ref of call.input.products) {
      const p = typeof ref === 'string' ? context.products.get(ref.trim().toUpperCase()) : undefined;
      if (!p) { dropped.push({ item: text(ref, 40), reason: 'unknown_product' }); continue; }
      if (p.isArchived) { dropped.push({ item: p.name, reason: 'no_change' }); continue; }
      chosen.set(p.id, p);
    }
  }
  const questions: string[] = [];
  return { proposals: archiveProposals([...chosen.values()], context, questions), dropped, questions };
}

// The model's draft (the input of propose_menu_draft) checked against the catalog and the person's text.
// restore: real values back into a string the model wrote (null: unknown placeholder); said: what the person wrote;
// table: the table of the person's message (menuTable.ts), if any. current: set when the table is from an EARLIER
// message (pinned, sortiment.ts) — the current message; a price, EK or description the model gives that the current
// message states then wins over the old row (the person corrects it), otherwise the row decides as before.
export function menuDraftFrom(input: unknown, context: SortimentContext, restore: Restore = v => v, said = '', table: MenuTable | null = null,
  current?: string): MenuDraftResult {
  const draft = isObj(input) ? input : {};
  const dropped: DroppedProposal[] = [];
  const questions: string[] = [];
  const person = folded(said);
  const name = (v: unknown, max: number) => { const t = text(v, max + 1); const r = t ? restore(t) : null; return r && r.length <= max ? r : null; };
  const invented = (n: string) => CLAIM.test(n) && !person.includes(folded(n));
  const fromText = (d: string) => inText(d, said);
  // The row of a product or size for its price and EK: with an earlier table, none when the current message states the
  // model's number (the row's description still counts).
  const restated = (item: Obj) => current !== undefined && [item.priceEuro, item.costEuro].some(v => { const c = cents(v); return c !== null && priceInText(c, current); });
  const rowFor = (item: Obj, n: string) => restated(item) ? undefined : tableRowOf(table, n);
  const existing = [...context.products.values()];
  const findProduct = (n: string) => existing.find(p => sameName(p.name, n));
  const groupExists = (n: string) => context.optionGroups.some(g => sameName(g, n));

  // New categories in the order of the draft; proposed when one of their products is, or when the draft gives none.
  const pendingCategories: Array<{ name: string; hasProducts: boolean; used: boolean }> = [];
  const creates: SortimentProposal[] = [];
  const updates: SortimentProposal[] = [];
  const groups: SortimentProposal[] = [];
  // Formula prices of existing products (optional, own batch): after everything else, so the limit cuts them first.
  const optional: SortimentProposal[] = [];
  // A 'base' bundle names the sizes of its group with their gross prices, once the size names are known.
  const baseBundles: Array<{ items: Array<{ name: string }>; cents: number[]; sizes: { items: Array<{ name: string; priceCents: number }> } }> = [];
  const newCategories: string[] = [];
  // Every product name of the draft (new and existing), and every option name (sizes, extras): kept from archiving.
  const named: string[] = [];
  const optionNames: string[] = [];
  const offered = new Map<string, { id?: string; name: string }>();
  const groupNames: string[] = [];
  const taxOpen: string[] = [];
  const open: OpenPrice[] = [];
  const entries: string[] = [];
  const formula = context.formula ?? DEFAULT_PRICE_FORMULA;
  const gross = context.costBasis === 'gross';
  // An EK of a product or size: its row's, or one the model gave (0 or null is none).
  const hasCost = (item: Obj, row?: MenuTableRow) => row?.costCents !== undefined || (item.costEuro !== undefined && item.costEuro !== null && item.costEuro !== 0);
  // The price of a product or size: a table row with a number decides (its gross price, else the price from its EK; a
  // number the model wrote is then never used, it may be another row's or one of a description), else the gross price
  // as written, else the price from the model's EK as written (the tenant's formula with the VAT rate), else why it
  // stays open. Any EK above 0 is priced (0,10 € → 0,50 €, priceFormula.ts); there is no lower bound.
  const priceOf = (item: Obj, rate: number | undefined, row?: MenuTableRow): { cents: number; line?: string } | { open: OpenPriceReason } => {
    if (row?.priceCents !== undefined) return { cents: row.priceCents };
    // 0 or null stands for "no price" (a model's placeholder), never for a free product.
    const named = (v: unknown) => v !== undefined && v !== null && v !== 0;
    const given = named(item.priceEuro);
    const stated = given ? cents(item.priceEuro) : null;
    if (row?.costCents === undefined && stated !== null && priceInText(stated, said)) return { cents: stated };
    let cost: number | null;
    if (row?.costCents !== undefined) cost = row.costCents;
    else if (named(item.costEuro)) {
      cost = cents(item.costEuro);
      if (cost === null) return { open: 'invalid_price' };
      if (!priceInText(cost, said)) return { open: 'cost_not_in_text' };
    } else if (!given) return { open: 'price_missing' };
    else return { open: stated === null ? 'invalid_price' : 'price_not_in_text' };
    if (rate !== 7 && rate !== 19) return { open: 'tax_needed' };
    const calc = suggestPrice(cost, rate, formula, gross ? 'EK brutto' : 'EK', gross);
    return calc && calc.priceCents <= MAX_PRICE_CENTS ? { cents: calc.priceCents, line: calc.line } : { open: 'invalid_price' };
  };
  // A size is an option product taxed at its product's rate (rate undefined: chosen on accept). As on accept
  // (accept_agent_proposal_v1), a product holds a name when its name or its slug matches; the name is free when no
  // product of the draft holds it and every holder is an option-only product of that name and rate, or there is none
  // and the draft uses it (by slug) at most with that name and rate. The bare name ("groß") first (rate known), then
  // per product ("Cola groß"), then "Cola groß (Größe)", "Cola groß (Größe 2)" …
  const sized: Array<{ items: Array<{ name: string; priceCents: number }>; product: string; rate: number | undefined }> = [];
  const sizeUses = new Map<string, { name: string; rate: number | undefined }>();
  const freeName = (n: string, rate: number | undefined) => {
    const slug = slugify(n);
    if (!slug || named.some(x => sameName(x, n) || slugify(x) === slug)) return false;
    const holders = existing.filter(p => sameName(p.name, n) || p.slug === slug);
    if (holders.length) return holders.every(p => rate !== undefined && folded(p.name) === folded(n) && !p.isAvailable && !p.isArchived && p.taxRate === rate);
    const use = sizeUses.get(slug);
    return !use || (rate !== undefined && use.rate === rate && folded(use.name) === folded(n));
  };
  const sizeName = (size: string, product: string, rate: number | undefined) => {
    const base = `${product} ${size}`.slice(0, 120);
    const suffixed = (i: number) => { const suffix = i < 2 ? ' (Größe)' : ` (Größe ${i})`; return `${base.slice(0, 120 - suffix.length)}${suffix}`; };
    let n = [...(rate !== undefined ? [size] : []), base].find(c => freeName(c, rate));
    for (let i = 1; !n; i++) if (freeName(suffixed(i), rate)) n = suffixed(i);
    sizeUses.set(slugify(n)!, { name: n, rate });
    return n;
  };

  for (const c of list(draft.categories)) {
    const products = list(c.products);
    const cn = name(c.name, 60);
    if (!cn || invented(cn)) {
      dropped.push({ item: cn ?? text(c.name, 60), reason: cn ? 'claim' : 'invalid_proposal' });
      for (const p of products) dropped.push({ item: text(p.name, 120), reason: 'unknown_category' });
      continue;
    }
    const known = [...context.categories.values()].find(x => sameName(x.name, cn));
    let category: { categoryId: string } | { categoryName: string };
    let pending: (typeof pendingCategories)[number] | undefined;
    if (known) category = { categoryId: known.id };
    else {
      const proposed = newCategories.find(x => sameName(x, cn));
      if (!proposed) { newCategories.push(cn); pendingCategories.push({ name: cn, hasProducts: false, used: false }); }
      pending = pendingCategories.find(x => sameName(x.name, proposed ?? cn))!;
      if (products.length) pending.hasProducts = true;
      category = { categoryName: proposed ?? cn };
    }
    const categoryLabel = known ? known.name : (category as { categoryName: string }).categoryName;
    for (const p of products) {
      const pn = name(p.name, 120);
      const drop = (reason: DroppedProposal['reason']) => dropped.push({ item: pn ?? text(p.name, 120), reason });
      if (!pn) { drop('invalid_proposal'); continue; }
      if (invented(pn)) { drop('claim'); continue; }
      if (named.some(n => sameName(n, pn))) { drop('duplicate'); continue; }
      const rawSizes = list(p.sizes);
      const isSized = rawSizes.length >= 2;
      const sizeNames = rawSizes.map(s => name(s.name, 120));
      if (isSized && sizeNames.some(n => !n)) { drop('invalid_price'); continue; }
      if (isSized && sizeNames.some(n => invented(n!))) { drop('claim'); continue; }
      if (isSized && new Set(sizeNames.map(n => folded(n!))).size !== sizeNames.length) { drop('invalid_proposal'); continue; }
      const tax = p.taxRate === 7 || p.taxRate === 19 ? p.taxRate : undefined;
      const noteText = name(p.taxNote, 160);
      const taxNote = noteText && !CLAIM.test(noteText) ? noteText : undefined;
      // An existing product is matched by its name (any case); two of that name: asked, never guessed.
      if (existing.filter(x => sameName(x.name, pn)).length > 1) {
        named.push(pn);
        questions.push(`„${pn}“ gibt es mehrmals im Sortiment – bitte dort von Hand ergänzen oder einen eindeutigen Namen nennen.`);
        continue;
      }
      const match = findProduct(pn);
      // tableRow: the product's row (its description); row: the row for its numbers (none when restated).
      const tableRow = isSized ? undefined : tableRowOf(table, pn);
      const row = isSized ? undefined : rowFor(p, pn);
      // The formula takes the stored rate of an existing product (never the suggestion), else the suggested one.
      const rate = match ? (match.taxRate === 7 || match.taxRate === 19 ? match.taxRate : undefined) : tax;
      // An EK while gross or net is still open: asked once for the whole draft, nothing priced or stored from it.
      if (context.costBasis === 'unknown' && (isSized ? rawSizes.some((s, i) => hasCost(s, rowFor(s, `${pn} ${sizeNames[i]}`))) : hasCost(p, row))) {
        named.push(pn);
        if (open.length < MAX_OPEN_PRICES) open.push({ name: pn, category: categoryLabel, reason: 'cost_basis_needed', ...(match ? { currentCents: match.priceCents } : {}) });
        continue;
      }
      const priced = isSized ? rawSizes.map((s, i) => priceOf(s, rate, rowFor(s, `${pn} ${sizeNames[i]}`))) : [priceOf(p, rate, row)];
      const failed = priced.find((x): x is { open: OpenPriceReason } => 'open' in x);
      if (failed) {
        // "Preis offen": kept in the draft and asked for; a number the text does not contain is also named as left out.
        named.push(pn);
        if (failed.open === 'price_not_in_text' || failed.open === 'cost_not_in_text' || failed.open === 'invalid_price') drop(failed.open);
        if (open.length < MAX_OPEN_PRICES) open.push({ name: pn, category: categoryLabel, reason: failed.open,
          ...(match ? { currentCents: match.priceCents } : {}), ...(failed.open === 'tax_needed' && taxNote ? { taxNote } : {}) });
        continue;
      }
      const values = (priced as Array<{ cents: number; line?: string }>);
      const sizes = rawSizes.map((_, i) => ({ name: sizeNames[i], cents: values[i]?.cents ?? null }));
      const price = Math.min(...values.map(v => v.cents));
      // The EK the person wrote for the product (its row's, else the model's as written): kept with the proposal and
      // stored on accept as the purchase price (sizes keep none: each size has its own). A gross EK is stored net, without
      // the VAT of the purchase (the product's rate); without a rate it is not stored (named).
      const modelCost = !isSized && p.costEuro !== undefined && p.costEuro !== null ? cents(p.costEuro) : null;
      const givenCost = row?.costCents ?? (modelCost !== null && priceInText(modelCost, said) ? modelCost : undefined);
      const costGross = gross ? givenCost : undefined;
      const cost = costGross !== undefined ? (rate !== undefined ? netFromGross(costGross, rate) ?? undefined : undefined) : givenCost;
      if (costGross !== undefined && cost === undefined) dropped.push({ item: pn, reason: 'tax_needed' });
      const grossNote = costGross !== undefined && cost !== undefined ? { costGrossCents: costGross } : {};
      const calculation = !values.some(v => v.line) ? undefined : isSized
        ? values.map((v, i) => `${sizeNames[i]}: ${v.line ?? `${euro(v.cents)} laut Text`}`).join(' · ')
        : values[0].line;
      // The base price comes from the EK formula when no price the text states is the lowest.
      const formulaBase = !values.some(v => !v.line && v.cents === price);
      // An existing product with formula prices: the table's own prices in the change, everything from the formula as
      // ONE optional proposal ("Preise nach Formel übernehmen", accepted as a whole, migration 202611031402). 'base':
      // only the base size from the formula, the other sizes stated (not below today's price): the size group against
      // the kept price in the change, the bundle sets the base and keeps each size's price. 'bundle': any other formula
      // price: the bundle (with sizes, the size group with its base price); a stated base still in the change.
      const iBase = formulaBase ? values.findIndex(v => v.line && v.cents === price) : -1;
      const mode: 'direct' | 'base' | 'bundle' = !match || !calculation ? 'direct'
        : isSized && formulaBase && values.every((v, i) => i === iBase || (!v.line && v.cents >= match.priceCents)) ? 'base' : 'bundle';
      // An archived product: formula prices not taken over (no price is guessed for it), named in the answer.
      const archivedFormula = mode !== 'direct' && match!.isArchived && ((mode === 'bundle' && isSized) || (formulaBase && price !== match!.priceCents));
      if (archivedFormula) {
        questions.push(`„${pn}“ ist archiviert: ${mode === 'bundle' && isSized ? `Größen (${sizeNames.join(', ')}) und ` : ''}Preis nach Formel nicht übernommen – nach dem Wiederherstellen bitte noch einmal fragen.`);
      }
      // The description: its row's word for word, else the model's when it is word for word in the text (with an earlier
      // table, the model's first when it is word for word in the current message and not only claim words: the person
      // gave a new one). A claim word in it is taken out and named.
      let description: string | undefined;
      let hint: { short?: string } | undefined;
      const modelDescription = typeof p.description === 'string' && p.description.trim() ? p.description : '';
      const newDescription = current !== undefined && modelDescription ? restore(modelDescription.replace(/\s+/g, ' ').trim()) : null;
      const modelWins = newDescription !== null && inText(newDescription, current!) && !!withoutClaims(newDescription).text;
      const rowDescription = modelWins ? undefined : tableRow?.description;
      const rawDescription = rowDescription ?? modelDescription;
      if (rawDescription.trim()) {
        const d = rowDescription ? rowDescription : restore(rawDescription.replace(/\s+/g, ' ').trim());
        const kept = d === null ? null : withoutClaims(d);
        if (d === null || d.length > MAX_DESCRIPTION_LENGTH) dropped.push({ item: pn, reason: 'invalid_description', field: 'description' });
        else if (!rowDescription && !fromText(d)) dropped.push({ item: pn, reason: CLAIM.test(d) ? 'claim' : 'not_in_text', field: 'description' });
        else if (!kept!.text) dropped.push({ item: pn, reason: 'claim', field: 'description' });
        else {
          description = kept!.text;
          hint = allergenHint(d, description);
          if (kept!.removed.length) dropped.push({ item: pn, reason: 'claim_removed', field: 'description', removed: kept!.removed });
        }
      }
      named.push(pn);
      entries.push(pn, ...(isSized ? sizeNames.flatMap(n => [n!, `${pn} ${n}`]) : []));
      if (match) {
        // The new menu names a product the restaurant has: change it instead of creating a second one. Its selling price
        // changes only to a price the text states; a price from the EK formula is a separate optional proposal (never
        // part of "Alle annehmen"), the product keeps its price unless the person accepts that one.
        const changes: Record<string, unknown> = {};
        if (price !== match.priceCents && !formulaBase) changes.priceCents = price;
        if (description && description !== match.description) changes.description = description;
        // The cost is proposed unless the product already has that purchase price (a gross one: also that gross).
        if (cost !== undefined && !(match.costSource === 'purchase' && match.costCents === cost && (costGross === undefined || match.costGrossCents === costGross))) changes.costCents = cost;
        // The Pfand of its table row, unless the product already has it ("0" removes one).
        if (tableRow?.depositCents !== undefined && tableRow.depositCents !== (match.depositCents ?? 0)) changes.depositCents = tableRow.depositCents;
        if ('categoryId' in category) { if (category.categoryId !== match.categoryId) changes.categoryId = category.categoryId; }
        else changes.categoryName = category.categoryName;
        if (match.isArchived) { changes.restore = true; changes.isAvailable = true; }
        else if (!match.isAvailable && !match.isMenu) changes.isAvailable = true;
        if (tax && tax !== match.taxRate) {
          questions.push(`„${match.name}“: im Sortiment ${String(match.taxRate).replace('.', ',')} % MwSt., Vorschlag ${tax} % – bitte im Produkt prüfen.`);
        }
        if (Object.keys(changes).length) {
          updates.push({ kind: 'product.update', payload: { productId: match.id, changes, ...(hint && changes.description ? { allergenHint: hint } : {}) },
            ...(changes.costCents !== undefined ? grossNote : {}) });
          if (changes.categoryName && pending) pending.used = true;
        }
        if (mode === 'bundle' && !isSized && !archivedFormula && price !== match.priceCents) {
          optional.push({ kind: 'product.update', payload: { productId: match.id, changes: { priceCents: price } }, calculation, optional: true });
        }
        offered.set(folded(pn), { id: match.id, name: match.name });
      } else {
        creates.push({ kind: 'product.create', payload: {
          name: pn, priceCents: price, ...(tax ? { taxRate: tax } : { taxUnclear: true }), ...(taxNote ? { taxNote } : {}),
          ...category, ...(description ? { description } : {}), ...(hint ? { allergenHint: hint } : {}), ...(cost !== undefined ? { costCents: cost } : {}),
          ...(tableRow?.depositCents ? { depositCents: tableRow.depositCents } : {}), isAvailable: true,
        }, ...(calculation ? { calculation } : {}), ...grossNote } as SortimentProposal);
        if (pending) pending.used = true;
        if (!tax) taxOpen.push(pn);
        offered.set(folded(pn), { name: pn });
      }
      if (isSized && !(mode === 'bundle' && archivedFormula)) {
        const gn = `Größe ${pn}`.slice(0, 80);
        if (groupExists(gn)) { dropped.push({ item: gn, reason: 'option_group_exists' }); continue; }
        const kept = mode === 'base' ? match!.priceCents : price;
        const items = sizes.map((s, i) => ({ name: s.name!, priceCents: i === iBase && mode === 'base' ? 0 : s.cents! - kept }));
        sized.push({ items, product: pn, rate: match ? match.taxRate : tax });
        groupNames.push(gn);
        const bundle = mode === 'bundle';
        (bundle ? optional : groups).push({ kind: 'option_group.create', payload: {
          name: gn, isRequired: true, maxSelections: 1, items, sizes: true,
          ...(match ? { productIds: [match.id] } : { productNames: [pn] }),
          ...(bundle ? { basePriceCents: price, ...(formulaBase ? { baseFromFormula: true } : {}) } : {}),
        }, ...(calculation && mode !== 'base' ? { calculation } : {}), ...(bundle ? { optional: true } : {}) } as SortimentProposal);
        if (mode === 'base' && !archivedFormula && price !== match!.priceCents) {
          const sizesOf = { group: gn, items: [] as Array<{ name: string; priceCents: number }> };
          baseBundles.push({ items, cents: sizes.map(s => s.cents!), sizes: sizesOf });
          optional.push({ kind: 'product.update', payload: { productId: match!.id, changes: { priceCents: price, sizes: sizesOf } }, calculation, optional: true });
        }
      }
    }
  }

  // Size names once every product of the draft is known (named), so a later product never takes a size's name.
  for (const g of sized) {
    for (const i of g.items) i.name = sizeName(i.name, g.product, g.rate);
    optionNames.push(...g.items.map(i => i.name));
  }
  for (const b of baseBundles) b.sizes.items = b.items.map((i, k) => ({ name: i.name, priceCents: b.cents[k] }));

  for (const g of list(draft.optionGroups)) {
    const gn = name(g.name, 80);
    if (!gn) { dropped.push({ item: text(g.name, 80), reason: 'invalid_proposal' }); continue; }
    if (invented(gn)) { dropped.push({ item: gn, reason: 'claim' }); continue; }
    if (groupExists(gn)) { dropped.push({ item: gn, reason: 'option_group_exists' }); continue; }
    if (groupNames.some(n => sameName(n, gn))) { dropped.push({ item: gn, reason: 'duplicate' }); continue; }
    const items: Array<{ name: string; priceCents: number }> = [];
    let bad: DroppedProposal['reason'] | null = null;
    for (const i of list(g.items)) {
      const iname = name(i.name, 120);
      const price = cents(i.priceEuro, true);
      if (!iname) { bad = 'invalid_proposal'; break; }
      if (invented(iname)) { dropped.push({ item: `${gn}: ${iname}`, reason: 'claim' }); continue; }
      if (price === null) { bad = 'invalid_price'; break; }
      if (price > 0 && !priceInText(price, said)) { bad = 'price_not_in_text'; break; }
      if (!items.some(x => sameName(x.name, iname))) items.push({ name: iname, priceCents: price });
    }
    if (!bad && !items.length) bad = 'invalid_proposal';
    if (!bad && items.length > 30) bad = 'limit';
    if (bad) { dropped.push({ item: gn, reason: bad }); continue; }
    const productIds: string[] = [];
    const productNames: string[] = [];
    for (const ref of Array.isArray(g.products) ? g.products : []) {
      if (typeof ref !== 'string' || !ref.trim()) continue;
      const byRef = context.products.get(ref.trim().toUpperCase());
      const restored = restore(ref.replace(/\s+/g, ' ').trim()) ?? '';
      const inDraft = offered.get(folded(restored));
      const known = byRef ?? (inDraft ? undefined : findProduct(restored));
      if (inDraft?.id || (known && !known.isArchived)) {
        const id = inDraft?.id ?? known!.id;
        if (!productIds.includes(id)) productIds.push(id);
      } else if (inDraft) {
        if (!productNames.some(n => sameName(n, inDraft.name))) productNames.push(inDraft.name);
      } else dropped.push({ item: `${gn}: ${restored || text(ref, 60)}`, reason: 'unknown_product' });
    }
    if (!productIds.length && !productNames.length) { dropped.push({ item: gn, reason: 'unknown_product' }); continue; }
    const max = Number.isSafeInteger(g.maxSelections) && (g.maxSelections as number) >= 1 && (g.maxSelections as number) <= 20 ? g.maxSelections as number : undefined;
    groupNames.push(gn);
    optionNames.push(...items.map(i => i.name));
    entries.push(...items.map(i => i.name));
    groups.push({ kind: 'option_group.create', payload: {
      name: gn, isRequired: g.required === true, ...(max ? { maxSelections: max } : {}), items,
      ...(productIds.length ? { productIds } : {}), ...(productNames.length ? { productNames } : {}),
    } } as SortimentProposal);
  }

  const replacesMenu = draft.replacesMenu === true;
  const archives = replacesMenu
    ? archiveProposals(existing.filter(p => !p.isArchived && !named.some(n => sameName(n, p.name)) && !optionNames.some(n => sameName(n, p.name))), context, questions)
    : [];

  if (taxOpen.length) {
    questions.unshift(`MwSt. offen bei ${taxOpen.length === 1 ? '1 Produkt' : `${taxOpen.length} Produkten`}: bitte je Produkt 7 % oder 19 % wählen, dann annehmen.`);
  }
  // "Preis offen" first: the person answers with the price or the EK, and Usta drafts those products. Gross or net of
  // the EKs before everything: one question for the whole draft.
  const taxNeeded = open.filter(o => o.reason === 'tax_needed');
  if (taxNeeded.length) {
    const why = taxNeeded.length === 1 && taxNeeded[0].taxNote ? ` (${taxNeeded[0].taxNote})` : '';
    questions.unshift(namesFitting(taxNeeded.map(o => o.name), 'Preis offen, weil die MwSt. fehlt: ', `${why} – bitte 7 % oder 19 % nennen, dann rechne ich den Preis aus dem EK.`));
  }
  const priceOpen = open.filter(o => o.reason !== 'tax_needed' && o.reason !== 'cost_basis_needed');
  if (priceOpen.length) {
    questions.unshift(namesFitting(priceOpen.map(o => o.name), 'Preis offen: ', ' – bitte nenne je Produkt den Verkaufspreis oder den Einkaufspreis (EK); aus dem EK rechne ich den Preis.'));
  }
  if (open.some(o => o.reason === 'cost_basis_needed')) questions.unshift(COST_BASIS_QUESTION);
  if (!table?.deposit && /\bpfand/i.test(said)) questions.push(DEPOSIT_NOTE);
  for (const q of Array.isArray(draft.questions) ? draft.questions : []) {
    const r = name(q, 240);
    if (r && !questions.includes(r)) questions.push(r);
  }

  const categories: SortimentProposal[] = pendingCategories.filter(c => c.used || !c.hasProducts)
    .map(c => ({ kind: 'category.create', payload: { name: c.name } }));
  const all = [...categories, ...creates, ...updates, ...groups, ...archives, ...optional];
  for (const p of all.slice(MAX_DRAFT_PROPOSALS)) {
    const item = p.kind === 'product.update' ? existing.find(x => x.id === p.payload.productId)?.name ?? ''
      : 'name' in p.payload ? String(p.payload.name) : 'categoryName' in p.payload ? String(p.payload.categoryName ?? '') : '';
    dropped.push({ item, reason: 'limit' });
    if (p.kind === 'product.create') { const i = entries.findIndex(n => sameName(n, String(p.payload.name))); if (i >= 0) entries.splice(i, 1); }
  }
  return { proposals: all.slice(0, MAX_DRAFT_PROPOSALS), dropped, questions: questions.slice(0, MAX_DRAFT_QUESTIONS), replacesMenu, open, entries };
}
