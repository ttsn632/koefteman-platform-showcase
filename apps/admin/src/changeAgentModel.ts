// Usta in Angebote/Rabatte, Treueprogramm and Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, Stufe 4): the pure
// part of the chat. Whether each is live for the person (/api/agent/{promotions,loyalty,delivery}/status), which question
// goes there (on the pages Aktionen & Coupons and Treueprogramm Usta answers there; from other pages a question with
// words of the area), the texts, and the card of a proposal: what changes, "Vorher" and "Nachher", and the one call
// "Bestätigen" makes under the person's own login (a usta_* wrapper of migration 202612030201: it checks the area, the
// role and that the "Vorher" is still stored, then runs the existing RPC with source ai). A kind ending in ".delete" is
// accepted by the owner only (ustaAreas.ts); the database refuses it for anyone else as well (owner_only).
import { canAcceptKind, ownerOnlyKind, OWNER_ONLY_NOTE } from './ustaAreas';

export type ChangeArea = 'promotions' | 'loyalty' | 'delivery';
export const CHANGE_AREAS: readonly ChangeArea[] = ['promotions', 'loyalty', 'delivery'];

type Texts = { status: string; empty: string; placeholder: string; footer: string; busy: string; prompts: string[]; off: string };
export const CHANGE_AGENT_TEXTS: Record<ChangeArea, Texts> = {
  promotions: {
    status: 'Bereit · Angebote',
    empty: 'Frag nach deinen Angeboten und Coupons: was gerade läuft, was geplant ist, wie oft ein Code eingelöst wurde. Eine neue Aktion, eine Änderung, Pausieren oder Beenden schlage ich als Karte vor, und du bestätigst.',
    placeholder: 'Frag nach Angeboten, z. B. „Welche Aktionen laufen gerade?“',
    footer: 'Usta schlägt vor, du bestätigst · Löschen nimmt nur der Inhaber an',
    busy: 'Usta sieht in den Angeboten nach …',
    prompts: ['Welche Angebote laufen gerade?', 'Wie oft wurden die Coupons diesen Monat eingelöst?'],
    off: 'Fragen zu Angeboten beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.',
  },
  loyalty: {
    status: 'Bereit · Treueprogramm',
    empty: 'Frag nach dem Treueprogramm: wie viele sammeln, wie viele Prämien bereitstehen, was es kostet. Eine neue Stempelkarte, eine Änderung oder neue Planwerte schlage ich als Karte vor, und du bestätigst. Stempel einzelner Kunden ändere ich nie.',
    placeholder: 'Frag nach dem Treueprogramm, z. B. „Wie läuft die Stempelkarte?“',
    footer: 'Usta schlägt vor, du bestätigst · Nur Anzahlen, keine einzelnen Kunden',
    busy: 'Usta sieht im Treueprogramm nach …',
    prompts: ['Wie läuft das Treueprogramm?', 'Wie viele Prämien wurden diesen Monat eingelöst?'],
    off: 'Fragen zum Treueprogramm beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.',
  },
  delivery: {
    status: 'Bereit · Liefergebiet',
    empty: 'Frag nach dem Liefergebiet: wohin ihr liefert, was die Lieferung kostet, ab welchem Bestellwert und wie lange es dauert. Änderungen an Gebühr, Mindestbestellwert, PLZ oder Wartezeit schlage ich als Karte vor, und du bestätigst.',
    placeholder: 'Frag nach dem Liefergebiet, z. B. „Liefern wir nach 10119?“',
    footer: 'Usta schlägt vor, du bestätigst · Liefergebiete sind PLZ-Listen',
    busy: 'Usta sieht im Liefergebiet nach …',
    prompts: ['Wohin liefern wir gerade?', 'Was kostet die Lieferung in jedes Gebiet?'],
    off: 'Fragen zum Liefergebiet beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.',
  },
};

export type ChangeStatus = { active: boolean; propose: boolean; questions: boolean };
export function parseChangeStatus(data: unknown): ChangeStatus {
  const d = data as { active?: unknown; access?: unknown; questions?: unknown } | null;
  return d?.active === true ? { active: true, propose: d.access === 'propose', questions: d.questions === true } : { active: false, propose: false, questions: false };
}
export const NO_CHANGE_STATUS: Record<ChangeArea, ChangeStatus> = {
  promotions: parseChangeStatus(null), loyalty: parseChangeStatus(null), delivery: parseChangeStatus(null),
};

// The page where Usta of the area answers every question (the delivery area is a tab of Einstellungen: by words).
export const CHANGE_PAGES: Readonly<Record<string, ChangeArea>> = { promotions: 'promotions', loyalty: 'loyalty' };

// Which question goes to Usta of the area from a page where another Usta answers. An order number keeps a question with
// the orders; a question about one order's delivery ("Wann kommt die Lieferung von Nr. 12?") is no question for these.
// Orders, what was ordered and the wait or delivery time stay with the orders as well: Angebote and Liefergebiet take
// questions about their settings only (Mindestbestellwert is one).
const ORDER_REF = /(#\s*\d+|\bnr\.?\s*\d+|\bbestellung\s+(nr\.?\s*)?#?\d+)/i;
const ORDER_WORDS = /(\bbestell(t|te|ten|ung|ungen)\b|wartezeit|lieferzeit|abholzeit)/i;
export const isOrdersQuestion = (text: string) => ORDER_REF.test(text) || ORDER_WORDS.test(text);
const PROMOTION_WORDS = /(\bangebot(e|en)?\b|\baktion(en)?\b|coupon|gutschein(code)?|happy hour|prozent auf|% auf|\brabattcode)/i;
const LOYALTY_WORDS = /(treue(programm|karte|punkte)?|stempelkarte|stempel\s?karte|bonuskarte|sammelkarte|prämie|praemie|\bstempel sammeln)/i;
const DELIVERY_WORDS = /(liefergebiet|lieferzone|liefergebühr|liefergebuehr|lieferkosten|mindestbestellwert|mindestbestellung|postleitzahl|\bplz\b|liefern wir|lieferradius|lieferung (an|aus)(schalten)?|\b\d{5}\b.*\bliefer)/i;
export function changeAreaOfQuestion(text: string): ChangeArea | null {
  if (ORDER_REF.test(text)) return null;
  if (LOYALTY_WORDS.test(text)) return 'loyalty';
  if (ORDER_WORDS.test(text)) return null;
  if (PROMOTION_WORDS.test(text)) return 'promotions';
  if (DELIVERY_WORDS.test(text)) return 'delivery';
  return null;
}
// A question naming a setting of these areas outright goes to them even with words of Statistiken or Öffnungszeiten
// ("Mindestbestellwert", "Pausier die Aktion"); without such a phrase those areas answer first ("Liefern wir an Heiligabend?").
const SETTINGS_WORDS = /(mindestbestellwert|stempel\s?karte|liefergebühr|liefergebuehr|liefergebiet|coupon|gutschein)/i;
const OFFER_WORDS = /(\bangebot(e|en)?\b|\baktion(en)?\b)/i;
const OFFER_CHANGE = /(?<![a-zäöüß])(anleg(e|en)?\b|leg\b.*\ban\b|(änder|aender)(e|n)?\b|pausier(e|en)?\b|beende?n?\b)/i;
export const isChangeSettingsQuestion = (text: string) =>
  SETTINGS_WORDS.test(text) || (OFFER_WORDS.test(text) && OFFER_CHANGE.test(text));

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------
// The calls a card of each area may make; the tenant is added here, never taken from the proposal.
const CALLS: Record<ChangeArea, readonly string[]> = {
  promotions: ['usta_save_promotion_v1', 'usta_set_promotion_active_v1', 'usta_delete_promotion_v1'],
  loyalty: ['usta_save_loyalty_card_v1', 'usta_save_loyalty_settings_v1'],
  delivery: ['usta_save_delivery_settings_v1', 'usta_set_wait_times_v1'],
};
const ARGS = /^p_[a-z_]{1,30}$/;
export type ChangeRow = { label: string; before: string; after: string };
export type ChangeProposal = { area: ChangeArea; kind: string; title: string; subject: string; rows: ChangeRow[]; call: { fn: string; args: Record<string, unknown> } };
// pending: to decide; confirmed: saved; rejected: discarded; stale: changed elsewhere meanwhile (nothing saved).
export type ChangeState = 'pending' | 'confirmed' | 'rejected' | 'stale';
// locked: this person may not confirm it (a delete for anyone but the owner); the card says so and has no "Bestätigen".
export type ChangeCard = { proposal: ChangeProposal; state: ChangeState; locked?: true; error?: string; decidedAt?: string };
export type ChangeAction = { type: 'confirm' } | { type: 'reject' };

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() && v.length <= max ? v : null;
const MAX_ARGS_LENGTH = 200_000;

// One proposal from the Worker (or the chat's storage), checked field by field; anything else is dropped.
export function parseChangeProposal(v: unknown): ChangeProposal | null {
  if (!isObj(v) || !CHANGE_AREAS.includes(v.area)) return null;
  const area = v.area as ChangeArea;
  const kind = text(v.kind, 40), title = text(v.title, 80), subject = text(v.subject, 160);
  if (!kind || !new RegExp(`^${area === 'promotions' ? 'promotion' : area}\\.[a-z_.]{3,30}$`).test(kind) || !title || !subject) return null;
  if (!Array.isArray(v.rows) || !v.rows.length || v.rows.length > 20) return null;
  const rows: ChangeRow[] = [];
  for (const r of v.rows) {
    if (!isObj(r) || !text(r.label, 80) || typeof r.before !== 'string' || typeof r.after !== 'string' || r.before.length > 600 || r.after.length > 600) return null;
    rows.push({ label: r.label, before: r.before, after: r.after });
  }
  const call = v.call;
  if (!isObj(call) || typeof call.fn !== 'string' || !CALLS[area].includes(call.fn) || !isObj(call.args)) return null;
  if (Object.keys(call.args).some(k => !ARGS.test(k) || k === 'p_tenant_id')) return null;
  try { if (JSON.stringify(call.args).length > MAX_ARGS_LENGTH) return null; } catch { return null; }
  return { area, kind, title, subject, rows, call: { fn: call.fn, args: call.args } };
}

// The Worker's answer: {answer, proposals}; null when it is no answer.
export function parseChangeChat(data: unknown): { answer: string; proposals: ChangeProposal[] } | null {
  if (!isObj(data) || typeof data.answer !== 'string' || !data.answer.trim()) return null;
  const list: unknown[] = Array.isArray(data.proposals) ? data.proposals.slice(0, 3) : [];
  return { answer: data.answer, proposals: list.map(parseChangeProposal).filter((p): p is ChangeProposal => !!p) };
}
export const changeCardOf = (proposal: ChangeProposal, role: unknown): ChangeCard =>
  ({ proposal, state: 'pending', ...(canAcceptKind(proposal.kind, role) ? {} : { locked: true as const }) });

export const CHANGE_AREA_LABEL: Record<ChangeArea, string> = { promotions: 'Angebote', loyalty: 'Treueprogramm', delivery: 'Liefergebiet' };
export const CHANGE_AREA_ICON = { promotions: 'promotions', loyalty: 'loyalty', delivery: 'delivery' } as const;
export function changeCardNote(card: ChangeCard): string {
  if (card.state === 'confirmed') return 'Gespeichert; im Protokoll steht „über Usta“.';
  if (card.state === 'rejected') return 'Verworfen, nichts geändert.';
  if (card.state === 'stale') return 'Das wurde inzwischen schon geändert. Nichts gespeichert; bitte neu fragen.';
  if (card.locked) return OWNER_ONLY_NOTE;
  return card.proposal.kind.endsWith('.delete') ? 'Erst „Bestätigen“ löscht. Das lässt sich nicht rückgängig machen.' : 'Erst „Bestätigen“ speichert die Änderung.';
}

// The call "Bestätigen" makes.
export const changeConfirmCall = (tenantId: string, card: ChangeCard) => ({ fn: card.proposal.call.fn, args: { p_tenant_id: tenantId, ...card.proposal.call.args } });

// After a confirmed card the page of the area reloads (Aktionen & Coupons, Treueprogramm, Einstellungen → Lieferung).
export const USTA_CHANGED = 'koefteman:usta-changed';

// ---------------------------------------------------------------------------------------------
// Keeping the cards in the chat's storage (this browser tab, kitchenAgentModel.ts)
// ---------------------------------------------------------------------------------------------
// locked is kept for a delete (false: the owner's card); restored without it, a delete stays locked.
export type StoredChangeCard = { kind: 'change'; id: string; proposal: ChangeProposal; state: ChangeState; locked?: boolean; decidedAt?: string };
const STATES: readonly ChangeState[] = ['pending', 'confirmed', 'rejected', 'stale'];
export const storedChangeCard = (id: string, c: ChangeCard): StoredChangeCard =>
  ({ kind: 'change', id, proposal: c.proposal, state: c.state, ...(ownerOnlyKind(c.proposal.kind) ? { locked: c.locked === true } : {}), ...(c.decidedAt ? { decidedAt: c.decidedAt } : {}) });
export function restoredChangeCard(item: any): ChangeCard | null {
  const proposal = parseChangeProposal(item?.proposal);
  if (!proposal || !STATES.includes(item.state)) return null;
  const locked = ownerOnlyKind(proposal.kind) && item.locked !== false;
  return { proposal, state: item.state, ...(locked ? { locked: true as const } : {}), ...(typeof item.decidedAt === 'string' && item.decidedAt.length <= 40 ? { decidedAt: item.decidedAt } : {}) };
}
