// Generated from packages/messages/src/format.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// Locale formatting for owner messages (docs/NACHRICHTEN_SPRACHE.md "Formate"). The language is the recipient's; the
// currency and the time zone are always the business's. Numbering system and calendar are pinned per language instead
// of trusting the runtime's ICU defaults, which differ between Workers, Deno and Node: Western digits and the Gregorian
// calendar everywhere, also for Arabic and Persian, matching receipts and bank statements (plain "fa" would print
// Persian digits and the Persian calendar).

export type Direction = 'ltr' | 'rtl';
export type LocaleFormat = {
  // The tag handed to Intl.
  readonly intl: string;
  readonly dir: Direction;
  readonly numberingSystem: 'latn';
  readonly calendar: 'gregory';
  // Between the items of a "list" variable.
  readonly listSeparator: string;
};

export const DEFAULT_LOCALE = 'de';

// Every language a message may be formatted in. Which ones have texts is the catalog's business (catalog/index.ts).
export const LOCALE_FORMATS: { readonly [locale: string]: LocaleFormat } = {
  de: { intl: 'de-DE', dir: 'ltr', numberingSystem: 'latn', calendar: 'gregory', listSeparator: ', ' },
  en: { intl: 'en-GB', dir: 'ltr', numberingSystem: 'latn', calendar: 'gregory', listSeparator: ', ' },
  tr: { intl: 'tr-TR', dir: 'ltr', numberingSystem: 'latn', calendar: 'gregory', listSeparator: ', ' },
  ar: { intl: 'ar', dir: 'rtl', numberingSystem: 'latn', calendar: 'gregory', listSeparator: '، ' },
  fa: { intl: 'fa', dir: 'rtl', numberingSystem: 'latn', calendar: 'gregory', listSeparator: '، ' },
};

// The format of a language; an unknown one formats as German, like the text falls back to German.
export function localeFormat(locale: string): LocaleFormat {
  return LOCALE_FORMATS[locale] ?? LOCALE_FORMATS[DEFAULT_LOCALE];
}

const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function cached<T extends Intl.NumberFormat | Intl.DateTimeFormat>(key: string, make: () => T): T {
  let format = cache.get(key) as T | undefined;
  if (!format) cache.set(key, format = make());
  return format;
}

// Counts and minutes: no thousands separator, as the German mails print them today ("1440 Min.").
export function formatNumber(value: number, locale: string): string {
  const f = localeFormat(locale);
  return cached(`n|${f.intl}`, () => new Intl.NumberFormat(f.intl, { useGrouping: false, maximumFractionDigits: 3, numberingSystem: f.numberingSystem })).format(value);
}

export function formatMoney(cents: number, currency: string, locale: string): string {
  const f = localeFormat(locale);
  return cached(`m|${f.intl}|${currency}`, () => new Intl.NumberFormat(f.intl, { style: 'currency', currency, numberingSystem: f.numberingSystem })).format(cents / 100);
}

// A date with time in the business's time zone. Throws a RangeError for an unknown time zone.
export function formatDateTime(at: string | number | Date, timeZone: string, style: 'long' | 'medium', locale: string): string {
  const f = localeFormat(locale);
  return cached(`d|${f.intl}|${style}|${timeZone}`, () => new Intl.DateTimeFormat(f.intl,
    { dateStyle: style, timeStyle: 'short', timeZone, calendar: f.calendar, numberingSystem: f.numberingSystem })).format(new Date(at));
}
