// Generated from packages/messages/src/catalog/index.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// The catalog languages. German is the source; a translation is added here with its file (tr.ts, ar.ts …) and its
// format in format.ts, and tests/catalog-sync.test.mjs then holds it to every German key.
import de from './de.ts';
import type { TranslatedEntry } from '../types.ts';

export type MessageKey = keyof typeof de;
export type Translation = { readonly [K in MessageKey]?: TranslatedEntry };

export const SOURCE = de;
export const TRANSLATIONS: { readonly [locale: string]: Translation } = {};
