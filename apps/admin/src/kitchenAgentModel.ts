import type { DraftEdit } from './ustaMailClient';
import type { MailDraft } from './ustaMailModel';
import type { AgentDraft, AgentMessage, Approval, DraftItemState, DraftOpenPrice, OrderCard } from './agentModel';
import type { Role, View } from './roleModel';
import { agentActions, parseAgentAction, MAX_AGENT_ACTIONS, type AgentAction } from './agentAnswer';
import { descriptionShort, parseAgentProposal, parseOpenPrices, proposalApprovalCard, type AgentProposal } from './sortimentAgentModel';
import { isGuideId, type GuideId } from './ustaGuides';
import { restoredReceipt, storedReceipt, type StoredReceipt } from './belegeAgentModel';
import { restoredHours, storedHours, type HoursAction, type StoredHours } from './hoursAgentModel';
import { restoredAlarmCard, restoredTimeCard, storedAlarmCard, storedTimeCard, type StaffHaccpAction, type StoredAlarmCard, type StoredTimeCard } from './staffHaccpAgentModel';
import { restoredChangeCard, storedChangeCard, type ChangeAction, type StoredChangeCard } from './changeAgentModel';
import { ONLINE_PAYMENT_OPEN } from './orderActions';

// Usta in the agent panel, kitchen first (docs/KUECHEN_AGENT.md): the pure part. The panel is live only when the admin
// Worker says so (/api/agent/kitchen/status: the platform's model switch, the restaurant's switch and the release of
// the person's role, all checked on the server), with the same chat and the same order reads in the panel of every
// page; "Sieht: …" (switching the current orders off) and its prompt chips only on the pages about orders. Otherwise everything stays as it was:
// "Agent · Noch nicht aktiv". Questions go to /api/agent/kitchen/chat; a proposal to accept an order becomes a
// confirmation card and runs only on the person's click, through accept_order_v1 with source ai under their own login.
// A new order appears in the chat by itself as a card (newOrderCard; owner's word 02.11.2026: "in seinem chat soll auch
// die neueste bestellung auftauchen"), read without any model call; "Annehmen" on it is the same click.

export const USTA = 'Usta';
// Pages with the "Sieht: …" switch and the kitchen agent's prompt chips: the ones about orders.
export const KITCHEN_AGENT_VIEWS: readonly View[] = ['overview', 'chef', 'orders'];
export const KITCHEN_AGENT_STATUS = 'Bereit';
export const KITCHEN_AGENT_FOOTER = 'Ohne Namen, Telefonnummern, Adressen und Notizen der Gäste · Annehmen erst nach deinem Klick';
export const KITCHEN_AGENT_PLACEHOLDER = 'Frag nach einer Bestellung, z. B. „Was ist mit Nr. 34646?“';
export const KITCHEN_AGENT_PROMPTS = ['Welche Bestellungen warten auf Annahme?', 'Wie läuft der Tag bisher?'];
export const KITCHEN_AGENT_EMPTY = 'Frag mich nach einer Bestellung oder nach dem Tag: Status, Zahlung, Beleg und Druck. Neue Bestellungen erscheinen hier von selbst; annehmen kannst du sie mit einem Klick.';
export const KITCHEN_AGENT_BUSY = 'Usta liest die Bestellungen …';

// What the panel gets from the session (useKitchenAgent.ts). Every page has its own chat (its area); active, agent,
// messages and busy are those of the page the person is on.
export type AgentSession = {
  active: boolean;
  // Who answers on this page: Usta for the orders (kitchen agent), Usta in Sortiment (products, owners and admins) or
  // Usta in Belege (receipts, owners and admins; on the page Belege, or where the orders' Usta is off), Usta in
  // Öffnungszeiten (on the page Einstellungen), Usta in Statistiken (on the page Statistiken, owners and admins), Usta in
  // Arbeitszeiten or HACCP (owners and admins; their questions from any page, docs/USTA_ARBEITSZEITEN_HACCP.md) or Usta in
  // Angebote, Treueprogramm or Liefergebiet (owners and admins; on its page or by words from others,
  // docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md).
  agent: 'orders' | 'sortiment' | 'belege' | 'hours' | 'stats' | 'staff' | 'haccp' | 'promotions' | 'loyalty' | 'delivery' | null;
  // What the paperclip attaches on this page: a menu (Usta in Sortiment) or a receipt (Usta in Belege); null: nothing.
  attachKind: 'menu' | 'receipt' | null;
  // Usta in Belege is live for the person: a question about receipts on any page goes to it.
  belege: boolean;
  views: readonly View[];
  messages: AgentMessage[];
  busy: boolean;
  // Usta in Sortiment is reading a menu file (S3): the longer wait has its own busy line.
  importing: boolean;
  send: (text: string, sharePage: boolean) => void;
  // The menu as a photo or PDF with the composer's text as a note (Usta in Sortiment only, S3).
  attach: (file: File, note: string) => void;
  // Several photos at once (Usta in Belege): the pages of one document, filed as one PDF.
  attachPages?: (files: File[]) => void;
  approve: (approvalId: string) => void;
  reject: (approvalId: string) => void;
  // The person's VAT choice (7 or 19) on a proposal card whose VAT is open (by the card's id).
  cardTax: (approvalId: string, rate: 7 | 19) => void;
  // The person's choice on the card of a category to delete: what happens to its products (move:<id> or archive).
  cardChoice: (approvalId: string, value: string) => void;
  // The person's choice on a card whose description seems to carry allergen information: without the marked part or not.
  cardDescription: (approvalId: string, useShort: boolean) => void;
  // "Annehmen" on the card of a new order (by the card's id).
  acceptOrder: (cardId: string) => void;
  // "Alle annehmen" / "Alle ablehnen" of the bar under several proposals (by the bar's id).
  acceptAll: (batchId: string) => void;
  rejectAll: (batchId: string) => void;
  // The draft of a menu (by the draft's id): accept or reject one section (its key) or all (null), one row (its card
  // id), and the person's VAT choice of a row whose VAT is open.
  draftDecide: (draftId: string, section: string | null, accept: boolean) => void;
  draftItem: (draftId: string, cardId: string, accept: boolean) => void;
  draftTax: (draftId: string, cardId: string, rate: 7 | 19) => void;
  draftDescription: (draftId: string, cardId: string, useShort: boolean) => void;
  // A step of a guided flow ticked off or opened again (by the card's id), stored per person (usta_guide_progress).
  guideStep?: (cardId: string, stepId: string, done: boolean) => void;
  // A receipt card (by the card's id): confirm, open or close the fields, change one, save them, tick off a duplicate.
  receipt?: (cardId: string, action: ReceiptAction) => void;
  // A card of Usta in Öffnungszeiten (by the card's id): "Bestätigen" or "Verwerfen".
  hours?: (cardId: string, action: HoursAction) => void;
  // A mail draft of Usta (by the card's id): "Senden" (the person's click, the only way it leaves), the person's changes
  // ("Bearbeiten"), "Verwerfen". Owners and admins with the area E-Mails on (docs/USTA_MAIL.md).
  mailSend?: (cardId: string) => void;
  mailSave?: (cardId: string, edit: DraftEdit) => Promise<boolean>;
  mailDiscard?: (cardId: string) => void;
  // "Antwort entwerfen" on a mail event (Usta app): Usta's reply draft as a card in this chat (label: the user line).
  mailReply?: (mailId: string, label: string) => void;
  // A card of Usta in Arbeitszeiten or HACCP (by the card's id): a field typed, "Bestätigen" or "Verwerfen".
  staffHaccp?: (cardId: string, action: StaffHaccpAction) => void;
  // A card of Usta in Angebote, Treueprogramm or Liefergebiet (by the card's id): "Bestätigen" or "Verwerfen".
  change?: (cardId: string, action: ChangeAction) => void;
  reset: () => void;
};

// confirm with send: "Freigeben und an Lexware senden". The letter card (docs/USTA_BELEGE.md "Briefe und Dokumente"):
// asLetter ("Ist ein Brief": Usta reads it as a letter), file ("Ablegen"), done ("Erledigt" / open again), the letter's
// fields (letterField, saved with save), the reply text (replyEdit, replyField, replySave), copy and PDF of the reply.
export type ReceiptAction = { type: 'confirm'; send?: boolean } | { type: 'edit' } | { type: 'cancel' } | { type: 'save' } | { type: 'duplicate'; on: boolean }
  | { type: 'field'; field: 'supplierName' | 'documentDate' | 'total' | 'vat' | 'category' | 'documentType'; value: string }
  | { type: 'asLetter' } | { type: 'file' } | { type: 'done'; done: boolean }
  | { type: 'letterField'; field: 'supplierName' | 'documentDate' | 'category' | 'deadline'; value: string }
  | { type: 'replyEdit' } | { type: 'replyField'; value: string } | { type: 'replySave' } | { type: 'replyCancel' } | { type: 'replyCopy' } | { type: 'replyPdf' };

// The line a mail draft card leaves in a stored chat (saveKitchenChat): what became of it and where it is.
export function mailDraftLine(d: Pick<MailDraft, 'status' | 'subject'>): string {
  const subject = d.subject.replace(/\s+/g, ' ').trim().slice(0, 120);
  return d.status === 'sent' ? `E-Mail „${subject}“ gesendet. Sie steht unter **E-Mails → Gesendet**.`
    : d.status === 'discarded' ? `E-Mail-Entwurf „${subject}“ verworfen.`
    : `E-Mail-Entwurf „${subject}“: senden oder bearbeiten unter **E-Mails → Entwürfe**.`;
}

export type KitchenProposal = {
  action: 'accept_order'; orderId: string; orderNumber: number; channel: string; orderType: string; paymentMethod: string; paymentStatus: string;
  totalCents: number; items: Array<{ name: string; quantity: number }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const int = (v: unknown) => Number.isSafeInteger(v) ? v as number : null;

export function parseStatus(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { active?: unknown }).active === true;
}

function parseProposal(p: any): KitchenProposal | null {
  if (!p || p.action !== 'accept_order' || typeof p.orderId !== 'string' || !UUID.test(p.orderId) || int(p.orderNumber) === null) return null;
  return {
    action: 'accept_order', orderId: p.orderId, orderNumber: p.orderNumber, channel: String(p.channel ?? ''), orderType: String(p.orderType ?? ''),
    paymentMethod: String(p.paymentMethod ?? ''), paymentStatus: String(p.paymentStatus ?? ''), totalCents: int(p.totalCents) ?? 0,
    items: (Array.isArray(p.items) ? p.items : []).filter((i: any) => typeof i?.name === 'string' && int(i?.quantity))
      .map((i: any) => ({ name: i.name, quantity: i.quantity })),
  };
}

// The Worker's answer: the text, the proposals to accept an order (cards) and the buttons under the answer (the
// allow-list of agentAnswer.ts, only those the person's role may use).
export function parseChat(data: unknown, role?: Role | null): { answer: string; proposals: KitchenProposal[]; actions: AgentAction[] } | null {
  const d = data as { answer?: unknown; proposals?: unknown; actions?: unknown } | null;
  if (!d || typeof d.answer !== 'string' || !d.answer.trim()) return null;
  return { answer: d.answer, proposals: (Array.isArray(d.proposals) ? d.proposals : []).map(parseProposal).filter((p): p is KitchenProposal => !!p),
    actions: agentActions(d.actions, role) };
}

const TYPE_LABELS: Record<string, string> = { pickup: 'Abholung', delivery: 'Lieferung' };
const CHANNEL_LABELS: Record<string, string> = { online: 'Online', counter: 'Theke', phone: 'Telefon', kiosk: 'Kiosk' };
const PAYMENT_LABELS: Record<string, string> = { cash: 'Barzahlung', card: 'Kartenzahlung (Theke)', stripe: 'Karte / Online', paypal: 'PayPal' };
const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

// The confirmation card of a proposal: what changes (Neu → Angenommen), the order in one line, what follows.
export function proposalApproval(p: KitchenProposal, id: string): Approval {
  const items = p.items.map(i => `${i.quantity}× ${i.name}`).join(', ');
  return {
    id, title: `Bestellung Nr. ${p.orderNumber} annehmen`, area: 'Bestellungen', risk: 'niedrig',
    rows: [{ label: 'Status', before: 'Neu', after: 'Angenommen' }],
    basis: [CHANNEL_LABELS[p.channel], TYPE_LABELS[p.orderType], PAYMENT_LABELS[p.paymentMethod], euro(p.totalCents), items].filter(Boolean).join(' · '),
    consequences: 'Wie „Annehmen“ in den Bestellungen, mit den dort eingestellten Benachrichtigungen. Ausgeführt wird erst mit deinem Klick, unter deinem Konto.',
    state: 'pending', rejectedNote: 'Nicht angenommen. Es wurde nichts geändert.',
  };
}

// The turns of the chat for the next question (as the person saw them; the Worker pseudonymises them again).
export type ChatTurn = { role: 'user' | 'assistant'; content: string };
export function chatHistory(messages: readonly AgentMessage[]): ChatTurn[] {
  return messages.flatMap((m): ChatTurn[] => m.kind === 'user' && !m.file ? [{ role: 'user', content: m.text }]
    : m.kind === 'agent' && !m.streaming ? [{ role: 'assistant', content: m.text }] : []).slice(-6);
}

export const approvalsOf = (messages: readonly AgentMessage[]) =>
  messages.flatMap(m => m.kind === 'approval' ? [m.approval] : []);

const STATUS_AFTER: Record<string, string> = {
  confirmed: 'bereits angenommen', in_preparation: 'schon in Zubereitung', ready: 'schon fertig', picked_up: 'schon abgeholt bzw. unterwegs',
  delivered: 'schon geliefert', cancelled: 'storniert',
};
// The note after a confirmed card: accepted, or nothing changed because someone was faster.
export function acceptNote(orderNumber: number, data: unknown): string {
  const d = data as { changed?: unknown; status?: unknown } | null;
  if (d?.changed === true) return `Nr. ${orderNumber} ist angenommen.`;
  return `Nr. ${orderNumber} ist ${STATUS_AFTER[String(d?.status)] ?? 'nicht mehr neu'}. Es wurde nichts geändert.`;
}

// accept_order_v1 refusals in the person's words (hints of migration 202611021401).
export function acceptError(error: { hint?: string; message?: string; code?: string } | null | undefined): string {
  if (error?.hint === 'agent_off') return 'Der Agent ist für diesen Betrieb nicht mehr eingeschaltet. Bitte nimm die Bestellung in den Bestellungen an.';
  if (error?.hint === 'role_not_released') return 'Der Agent ist für deine Rolle nicht freigegeben. Bitte nimm die Bestellung in den Bestellungen an.';
  if (error?.hint === 'order_not_found' || error?.code === 'P0002') return 'Diese Bestellung gibt es in diesem Betrieb nicht.';
  // Refused by the database (202611111001): a Stripe/PayPal order goes to the kitchen only once paid.
  if (error?.hint === 'online_payment_open') return ONLINE_PAYMENT_OPEN;
  if (error?.code === '42501') return 'Dazu fehlt dir die Berechtigung.';
  return 'Die Bestellung konnte nicht angenommen werden. Bitte versuche es erneut.';
}

export const timeLabel = (d: Date) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------------------------------------
// New orders in the chat: a card per new order, without a model call
// ---------------------------------------------------------------------------------------------
// The new orders come from the admin's alarm (useNewOrderAlerts: realtime plus its 3 s poll, actionable new orders
// only); their card is read through the agent's own read model (kitchen_agent_orders_v1 by number, under the person's
// login, with the agent's switch and role checked by the database), which has operational fields only. The card keeps
// only these (NewOrder): id and number, channel, type, time, items and counts ("Freie Position" for a free line), total,
// payment method and state; never a guest's name, phone, e-mail, address or note.
export type NewOrder = {
  orderId: string; orderNumber: number; channel: string; orderType: string; createdAt: string; paymentMethod: string; paymentStatus: string;
  totalCents: number; items: Array<{ name: string; quantity: number }>;
};
// The orders the alarm reports as new (id and number), and whether its list has loaded once.
export type IncomingOrders = { loaded: boolean; orders: ReadonlyArray<{ id: string; order_number: number }> };

export const KITCHEN_TIME_ZONE = 'Europe/Berlin';
// At most this many orders per read (kitchen_agent_orders_v1 takes at most 10 numbers).
export const NEW_ORDER_BATCH = 10;
// A failed read is tried again after this long.
export const NEW_ORDER_RETRY_MS = 30000;

const CHANNELS = ['online', 'counter', 'phone', 'kiosk'];
const TYPES = ['pickup', 'delivery'];
const METHODS = ['cash', 'card', 'stripe', 'paypal'];
const PAYMENT_STATES = ['pending', 'authorized', 'paid', 'failed', 'refunded'];
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;
const PAYMENT_STATE_LABELS: Record<string, string> = { pending: 'offen', authorized: 'autorisiert', paid: 'bezahlt', failed: 'fehlgeschlagen', refunded: 'erstattet' };
const at = (iso: string) => new Date(iso.replace(/(\.\d{3})\d+/, '$1'));

// One order on the card's allow-list; anything else is dropped. Null when it is unusable.
export function parseNewOrder(raw: any): NewOrder | null {
  const createdAt = typeof raw?.createdAt === 'string' && ISO_TIME.test(raw.createdAt) && !Number.isNaN(at(raw.createdAt).getTime()) ? raw.createdAt : null;
  if (!raw || typeof raw.orderId !== 'string' || !UUID.test(raw.orderId) || int(raw.orderNumber) === null || !createdAt
    || !CHANNELS.includes(raw.channel) || !TYPES.includes(raw.orderType)) return null;
  return {
    orderId: raw.orderId, orderNumber: raw.orderNumber, channel: raw.channel, orderType: raw.orderType, createdAt,
    paymentMethod: METHODS.includes(raw.paymentMethod) ? raw.paymentMethod : 'unknown',
    paymentStatus: PAYMENT_STATES.includes(raw.paymentStatus) ? raw.paymentStatus : 'unknown',
    totalCents: int(raw.totalCents) ?? 0,
    items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 50)
      .filter((i: any) => typeof i?.name === 'string' && i.name.trim() && (int(i?.quantity) ?? 0) > 0)
      .map((i: any) => ({ name: i.name.replace(/\s+/g, ' ').trim().slice(0, 80), quantity: i.quantity })),
  };
}

// The rows of kitchen_agent_orders_v1 that are still new, as cards' orders (the read's id is the order id).
export function newOrdersFromRead(data: unknown): NewOrder[] {
  const rows = data && typeof data === 'object' && Array.isArray((data as { orders?: unknown }).orders) ? (data as { orders: any[] }).orders : [];
  return rows.filter(r => r?.status === 'new').map(r => parseNewOrder({ ...r, orderId: r?.id })).filter((o): o is NewOrder => !!o)
    .sort((a, b) => at(a.createdAt).getTime() - at(b.createdAt).getTime());
}

// Which new orders to read for a card: not announced yet, not tried in the last NEW_ORDER_RETRY_MS, oldest first, at
// most NEW_ORDER_BATCH.
export function ordersToAnnounce(incoming: IncomingOrders['orders'], announced: ReadonlySet<string>, tried: ReadonlyMap<string, number>, now: number) {
  return incoming.filter(o => !announced.has(o.id) && !(now - (tried.get(o.id) ?? -Infinity) < NEW_ORDER_RETRY_MS)).slice(0, NEW_ORDER_BATCH);
}

const zoned = new Intl.DateTimeFormat('de-DE', { timeZone: KITCHEN_TIME_ZONE, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// The restaurant's time (Berlin): "14:05 Uhr" today, else "01.11., 14:05 Uhr".
export function berlinTime(iso: string, now = new Date()): string {
  const part = (d: Date) => Object.fromEntries(zoned.formatToParts(d).map(x => [x.type, x.value]));
  const t = part(at(iso)), n = part(now);
  return `${t.day === n.day && t.month === n.month ? '' : `${t.day}.${t.month}., `}${t.hour}:${t.minute} Uhr`;
}

// The card of a new order: "Nr. 512 · Abholung", "Online · 14:05 Uhr", "2× Köfte Teller", "24,00 €", "Barzahlung · offen".
export function newOrderCard(o: NewOrder, state: OrderCard['state'] = 'pending', now = new Date()): OrderCard {
  return {
    orderId: o.orderId, orderNumber: o.orderNumber, state,
    title: `Nr. ${o.orderNumber} · ${TYPE_LABELS[o.orderType] ?? 'Bestellung'}`,
    meta: [CHANNEL_LABELS[o.channel], berlinTime(o.createdAt, now)].filter(Boolean).join(' · '),
    items: o.items.map(i => `${i.quantity}× ${i.name}`),
    total: euro(o.totalCents),
    payment: [PAYMENT_LABELS[o.paymentMethod] ?? 'Zahlung', PAYMENT_STATE_LABELS[o.paymentStatus]].filter(Boolean).join(' · '),
  };
}

// The note on a card whose order is no longer new: accepted elsewhere, or (after "Annehmen") someone was faster.
export function goneNote(orderNumber: number, status?: unknown): string {
  return `Nr. ${orderNumber} ist ${STATUS_AFTER[String(status)] ?? 'nicht mehr neu'}. Es wurde nichts geändert.`;
}
export const GONE_ELSEWHERE = 'Jemand hat sie schon angenommen oder sie ist nicht mehr neu.';

// ---------------------------------------------------------------------------------------------
// The chat across pages and reloads: sessionStorage of this browser tab, per signed-in person and restaurant
// ---------------------------------------------------------------------------------------------
// Owner report 02.11.2026: "der Chat funktioniert, wird aber gelöscht, wenn ich auf einen anderen Reiter gehe". The chat
// is kept in this tab's sessionStorage (gone when the tab closes), keyed by person, restaurant and area; signing out and
// switching the restaurant remove it (clearKitchenChats). Owner's word of 02.11.2026: "jeder chat soll in seinem bereich
// gespeichert werden": every page (area: Übersicht, Bestellungen, Sortiment, …) has its own chat; a new order's card goes
// into the chats of Bestellungen and Übersicht. Kept is only what the panel shows: questions, answers, the
// cards with the proposal behind them and the cards of new orders (order id and number, channel, type, time, payment,
// total, item names; never a name, phone number, e-mail, address or note of a guest). Nothing of it is sent to or
// stored on a server.
export const KITCHEN_CHAT_PREFIX = 'koefteman-usta-chat:';
export const KITCHEN_CHAT_MAX_MESSAGES = 60;
// A menu pasted as text in Sortiment is up to 8,000 characters (packages/agents/src/sortiment.ts), plus the hints under an answer.
const MAX_TEXT = 12000;
// The menu text a draft came from (AgentDraft.source), at most a question's length.
const MAX_SOURCE = 8000;
const ID = /^[A-Za-z0-9_-]{1,80}$/;

// The chat of one area (a page of the admin, chatArea) of a person in a restaurant.
export const kitchenChatKey = (userId: string, tenantId: string, area: string = 'orders') => `${KITCHEN_CHAT_PREFIX}${userId}:${tenantId}:${area}`;
// Before chats were kept per area: one chat per person and restaurant (removed on load).
export const legacyChatKey = (userId: string, tenantId: string) => `${KITCHEN_CHAT_PREFIX}${userId}:${tenantId}`;
export const CHAT_AREA = /^[a-z_]{1,40}$/;
// Each page is its own area.
export const chatArea = (view: View): string => view;
// The areas a new order's card goes to.
export const NEW_ORDER_AREAS: readonly string[] = ['orders', 'overview', 'chef'];

type StoredItem =
  | { kind: 'user' | 'agent'; id: string; text: string; file?: true; actions?: AgentAction[]; costBasis?: 'gross' | 'net'; menu?: string }
  | { kind: 'approval'; id: string; proposal: KitchenProposal; state: 'pending' | 'approved' | 'rejected'; decidedBy?: string; decidedAt?: string }
  | { kind: 'order'; id: string; order: NewOrder; state: OrderCard['state']; decidedBy?: string; decidedAt?: string; note?: string }
  | { kind: 'proposal'; id: string; proposal: AgentProposal; state: 'pending' | 'approved' | 'rejected'; decidedBy?: string; decidedAt?: string;
      rejectedLabel?: string; note?: string; shortDescription?: true }
  | { kind: 'batch'; id: string; title: string; cardIds: string[] }
  | { kind: 'guide'; id: string; guide: GuideId }
  | StoredReceipt
  | StoredHours
  | StoredTimeCard
  | StoredAlarmCard
  | StoredChangeCard
  | { kind: 'draft'; id: string; batchId: string; title: string; questions: string[];
      items: Array<{ id: string; proposal: AgentProposal } & DraftItemState>; open?: DraftOpenPrice[]; source?: string };
// proposals: the open cards' proposals (can still be confirmed); cards: every card's proposal; orders: every new-order
// card's order; agentProposals: every Sortiment proposal card's stored proposal.
export type KitchenChat = { messages: AgentMessage[]; proposals: Map<string, KitchenProposal>; cards: Map<string, KitchenProposal>; orders: Map<string, NewOrder>;
  agentProposals: Map<string, AgentProposal> };

type ChatStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
export function chatStorage(): ChatStorage | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

// Writes the chat (the last KITCHEN_CHAT_MAX_MESSAGES messages; cards: the proposal of every card by its id); an empty
// chat removes the entry. Quota or a blocked storage only cost the persistence, never the chat.
export function saveKitchenChat(storage: ChatStorage | null, key: string, messages: readonly AgentMessage[], cards: ReadonlyMap<string, KitchenProposal>,
  orders: ReadonlyMap<string, NewOrder> = new Map(), agentProposals: ReadonlyMap<string, AgentProposal> = new Map()) {
  if (!storage) return;
  const items = messages.slice(-KITCHEN_CHAT_MAX_MESSAGES).flatMap((m): StoredItem[] => {
    if (m.kind === 'user') return [{ kind: 'user', id: m.id, text: m.text, ...(m.file ? { file: true as const } : {}) }];
    if (m.kind === 'agent' && m.streaming) return [];
    if (m.kind === 'agent') return [{ kind: 'agent', id: m.id, text: m.text, ...(m.actions?.length ? { actions: m.actions } : {}),
      ...(m.costBasis ? { costBasis: m.costBasis } : {}), ...(m.menu ? { menu: m.menu } : {}) }];
    if (m.kind === 'batch') return [{ kind: 'batch', id: m.id, title: m.batch.title, cardIds: m.batch.cardIds }];
    // The guide by its id only: its steps are code, the done steps are the person's (usta_guide_progress).
    if (m.kind === 'guide') return [{ kind: 'guide', id: m.id, guide: m.guide }];
    // A receipt by its document's id only: the fields are read again when the chat comes back (useKitchenAgent.ts).
    if (m.kind === 'receipt') return [storedReceipt(m.id, m.receipt)];
    // An opening-hours card with its proposal and state (no person, no customer).
    if (m.kind === 'hours') return [storedHours(m.id, m.hours)];
    // A mail draft as one line only (no addresses, no text in the browser's storage); the draft itself stays on E-Mails.
    if (m.kind === 'mailDraft') return [{ kind: 'agent', id: m.id, text: mailDraftLine(m.draft) }];
    // A card of Arbeitszeiten or HACCP with its proposal and state (the initials are typed again).
    if (m.kind === 'timeFix') return [storedTimeCard(m.id, m.time)];
    if (m.kind === 'alarmAction') return [storedAlarmCard(m.id, m.alarm)];
    // A card of Angebote, Treueprogramm or Liefergebiet with its proposal and state.
    if (m.kind === 'change') return [storedChangeCard(m.id, m.change)];
    if (m.kind === 'draft') {
      const { batchId, title, questions, cardIds, items, proposals, open, source } = m.draft;
      return [{ kind: 'draft', id: m.id, batchId, title, questions,
        items: cardIds.flatMap(id => proposals[id] ? [{ id, proposal: proposals[id], ...(items[id] ?? { state: 'pending' as const }) }] : []),
        ...(open?.length ? { open } : {}), ...(source ? { source } : {}) }];
    }
    if (m.kind === 'approval' && agentProposals.has(m.id)) {
      const { state = 'pending', decidedBy, decidedAt, rejectedLabel, rejectedNote, approvedNote, descriptionChoice } = m.approval;
      const note = state === 'approved' ? approvedNote : state === 'rejected' ? rejectedNote : undefined;
      return [{ kind: 'proposal', id: m.id, proposal: agentProposals.get(m.id)!, state, ...(decidedBy ? { decidedBy } : {}), ...(decidedAt ? { decidedAt } : {}),
        ...(rejectedLabel ? { rejectedLabel } : {}), ...(note ? { note } : {}), ...(descriptionChoice?.useShort ? { shortDescription: true as const } : {}) }];
    }
    if (m.kind === 'order') {
      const order = orders.get(m.id);
      if (!order) return [];
      const { state, decidedBy, decidedAt, note } = m.order;
      return [{ kind: 'order', id: m.id, order, state, ...(decidedBy ? { decidedBy } : {}), ...(decidedAt ? { decidedAt } : {}), ...(note ? { note } : {}) }];
    }
    const proposal = m.kind === 'approval' ? cards.get(m.id) : undefined;
    if (m.kind !== 'approval' || !proposal) return [];
    const { state = 'pending', decidedBy, decidedAt } = m.approval;
    return [{ kind: 'approval', id: m.id, proposal, state, ...(decidedBy ? { decidedBy } : {}), ...(decidedAt ? { decidedAt } : {}) }];
  });
  try {
    if (items.length) storage.setItem(key, JSON.stringify({ v: 1, items }));
    else storage.removeItem(key);
  } catch {
    // persistence is a convenience
  }
}

// Reads the chat back, strictly: anything that does not look exactly like a saved chat is dropped. Cards are rebuilt
// from their proposal; only open cards can still be confirmed.
export function loadKitchenChat(storage: ChatStorage | null, key: string): KitchenChat {
  const empty: KitchenChat = { messages: [], proposals: new Map(), cards: new Map(), orders: new Map(), agentProposals: new Map() };
  let raw: string | null = null;
  try { raw = storage?.getItem(key) ?? null; } catch { return empty; }
  if (!raw) return empty;
  let data: any;
  try { data = JSON.parse(raw); } catch { return empty; }
  if (!data || data.v !== 1 || !Array.isArray(data.items)) return empty;
  const chat: KitchenChat = { messages: [], proposals: new Map(), cards: new Map(), orders: new Map(), agentProposals: new Map() };
  for (const item of data.items.slice(-KITCHEN_CHAT_MAX_MESSAGES)) {
    if (!item || typeof item.id !== 'string' || !ID.test(item.id) || chat.messages.some(m => m.id === item.id)) continue;
    if ((item.kind === 'user' || item.kind === 'agent') && typeof item.text === 'string' && item.text.trim() && item.text.length <= MAX_TEXT) {
      const actions = item.kind === 'agent' && Array.isArray(item.actions)
        ? item.actions.slice(0, MAX_AGENT_ACTIONS).map(parseAgentAction).filter((a: AgentAction | null): a is AgentAction => !!a) : [];
      // Usta in Sortiment: gross or net of the EKs, and the menu it asked about (sortimentAgentModel.ts).
      const costBasis = item.kind === 'agent' && (item.costBasis === 'gross' || item.costBasis === 'net') ? { costBasis: item.costBasis as 'gross' | 'net' } : {};
      const menu = item.kind === 'agent' && typeof item.menu === 'string' && item.menu.trim() && item.menu.length <= MAX_SOURCE ? { menu: item.menu as string } : {};
      chat.messages.push(item.kind === 'agent' ? { kind: 'agent', id: item.id, text: item.text, ...(actions.length ? { actions } : {}), ...costBasis, ...menu }
        : { kind: 'user', id: item.id, text: item.text, ...(item.file === true ? { file: true as const } : {}) });
    } else if (item.kind === 'approval' && ['pending', 'approved', 'rejected'].includes(item.state)) {
      const proposal = parseProposal(item.proposal);
      if (!proposal) continue;
      const approval = proposalApproval(proposal, item.id);
      approval.state = item.state;
      if (typeof item.decidedBy === 'string' && item.decidedBy.length <= 40) approval.decidedBy = item.decidedBy;
      if (typeof item.decidedAt === 'string' && item.decidedAt.length <= 40) approval.decidedAt = item.decidedAt;
      chat.messages.push({ kind: 'approval', id: item.id, approval });
      chat.cards.set(item.id, proposal);
      if (item.state === 'pending') chat.proposals.set(item.id, proposal);
    } else if (item.kind === 'order' && ['pending', 'accepted', 'gone'].includes(item.state)) {
      const order = parseNewOrder(item.order);
      if (!order) continue;
      const card = newOrderCard(order, item.state);
      if (typeof item.decidedBy === 'string' && item.decidedBy.length <= 40) card.decidedBy = item.decidedBy;
      if (typeof item.decidedAt === 'string' && item.decidedAt.length <= 40) card.decidedAt = item.decidedAt;
      if (typeof item.note === 'string' && item.note.length <= 200) card.note = item.note;
      chat.messages.push({ kind: 'order', id: item.id, order: card });
      chat.orders.set(item.id, order);
    } else if (item.kind === 'proposal' && ['pending', 'approved', 'rejected'].includes(item.state)) {
      const proposal = parseAgentProposal(item.proposal);
      if (!proposal) continue;
      const approval = proposalApprovalCard(proposal, item.id, undefined, item.shortDescription === true);
      approval.state = item.state;
      if (typeof item.decidedBy === 'string' && item.decidedBy.length <= 40) approval.decidedBy = item.decidedBy;
      if (typeof item.decidedAt === 'string' && item.decidedAt.length <= 40) approval.decidedAt = item.decidedAt;
      if (typeof item.rejectedLabel === 'string' && item.rejectedLabel.length <= 40) approval.rejectedLabel = item.rejectedLabel;
      if (typeof item.note === 'string' && item.note.length <= 200) {
        if (item.state === 'approved') approval.approvedNote = item.note; else if (item.state === 'rejected') approval.rejectedNote = item.note;
      }
      chat.messages.push({ kind: 'approval', id: item.id, approval });
      chat.agentProposals.set(item.id, proposal);
    } else if (item.kind === 'batch' && typeof item.title === 'string' && item.title.length <= 80 && Array.isArray(item.cardIds)
      && item.cardIds.length <= 40 && item.cardIds.every((c: unknown) => typeof c === 'string' && ID.test(c))) {
      chat.messages.push({ kind: 'batch', id: item.id, batch: { title: item.title, cardIds: item.cardIds } });
    } else if (item.kind === 'guide' && isGuideId(item.guide)) {
      chat.messages.push({ kind: 'guide', id: item.id, guide: item.guide, done: [] });
    } else if (item.kind === 'receipt') {
      const receipt = restoredReceipt(item);
      if (receipt) chat.messages.push({ kind: 'receipt', id: item.id, receipt });
    } else if (item.kind === 'hours') {
      const hours = restoredHours(item);
      if (hours) chat.messages.push({ kind: 'hours', id: item.id, hours });
    } else if (item.kind === 'timeFix') {
      const time = restoredTimeCard(item);
      if (time) chat.messages.push({ kind: 'timeFix', id: item.id, time });
    } else if (item.kind === 'alarmAction') {
      const alarm = restoredAlarmCard(item);
      if (alarm) chat.messages.push({ kind: 'alarmAction', id: item.id, alarm });
    } else if (item.kind === 'change') {
      const change = restoredChangeCard(item);
      if (change) chat.messages.push({ kind: 'change', id: item.id, change });
    } else if (item.kind === 'draft' && typeof item.batchId === 'string' && UUID.test(item.batchId) && typeof item.title === 'string' && item.title.length <= 80
      && Array.isArray(item.questions) && item.questions.length <= 12 && item.questions.every((q: unknown) => typeof q === 'string' && q.length <= 240)
      && Array.isArray(item.items) && item.items.length <= 250) {
      const open = parseOpenPrices(item.open);
      const draft: AgentDraft = { batchId: item.batchId, title: item.title, questions: item.questions, cardIds: [], items: {}, proposals: {},
        ...(open.length ? { open } : {}),
        ...(typeof item.source === 'string' && item.source.trim() && item.source.length <= MAX_SOURCE ? { source: item.source } : {}) };
      for (const d of item.items) {
        const proposal = parseAgentProposal(d?.proposal);
        if (!proposal || typeof d.id !== 'string' || !ID.test(d.id) || !['pending', 'approved', 'rejected'].includes(d.state) || draft.items[d.id]) continue;
        draft.cardIds.push(d.id);
        draft.items[d.id] = { state: d.state,
          ...(typeof d.label === 'string' && d.label.length <= 40 ? { label: d.label } : {}),
          ...(typeof d.note === 'string' && d.note.length <= 200 ? { note: d.note } : {}),
          ...(d.taxRate === 7 || d.taxRate === 19 ? { taxRate: d.taxRate } : {}),
          ...(d.shortDescription === true && descriptionShort(proposal) ? { shortDescription: true as const } : {}) };
        draft.proposals[d.id] = proposal;
        chat.agentProposals.set(d.id, proposal);
      }
      if (draft.cardIds.length) chat.messages.push({ kind: 'draft', id: item.id, draft });
    }
  }
  return chat;
}

// Removes the saved chats of this tab: on signing out and switching the restaurant (all), and on loading one person's
// chat (every other person's, keep = that person's key prefix).
export function clearKitchenChats(storage: ChatStorage | null = chatStorage(), keepPrefix?: string) {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(KITCHEN_CHAT_PREFIX) && !(keepPrefix && k.startsWith(keepPrefix))) keys.push(k);
    }
    for (const k of keys) storage.removeItem(k);
  } catch {
    // nothing to clear
  }
}
