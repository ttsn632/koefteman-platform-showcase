// Generated from packages/messages/src/bidi.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// Right-to-left helpers for Arabic and Persian messages (docs/NACHRICHTEN_SPRACHE.md "Arabisch und Persisch"). In an
// RTL message every variable (an order number, an amount, a Latin business name, a link) is isolated, so it neither
// flips nor drags the surrounding words along: Unicode isolates in plain text, subject and push, <bdi> in HTML. A
// left-to-right message is left exactly as it is.
import { localeFormat, type Direction } from './format.ts';

export const FSI = '⁨';
export const PDI = '⁩';
// Hard direction marks; catalog texts must not contain them, the isolates do that job.
const MARKS = /[‎‏؜‪-‮⁦-⁩]/;
// The first strong character decides how mail clients, iOS and Android lay out a text that has no dir attribute.
const STRONG_RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;
const STRONG_LTR = /[A-Za-zÀ-ʯͰ-ϿЀ-ԯ]/;

export function direction(locale: string): Direction {
  return localeFormat(locale).dir;
}

export function isolateText(value: string, dir: Direction): string {
  return dir === 'rtl' ? FSI + value + PDI : value;
}

export function isolateHtml(html: string, dir: Direction): string {
  return dir === 'rtl' ? `<bdi>${html}</bdi>` : html;
}

// Attributes for <html> and the mail wrapper.
export function htmlLangDir(locale: string): string {
  return `lang="${locale}" dir="${direction(locale)}"`;
}

// The body of an HTML mail in an RTL language, right-aligned; an LTR body is returned unchanged.
export function wrapHtml(html: string, locale: string): string {
  return direction(locale) === 'rtl' ? `<div ${htmlLangDir(locale)} style="text-align:right">${html}</div>` : html;
}

// Options for showNotification(): Web Push carries language and direction explicitly.
export function pushOptions(locale: string): { lang: string; dir: Direction } {
  return { lang: locale, dir: direction(locale) };
}

export function firstStrongDirection(text: string): Direction | null {
  for (const char of text) {
    if (STRONG_RTL.test(char)) return 'rtl';
    if (STRONG_LTR.test(char)) return 'ltr';
  }
  return null;
}

export function hasDirectionMarks(text: string): boolean {
  return MARKS.test(text);
}
