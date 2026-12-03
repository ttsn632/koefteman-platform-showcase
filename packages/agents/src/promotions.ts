// Usta in Angebote/Rabatte (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, Stufe 4): answers questions about the offers and
// coupons ("Welche Angebote laufen gerade?", "Wie oft wurde SOMMER5 eingelöst?") and, for owner and admin, drafts a
// change as a card: create or change an offer (discount, period, products, conditions, limits), pause, resume or end
// it, or delete an unused one (accepted by the owner only). The model never changes anything; the card's "Bestätigen"
// runs usta_save_promotion_v1 / usta_set_promotion_active_v1 / usta_delete_promotion_v1 under the person's own login,
// which check the area and the "Vorher" and then run save_promotion_v1 & co. with source ai (their validation, audit).
// What reaches the model: the offers with their rules, status and usage sums (uses, uses in 30 days, discount, codes
// with their uses), the catalogue names by number. Never an order, a customer, a redemption row or an id.
import type { AgentTool } from './model';
import {
  answerChangeQuestion, catalogOf, catalogRef, catalogSearch, CATALOG_SEARCH_TOOL, categoryName, CHANGE_RULES, fail, int, isObj, money,
  modelText, momentLabel, num, parseDecimal, parseEuro, parseMoment, parseWhole, plainInput, productName, propose, shortList, text, uuid,
  type Catalog, type ChangeAccess, type ChangeAreaSpec, type ChangeProposal, type ChangeQuestion, type ChangeResult, type ChangeRow, type ChangeRun, type Obj,
} from './ustaChange';
import { USTA_ANSWER_FORMAT } from './answerFormat';

// The fields save_promotion_v1 takes and promotion_snapshot returns: the card's "Vorher" (p_expected) and the payload.
export const PROMOTION_SNAPSHOT_KEYS = ['name', 'publicLabel', 'trigger', 'type', 'percent', 'amountCents', 'minOrderCents', 'startsAt', 'endsAt',
  'orderTypes', 'audience', 'newCustomerDays', 'bundleRule', 'isCombinable', 'usageLimitTotal', 'usageLimitPerCustomer', 'isActive', 'priority',
  'buyQuantity', 'getQuantity', 'rewardPercent', 'repeatable', 'requiresAccount', 'targets'] as const;
type Snapshot = Obj;
interface Target { productId: string | null; categoryId: string | null; exclude: boolean; role: string }
export interface Offer {
  ref: string; id: string; snapshot: Snapshot; uses: number; uses30: number; discountCents: number; deletable: boolean; referral: boolean;
  codes: Array<{ code: string; uses: number; maxUses: number | null; isActive: boolean }>;
}
export interface OffersData { offers: Offer[]; catalog: Catalog }

export function offersOf(raw: unknown): OffersData {
  const r = isObj(raw) ? raw : {};
  const list = Array.isArray(r.promotions) ? r.promotions.filter(isObj) : [];
  const offers = list.flatMap(p => {
    const id = uuid(p.id);
    if (!id) return [];
    const snapshot: Snapshot = {};
    for (const k of PROMOTION_SNAPSHOT_KEYS) snapshot[k] = p[k] ?? null;
    const codes = (Array.isArray(p.codes) ? p.codes.filter(isObj) : []).flatMap(c => {
      const code = text(c.code, 40);
      return code ? [{ code, uses: int(c.uses) ?? 0, maxUses: int(c.maxUses), isActive: c.isActive === true }] : [];
    });
    return [{ id, snapshot, uses: int(p.uses) ?? 0, uses30: int(p.uses30) ?? 0, discountCents: int(p.discountCents) ?? 0,
      deletable: p.deletable === true, referral: p.referral === true, codes }];
  }).map((o, i) => ({ ref: `A${i + 1}`, ...o }));
  return { offers, catalog: catalogOf(r.catalog) };
}

// ---------------------------------------------------------------------------------------------
// How an offer reads (the model, and the card's rows)
// ---------------------------------------------------------------------------------------------
const targetsOf = (s: Snapshot): Target[] => (Array.isArray(s.targets) ? s.targets.filter(isObj) : []).map(t => ({
  productId: uuid(t.productId), categoryId: uuid(t.categoryId), exclude: t.exclude === true, role: t.role === 'reward' ? 'reward' : 'qualifier' }));
const targetName = (c: Catalog, t: Target) => t.productId ? productName(c, t.productId) : categoryName(c, t.categoryId);

export function valueLabel(s: Snapshot): string {
  const percent = num(s.percent), amount = int(s.amountCents), get = int(s.getQuantity), buy = int(s.buyQuantity), reward = num(s.rewardPercent);
  switch (s.type) {
    case 'percent_off': return `−${String(percent ?? 0).replace('.', ',')} %`;
    case 'amount_off': return `−${money(amount)}`;
    case 'free_delivery': return 'Gratis-Lieferung';
    case 'buy_x_get_y': return `${buy ?? '?'} kaufen, ${get ?? '?'} ${reward === 100 ? 'gratis' : `mit ${String(reward ?? 0).replace('.', ',')} % Rabatt`}`;
    case 'free_product': return `${get ?? 1}× gratis dazu`;
    default: return 'unbekannt';
  }
}
const ORDER_TYPES: Record<string, string> = { pickup: 'Abholung', delivery: 'Lieferung' };
const orderTypesLabel = (s: Snapshot) => {
  const list = Array.isArray(s.orderTypes) ? s.orderTypes.filter(t => typeof t === 'string' && t in ORDER_TYPES) as string[] : [];
  return list.length === 2 || !list.length ? 'Abholung und Lieferung' : ORDER_TYPES[list[0]];
};
const appliesLabel = (c: Catalog, s: Snapshot) => {
  const t = targetsOf(s).filter(x => x.role === 'qualifier');
  const only = t.filter(x => !x.exclude).map(x => targetName(c, x)), not = t.filter(x => x.exclude).map(x => targetName(c, x));
  return `${only.length ? `nur ${shortList(only, 3)}` : 'alle Produkte'}${not.length ? ` (ohne ${shortList(not, 2)})` : ''}`;
};
const limitLabel = (v: unknown) => int(v) === null ? 'unbegrenzt' : `${int(v)}×`;

export function offerStatus(o: Offer, now: Date): string {
  const s = o.snapshot;
  const starts = typeof s.startsAt === 'string' ? new Date(s.startsAt) : null, ends = typeof s.endsAt === 'string' ? new Date(s.endsAt) : null;
  if (s.isActive !== true) return 'Aus (pausiert)';
  if (starts && starts.getTime() > now.getTime()) return 'Geplant';
  if (ends && ends.getTime() <= now.getTime()) return 'Abgelaufen';
  const limit = int(s.usageLimitTotal);
  if (limit !== null && o.uses >= limit) return 'Aufgebraucht';
  if (s.trigger === 'coupon' && !o.codes.some(c => c.isActive)) return 'Kein aktiver Code';
  return 'Läuft';
}

// The labelled values of a snapshot, in the order the card shows them.
export function offerFields(c: Catalog, s: Snapshot, timeZone: string, now: Date): Array<[string, string]> {
  return [
    ['Name', text(s.name, 120) ?? '–'],
    ['Im Shop', text(s.publicLabel, 80) ?? '–'],
    ['Rabatt', valueLabel(s)],
    ['Gilt für', appliesLabel(c, s)],
    ['Mindestbestellwert', int(s.minOrderCents) ? money(int(s.minOrderCents)) : 'keiner'],
    ['Beginn', momentLabel(s.startsAt, timeZone, now) ?? 'sofort'],
    ['Ende', momentLabel(s.endsAt, timeZone, now) ?? 'offen'],
    ['Bestellart', orderTypesLabel(s)],
    ['Limit gesamt', limitLabel(s.usageLimitTotal)],
    ['Limit je Kunde', limitLabel(s.usageLimitPerCustomer)],
    ['Status', s.isActive === true ? 'an' : 'aus'],
  ];
}
export function changedRows(c: Catalog, before: Snapshot | null, after: Snapshot, timeZone: string, now: Date): ChangeRow[] {
  const b = before ? offerFields(c, before, timeZone, now) : null;
  return offerFields(c, after, timeZone, now).flatMap(([label, value], i) => !b ? [{ label, before: '–', after: value }]
    : b[i][1] !== value ? [{ label, before: b[i][1], after: value }] : []);
}

function offerForModel(o: Offer, c: Catalog, timeZone: string, now: Date): Obj {
  const s = o.snapshot;
  return {
    nr: o.ref, name: text(s.name, 120), imShop: text(s.publicLabel, 80), art: s.trigger === 'coupon' ? 'Coupon (mit Code)' : 'automatisch',
    rabatt: valueLabel(s), status: offerStatus(o, now), giltFür: appliesLabel(c, s),
    ...(int(s.minOrderCents) ? { mindestbestellwert: money(int(s.minOrderCents)) } : {}),
    beginn: momentLabel(s.startsAt, timeZone, now) ?? 'sofort', ende: momentLabel(s.endsAt, timeZone, now) ?? 'offen', bestellart: orderTypesLabel(s),
    ...(s.audience === 'new_customers' ? { nurNeukunden: true } : {}),
    limitGesamt: limitLabel(s.usageLimitTotal), limitJeKunde: limitLabel(s.usageLimitPerCustomer),
    einlösungen: o.uses, einlösungenLetzte30Tage: o.uses30, rabattGesamt: money(o.discountCents),
    ...(s.trigger === 'coupon' ? { codes: o.codes.slice().sort((a, b) => b.uses - a.uses).slice(0, 5).map(x => ({ code: x.code, einlösungen: x.uses,
      ...(x.maxUses !== null ? { höchstens: x.maxUses } : {}), aktiv: x.isActive })), anzahlCodes: o.codes.length } : {}),
    ...(o.referral ? { empfehlungsprogramm: 'gehört zum Empfehlungsprogramm: nur unter Marketing → Empfehlungen änderbar' } : {}),
    löschbar: o.deletable && !o.referral,
  };
}

// ---------------------------------------------------------------------------------------------
// Prompt and tools
// ---------------------------------------------------------------------------------------------
export const PROMOTIONS_SYSTEM_PROMPT = [
  'Du bist Usta, der Assistent eines Gastronomiebetriebs, hier für Angebote und Rabatte: automatische Aktionen und Coupons mit Code. Du antwortest ausschließlich anhand der Ergebnisse deiner Werkzeuge.',
  '<zeit> nennt jetzt und heute (JJJJ-MM-TT). offers liest die Angebote (Nummer A…) mit Regeln, Status, Einlösungen und Rabatt; catalog_search findet Produkte (P…) und Kategorien (K…) für „gilt für“.',
  'Vorschlagen: propose_offer legt ein Angebot an (offer leer) oder ändert eines (offer = A…): nur die Felder, die sich ändern; alle anderen leer bzw. unchanged. propose_offer_status pausiert, setzt fort oder beendet ein Angebot (beenden: Ende jetzt). propose_offer_delete löscht ein unbenutztes Angebot; eines mit Einlösungen wird pausiert oder beendet, nicht gelöscht.',
  'Ein neuer Coupon braucht seinen Code (couponCode); weitere Codes, Buy-X-Get-Y und Gratisprodukte richtet die Person unter Marketing → Aktionen & Coupons ein. Angebote des Empfehlungsprogramms änderst du nicht.',
  'Zeiten sind die Zeit des Betriebs: Beginn und Ende als JJJJ-MM-TT HH:MM (oder nur der Tag). Beträge in Euro wie 3,50.',
  CHANGE_RULES,
  USTA_ANSWER_FORMAT,
].join('\n');

export const OFFERS_TOOL: AgentTool = {
  name: 'offers',
  description: 'Liest die Angebote und Coupons (Nummer A…) mit Rabatt, Regeln, Zeitraum, Status, Einlösungen (gesamt und letzte 30 Tage), Rabatt gesamt und Codes. Ändert nichts.',
  inputSchema: { type: 'object', properties: { filter: { type: 'string', enum: ['all', 'running', 'planned', 'paused', 'ended'], description: 'all, running (läuft), planned (geplant), paused (aus) oder ended (abgelaufen/aufgebraucht).' } },
    required: ['filter'], additionalProperties: false },
};
const KEEP = 'Leer: bleibt.';
export const PROPOSE_OFFER_TOOL: AgentTool = {
  name: 'propose_offer',
  description: 'Schlägt ein neues Angebot vor (offer leer) oder eine Änderung an einem Angebot A… (als Karte; geändert wird erst nach „Bestätigen“). Nur Felder angeben, die sich ändern.',
  inputSchema: {
    type: 'object',
    properties: {
      offer: { type: 'string', description: 'A… zum Ändern, leer für ein neues Angebot.' },
      name: { type: 'string', description: `Interner Name (bis 120 Zeichen). ${KEEP}` },
      label: { type: 'string', description: `Bezeichnung im Shop (bis 80 Zeichen). ${KEEP}` },
      discount: { type: 'string', enum: ['unchanged', 'percent', 'amount', 'free_delivery'], description: 'Art des Rabatts: Prozent, fester Betrag, Gratis-Lieferung; unchanged: bleibt.' },
      value: { type: 'string', description: `Prozent (z. B. 10) oder Betrag in Euro (z. B. 3,50). ${KEEP}` },
      minOrder: { type: 'string', description: `Mindestbestellwert in Euro, 0 für keinen. ${KEEP}` },
      startsAt: { type: 'string', description: `Beginn JJJJ-MM-TT HH:MM, „sofort“ für ohne Beginn. ${KEEP}` },
      endsAt: { type: 'string', description: `Ende JJJJ-MM-TT HH:MM (nur Tag: bis 23:59), „offen“ für ohne Ende. ${KEEP}` },
      orderTypes: { type: 'string', enum: ['unchanged', 'both', 'pickup', 'delivery'], description: 'Für Abholung, Lieferung oder beides; unchanged: bleibt.' },
      appliesToMode: { type: 'string', enum: ['unchanged', 'all', 'only'], description: 'all: für alle Produkte; only: nur für appliesTo; unchanged: bleibt.' },
      appliesTo: { type: 'array', items: { type: 'string' }, description: 'Bei only: Nummern P… und K… aus catalog_search, sonst leer.' },
      couponCode: { type: 'string', description: 'Nur bei einem neuen Coupon: sein Code (Buchstaben, Ziffern). Leer: automatische Aktion bzw. bleibt.' },
      limitTotal: { type: 'string', description: `Wie oft insgesamt einlösbar, 0 für unbegrenzt. ${KEEP}` },
      limitPerCustomer: { type: 'string', description: `Wie oft je Kunde, 0 für unbegrenzt. ${KEEP}` },
    },
    required: ['offer', 'name', 'label', 'discount', 'value', 'minOrder', 'startsAt', 'endsAt', 'orderTypes', 'appliesToMode', 'appliesTo', 'couponCode', 'limitTotal', 'limitPerCustomer'],
    additionalProperties: false,
  },
};
export const PROPOSE_OFFER_STATUS_TOOL: AgentTool = {
  name: 'propose_offer_status',
  description: 'Schlägt vor, ein Angebot A… zu pausieren, fortzusetzen oder zu beenden (Ende jetzt) (als Karte; erst nach „Bestätigen“).',
  inputSchema: { type: 'object', properties: { offer: { type: 'string', description: 'A…' },
    action: { type: 'string', enum: ['pause', 'resume', 'end'], description: 'pause, resume oder end.' } }, required: ['offer', 'action'], additionalProperties: false },
};
export const PROPOSE_OFFER_DELETE_TOOL: AgentTool = {
  name: 'propose_offer_delete',
  description: 'Schlägt vor, ein unbenutztes Angebot A… zu löschen (als Karte; annehmen kann nur der Inhaber).',
  inputSchema: { type: 'object', properties: { offer: { type: 'string', description: 'A…' } }, required: ['offer'], additionalProperties: false },
};
export const PROMOTIONS_READ_TOOLS: readonly AgentTool[] = [OFFERS_TOOL, CATALOG_SEARCH_TOOL];
export const PROMOTIONS_PROPOSE_TOOLS: readonly AgentTool[] = [PROPOSE_OFFER_TOOL, PROPOSE_OFFER_STATUS_TOOL, PROPOSE_OFFER_DELETE_TOOL];
export const promotionsTools = (access: ChangeAccess): AgentTool[] => access === 'propose' ? [...PROMOTIONS_READ_TOOLS, ...PROMOTIONS_PROPOSE_TOOLS] : [...PROMOTIONS_READ_TOOLS];

// ---------------------------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------------------------
const NEW_OFFER: Snapshot = { name: '', publicLabel: '', trigger: 'automatic', type: 'percent_off', percent: null, amountCents: null, minOrderCents: 0,
  startsAt: null, endsAt: null, orderTypes: ['pickup', 'delivery'], audience: 'all', newCustomerDays: null, bundleRule: 'exclude', isCombinable: false,
  usageLimitTotal: null, usageLimitPerCustomer: null, isActive: true, priority: null, buyQuantity: null, getQuantity: null, rewardPercent: null,
  repeatable: false, requiresAccount: null, targets: [] };
const NONE = /^(0|keins?|keine[nr]?|ohne|unbegrenzt|offen|sofort|null|-|–)$/i;
const CODE = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

function findOffer(data: OffersData, ref: unknown) {
  const r = plainInput(ref).toUpperCase();
  return data.offers.find(o => o.ref === r) ?? null;
}
const alreadyCarded = (run: ChangeRun<OffersData>, id: string) => run.proposals.some(p => p.kind.startsWith('promotion.')
  && ((p.call.args.p_promotion_id === id) || (isObj(p.call.args.p_promotion) && p.call.args.p_promotion.id === id)));

function offerDraft(input: Obj, data: OffersData, run: ChangeRun<OffersData>): ChangeProposal | string {
  const { timeZone, now } = run;
  const existing = plainInput(input.offer) ? findOffer(data, input.offer) : null;
  if (plainInput(input.offer) && !existing) return 'Dieses Angebot gibt es nicht. Nimm eine Nummer A… aus offers.';
  if (existing?.referral) return 'Dieses Angebot gehört zum Empfehlungsprogramm und wird nur unter Marketing → Empfehlungen geändert.';
  if (existing && alreadyCarded(run, existing.id)) return 'Für dieses Angebot gibt es in dieser Antwort schon einen Vorschlag.';
  const s: Snapshot = { ...(existing ? existing.snapshot : NEW_OFFER) };
  const bxgy = s.type === 'buy_x_get_y' || s.type === 'free_product';
  const name = modelText(run, input.name, 120), label = modelText(run, input.label, 80);
  if (name === null) return 'Der Name ist zu lang (höchstens 120 Zeichen).';
  if (label === null) return 'Die Bezeichnung ist zu lang (höchstens 80 Zeichen).';
  if (name) s.name = name;
  if (label) s.publicLabel = label;
  if (!existing && (!s.name || !s.publicLabel)) return 'Ein neues Angebot braucht name und label.';
  const discount = input.discount === 'percent' || input.discount === 'amount' || input.discount === 'free_delivery' ? input.discount : null;
  const value = plainInput(input.value);
  if (bxgy && (discount || value)) return 'Rabatt und Menge dieses Angebots (Kaufe X, bekomme Y) ändert die Person unter Marketing → Aktionen & Coupons.';
  if (!existing && !discount) return 'Ein neues Angebot braucht discount (percent, amount oder free_delivery) und bei percent/amount einen value.';
  const kind = discount ?? (s.type === 'percent_off' ? 'percent' : s.type === 'amount_off' ? 'amount' : s.type === 'free_delivery' ? 'free_delivery' : null);
  if (discount || value) {
    if (kind === 'percent') {
      const p = parseDecimal(value);
      if (p === null || p <= 0 || p > 100) return 'Bei percent: value als Prozent über 0 bis 100, z. B. 10.';
      Object.assign(s, { type: 'percent_off', percent: p, amountCents: null });
    } else if (kind === 'amount') {
      const a = parseEuro(value);
      if (a === null || a < 1) return 'Bei amount: value als Betrag in Euro, z. B. 3,50.';
      Object.assign(s, { type: 'amount_off', amountCents: a, percent: null });
    } else if (kind === 'free_delivery') {
      if (value) return 'Gratis-Lieferung hat keinen value.';
      Object.assign(s, { type: 'free_delivery', percent: null, amountCents: null, targets: [] });
    }
  }
  const minOrder = plainInput(input.minOrder);
  if (minOrder) { const m = NONE.test(minOrder) ? 0 : parseEuro(minOrder); if (m === null) return 'minOrder als Betrag in Euro, z. B. 15 (0 für keinen).'; s.minOrderCents = m; }
  const startsAt = plainInput(input.startsAt), endsAt = plainInput(input.endsAt);
  if (startsAt) { const t = NONE.test(startsAt) ? null : parseMoment(startsAt, timeZone); if (!t && !NONE.test(startsAt)) return 'startsAt als JJJJ-MM-TT HH:MM oder „sofort“.'; s.startsAt = t ? t.toISOString() : null; }
  if (endsAt) {
    const t = NONE.test(endsAt) ? null : parseMoment(endsAt, timeZone, true);
    if (!t && !NONE.test(endsAt)) return 'endsAt als JJJJ-MM-TT HH:MM oder „offen“.';
    if (t && t.getTime() <= now.getTime()) return 'Das Ende liegt in der Vergangenheit. Zum Beenden propose_offer_status mit end.';
    s.endsAt = t ? t.toISOString() : null;
  }
  if (typeof s.startsAt === 'string' && typeof s.endsAt === 'string' && new Date(s.startsAt).getTime() >= new Date(s.endsAt).getTime()) return 'Der Beginn muss vor dem Ende liegen.';
  if (input.orderTypes === 'both') s.orderTypes = ['pickup', 'delivery'];
  else if (input.orderTypes === 'pickup' || input.orderTypes === 'delivery') s.orderTypes = [input.orderTypes];
  if (s.type === 'free_delivery') {
    if (Array.isArray(s.orderTypes) && !s.orderTypes.includes('delivery')) return 'Gratis-Lieferung gilt nur mit Lieferung.';
    if (input.appliesToMode === 'only') return 'Gratis-Lieferung gilt immer für den ganzen Warenkorb.';
    s.orderTypes = ['delivery'];
  }
  if (input.appliesToMode === 'all' || input.appliesToMode === 'only') {
    if (bxgy) return 'Was dieses Angebot (Kaufe X, bekomme Y) umfasst, ändert die Person unter Marketing → Aktionen & Coupons.';
    const keep = targetsOf(s).filter(t => t.exclude || t.role === 'reward');
    const added: Target[] = [];
    if (input.appliesToMode === 'only') {
      const refs = Array.isArray(input.appliesTo) ? input.appliesTo : [];
      if (!refs.length || refs.length > 30) return 'Bei only: appliesTo mit einer bis 30 Nummern P… oder K… aus catalog_search.';
      for (const ref of refs) {
        const hit = catalogRef(data.catalog, ref);
        if (!hit) return `${plainInput(ref) || 'Eine Nummer'} gibt es nicht. Nimm Nummern aus catalog_search.`;
        const t = hit.kind === 'product' ? { productId: hit.item.id, categoryId: null, exclude: false, role: 'qualifier' } : { productId: null, categoryId: hit.item.id, exclude: false, role: 'qualifier' };
        if (!added.some(x => x.productId === t.productId && x.categoryId === t.categoryId)) added.push(t);
      }
    }
    s.targets = [...added, ...keep.filter(k => !added.some(a => a.productId === k.productId && a.categoryId === k.categoryId && a.role === k.role))];
  }
  const code = plainInput(input.couponCode).toUpperCase().replace(/\s+/g, '');
  if (code) {
    if (existing) return 'Codes eines bestehenden Coupons verwaltet die Person unter Marketing → Aktionen & Coupons.';
    if (!CODE.test(code)) return 'couponCode: 3 bis 40 Buchstaben, Ziffern, - oder _.';
    if (data.offers.some(o => o.codes.some(c => c.code.toUpperCase() === code))) return `Den Code ${code} gibt es schon.`;
    s.trigger = 'coupon';
    s.requiresAccount = false;
  }
  for (const [key, field] of [['limitTotal', 'usageLimitTotal'], ['limitPerCustomer', 'usageLimitPerCustomer']] as const) {
    const v = plainInput(input[key]);
    if (!v) continue;
    const n = NONE.test(v) ? null : parseWhole(v);
    if (n === null && !NONE.test(v)) return `${key} als ganze Zahl, 0 für unbegrenzt.`;
    s[field] = n;
  }
  const rows = changedRows(data.catalog, existing ? existing.snapshot : null, s, timeZone, now);
  if (code) rows.push({ label: 'Code', before: '–', after: code });
  if (existing && !rows.length) return 'So ist das Angebot schon eingestellt. Nichts zu ändern.';
  const subject = String(s.name);
  return { area: 'promotions', kind: existing ? 'promotion.update' : 'promotion.create', title: existing ? 'Angebot ändern' : code ? 'Neuer Coupon' : 'Neues Angebot',
    subject, rows, call: { fn: 'usta_save_promotion_v1', args: { p_promotion: { id: existing?.id ?? null, ...s }, p_expected: existing ? existing.snapshot : null, p_code: code || null } } };
}

function statusDraft(input: Obj, data: OffersData, run: ChangeRun<OffersData>): ChangeProposal | string {
  const o = findOffer(data, input.offer);
  if (!o) return 'Dieses Angebot gibt es nicht. Nimm eine Nummer A… aus offers.';
  if (o.referral) return 'Dieses Angebot gehört zum Empfehlungsprogramm und wird nur unter Marketing → Empfehlungen geändert.';
  if (alreadyCarded(run, o.id)) return 'Für dieses Angebot gibt es in dieser Antwort schon einen Vorschlag.';
  const subject = String(o.snapshot.name), status = offerStatus(o, run.now);
  if (input.action === 'pause' || input.action === 'resume') {
    const active = input.action === 'resume';
    if ((o.snapshot.isActive === true) === active) return active ? 'Das Angebot ist schon an.' : 'Das Angebot ist schon aus.';
    return { area: 'promotions', kind: active ? 'promotion.resume' : 'promotion.pause', title: active ? 'Angebot fortsetzen' : 'Angebot pausieren', subject,
      rows: [{ label: 'Status', before: status, after: active ? 'an (läuft wieder nach seinen Regeln)' : 'Aus (pausiert)' }],
      call: { fn: 'usta_set_promotion_active_v1', args: { p_promotion_id: o.id, p_active: active, p_expected: o.snapshot } } };
  }
  if (input.action === 'end') {
    if (status === 'Abgelaufen') return 'Das Angebot ist schon abgelaufen.';
    if (status === 'Geplant') return 'Das Angebot hat noch nicht begonnen: pausieren oder (unbenutzt) löschen statt beenden.';
    const s = { ...o.snapshot, endsAt: run.now.toISOString() };
    return { area: 'promotions', kind: 'promotion.end', title: 'Angebot beenden', subject,
      rows: [{ label: 'Ende', before: momentLabel(o.snapshot.endsAt, run.timeZone, run.now) ?? 'offen', after: `jetzt (${momentLabel(s.endsAt, run.timeZone, run.now)})` }],
      call: { fn: 'usta_save_promotion_v1', args: { p_promotion: { id: o.id, ...s }, p_expected: o.snapshot, p_code: null } } };
  }
  return 'action: pause, resume oder end.';
}

function deleteDraft(input: Obj, data: OffersData, run: ChangeRun<OffersData>): ChangeProposal | string {
  const o = findOffer(data, input.offer);
  if (!o) return 'Dieses Angebot gibt es nicht. Nimm eine Nummer A… aus offers.';
  if (o.referral) return 'Dieses Angebot gehört zum Empfehlungsprogramm und wird nur unter Marketing → Empfehlungen geändert.';
  if (!o.deletable) return 'Dieses Angebot wurde schon eingelöst und bleibt deshalb erhalten. Schlag stattdessen vor, es zu pausieren oder zu beenden.';
  if (alreadyCarded(run, o.id)) return 'Für dieses Angebot gibt es in dieser Antwort schon einen Vorschlag.';
  return { area: 'promotions', kind: 'promotion.delete', title: 'Angebot löschen', subject: String(o.snapshot.name),
    rows: [{ label: 'Angebot', before: `${o.snapshot.name} · ${valueLabel(o.snapshot)}`, after: 'gelöscht (mit Codes)' }],
    call: { fn: 'usta_delete_promotion_v1', args: { p_promotion_id: o.id, p_expected: o.snapshot } } };
}

const FILTERS: Record<string, (status: string) => boolean> = {
  all: () => true, running: s => s === 'Läuft', planned: s => s === 'Geplant', paused: s => s === 'Aus (pausiert)',
  ended: s => s === 'Abgelaufen' || s === 'Aufgebraucht',
};

export const PROMOTIONS_SPEC: ChangeAreaSpec<OffersData> = {
  area: 'promotions',
  system: PROMOTIONS_SYSTEM_PROMPT,
  tools: promotionsTools,
  proposeTools: PROMOTIONS_PROPOSE_TOOLS.map(t => t.name),
  parse: raw => offersOf(raw),
  outOfCalls: 'Dafür müsste ich mehr nachlesen, als ich pro Frage darf. Bitte frag enger, z. B. nach einem Angebot.',
  async runTool(call, run, input) {
    const data = await run.data();
    if (call.name === OFFERS_TOOL.name) {
      const filter = FILTERS[String(input.filter)] ?? FILTERS.all;
      const list = data.offers.filter(o => filter(offerStatus(o, run.now)));
      return { angebote: list.slice(0, 40).map(o => offerForModel(o, data.catalog, run.timeZone, run.now)), anzahl: list.length,
        ...(list.length ? {} : { hinweis: 'Keine Angebote mit diesem Filter.' }) };
    }
    if (call.name === CATALOG_SEARCH_TOOL.name) return catalogSearch(data.catalog, input.query);
    const draft = call.name === PROPOSE_OFFER_TOOL.name ? offerDraft(input, data, run)
      : call.name === PROPOSE_OFFER_STATUS_TOOL.name ? statusDraft(input, data, run)
      : call.name === PROPOSE_OFFER_DELETE_TOOL.name ? deleteDraft(input, data, run) : 'Dieses Werkzeug gibt es nicht.';
    return typeof draft === 'string' ? fail(draft) : propose(run, draft);
  },
};

export const answerPromotionsQuestion = (options: ChangeQuestion): Promise<ChangeResult> => answerChangeQuestion(PROMOTIONS_SPEC, options);
