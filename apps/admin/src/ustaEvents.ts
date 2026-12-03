// Usta als App (docs/USTA_APP.md): the rules that turn the platform's own data into the owner's events. Pure: the
// input is what usta_owner_signals_v1 returns (ids, order numbers, counts, amounts, device names, codes; never a
// customer's name, contact, address or a free text), the output the events for sync_usta_owner_events_v1. Each event
// has a title, a short reason, a time, the admin page that shows it, and is either resolved by itself once its cause
// is gone or stays until the owner taps "erledigt". Thresholds come from the existing settings: the operator alarm's
// (ops_alert_thresholds: not accepted after 20 min, online payment open after 30 min), the opening hours, and the
// HACCP reminders and windows of the kitchen app (haccpModel.ts). The few new numbers are the constants below.
import {
  DEFAULT_SETTINGS, addDays, formatDate, formatTime, localParts, roundComplete, roundWindows, isoWeekday,
  type DueRound, type HaccpDevice, type HaccpReading, type HaccpSettings, type OpeningHour,
} from './haccpModel';
import type { View } from './roleModel';

export type EventKind = 'order_unaccepted' | 'order_unpaid' | 'payment_pending' | 'payment_review' | 'payment_alert' | 'sumup_problem'
  | 'kiosk_payment' | 'document_new' | 'register_problem' | 'haccp_missing' | 'haccp_over_limit' | 'day_summary'
  // A received mail (docs/USTA_MAIL.md): written by the Worker's mail handler (record_usta_mail_v1), not by these rules; it
  // is in no list of RESOLVING_KINDS, so a refresh never touches it. Done when it is answered or marked done.
  | 'mail_new'
  // A letter Usta read in the chat (docs/USTA_BELEGE.md "Briefe und Dokumente") that needs an answer or has a deadline:
  // from usta_letter_signals_v1, resolved by itself once it is answered or marked done.
  | 'letter_due';
export type Severity = 'critical' | 'warning' | 'info';
export type EventDraft = {
  key: string; kind: EventKind; severity: Severity; title: string; reason: string; view: View; occurredAt: string;
  orderId?: string; count?: number;
};

// Kinds that resolve by themselves when the rules no longer find them. Not: the day summary, a reading out of limit and
// a missed HACCP round (those are facts of a day; they stay until "erledigt").
export const RESOLVING_KINDS: readonly EventKind[] = ['order_unaccepted', 'order_unpaid', 'payment_pending', 'payment_review', 'payment_alert',
  'sumup_problem', 'kiosk_payment', 'document_new', 'register_problem', 'letter_due'];

// New numbers of this feature (docs/USTA_APP.md "Regeln").
// A handed-over order still unpaid this long after it was handed over.
export const UNPAID_AFTER_MINUTES = 30;
// So many failed or timed-out card payments at SumUp within the last hour.
export const SUMUP_FAILED_PER_HOUR = 3;
// A HACCP round counts as missing this long after its window opened (opening: 30 min after opening; closing: one hour
// after closing, the kitchen app asks from 30 min before closing).
export const HACCP_MISSING_AFTER_MINUTES = 60;
// The day summary: 30 min after closing time (opening hours), 22:00 on a day without opening hours; created at most
// 12 hours later (a summary nobody could see in time is not made afterwards).
export const SUMMARY_AFTER_CLOSE_MINUTES = 30;
export const SUMMARY_DEFAULT_MINUTES = 22 * 60;
export const SUMMARY_LATEST_MINUTES = 12 * 60;
// A letter's deadline: this close (days, or past) it is urgent ("Dringend"), this close "Prüfen"; further away "Info".
export const LETTER_URGENT_DAYS = 2;
export const LETTER_SOON_DAYS = 7;

type Id = string;
export type OwnerSignals = {
  generatedAt: string; timezone: string; today: string;
  thresholds: { ordersUnacknowledgedMinutes: number; checkoutStuckMinutes: number; checkoutStuckCount: number };
  ordersUnaccepted: { id: Id; number: number | null; createdAt: string }[];
  ordersUnpaid: { id: Id; number: number | null; totalCents: number; paymentMethod: string; handedOverAt: string }[];
  paymentAlerts: { id: Id; number: number | null; kind: 'late' | 'on_cancelled'; at: string }[];
  checkoutStuck: number; checkoutNeedsReview: number;
  sumup: { status: string | null; failedLastHour: number };
  kioskIssues: { id: Id; kioskName: string; totalCents: number; createdAt: string; state: 'paid' | 'open' }[];
  documents: { id: Id; type: string | null; date: string | null; totalCents: number | null; createdAt: string }[];
  hellocash: { status: string | null; failedJobs: number; failedReceipts: number; unclearReceipts: number; zReportErrorCode: string | null; zReportCheckedAt: string | null };
  haccp: {
    devices: HaccpDevice[]; settings: HaccpSettings | null;
    readings: Pick<HaccpReading, 'device_id' | 'round' | 'business_date' | 'kind'>[];
    outOfLimit: { id: Id; deviceName: string | null; kind: 'device' | 'core'; celsius: number; limitType: 'max' | 'min'; limitCelsius: number; enteredAt: string; businessDate: string }[];
  };
  openingHours: OpeningHour[];
  revenue: { date: string; cents: number; orders: number; cancelled: number }[];
  // Letters Usta read (usta_letter_signals_v1, read next to the signals): open, with an answer due or a deadline. No
  // sender, no text: the kind of letter (category) and the deadline only.
  letters?: { id: Id; kind: 'file' | 'reply'; category: string | null; deadline: string | null; readAt: string }[];
};

export const euro = (cents: number) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format((Number(cents) || 0) / 100);
const minutesBetween = (from: string, now: Date) => Math.max(0, Math.floor((now.getTime() - new Date(from).getTime()) / 60_000));
const nr = (n: number | null) => (n == null ? 'ohne Nummer' : `Nr. ${n}`);
const celsius = (v: number) => `${String(Number(v).toFixed(1)).replace('.', ',').replace(',0', '')} °C`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const DOC_TYPES: Record<string, string> = {
  invoice: 'Rechnung', receipt: 'Quittung', credit_note: 'Gutschrift', receipt_unspecified: 'Beleg', letter: 'Brief', document: 'Dokument',
};
const ROUND_TEXT: Record<DueRound, string> = { opening: 'Öffnungsrunde', closing: 'Schlussrunde' };
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const dayLabel = (date: string) => `${WEEKDAYS[isoWeekday(date) - 1]}, ${formatDate(date).slice(0, 6)}`;
const minutesOf = (time: string | null | undefined) => { const m = /^(\d{1,2}):(\d{2})/.exec(time ?? ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

// The minute (from the start of that day) the summary of a day is due, or null on a closed day.
export function summaryMinute(hours: readonly OpeningHour[], date: string): number | null {
  const row = hours.find(h => Number(h.weekday) === isoWeekday(date));
  if (!row) return SUMMARY_DEFAULT_MINUTES;
  if (row.is_closed) return null;
  const opens = minutesOf(row.opens_at);
  const closes = minutesOf(row.closes_at);
  if (opens == null || closes == null || opens === closes) return SUMMARY_DEFAULT_MINUTES;
  return (closes < opens ? closes + 1440 : closes) + SUMMARY_AFTER_CLOSE_MINUTES;
}

function haccpEvents(s: OwnerSignals, now: Date): { events: EventDraft[]; over: string[] } {
  const events: EventDraft[] = [];
  const over: string[] = [];
  const settings = s.haccp.settings ?? DEFAULT_SETTINGS;
  const devices = s.haccp.devices.filter(d => d.is_active);
  const readings = s.haccp.readings as HaccpReading[];
  const local = localParts(now, s.timezone);
  if (devices.length) {
    for (const [date, offset] of [[local.date, 0], [addDays(local.date, -1), 1440]] as const) {
      const windows = roundWindows(s.openingHours, date);
      if (!windows) continue;
      const at = local.minutes + offset;
      for (const round of ['opening', 'closing'] as const) {
        if (round === 'opening' ? !settings.remindOpening : !settings.remindClosing) continue;
        const key = `haccp_missing:${date}:${round}`;
        // Missing once its window has been open for an hour; a round entered afterwards (Nachtragen) closes it.
        if (roundComplete(devices, readings, date, round)) { over.push(key); continue; }
        if (at < windows[round][0] + HACCP_MISSING_AFTER_MINUTES) continue;
        const done = new Set(readings.filter(r => r.kind === 'device' && r.business_date === date && r.round === round).map(r => r.device_id));
        const have = devices.filter(d => done.has(d.id)).length;
        events.push({
          key, kind: 'haccp_missing', severity: 'warning', view: 'haccp', count: devices.length - have,
          title: `Temperaturen fehlen: ${ROUND_TEXT[round]}`,
          reason: `${ROUND_TEXT[round]} vom ${formatDate(date)} ist nicht vollständig: ${have} von ${plural(devices.length, 'Gerät', 'Geräten')} erfasst.`,
          occurredAt: new Date(now.getTime() - (at - windows[round][0] - HACCP_MISSING_AFTER_MINUTES) * 60_000).toISOString(),
        });
      }
    }
  }
  for (const r of s.haccp.outOfLimit) {
    const name = r.kind === 'core' ? 'Kerntemperatur' : (r.deviceName || 'Gerät');
    events.push({
      key: `haccp_over_limit:${r.id}`, kind: 'haccp_over_limit', severity: 'warning', view: 'haccp', occurredAt: r.enteredAt,
      title: `Temperatur ${r.limitType === 'min' ? 'unter' : 'über'} Grenzwert`,
      reason: `${name}: ${celsius(r.celsius)} (Grenzwert ${r.limitType === 'min' ? 'mindestens' : 'höchstens'} ${celsius(r.limitCelsius)}) am ${formatDate(r.businessDate)}, ${formatTime(r.enteredAt, s.timezone)}. Eine Maßnahme ist eingetragen.`,
    });
  }
  return { events, over };
}

function daySummary(s: OwnerSignals, now: Date): EventDraft[] {
  const local = localParts(now, s.timezone);
  const out: EventDraft[] = [];
  for (const [date, offset] of [[local.date, 0], [addDays(local.date, -1), 1440]] as const) {
    const due = summaryMinute(s.openingHours, date);
    const at = local.minutes + offset;
    if (due == null || at < due || at >= due + SUMMARY_LATEST_MINUTES) continue;
    const day = s.revenue.find(r => r.date === date);
    if (!day) continue;
    const week = s.revenue.find(r => r.date === addDays(date, -7));
    const trend = week && week.cents > 0 ? Math.round(((day.cents - week.cents) / week.cents) * 100) : null;
    const parts = [`Umsatz ${euro(day.cents)} aus ${plural(day.orders, 'Bestellung', 'Bestellungen')}`];
    if (week) parts.push(`Vorwoche ${euro(week.cents)}${trend == null ? '' : ` (${trend > 0 ? '+' : ''}${trend} %)`}`);
    if (day.cancelled) parts.push(`${day.cancelled} storniert`);
    out.push({
      key: `day_summary:${date}`, kind: 'day_summary', severity: 'info', view: 'overview', count: day.orders,
      title: `Tagesabschluss ${dayLabel(date)}`, reason: `${parts.join(' · ')}.`,
      occurredAt: new Date(now.getTime() - (at - due) * 60_000).toISOString(),
    });
  }
  return out;
}

// Letters with an answer due or a deadline (docs/USTA_BELEGE.md "Briefe und Dokumente"): the nearer the deadline, the
// more urgent; an answer without a deadline is "Prüfen". The category is the kind of letter ("Behörde"), never a sender.
function letterEvents(s: OwnerSignals): EventDraft[] {
  return (s.letters ?? []).map(l => {
    const left = l.deadline ? Math.round((Date.parse(`${l.deadline}T00:00:00Z`) - Date.parse(`${s.today}T00:00:00Z`)) / 86_400_000) : null;
    const severity: Severity = left === null ? (l.kind === 'reply' ? 'warning' : 'info')
      : left <= LETTER_URGENT_DAYS ? 'critical' : left <= LETTER_SOON_DAYS ? 'warning' : 'info';
    const when = left === null ? null : left < 0 ? `Frist ${formatDate(l.deadline!)} ist vorbei` : left === 0 ? `Frist heute (${formatDate(l.deadline!)})`
      : `Frist ${formatDate(l.deadline!)} (noch ${plural(left, 'Tag', 'Tage')})`;
    const what = (l.category ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Brief';
    return { key: `letter_due:${l.id}`, kind: 'letter_due' as const, severity, view: 'documents' as View, occurredAt: l.readAt,
      title: l.kind === 'reply' ? `Brief beantworten${l.deadline ? ` bis ${formatDate(l.deadline)}` : ''}` : `Frist aus Brief: ${formatDate(l.deadline!)}`,
      reason: [what, when, l.kind === 'reply' ? 'Antwort nötig: Usta hat einen Entwurf im Chat.' : 'Abgelegt, Frist im Blick behalten.'].filter(Boolean).join(' · ') };
  });
}

export function deriveOwnerEvents(s: OwnerSignals, now: Date): { events: EventDraft[]; resolveKinds: EventKind[]; resolveKeys: string[] } {
  const events: EventDraft[] = [];
  const t = s.thresholds;
  for (const o of s.ordersUnaccepted) {
    events.push({ key: `order_unaccepted:${o.id}`, kind: 'order_unaccepted', severity: 'critical', view: 'orders', orderId: o.id, occurredAt: o.createdAt,
      title: `Bestellung ${nr(o.number)} wartet auf Annahme`,
      reason: `Seit ${minutesBetween(o.createdAt, now)} Min. nicht angenommen (Hinweis ab ${t.ordersUnacknowledgedMinutes} Min.).` });
  }
  for (const o of s.ordersUnpaid) {
    if (minutesBetween(o.handedOverAt, now) < UNPAID_AFTER_MINUTES) continue;
    events.push({ key: `order_unpaid:${o.id}`, kind: 'order_unpaid', severity: 'warning', view: 'orders', orderId: o.id, occurredAt: o.handedOverAt,
      title: `Bestellung ${nr(o.number)} übergeben, nicht bezahlt`,
      reason: `${euro(o.totalCents)} ${o.paymentMethod === 'card' ? 'Kartenzahlung' : 'Barzahlung'} offen, übergeben um ${formatTime(o.handedOverAt, s.timezone)}.` });
  }
  for (const o of s.paymentAlerts) {
    events.push({ key: `payment_alert:${o.id}`, kind: 'payment_alert', severity: 'warning', view: 'orders', orderId: o.id, occurredAt: o.at,
      title: o.kind === 'on_cancelled' ? `Zahlung auf stornierte Bestellung ${nr(o.number)}` : `Verspätete Zahlung bei ${nr(o.number)}`,
      reason: o.kind === 'on_cancelled' ? 'Das Geld ist da, die Bestellung storniert: zubereiten oder erstatten entscheiden.'
        : 'Die Online-Zahlung kam erst nach Ablauf: zubereiten oder erstatten entscheiden.' });
  }
  if (s.checkoutStuck > 0 && s.checkoutStuck >= Math.max(1, t.checkoutStuckCount)) {
    events.push({ key: 'payment_pending:open', kind: 'payment_pending', severity: 'warning', view: 'orders', count: s.checkoutStuck, occurredAt: s.generatedAt,
      title: 'Online-Zahlungen ohne Abschluss',
      reason: `${plural(s.checkoutStuck, 'Zahlungsversuch', 'Zahlungsversuche')} seit über ${t.checkoutStuckMinutes} Min. offen (letzte 24 Std.).` });
  }
  if (s.checkoutNeedsReview > 0) {
    events.push({ key: 'payment_review:open', kind: 'payment_review', severity: 'critical', view: 'orders', count: s.checkoutNeedsReview, occurredAt: s.generatedAt,
      title: 'Zahlung muss geprüft werden',
      reason: `Der Zahlungsabgleich konnte ${plural(s.checkoutNeedsReview, 'Zahlung', 'Zahlungen')} nicht klären. Bitte im Stripe- bzw. PayPal-Konto vergleichen.` });
  }
  if (s.sumup.status === 'error') {
    events.push({ key: 'sumup_problem:connection', kind: 'sumup_problem', severity: 'critical', view: 'integrations', occurredAt: s.generatedAt,
      title: 'SumUp-Verbindung gestört', reason: 'Kartenzahlung am Solo ist gerade nicht möglich. Bitte die Verbindung unter Integrationen prüfen.' });
  }
  if (s.sumup.failedLastHour >= SUMUP_FAILED_PER_HOUR) {
    events.push({ key: 'sumup_problem:failed', kind: 'sumup_problem', severity: 'warning', view: 'integrations', count: s.sumup.failedLastHour, occurredAt: s.generatedAt,
      title: 'Kartenzahlungen schlagen fehl', reason: `${s.sumup.failedLastHour} Kartenzahlungen am SumUp Solo in der letzten Stunde fehlgeschlagen oder abgelaufen.` });
  }
  for (const k of s.kioskIssues) {
    events.push({ key: `kiosk_payment:${k.id}`, kind: 'kiosk_payment', severity: k.state === 'paid' ? 'critical' : 'warning', view: 'theke', occurredAt: k.createdAt,
      title: k.state === 'paid' ? 'Kiosk: bezahlt, aber keine Bestellung' : 'Kiosk: Kartenzahlung unklar',
      reason: `${euro(k.totalCents)} am ${k.kioskName || 'Kiosk'} um ${formatTime(k.createdAt, s.timezone)}. ${k.state === 'paid' ? 'Die Zahlung ist da, die Bestellung wurde nicht gebucht.' : 'SumUp hat die Zahlung noch nicht bestätigt.'} Zu klären an der Theke.` });
  }
  for (const d of s.documents) {
    const what = (d.type && DOC_TYPES[d.type]) || 'Beleg';
    events.push({ key: `document_new:${d.id}`, kind: 'document_new', severity: 'info', view: 'documents', occurredAt: d.createdAt,
      title: `Neuer Beleg erkannt: ${what}`,
      reason: [what, d.date ? `vom ${formatDate(d.date)}` : null, d.totalCents != null ? euro(d.totalCents) : null].filter(Boolean).join(' · ') + ', zu prüfen.' });
  }
  const hc = s.hellocash;
  if (hc.status === 'connected' || hc.status === 'error') {
    if (hc.status === 'error') {
      events.push({ key: 'register_problem:connection', kind: 'register_problem', severity: 'critical', view: 'integrations', occurredAt: s.generatedAt,
        title: 'Kasse (HelloCash) nicht erreichbar', reason: 'HelloCash lehnt den Zugang ab. Belege und Artikel werden nicht übertragen. Bitte unter Integrationen neu verbinden.' });
    }
    const failed = hc.failedReceipts + hc.failedJobs;
    if (failed > 0) {
      events.push({ key: 'register_problem:failed', kind: 'register_problem', severity: 'warning', view: 'integrations', count: failed, occurredAt: s.generatedAt,
        title: 'Kasse: Übertragung fehlgeschlagen',
        reason: [hc.failedReceipts ? plural(hc.failedReceipts, 'Kassenbeleg', 'Kassenbelege') + ' nicht gebucht' : null,
          hc.failedJobs ? plural(hc.failedJobs, 'Artikel-Übertragung', 'Artikel-Übertragungen') + ' fehlgeschlagen' : null].filter(Boolean).join(', ') + '.' });
    }
    if (hc.unclearReceipts > 0) {
      events.push({ key: 'register_problem:unclear', kind: 'register_problem', severity: 'warning', view: 'integrations', count: hc.unclearReceipts, occurredAt: s.generatedAt,
        title: 'Kasse: Belege unklar', reason: `${plural(hc.unclearReceipts, 'Kassenbeleg ist', 'Kassenbelege sind')} unklar (Ergebnis unbekannt oder mit Abweichung).` });
    }
    if (hc.zReportErrorCode && hc.zReportCheckedAt && minutesBetween(hc.zReportCheckedAt, now) < 48 * 60) {
      const date = localParts(new Date(hc.zReportCheckedAt), s.timezone).date;
      events.push({ key: `register_problem:zreport:${date}`, kind: 'register_problem', severity: 'warning', view: 'documents', occurredAt: hc.zReportCheckedAt,
        title: 'Z-Bericht nicht abgeholt', reason: `Der Z-Bericht aus HelloCash konnte am ${formatDate(date)} nicht geholt werden (${hc.zReportErrorCode}).` });
    }
  }
  events.push(...letterEvents(s));
  const haccp = haccpEvents(s, now);
  events.push(...haccp.events, ...daySummary(s, now));
  return { events, resolveKinds: [...RESOLVING_KINDS], resolveKeys: haccp.over };
}

// The push of one round (webPush.ts): never personal. One new event: a generic title of its severity and its id; more:
// how many, without an id (the app opens on the feed).
export function pushPayload(claimed: readonly { id: string; severity: Severity; kind: EventKind }[]): { t: string; id?: string } | null {
  if (!claimed.length) return null;
  if (claimed.length > 1) return { t: `Usta: ${claimed.length} neue Ereignisse` };
  const [e] = claimed;
  const t = e.kind === 'day_summary' ? 'Usta: Tagesabschluss' : e.kind === 'mail_new' ? 'Usta: Neue E-Mail' : e.severity === 'critical' ? 'Usta: Bitte ansehen' : 'Usta: Neues Ereignis';
  return { t, id: e.id };
}
