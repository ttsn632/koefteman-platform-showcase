// Generated from packages/messages/src/types.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// Shapes of the message catalog (docs/NACHRICHTEN_SPRACHE.md). German (catalog/de.ts) is the source: it declares the
// keys, the typed variables and the plural variable. A translation only carries texts plus its review state; everything
// else comes from the German entry of the same key.

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
// A text, or one text per CLDR plural category of the language ("other" is always there).
export type Text = string | ({ readonly [C in PluralCategory]?: string } & { readonly other: string });

// What a variable holds. The renderer formats it per language; callers never pass pre-formatted German strings.
//   text      a plain string (a business name, a link, an order number)
//   number    a count or minutes, without thousands separator, as the mails print them today
//   money     { cents, currency }: the currency is always the business's, never converted
//   dateTime.long / dateTime.medium   { at, timeZone }: the time zone is always the business's
//   message   another catalog entry in the same language (a role, a signal label, a status)
//   lines     catalog entries or strings, one per line
//   list      catalog entries or strings, joined with the language's list separator
export type VarKind = 'text' | 'number' | 'money' | 'dateTime.long' | 'dateTime.medium' | 'message' | 'lines' | 'list';

export type Entry = {
  readonly subject?: Text;
  readonly text: Text;
  readonly vars?: { readonly [name: string]: VarKind };
  // The number variable that picks the plural form of subject and text.
  readonly plural?: string;
};
export type Catalog = { readonly [key: string]: Entry };

// An entry of a translated catalog (tr.ts, ar.ts …): the texts plus how they were made.
export type TranslatedEntry = {
  readonly subject?: Text;
  readonly text: Text;
  readonly status: 'machine' | 'reviewed';
  readonly reviewedBy?: string;
  // sourceHash() of the German entry the translation was made from; a different hash means the German text changed since.
  readonly sourceHash: string;
};

export type Money = { cents: number; currency: string };
export type Instant = { at: string | number | Date; timeZone: string };
