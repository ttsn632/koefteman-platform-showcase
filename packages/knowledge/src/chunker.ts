// Chunker of the Wissenskern (docs/WISSENSKERN.md): cuts a document's text, page by page as knowledge_subject_v1
// answers it, into sections (chunks) for embedding. Deterministic (same pages and options, same chunks) and pure.
// * Page-linked: a chunk never crosses a page; it names its page (1-based) and its offsets on that page.
// * Exact: every chunk is a substring of its page (trimmed of surrounding whitespace), so the database can check that
//   it stands there (202610311001) and a citation can point at the original wording.
// * Structure first: the text is split at paragraphs (blank lines), then sentences, then lines, then words, and only
//   a single overlong word is cut hard. Receipt and invoice lines ("Tomaten 12,00 EUR") stay whole.
// * Tables: consecutive lines with column structure (separators or amounts at line ends) stay as one block; a table is
//   only cut when it alone exceeds maxChars (then at line, word, or hard boundaries).
// * German-aware sentences: a period ends a sentence only before an upper-case letter, digit or quote, and not after
//   common abbreviations (z. B., Nr., Str., ggf., inkl., MwSt., ...), single initials or ordinal numbers ("1. Oktober").
// * Overlap: a chunk repeats up to overlapChars of the end of the previous chunk of the same page, starting at a
//   section or word boundary, so a fact cut at a border is found from both sides.

export const CHUNKER_VERSION = 2;

export interface ChunkPage {
  page: number;
  text: string;
}

export interface Chunk {
  page: number;
  // Position in the document, 0-based, across pages.
  index: number;
  content: string;
  // Offsets of content on its page (UTF-16 code units, as String.prototype.slice).
  start: number;
  end: number;
  // Rough size for budgeting (about four characters per token); the model reports the real count.
  tokenEstimate: number;
}

export interface ChunkOptions {
  // Longest chunk in characters (default 1500; the embedding model reads up to 2048 tokens).
  maxChars?: number;
  // Characters of the previous chunk repeated at the start of the next one on the same page (default 200).
  overlapChars?: number;
}

export const DEFAULT_MAX_CHARS = 1500;
export const DEFAULT_OVERLAP_CHARS = 200;

interface Span {
  start: number;
  end: number;
  // Starts a new paragraph (after a blank line, or the page start).
  paragraph: boolean;
}

// Lower-case forms (without the final period) after which a period does not end a sentence.
const ABBREVIATIONS = new Set([
  'abs', 'abt', 'allg', 'anh', 'anm', 'art', 'aufl', 'bd', 'bes', 'betr', 'bspw', 'bzgl', 'bzw', 'ca', 'co', 'dgl', 'dipl', 'dr',
  'drs', 'eigtl', 'einschl', 'entspr', 'erg', 'etc', 'evtl', 'exkl', 'fa', 'ff', 'fr', 'gem', 'gegr', 'ggf', 'ggfs', 'gmbh', 'hr',
  'hrn', 'hrsg', 'inkl', 'ing', 'jh', 'jr', 'kap', 'kfm', 'kl', 'kto', 'lfd', 'lt', 'max', 'min', 'mio', 'mrd', 'mtl', 'mwst',
  'nr', 'nrn', 'pkt', 'pos', 'prof', 'rd', 'rg', 'rechn', 'sen', 'sog', 'st', 'std', 'str', 'tab', 'tel', 'tsd', 'usf', 'ust',
  'usw', 'vgl', 'vj', 'vs', 'zt', 'zzgl', 'ziff', 'zit', 'zw',
]);

const UPPER_OR_DIGIT = /[\p{Lu}\p{N}"'„“«»(]/u;
const WORD_BEFORE = /([\p{L}\p{N}]+)$/u;
const SENTENCE_END = /[.!?…]+["'“”»)]*(?=\s)/gu;
const COLUMN_SEP = /\t|\|| {2,}/;
const AMOUNT_AT_END = /(?:^|\s)(?:\d{1,3}(?:[.\s]\d{3})*|\d+)[,.]\d{2}\s*(?:€|EUR|Euro)?\s*$/iu;
const TABLE_RULE = /^[\s|:+\-_=]{3,}$/u;

function isSentenceBoundary(text: string, punctEnd: number, punct: string): boolean {
  // The next visible character must open a sentence.
  const rest = text.slice(punctEnd);
  const next = rest.match(/^\s+(\S)/u);
  if (!next || !UPPER_OR_DIGIT.test(next[1])) return false;
  if (!punct.startsWith('.')) return true;
  if (punct.length > 1) return true; // "..." or ".)" end a sentence
  const before = text.slice(0, punctEnd - 1).match(WORD_BEFORE);
  if (!before) return true;
  const word = before[1];
  if (/^\p{N}+$/u.test(word)) return false; // ordinal or date part: "am 1. Oktober", "31. 10."
  if (word.length === 1) return false; // initial or one-letter abbreviation: "M. Müller", "z. B.", "u. a."
  // "z.B." and "d.h.": a letter, a period and a letter before this period.
  if (/\p{L}\.\p{L}$/u.test(text.slice(0, punctEnd - 1))) return false;
  return !ABBREVIATIONS.has(word.toLowerCase());
}

// Trims whitespace off a range; null when nothing visible is left.
function trimmed(text: string, start: number, end: number): [number, number] | null {
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return start < end ? [start, end] : null;
}

// Cuts [start, end) at the given break positions (each piece ends at a break), trimmed, empty pieces dropped.
function cutAt(text: string, start: number, end: number, breaks: number[]): Array<[number, number]> {
  const pieces: Array<[number, number]> = [];
  let from = start;
  for (const at of [...breaks.filter(b => b > start && b < end), end]) {
    const piece = trimmed(text, from, at);
    if (piece) pieces.push(piece);
    from = at;
  }
  return pieces;
}

function sentenceBreaks(text: string, start: number, end: number): number[] {
  const slice = text.slice(start, end);
  const breaks: number[] = [];
  for (const m of slice.matchAll(SENTENCE_END)) {
    const punctEnd = (m.index ?? 0) + m[0].length;
    if (isSentenceBoundary(slice, punctEnd, m[0])) breaks.push(start + punctEnd);
  }
  return breaks;
}

function lineBreaks(text: string, start: number, end: number): number[] {
  const breaks: number[] = [];
  for (let i = start; i < end; i++) if (text[i] === '\n') breaks.push(i + 1);
  return breaks;
}

function wordBreaks(text: string, start: number, end: number): number[] {
  const breaks: number[] = [];
  for (let i = start + 1; i < end; i++) if (/\s/u.test(text[i - 1]) && !/\s/u.test(text[i])) breaks.push(i);
  return breaks;
}

function isTableLikeLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (TABLE_RULE.test(t)) return true;
  if (COLUMN_SEP.test(t) && t.split(COLUMN_SEP).filter(c => c.length > 0).length >= 2) return true;
  return AMOUNT_AT_END.test(t) && /\S+\s+\S+/.test(t);
}

// Consecutive table-like lines (at least two) as [start, end) ranges inside [from, to).
function tableBlocks(text: string, from: number, to: number): Array<[number, number]> {
  const lines: Array<{ start: number; end: number; table: boolean }> = [];
  let lineStart = from;
  for (let i = from; i <= to; i++) {
    if (i === to || text[i] === '\n') {
      const contentEnd = i;
      const line = text.slice(lineStart, contentEnd);
      if (line.trim()) lines.push({ start: lineStart, end: contentEnd, table: isTableLikeLine(line) });
      lineStart = i + 1;
    }
  }
  const blocks: Array<[number, number]> = [];
  let run = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && lines[i].table) {
      run++;
      continue;
    }
    if (run >= 2) {
      const first = lines[i - run];
      const last = lines[i - 1];
      const range = trimmed(text, first.start, last.end);
      if (range) blocks.push(range);
    }
    run = 0;
  }
  return blocks;
}

// Hard cut inside a single overlong word (never inside a surrogate pair).
function hardCut(text: string, start: number, end: number, max: number): Array<[number, number]> {
  const pieces: Array<[number, number]> = [];
  for (let s = start; s < end;) {
    let e = Math.min(s + max, end);
    if (e < end && /[\uDC00-\uDFFF]/.test(text[e])) e--;
    pieces.push([s, e]);
    s = e;
  }
  return pieces;
}

// Splits a range into pieces of at most max characters. Table blocks stay whole unless one table alone exceeds max
// (then lines, words, hard cut). Elsewhere: sentences, lines, words, hard cut.
function split(text: string, start: number, end: number, max: number, level = 0): Array<[number, number]> {
  if (end - start <= max) return [[start, end]];

  if (level === 0) {
    const tables = tableBlocks(text, start, end);
    if (tables.length) {
      const segments: Array<[number, number, boolean]> = [];
      let cursor = start;
      for (const [ts, te] of tables) {
        if (ts > cursor) segments.push([cursor, ts, false]);
        segments.push([ts, te, true]);
        cursor = te;
      }
      if (cursor < end) segments.push([cursor, end, false]);
      if (segments.length > 1 || segments[0][2]) {
        return segments.flatMap(([s, e, isTable]) => {
          const range = trimmed(text, s, e);
          if (!range) return [];
          if (!isTable) return split(text, range[0], range[1], max, 0);
          if (range[1] - range[0] <= max) return [range];
          // Oversized table: cut at lines/words/hard only (no sentence cuts inside the table).
          return split(text, range[0], range[1], max, 1);
        });
      }
    }
  }

  const finders = level === 0 ? [sentenceBreaks, lineBreaks, wordBreaks] : [lineBreaks, wordBreaks];
  for (let l = 0; l < finders.length; l++) {
    const pieces = cutAt(text, start, end, finders[l](text, start, end));
    if (pieces.length > 1) {
      const nextLevel = level === 0 ? (l === 0 ? 0 : 1) : 1;
      return pieces.flatMap(([s, e]) => split(text, s, e, max, nextLevel));
    }
  }
  return hardCut(text, start, end, max);
}

// The page as spans of at most max characters, each marked when it starts a paragraph.
function spans(text: string, max: number): Span[] {
  const result: Span[] = [];
  const paragraphs = /\n[ \t\r]*\n/gu;
  let from = 0;
  const bounds: Array<[number, number]> = [];
  for (const m of text.matchAll(paragraphs)) {
    bounds.push([from, m.index ?? 0]);
    from = (m.index ?? 0) + m[0].length;
  }
  bounds.push([from, text.length]);
  for (const [s, e] of bounds) {
    const range = trimmed(text, s, e);
    if (!range) continue;
    split(text, range[0], range[1], max).forEach(([ps, pe], i) => result.push({ start: ps, end: pe, paragraph: i === 0 }));
  }
  return result;
}

function validOptions(options: ChunkOptions): { max: number; overlap: number } {
  const max = options.maxChars ?? DEFAULT_MAX_CHARS;
  const overlap = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  if (!Number.isInteger(max) || max < 50 || max > 8000) throw new RangeError('maxChars must be an integer between 50 and 8000');
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= max / 2) throw new RangeError('overlapChars must be an integer below half of maxChars');
  return { max, overlap };
}

// Where the next chunk starts so it repeats the end of the previous one [prevStart, prevEnd): the first span or word
// start at or after prevEnd - overlap (and after prevStart), such that the next span still fits; else the span itself.
function overlapStart(text: string, list: Span[], next: number, prevStart: number, prevEnd: number, overlap: number, max: number): number {
  const nextSpan = list[next];
  if (overlap === 0) return nextSpan.start;
  const earliest = Math.max(prevEnd - overlap, prevStart + 1);
  const candidates = new Set<number>();
  for (const s of list) if (s.start >= earliest && s.start < prevEnd) candidates.add(s.start);
  for (const b of wordBreaks(text, earliest - 1, prevEnd)) if (b >= earliest) candidates.add(b);
  for (const c of [...candidates].sort((a, b) => a - b)) {
    if (nextSpan.end - c <= max) return trimmed(text, c, nextSpan.end)?.[0] ?? nextSpan.start;
  }
  return nextSpan.start;
}

function chunkPage(page: ChunkPage, max: number, overlap: number, firstIndex: number): Chunk[] {
  const { text } = page;
  const list = spans(text, max);
  const chunks: Chunk[] = [];
  let i = 0;
  let start = list.length ? list[0].start : 0;
  while (i < list.length) {
    let end = list[i].end;
    i++;
    // Add spans while they fit; close early at a paragraph start once the chunk is well filled.
    while (i < list.length && list[i].end - start <= max && !(list[i].paragraph && end - start >= max * 0.6)) {
      end = list[i].end;
      i++;
    }
    const content = text.slice(start, end);
    chunks.push({ page: page.page, index: firstIndex + chunks.length, content, start, end, tokenEstimate: Math.ceil(content.length / 4) });
    if (i < list.length) start = overlapStart(text, list, i, start, end, overlap, max);
  }
  return chunks;
}

// All chunks of a document. Pages without visible text yield none; pages are taken in the given order.
export function chunkPages(pages: ChunkPage[], options: ChunkOptions = {}): Chunk[] {
  const { max, overlap } = validOptions(options);
  const chunks: Chunk[] = [];
  for (const page of pages) {
    if (!Number.isInteger(page.page) || page.page < 1) throw new RangeError('page must be a positive integer');
    if (typeof page.text !== 'string') continue;
    chunks.push(...chunkPage(page, max, overlap, chunks.length));
  }
  return chunks;
}
