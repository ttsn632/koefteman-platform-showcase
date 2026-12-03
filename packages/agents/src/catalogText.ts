// Text rules of Usta in Sortiment (docs/USTA_SORTIMENT.md), shared by the single proposals (sortiment.ts) and the
// draft of a whole menu (menuDraft.ts).

// Health, allergen, diet, religious and origin claims: never in what the model writes itself (allergens and additives
// belong in the declaration fields, LMIV). A name may carry one only when the person wrote that name themselves
// (copied, not invented).
export const CLAIM = /(allergen|gluten|laktose|lactose|vegan|vegetarisch|halal|koscher|gesund|(?<![\p{L}])bio|diät|diaet|kalori|zucker ?frei|nussfrei|ohne nüsse|zusatzstoff|konservierungsstoff|(?<![\p{L}\p{N}])e[- ]?\d{3}(?![\p{L}\p{N}]))/iu;
// In a description the person wrote, the only claim is "vegetarisch"/"vegan" (owner's word of 03.11.2026, option a);
// everything else stays as written ("ohne Milch", "glutenfrei", allergen words; an allergen statement only gets the
// choice, allergenHint). The same meaning as agent_text_has_claim of migration 202611031901, the database's check of
// every description.
export const DESCRIPTION_CLAIM = /(vegan|vegetarisch)/iu;

// A description with a claim keeps everything but the claim (owner's word of 03.11.2026, option a: "nur das Wort
// weglassen, Rest übernehmen, dem Nutzer melden"): only the word goes, in every sentence: the whole word
// ("Vegetarischer", "veganes"), a word that only qualifies or negates it ("100 %", "rein", "nicht"), plus a joiner or
// separator it leaves dangling. removed: the claim words taken out, as written. text: what is left, ''
// when nothing but such words is.
const WORD_CHAR = /[\p{L}\p{N}]/u;
const QUALIFIER = /(?:^|[^\p{L}])((?:100\s?%|rein|garantiert|nicht)\s*:?\s*)$/iu;
const QUALIFIER_WORDS = new Set(['rein', 'garantiert', 'nicht', 'mit', 'und', 'oder', 'sowie']);
// Where something was taken out: the cleanup touches only the separators and joiners next to it, never the rest.
const GAP = '\u0000';
const JOINER = String.raw`(?:und|oder|sowie|mit|&|\+)(?![\p{L}])`;
const RUN = String.raw`[\s,;:/–-]*${GAP}[\s,;:/–${GAP}-]*`;
function withoutClaimWords(s: string, removed: string[]): string {
  let t = s;
  for (let i = 0; i < 20; i++) {
    const m = DESCRIPTION_CLAIM.exec(t);
    if (!m) break;
    let start = m.index;
    let end = m.index + m[0].length;
    while (start > 0 && WORD_CHAR.test(t[start - 1])) start--;
    while (end < t.length && WORD_CHAR.test(t[end])) end++;
    // A word that only qualifies the claim goes with it ("100 % vegan", "nicht vegan").
    const qualifier = QUALIFIER.exec(t.slice(0, start));
    if (qualifier) start -= qualifier[1].length;
    removed.push(t.slice(start, end));
    t = `${t.slice(0, start)} ${GAP} ${t.slice(end)}`;
  }
  return t;
}
function closeGaps(s: string): string {
  let t = s.replace(new RegExp(String.raw`\(\s*${GAP}[\s,;:–${GAP}-]*\)`, 'gu'), GAP);
  for (let i = 0; i < 4; i++) {
    t = t.replace(new RegExp(String.raw`(?<![\p{L}])${JOINER}\s*${GAP}(?=[\s${GAP}]*(?:[,.;:!?)]|$))`, 'giu'), GAP)
      .replace(new RegExp(String.raw`(?<=(?:^|[,;:(–-])[\s${GAP}]*${GAP})\s*${JOINER}`, 'giu'), GAP);
  }
  return t
    .replace(new RegExp(String.raw`^${RUN}(?:[.!?]\s*)?`, 'u'), '')
    .replace(new RegExp(String.raw`${RUN}$`, 'u'), '')
    .replace(new RegExp(String.raw`([.!?])${RUN}[.!?]`, 'gu'), '$1')
    .replace(new RegExp(`${RUN}(?=[.!?])`, 'gu'), '')
    .replace(new RegExp(`${RUN}(?=${JOINER})`, 'giu'), ' ')
    .replace(new RegExp(RUN, 'gu'), run => { const sep = /[,;:–-]/.exec(run); return sep ? `${sep[0] === '–' || sep[0] === '-' ? ' ' : ''}${sep[0]} ` : ' '; })
    .replace(/\s+/g, ' ').trim();
}
export function withoutClaims(description: string): { text: string; removed: string[] } {
  if (!DESCRIPTION_CLAIM.test(description)) return { text: description, removed: [] };
  const removed: string[] = [];
  let text = closeGaps(withoutClaimWords(description, removed));
  if (/^\p{Lu}/u.test(description.trim()) && /^\p{Ll}/u.test(text)) text = text[0].toLocaleUpperCase('de') + text.slice(1);
  if (DESCRIPTION_CLAIM.test(text) || !text.split(/[^\p{L}]+/u).some(w => w && !QUALIFIER_WORDS.has(w.toLocaleLowerCase('de')))) text = '';
  return { text, removed: [...new Set(removed.map(r => r.replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean))].slice(0, 5) };
}

// A description that seems to carry allergen information (owner's word of 03.11.2026: never cut it silently, the
// person chooses): a clause "Enthält …", "Allergene …" or "(kann) Spuren von …" at the start of a sentence, after a
// separator or in brackets, naming one of the 14 LMIV allergens as a whole word (Gluten/Weizen/…, Krebstiere, Ei/Eier,
// Fisch, Erdnüsse, Soja, Milch/Laktose, Schalenfrüchte/Nüsse, Sellerie, Senf, Sesam, Sulfite, Lupinen, Weichtiere) or
// Allergen/Spuren. Only a hint: "Fischmenü – enthält Fischfilet" or "enthält Senfsoße" is no allergen clause; "2 Eier"
// is. original: the description as the person wrote it; kept: what is stored (withoutClaims of it). short: kept
// without that clause, only when exactly one such clause can be cut cleanly (to the end of its sentence or its
// bracket, brackets balanced) and something is left; the database checks it again (migration 202611031901).
const ALLERGEN_CLAUSE = /(?<=(?:^|[.!?,;:(–-])\s*)(?:enthält|allergene?|(?:kann\s+)?spuren\s+(?:von|an))(?![\p{L}])(?:[^.!?()]|\([^()]*\)|(?<=(?<![\p{L}])(?:u|bzw|ca|usw|evtl|inkl|ggf|z\.\s?B))\.|(?<=(?<![\p{L}])z)\.(?=\s?B\.))*/giu;
// The 14 LMIV allergens (and the words Allergen/Spuren) as whole words.
const ALLERGEN_WORD = String.raw`(?:allergene?n?|spuren|gluten|weizen|roggen|gerste|hafer|dinkel|krebstiere?n?|ei|eier|eiern|fisch|fische|fischen|erdnuss|erdnüsse|erdnüssen|soja|milch|laktose|lactose|schalenfrüchte?n?|nuss|nüsse|nüssen|mandeln?|haselnuss|haselnüsse|haselnüssen|walnuss|walnüsse|walnüssen|cashews?|cashewkerne?n?|pistazien?|sellerie|senf|sesam|sulfite?n?|schwefeldioxid|lupinen?|weichtiere?n?)(?![\p{L}])`;
const ALLERGEN_NAME = new RegExp(String.raw`(?<![\p{L}])${ALLERGEN_WORD}`, 'iu');
export function allergenHint(original: string, kept: string): { short?: string } | undefined {
  const clauses = [...original.matchAll(ALLERGEN_CLAUSE)].filter(m => ALLERGEN_NAME.test(m[0]));
  if (!clauses.length) return undefined;
  if (clauses.length > 1) return {};
  const s = clauses[0].index!;
  const e = s + clauses[0][0].trimEnd().length;
  let p = s - 1;
  while (p >= 0 && /\s/.test(original[p])) p--;
  const before = p >= 0 ? original[p] : '';
  const after = original[e] ?? '';
  let cut: [number, number] | null = null;
  if (before === '(' && after === ')') cut = p > 0 && original[p - 1] === ' ' ? [p - 1, e + 1] : [p, e + 1 + (original[e + 1] === ' ' ? 1 : 0)];
  else if (after !== '' && !/[.!?]/.test(after)) cut = null;
  else if (before === '') cut = [0, after ? e + 1 + (original.slice(e + 1).match(/^\s*/)![0].length) : e];
  else if (/[.!?]/.test(before)) cut = [p + 1, after ? e + 1 : e];
  else if (/[,;:–-]/.test(before)) { let q = p; while (q > 0 && /\s/.test(original[q - 1])) q--; cut = [q, e]; }
  if (!cut) return {};
  const short = withoutClaims(original.slice(0, cut[0]) + original.slice(cut[1])).text.trim();
  return short && /\p{L}/u.test(short) && contiguousCut(kept, short) ? { short } : {};
}
// Whether short is full with exactly one contiguous part cut out (as the database checks it).
function contiguousCut(full: string, short: string): boolean {
  if (!short || short.length >= full.length) return false;
  let pre = 0;
  while (pre < short.length && full[pre] === short[pre]) pre++;
  let suf = 0;
  while (suf < short.length - pre && full[full.length - 1 - suf] === short[short.length - 1 - suf]) suf++;
  return pre + suf === short.length;
}

export const MAX_PRICE_CENTS = 100000;
export const MAX_DESCRIPTION_LENGTH = 500;

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const text = (v: unknown, max: number) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
export const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
export const sameName = (a: string, b: string) => a.localeCompare(b, 'de', { sensitivity: 'accent' }) === 0;
export const folded = (v: string) => v.replace(/\s+/g, ' ').trim().toLocaleLowerCase('de');
// The slug of a name as public.agent_slugify (migration 202611022101) derives it; null when nothing is left.
const SLUG_FROM = 'ÄÖÜäöüßÀÁÂÃÅàáâãåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕòóôõÙÚÛùúûÇçÑñŞşĞğİı';
const SLUG_TO = 'AOUaousAAAAAaaaaaEEEEeeeeIIIIiiiiOOOOooooUUUuuuCcNnSsGgIi';
export const slugify = (v: string) => [...v].map(c => { const i = SLUG_FROM.indexOf(c); return i < 0 ? c : SLUG_TO[i]; }).join('')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || null;
// Letters and digits only, single spaced, lower case: "Mit Reis, Salat & Soße!" -> "mit reis salat soße".
export const words = (v: string) => v.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// The words without joiners ("und", "mit", "sowie"; "&" and "+" are no words): "Köfte mit Röstzwiebeln & Käsesoße" is
// in "Köfte, Röstzwiebeln und Käsesoße".
const JOINER_WORDS = new Set(['und', 'mit', 'sowie']);
export const looseWords = (v: string) => words(v).split(' ').filter(w => w && !JOINER_WORDS.has(w)).join(' ');
// Whether a description is word for word in the person's text (in that sense).
export function inText(description: string, said: string): boolean {
  const w = looseWords(description);
  return !!w && ` ${looseWords(said)} `.includes(` ${w} `);
}

// Euro (as the model gives it) to cents within 0,01–1.000 € (or from 0 with zero), else null.
export function cents(v: unknown, zero = false): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const c = Math.round(v * 100);
  return c >= (zero ? 0 : 1) && c <= MAX_PRICE_CENTS ? c : null;
}

// Whether the person's text names this price ("8,50", "8.50", "8,5", "8 €", "8,-", "0,50", ",50", "50 ct"): a price of
// the draft must come from the text, never be made up.
export function priceInText(priceCents: number, said: string): boolean {
  const e = Math.floor(priceCents / 100);
  const c = priceCents % 100;
  const two = String(c).padStart(2, '0');
  const variants = c === 0
    ? [`${e}`, `${e},00`, `${e}.00`, `${e},-`, `${e}.-`]
    : [`${e},${two}`, `${e}.${two}`, ...(c % 10 === 0 ? [`${e},${c / 10}`, `${e}.${c / 10}`] : []), ...(e === 0 ? [`,${two}`, `.${two}`] : [])];
  const escaped = variants.map(v => v.replace(/\./g, '\\.'));
  const number = new RegExp(`(?<![\\d.,])(?:${escaped.join('|')})(?![\\d]|[.,]\\d)`, 'u');
  if (number.test(said)) return true;
  return e === 0 && new RegExp(`(?<![\\d.,])${c}\\s?(?:ct|cent)\\b`, 'iu').test(said);
}
