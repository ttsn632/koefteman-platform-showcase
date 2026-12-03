// Generated from packages/messages/src/render.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// renderMessage(key, locale, vars): an owner message in the recipient's language (docs/NACHRICHTEN_SPRACHE.md).
// Variables are typed values that are formatted here per language (format.ts), plural forms follow the language's
// rules (plural.ts), and in an RTL language every variable is isolated (bidi.ts). A key the language lacks is rendered in
// German and reported as message_fallback, without any content.
// One call gives subject, plain text and HTML-escaped text; the sender adds its own HTML frame.
import { SOURCE, TRANSLATIONS, type MessageKey, type Translation } from './catalog/index.ts';
import { isolateHtml, isolateText } from './bidi.ts';
import { DEFAULT_LOCALE, formatDateTime, formatMoney, formatNumber, localeFormat, type Direction } from './format.ts';
import { selectText } from './plural.ts';
import type { Catalog, Entry, Instant, Money, Text, VarKind } from './types.ts';

type Source = typeof SOURCE;
type Spec<K extends MessageKey> = Source[K] extends { vars: infer V } ? V : {};
type ValueOf<S> = S extends 'text' ? string
  : S extends 'number' ? number
  : S extends 'money' ? Money
  : S extends 'dateTime.long' | 'dateTime.medium' ? Instant
  : S extends 'message' ? MessageRef
  : S extends 'lines' | 'list' ? ReadonlyArray<string | MessageRef>
  : never;
export type MessageVars<K extends MessageKey> = { -readonly [N in keyof Spec<K>]: ValueOf<Spec<K>[N]> };
// Another catalog entry as a variable: its key, with its own variables when it has any.
export type MessageRef = { [K in MessageKey]: keyof Spec<K> extends never ? K | { key: K } : { key: K; vars: MessageVars<K> } }[MessageKey];
export type { MessageKey };

export type FallbackReason = 'unsupported_locale' | 'missing_key';
export type FallbackEvent = { key: string; locale: string; reason: FallbackReason };
export type RenderOptions = { onFallback?: (event: FallbackEvent) => void };
export type Rendered<K extends string = string> = {
  key: K;
  // The language the message was rendered in: the requested one, or German.
  locale: string;
  lang: string;
  dir: Direction;
  fallback: boolean;
  subject: K extends MessageKey ? Source[K] extends { subject: unknown } ? string : undefined : string | undefined;
  text: string;
  // The text HTML-escaped, variables in <bdi> for an RTL language; line breaks are left to the sender.
  html: string;
};

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
const esc = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
const TAG = /^[a-z]{2,3}$/;

// Logged like the Workers' logEvent lines: key, language and reason only.
const logFallback = (event: FallbackEvent) => console.warn(JSON.stringify({ event: 'message_fallback', level: 'warn', ...event }));

type Ref = string | { key: string; vars?: Record<string, unknown> };
type Context = { html: boolean; report: (key: string, locale: string, reason: FallbackReason) => void };

// A renderer over any catalogs; renderMessage below is the one over this package's catalogs.
export function createRenderer(source: Catalog, translations: { readonly [locale: string]: { readonly [key: string]: Translation[MessageKey] } }) {
  // The catalog language of a requested tag ("tr-TR" is Turkish); no preference is German.
  function language(tag: string | null | undefined): { locale: string; unsupported?: string } {
    const base = (tag ?? '').trim().split(/[-_]/)[0].toLowerCase();
    if (!base || base === DEFAULT_LOCALE) return { locale: DEFAULT_LOCALE };
    if (translations[base]) return { locale: base };
    return { locale: DEFAULT_LOCALE, unsupported: TAG.test(base) ? base : 'invalid' };
  }

  // The entry of a key and the texts to use: the translation, or German when it is missing.
  function pick(key: string, locale: string, ctx: Context): { entry: Entry; texts: { subject?: Text; text: Text }; locale: string } {
    const entry = source[key];
    if (!entry) throw new Error(`unknown message key: ${key}`);
    if (locale === DEFAULT_LOCALE) return { entry, texts: entry, locale };
    const t = translations[locale]?.[key];
    if (!t) { ctx.report(key, locale, 'missing_key'); return { entry, texts: entry, locale: DEFAULT_LOCALE }; }
    return { entry, texts: t, locale };
  }

  // A text of an entry and the language it was rendered in.
  function part(key: string, which: 'subject' | 'text', locale: string, vars: Record<string, unknown>, ctx: Context): { out: string; locale: string } {
    const picked = pick(key, locale, ctx), text = picked.texts[which];
    if (text === undefined) throw new Error(`${key} has no ${which}`);
    const dir = localeFormat(picked.locale).dir;
    const template = selectText(text, picked.entry.plural ? vars[picked.entry.plural] as number : undefined, picked.locale);
    let out = '', last = 0;
    for (const m of template.matchAll(PLACEHOLDER)) {
      const literal = template.slice(last, m.index);
      out += ctx.html ? esc(literal) : literal;
      out += value(key, m[1], picked.entry, vars, picked.locale, dir, ctx);
      last = m.index + m[0].length;
    }
    const tail = template.slice(last);
    return { out: out + (ctx.html ? esc(tail) : tail), locale: picked.locale };
  }

  function value(key: string, name: string, entry: Entry, vars: Record<string, unknown>, locale: string, dir: Direction, ctx: Context): string {
    const kind: VarKind | undefined = entry.vars?.[name];
    if (!kind) throw new Error(`${key}: {${name}} is not declared`);
    const v = vars[name];
    if (v === undefined || v === null) throw new TypeError(`${key}: variable ${name} is missing`);
    const plain = (s: string) => ctx.html ? isolateHtml(esc(s), dir) : isolateText(s, dir);
    const item = (x: unknown) => typeof x === 'string' ? plain(x) : ref(x as Ref, locale, dir, ctx);
    switch (kind) {
      case 'text':
        if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) throw new TypeError(`${key}: ${name} must be a string or a finite number`);
        return plain(String(v));
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${key}: ${name} must be a finite number`);
        return plain(formatNumber(v, locale));
      case 'money': {
        const m = v as Money;
        if (typeof m.cents !== 'number' || !Number.isFinite(m.cents)) throw new TypeError(`${key}: ${name}.cents must be a finite number`);
        if (typeof m.currency !== 'string' || !m.currency) throw new TypeError(`${key}: ${name}.currency must be a currency code`);
        return plain(formatMoney(m.cents, m.currency, locale));
      }
      case 'dateTime.long': case 'dateTime.medium': {
        const i = v as Instant;
        if (typeof i.timeZone !== 'string' || !i.timeZone) throw new TypeError(`${key}: ${name}.timeZone must be a time zone`);
        const validAt = (typeof i.at === 'string' && i.at !== '') || (typeof i.at === 'number' && Number.isFinite(i.at)) || i.at instanceof Date;
        if (!validAt || Number.isNaN(new Date(i.at).getTime())) throw new TypeError(`${key}: ${name}.at must be a valid date`);
        return plain(formatDateTime(i.at, i.timeZone, kind === 'dateTime.long' ? 'long' : 'medium', locale));
      }
      case 'message': return ref(v as Ref, locale, dir, ctx);
      case 'lines': return (v as unknown[]).map(item).join('\n');
      case 'list': return (v as unknown[]).map(item).join(ctx.html ? esc(localeFormat(locale).listSeparator) : localeFormat(locale).listSeparator);
    }
  }

  // A nested entry; one that fell back to German is isolated as a whole inside an RTL text.
  function ref(r: Ref, locale: string, dir: Direction, ctx: Context): string {
    const nested = typeof r === 'string' ? part(r, 'text', locale, {}, ctx) : part(r.key, 'text', locale, r.vars ?? {}, ctx);
    if (localeFormat(nested.locale).dir === dir) return nested.out;
    return ctx.html ? isolateHtml(nested.out, dir) : isolateText(nested.out, dir);
  }

  return function render(key: string, tag: string | null | undefined, vars: Record<string, unknown> = {}, options: RenderOptions = {}): Rendered {
    const seen = new Set<string>(), events: FallbackEvent[] = [];
    const report = (k: string, locale: string, reason: FallbackReason) => {
      if (!seen.has(`${k}|${reason}`)) { seen.add(`${k}|${reason}`); events.push({ key: k, locale, reason }); }
    };
    const requested = language(tag);
    if (requested.unsupported) report(key, requested.unsupported, 'unsupported_locale');
    const text = { html: false, report }, html = { html: true, report };
    const entry = source[key];
    if (!entry) throw new Error(`unknown message key: ${key}`);
    const subject = entry.subject === undefined ? undefined : part(key, 'subject', requested.locale, vars, text).out;
    const body = part(key, 'text', requested.locale, vars, text), locale = body.locale;
    const rendered: Rendered = {
      key, locale, lang: locale, dir: localeFormat(locale).dir, fallback: false,
      subject,
      text: body.out,
      html: part(key, 'text', requested.locale, vars, html).out,
    };
    rendered.fallback = events.length > 0;
    for (const event of events) (options.onFallback ?? logFallback)(event);
    return rendered;
  };
}

const renderAny = createRenderer(SOURCE, TRANSLATIONS);

// Variables are required exactly when the entry declares some.
type Args<K extends MessageKey> = keyof Spec<K> extends never ? [vars?: Record<string, never>, options?: RenderOptions] : [vars: MessageVars<K>, options?: RenderOptions];
export function renderMessage<K extends MessageKey>(key: K, locale: string | null | undefined, ...args: Args<K>): Rendered<K> {
  return renderAny(key, locale, args[0] as Record<string, unknown> | undefined, args[1]) as Rendered<K>;
}
