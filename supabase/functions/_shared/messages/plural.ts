// Generated from packages/messages/src/plural.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// Plural forms by the CLDR rules of the language (Intl.PluralRules): German, English and Turkish have "one" and
// "other", Arabic has six (zero, one, two, few, many, other). A catalog text with plural forms is an object keyed by
// category; "other" is the form for anything the text does not cover.
import { localeFormat } from './format.ts';
import type { PluralCategory, Text } from './types.ts';

const rules = new Map<string, Intl.PluralRules>();
function pluralRules(locale: string) {
  const intl = localeFormat(locale).intl;
  let r = rules.get(intl);
  if (!r) rules.set(intl, r = new Intl.PluralRules(intl));
  return r;
}

export function pluralCategory(count: number, locale: string): PluralCategory {
  return pluralRules(locale).select(count) as PluralCategory;
}

// The categories the language needs, in CLDR order.
export function pluralCategories(locale: string): PluralCategory[] {
  return pluralRules(locale).resolvedOptions().pluralCategories as PluralCategory[];
}

export function selectText(text: Text, count: number | undefined, locale: string): string {
  if (typeof text === 'string') return text;
  if (typeof count !== 'number' || !Number.isFinite(count)) throw new TypeError('a plural text needs a finite count');
  return text[pluralCategory(count, locale)] ?? text.other;
}

// Every form of a text, for the checks.
export function textForms(text: Text): string[] {
  return typeof text === 'string' ? [text] : Object.values(text).filter((v): v is string => typeof v === 'string');
}
