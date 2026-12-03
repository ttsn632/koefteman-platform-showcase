// Allergens from the restaurant's own list (docs/USTA_SORTIMENT.md "Allergene aus deiner Liste", migration
// 202611031501). Owner's word of 03.11.2026: "er soll allergene selber anlegen können. aber nur wenn wir sie ihm geben.
// ich hab z.b. eine liste ich gebe sie ihm ... die muss er dann anlegen".
// The model only says which line of the person's list belongs to which product; the letters are read here from that
// line, deterministically, and never from the model or its knowledge; each letter is translated by its meaning (the
// owner's legend A–N, or the person's own legend) into the allergen the platform stores. A line whose meaning is not plain (a word where
// a letter belongs, "möglich" outside brackets, an unknown letter) becomes a question; a bracket with letters ("(K,
// falls mit Sesam)") stays on the card as an open choice the person decides. record_agent_proposals_v1 checks the line
// again (agent_allergen_line_checked): every letter of the proposal must be in the quoted line and every letter of the
// line in the proposal.

// The 14 allergens of LMIV Annex II as the platform stores them (food_allergens, migration 202610151431): the code,
// the name on the card and the letter the shop shows (food_allergens.label: A–H, L–P, R).
export const ALLERGENS = {
  gluten: { name: 'Gluten', shop: 'A' }, crustaceans: { name: 'Krebstiere', shop: 'B' }, eggs: { name: 'Eier', shop: 'C' },
  fish: { name: 'Fisch', shop: 'D' }, peanuts: { name: 'Erdnüsse', shop: 'E' }, soy: { name: 'Soja', shop: 'F' },
  milk: { name: 'Milch/Laktose', shop: 'G' }, nuts: { name: 'Schalenfrüchte', shop: 'H' }, celery: { name: 'Sellerie', shop: 'L' },
  mustard: { name: 'Senf', shop: 'M' }, sesame: { name: 'Sesam', shop: 'N' }, sulphites: { name: 'Sulfite', shop: 'O' },
  lupin: { name: 'Lupine', shop: 'P' }, molluscs: { name: 'Weichtiere', shop: 'R' },
} as const;
export type AllergenCode = keyof typeof ALLERGENS;
// "Sellerie (L)": the allergen with the letter the shop shows for it.
export const allergenLabel = (code: AllergenCode) => `${ALLERGENS[code].name} (${ALLERGENS[code].shop})`;

// The letters of a list are translated by their meaning, never stored as written. Default: the owner's legend, A–N in
// the order of Annex II (A Gluten … I Sellerie, J Senf, K Sesam, L Sulfite, M Lupine, N Weichtiere): "I" in the list is
// Sellerie, which the shop shows as "L". The person's own legend counts only when it is explicit (a block under a
// heading "Legende", "Allergene:" or "Kennzeichnung"); the newest one in the
// conversation wins (legendOf). Without one, the default is used only after the person confirmed it once ("Ja,
// Standard-Legende"). A letter the legend does not name becomes a question; a legend that cannot be read for sure or
// contradicts itself stops the whole list (no proposals).
export const OWNER_LEGEND: Readonly<Record<string, AllergenCode>> = {
  A: 'gluten', B: 'crustaceans', C: 'eggs', D: 'fish', E: 'peanuts', F: 'soy', G: 'milk', H: 'nuts', I: 'celery', J: 'mustard',
  K: 'sesame', L: 'sulphites', M: 'lupin', N: 'molluscs',
};
export const LEGEND_TEXT = Object.entries(OWNER_LEGEND).map(([l, c]) => `${l} ${ALLERGENS[c].name}`).join(', ');
const pairsText = (pairs: Iterable<[string, AllergenCode]>) => [...pairs].map(([l, c]) => `${l} = ${ALLERGENS[c].name}`).join(', ');
// map: letter -> allergen; custom: the person's own legend; source: its lines as written (for the card and the
// database).
export interface Legend { map: ReadonlyMap<string, AllergenCode>; custom: boolean; source: string }
export const DEFAULT_LEGEND: Legend = { map: new Map(Object.entries(OWNER_LEGEND)), custom: false, source: '' };
export const sortLetters = <T extends string>(letters: Iterable<T>): T[] => [...new Set(letters)].sort();

// One line of the list as read here. letters: the certain letters; uncertain: each bracket with letters, as written;
// choice: "Soße nach Wahl" of "+ Soße nach Wahl" (the chosen option brings its own allergens); none: the line says
// "keine". problem: the line is a list line but not plain ('unknown_letter': a letter the legend does not name;
// 'unclear': a word where a letter belongs, "möglich" outside brackets, a bracket without letters that is no choice).
export interface AllergenLine {
  line: string; name: string; letters: string[]; uncertain: Array<{ letters: string[]; text: string }>;
  none: boolean; choice?: string; problem?: 'unknown_letter' | 'unclear'; unknown?: string[];
}

// Words that make a part uncertain, and the words of a choice.
const UNCERTAIN = /(falls|möglich|moeglich|je nach|ggf|gegebenenfalls|evtl|eventuell|\bkann\b|spuren|vielleicht|unklar|teilweise|optional|\?)/iu;
const CHOICE = /(nach wahl|auswahl|wahlweise|zur wahl)/iu;
const NONE = /^(keine( allergene)?|ohne|kein allergen|-|–|—|\/)$/iu;
// An allergen named as a word (then the line is meant as a list line, but not plain).
const ALLERGEN_WORD = /(gluten|weizen|krebs|\beier?\b|fisch|erdnu|soja|milch|laktose|lactose|schalenfr|nüsse|nuss|sellerie|senf|sesam|sulfit|schwefel|lupin|weichtier)/iu;
// One letter, optionally with a sub-number ("A1" wheat): the letter counts.
const TOKEN = /^([A-Z])\d{0,2}$/;
// The letters of a text, as agent_allergen_line_checked reads them: a capital letter (optionally with up to two digits)
// standing alone, not part of a word.
const WORD_CHAR = 'A-Za-z0-9À-ÖØ-öø-ÿĀ-ž';
const TOKENS = new RegExp(`(?:^|[^${WORD_CHAR}])([A-Z])\\d{0,2}(?=$|[^${WORD_CHAR}])`, 'gu');
export const tokensOf = (v: string) => [...v.matchAll(TOKENS)].map(m => m[1]);

// Whitespace as the person wrote it, single spaced (tabs kept: a table copied from a spreadsheet).
export const cleanLine = (v: string) => v.replace(/[^\S\t]+/g, ' ').replace(/ *\t */g, '\t').trim();

// The name part and the allergen part of a line: a table row (cells by | or tab: the allergen part starts at the first
// cell after the first that holds a letter or "keine"), else the text after the first ":" or " – ".
function split(line: string): { name: string; part: string } | null {
  const body = line.replace(/^\s*(?:[-•*·]|\d{1,3}[.)])\s+/u, '').replace(/^\|+|\|+$/g, '').trim();
  if (/[|\t]/.test(body)) {
    const cells = body.split(/\s*[|\t]\s*/);
    const at = cells.findIndex((c, i) => i > 0 && (tokensOf(c).length > 0 || NONE.test(c.trim())));
    if (at > 0) return { name: cells.slice(0, at).join(' | '), part: cells.slice(at).join(', ') };
    return { name: cells[0], part: cells.slice(1).join(', ') };
  }
  const m = /^(.+?)(?:\s*:\s*|\s+[–—-]\s+)(.*)$/u.exec(body);
  return m ? { name: m[1].trim(), part: m[2].trim() } : null;
}

// One line of the person's list, or null when it is no allergen line (no separator, or neither letters, "keine" nor an
// allergen word after it).
export function parseAllergenLine(raw: string, legend: Legend = DEFAULT_LEGEND): AllergenLine | null {
  const isLetter = (v: string) => legend.map.has(v);
  const line = cleanLine(raw);
  if (!line || line.length > 300) return null;
  const s = split(line);
  if (!s || !s.name.trim()) return null;
  let part = s.part;
  // The choice ("+ Soße nach Wahl"): from a "+" followed by a word, outside brackets.
  let choice: string | undefined;
  let depth = 0;
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === '+' && depth === 0 && /^\+\s*\p{L}{2,}/u.test(part.slice(i))) {
      choice = part.slice(i + 1).trim().replace(/[.;,]+$/, '');
      part = part.slice(0, i);
      break;
    }
  }
  const uncertain: AllergenLine['uncertain'] = [];
  const unknown = new Set<string>();
  let unclear = false;
  // Brackets: with letters an uncertain part (decided on the card); without letters a choice or else unclear.
  const outside = part.replace(/\(([^()]*)\)/g, (whole, inner: string) => {
    const t = tokensOf(inner);
    if (t.length) {
      const known = t.filter(isLetter);
      t.filter(x => !isLetter(x)).forEach(x => unknown.add(x));
      if (known.length) uncertain.push({ letters: sortLetters(known), text: whole.trim() });
    } else if (CHOICE.test(inner)) choice = choice ?? inner.trim().replace(/^\+\s*/, '');
    else if (inner.trim()) unclear = true;
    return ' , ';
  });
  if (/[()]/.test(outside)) unclear = true;
  const letters = new Set<string>();
  let none = false;
  let wordy = false;
  let listish = false;
  for (const segment of outside.split(/[,;/+]|\s+und\s+|\s+sowie\s+|\s+&\s+/u).map(x => x.trim()).filter(Boolean)) {
    if (NONE.test(segment)) { none = true; continue; }
    const words = segment.split(/\s+/);
    if (words.every(w => TOKEN.test(w))) {
      for (const w of words) { const l = w[0]; if (isLetter(l)) letters.add(l); else unknown.add(l); }
      continue;
    }
    // Small letters ("a, c") are meant as letters but not written as the list writes them: ask.
    if (words.every(w => /^[a-z]\d{0,2}$/.test(w))) { listish = true; unclear = true; continue; }
    if (UNCERTAIN.test(segment)) { unclear = true; continue; }
    if (/^(enthält|enthaelt|allergene?|zutaten)$/iu.test(segment)) continue;
    wordy = true;
  }
  // Not a list line at all: nothing in it reads as allergens.
  listish = listish || letters.size > 0 || uncertain.length > 0 || none || unknown.size > 0 || ALLERGEN_WORD.test(s.part);
  if (!listish) return null;
  if (wordy) unclear = true;
  if (none && (letters.size || uncertain.length)) unclear = true;
  // A letter both certain and in brackets is certain.
  const certain = sortLetters(letters);
  const open = uncertain.map(u => ({ ...u, letters: u.letters.filter(l => !letters.has(l)) })).filter(u => u.letters.length);
  return {
    line, name: s.name.trim(), letters: certain, uncertain: open, none: none && !certain.length && !open.length,
    ...(choice ? { choice: choice.slice(0, 80) } : {}),
    ...(unknown.size ? { problem: 'unknown_letter' as const, unknown: sortLetters(unknown) }
      : unclear ? { problem: 'unclear' as const } : {}),
  };
}

// A legend entry names one allergen with one letter, in either order: "A = Gluten", "I: Sellerie", "A\tGluten",
// "(A) Gluten", "Gluten (A)", "Sellerie = L", "L | Sellerie", "Sellerie | L". The allergen is named by whole words
// ("Sellerie", "Milch/Laktose", "Eier und Eiererzeugnisse", "Glutenhaltiges Getreide (Weizen, …)"); a name with any
// other word ("Fischbrötchen", "Fisch und Chips") or with two allergens is no legend entry.
const LEGEND_WORDS: Array<[string, AllergenCode]> = [
  ['gluten|glutenhaltiges|glutenhaltigen|glutenhaltig|getreide|weizen', 'gluten'], ['krebstiere|krebstier', 'crustaceans'], ['eier|ei', 'eggs'],
  ['fische|fisch', 'fish'], ['erdnüsse|erdnuss', 'peanuts'], ['sojabohnen|soja', 'soy'], ['milch|laktose|lactose', 'milk'],
  ['schalenfrüchte|schalenfrucht|nüsse|nuss', 'nuts'], ['sellerie', 'celery'], ['senf', 'mustard'], ['sesamsamen|sesam', 'sesame'],
  ['sulfite|sulfit|sulphite|sulphit|schwefeldioxid|schwefel', 'sulphites'], ['lupinen|lupine|lupin', 'lupin'], ['weichtiere|weichtier', 'molluscs'],
];
const WORD_OF = LEGEND_WORDS.map(([src, code]) => [new RegExp(`^(?:${src})(?:erzeugnisse|produkte)?$`, 'iu'), code] as const);
const ANY_ALLERGEN = `(?:${LEGEND_WORDS.map(([src]) => src).join('|')})(?:erzeugnisse|produkte)?`;
function allergenNamed(text: string): AllergenCode | null {
  const codes = new Set<AllergenCode>();
  for (const word of text.replace(/\([^()]*\)/g, ' ').split(/[\s/,;&+.:-]+/u).filter(Boolean)) {
    if (/^(und|oder|sowie|daraus|davon|erzeugnisse|produkte)$/iu.test(word)) continue;
    const hit = WORD_OF.find(([re]) => re.test(word));
    if (!hit) return null;
    codes.add(hit[1]);
  }
  return codes.size === 1 ? [...codes][0] : null;
}
type LegendEntry = { letter: string; code: AllergenCode };
const LETTER_CELL = /^\(?([A-Z])\d{0,2}\)?$/;
function legendPiece(raw: string): LegendEntry | null {
  const piece = raw.trim().replace(/^[-•*·]\s*/u, '').replace(/^\|+|\|+$/g, '').trim();
  const cells = piece.split(/\s*[|\t]\s*/).filter(Boolean);
  if (cells.length === 2) {
    const at = cells.findIndex(c => LETTER_CELL.test(c));
    const code = at >= 0 ? allergenNamed(cells[1 - at]) : null;
    return code ? { letter: LETTER_CELL.exec(cells[at])![1], code } : null;
  }
  if (cells.length !== 1) return null;
  const first = /^\(?([A-Z])\d{0,2}\)?(?:\s*[=:–.)-]\s*|\s+)(\p{L}.*)$/u.exec(piece);
  const firstCode = first ? allergenNamed(first[2]) : null;
  if (first && firstCode) return { letter: first[1], code: firstCode };
  const last = /^(\p{L}.*?)\s*(?:\(([A-Z])\d{0,2}\)|[=:–-]\s*\(?([A-Z])\d{0,2}\)?)$/u.exec(piece);
  const lastCode = last ? allergenNamed(last[1]) : null;
  return last && lastCode ? { letter: last[2] ?? last[3], code: lastCode } : null;
}
// A legend heading ("Legende:", "Legende der Allergene", "Allergene:", "Kennzeichnung:"), with the legend in the same
// line or in the lines under it.
const HEADING = /^(?:[\p{L}\s()-]*legende[\p{L}\s()-]*|allergene|allergenkennzeichnung|kennzeichnung|kennbuchstaben)\s*(?:[:=]\s*(.*))?$/iu;
// The pieces of a legend in one line, split at "," or ";" outside brackets.
function splitPieces(text: string): string[] {
  const pieces: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (i === text.length || (depth === 0 && (c === ',' || c === ';'))) { pieces.push(text.slice(from, i)); from = i + 1; }
  }
  return pieces.filter(x => x.trim());
}
// The legend entries of one line: a heading with the legend in it ("Legende: A Gluten, …") or one entry.
export function legendEntries(raw: string): LegendEntry[] {
  const line = cleanLine(raw);
  const head = HEADING.exec(line);
  return (head ? (head[1] ? splitPieces(head[1]) : []) : [line]).map(legendPiece).filter((e): e is LegendEntry => !!e);
}
// A letter standing next to an allergen word ("L Sellerie", "Sellerie – L", "(L) Sellerie"): meant as a legend entry.
const BEFORE_LETTER = new RegExp(`(?:^|[^${WORD_CHAR}])${ANY_ALLERGEN}[\\s=:–|().-]*$`, 'iu');
const AFTER_LETTER = new RegExp(`^[\\s=:–|().-]*${ANY_ALLERGEN}(?:$|[^${WORD_CHAR}])`, 'iu');
function nextToAllergen(text: string): boolean {
  for (const m of text.matchAll(TOKENS)) {
    const end = (m.index ?? 0) + m[0].length;
    const start = end - m[0].replace(/^[^A-Z]/, '').length;
    if (BEFORE_LETTER.test(text.slice(0, start)) || AFTER_LETTER.test(text.slice(end))) return true;
  }
  return false;
}
// The explicit legend of one message: the lines of its legend blocks (a heading and the legend lines under it, up to
// the first blank or other line). unclear: a line in a block with a letter next to an allergen word that is no legend
// entry ("L = Sellerie und Senf"). A product line ends the block: one whose name is a product or option of the catalog
// ("Senf: J" when there is a sauce Senf) or not an allergen alone ("Toast mit Ei: A, C"). Outside a block every line is
// a list line ("Senf: J" is the sauce Senf).
function legendBlock(text: string, catalog: readonly string[]): { lines: string[]; unclear: string[] } | null {
  const names = new Set(catalog.map(compactName));
  const nameOf = (l: string) => parseAllergenLine(l)?.name;
  const inCatalog = (l: string) => { const n = nameOf(l); return n !== undefined && names.has(compactName(n)); };
  const productLine = (l: string) => { const n = nameOf(l); return n !== undefined && !allergenNamed(n); };
  const out = { lines: [] as string[], unclear: [] as string[] };
  let open = false;
  for (const l of text.split(/\r?\n/).map(cleanLine)) {
    const head = HEADING.exec(l);
    if (l && head) {
      open = true;
      const pieces = head[1] ? splitPieces(head[1]) : [];
      if (pieces.some(x => legendPiece(x))) out.lines.push(l);
      if (pieces.some(x => !legendPiece(x) && nextToAllergen(x))) out.unclear.push(l);
      continue;
    }
    if (!open) continue;
    if (!l || inCatalog(l)) open = false;
    else if (legendEntries(l).length) out.lines.push(l);
    else if (nextToAllergen(l) && !productLine(l)) out.unclear.push(l);
    else open = false;
  }
  return out.lines.length || out.unclear.length ? out : null;
}

// The person's one-click answer to "Stimmt das?" about the default legend.
export const DEFAULT_LEGEND_REPLY = 'Ja, Standard-Legende';
const confirmsDefault = (text: string) => /^ja,?\s*standard-?legende(?:\s*a\s*[–-]\s*n)?[.!]?$/iu.test(text.trim());

// The legend of the person's messages (oldest first, the last the current one; catalog: the names of the products and
// options, whose lines are never legend lines): the newest explicit legend or
// confirmation of the default wins and replaces older ones. ok false: lines: the newest legend cannot be read for sure
// or names a letter with two allergens; confirmDefault: no legend and no confirmation yet. Either way nothing is
// proposed and the person is asked (allergenSummary).
export type LegendRead = { ok: true; legend: Legend } | { ok: false; lines: string[] } | { ok: false; confirmDefault: true };
export function legendOf(messages: readonly string[], catalog: readonly string[] = []): LegendRead {
  for (const text of [...messages].reverse()) {
    if (confirmsDefault(text)) return { ok: true, legend: DEFAULT_LEGEND };
    const block = legendBlock(text, catalog);
    if (!block) continue;
    const map = new Map<string, AllergenCode>();
    const conflict = new Set<string>();
    for (const e of block.lines.flatMap(legendEntries)) {
      if (map.has(e.letter) && map.get(e.letter) !== e.code) conflict.add(e.letter);
      else map.set(e.letter, e.code);
    }
    if (block.unclear.length || conflict.size) {
      return { ok: false, lines: [...block.unclear, ...block.lines.filter(l => legendEntries(l).some(e => conflict.has(e.letter)))] };
    }
    return { ok: true, legend: { map, custom: true, source: block.lines.join('\n').slice(0, 2000) } };
  }
  return { ok: false, confirmDefault: true };
}

// The allergen lines of a text, in order (the lines of its legend are none).
export function allergenLines(text: string, legend: Legend = DEFAULT_LEGEND, catalog: readonly string[] = []): AllergenLine[] {
  const block = legendBlock(text, catalog);
  const skip = new Set([...(block?.lines ?? []), ...(block?.unclear ?? [])]);
  return text.split(/\r?\n/).filter(l => !skip.has(cleanLine(l))).map(l => parseAllergenLine(l, legend)).filter((l): l is AllergenLine => !!l);
}

// A name for comparing a list line with a product: lower case, letters and digits only, "Sauce"/"Soße" alike.
export const compactName = (v: string) => v.toLocaleLowerCase('de').replace(/ß/g, 'ss').replace(/sauce/g, 'sosse')
  .replace(/[^\p{L}\p{N}]+/gu, '');
const wordSet = (v: string) => new Set(v.toLocaleLowerCase('de').replace(/ß/g, 'ss').replace(/sauce/g, 'sosse').split(/[^\p{L}\p{N}]+/u).filter(Boolean));
// Whether the name part of a line can mean this product: one name holds the other (as words or as letters).
export function lineNamesProduct(lineName: string, product: string): boolean {
  const a = compactName(lineName), b = compactName(product);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const x = wordSet(lineName), y = wordSet(product);
  return [...y].every(w => x.has(w)) || [...x].every(w => y.has(w));
}

// Whether the person's text holds this line (single spaced, as written).
export function lineInText(line: string, said: string): boolean {
  const l = cleanLine(line);
  return !!l && said.split(/\r?\n/).some(x => cleanLine(x) === l);
}

// ---------------------------------------------------------------------------------------------
// The report under Usta's answer: how many lines of the list became proposals, which did not and why.
// ---------------------------------------------------------------------------------------------
export type LineStatus = 'proposed' | 'unchanged' | 'not_taken';
// Why a line was not taken: no product of that name, the line is not plain, a letter outside A–N, a menu (its
// allergens come from its parts), an archived product, the database refused it (its hint).
export interface ReportLine { line: string; status: LineStatus; product?: string; reason?: string; unknown?: string[]; uncertain?: boolean }
export interface AllergenReport {
  lines: ReportLine[];
  // Products without allergen information that the list does not name (they stay not orderable).
  withoutLine: string[];
  // "+ Soße nach Wahl" of a product whose options have no information and no line: product -> option names.
  choicesWithoutLine: Array<{ product: string; options: string[] }>;
  // The person's own legend the list was read with (letter -> allergen).
  legend?: Array<{ letter: string; code: AllergenCode }>;
  // The lines meant as a legend that cannot be read for sure or contradict each other: nothing proposed, the person is
  // asked which letters mean what.
  legendQuestion?: string[];
  // No legend and no confirmation of the default yet: nothing proposed, the person is asked to confirm A–N
  // (DEFAULT_LEGEND_REPLY).
  confirmDefault?: true;
}

const REASONS: Record<string, string> = {
  no_product: 'kein passendes Produkt im Sortiment – bitte Namen prüfen oder das Produkt zuerst anlegen',
  name_mismatch: 'Name passt nicht zum Produkt – bitte genauer nennen',
  unclear: 'nicht eindeutig – bitte nur Buchstaben angeben, Unsicheres in Klammern',
  unknown_letter: 'Buchstabe unbekannt',
  menu_product: 'ist ein Menü – seine Allergene kommen aus den gewählten Produkten',
  product_archived: 'Produkt ist archiviert',
  not_in_text: 'Zeile steht so nicht in deiner Nachricht',
  duplicate: 'Produkt steht mehrfach in der Liste – bitte eine Zeile',
  limit: 'zu viele Zeilen auf einmal – bitte den Rest in einer weiteren Nachricht',
  // Hints of record_agent_proposals_v1 (migration 202611031501).
  letters_not_in_line: 'Buchstaben passen nicht zur Zeile – bitte prüfen',
  invalid_allergen_line: 'Zeile nicht lesbar – bitte „Produkt: A, C, …“',
  unknown_product: 'Produkt unbekannt',
  invalid_proposal: 'nicht lesbar',
};
const quote = (v: string, max = 90) => `„${v.length > max ? `${v.slice(0, max - 1)}…` : v}“`;
export const ALLERGEN_NOTE = 'Angaben stammen aus der vom Betrieb gegebenen Liste; verbindlich sind die Spezifikationen der Lieferanten.';

// The lines of the report as text under the answer ("37 von 39 Produkten übernommen – fehlend: …").
export function allergenSummary(report: AllergenReport): string {
  if (report.legendQuestion) return [
    `Welche Buchstaben bedeuten was? Diese Legende kann ich nicht sicher lesen oder sie widerspricht sich: ${report.legendQuestion.slice(0, 10).map(l => quote(l)).join(', ')}${report.legendQuestion.length > 10 ? ` und ${report.legendQuestion.length - 10} weitere` : ''}.`,
    'Bis du die Legende bestätigst, lege ich keine Allergene an.',
    `Vorschlag: die Standard-Legende A–N (${pairsText(Object.entries(OWNER_LEGEND))}). Passt sie, tippe auf „${DEFAULT_LEGEND_REPLY}“; sonst schick mir deine Legende unter „Legende:“, eine Zeile je Buchstabe, z. B. „L = Sellerie“.`,
    ALLERGEN_NOTE,
  ].join('\n');
  if (report.confirmDefault) return [
    `Ich lese die Buchstaben nach der Standard-Legende A–N: ${pairsText(Object.entries(OWNER_LEGEND))}. Stimmt das?`,
    `Dann tippe auf „${DEFAULT_LEGEND_REPLY}“; sonst schick mir deine Legende unter „Legende:“, eine Zeile je Buchstabe, z. B. „L = Sellerie“. Bis dahin lege ich keine Allergene an.`,
    ALLERGEN_NOTE,
  ].join('\n');
  const total = report.lines.length;
  if (!total) return '';
  const taken = report.lines.filter(l => l.status !== 'not_taken');
  const missing = report.lines.filter(l => l.status === 'not_taken');
  const open = report.lines.filter(l => l.status === 'proposed' && l.uncertain).length;
  const unchanged = report.lines.filter(l => l.status === 'unchanged').length;
  const head = `${taken.length} von ${total} ${total === 1 ? 'Produkt' : 'Produkten'} übernommen${missing.length ? ` – fehlend: ${missing.length}` : ' – vollständig'}.`;
  const why = (l: ReportLine) => l.reason === 'unknown_letter' && l.unknown?.length
    ? `Buchstabe ${l.unknown.join(', ')} ${report.legend ? 'steht nicht in deiner Legende' : 'gibt es in A–N nicht'}`
    : REASONS[l.reason ?? ''] ?? 'nicht übernommen';
  return [
    head,
    report.legend ? `Gelesen mit deiner Legende: ${report.legend.map(e => `${e.letter} = ${allergenLabel(e.code)}`).join(', ')}.`
      : `Gelesen mit Standard-Legende A–N: ${pairsText(Object.entries(OWNER_LEGEND))}; gespeichert wird das Allergen, der Shop zeigt seine eigenen Buchstaben (z. B. Sellerie als L).`,
    ...(unchanged ? [`${unchanged === 1 ? '1 Produkt hat' : `${unchanged} Produkte haben`} diese Angaben schon.`] : []),
    ...(open ? [`${open === 1 ? '1 Produkt hat' : `${open} Produkte haben`} eine unsichere Angabe in Klammern: bitte in der Karte entscheiden; „Alle annehmen“ lässt ${open === 1 ? 'es' : 'sie'} aus.`] : []),
    ...(missing.length ? ['Nicht übernommen:', ...missing.slice(0, 40).map(l =>
      `– ${quote(l.line)}: ${why(l)}`),
      ...(missing.length > 40 ? [`– und ${missing.length - 40} weitere`] : [])] : []),
    ...report.choicesWithoutLine.slice(0, 20).map(c => `Für die Auswahl bei „${c.product}“ fehlt eine Zeile: ${c.options.slice(0, 12).map(o => `„${o}“`).join(', ')}. Bitte nenne ihre Allergene.`),
    ...(report.withoutLine.length ? [`Noch ohne Allergenangaben und nicht in deiner Liste (im Shop nicht bestellbar): ${report.withoutLine.slice(0, 30).join(', ')}${report.withoutLine.length > 30 ? ` und ${report.withoutLine.length - 30} weitere` : ''}.`] : []),
    ALLERGEN_NOTE,
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// The model's answer (propose_allergens) checked against the list and the catalog
// ---------------------------------------------------------------------------------------------
export const PROPOSE_ALLERGENS_TOOL_NAME = 'propose_allergens';
// At most this many lines per message (record_agent_proposals_v1 takes 250 proposals per answer); the rest is named
// and comes in the next message.
export const MAX_ALLERGEN_LINES = 250;

// letters: as written in the line (traceability); legend: what each of them means (the codes stored); legendSource:
// the person's own legend lines, when the list came with one.
export type AllergenProposal = { kind: 'product.allergens'; payload: {
  productId: string; letters: string[]; uncertain: Array<{ letters: string[]; text: string }>; sourceLine: string;
  legend: Record<string, AllergenCode>; legendSource?: string; none?: true; choice?: string } };

// What the check needs of a product (sortiment.ts SortimentProduct); ref: P1, P2, … as the model sees it.
export interface AllergenProduct { ref: string; id: string; name: string; isMenu: boolean; isArchived: boolean; foodInfo: boolean }
// usta_allergen_read_v1 per product: its declaration (null: missing) and the products its option groups offer.
export interface AllergenState { allergens: string[] | null; options: string[] }
export function allergenStateFrom(read: unknown): Map<string, AllergenState> {
  const out = new Map<string, AllergenState>();
  const list = read && typeof read === 'object' && Array.isArray((read as { products?: unknown }).products) ? (read as { products: unknown[] }).products : [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    if (typeof o.id !== 'string') continue;
    const decl = o.declaration && typeof o.declaration === 'object' ? o.declaration as Record<string, unknown> : null;
    out.set(o.id, {
      allergens: decl && Array.isArray(decl.allergens) ? decl.allergens.filter((c): c is string => typeof c === 'string') : null,
      options: Array.isArray(o.options) ? o.options.filter((x): x is string => typeof x === 'string') : [],
    });
  }
  return out;
}

// The text of the list: the person's message when it holds allergen lines, else their last earlier message that does
// ("leg die Allergene an" after the list).
export function listTextOf(question: string, earlier: readonly string[], catalog: readonly string[] = []): string {
  if (allergenLines(question, DEFAULT_LEGEND, catalog).length) return question;
  return [...earlier].reverse().find(t => allergenLines(t, DEFAULT_LEGEND, catalog).length > 0) ?? question;
}

const codesOf = (letters: readonly string[], legend: Legend) => letters.map(l => legend.map.get(l)!).sort();
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

// The lines of the list as proposals: each list line once, its product by the exact name (wins over the model) or by
// the model's mapping when the names fit; letters only from the line. said: everything the person wrote (a line must
// be in it, verbatim). messages: the person's messages, oldest first, the last the current one (the list: listTextOf;
// the legend: legendOf). state: usta_allergen_read_v1 (null: the read failed; then "schon erfasst" and the choices are
// not checked).
export function allergenProposalsFrom(input: unknown, products: readonly AllergenProduct[], state: Map<string, AllergenState> | null,
  messages: readonly string[], restore: (value: string) => string | null = v => v): { proposals: AllergenProposal[]; report: AllergenReport; rows: Map<AllergenProposal, number> } {
  const report: AllergenReport = { lines: [], withoutLine: [], choicesWithoutLine: [] };
  const rows = new Map<AllergenProposal, number>();
  const catalog = products.map(p => p.name);
  const read = legendOf(messages, catalog);
  if (!read.ok) return { proposals: [], report: { ...report, ...('lines' in read ? { legendQuestion: read.lines } : { confirmDefault: true as const }) }, rows };
  const { legend } = read;
  const said = messages.join('\n');
  const listText = listTextOf(messages.at(-1) ?? '', messages.slice(0, -1), catalog);
  if (legend.custom) report.legend = [...legend.map].map(([letter, code]) => ({ letter, code })).sort((x, y) => x.letter.localeCompare(y.letter));
  // The model's mapping: line (as in the list) -> product reference.
  const mapped = new Map<string, string>();
  const entries = input && typeof input === 'object' && Array.isArray((input as { entries?: unknown }).entries) ? (input as { entries: unknown[] }).entries : [];
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const { product, line } = e as Record<string, unknown>;
    if (typeof product !== 'string' || typeof line !== 'string') continue;
    const real = restore(line.replace(/\s+/g, ' ').trim());
    if (!real) continue;
    const key = compactName(real);
    if (!mapped.has(key)) mapped.set(key, product.trim().toUpperCase());
  }
  const byRef = new Map(products.map(p => [p.ref, p]));
  const seen = new Set<string>();
  const lines = allergenLines(listText, legend, catalog).filter(l => { const k = cleanLine(l.line); if (seen.has(k)) return false; seen.add(k); return true; });
  const used = new Set<string>();
  const proposals: AllergenProposal[] = [];
  for (const l of lines) {
    const row: ReportLine = { line: l.line, status: 'not_taken' };
    report.lines.push(row);
    const index = report.lines.length - 1;
    const exact = products.filter(p => compactName(p.name) === compactName(l.name) || compactName(p.name) === compactName(l.name.split('|').at(-1) ?? ''));
    const pick = exact.find(p => !p.isArchived) ?? exact[0];
    const ref = mapped.get(compactName(l.line));
    const viaModel = ref ? byRef.get(ref) : undefined;
    const product = pick ?? (viaModel && lineNamesProduct(l.name, viaModel.name) ? viaModel : undefined);
    if (!product) { row.reason = viaModel ? 'name_mismatch' : 'no_product'; continue; }
    row.product = product.name;
    if (l.problem) { row.reason = l.problem; if (l.unknown) row.unknown = l.unknown; continue; }
    if (!lineInText(l.line, said)) { row.reason = 'not_in_text'; continue; }
    if (product.isMenu) { row.reason = 'menu_product'; continue; }
    if (product.isArchived) { row.reason = 'product_archived'; continue; }
    if (used.has(product.id)) { row.reason = 'duplicate'; continue; }
    used.add(product.id);
    const current = state?.get(product.id)?.allergens;
    if (!l.uncertain.length && current && sameSet(current, codesOf(l.letters, legend))) { row.status = 'unchanged'; continue; }
    if (proposals.length >= MAX_ALLERGEN_LINES) { row.reason = 'limit'; continue; }
    const proposal: AllergenProposal = { kind: 'product.allergens', payload: {
      productId: product.id, letters: l.letters, uncertain: l.uncertain, sourceLine: l.line,
      legend: Object.fromEntries([...l.letters, ...l.uncertain.flatMap(u => u.letters)].sort().map(x => [x, legend.map.get(x)!])),
      ...(legend.custom ? { legendSource: legend.source } : {}),
      ...(l.none ? { none: true as const } : {}), ...(l.choice ? { choice: l.choice } : {}) } };
    proposals.push(proposal);
    rows.set(proposal, index);
    row.status = 'proposed';
    if (l.uncertain.length) row.uncertain = true;
  }
  // A product with a line is named with that line (taken or why not); the others without information are listed.
  const named = new Set(report.lines.filter(r => r.product).map(r => r.product!));
  const covered = new Set([...used]);
  report.withoutLine = products.filter(p => !p.isMenu && !p.isArchived && !covered.has(p.id) && !named.has(p.name)
    && (state ? state.get(p.id)?.allergens == null : !p.foodInfo)).map(p => p.name);
  if (state) {
    const name = new Map(products.map(p => [p.id, p.name]));
    for (const p of proposals.filter(x => x.payload.choice)) {
      const open = (state.get(p.payload.productId)?.options ?? []).filter(id => !covered.has(id) && state.get(id)?.allergens == null)
        .map(id => name.get(id)).filter((n): n is string => !!n);
      if (open.length) report.choicesWithoutLine.push({ product: name.get(p.payload.productId) ?? '', options: open });
    }
  }
  return { proposals, report, rows };
}
