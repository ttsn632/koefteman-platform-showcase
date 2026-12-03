import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { agentAvailable, type AgentMessage, type OrderCard as OrderCardState } from './agentModel';
import {
  acceptError, acceptNote, chatArea, chatHistory, chatStorage, CHAT_AREA, clearKitchenChats, GONE_ELSEWHERE, goneNote, KITCHEN_AGENT_VIEWS,
  KITCHEN_CHAT_PREFIX, kitchenChatKey, legacyChatKey, loadKitchenChat, NEW_ORDER_AREAS, NEW_ORDER_BATCH, newOrderCard, newOrdersFromRead,
  ordersToAnnounce, parseChat, parseStatus, proposalApproval, saveKitchenChat, timeLabel,
  type AgentSession, type IncomingOrders, type KitchenProposal, type NewOrder, type ReceiptAction,
} from './kitchenAgentModel';
import {
  BELEGE_QUESTIONS_OFF, confirmBlocked, isReceiptQuestion, parseBelegeStatus, parseReceiptUpload, RECEIPT_FILE_MAX_BYTES, RECEIPT_FILE_TOO_LARGE, RECEIPT_POLL_MS,
  RECEIPT_POLL_TRIES, receiptCardFrom, receiptChanges, receiptFileMessage, receiptFormFrom, type BelegeStatus, type ReceiptCard,
  canSendReceipt, fileBlocked, isLetterCard, letterChanges, letterDue, letterFormFrom, letterTypeOf, receiptPagesMessage, RECEIPT_PAGES_MAX,
  RECEIPT_PAGES_MIXED, RECEIPT_PAGES_TOO_MANY,
} from './belegeAgentModel';
import { documentErrorMessage } from './documentsModel';
import {
  HOURS_CHANGED, HOURS_QUESTIONS_OFF, hoursConfirmCall, hoursConfirmed, hoursError, isHoursQuestion, parseHoursChat, parseHoursStatus, pauseChanged,
  type HoursAction, type HoursCard, type HoursStatus,
} from './hoursAgentModel';
import { isStatsQuestion, parseStatsStatus, STATS_QUESTIONS_OFF, type StatsStatus } from './statsAgentModel';
import {
  alarmCardOf, alarmConfirmArgs, alarmError, alarmProblem, HACCP_QUESTIONS_OFF, isHaccpQuestion, isStaffQuestion, OTHER_AREA, parseAreaStatus,
  editAlarmAction, editTimeReason, parseStaffHaccpChat, STAFF_QUESTIONS_OFF, timeCardOf, timeConfirmCalls, timeError, timeProblem,
  type AlarmCard, type AreaStatus, type StaffHaccpAction, type TimeCard,
} from './staffHaccpAgentModel';
import {
  CHANGE_AGENT_TEXTS, CHANGE_AREAS, CHANGE_PAGES, changeAreaOfQuestion, changeCardOf, changeConfirmCall, isChangeSettingsQuestion, isOrdersQuestion, NO_CHANGE_STATUS, parseChangeChat, parseChangeStatus,
  USTA_CHANGED, type ChangeAction, type ChangeArea, type ChangeCard, type ChangeStatus,
} from './changeAgentModel';
import { changeError } from './changeAgentErrors';
import {
  acceptOrder as proposalOrder, batchTitle, CATALOG_CHANGED, draftAcceptPlan, draftNextSteps, draftSections, draftTitle, MENU_FILE_MAX_BYTES, MENU_FILE_TOO_LARGE, menuFileMessage,
  sortimentCostBasis, sortimentPinned,
  parseSortimentChat, proposalApprovalCard, proposalError, proposalOutcome, SORTIMENT_AGENT_VIEWS, type AgentProposal, type DraftItemState, type ProposalOutcome,
  categoryChoiceArg, ownCard, type CategoryChoice, allergenChoiceArg, isAllergenChoice, type AllergenChoice, descriptionShort,
  costChangeOf, costChangeProposals, costChangeIntro, COST_CHANGE_GONE, COST_PROPOSALS_CHECK, MAX_COST_PROPOSALS,
} from './sortimentAgentModel';
import { PagesTooLargeError, photosPdf, preparePhoto } from './documentImage';
import { afterOrderAccepted } from './orderActions';
import { isManager, isReadOnlyRole, type Role, type View } from './roleModel';
import { canAcceptKind, OWNER_ONLY_NOTE } from './ustaAreas';
import { CREDENTIAL_PLACEHOLDER, credentialIn, guideChip, isGuideId, type GuideId } from './ustaGuides';
import { DRAFT_READY, MAIL_DEMO_MODE, openReplyDraft, parseDraft, refusalText, staysInMailChat, type MailDraft } from './ustaMailModel';
import { composeMail, discardMailDraft, loadMailOverview, saveMailDraft, sendMailDraft, type DraftEdit } from './ustaMailClient';

// Usta's chats for the signed-in person (docs/KUECHEN_AGENT.md, docs/USTA_SORTIMENT.md). Asks the admin Worker whether
// Usta is live (every gate is checked on the server): for the orders (every page with a panel) and, for owners and
// admins, in Sortiment (the page Sortiment). Every page has its own chat ("jeder chat soll in seinem bereich gespeichert
// werden", owner 02.11.2026): it survives page changes and reloads in this browser tab (sessionStorage per person,
// restaurant and area, kitchenAgentModel.ts); switching the restaurant or signing out clears all of them. Nothing is
// stored on a server but the proposals themselves (agent_proposals).
// A confirmed proposal runs here, under the person's own session, never through the Worker or the service role:
// accept_order_v1 with source ai for an order, accept_agent_proposal_v1 for a Sortiment proposal (the same table writes
// and triggers as the manual editor, audited with source ai); reject_agent_proposal_v1 for "Ablehnen" there. A draft of
// a whole menu (S2) is one table message: "Annehmen" per category or "Alle annehmen" run the same accept for each of
// its open rows in order (categories first), rows whose VAT is open wait for the person's choice of 7 or 19 %.
// S3: the menu as a photo or PDF (attach) goes to /api/agent/sortiment/import as multipart, a large photo scaled down
// first like a Beleg (documentImage.ts); the answer is the same draft. The file is kept nowhere: not in the chat (only
// its name), not on a server.
// New orders (incoming: the admin's alarm, useNewOrderAlerts) appear by themselves as a card in the chats of
// Bestellungen and Übersicht, read through kitchen_agent_orders_v1 by number under the person's login (no model call,
// nothing sent to a model); each order once. "Annehmen" on a card is accept_order_v1 with source ai; a card whose order
// the alarm no longer reports as new (accepted elsewhere) shrinks to "Nicht mehr neu". A read-only role in the orders
// (cashier, service: the central role matrix, ustaAreas.ts) gets answers but no cards to accept.
// A changed purchase price (migration 202611032401): the database files a price proposal by the formula; the chat of
// Sortiment reads the open ones (agent_proposals, owners and admins by RLS) when Usta there is live and after the
// product form saved (COST_PROPOSALS_CHECK), and shows each new one as a card, also when the chat was closed at the
// change. A card whose proposal is no longer open (a newer EK replaced it, decided elsewhere) closes. No model call.
// Deleting is accepted only by the owner: an admin sees the card with "Annehmen" off and may reject it.
// A question to set up a critical thing (payment providers, legal texts) is answered with a guided flow (Geführter
// Ablauf): its steps with links into the admin; the person ticks them off (usta_guide_progress_v1 /
// set_usta_guide_step_v1, per person). Nothing in it connects an account or sets a key.
// Usta in Belege (docs/USTA_BELEGE.md; owners and admins, when /api/agent/belege/status says so): the paperclip outside
// Sortiment attaches a receipt (a photo scaled down like in Belege, documentImage.ts) to /api/agent/belege/upload, which
// files it as Belege does; the card shows what the receipt AI read (read again every few seconds while it reads, and when
// the chat comes back: only the document's id is kept). "Bestätigen" is approve_accounting_document_v1 without sending,
// "Korrigieren" update_accounting_document_v1, both with source ai under the person's own login. A question about
// receipts (isReceiptQuestion; every question on the page Belege) goes to /api/agent/belege/chat.
// Usta in Öffnungszeiten and Statistiken (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md; when /api/agent/hours/status and
// /api/agent/stats/status say so): on the page Einstellungen Usta answers about the opening hours, on the page
// Statistiken about the statistics; elsewhere (not in Sortiment or on the page Belege) a question about either goes there (isHoursQuestion, isStatsQuestion). A
// change of the hours comes back as a card (hoursAgentModel.ts); "Bestätigen" runs set_opening_hours_v1,
// add_closed_day_v1 or set_order_acceptance_v1 here, under the person's own login with source ai; "Verwerfen" nothing.
// Usta in Arbeitszeiten and HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md; owners and admins, when /api/agent/staff/status and
// /api/agent/haccp/status say so): their boards have no panel, so a question about the team's hours or the temperatures
// (isStaffQuestion, isHaccpQuestion; a follow-up stays there) goes there from every other page but Sortiment and Belege,
// and either answers on its own where no other Usta is live. A change comes back as a card (staffHaccpAgentModel.ts);
// "Bestätigen" runs correct_staff_time_v1 (each entry of a shift in turn) or close_haccp_sensor_alarm_v1 here, under the
// person's own login with source ai; "Verwerfen" nothing.
// Usta in Angebote, Treueprogramm and Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md; owners and admins, when
// /api/agent/{promotions,loyalty,delivery}/status say so): on the pages Aktionen & Coupons and Treueprogramm it answers
// every question; from other pages (not Sortiment or Belege) a question with words of the area goes there
// (changeAreaOfQuestion; a follow-up stays), and it answers on its own where no other Usta is live. A change comes back
// as a card (changeAgentModel.ts); "Bestätigen" runs the card's usta_* call here under the person's own login (the
// database checks the area, the role and the "Vorher" again), then the area's page reloads (USTA_CHANGED).
async function bearer(db: any): Promise<string | null> {
  const { data } = await db.auth.getSession();
  return data?.session?.access_token ?? null;
}
async function userIdOf(db: any): Promise<string | null> {
  const { data } = await db.auth.getSession();
  const id = data?.session?.user?.id;
  return typeof id === 'string' && id ? id : null;
}

async function post(db: any, path: string, body: Record<string, unknown>): Promise<{ ok: boolean; data: any }> {
  const token = await bearer(db);
  if (!token) return { ok: false, data: null };
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { ok: res.ok, data: await res.json().catch(() => null) };
}

// A question to Usta with the answer streamed (the Worker's ustaAnswer: NDJSON, one event per line): onText gets the
// answer's text so far as it arrives (checked and restored on the server; '' when the server withdraws it), the result
// is the final event's JSON and whether it is an answer, exactly what post returns without streaming. An answer that
// comes as plain JSON (a gate, a guided flow, a refusal before the model) is read as post reads it.
async function postStreamed(db: any, path: string, body: Record<string, unknown>, onText: (text: string) => void): Promise<{ ok: boolean; data: any }> {
  const token = await bearer(db);
  if (!token) return { ok: false, data: null };
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, stream: true }) });
  if (!res.body || !(res.headers.get('content-type') ?? '').includes('application/x-ndjson')) return { ok: res.ok, data: await res.json().catch(() => null) };
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  let final: { ok: boolean; data: any } | null = null;
  const handle = (line: string) => {
    if (!line.trim()) return;
    let event: any;
    try { event = JSON.parse(line); } catch { return; }
    if (event?.type === 'delta' && typeof event.text === 'string') { text += event.text; onText(text); }
    else if (event?.type === 'reset') { text = ''; onText(''); }
    else if (event?.type === 'done' || event?.type === 'error') final = { ok: event.type === 'done', data: event.data ?? null };
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) { handle(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
  }
  handle(buffer);
  return final ?? { ok: false, data: null };
}

// Unique across reloads too: a restored chat keeps its ids.
let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++sequence}`;
type Chats = Readonly<Record<string, AgentMessage[]>>;

// masked: the Vorführ-Modus (docs/VORFUEHRMODUS.md). When it switches on (also when it first loads as on), every saved and
// shown chat is removed: an earlier answer may name a customer in the clear, and the next answers come masked from the
// Worker. Switching it off keeps the chats.
export function useKitchenAgent(db: any, tenantId: string | null, role: Role | null, incoming?: IncomingOrders, view: View = 'orders', masked = false): AgentSession {
  const area = chatArea(view);
  const lastAsked = useRef<Record<string, AgentSession['agent']>>({});
  const withAgent = agentAvailable(view);
  const [kitchenActive, setKitchenActive] = useState(false);
  // Usta in the orders only answers (no cards to accept) for a read-only role.
  const [kitchenReadOnly, setKitchenReadOnly] = useState(false);
  // The person's done steps per guided flow, read once a guide is in a chat (null: not read yet).
  const [guideProgress, setGuideProgress] = useState<Partial<Record<GuideId, string[]>> | null>(null);
  const [sortimentActive, setSortimentActive] = useState(false);
  const [belege, setBelege] = useState<BelegeStatus>({ active: false, questions: false, reading: false, sending: false });
  const belegeRef = useRef(belege);
  belegeRef.current = belege;
  const [hoursStatus, setHoursStatus] = useState<HoursStatus>(parseHoursStatus(null));
  const [statsStatus, setStatsStatus] = useState<StatsStatus>(parseStatsStatus(null));
  const [staffStatus, setStaffStatus] = useState<AreaStatus>(parseAreaStatus(null));
  const [haccpStatus, setHaccpStatus] = useState<AreaStatus>(parseAreaStatus(null));
  const [change, setChange] = useState<Record<ChangeArea, ChangeStatus>>(NO_CHANGE_STATUS);
  const [mailActive, setMailActive] = useState(false);
  // Receipt cards whose reading is followed right now (by card id).
  const following = useRef(new Set<string>());
  const [chats, setChats] = useState<Chats>({});
  const [busyAreas, setBusyAreas] = useState<ReadonlySet<string>>(new Set());
  // Areas reading a menu file (a longer wait, its own busy line).
  const [importAreas, setImportAreas] = useState<ReadonlySet<string>>(new Set());
  // The saved chats are read (or there are none to read): only then new orders are announced, so a reload repeats none.
  const [restored, setRestored] = useState(false);
  // Open order-acceptance cards (can still be confirmed) and every such card's proposal (to keep decided cards).
  const proposals = useRef(new Map<string, KitchenProposal>());
  const cardProposals = useRef(new Map<string, KitchenProposal>());
  // Every Sortiment proposal card's stored proposal, by card id.
  const agentProposals = useRef(new Map<string, AgentProposal>());
  // The order behind each new-order card; the orders announced (also after "Neuer Chat"); reads tried.
  const orderCards = useRef(new Map<string, NewOrder>());
  const announced = useRef(new Set<string>());
  const tried = useRef(new Map<string, number>());
  const generation = useRef(0);
  // The sessionStorage key prefix of this person and restaurant (+ area), once the saved chats are loaded.
  const storeBase = useRef<string | null>(null);
  const latest = useRef(chats);
  latest.current = chats;
  const busyRef = useRef(busyAreas);
  busyRef.current = busyAreas;

  useEffect(() => {
    setKitchenActive(false); setKitchenReadOnly(false); setGuideProgress(null); setSortimentActive(false); setBelege({ active: false, questions: false, reading: false, sending: false }); setHoursStatus(parseHoursStatus(null)); setStatsStatus(parseStatsStatus(null)); setStaffStatus(parseAreaStatus(null)); setHaccpStatus(parseAreaStatus(null)); setChange(NO_CHANGE_STATUS); setMailActive(false); setChats({}); setBusyAreas(new Set()); setImportAreas(new Set()); setRestored(false);
    proposals.current = new Map(); cardProposals.current = new Map(); agentProposals.current = new Map(); storeBase.current = null;
    orderCards.current = new Map(); announced.current = new Set(); tried.current = new Map(); generation.current++;
    // A seller (read only) has no Usta: the Worker refuses the role, so the panel does not even ask.
    if (!tenantId || !role || isReadOnlyRole(role)) return;
    let live = true;
    userIdOf(db).then(userId => {
      if (!live) return;
      if (!userId) { setRestored(true); return; }
      const storage = chatStorage();
      clearKitchenChats(storage, masked ? undefined : `${KITCHEN_CHAT_PREFIX}${userId}:`);
      try { storage?.removeItem(legacyChatKey(userId, tenantId)); } catch { /* nothing to remove */ }
      const base = kitchenChatKey(userId, tenantId, '');
      const loaded: Record<string, AgentMessage[]> = {};
      const keys: string[] = [];
      try { for (let i = 0; storage && i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(base)) keys.push(k); } } catch { /* no storage */ }
      for (const key of keys) {
        const savedArea = key.slice(base.length);
        if (!CHAT_AREA.test(savedArea)) continue;
        const saved = loadKitchenChat(storage, key);
        for (const [id, p] of saved.proposals) proposals.current.set(id, p);
        for (const [id, p] of saved.cards) cardProposals.current.set(id, p);
        for (const [id, p] of saved.agentProposals) agentProposals.current.set(id, p);
        for (const [id, o] of saved.orders) { orderCards.current.set(id, o); announced.current.add(o.orderId); }
        if (saved.messages.length) loaded[savedArea] = saved.messages;
      }
      storeBase.current = base;
      setChats(c => {
        const next: Record<string, AgentMessage[]> = { ...loaded };
        for (const [a, m] of Object.entries(c)) next[a] = [...(next[a] ?? []), ...m.filter(x => !(next[a] ?? []).some(s => s.id === x.id))];
        return next;
      });
      setRestored(true);
    }).catch(() => { if (live) setRestored(true); });
    post(db, '/api/agent/kitchen/status', { tenantId, source: 'ai' })
      .then(r => { if (live) { setKitchenActive(r.ok && parseStatus(r.data)); setKitchenReadOnly(r.data?.access === 'read'); } })
      .catch(() => { if (live) setKitchenActive(false); });
    if (isManager(role)) post(db, '/api/agent/sortiment/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setSortimentActive(r.ok && parseStatus(r.data)); })
      .catch(() => { if (live) setSortimentActive(false); });
    if (isManager(role)) post(db, '/api/agent/belege/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setBelege(r.ok ? parseBelegeStatus(r.data) : parseBelegeStatus(null)); })
      .catch(() => { if (live) setBelege(parseBelegeStatus(null)); });
    post(db, '/api/agent/hours/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setHoursStatus(parseHoursStatus(r.ok ? r.data : null)); })
      .catch(() => { if (live) setHoursStatus(parseHoursStatus(null)); });
    if (isManager(role)) post(db, '/api/agent/stats/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setStatsStatus(parseStatsStatus(r.ok ? r.data : null)); })
      .catch(() => { if (live) setStatsStatus(parseStatsStatus(null)); });
    if (isManager(role)) post(db, '/api/usta/mail/status', { tenantId })
      .then(r => { if (live) setMailActive(r.ok && r.data?.active === true); })
      .catch(() => { if (live) setMailActive(false); });
    if (isManager(role)) post(db, '/api/agent/staff/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setStaffStatus(parseAreaStatus(r.ok ? r.data : null)); })
      .catch(() => { if (live) setStaffStatus(parseAreaStatus(null)); });
    if (isManager(role)) post(db, '/api/agent/haccp/status', { tenantId, source: 'ai' })
      .then(r => { if (live) setHaccpStatus(parseAreaStatus(r.ok ? r.data : null)); })
      .catch(() => { if (live) setHaccpStatus(parseAreaStatus(null)); });
    if (isManager(role)) for (const changeArea of CHANGE_AREAS) post(db, `/api/agent/${changeArea}/status`, { tenantId, source: 'ai' })
      .then(r => { if (live) setChange(c => ({ ...c, [changeArea]: parseChangeStatus(r.ok ? r.data : null) })); })
      .catch(() => { if (live) setChange(c => ({ ...c, [changeArea]: parseChangeStatus(null) })); });
    return () => { live = false; };
  }, [db, tenantId, role]);

  const wasMasked = useRef(masked);
  const maskEpoch = useRef(0);
  useEffect(() => {
    if (masked && !wasMasked.current) {
      maskEpoch.current++;
      clearKitchenChats(chatStorage());
      proposals.current = new Map(); cardProposals.current = new Map(); agentProposals.current = new Map(); orderCards.current = new Map();
      setChats({});
    }
    wasMasked.current = masked;
  }, [masked]);

  useEffect(() => {
    const base = storeBase.current;
    if (!base) return;
    for (const [a, m] of Object.entries(chats)) saveKitchenChat(chatStorage(), `${base}${a}`, m, cardProposals.current, orderCards.current, agentProposals.current);
  }, [chats]);

  // Who answers in an area: Usta in Sortiment on its page when live for the person, Usta in Öffnungszeiten on the page
  // Einstellungen and Usta in Statistiken on the page Statistiken, Usta in Angebote or Treueprogramm on its page, Usta in
  // Belege on the page Belege (or wherever Usta for the orders is off), else Usta for the orders; where none of those is
  // live, Öffnungszeiten, Statistiken, Arbeitszeiten, HACCP, then Angebote, Treueprogramm or Liefergebiet.
  const agentOf = useCallback((a: string): AgentSession['agent'] => {
    const page = CHANGE_PAGES[a];
    return sortimentActive && (SORTIMENT_AGENT_VIEWS as readonly string[]).includes(a) ? 'sortiment'
      : hoursStatus.active && a === 'settings' ? 'hours'
      : statsStatus.active && a === 'statistics' ? 'stats'
      : page && change[page].active ? page
      : belege.active && (a === 'documents' || !kitchenActive) ? 'belege' : kitchenActive ? 'orders'
      : hoursStatus.active ? 'hours' : statsStatus.active ? 'stats' : staffStatus.active ? 'staff' : haccpStatus.active ? 'haccp'
      : CHANGE_AREAS.find(c => change[c].active) ?? null;
  }, [kitchenActive, sortimentActive, belege.active, hoursStatus.active, statsStatus.active, staffStatus.active, haccpStatus.active, change]);

  const update = useCallback((a: string, fn: (m: AgentMessage[]) => AgentMessage[]) => setChats(c => ({ ...c, [a]: fn(c[a] ?? []) })), []);
  const say = useCallback((a: string, text: string) => update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text }]), [update]);
  const setBusy = useCallback((a: string, on: boolean) => {
    const next = new Set(busyRef.current);
    if (on) next.add(a); else next.delete(a);
    busyRef.current = next;
    setBusyAreas(next);
  }, []);
  const areaOf = (id: string) => Object.entries(latest.current).find(([, m]) => m.some(x => x.id === id))?.[0] ?? null;

  // The open EK proposals (see the head of this file): new ones as cards in the chat of Sortiment, gone ones closed.
  const loadCostProposals = useCallback(() => {
    if (!tenantId || !sortimentActive || !restored) return;
    const gen = generation.current;
    let read: PromiseLike<{ data: unknown; error: unknown }>;
    try {
      read = db.from('agent_proposals').select('id, kind, batch_id, payload, before').eq('tenant_id', tenantId).eq('status', 'proposed')
        .eq('kind', 'product.update').not('payload->costChange', 'is', null).gt('expires_at', new Date().toISOString())
        .order('created_at').limit(MAX_COST_PROPOSALS);
    } catch { return; }
    Promise.resolve(read)
      .then(({ data, error }: { data: unknown; error: unknown }) => {
        if (gen !== generation.current || error) return;
        const open = costChangeProposals(data);
        const openIds = new Set(open.map(p => `p-${p.id}`));
        const fresh = open.filter(p => !agentProposals.current.has(`p-${p.id}`));
        const a = SORTIMENT_AGENT_VIEWS[0];
        // Closed only on a complete read (fewer rows than the limit), so a card beyond the limit stays open.
        const complete = Array.isArray(data) && data.length < MAX_COST_PROPOSALS;
        const isGone = (x: AgentMessage) => complete && x.kind === 'approval' && x.approval.state === 'pending' && !openIds.has(x.id)
          && !!agentProposals.current.get(x.id) && !!costChangeOf(agentProposals.current.get(x.id)!);
        const gone = (latest.current[a] ?? []).some(isGone);
        if (!fresh.length && !gone) return;
        const cards: AgentMessage[] = fresh.map(p => {
          const id = `p-${p.id}`;
          agentProposals.current.set(id, p);
          return { kind: 'approval', id, approval: proposalApprovalCard(p, id) };
        });
        const bar: AgentMessage[] = cards.length > 1
          ? [{ kind: 'batch', id: `batch-cost-${fresh[0].id}`, batch: { title: batchTitle(cards.length), cardIds: cards.map(c => c.id) } }] : [];
        update(a, m => [...m.map(x => isGone(x) && x.kind === 'approval'
          ? { ...x, approval: { ...x.approval, state: 'rejected' as const, rejectedLabel: COST_CHANGE_GONE.label, rejectedNote: COST_CHANGE_GONE.note } } : x),
          ...(cards.length ? [{ kind: 'agent' as const, id: nextId('agent'), text: costChangeIntro(cards.length) }, ...cards, ...bar] : [])]);
      })
      .catch(() => {});
  }, [db, tenantId, sortimentActive, restored, update]);
  useEffect(() => {
    loadCostProposals();
    const check = () => loadCostProposals();
    window.addEventListener(COST_PROPOSALS_CHECK, check);
    return () => window.removeEventListener(COST_PROPOSALS_CHECK, check);
  }, [loadCostProposals]);

  // New orders from the alarm: a card in the chats of Bestellungen and Übersicht for each one not announced yet; a card
  // whose order is no longer new shrinks.
  const incomingOrders = incoming?.loaded ? incoming.orders : null;
  useEffect(() => {
    if (!kitchenActive || kitchenReadOnly || !restored || !tenantId || !incomingOrders) return;
    const current = new Set(incomingOrders.map(o => o.id));
    const gone = (m: AgentMessage[]) => m.map(x => x.kind === 'order' && x.order.state === 'pending' && !current.has(x.order.orderId)
      ? { ...x, order: { ...x.order, state: 'gone' as const, note: GONE_ELSEWHERE } } : x);
    setChats(c => Object.values(c).some(m => m.some(x => x.kind === 'order' && x.order.state === 'pending' && !current.has(x.order.orderId)))
      ? Object.fromEntries(Object.entries(c).map(([a, m]) => [a, gone(m)])) : c);
    const now = Date.now();
    const wanted = ordersToAnnounce(incomingOrders, announced.current, tried.current, now);
    if (!wanted.length) return;
    for (const o of wanted) tried.current.set(o.id, now);
    const asked = new Set(wanted.map(o => o.id));
    const gen = generation.current;
    Promise.resolve(db.rpc('kitchen_agent_orders_v1', { p_tenant_id: tenantId, p_order_numbers: wanted.map(o => o.order_number), p_limit: NEW_ORDER_BATCH }))
      .then(({ data, error }: { data: unknown; error: unknown }) => {
        if (gen !== generation.current || error) return;
        // Read once: an order the read leaves out (no longer new, not visible to the role) is not asked for again.
        for (const id of asked) announced.current.add(id);
        const fresh = newOrdersFromRead(data).filter(o => asked.has(o.orderId));
        if (!fresh.length) return;
        setChats(c => {
          const next = { ...c };
          for (const a of NEW_ORDER_AREAS) {
            const cards: AgentMessage[] = fresh.map(o => {
              const id = nextId(`order-${o.orderNumber}`);
              orderCards.current.set(id, o);
              return { kind: 'order', id, order: newOrderCard(o) };
            });
            next[a] = [...(next[a] ?? []), ...cards];
          }
          return next;
        });
      })
      .catch(() => {});
  }, [db, tenantId, kitchenActive, kitchenReadOnly, restored, incomingOrders]);

  // The done steps of the guided flows, read once the first guide is in a chat (under the person's own login).
  const hasGuide = Object.values(chats).some(m => m.some(x => x.kind === 'guide'));
  useEffect(() => {
    if (!hasGuide || guideProgress !== null || !tenantId) return;
    const gen = generation.current;
    Promise.resolve(db.rpc('usta_guide_progress_v1', { p_tenant_id: tenantId }))
      .then(({ data, error }: { data: any; error: unknown }) => {
        if (gen !== generation.current) return;
        const guides = !error && data?.guides && typeof data.guides === 'object' ? data.guides : {};
        setGuideProgress(Object.fromEntries(Object.entries(guides).filter(([id, steps]) => isGuideId(id) && Array.isArray(steps))
          .map(([id, steps]) => [id, (steps as unknown[]).filter((x): x is string => typeof x === 'string')])));
      })
      .catch(() => { if (gen === generation.current) setGuideProgress({}); });
  }, [db, tenantId, hasGuide, guideProgress]);

  // A guided flow under an answer (the Worker names it; the steps are code).
  const addGuide = useCallback((a: string, data: any) => {
    if (!isGuideId(data?.guide)) return;
    const guide = data.guide as GuideId;
    update(a, m => [...m, { kind: 'guide', id: nextId(`guide-${guide}`), guide, done: [] }]);
  }, [update]);

  // A guide offered under a model answer: the chip "Anleitung: …" (sent as the question, it brings the guide).
  const guideReplies = (data: any): { replies?: string[] } => isGuideId(data?.guideOffer) ? { replies: [guideChip(data.guideOffer)] } : {};

  const unreachable = 'Usta ist gerade nicht erreichbar. Bitte versuche es erneut.';
  // The answer of Usta in Sortiment (a question, a menu as text or as a file): a draft as one table, proposals as cards
  // (with the bar under several; the category changes of a draft too), or the refusal's message. source: the question
  // asked; a draft keeps it (or the Word file's text the Worker hands back) for later questions (sortimentPinned).
  const showSortimentAnswer = useCallback((a: string, ok: boolean, data: any, source?: string) => {
    const answer = ok ? parseSortimentChat(data) : null;
    if (!answer) { say(a, typeof data?.error === 'string' ? data.error : unreachable); return; }
    const rows = answer.draft ? answer.proposals.filter(p => !ownCard(p)) : [];
    const draft: AgentMessage[] = [];
    if (rows.length) {
      const cardIds = rows.map(p => { const id = `p-${p.id}`; agentProposals.current.set(id, p); return id; });
      const batchId = rows[0].batchId;
      const menu = answer.menuText ?? source;
      draft.push({ kind: 'draft', id: `draft-${batchId}`, draft: { batchId, title: draftTitle(cardIds.length, rows), questions: answer.questions, cardIds, items: {},
        proposals: Object.fromEntries(cardIds.map((id, i) => [id, rows[i]])), ...(answer.open.length ? { open: answer.open } : {}), ...(menu ? { source: menu } : {}) } });
    }
    const cards: AgentMessage[] = answer.proposals.filter(p => !rows.includes(p)).map(p => {
      const id = `p-${p.id}`;
      agentProposals.current.set(id, p);
      return { kind: 'approval', id, approval: proposalApprovalCard(p, id) };
    });
    const bar: AgentMessage[] = cards.length > 1
      ? [{ kind: 'batch', id: `batch-${answer.proposals[0].batchId}`, batch: { title: batchTitle(cards.length), cardIds: cards.map(c => c.id) } }] : [];
    const replies = [...answer.replies, ...(guideReplies(data).replies ?? [])];
    // Gross or net of the EKs as the answer knew it, and the menu Usta asked that about (sent along with later questions).
    const menu = answer.costBasisAsked && !rows.length ? answer.menuText ?? source : undefined;
    update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...(replies.length ? { replies } : {}),
      ...(answer.costBasis ? { costBasis: answer.costBasis } : {}), ...(menu ? { menu } : {}) }, ...draft, ...cards, ...bar]);
    addGuide(a, data);
  }, [update, say, addGuide]);

  const send = useCallback((text: string, sharePage: boolean) => {
    const question = text.trim();
    const a = area;
    // A question about receipts where Usta answers about the orders goes to Usta in Belege.
    const own = agentOf(a);
    const orderContext = lastAsked.current[a] === 'orders' && (latest.current[a] ?? []).length > 0;
    // A question about the statistics or the opening hours goes to Usta there, one about the temperatures or the team's
    // hours to Usta in HACCP or Arbeitszeiten, one about the settings of offers, the loyalty programme or the delivery area
    // to Usta there (changeAreaOfQuestion; none of them from Sortiment or the page Belege); a follow-up to Arbeitszeiten,
    // HACCP, Angebote, Treueprogramm or Liefergebiet without words of another area stays with it.
    const routed = own === 'sortiment' || own === null || a === 'documents' ? null : changeAreaOfQuestion(question);
    const followUp = lastAsked.current[a];
    const stays = (followUp === 'staff' || followUp === 'haccp') && (latest.current[a] ?? []).length > 0 && !OTHER_AREA.test(question)
      && (followUp === 'staff' ? staffStatus.active : haccpStatus.active);
    const staysChange = (CHANGE_AREAS as readonly string[]).includes(followUp ?? '') && change[followUp as ChangeArea].active && (latest.current[a] ?? []).length > 0
      && !isReceiptQuestion(question, false) && !isOrdersQuestion(question);
    // An explicit setting of Angebote, Treueprogramm or Liefergebiet comes first ("Mindestbestellwert" is Liefergebiet,
    // not the average order value of Statistiken); their other words come after Statistiken and Öffnungszeiten.
    const toChange = !!routed && routed !== own && change[routed].active;
    // A mail request (or the answer to Usta's own mail question) stays in this chat while the area E-Mails is on, before
    // any other area's words ("Ruhetag", "Umsatz", "Liefergebiet" in a mail): the mail path is in the orders chat
    // (docs/USTA_MAIL.md). With the area off nothing changes.
    const agent = own === 'sortiment' || own === null || a === 'documents' || (mailActive && staysInMailChat(question, latest.current[a] ?? [])) ? own
      : CHANGE_PAGES[a] === own ? (toChange ? routed : own)
      : toChange && isChangeSettingsQuestion(question) ? routed
      : own !== 'stats' && statsStatus.active && isStatsQuestion(question) ? 'stats'
      : own !== 'hours' && hoursStatus.active && isHoursQuestion(routed === 'promotions' ? question.replace(/pausier\w*/gi, '') : question) ? 'hours'
      : toChange ? routed
      : own !== 'haccp' && haccpStatus.active && isHaccpQuestion(question) ? 'haccp'
      : own !== 'staff' && staffStatus.active && isStaffQuestion(question) ? 'staff'
      : stays ? followUp
      : staysChange && !routed ? followUp
      : own === 'orders' && belege.active && isReceiptQuestion(question, orderContext) ? 'belege' : own;
    // A page without the agent (the boards, the Personalbogen pages) has no chat: nothing is sent from it, so its page
    // is never shared with Usta.
    if (!tenantId || !question || !agent || !withAgent || busyRef.current.has(a)) return;
    lastAsked.current[a] = agent;
    const history = chatHistory(latest.current[a] ?? []);
    // Usta in Sortiment: the menu of an earlier draft goes along once it has left the history.
    const pinned = agent === 'sortiment' ? sortimentPinned(latest.current[a] ?? [], history) : undefined;
    const costBasis = agent === 'sortiment' ? sortimentCostBasis(latest.current[a] ?? []) : undefined;
    const credential = credentialIn(question);
    update(a, m => [...m, { kind: 'user', id: nextId('user'), text: credential ? CREDENTIAL_PLACEHOLDER : question }]);
    if (agent === 'belege' && !belege.questions) { say(a, BELEGE_QUESTIONS_OFF); return; }
    if (agent === 'hours' && !hoursStatus.questions) { say(a, HOURS_QUESTIONS_OFF); return; }
    if (agent === 'stats' && !statsStatus.questions) { say(a, STATS_QUESTIONS_OFF); return; }
    if (agent === 'staff' && !staffStatus.questions) { say(a, STAFF_QUESTIONS_OFF); return; }
    if (agent === 'haccp' && !haccpStatus.questions) { say(a, HACCP_QUESTIONS_OFF); return; }
    if ((agent === 'promotions' || agent === 'loyalty' || agent === 'delivery') && !change[agent].questions) { say(a, CHANGE_AGENT_TEXTS[agent].off); return; }
    setBusy(a, true);
    const epoch = maskEpoch.current;
    // The answer streams in (postStreamed): its text so far stands as one message, replaced by the finished answer.
    // An answer requested before masking turned on is dropped, its preview included.
    const streamId = nextId('stream');
    const preview = (text: string) => { if (epoch === maskEpoch.current) update(a, m => {
      const rest = m.filter(x => x.id !== streamId);
      const shown = text.trimStart();
      return shown ? [...rest, { kind: 'agent', id: streamId, text: shown, streaming: true }] : rest;
    }); };
    const withoutPreview = () => update(a, m => m.some(x => x.id === streamId) ? m.filter(x => x.id !== streamId) : m);
    // A message with a credential is never kept in the chat, so never as the menu of a draft either.
    const plainAnswer = ({ ok, data }: { ok: boolean; data: any }) => {
      withoutPreview();
      const answer = ok ? parseChat(data, role) : null;
      if (!answer) { say(a, typeof data?.error === 'string' ? data.error : unreachable); return; }
      update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...guideReplies(data) }]);
      addGuide(a, data);
    };
    // Usta in Öffnungszeiten: the answer and, for a role that proposes, the cards of its changes.
    const hoursAnswer = ({ ok, data }: { ok: boolean; data: any }) => {
      withoutPreview();
      if (epoch !== maskEpoch.current) return;
      const answer = ok ? parseHoursChat(data) : null;
      if (!answer) { if (ok && typeof data?.guide === 'string') plainAnswer({ ok, data }); else say(a, typeof data?.error === 'string' ? data.error : unreachable); return; }
      const cards: AgentMessage[] = answer.proposals.map(p => ({ kind: 'hours', id: nextId('hours'), hours: { proposal: p, state: 'pending' } }));
      update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...guideReplies(data) }, ...cards]);
      addGuide(a, data);
    };
    // Usta in Arbeitszeiten or HACCP: the answer and, for a role that proposes, the cards of its changes.
    const staffHaccpAnswer = ({ ok, data }: { ok: boolean; data: any }) => {
      withoutPreview();
      if (epoch !== maskEpoch.current) return;
      const answer = ok ? parseStaffHaccpChat(data) : null;
      if (!answer) { if (ok && typeof data?.guide === 'string') plainAnswer({ ok, data }); else say(a, typeof data?.error === 'string' ? data.error : unreachable); return; }
      const cards: AgentMessage[] = [
        ...answer.time.map(p => ({ kind: 'timeFix' as const, id: nextId('time'), time: timeCardOf(p) })),
        ...answer.alarms.map(p => ({ kind: 'alarmAction' as const, id: nextId('alarm'), alarm: alarmCardOf(p) })),
      ];
      update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...guideReplies(data) }, ...cards]);
      addGuide(a, data);
    };
    // Usta in Angebote, Treueprogramm or Liefergebiet: the answer and, for a role that proposes, the cards of its changes.
    const changeAnswer = ({ ok, data }: { ok: boolean; data: any }) => {
      withoutPreview();
      if (epoch !== maskEpoch.current) return;
      const answer = ok ? parseChangeChat(data) : null;
      if (!answer) { if (ok && typeof data?.guide === 'string') plainAnswer({ ok, data }); else say(a, typeof data?.error === 'string' ? data.error : unreachable); return; }
      const cards: AgentMessage[] = answer.proposals.map(p => ({ kind: 'change' as const, id: nextId('change'), change: changeCardOf(p, role) }));
      update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...guideReplies(data) }, ...cards]);
      addGuide(a, data);
    };
    const request = agent === 'belege' || agent === 'stats'
      ? postStreamed(db, `/api/agent/${agent}/chat`, { tenantId, source: 'ai', question, history }, preview).then(plainAnswer)
      : agent === 'hours'
      ? postStreamed(db, '/api/agent/hours/chat', { tenantId, source: 'ai', question, history }, preview).then(hoursAnswer)
      : agent === 'staff' || agent === 'haccp'
      ? postStreamed(db, `/api/agent/${agent}/chat`, { tenantId, source: 'ai', question, history }, preview).then(staffHaccpAnswer)
      : agent === 'promotions' || agent === 'loyalty' || agent === 'delivery'
      ? postStreamed(db, `/api/agent/${agent}/chat`, { tenantId, source: 'ai', question, history }, preview).then(changeAnswer)
      : agent === 'sortiment'
      ? postStreamed(db, '/api/agent/sortiment/chat', { tenantId, source: 'ai', question, history, ...(pinned ? { pinned } : {}), ...(costBasis ? { costBasis } : {}) }, preview)
        .then(({ ok, data }) => { withoutPreview(); if (epoch === maskEpoch.current) showSortimentAnswer(a, ok, data, credential ? undefined : question); })
      : postStreamed(db, '/api/agent/kitchen/chat', { tenantId, source: 'ai', question, history, pageContext: sharePage }, preview).then(({ ok, data }) => {
        withoutPreview();
        if (epoch !== maskEpoch.current) return;
        const answer = ok ? parseChat(data, role) : null;
        if (!answer) { say(a, typeof data?.error === 'string' ? data.error : 'Der Agent ist gerade nicht erreichbar. Bitte versuche es erneut.'); return; }
        const cards: AgentMessage[] = answer.proposals.map(p => {
          const id = nextId(`accept-${p.orderNumber}`);
          proposals.current.set(id, p);
          cardProposals.current.set(id, p);
          return { kind: 'approval', id, approval: proposalApproval(p, id) };
        });
        // A mail Usta drafted (docs/USTA_MAIL.md): its card under the answer; it leaves only with the person's "Senden".
        const mail = parseDraft(data?.mailDraft);
        const mailCards: AgentMessage[] = mail ? [{ kind: 'mailDraft', id: nextId('mail'), draft: mail }] : [];
        update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: answer.answer, ...(answer.actions.length ? { actions: answer.actions } : {}), ...guideReplies(data) }, ...cards, ...mailCards]);
        addGuide(a, data);
      });
    request.catch(() => { withoutPreview(); say(a, agent === 'sortiment' ? unreachable : 'Der Agent ist gerade nicht erreichbar. Bitte versuche es erneut.'); })
      .finally(() => setBusy(a, false));
  }, [db, tenantId, role, area, withAgent, agentOf, belege, hoursStatus, statsStatus, staffStatus, haccpStatus, change, mailActive, update, say, setBusy, showSortimentAnswer, addGuide]);

  // A card of Usta in Öffnungszeiten: "Bestätigen" runs its one RPC under the person's own login with source ai (the
  // database checks the role and the area again and audits it); a change made meanwhile is never overwritten (stale).
  // "Verwerfen" changes nothing.
  const setHours = useCallback((a: string, id: string, fn: (c: HoursCard) => HoursCard) =>
    update(a, m => m.map(x => x.kind === 'hours' && x.id === id ? { ...x, hours: fn(x.hours) } : x)), [update]);
  const hours = useCallback((id: string, action: HoursAction) => {
    const a = areaOf(id);
    const message = a ? (latest.current[a] ?? []).find(x => x.id === id) : undefined;
    if (!a || !tenantId || !message || message.kind !== 'hours' || message.hours.state !== 'pending' || busyRef.current.has(a)) return;
    if (action === 'reject') { setHours(a, id, c => ({ ...c, state: 'rejected', error: undefined })); return; }
    const proposal = message.hours.proposal;
    setBusy(a, true);
    void (async () => {
      try {
        if (proposal.kind === 'hours.pause') {
          const { data, error } = await db.rpc('get_order_acceptance_status_v1', { p_tenant_id: tenantId, p_at: new Date().toISOString() });
          if (error) { setHours(a, id, c => ({ ...c, error: hoursError(error).message })); return; }
          if (pauseChanged(proposal, data)) { setHours(a, id, c => ({ ...c, state: 'stale', error: undefined })); return; }
        }
        const call = hoursConfirmCall(tenantId, proposal);
        const { data, error } = await db.rpc(call.fn, call.args);
        if (error) {
          const refused = hoursError(error);
          setHours(a, id, c => refused.stale ? { ...c, state: 'stale', error: undefined } : { ...c, error: refused.message });
          return;
        }
        setHours(a, id, c => ({ ...c, state: 'confirmed', decidedAt: timeLabel(new Date()), note: hoursConfirmed(proposal, data), error: undefined }));
        try { window.dispatchEvent(new window.Event(HOURS_CHANGED)); } catch { /* no window */ }
      } catch {
        setHours(a, id, c => ({ ...c, error: hoursError(null).message }));
      } finally {
        setBusy(a, false);
      }
    })();
  }, [db, tenantId, setHours, setBusy]);

  // A card of Usta in Arbeitszeiten or HACCP: a field typed on it, "Verwerfen" (nothing changes) or "Bestätigen": the
  // existing audited RPC under the person's own login with source ai (the database checks the area, the role and every
  // value again). A shift is its entries in turn: after a failure the card keeps how many were saved and goes on from
  // there. An entry corrected or an alarm closed meanwhile is never overwritten (stale).
  const setCard = useCallback((a: string, id: string, fn: (m: AgentMessage) => AgentMessage) => update(a, m => m.map(x => x.id === id ? fn(x) : x)), [update]);
  const staffHaccp = useCallback((id: string, action: StaffHaccpAction) => {
    const a = areaOf(id);
    const message = a ? (latest.current[a] ?? []).find(x => x.id === id) : undefined;
    if (!a || !tenantId || !message || (message.kind !== 'timeFix' && message.kind !== 'alarmAction')) return;
    const card = message.kind === 'timeFix' ? message.time : message.alarm;
    if (card.state !== 'pending' || busyRef.current.has(a)) return;
    const time = (fn: (c: TimeCard) => TimeCard) => setCard(a, id, x => x.kind === 'timeFix' ? { ...x, time: fn(x.time) } : x);
    const alarm = (fn: (c: AlarmCard) => AlarmCard) => setCard(a, id, x => x.kind === 'alarmAction' ? { ...x, alarm: fn(x.alarm) } : x);
    if (action.type === 'edit') {
      if (message.kind === 'timeFix' && action.field === 'reason') time(c => editTimeReason(c, action.value));
      if (message.kind === 'alarmAction' && action.field === 'action') alarm(c => editAlarmAction(c, action.value));
      if (message.kind === 'alarmAction' && action.field === 'initials') alarm(c => ({ ...c, initials: action.value.slice(0, 40), error: undefined }));
      return;
    }
    if (action.type === 'reject') {
      if (message.kind === 'timeFix') time(c => ({ ...c, state: 'rejected', error: undefined })); else alarm(c => ({ ...c, state: 'rejected', error: undefined }));
      return;
    }
    if (message.kind === 'timeFix') {
      const problem = timeProblem(message.time);
      if (problem) { time(c => ({ ...c, error: problem })); return; }
    } else {
      const problem = alarmProblem(message.alarm);
      if (problem) { alarm(c => ({ ...c, error: problem })); return; }
    }
    setBusy(a, true);
    void (async () => {
      try {
        if (message.kind === 'alarmAction') {
          const { error } = await db.rpc('close_haccp_sensor_alarm_v1', alarmConfirmArgs(tenantId, message.alarm));
          if (error) { const refused = alarmError(error); alarm(c => refused.stale ? { ...c, state: 'stale', error: undefined } : { ...c, error: refused.message }); return; }
          alarm(c => ({ ...c, state: 'confirmed', decidedAt: timeLabel(new Date()), error: undefined }));
          return;
        }
        let saved = message.time.saved ?? 0;
        for (const args of timeConfirmCalls(tenantId, message.time)) {
          const { error } = await db.rpc('correct_staff_time_v1', args);
          if (error) {
            const refused = timeError(error);
            time(c => refused.stale && !saved ? { ...c, state: 'stale', error: undefined } : { ...c, ...(saved ? { saved } : {}), error: refused.message || timeError(null).message });
            return;
          }
          saved++;
        }
        time(c => ({ ...c, state: 'confirmed', saved: undefined, decidedAt: timeLabel(new Date()), error: undefined }));
      } catch {
        if (message.kind === 'timeFix') time(c => ({ ...c, error: timeError(null).message })); else alarm(c => ({ ...c, error: alarmError(null).message }));
      } finally {
        setBusy(a, false);
      }
    })();
  }, [db, tenantId, setCard, setBusy]);

  // A card of Usta in Angebote, Treueprogramm or Liefergebiet: "Verwerfen" (nothing changes) or "Bestätigen": the card's
  // usta_* call under the person's own login (the database checks the area, the role, owner-only deletes and that the
  // "Vorher" is still stored). Something changed meanwhile is never overwritten (stale). After a save the area's page
  // reloads.
  const changeCard = useCallback((id: string, action: ChangeAction) => {
    const a = areaOf(id);
    const message = a ? (latest.current[a] ?? []).find(x => x.id === id) : undefined;
    if (!a || !tenantId || !message || message.kind !== 'change' || message.change.state !== 'pending' || busyRef.current.has(a)) return;
    const set = (fn: (c: ChangeCard) => ChangeCard) => update(a, m => m.map(x => x.id === id && x.kind === 'change' ? { ...x, change: fn(x.change) } : x));
    if (action.type === 'reject') { set(c => ({ ...c, state: 'rejected', error: undefined })); return; }
    const card = message.change;
    if (card.locked) return;
    setBusy(a, true);
    void (async () => {
      try {
        const { fn, args } = changeConfirmCall(tenantId, card);
        const { error } = await db.rpc(fn, args);
        if (error) { const refused = changeError(card, error); set(c => refused.stale ? { ...c, state: 'stale', error: undefined } : { ...c, error: refused.message }); return; }
        set(c => ({ ...c, state: 'confirmed', decidedAt: timeLabel(new Date()), error: undefined }));
        try { window.dispatchEvent(new window.CustomEvent(USTA_CHANGED, { detail: { area: card.proposal.area } })); } catch { /* no window */ }
      } catch {
        set(c => ({ ...c, error: changeError(c, null).message }));
      } finally {
        setBusy(a, false);
      }
    })();
  }, [db, tenantId, update, setBusy]);

  // A receipt card: changed in place (by its card id), and the card as it stands.
  const setReceipt = useCallback((a: string, id: string, fn: (c: ReceiptCard) => ReceiptCard) =>
    update(a, m => m.map(x => x.kind === 'receipt' && x.id === id ? { ...x, receipt: fn(x.receipt) } : x)), [update]);
  const receiptOf = (a: string, id: string) => {
    const m = (latest.current[a] ?? []).find(x => x.kind === 'receipt' && x.id === id);
    return m && m.kind === 'receipt' ? m.receipt : null;
  };
  // Reads the receipt again (get_accounting_document_v1 under the person's login) until the AI has read it; wait: the
  // first read after a pause (just uploaded). A receipt gone or not readable closes the card's wait.
  const followReceipt = useCallback((a: string, id: string, wait: boolean) => {
    if (!tenantId || following.current.has(id)) return;
    following.current.add(id);
    const gen = generation.current;
    void (async () => {
      for (let i = 0; i < RECEIPT_POLL_TRIES; i++) {
        if (wait || i > 0) await new Promise(r => setTimeout(r, RECEIPT_POLL_MS));
        const card = receiptOf(a, id);
        if (gen !== generation.current || !card) return;
        const { data, error } = await Promise.resolve(db.rpc('get_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: card.documentId }));
        if (gen !== generation.current) return;
        if (error) {
          setReceipt(a, id, c => ({ ...c, phase: c.phase === 'confirmed' ? 'confirmed' : 'closed', ...(c.phase === 'confirmed' ? {} : { error: documentErrorMessage(error) }) }));
          return;
        }
        const next = receiptCardFrom(data, belegeRef.current.reading, receiptOf(a, id) ?? card, belegeRef.current.sending);
        if (!next) return;
        setReceipt(a, id, () => next);
        if (next.phase !== 'reading') {
          // A letter or document the reading just finished: Usta briefs it (once; the server keeps the reading).
          if (wait && letterDue(next)) briefLetterRef.current(a, id);
          return;
        }
      }
      setReceipt(a, id, c => c.phase === 'reading' ? { ...c, phase: 'review', extraction: 'failed' } : c);
    })().catch(() => {}).finally(() => following.current.delete(id));
  }, [db, tenantId, setReceipt]);
  // Usta's briefing of a letter card (/api/agent/belege/letter, ustaLettersApi.ts): what it says, the deadline, the
  // proposal and the reply (a mail draft appears as its own card below).
  const briefLetterRef = useRef<(a: string, id: string) => void>(() => {});
  const briefLetter = useCallback((a: string, id: string) => {
    const card = receiptOf(a, id);
    if (!tenantId || !card || card.letterState === 'reading') return;
    const gen = generation.current;
    setReceipt(a, id, c => ({ ...c, letterState: 'reading', letterNote: undefined, error: undefined }));
    void post(db, '/api/agent/belege/letter', { tenantId, documentId: card.documentId, source: 'ai' })
      .then(({ ok, data }) => {
        if (gen !== generation.current) return;
        const before = receiptOf(a, id);
        if (!before) return;
        const base = { ...before, letterState: undefined, letterNote: undefined };
        if (!ok) {
          setReceipt(a, id, c => ({ ...c, letterState: 'failed', letterNote: typeof data?.error === 'string' ? data.error : unreachable }));
          return;
        }
        const next = receiptCardFrom(data?.document, belegeRef.current.reading, base, belegeRef.current.sending) ?? base;
        if (!data?.letter && typeof data?.skipped === 'string') { next.letterState = 'skipped'; next.letterNote = typeof data.message === 'string' ? data.message : undefined; }
        setReceipt(a, id, () => next);
        const draft = parseDraft(data?.mailDraft);
        if (draft) update(a, m => [...m, { kind: 'mailDraft', id: nextId('mail'), draft }]);
      })
      .catch(() => setReceipt(a, id, c => ({ ...c, letterState: 'failed', letterNote: unreachable })));
  }, [db, tenantId, setReceipt, update]);
  briefLetterRef.current = briefLetter;

  // The cards of a chat that came back: read again (their fields are not kept in this tab).
  useEffect(() => {
    if (!restored || !tenantId || !isManager(role)) return;
    for (const [a, m] of Object.entries(latest.current)) for (const x of m) if (x.kind === 'receipt' && !following.current.has(x.id)) followReceipt(a, x.id, false);
  }, [restored, tenantId, role, followReceipt]);

  // A receipt as a photo, PDF or e-invoice (Usta in Belege): filed as in Belege, then its card.
  const attachReceipt = useCallback((file: File, announce = true) => {
    const a = area;
    if (!tenantId || !belege.active || busyRef.current.has(a)) return;
    if (announce) update(a, m => [...m, { kind: 'user', id: nextId('user'), text: receiptFileMessage(credentialIn(file.name) ? CREDENTIAL_PLACEHOLDER : file.name), file: true }]);
    setBusy(a, true);
    setImportAreas(s => new Set(s).add(a));
    void (async () => {
      const prepared = await preparePhoto(file).catch(() => file);
      if (prepared.size > RECEIPT_FILE_MAX_BYTES) { say(a, RECEIPT_FILE_TOO_LARGE); return; }
      const token = await bearer(db);
      if (!token) { say(a, unreachable); return; }
      const form = new FormData();
      form.set('tenantId', tenantId); form.set('source', 'ai'); form.set('file', prepared, prepared.name);
      const res = await fetch('/api/agent/belege/upload', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
      const result = parseReceiptUpload(res.ok, await res.json().catch(() => null));
      if ('error' in result) { say(a, result.error); return; }
      const id = nextId('receipt');
      const card = { ...result.card, sending: belegeRef.current.sending };
      update(a, m => [...m, { kind: 'receipt', id, receipt: card }]);
      if (card.phase === 'reading') followReceipt(a, id, true);
      else if (letterDue(card)) briefLetter(a, id);
    })().catch(() => say(a, unreachable)).finally(() => {
      setBusy(a, false);
      setImportAreas(s => { const next = new Set(s); next.delete(a); return next; });
    });
  }, [db, tenantId, area, belege.active, update, say, setBusy, followReceipt, briefLetter]);

  // Several photos at once: the pages of one letter or receipt, one PDF made on this device, then filed as one.
  const attachPages = useCallback((files: File[]) => {
    const a = area;
    if (!files.length || !tenantId || !belege.active || busyRef.current.has(a)) return;
    if (files.length === 1) { attachReceipt(files[0]); return; }
    if (files.length > RECEIPT_PAGES_MAX) { say(a, RECEIPT_PAGES_TOO_MANY); return; }
    if (files.some(f => !/^image\/(jpeg|png|webp|heic|heif)$/.test(f.type))) { say(a, RECEIPT_PAGES_MIXED); return; }
    setBusy(a, true);
    void photosPdf(files, `Dokument ${new Date().toISOString().slice(0, 10)}`)
      .then(pdf => { setBusy(a, false); update(a, m => [...m, { kind: 'user', id: nextId('user'), text: receiptPagesMessage(files.length), file: true }]); attachReceipt(pdf, false); })
      .catch(error => { setBusy(a, false); say(a, error instanceof PagesTooLargeError ? error.message : 'Die Seiten konnten nicht zu einem Dokument zusammengefügt werden. Bitte einzeln anhängen.'); });
  }, [tenantId, area, belege.active, attachReceipt, update, say, setBusy]);

  // The buttons and fields of a receipt card. Confirm and save run under the person's own login with source ai; nothing
  // is sent to Lexware here (p_send false).
  const receipt = useCallback((id: string, action: ReceiptAction) => {
    const a = areaOf(id);
    const card = a ? receiptOf(a, id) : null;
    if (!a || !card || !tenantId) return;
    const letter = isLetterCard(card);
    const fail = (error: unknown) => setReceipt(a, id, c => ({ ...c, error: documentErrorMessage(error as never) }));
    if (action.type === 'duplicate') { if (card.phase === 'review') setReceipt(a, id, c => ({ ...c, ignoreDuplicate: action.on })); return; }
    if (action.type === 'edit') {
      if (card.phase === 'review') setReceipt(a, id, c => letter ? { ...c, phase: 'editing', letterForm: letterFormFrom(c), error: undefined }
        : { ...c, phase: 'editing', form: receiptFormFrom(c), error: undefined });
      return;
    }
    if (action.type === 'cancel') { if (card.phase === 'editing') setReceipt(a, id, c => ({ ...c, phase: 'review', form: undefined, letterForm: undefined, error: undefined })); return; }
    if (action.type === 'field') {
      if (card.phase === 'editing' && card.form) setReceipt(a, id, c => c.form ? { ...c, form: { ...c.form, [action.field]: action.value } } : c);
      return;
    }
    if (action.type === 'letterField') {
      if (card.phase === 'editing' && card.letterForm) setReceipt(a, id, c => c.letterForm ? { ...c, letterForm: { ...c.letterForm, [action.field]: action.value } } : c);
      return;
    }
    if (action.type === 'replyEdit') { if (card.letter?.kind === 'reply' && !card.letter.masked) setReceipt(a, id, c => ({ ...c, replyDraft: c.letter?.replyBody ?? '', error: undefined })); return; }
    if (action.type === 'replyField') { if (card.replyDraft !== undefined) setReceipt(a, id, c => ({ ...c, replyDraft: action.value })); return; }
    if (action.type === 'replyCancel') { setReceipt(a, id, c => ({ ...c, replyDraft: undefined, error: undefined })); return; }
    if (action.type === 'replyCopy') {
      const l = card.letter;
      if (l?.replyBody) void navigator.clipboard?.writeText([l.replySubject, l.replyBody].filter(Boolean).join('\n\n')).catch(() => undefined);
      return;
    }
    if (action.type === 'asLetter') { if (!card.letter && card.letterState !== 'reading') briefLetter(a, id); return; }
    if (busyRef.current.has(a)) return;
    // A call under the person's login with source ai; the card from the document it returns (or read again).
    const run = (work: () => Promise<unknown>) => {
      setBusy(a, true);
      work().catch(error => fail(error)).finally(() => setBusy(a, false));
    };
    const reread = async () => {
      const { data, error } = await Promise.resolve(db.rpc('get_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: card.documentId }));
      if (error) throw error;
      setReceipt(a, id, c => receiptCardFrom(data, belegeRef.current.reading, { ...c, phase: c.phase === 'editing' ? 'review' : c.phase, form: undefined, letterForm: undefined },
        belegeRef.current.sending) ?? c);
    };
    const call = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await Promise.resolve(db.rpc(fn, { p_tenant_id: tenantId, p_document_id: card.documentId, ...args, p_source: 'ai' }));
      if (error) throw error;
      return data;
    };
    if (action.type === 'replySave') {
      if (card.replyDraft === undefined) return;
      run(async () => { await call('set_usta_letter_v1', { p_fields: { replyBody: card.replyDraft } }); setReceipt(a, id, c => ({ ...c, replyDraft: undefined })); await reread(); });
      return;
    }
    if (action.type === 'done') {
      if (!card.letter) return;
      run(async () => { await call('set_usta_letter_v1', { p_fields: { status: action.done ? 'done' : 'open' } }); await reread(); });
      return;
    }
    if (action.type === 'replyPdf') {
      if (card.letter?.kind !== 'reply' || !card.letter.replyBody) return;
      run(async () => {
        const token = await bearer(db);
        if (!token) throw null;
        const res = await fetch('/api/agent/belege/letter/pdf', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ tenantId, documentId: card.documentId, source: 'ai' }) });
        if (!res.ok) { const data = await res.json().catch(() => null); setReceipt(a, id, c => ({ ...c, error: typeof data?.error === 'string' ? data.error : unreachable })); return; }
        const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'Antwort.pdf';
        const url = URL.createObjectURL(await res.blob());
        const link = Object.assign(document.createElement('a'), { href: url, download: name });
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      });
      return;
    }
    if (action.type === 'save' && letter) {
      if (card.phase !== 'editing' || !card.letterForm) return;
      const change = letterChanges(card, card.letterForm);
      if ('error' in change) { setReceipt(a, id, c => ({ ...c, error: change.error })); return; }
      run(async () => {
        if (Object.keys(change.document).length) await call('update_accounting_document_v1', { p_fields: change.document });
        if ('deadline' in change) await call('set_usta_letter_v1', { p_fields: { deadline: change.deadline } });
        await reread();
      });
      return;
    }
    if (action.type === 'file') {
      const blocked = fileBlocked(card);
      if (blocked) { setReceipt(a, id, c => ({ ...c, error: blocked })); return; }
      run(async () => {
        // Filed as a letter or document (never sent anywhere): its kind first, when it is still an open Beleg.
        if (card.documentType !== 'letter' && card.documentType !== 'document') await call('update_accounting_document_v1', { p_fields: { documentType: letterTypeOf(card) } });
        await call('approve_accounting_document_v1', { p_send: false, p_ignore_duplicate: card.ignoreDuplicate });
        setReceipt(a, id, c => ({ ...c, phase: 'confirmed', status: 'approved', decidedAt: timeLabel(new Date()), error: undefined }));
        await reread().catch(() => undefined);
      });
      return;
    }
    if (action.type === 'save') {
      if (card.phase !== 'editing' || !card.form) return;
      const change = receiptChanges(card, card.form);
      if ('error' in change) { setReceipt(a, id, c => ({ ...c, error: change.error })); return; }
      if (!Object.keys(change.fields).length) { setReceipt(a, id, c => ({ ...c, phase: 'review', form: undefined, error: undefined })); return; }
      setBusy(a, true);
      Promise.resolve(db.rpc('update_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: card.documentId, p_fields: change.fields, p_source: 'ai' }))
        .then(({ data, error }: { data: unknown; error: any }) => {
          if (error) { setReceipt(a, id, c => ({ ...c, error: documentErrorMessage(error) })); return; }
          const next = receiptCardFrom(data, belegeRef.current.reading, { ...card, phase: 'review', form: undefined });
          setReceipt(a, id, c => receiptCardFrom(data, belegeRef.current.reading, { ...c, phase: 'review', form: undefined }) ?? { ...c, phase: 'review', form: undefined });
          if (next?.phase === 'reading') followReceipt(a, id, true);
        })
        .catch(() => setReceipt(a, id, c => ({ ...c, error: documentErrorMessage(null) })))
        .finally(() => setBusy(a, false));
      return;
    }
    if (action.type !== 'confirm') return;
    const blocked = confirmBlocked(card);
    if (blocked) { setReceipt(a, id, c => ({ ...c, error: blocked })); return; }
    // "Freigeben und an Lexware senden" is the person's click: approve with p_send (the same checks as under Belege:
    // sendable kind, Lexware address, no duplicate), then the send job runs now instead of on the next cron.
    const send = action.send === true && canSendReceipt(card);
    setBusy(a, true);
    Promise.resolve(db.rpc('approve_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: card.documentId, p_send: send,
      p_ignore_duplicate: card.ignoreDuplicate, p_source: 'ai' }))
      .then(({ error }: { error: any }) => {
        if (error) { setReceipt(a, id, c => ({ ...c, error: documentErrorMessage(error) })); return; }
        setReceipt(a, id, c => ({ ...c, phase: 'confirmed', status: 'approved', decidedAt: timeLabel(new Date()), error: undefined, ...(send ? { queued: true as const } : {}) }));
        if (send) void post(db, '/api/documents/run', { tenantId, source: 'ai' }).catch(() => undefined);
      })
      .catch(() => setReceipt(a, id, c => ({ ...c, error: documentErrorMessage(null) })))
      .finally(() => setBusy(a, false));
  }, [db, tenantId, setReceipt, setBusy, followReceipt, briefLetter]);

  // The menu as a photo or PDF (S3), only for Usta in Sortiment; note: what is in the composer ("komplette neue Karte").
  // Outside Sortiment the paperclip attaches a receipt (Usta in Belege).
  const attach = useCallback((file: File, note: string) => {
    const a = area;
    if (agentOf(a) !== 'sortiment') { attachReceipt(file); return; }
    if (!tenantId || busyRef.current.has(a)) return;
    update(a, m => [...m, { kind: 'user', id: nextId('user'), text: menuFileMessage(credentialIn(file.name) ? CREDENTIAL_PLACEHOLDER : file.name, credentialIn(note) ? CREDENTIAL_PLACEHOLDER : note) }]);
    setBusy(a, true);
    setImportAreas(s => new Set(s).add(a));
    const epoch = maskEpoch.current;
    void (async () => {
      const prepared = await preparePhoto(file).catch(() => file);
      if (prepared.size > MENU_FILE_MAX_BYTES) { say(a, MENU_FILE_TOO_LARGE); return; }
      const token = await bearer(db);
      if (!token) { say(a, unreachable); return; }
      const form = new FormData();
      form.set('tenantId', tenantId); form.set('source', 'ai'); form.set('file', prepared, prepared.name);
      if (note.trim()) form.set('note', note.trim());
      const costBasis = sortimentCostBasis(latest.current[a] ?? []);
      if (costBasis) form.set('costBasis', costBasis);
      const res = await fetch('/api/agent/sortiment/import', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
      const data = await res.json().catch(() => null);
      if (epoch === maskEpoch.current) showSortimentAnswer(a, res.ok, data);
    })().catch(() => say(a, unreachable)).finally(() => {
      setBusy(a, false);
      setImportAreas(s => { const next = new Set(s); next.delete(a); return next; });
    });
  }, [db, tenantId, area, agentOf, attachReceipt, update, say, setBusy, showSortimentAnswer]);

  const decide = useCallback((a: string, id: string, state: 'approved' | 'rejected', outcome?: ProposalOutcome) => update(a, m => m.map(x => x.kind === 'approval' && x.id === id
    ? { ...x, approval: { ...x.approval, state, decidedBy: state === 'approved' ? 'dir' : undefined, decidedAt: timeLabel(new Date()),
      ...(outcome?.label ? { rejectedLabel: outcome.label } : {}),
      ...(outcome?.note ? (state === 'approved' ? { approvedNote: outcome.note } : { rejectedNote: outcome.note }) : {}) } } : x)), [update]);

  const pendingCard = (a: string, id: string) => {
    const card = (latest.current[a] ?? []).find(m => m.kind === 'approval' && m.id === id);
    return card && card.kind === 'approval' && card.approval.state === 'pending' ? card : null;
  };
  // The draft that holds a row (card id), if any.
  const draftOf = (a: string, id: string) => {
    const m = (latest.current[a] ?? []).find(x => x.kind === 'draft' && x.draft.cardIds.includes(id));
    return m && m.kind === 'draft' ? m : null;
  };
  const setDraftItem = useCallback((a: string, draftId: string, id: string, change: Partial<DraftItemState>) => update(a, m => m.map(x =>
    x.kind === 'draft' && x.id === draftId ? { ...x, draft: { ...x.draft, items: { ...x.draft.items, [id]: { ...(x.draft.items[id] ?? { state: 'pending' as const }), ...change } } } } : x)), [update]);

  // A Sortiment proposal (a card or a row of a draft): accept_agent_proposal_v1 (with the person's VAT choice of a draft
  // row) / reject_agent_proposal_v1 under the person's own login. quiet: a refusal is returned, not said (a whole draft
  // says them once).
  const decideProposal = useCallback(async (a: string, id: string, accept: boolean, quiet = false): Promise<boolean | string> => {
    const p = agentProposals.current.get(id);
    const draft = draftOf(a, id);
    const row = draft ? draft.draft.items[id] ?? { state: 'pending' as const } : null;
    const card = draft ? null : pendingCard(a, id);
    if (!tenantId || !p || (draft ? row!.state !== 'pending' : !card)) return false;
    // A delete only on the owner's click (the database refuses anyone else: owner_only).
    if (accept && !canAcceptKind(p.kind, role)) { if (!quiet) say(a, OWNER_ONLY_NOTE); return OWNER_ONLY_NOTE; }
    const rate = row?.taxRate ?? card?.approval.taxChoice?.rate;
    // A category to delete with products: the card's choice (move or archive) goes along.
    const categoryChoice = categoryChoiceArg(card?.approval.categoryChoice?.value);
    // Allergens from the list: the card's decision on the letters in brackets goes along.
    const allergenChoice = p.kind === 'product.allergens' ? allergenChoiceArg(card?.approval.categoryChoice?.value) : null;
    // A description with allergen information: "Ohne den markierten Teil übernehmen" of the row or card goes along.
    const shortDescription = !!descriptionShort(p) && (row ? row.shortDescription === true : card?.approval.descriptionChoice?.useShort === true);
    try {
      const args = { p_tenant_id: tenantId, p_proposal_id: p.id, ...(accept && rate ? { p_tax_rate: rate } : {}),
        ...(accept && categoryChoice ? { p_category_choice: categoryChoice } : {}), ...(accept && allergenChoice ? { p_allergen_choice: allergenChoice } : {}),
        ...(accept && shortDescription ? { p_short_description: true } : {}) };
      const { data, error } = await Promise.resolve(db.rpc(accept ? 'accept_agent_proposal_v1' : 'reject_agent_proposal_v1', args));
      if (error) { const message = (error as { hint?: unknown })?.hint === 'owner_only' ? OWNER_ONLY_NOTE : proposalError(error, p, !!draft); if (!quiet) say(a, message); return message; }
      const outcome = proposalOutcome(data, p.kind);
      if (draft) setDraftItem(a, draft.id, id, { state: outcome.state, ...(outcome.label ? { label: outcome.label } : {}), ...(outcome.note ? { note: outcome.note } : {}) });
      else decide(a, id, outcome.state, outcome);
      if (outcome.changed && accept) {
        try { window.dispatchEvent(new window.Event(CATALOG_CHANGED)); } catch { /* no window */ }
      }
      // true: it changed something (an accept that created the product); false: closed without a change (stale).
      return outcome.changed;
    } catch {
      const message = proposalError(null);
      if (!quiet) say(a, message);
      return message;
    }
  }, [db, tenantId, role, say, decide, setDraftItem]);

  const approve = useCallback((id: string) => {
    const a = areaOf(id);
    if (!a || !tenantId || busyRef.current.has(a)) return;
    if (agentProposals.current.has(id)) {
      const card = pendingCard(a, id);
      if (card?.approval.taxChoice && !card.approval.taxChoice.rate) { say(a, proposalError({ hint: 'tax_open' })); return; }
      if (card?.approval.categoryChoice && !card.approval.categoryChoice.value) {
        say(a, proposalError({ hint: agentProposals.current.get(id)?.kind === 'product.allergens' ? 'allergens_open' : 'category_choice_open' })); return;
      }
      setBusy(a, true);
      void decideProposal(a, id, true).finally(() => setBusy(a, false));
      return;
    }
    const p = proposals.current.get(id);
    if (!p || !pendingCard(a, id)) return;
    setBusy(a, true);
    Promise.resolve(db.rpc('accept_order_v1', { p_tenant_id: tenantId, p_order_id: p.orderId, p_source: 'ai' }))
      .then(({ data, error }: { data: any; error: any }) => {
        if (error) { say(a, acceptError(error)); return; }
        decide(a, id, 'approved');
        proposals.current.delete(id);
        if (data?.changed === true) void afterOrderAccepted(db, tenantId, p.orderId);
        say(a, acceptNote(p.orderNumber, data));
      })
      .catch(() => say(a, acceptError(null)))
      .finally(() => setBusy(a, false));
  }, [db, tenantId, decide, say, setBusy, decideProposal]);

  const reject = useCallback((id: string) => {
    const a = areaOf(id);
    if (!a) return;
    if (agentProposals.current.has(id)) {
      if (busyRef.current.has(a)) return;
      setBusy(a, true);
      void decideProposal(a, id, false).finally(() => setBusy(a, false));
      return;
    }
    proposals.current.delete(id); decide(a, id, 'rejected');
  }, [decide, setBusy, decideProposal]);

  // "Alle annehmen" / "Alle ablehnen": the open cards of the bar one after the other (new categories first), each its
  // own call; a refusal is said and the others go on. An optional price is only accepted on its own card.
  const decideAll = useCallback((batchId: string, accept: boolean) => {
    const a = areaOf(batchId);
    const bar = a ? (latest.current[a] ?? []).find(m => m.kind === 'batch' && m.id === batchId) : undefined;
    if (!a || !bar || bar.kind !== 'batch' || busyRef.current.has(a)) return;
    const pending = bar.batch.cardIds.filter(id => agentProposals.current.has(id) && pendingCard(a, id) && !(accept && agentProposals.current.get(id)!.optional));
    const waiting = accept ? pending.filter(id => { const c = pendingCard(a, id)!.approval; return (c.taxChoice && !c.taxChoice.rate) || (c.categoryChoice && !c.categoryChoice.value); }) : [];
    const waitingAllergens = waiting.filter(id => agentProposals.current.get(id)?.kind === 'product.allergens').length;
    const waitingCategories = waiting.filter(id => pendingCard(a, id)!.approval.categoryChoice).length - waitingAllergens;
    const waitingTax = waiting.length - waitingCategories - waitingAllergens;
    // A delete waits for the owner (an admin's "Alle annehmen" leaves it open).
    const ownerOnly = accept ? pending.filter(id => !waiting.includes(id) && !canAcceptKind(agentProposals.current.get(id)!.kind, role)) : [];
    const open = pending.filter(id => !waiting.includes(id) && !ownerOnly.includes(id)).map(id => ({ id, kind: agentProposals.current.get(id)!.kind }));
    if (!open.length && !waiting.length && !ownerOnly.length) return;
    setBusy(a, true);
    void (async () => {
      let created = 0, described = 0;
      for (const card of accept ? proposalOrder(open) : open) {
        const result = await decideProposal(a, card.id, accept);
        const p = agentProposals.current.get(card.id);
        if (accept && result === true && p?.kind === 'product.create') { created++; if (typeof p.payload.description === 'string' && p.payload.description.trim()) described++; }
        await new Promise(r => setTimeout(r, 0));
      }
      const next = draftNextSteps(created, described);
      const lines = [
        ...(waitingTax ? [`${waitingTax === 1 ? '1 Produkt wartet' : `${waitingTax} Produkte warten`} auf deine MwSt.-Wahl (7 % oder 19 %) in der Karte.`] : []),
        ...(waitingCategories ? [`${waitingCategories === 1 ? '1 Kategorie wartet' : `${waitingCategories} Kategorien warten`} auf deine Wahl in der Karte, was mit ihren Produkten passiert.`] : []),
        ...(waitingAllergens ? [`${waitingAllergens === 1 ? '1 Produkt wartet' : `${waitingAllergens} Produkte warten`} auf deine Entscheidung in der Karte, ob die Allergen-Angabe in Klammern gilt.`] : []),
        ...(ownerOnly.length ? [`${ownerOnly.length === 1 ? '1 Löschung wartet' : `${ownerOnly.length} Löschungen warten`} auf den Inhaber: ${OWNER_ONLY_NOTE}`] : []),
        ...(next ? [next] : []),
      ];
      if (lines.length) say(a, lines.join('\n'));
    })().finally(() => setBusy(a, false));
  }, [decideProposal, setBusy, say, role]);
  const acceptAll = useCallback((batchId: string) => decideAll(batchId, true), [decideAll]);
  const rejectAll = useCallback((batchId: string) => decideAll(batchId, false), [decideAll]);

  // The draft of a menu: "Annehmen" / "Ablehnen" of one section (key) or of all (null). Accept runs the open rows one
  // after the other (categories first); rows whose VAT is open and not chosen wait; refusals are said once, counted.
  const draftDecide = useCallback((draftId: string, section: string | null, accept: boolean) => {
    const a = areaOf(draftId);
    const m = a ? (latest.current[a] ?? []).find(x => x.kind === 'draft' && x.id === draftId) : undefined;
    if (!a || !m || m.kind !== 'draft' || busyRef.current.has(a)) return;
    const items = m.draft.cardIds.flatMap(id => agentProposals.current.has(id) ? [{ cardId: id, proposal: agentProposals.current.get(id)! }] : []);
    const ids = section === null ? m.draft.cardIds : draftSections(items).find(s => s.key === section)?.cardIds ?? [];
    const plan = accept ? draftAcceptPlan(ids, agentProposals.current, m.draft.items)
      : { run: ids.filter(id => (m.draft.items[id]?.state ?? 'pending') === 'pending'), waiting: [] as string[] };
    if (!plan.run.length && !plan.waiting.length) return;
    setBusy(a, true);
    void (async () => {
      const refusals = new Map<string, number>();
      // The products this accept created (and of them, with a description), for the next steps under it.
      let created = 0, described = 0;
      for (const id of plan.run) {
        const result = await decideProposal(a, id, accept, true);
        if (typeof result === 'string') refusals.set(result, (refusals.get(result) ?? 0) + 1);
        const p = agentProposals.current.get(id);
        if (accept && result === true && p?.kind === 'product.create') { created++; if (typeof p.payload.description === 'string' && p.payload.description.trim()) described++; }
        await new Promise(r => setTimeout(r, 0));
      }
      const next = draftNextSteps(created, described);
      const lines = [
        ...(plan.waiting.length ? [`${plan.waiting.length === 1 ? '1 Produkt wartet' : `${plan.waiting.length} Produkte warten`} auf deine MwSt.-Wahl (7 % oder 19 %) in der Tabelle.`] : []),
        ...[...refusals].map(([message, n]) => n > 1 ? `${n}×: ${message}` : message),
        ...(next ? [next] : []),
      ];
      if (lines.length) say(a, lines.join('\n'));
    })().finally(() => setBusy(a, false));
  }, [decideProposal, setBusy, say]);
  const draftItem = useCallback((draftId: string, cardId: string, accept: boolean) => {
    const a = areaOf(draftId);
    if (!a || busyRef.current.has(a) || !draftOf(a, cardId)) return;
    const p = agentProposals.current.get(cardId);
    const row = draftOf(a, cardId)!.draft.items[cardId];
    if (accept && p?.payload.taxUnclear === true && !row?.taxRate) { say(a, proposalError({ hint: 'tax_open' })); return; }
    setBusy(a, true);
    void decideProposal(a, cardId, accept).finally(() => setBusy(a, false));
  }, [decideProposal, setBusy, say]);
  // The person's VAT choice of a row (only while it is open); used by its accept.
  const draftTax = useCallback((draftId: string, cardId: string, rate: 7 | 19) => {
    const a = areaOf(draftId);
    const m = a ? draftOf(a, cardId) : null;
    if (!a || !m || m.id !== draftId || (m.draft.items[cardId]?.state ?? 'pending') !== 'pending') return;
    setDraftItem(a, draftId, cardId, { taxRate: rate });
  }, [setDraftItem]);
  // The person's choice on a row whose description seems to carry allergen information: as it is, or without the
  // marked part (only when it can be cut); used by its accept and by "Alle annehmen".
  const draftDescription = useCallback((draftId: string, cardId: string, useShort: boolean) => {
    const a = areaOf(draftId);
    const m = a ? draftOf(a, cardId) : null;
    const p = agentProposals.current.get(cardId);
    if (!a || !m || !p || m.id !== draftId || (m.draft.items[cardId]?.state ?? 'pending') !== 'pending' || (useShort && !descriptionShort(p))) return;
    setDraftItem(a, draftId, cardId, { shortDescription: useShort ? true : undefined });
  }, [setDraftItem]);

  // The person's VAT choice on a proposal card whose VAT is open (only while it is pending); used by its accept.
  const cardTax = useCallback((id: string, rate: 7 | 19) => {
    const a = areaOf(id);
    const p = agentProposals.current.get(id);
    const card = a ? pendingCard(a, id) : null;
    if (!a || !p || !card?.approval.taxChoice) return;
    update(a, m => m.map(x => x.kind === 'approval' && x.id === id ? { ...x, approval: { ...x.approval,
      ...proposalApprovalCard(p, id, rate, x.approval.descriptionChoice?.useShort === true) } } : x));
  }, [update]);
  // The person's choice on a card whose description seems to carry allergen information (only while it is pending).
  const cardDescription = useCallback((id: string, useShort: boolean) => {
    const a = areaOf(id);
    const p = agentProposals.current.get(id);
    const card = a ? pendingCard(a, id) : null;
    if (!a || !p || !card?.approval.descriptionChoice || (useShort && !descriptionShort(p))) return;
    update(a, m => m.map(x => x.kind === 'approval' && x.id === id ? { ...x, approval: { ...x.approval,
      ...proposalApprovalCard(p, id, x.approval.taxChoice?.rate, useShort) } } : x));
  }, [update]);

  // The person's choice on the card of a category to delete (move to a category or archive its products); used by its accept.
  const cardChoice = useCallback((id: string, value: string) => {
    const a = areaOf(id);
    const p = agentProposals.current.get(id);
    const card = a ? pendingCard(a, id) : null;
    if (!a || !p || !card?.approval.categoryChoice || !card.approval.categoryChoice.options.some(o => o.value === value)) return;
    const choice = isAllergenChoice(value) ? value as AllergenChoice : value as CategoryChoice;
    update(a, m => m.map(x => x.kind === 'approval' && x.id === id ? { ...x, approval: { ...x.approval, ...proposalApprovalCard(p, id, choice) } } : x));
  }, [update]);

  // Every open card of the order, in every chat.
  const settleOrder = useCallback((orderId: string, change: Partial<Pick<OrderCardState, 'state' | 'decidedBy' | 'decidedAt' | 'note'>>) =>
    setChats(c => Object.fromEntries(Object.entries(c).map(([a, m]) => [a, m.map(x => x.kind === 'order' && x.order.orderId === orderId
      && x.order.state === 'pending' ? { ...x, order: { ...x.order, ...change } } : x)]))), []);

  // "Annehmen" on a new order's card: the person's click, accept_order_v1 with source ai under their own login. The
  // order's cards in the other chats follow.
  const acceptOrder = useCallback((id: string) => {
    const a = areaOf(id);
    const o = orderCards.current.get(id);
    const card = a ? (latest.current[a] ?? []).find(m => m.kind === 'order' && m.id === id) : undefined;
    if (!a || !tenantId || !o || !card || card.kind !== 'order' || card.order.state !== 'pending' || busyRef.current.has(a)) return;
    setBusy(a, true);
    Promise.resolve(db.rpc('accept_order_v1', { p_tenant_id: tenantId, p_order_id: o.orderId, p_source: 'ai' }))
      .then(({ data, error }: { data: any; error: any }) => {
        if (error) { say(a, acceptError(error)); return; }
        if (data?.changed === true) {
          settleOrder(o.orderId, { state: 'accepted', decidedBy: 'dir', decidedAt: timeLabel(new Date()) });
          void afterOrderAccepted(db, tenantId, o.orderId);
        } else settleOrder(o.orderId, { state: 'gone', note: goneNote(o.orderNumber, data?.status) });
      })
      .catch(() => say(a, acceptError(null)))
      .finally(() => setBusy(a, false));
  }, [db, tenantId, say, settleOrder, setBusy]);

  // A step of a guided flow ticked off or opened again: stored for the person (set_usta_guide_step_v1); the card shows
  // the change at once and the stored state once it is back (a failure goes back to it, with a line).
  const guideStep = useCallback((id: string, stepId: string, done: boolean) => {
    const a = areaOf(id);
    const card = a ? (latest.current[a] ?? []).find(m => m.kind === 'guide' && m.id === id) : undefined;
    if (!a || !tenantId || !card || card.kind !== 'guide') return;
    const guide = card.guide;
    const before = guideProgress?.[guide] ?? [];
    setGuideProgress(g => ({ ...(g ?? {}), [guide]: done ? [...before.filter(x => x !== stepId), stepId] : before.filter(x => x !== stepId) }));
    Promise.resolve(db.rpc('set_usta_guide_step_v1', { p_tenant_id: tenantId, p_guide: guide, p_step: stepId, p_done: done }))
      .then(({ data, error }: { data: any; error: unknown }) => {
        if (error || !Array.isArray(data?.done)) { setGuideProgress(g => ({ ...(g ?? {}), [guide]: before })); say(a, 'Der Schritt konnte nicht gespeichert werden. Bitte versuche es erneut.'); return; }
        setGuideProgress(g => ({ ...(g ?? {}), [guide]: (data.done as unknown[]).filter((x): x is string => typeof x === 'string') }));
      })
      .catch(() => { setGuideProgress(g => ({ ...(g ?? {}), [guide]: before })); say(a, 'Der Schritt konnte nicht gespeichert werden. Bitte versuche es erneut.'); });
  }, [db, tenantId, guideProgress, say]);

  // A mail draft card (by its id): "Senden", the person's changes, "Verwerfen". One click at a time per card; the card
  // shows the stored draft afterwards (sent, failed with its reason, discarded) or the refusal under it. Resolves true
  // when the action went through.
  type MailOutcome = { ok: true; value: MailDraft } | { ok: false; error: string; draft?: MailDraft | null };
  const mailRun = useCallback((id: string, run: (draft: MailDraft) => Promise<MailOutcome>): Promise<boolean> => {
    const a = areaOf(id);
    const card = a ? (latest.current[a] ?? []).find(m => m.id === id) : undefined;
    if (!a || !tenantId || !card || card.kind !== 'mailDraft' || card.busy) return Promise.resolve(false);
    const set = (fn: (m: Extract<AgentMessage, { kind: 'mailDraft' }>) => AgentMessage) => update(a, ms => ms.map(m => m.id === id && m.kind === 'mailDraft' ? fn(m) : m));
    set(m => ({ kind: 'mailDraft', id, draft: m.draft, busy: true }));
    return run(card.draft)
      .then(r => { set(m => r.ok ? { kind: 'mailDraft', id, draft: r.value } : { kind: 'mailDraft', id, draft: r.draft ?? m.draft, error: r.error }); return r.ok; })
      .catch(() => { set(m => ({ kind: 'mailDraft', id, draft: m.draft, error: refusalText(null) })); return false; });
  }, [tenantId, update]);
  const mailSend = useCallback((id: string) => { void mailRun(id, d => sendMailDraft(db, tenantId!, d.id)); }, [db, tenantId, mailRun]);
  const mailSave = useCallback((id: string, edit: DraftEdit) => mailRun(id, d => saveMailDraft(db, tenantId!, d.id, d.mailId, edit)), [db, tenantId, mailRun]);
  const mailDiscard = useCallback((id: string) => { void mailRun(id, d => discardMailDraft(db, tenantId!, d.id)); }, [db, tenantId, mailRun]);

  // "Antwort entwerfen" on a mail event (Usta app, docs/USTA_MAIL.md): the reply draft Usta stored with the mail as a
  // card in this chat (no model call); only without one Usta writes it. Or the refusal as a line. Saved as a draft
  // only; it leaves with the person's "Senden".
  const mailReply = useCallback((mailId: string, label: string) => {
    const a = area;
    if (!tenantId || busyRef.current.has(a)) return;
    update(a, m => [...m, { kind: 'user', id: nextId('user'), text: label }]);
    setBusy(a, true);
    loadMailOverview(db, tenantId)
      .then(async overview => {
        if (!overview.ok) { say(a, overview.error); return; }
        const stored = openReplyDraft(overview.value.drafts, mailId);
        if (stored) {
          update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: stored.masked ? MAIL_DEMO_MODE : DRAFT_READY },
            { kind: 'mailDraft' as const, id: nextId('mail'), draft: stored }]);
          return;
        }
        const r = await composeMail(db, tenantId, { mailId });
        if (!r.ok) { say(a, r.error); return; }
        const draft = r.value.draft;
        update(a, m => [...m, { kind: 'agent', id: nextId('agent'), text: r.value.answer || refusalText(null) },
          ...(draft ? [{ kind: 'mailDraft' as const, id: nextId('mail'), draft }] : [])]);
      })
      .catch(() => say(a, refusalText(null)))
      .finally(() => setBusy(a, false));
  }, [db, tenantId, area, update, say, setBusy]);

  // "Neuer Chat": only this page's chat.
  const reset = useCallback(() => {
    if (busyRef.current.has(area)) return;
    for (const m of latest.current[area] ?? []) { proposals.current.delete(m.id); cardProposals.current.delete(m.id); orderCards.current.delete(m.id); agentProposals.current.delete(m.id);
      if (m.kind === 'draft') for (const id of m.draft.cardIds) agentProposals.current.delete(id); }
    update(area, () => []);
  }, [area, update]);

  const agent = agentOf(area);
  // What the panel shows: each guide with the person's done steps, a delete card with "Annehmen" off for anyone but the owner.
  const rawMessages = chats[area];
  const messages = useMemo(() => rawMessages?.map((m): AgentMessage => {
    if (m.kind === 'guide') return { ...m, done: guideProgress?.[m.guide] ?? [] };
    const p = m.kind === 'approval' ? agentProposals.current.get(m.id) : undefined;
    if (m.kind === 'approval' && p && !canAcceptKind(p.kind, role)) return { ...m, approval: { ...m.approval, acceptBlocked: OWNER_ONLY_NOTE } };
    return m;
  }), [rawMessages, guideProgress, role]);
  const busy = busyAreas.has(area);
  const importing = importAreas.has(area);
  const attachKind: AgentSession['attachKind'] = agent === 'sortiment' ? 'menu' : belege.active ? 'receipt' : null;
  return useMemo(() => ({ active: !!agent, agent, attachKind, belege: belege.active,
    views: agent === 'sortiment' ? SORTIMENT_AGENT_VIEWS : agent === 'orders' ? KITCHEN_AGENT_VIEWS : [],
    messages: messages ?? [], busy, importing,
    send, attach, attachPages: attachKind === 'receipt' ? attachPages : undefined, approve, reject, cardTax, cardChoice, cardDescription, acceptOrder, acceptAll, rejectAll, draftDecide, draftItem, draftTax, draftDescription, guideStep, receipt, hours, staffHaccp, change: changeCard,
    mailSend, mailSave, mailDiscard, mailReply, reset }),
  [agent, attachKind, belege.active, messages, busy, importing, send, attach, attachPages, approve, reject, cardTax, cardChoice, cardDescription, acceptOrder, acceptAll, rejectAll, draftDecide, draftItem, draftTax, draftDescription, guideStep, receipt, hours, staffHaccp, changeCard,
    mailSend, mailSave, mailDiscard, mailReply, reset]);
}
