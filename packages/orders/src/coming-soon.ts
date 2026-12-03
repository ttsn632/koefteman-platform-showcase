// "Bald verfügbar" (migration 202611032001, docs/OPTION_RULES.md "Bald verfügbar"): a product the restaurant introduces
// later. It stays in the shop, greyed out with "Bald verfügbar" or "Ab 01.12.", and cannot be ordered anywhere until its
// day: products.coming_soon with the optional first day products.available_from. From that day on (the restaurant's time
// zone, tenants.timezone, default Europe/Berlin) it is orderable as usual without anyone switching it; the database
// (public.product_is_coming_soon) decides the same way and refuses an order line before that day.

export type ComingSoonFields = { coming_soon?: boolean | null; available_from?: string | null };

// Today in the restaurant's time zone as YYYY-MM-DD (its calendar day, also when the device runs on another zone).
export function localToday(now: Date = new Date(), timeZone = 'Europe/Berlin'): string {
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }); }
  catch { format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }); }
  const parts = format.formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Still coming soon on `today` (YYYY-MM-DD): switched on and either without a day or before that day.
export function isComingSoon(product: ComingSoonFields, today: string = localToday()): boolean {
  if (product.coming_soon !== true) return false;
  const from = product.available_from ?? null;
  return !from || !DATE.test(from) || from > today;
}

// "01.12." for 2026-12-01.
export function shortDate(date: string): string {
  const m = DATE.exec(date);
  return m ? `${m[3]}.${m[2]}.` : date;
}

// "01.12.2026" for 2026-12-01.
export function longDate(date: string): string {
  const m = DATE.exec(date);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : date;
}

// The note on a greyed-out product: "Ab 01.12." with a day, else "Bald verfügbar"; null when it is orderable.
export function comingSoonLabel(product: ComingSoonFields, today: string = localToday()): string | null {
  if (!isComingSoon(product, today)) return null;
  const from = product.available_from ?? null;
  return from && DATE.test(from) ? `Ab ${shortDate(from)}` : 'Bald verfügbar';
}
