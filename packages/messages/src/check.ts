// The checks that keep every catalog language in step with German (tests/catalog-sync.test.mjs). Errors fail CI;
// warnings list translations made from an older German text.
import { direction, firstStrongDirection, hasDirectionMarks } from './bidi';
import { pluralCategories, textForms } from './plural';
import type { Catalog, Entry, PluralCategory, Text, TranslatedEntry } from './types';

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
const ORDER: PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];
const PARTS = ['subject', 'text'] as const;

export function placeholders(text: Text): string[] {
  return [...new Set(textForms(text).flatMap(form => [...form.matchAll(PLACEHOLDER)].map(m => m[1])))].sort();
}

// A short fingerprint of a German entry's texts (cyrb53), so a translation can say which German text it
// was made from. Not a security hash.
export function sourceHash(entry: Entry): string {
  const canonical = (t: Text | undefined) => t === undefined || typeof t === 'string' ? t ?? null : ORDER.filter(c => t[c] !== undefined).map(c => [c, t[c]]);
  const input = JSON.stringify([canonical(entry.subject), canonical(entry.text)]);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const pluralForms = (text: Text) => typeof text === 'string' ? null : ORDER.filter(c => text[c] !== undefined);

// The German source on its own: every placeholder declared, every declared variable used, plural forms complete.
export function sourceProblems(source: Catalog, locale = 'de'): string[] {
  const errors: string[] = [];
  for (const [key, entry] of Object.entries(source)) {
    const used = [...new Set(PARTS.flatMap(p => entry[p] === undefined ? [] : placeholders(entry[p]!)))].sort();
    const declared = Object.keys(entry.vars ?? {}).sort();
    for (const name of used) if (!declared.includes(name)) errors.push(`${key}: {${name}} is not declared in vars`);
    for (const name of declared) if (!used.includes(name)) errors.push(`${key}: variable ${name} is not used`);
    const plural = PARTS.some(p => entry[p] !== undefined && typeof entry[p] !== 'string');
    if (plural && (!entry.plural || entry.vars?.[entry.plural] !== 'number')) errors.push(`${key}: plural forms need a number variable in plural`);
    if (!plural && entry.plural) errors.push(`${key}: plural ${entry.plural} without plural forms`);
    for (const p of PARTS) {
      const forms = entry[p] === undefined ? null : pluralForms(entry[p]!);
      if (forms && !same(forms, pluralCategories(locale))) errors.push(`${key}: ${p} has plural forms ${forms.join(',')}, ${locale} needs ${pluralCategories(locale).join(',')}`);
    }
  }
  return errors;
}

// One translation against German: the same keys, the same placeholders, the plural forms of its language, RTL texts
// starting with an RTL letter and free of hard direction marks; a translation of an older German text only warns.
export function catalogProblems(source: Catalog, translation: { readonly [key: string]: TranslatedEntry | undefined }, locale: string) {
  const errors: string[] = [], warnings: string[] = [];
  for (const key of Object.keys(source)) if (!translation[key]) errors.push(`${locale} ${key}: missing`);
  for (const [key, t] of Object.entries(translation)) {
    const entry = source[key];
    if (!t) continue;
    if (!entry) { errors.push(`${locale} ${key}: not a German key`); continue; }
    for (const p of PARTS) {
      if ((entry[p] === undefined) !== (t[p] === undefined)) { errors.push(`${locale} ${key}: ${p} ${entry[p] === undefined ? 'is not in German' : 'is missing'}`); continue; }
      if (entry[p] === undefined) continue;
      const theirs = placeholders(t[p]!), ours = placeholders(entry[p]!);
      if (!same(theirs, ours)) errors.push(`${locale} ${key}: ${p} has {${theirs.join('},{')}}, German has {${ours.join('},{')}}`);
      const forms = pluralForms(t[p]!), german = pluralForms(entry[p]!);
      if (!german && forms) errors.push(`${locale} ${key}: ${p} has plural forms, German has none`);
      if (german && !forms) errors.push(`${locale} ${key}: ${p} needs the plural forms ${pluralCategories(locale).join(',')}`);
      if (german && forms && !same(forms, pluralCategories(locale))) errors.push(`${locale} ${key}: ${p} has plural forms ${forms.join(',')}, ${locale} needs ${pluralCategories(locale).join(',')}`);
      if (direction(locale) === 'rtl') for (const form of textForms(t[p]!)) {
        if (firstStrongDirection(form) !== 'rtl') errors.push(`${locale} ${key}: ${p} does not start with a right-to-left letter`);
        if (hasDirectionMarks(form)) errors.push(`${locale} ${key}: ${p} contains a hard direction mark`);
      }
    }
    if (t.sourceHash !== sourceHash(entry)) warnings.push(`${locale} ${key}: made from an older German text`);
  }
  return { errors, warnings };
}
