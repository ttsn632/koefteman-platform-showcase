// Usta in Öffnungszeiten (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md, Stufe 2): the pure part of the chat. Questions about
// the opening hours, closed days and whether the shop takes orders go to /api/agent/hours/chat; a change Usta drafts
// comes back as a card with "Vorher" and "Nachher". Nothing changes until the person presses "Bestätigen": then the card
// runs, under the person's own login with source ai, exactly one of set_opening_hours_v1 (with the hours it showed as
// expected state, so a change made meanwhile is refused), add_closed_day_v1 or set_order_acceptance_v1; the database
// checks the role and the area again and audits it. "Verwerfen" changes nothing. No browser, no network here.

export const HOURS_AGENT_STATUS = 'Bereit · Öffnungszeiten';
export const HOURS_AGENT_EMPTY = 'Frag nach euren Öffnungszeiten, geschlossenen Tagen oder ob ihr gerade Bestellungen annehmt. Eine Änderung schlage ich als Karte vor; geändert wird erst, wenn du „Bestätigen“ drückst.';
export const HOURS_AGENT_PLACEHOLDER = 'Frag z. B. „Haben wir Heiligabend offen?“ oder „Mach Montag erst um 12 auf“';
export const HOURS_AGENT_FOOTER = 'Usta schlägt vor, du bestätigst · Nichts ändert sich ohne deinen Klick';
export const HOURS_AGENT_BUSY = 'Usta sieht in den Öffnungszeiten nach …';
export const HOURS_AGENT_PROMPTS = ['Sind wir gerade offen?', 'Welche Tage sind als geschlossen eingetragen?'];
export const HOURS_QUESTIONS_OFF = 'Fragen zu den Öffnungszeiten beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.';

// A question about opening hours, closed days or the order pause, asked on a page where another Usta answers. A question
// naming an order (#1234, Nr. 1234, Bestellung, Bestellungen) stays with Usta for the orders.
const HOURS_WORDS = /(öffnungszeit|geöffnet|aufmachen|aufhaben|zumachen|ruhetag|feiertag|heiligabend|silvester|betriebsferien|betriebsurlaub|bestellannahme|pausier|(haben|sind|machen) wir\b[^?.!]{0,30}\b(offen|auf|zu|geschlossen)\b|geschlossene[nr]? tag|\bschließen wir\b)/i;
const ORDER_REF = /(#\s*\d+|\bnr\.?\s*\d+|\bbestellung(en)?\b)/i;
export const isHoursQuestion = (text: string) => HOURS_WORDS.test(text) && !ORDER_REF.test(text);

export type HoursStatus = { active: boolean; access: 'propose' | 'read'; questions: boolean };
export function parseHoursStatus(data: unknown): HoursStatus {
  const d = data as { active?: unknown; access?: unknown; questions?: unknown } | null;
  return d?.active === true ? { active: true, access: d.access === 'propose' ? 'propose' : 'read', questions: d.questions === true }
    : { active: false, access: 'read', questions: false };
}

// Fired on window once a card changed the hours, a closed day or the pause: Einstellungen (SettingsPage.tsx,
// ClosedDaysSettings.tsx) and the header chip (OrderAcceptance.tsx) read again, so no form keeps the old values.
export const HOURS_CHANGED = 'koefteman:hours-changed';

export type WeekDay = { weekday: number; closed: boolean; opens: string | null; closes: string | null };
export type PauseMode = 'paused' | 'closed_today' | 'open';
export type HoursProposal =
  | { kind: 'hours.regular'; days: WeekDay[]; before: WeekDay[] }
  | { kind: 'hours.closing_day'; day: string; note: string | null }
  | { kind: 'hours.pause'; mode: PauseMode; until: string | null; before: { state: string; pausedUntil: string | null } };
// pending: to confirm; confirmed: written; rejected: "Verwerfen"; stale: changed meanwhile, nothing written.
export type HoursCardState = 'pending' | 'confirmed' | 'rejected' | 'stale';
export type HoursCard = { proposal: HoursProposal; state: HoursCardState; decidedAt?: string; note?: string; error?: string };
export type HoursAction = 'confirm' | 'reject';

const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO = (v: unknown) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(new Date(v).getTime());
const STATES = ['open', 'closed', 'paused', 'closed_today'];
function weekDay(v: any): WeekDay | null {
  if (!v || !Number.isInteger(v.weekday) || v.weekday < 1 || v.weekday > 7 || typeof v.closed !== 'boolean') return null;
  if (v.closed) return { weekday: v.weekday, closed: true, opens: null, closes: null };
  return TIME.test(v.opens) && TIME.test(v.closes) && v.opens !== v.closes ? { weekday: v.weekday, closed: false, opens: v.opens, closes: v.closes } : null;
}
const weekDays = (v: unknown) => {
  if (!Array.isArray(v) || !v.length || v.length > 7) return null;
  const days = v.map(weekDay);
  return days.every((d): d is WeekDay => !!d) && new Set(days.map(d => d.weekday)).size === days.length ? days : null;
};

// One proposal as the Worker hands it (packages/agents/src/hours.ts), checked again; anything else is dropped.
export function hoursProposalFrom(p: any): HoursProposal | null {
  if (!p || typeof p !== 'object') return null;
  if (p.kind === 'hours.regular') {
    const days = weekDays(p.days), before = weekDays(p.before);
    return days && before && days.length === before.length && days.every((d, i) => d.weekday === before[i].weekday) ? { kind: p.kind, days, before } : null;
  }
  if (p.kind === 'hours.closing_day') {
    const note = typeof p.note === 'string' && p.note.trim() ? p.note.trim().slice(0, 120) : null;
    return typeof p.day === 'string' && DAY.test(p.day) ? { kind: p.kind, day: p.day, note } : null;
  }
  if (p.kind === 'hours.pause' && ['paused', 'closed_today', 'open'].includes(p.mode)) {
    const until = p.mode === 'paused' ? (ISO(p.until) ? p.until as string : null) : null;
    if (p.mode === 'paused' && !until) return null;
    const b = p.before && typeof p.before === 'object' ? p.before : {};
    return { kind: p.kind, mode: p.mode, until, before: { state: STATES.includes(b.state) ? b.state : 'closed', pausedUntil: ISO(b.pausedUntil) ? b.pausedUntil : null } };
  }
  return null;
}

// The chat's answer: text and the cards (only for a role that proposes; the Worker sends none otherwise).
export function parseHoursChat(data: unknown): { answer: string; proposals: HoursProposal[] } | null {
  const d = data as { answer?: unknown; proposals?: unknown } | null;
  if (typeof d?.answer !== 'string' || !d.answer.trim()) return null;
  const proposals = Array.isArray(d.proposals) ? d.proposals.slice(0, 3).map(hoursProposalFrom).filter((p): p is HoursProposal => !!p) : [];
  return { answer: d.answer, proposals };
}

// ---------------------------------------------------------------------------------------------
// What the card shows
// ---------------------------------------------------------------------------------------------
export const WEEKDAY_NAMES = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
export const dayHours = (d: WeekDay) => d.closed ? 'geschlossen' : `${d.opens}–${d.closes} Uhr${d.closes! < d.opens! ? ' (bis nach Mitternacht)' : ''}`;
const TIME_ZONE = 'Europe/Berlin';
export function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  return date.toLocaleDateString('de-DE', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
}
// "Mi., 02.12., 11:30" in the restaurant's time (Europe/Berlin, as the shop's status).
export function momentLabel(iso: string): string {
  return new Date(iso).toLocaleString('de-DE', { timeZone: TIME_ZONE, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
const STATE_LABELS: Record<string, string> = { open: 'nimmt Bestellungen an', closed: 'außerhalb der Öffnungszeiten', paused: 'pausiert', closed_today: 'für heute geschlossen' };
const pauseLabel = (state: string, until: string | null) => `${STATE_LABELS[state] ?? state}${until && (state === 'paused' || state === 'closed_today') ? ` bis ${momentLabel(until)}` : ''}`;

export function hoursCardTitle(p: HoursProposal): string {
  if (p.kind === 'hours.regular') return 'Öffnungszeiten ändern';
  if (p.kind === 'hours.closing_day') return 'Tag schließen';
  return p.mode === 'open' ? 'Bestellungen wieder annehmen' : p.mode === 'closed_today' ? 'Für heute schließen' : 'Bestellungen pausieren';
}
// Rows "was → wird": one per weekday, the closed day, or the order acceptance.
export function hoursCardRows(p: HoursProposal): Array<{ label: string; before: string; after: string }> {
  if (p.kind === 'hours.regular') return p.days.map((d, i) => ({ label: WEEKDAY_NAMES[d.weekday - 1], before: dayHours(p.before[i]), after: dayHours(d) }));
  if (p.kind === 'hours.closing_day') return [{ label: dayLabel(p.day), before: 'nach Öffnungszeiten', after: `geschlossen${p.note ? ` · ${p.note}` : ''}` }];
  return [{ label: 'Bestellannahme', before: pauseLabel(p.before.state, p.before.pausedUntil),
    after: p.mode === 'paused' ? `pausiert bis ${momentLabel(p.until!)}` : p.mode === 'closed_today' ? 'für heute geschlossen' : 'nimmt Bestellungen an (nach Öffnungszeiten)' }];
}
export function hoursCardNote(c: HoursCard): string {
  if (c.state === 'confirmed') return c.note ?? 'Gespeichert. Der Shop zeigt es sofort.';
  if (c.state === 'rejected') return 'Verworfen. Nichts wurde geändert.';
  if (c.state === 'stale') return 'Inzwischen anders geändert. Nichts wurde überschrieben; bitte Usta neu fragen.';
  return c.proposal.kind === 'hours.pause' && c.proposal.mode !== 'open'
    ? 'Online-Bestellungen werden in dieser Zeit nicht angenommen. Erst „Bestätigen“ ändert etwas.'
    : 'Erst „Bestätigen“ ändert etwas. Der Shop zeigt es danach sofort.';
}

// ---------------------------------------------------------------------------------------------
// "Bestätigen"
// ---------------------------------------------------------------------------------------------
// The one RPC the card runs, under the person's own login, with source ai.
export function hoursConfirmCall(tenantId: string, p: HoursProposal): { fn: string; args: Record<string, unknown> } {
  if (p.kind === 'hours.regular') return { fn: 'set_opening_hours_v1', args: { p_tenant_id: tenantId, p_days: p.days, p_expected: p.before, p_source: 'ai' } };
  if (p.kind === 'hours.closing_day') return { fn: 'add_closed_day_v1', args: { p_tenant_id: tenantId, p_day: p.day, p_note: p.note, p_source: 'ai' } };
  return { fn: 'set_order_acceptance_v1', args: { p_tenant_id: tenantId, p_mode: p.mode, p_paused_until: p.until, p_note: null, p_source: 'ai' } };
}
// A pause is checked against the shop's status first (get_order_acceptance_status_v1): when a pause was set or ended
// meanwhile, the card does not overwrite it.
export function pauseChanged(p: HoursProposal, status: unknown): boolean {
  if (p.kind !== 'hours.pause') return false;
  const s = status as { state?: unknown; paused_until?: unknown } | null;
  const held = (state: unknown) => state === 'paused' || state === 'closed_today';
  const now = held(s?.state) ? (ISO(s?.paused_until) ? new Date(s!.paused_until as string).getTime() : null) : null;
  const before = held(p.before.state) ? (p.before.pausedUntil ? new Date(p.before.pausedUntil).getTime() : null) : null;
  return held(s?.state) !== held(p.before.state) || now !== before;
}
// What the card says after the RPC answered.
export function hoursConfirmed(p: HoursProposal, data: unknown): string {
  const d = data as Record<string, unknown> | null;
  if (p.kind === 'hours.closing_day') return d?.added === false ? 'Dieser Tag war schon als geschlossen eingetragen.' : 'Eingetragen. Der Shop nimmt an diesem Tag keine Bestellungen an.';
  if (p.kind === 'hours.regular') return d?.changed === false ? 'So war es schon eingestellt.' : 'Gespeichert. Der Shop zeigt die neuen Zeiten sofort.';
  return p.mode === 'open' ? 'Bestellungen werden wieder angenommen (nach Öffnungszeiten).' : 'Gespeichert. Der Shop zeigt es sofort.';
}
// The database's refusal as one sentence (its hint: stale, read_only, agent_off, …); stale ends the card.
export function hoursError(error: unknown): { stale: boolean; message: string } {
  const e = error as { hint?: unknown; code?: unknown; message?: unknown } | null;
  const hint = typeof e?.hint === 'string' ? e.hint : '';
  if (hint === 'stale') return { stale: true, message: '' };
  if (hint === 'agent_off') return { stale: false, message: 'Usta ist für Öffnungszeiten nicht mehr eingeschaltet. Bitte unter Einstellungen → Öffnungszeiten ändern.' };
  if (hint === 'read_only' || hint === 'role_not_released' || e?.code === '42501') return { stale: false, message: 'Ändern dürfen nur Inhaber und Admin.' };
  if (hint === 'invalid_day') return { stale: false, message: 'Der Tag liegt nicht mehr im erlaubten Zeitraum (heute bis ein Jahr voraus).' };
  if (hint === 'invalid_hours') return { stale: false, message: 'Die Zeiten sind nicht gültig. Bitte Usta neu fragen.' };
  if (typeof e?.message === 'string' && /Pause end must be in the future/.test(e.message)) return { stale: false, message: 'Das Ende der Pause ist schon vorbei. Bitte Usta neu fragen.' };
  return { stale: false, message: 'Konnte gerade nicht gespeichert werden. Bitte erneut versuchen.' };
}

// ---------------------------------------------------------------------------------------------
// The chat's storage of this tab
// ---------------------------------------------------------------------------------------------
export type StoredHours = { kind: 'hours'; id: string; proposal: HoursProposal; state: HoursCardState; decidedAt?: string; note?: string };
export const storedHours = (id: string, c: HoursCard): StoredHours => ({ kind: 'hours', id, proposal: c.proposal, state: c.state,
  ...(c.decidedAt ? { decidedAt: c.decidedAt } : {}), ...(c.note ? { note: c.note } : {}) });
export function restoredHours(item: any): HoursCard | null {
  const proposal = hoursProposalFrom(item?.proposal);
  if (!proposal || !['pending', 'confirmed', 'rejected', 'stale'].includes(item.state)) return null;
  return { proposal, state: item.state, ...(typeof item.decidedAt === 'string' && item.decidedAt.length <= 40 ? { decidedAt: item.decidedAt } : {}),
    ...(typeof item.note === 'string' && item.note.length <= 200 ? { note: item.note } : {}) };
}
