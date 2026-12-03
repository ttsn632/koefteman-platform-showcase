// Name matching (docs/PSEUDONYMISIERUNG.md). Known people come from the database by id and are matched in every spelling
// people actually type: with or without umlauts and Turkish letters ("Müller", "Mueller", "Muller"; "Şahin", "Sahin";
// "Yılmaz", "Yilmaz", "YILMAZ"), any case, with the German genitive ("Müllers"). The detectors below are the optional
// extra layer for names nobody told us about; they are never the only protection.
import type { PlaceholderKind } from './placeholders';

export interface Span { start: number; end: number }

export interface Detector {
  name: string;
  kind: PlaceholderKind;
  find(text: string): Span[];
}

const EQUIVALENT: Record<string, string[]> = {
  a: ['a', 'ä'], ä: ['ä', 'ae', 'a'], o: ['o', 'ö'], ö: ['ö', 'oe', 'o'], u: ['u', 'ü'], ü: ['ü', 'ue', 'u'],
  s: ['s', 'ş'], ş: ['ş', 's'], c: ['c', 'ç'], ç: ['ç', 'c'], g: ['g', 'ğ'], ğ: ['ğ', 'g'], i: ['i', 'ı'], ı: ['ı', 'i'],
  ß: ['ß', 'ss'], e: ['e', 'é', 'è'], é: ['é', 'e'], è: ['è', 'e'],
};
const DIGRAPHS: Record<string, string[]> = { ae: ['ae', 'ä'], oe: ['oe', 'ö'], ue: ['ue', 'ü'], ss: ['ss', 'ß'] };

const escapeClass = (c: string) => c.replace(/[\\\]\[^-]/g, '\\$&');
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Both cases of one letter; the dotted and dotless i are one letter for us ("İbrahim", "IBRAHIM", "ıbrahim").
function cases(c: string): string[] {
  const out = new Set([c, c.toUpperCase(), c.toLowerCase()].filter(x => [...x].length === 1));
  if (c === 'i' || c === 'ı') ['i', 'ı', 'I', 'İ'].forEach(x => out.add(x));
  if (c === 'ß') out.add('ẞ');
  return [...out];
}

function alternatives(options: string[]): string {
  const single = options.filter(o => [...o].length === 1).flatMap(cases);
  const multi = options.filter(o => [...o].length > 1).map(o => [...o].map(c => `[${[...new Set(cases(c))].map(escapeClass).join('')}]`).join(''));
  const parts = [...(single.length ? [`[${[...new Set(single)].map(escapeClass).join('')}]`] : []), ...multi];
  return parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`;
}

// The body of a pattern that matches a name in all the spellings above, without boundaries. Case is spelt out in the
// pattern itself, so callers never need the `i` flag (which would make \p{Lu} match lower-case letters).
export function namePattern(name: string): string {
  const chars = [...name.normalize('NFC').trim().replace(/İ/g, 'i').toLowerCase()];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i], pair = c + (chars[i + 1] ?? '');
    if (DIGRAPHS[pair]) { out += alternatives(DIGRAPHS[pair]); i++; continue; }
    if (/\s/.test(c)) { out += '[\\s\\u00a0]+'; while (/\s/.test(chars[i + 1] ?? '')) i++; continue; }
    if (/[-‐‑]/.test(c)) { out += '(?:[-\\u2010\\u2011]|[\\s\\u00a0])?'; continue; }
    if (/['’`´]/.test(c)) { out += "['’`´]?"; continue; }
    if (c === '.') { out += '\\.?'; continue; }
    if (/\p{L}/u.test(c)) { out += alternatives(EQUIVALENT[c] ?? [c]); continue; }
    out += escapeRegex(c);
  }
  return out;
}

// Any of the names as a whole word; a genitive "s" may follow and stays outside the match.
export function nameRegex(names: string[]): RegExp | null {
  const bodies = [...new Set(names.map(n => n.normalize('NFC').trim()).filter(n => n !== ''))]
    .sort((a, b) => b.length - a.length).map(namePattern);
  if (bodies.length === 0) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${bodies.join('|')})(?=s?(?![\\p{L}\\p{N}_]))`, 'gu');
}

function spans(regex: RegExp, text: string, accept: (match: string) => boolean = () => true): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(regex)) if (accept(m[0])) out.push({ start: m.index!, end: m.index! + m[0].length });
  return out;
}

// One capitalised name word, possibly double-barrelled ("Müller-Lüdenscheidt", "O’Neill").
const WORD = "\\p{Lu}[\\p{Ll}'’]*\\p{Ll}(?:-\\p{Lu}\\p{Ll}+)?";
const NAME = `${WORD}(?:[ \\t]+${WORD})?`;

// "Herr Müller", "Frau Dr. Ayşe Demir", "Familie Kaya", "Sayın Yılmaz"; and the Turkish forms after the name
// ("Tolga Bey", "Ayşe Hanım"). Only the name is replaced, the salutation stays for the model.
export const salutationNames: Detector = {
  name: 'salutation',
  kind: 'person',
  find(text) {
    const before = new RegExp(`(?<=(?:^|[^\\p{L}\\p{N}_])(?:Herrn?|Frau|Hr\\.|Fr\\.|Fam\\.|Familie|Sayın|Sayin)[ \\t]+(?:(?:Dr|Prof)\\.[ \\t]*)*)(?!(?:Dr|Prof)\\.)${NAME}`, 'gu');
    const after = new RegExp(`(?<![\\p{L}\\p{N}_])${NAME}(?=[ \\t]+(?:Bey|Hanım|Hanim)(?![\\p{L}\\p{N}_]))`, 'gu');
    return [...spans(before, text), ...spans(after, text)];
  },
};

// Common first names in the restaurant's customer base (German and Turkish), with a following surname if there is one.
// Deliberately short: a list never covers everybody, it only catches what slipped past the known people.
export const COMMON_FIRST_NAMES = [
  'Anna', 'Maria', 'Julia', 'Laura', 'Lena', 'Lisa', 'Sarah', 'Sophie', 'Emma', 'Mia', 'Hannah', 'Katharina', 'Sabine',
  'Petra', 'Monika', 'Claudia', 'Susanne', 'Ursula', 'Renate', 'Karin', 'Birgit', 'Andrea', 'Nicole', 'Stefanie',
  'Max', 'Peter', 'Thomas', 'Michael', 'Andreas', 'Stefan', 'Christian', 'Markus', 'Daniel', 'Tobias', 'Jan', 'Lukas',
  'Leon', 'Paul', 'Jonas', 'Felix', 'Niklas', 'Klaus', 'Jürgen', 'Uwe', 'Wolfgang', 'Günther', 'Dieter', 'Frank', 'Sven',
  'Mehmet', 'Ahmet', 'Mustafa', 'Ali', 'Hüseyin', 'Hasan', 'İbrahim', 'Murat', 'Emre', 'Burak', 'Tolga', 'Cem', 'Can',
  'Kemal', 'Yusuf', 'Ömer', 'Osman', 'Serkan', 'Volkan', 'Onur', 'Tarık', 'Gökhan', 'Barış', 'Şükrü', 'Erkan', 'Kerem',
  'Ayşe', 'Fatma', 'Emine', 'Hatice', 'Zeynep', 'Elif', 'Merve', 'Özlem', 'Esra', 'Büşra', 'Leyla', 'Selin', 'Aylin',
  'Derya', 'Sevgi', 'Çağla', 'Ebru', 'Deniz', 'Fatima', 'Mohammed', 'Ahmad', 'Yasemin', 'Songül', 'Hülya',
];

// A detector for a list of first names (e.g. COMMON_FIRST_NAMES, or the first names of the restaurant's own customers).
export function firstNameDetector(firstNames: string[] = COMMON_FIRST_NAMES): Detector {
  const bodies = [...new Set(firstNames.map(n => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length).map(namePattern);
  const regex = bodies.length
    ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${bodies.join('|')})(?:[ \\t]+${WORD})?(?=s?(?![\\p{L}\\p{N}_]))`, 'gu')
    : null;
  return {
    name: 'first-name',
    kind: 'person',
    // A name starts with a capital letter; "can" or "deniz" in running text are words, not people.
    find: text => regex ? spans(regex, text, m => /^\p{Lu}/u.test(m)) : [],
  };
}

export const DEFAULT_NAME_DETECTORS: Detector[] = [salutationNames, firstNameDetector()];
