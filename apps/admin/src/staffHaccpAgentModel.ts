// Usta in Arbeitszeiten and HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md, Stufe 3): the pure part of the chat. Whether
// either is live (/api/agent/staff/status, /api/agent/haccp/status), which question goes there (both boards,
// Arbeitszeiten and Temperaturen, are work surfaces without a panel: questions reach Usta from every other page and the
// Usta app), the texts, and the cards: a shift to enter or one entry to add, change or void (with the reason, which the
// person may change), and an alarm's corrective action (with the person's initials). "Bestätigen" runs the existing
// audited RPC under the person's own login with source ai (useKitchenAgent.ts): correct_staff_time_v1 or
// close_haccp_sensor_alarm_v1; the database checks the area, the role, the reason, the time and the action again.
import { correctionErrorMessage, formatTime, KIND_LABELS, type ClockAction } from './timeClockModel';

export const STAFF_AGENT_STATUS = 'Bereit · Arbeitszeiten';
export const STAFF_AGENT_EMPTY = 'Frag nach dem Team: wer heute da ist, wie viele Stunden jemand gearbeitet hat oder wo Gehen fehlt. Fehlt eine Schicht, schlage ich sie als Karte vor, und du bestätigst.';
export const STAFF_AGENT_PLACEHOLDER = 'Frag nach Arbeitszeiten, z. B. „Wer ist gerade da?“';
export const STAFF_AGENT_FOOTER = 'Usta schlägt vor, du bestätigst · Korrekturen mit Begründung, nichts wird gelöscht';
export const STAFF_AGENT_BUSY = 'Usta sieht in den Arbeitszeiten nach …';
export const STAFF_AGENT_PROMPTS = ['Wer ist heute da?', 'Wo fehlt diese Woche das Gehen?'];
export const STAFF_QUESTIONS_OFF = 'Fragen zu Arbeitszeiten beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.';
export const HACCP_AGENT_STATUS = 'Bereit · HACCP';
export const HACCP_AGENT_EMPTY = 'Frag nach den Temperaturen: was die Kühlstellen gerade zeigen, welche Werte außerhalb waren oder welche Alarme offen sind. Zu einem Alarm schlage ich die Maßnahme als Karte vor, du ergänzt dein Kürzel und bestätigst.';
export const HACCP_AGENT_PLACEHOLDER = 'Frag nach Temperaturen, z. B. „Ist alles im Bereich?“';
export const HACCP_AGENT_FOOTER = 'Usta schlägt vor, du bestätigst · Temperaturen trägt die Küche selbst ein';
export const HACCP_AGENT_BUSY = 'Usta sieht in den Temperaturen nach …';
export const HACCP_AGENT_PROMPTS = ['Ist heute alles im Bereich?', 'Welche Alarme sind offen?'];
export const HACCP_QUESTIONS_OFF = 'Fragen zu HACCP beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.';

export type AreaStatus = { active: boolean; propose: boolean; questions: boolean };
export function parseAreaStatus(data: unknown): AreaStatus {
  const d = data as { active?: unknown; access?: unknown; questions?: unknown } | null;
  return d?.active === true ? { active: true, propose: d.access === 'propose', questions: d.questions === true } : { active: false, propose: false, questions: false };
}

// Which question goes to Usta in Arbeitszeiten or HACCP from a page where another Usta answers. Words of the time
// clock and of the team at work; of temperatures, cold stores and alarms. An order number or a word of another area keeps
// a question there.
const ORDER_REF = /(#\s*\d+|\bnr\.?\s*\d+|\bbestellung\s+(nr\.?\s*)?#?\d+)/i;
const STAFF_WORDS = /(arbeitszeit|stempel|stechuhr|schicht|überstunden|ueberstunden|\bstunden\b|pausen?\b|\b(gehen|kommen) fehlt|fehlt (das |ein )?(gehen|kommen)|\b(gekommen|gegangen)\b|\b(kam|ging) um\b|wer (ist|war|arbeitet|hat) (heute |gestern |gerade |jetzt )?(da|hier|gearbeitet|im dienst|eingeteilt|gestempelt)|wie (viele|lange) (stunden|std\.?) |\bstunden (von|hat|diese|letzte|im)|team (heute|gerade|jetzt)|\b(mitarbeiter|mitarbeiterin|personal)\b.*\b(da|stunden|gearbeitet|schicht))/i;
const HACCP_WORDS = /(haccp|temperatur|kühlung|kuehlung|kühlhaus|kühlschrank|kühlstelle|kühltruhe|tiefkühl|tiefkuehl|gefrier|thermometer|funkthermometer|°\s*c\b|grad\b|kerntemperatur|alarm|außerhalb des grenzwerts|grenzwert|maßnahme|massnahme|korrekturmaßnahme)/i;
// Words of another area (orders, receipts, catalog, opening hours, statistics): such a question is not one for either.
export const OTHER_AREA = /(bestell|lieferung|kunde|\bbeleg(e|en)?\b|rechnung|quittung|lieferant|gekostet|ausgaben|ausgegeben|eingekauft|produkt|sortiment|preis|öffnungszeit|statistik|umsatz|#\s*\d)/i;
const otherArea = (text: string) => ORDER_REF.test(text) || OTHER_AREA.test(text);
export const isStaffQuestion = (text: string) => STAFF_WORDS.test(text) && !otherArea(text);
export const isHaccpQuestion = (text: string) => HACCP_WORDS.test(text) && !otherArea(text);

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------
type Draft = { kind: ClockAction; at: string };
// reason / action: the real text, what is saved. shownReason / shownAction: only from the Vorführ-Modus, the same text
// with names masked; the card shows it instead and is not editable then (the masked text is never saved).
type Reason = { reason: string; shownReason?: string };
export type TimeProposal =
  | { kind: 'time.shift'; staffId: string; staffName: string; day: string; entries: Draft[]; note?: string } & Reason
  | { kind: 'time.add'; staffId: string; staffName: string; entry: Draft; note?: string } & Reason
  | { kind: 'time.change'; staffId: string; staffName: string; entryId: string; before: Draft; after: Draft } & Reason
  | { kind: 'time.void'; staffId: string; staffName: string; entryId: string; before: Draft } & Reason;
export type AlarmProposal = {
  kind: 'haccp.alarm_action'; alarmId: string; deviceName: string; alarmKind: 'out_of_range' | 'missing'; startedAt: string;
  limitCelsius: number | null; peakCelsius: number | null; lastCelsius: number | null; action: string | null; shownAction?: string; actionRequired: boolean;
};
// pending: to decide; confirmed: saved; rejected: discarded; stale: decided elsewhere meanwhile (entry corrected, alarm
// closed). saved: entries of a shift saved before one failed (the card stays to retry the rest). shown: in the
// Vorführ-Modus the text in the field (masked); reason / action stay the real text that is saved.
export type CardState = 'pending' | 'confirmed' | 'rejected' | 'stale';
export type TimeCard = { proposal: TimeProposal; state: CardState; reason: string; shown?: string; saved?: number; error?: string; decidedAt?: string };
export type AlarmCard = { proposal: AlarmProposal; state: CardState; action: string; shown?: string; initials: string; error?: string; decidedAt?: string };
export type StaffHaccpAction = { type: 'confirm' } | { type: 'reject' } | { type: 'edit'; field: 'reason' | 'action' | 'initials'; value: string };

export const REASON_MIN = 3, REASON_MAX = 300, ACTION_MIN = 3, ACTION_MAX = 500, INITIALS_MAX = 40;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['clock_in', 'break_start', 'break_end', 'clock_out'];
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() && v.length <= max ? v : null;
const draftOf = (v: unknown): Draft | null => isObj(v) && KINDS.includes(v.kind) && typeof v.at === 'string' && Number.isFinite(Date.parse(v.at)) ? { kind: v.kind, at: v.at } : null;
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;

// One proposal from the Worker (or the chat's storage), checked field by field; anything else is dropped.
export function parseTimeProposal(v: unknown): TimeProposal | null {
  if (!isObj(v) || typeof v.staffId !== 'string' || !UUID.test(v.staffId)) return null;
  const staffName = text(v.staffName, 202), reason = text(v.reason, REASON_MAX);
  if (!staffName || !reason) return null;
  const note = text(v.note, 300), shownReason = text(v.shownReason, REASON_MAX);
  const base = { staffId: v.staffId, staffName, reason, ...(shownReason ? { shownReason } : {}) };
  if (v.kind === 'time.shift') {
    const entries = Array.isArray(v.entries) ? v.entries.map(draftOf) : [];
    if (entries.length < 2 || entries.length > 4 || entries.some(e => !e) || typeof v.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.day)) return null;
    return { kind: 'time.shift', ...base, day: v.day, entries: entries as Draft[], ...(note ? { note } : {}) };
  }
  if (v.kind === 'time.add') { const entry = draftOf(v.entry); return entry ? { kind: 'time.add', ...base, entry, ...(note ? { note } : {}) } : null; }
  if (typeof v.entryId !== 'string' || !UUID.test(v.entryId)) return null;
  const before = draftOf(v.before);
  if (!before) return null;
  if (v.kind === 'time.void') return { kind: 'time.void', ...base, entryId: v.entryId, before };
  const after = draftOf(v.after);
  return v.kind === 'time.change' && after ? { kind: 'time.change', ...base, entryId: v.entryId, before, after } : null;
}
export function parseAlarmProposal(v: unknown): AlarmProposal | null {
  if (!isObj(v) || v.kind !== 'haccp.alarm_action' || typeof v.alarmId !== 'string' || !UUID.test(v.alarmId)) return null;
  const deviceName = text(v.deviceName, 120);
  if (!deviceName || (v.alarmKind !== 'out_of_range' && v.alarmKind !== 'missing') || typeof v.startedAt !== 'string') return null;
  const action = v.action == null ? null : text(v.action, ACTION_MAX);
  const shownAction = typeof v.shownAction === 'string' && v.shownAction.length <= ACTION_MAX ? v.shownAction : undefined;
  return { kind: 'haccp.alarm_action', alarmId: v.alarmId, deviceName, alarmKind: v.alarmKind, startedAt: v.startedAt,
    limitCelsius: num(v.limitCelsius), peakCelsius: num(v.peakCelsius), lastCelsius: num(v.lastCelsius), action,
    ...(shownAction !== undefined ? { shownAction } : {}), actionRequired: v.alarmKind === 'out_of_range' };
}

// The Worker's answer: {answer, proposals}; null when it is no answer.
export function parseStaffHaccpChat(data: unknown): { answer: string; time: TimeProposal[]; alarms: AlarmProposal[] } | null {
  if (!isObj(data) || typeof data.answer !== 'string' || !data.answer.trim()) return null;
  const list: unknown[] = Array.isArray(data.proposals) ? data.proposals.slice(0, 3) : [];
  return {
    answer: data.answer,
    time: list.map(parseTimeProposal).filter((p): p is TimeProposal => !!p),
    alarms: list.map(parseAlarmProposal).filter((p): p is AlarmProposal => !!p),
  };
}
export const timeCardOf = (proposal: TimeProposal): TimeCard =>
  ({ proposal, state: 'pending', reason: proposal.reason, ...(proposal.shownReason !== undefined ? { shown: proposal.shownReason } : {}) });
export const alarmCardOf = (proposal: AlarmProposal): AlarmCard =>
  ({ proposal, state: 'pending', action: proposal.action ?? '', ...(proposal.shownAction !== undefined ? { shown: proposal.shownAction } : {}), initials: '' });

// The Vorführ-Modus: the field shows the masked text, an edit changes only that, and a changed field is not confirmed.
export const DEMO_EDIT_REFUSED = 'Im Vorführ-Modus nicht bearbeitbar.';
export const timeReasonShown = (card: TimeCard) => card.shown ?? card.reason;
export const alarmActionShown = (card: AlarmCard) => card.shown ?? card.action;
export const editTimeReason = (card: TimeCard, value: string): TimeCard =>
  ({ ...card, ...(card.shown !== undefined ? { shown: value.slice(0, REASON_MAX) } : { reason: value.slice(0, REASON_MAX) }), error: undefined });
export const editAlarmAction = (card: AlarmCard, value: string): AlarmCard =>
  ({ ...card, ...(card.shown !== undefined ? { shown: value.slice(0, ACTION_MAX) } : { action: value.slice(0, ACTION_MAX) }), error: undefined });

// What the card shows.
const dateOf = (at: string, timeZone?: string) => new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: timeZone ?? 'Europe/Berlin' }).format(new Date(at));
const moment = (d: Draft) => `${dateOf(d.at)} · ${formatTime(d.at)}`;
export function timeCardTitle(p: TimeProposal): string {
  switch (p.kind) {
    case 'time.shift': return `Schicht nachtragen · ${p.staffName}`;
    case 'time.add': return `${KIND_LABELS[p.entry.kind]} ergänzen · ${p.staffName}`;
    case 'time.change': return `${KIND_LABELS[p.before.kind]} korrigieren · ${p.staffName}`;
    case 'time.void': return `${KIND_LABELS[p.before.kind]} stornieren · ${p.staffName}`;
  }
}
export function timeCardRows(p: TimeProposal): Array<{ label: string; before: string; after: string }> {
  switch (p.kind) {
    case 'time.shift': return p.entries.map(e => ({ label: KIND_LABELS[e.kind], before: '—', after: moment(e) }));
    case 'time.add': return [{ label: KIND_LABELS[p.entry.kind], before: '—', after: moment(p.entry) }];
    case 'time.change': return [{ label: p.before.kind === p.after.kind ? KIND_LABELS[p.after.kind] : `${KIND_LABELS[p.before.kind]} → ${KIND_LABELS[p.after.kind]}`, before: moment(p.before), after: moment(p.after) }];
    case 'time.void': return [{ label: KIND_LABELS[p.before.kind], before: moment(p.before), after: 'storniert' }];
  }
}
export function timeCardNote(card: TimeCard): string {
  if (card.state === 'confirmed') return 'Als Korrektur mit Begründung gespeichert; der alte Stand bleibt im Protokoll.';
  if (card.state === 'rejected') return 'Verworfen, nichts geändert.';
  if (card.state === 'stale') return 'Dieser Eintrag wurde inzwischen schon korrigiert. Nichts geändert; bitte neu fragen.';
  if (card.saved) return `${card.saved} von ${card.proposal.kind === 'time.shift' ? card.proposal.entries.length : 1} Einträgen gespeichert; „Bestätigen“ trägt den Rest nach.`;
  return 'Erst „Bestätigen“ speichert, als Korrektur mit Begründung; der alte Stand bleibt im Protokoll.';
}
export function timeProblem(card: TimeCard): string | null {
  if (card.shown !== undefined && card.shown !== card.proposal.shownReason) return DEMO_EDIT_REFUSED;
  const reason = card.reason.trim();
  return reason.length < REASON_MIN || reason.length > REASON_MAX ? 'Bitte eine Begründung mit 3 bis 300 Zeichen angeben.' : null;
}

export const celsiusLabel = (v: number | null) => v === null ? '–' : `${v.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`;
export const alarmCardTitle = (p: AlarmProposal) => `${p.alarmKind === 'missing' ? 'Kein Wert' : 'Außerhalb des Grenzwerts'} · ${p.deviceName}`;
export function alarmCardRows(p: AlarmProposal): Array<{ label: string; value: string }> {
  return [
    { label: 'Seit', value: `${dateOf(p.startedAt)} · ${formatTime(p.startedAt)}` },
    { label: 'Grenzwert', value: `höchstens ${celsiusLabel(p.limitCelsius)}` },
    ...(p.alarmKind === 'out_of_range' ? [{ label: 'Höchster Wert', value: celsiusLabel(p.peakCelsius) }, { label: 'Zuletzt', value: celsiusLabel(p.lastCelsius) }] : []),
  ];
}
export function alarmProblem(card: AlarmCard): string | null {
  if (card.shown !== undefined && card.shown !== card.proposal.shownAction) return DEMO_EDIT_REFUSED;
  const action = card.action.trim(), initials = card.initials.trim();
  if (!initials || initials.length > INITIALS_MAX) return 'Bitte dein Kürzel eintragen.';
  if (card.proposal.actionRequired && !action) return 'Bei einem Wert außerhalb ist die Maßnahme Pflicht.';
  if (action && (action.length < ACTION_MIN || action.length > ACTION_MAX)) return 'Die Maßnahme hat 3 bis 500 Zeichen.';
  return null;
}
export function alarmCardNote(card: AlarmCard): string {
  if (card.state === 'confirmed') return 'Alarm geschlossen, Maßnahme im HACCP-Protokoll.';
  if (card.state === 'rejected') return 'Verworfen, nichts geändert.';
  if (card.state === 'stale') return 'Dieser Alarm ist schon geschlossen. Nichts geändert.';
  return 'Erst „Bestätigen“ schließt den Alarm, mit Maßnahme und deinem Kürzel im HACCP-Protokoll.';
}

// ---------------------------------------------------------------------------------------------
// Confirming
// ---------------------------------------------------------------------------------------------
// The calls of correct_staff_time_v1 a card makes, in order (a shift: one per entry; from `saved` on after a failure).
export function timeConfirmCalls(tenantId: string, card: TimeCard): Array<Record<string, unknown>> {
  const p = card.proposal;
  const common = { p_tenant_id: tenantId, p_staff_record_id: p.staffId, p_reason: card.reason.trim(), p_source: 'ai' };
  if (p.kind === 'time.shift') return p.entries.slice(card.saved ?? 0).map(e => ({ ...common, p_action: 'add', p_entry_id: null, p_kind: e.kind, p_occurred_at: e.at }));
  if (p.kind === 'time.add') return [{ ...common, p_action: 'add', p_entry_id: null, p_kind: p.entry.kind, p_occurred_at: p.entry.at }];
  if (p.kind === 'time.change') return [{ ...common, p_action: 'change', p_entry_id: p.entryId, p_kind: p.after.kind, p_occurred_at: p.after.at }];
  return [{ ...common, p_action: 'void', p_entry_id: p.entryId, p_kind: null, p_occurred_at: null }];
}
export const alarmConfirmArgs = (tenantId: string, card: AlarmCard) => ({
  p_tenant_id: tenantId, p_alarm_id: card.proposal.alarmId, p_action: card.action.trim() || null, p_initials: card.initials.trim(), p_source: 'ai',
});

type DbError = { code?: string; hint?: string; message?: string } | null | undefined;
const AREA_REFUSED: Record<string, string> = {
  agent_off: 'Usta ist für diesen Bereich inzwischen ausgeschaltet. Nichts geändert.',
  role_not_released: 'Deine Rolle darf das über Usta nicht. Nichts geändert.',
};
// A refusal of correct_staff_time_v1: stale when the entry was corrected meanwhile, else the line to show.
export function timeError(error: DbError): { stale: boolean; message: string } {
  if (error?.hint === 'not_current' || error?.hint === 'entry_not_found') return { stale: true, message: '' };
  if (error?.hint && AREA_REFUSED[error.hint]) return { stale: false, message: AREA_REFUSED[error.hint] };
  return { stale: false, message: correctionErrorMessage(error) };
}
export function alarmError(error: DbError): { stale: boolean; message: string } {
  if (error?.hint === 'unknown_alarm') return { stale: true, message: '' };
  if (error?.hint && AREA_REFUSED[error.hint]) return { stale: false, message: AREA_REFUSED[error.hint] };
  if (error?.hint === 'action_required') return { stale: false, message: 'Bei einem Wert außerhalb ist die Maßnahme Pflicht.' };
  if (error?.hint === 'invalid_action') return { stale: false, message: 'Die Maßnahme hat 3 bis 500 Zeichen.' };
  if (error?.hint === 'invalid_name') return { stale: false, message: 'Bitte dein Kürzel eintragen (höchstens 40 Zeichen).' };
  if (error?.code === '42501') return { stale: false, message: 'Nur Inhaber und Admins schließen Alarme über Usta.' };
  return { stale: false, message: 'Speichern hat nicht geklappt. Bitte erneut versuchen.' };
}

// ---------------------------------------------------------------------------------------------
// Keeping the cards in the chat's storage (this browser tab, kitchenAgentModel.ts)
// ---------------------------------------------------------------------------------------------
export type StoredTimeCard = { kind: 'timeFix'; id: string; proposal: TimeProposal; state: CardState; reason: string; shown?: string; saved?: number; decidedAt?: string };
export type StoredAlarmCard = { kind: 'alarmAction'; id: string; proposal: AlarmProposal; state: CardState; action: string; shown?: string; decidedAt?: string };
const STATES: readonly CardState[] = ['pending', 'confirmed', 'rejected', 'stale'];
export const storedTimeCard = (id: string, c: TimeCard): StoredTimeCard =>
  ({ kind: 'timeFix', id, proposal: c.proposal, state: c.state, reason: c.reason, ...(c.shown !== undefined ? { shown: c.shown } : {}), ...(c.saved ? { saved: c.saved } : {}),
    ...(c.decidedAt ? { decidedAt: c.decidedAt } : {}) });
// The initials are not kept: typed again after a reload.
export const storedAlarmCard = (id: string, c: AlarmCard): StoredAlarmCard =>
  ({ kind: 'alarmAction', id, proposal: c.proposal, state: c.state, action: c.action, ...(c.shown !== undefined ? { shown: c.shown } : {}), ...(c.decidedAt ? { decidedAt: c.decidedAt } : {}) });
export function restoredTimeCard(item: any): TimeCard | null {
  const proposal = parseTimeProposal(item?.proposal);
  if (!proposal || !STATES.includes(item.state) || typeof item.reason !== 'string' || item.reason.length > REASON_MAX) return null;
  const shown = proposal.shownReason === undefined ? undefined : typeof item.shown === 'string' && item.shown.length <= REASON_MAX ? item.shown : proposal.shownReason;
  return { proposal, state: item.state, reason: item.reason, ...(shown !== undefined ? { shown } : {}), ...(Number.isInteger(item.saved) && item.saved > 0 && item.saved < 4 ? { saved: item.saved } : {}),
    ...(typeof item.decidedAt === 'string' && item.decidedAt.length <= 40 ? { decidedAt: item.decidedAt } : {}) };
}
export function restoredAlarmCard(item: any): AlarmCard | null {
  const proposal = parseAlarmProposal(item?.proposal);
  if (!proposal || !STATES.includes(item.state) || typeof item.action !== 'string' || item.action.length > ACTION_MAX) return null;
  const shown = proposal.shownAction === undefined ? undefined : typeof item.shown === 'string' && item.shown.length <= ACTION_MAX ? item.shown : proposal.shownAction;
  return { proposal, state: item.state, action: item.action, ...(shown !== undefined ? { shown } : {}), initials: '', ...(typeof item.decidedAt === 'string' && item.decidedAt.length <= 40 ? { decidedAt: item.decidedAt } : {}) };
}
