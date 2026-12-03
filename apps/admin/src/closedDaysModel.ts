// Geschlossene Tage (ClosedDaysSettings.tsx, migration 202612022301): the pure part. No browser, no network here.
export type ClosedDay = { day: string; note: string | null };

// Today in the restaurant's time (Europe/Berlin), as JJJJ-MM-TT: the first day that can be closed.
export function todayInBerlin(now = new Date()): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

// "Do., 24.12.2026".
export function closedDayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('de-DE', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
}

// The database's refusal (add_closed_day_v1 / remove_closed_day_v1) as one sentence.
export function closedDayError(error: unknown): string {
  const e = error as { hint?: unknown; code?: unknown; message?: unknown } | null;
  if (e?.hint === 'invalid_day') return 'Bitte einen Tag von heute bis ein Jahr voraus wählen.';
  if (e?.hint === 'invalid_note') return 'Der Anlass ist zu lang (höchstens 120 Zeichen).';
  if (e?.code === '42501') return 'Geschlossene Tage ändern nur Inhaber und Admin.';
  return typeof e?.message === 'string' && e.message ? e.message : 'Konnte gerade nicht gespeichert werden.';
}
