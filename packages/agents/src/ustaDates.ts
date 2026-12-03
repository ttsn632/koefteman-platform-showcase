// Calendar days and wall-clock times of the restaurant, for Usta in Öffnungszeiten and Statistiken (hours.ts, stats.ts).
// What the model reads carries German forms only ("Fr 05.12.2026", "18:30"), never an ISO date or a timestamp: the
// pseudonymisation would take long digit runs for numbers. The tools take JJJJ-MM-TT and HH:MM.

export type Day = { year: number; month: number; day: number };
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';
export const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const WEEKDAYS_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

const pad = (n: number) => String(n).padStart(2, '0');
export const iso = (d: Day) => `${d.year}-${pad(d.month)}-${pad(d.day)}`;
export const german = (d: Day) => `${pad(d.day)}.${pad(d.month)}.${d.year}`;
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const dayNumber = (d: Day) => Math.round(Date.UTC(d.year, d.month - 1, d.day) / 86400000);
export const fromNumber = (n: number): Day => { const t = new Date(n * 86400000); return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() }; };
export const addDays = (d: Day, n: number) => fromNumber(dayNumber(d) + n);
// 1 = Monday … 7 = Sunday.
export const weekdayOf = (d: Day) => ((new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay() + 6) % 7) + 1;
export const germanWithWeekday = (d: Day) => `${WEEKDAYS_SHORT[weekdayOf(d) - 1]} ${german(d)}`;
export const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

export function parseDay(value: unknown): Day | null {
  const m = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim()) : null;
  if (!m) return null;
  const d = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  return d.month >= 1 && d.month <= 12 && d.day >= 1 && d.day <= lastDay(d.year, d.month) ? d : null;
}
export const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const parseTime = (value: unknown) => typeof value === 'string' && TIME.test(value.trim()) ? value.trim() : null;

type Wall = Day & { hour: number; minute: number };
// The wall clock of an instant in a time zone.
export function wallClock(at: Date, timeZone = DEFAULT_TIME_ZONE): Wall {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(at).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute };
}
export const localDay = (at: Date, timeZone = DEFAULT_TIME_ZONE): Day => { const w = wallClock(at, timeZone); return { year: w.year, month: w.month, day: w.day }; };

// The instant of a wall-clock time of the restaurant (a time skipped by the clock change falls an hour later).
export function localToUtc(day: Day, time: string, timeZone = DEFAULT_TIME_ZONE): Date {
  const [h, m] = time.split(':').map(Number);
  const wanted = Date.UTC(day.year, day.month - 1, day.day, h, m);
  const offset = (t: number) => { const w = wallClock(new Date(t), timeZone); return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - t; };
  let t = wanted - offset(wanted);
  t = wanted - offset(t);
  return new Date(t);
}

// "Sa 06.12.2026, 12:00" (or "heute, 12:00" / "morgen, 12:00" next to a reference day).
export function germanMoment(at: Date, timeZone = DEFAULT_TIME_ZONE, today?: Day): string {
  const w = wallClock(at, timeZone);
  const d = { year: w.year, month: w.month, day: w.day };
  const time = `${pad(w.hour)}:${pad(w.minute)}`;
  if (today && dayNumber(d) === dayNumber(today)) return `heute, ${time}`;
  if (today && dayNumber(d) === dayNumber(today) + 1) return `morgen (${germanWithWeekday(d)}), ${time}`;
  return `${germanWithWeekday(d)}, ${time}`;
}
export const timeOf = (at: Date, timeZone = DEFAULT_TIME_ZONE) => { const w = wallClock(at, timeZone); return `${pad(w.hour)}:${pad(w.minute)}`; };
