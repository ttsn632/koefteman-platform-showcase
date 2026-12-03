// Usta in Treueprogramm (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, Stufe 4): answers questions about the stamp cards and
// how the programme runs ("Wie viele sammeln gerade?", "Wie viele Prämien wurden diesen Monat eingelöst?") and, for owner
// and admin, drafts a change as a card: a new stamp card, a change of one (name, stamps to the reward, reward, what
// counts, on/off) or the plan values (redemption rate, cost budget, planned net revenue). Cards are never deleted (only
// switched off), a customer's stamps are never changed (there is no tool and no RPC for it) and the terms of
// participation are a legal text the person edits by hand. "Bestätigen" runs usta_save_loyalty_card_v1 /
// usta_save_loyalty_settings_v1 under the person's own login (save_loyalty_card_v1 / save_loyalty_settings_v1 with source ai).
// What reaches the model: the cards with their rules and counts only (accounts collecting, open stamps, rewards ready,
// redeemed), the plan values, whether terms are set, the cost of the last 30 days. Never a customer, an order or an id.
import type { AgentTool } from './model';
import {
  answerChangeQuestion, catalogOf, catalogRef, catalogSearch, CATALOG_SEARCH_TOOL, categoryName, CHANGE_RULES, fail, int, isObj, modelText, money, num,
  parseDecimal, parseEuro, parseWhole, plainInput, productName, propose, shortList, text, uuid,
  type Catalog, type ChangeAccess, type ChangeAreaSpec, type ChangeProposal, type ChangeQuestion, type ChangeResult, type ChangeRow, type ChangeRun, type Obj,
} from './ustaChange';
import { USTA_ANSWER_FORMAT } from './answerFormat';

// The fields save_loyalty_card_v1 takes and loyalty_card_snapshot returns: the card's "Vorher" and the payload.
export const LOYALTY_CARD_KEYS = ['name', 'description', 'countUnit', 'stampsRequired', 'rewardProductId', 'rewardChoiceProductIds', 'allProducts',
  'qualifyingProductIds', 'qualifyingCategories', 'orderTypes', 'paymentMethods', 'minOrderCents', 'oneOrderPerDay', 'timeFrom', 'timeUntil',
  'plannedUnitsPerMonth', 'isActive'] as const;
export const LOYALTY_SETTINGS_KEYS = ['plannedRedemptionRate', 'costBudgetPercent', 'plannedNetRevenueCents'] as const;
type Snapshot = Obj;
export interface StampCard { ref: string; id: string; snapshot: Snapshot; redeemed: number; redeemed30: number; collectors: number; openStamps: number; rewardsReady: number }
export interface LoyaltyData {
  cards: StampCard[]; settings: Snapshot; hasTerms: boolean; totals: Obj; cost30: Obj; catalog: Catalog;
}

export function loyaltyOf(raw: unknown): LoyaltyData {
  const r = isObj(raw) ? raw : {};
  const cards = (Array.isArray(r.cards) ? r.cards.filter(isObj) : []).flatMap(c => {
    const id = uuid(c.id);
    if (!id) return [];
    const snapshot: Snapshot = {};
    for (const k of LOYALTY_CARD_KEYS) snapshot[k] = c[k] ?? null;
    return [{ id, snapshot, redeemed: int(c.redeemed) ?? 0, redeemed30: int(c.redeemed30) ?? 0, collectors: int(c.collectors) ?? 0,
      openStamps: int(c.openStamps) ?? 0, rewardsReady: int(c.rewardsReady) ?? 0 }];
  }).map((c, i) => ({ ref: `L${i + 1}`, ...c }));
  const s = isObj(r.settings) ? r.settings : {};
  const settings: Snapshot = {};
  for (const k of LOYALTY_SETTINGS_KEYS) settings[k] = s[k] ?? null;
  return { cards, settings, hasTerms: s.hasTerms === true, totals: isObj(r.totals) ? r.totals : {}, cost30: isObj(r.cost30) ? r.cost30 : {}, catalog: catalogOf(r.catalog) };
}

// ---------------------------------------------------------------------------------------------
// How a card reads
// ---------------------------------------------------------------------------------------------
const ids = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const cats = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : []).map(x => ({ categoryId: String(x.categoryId), exclude: x.exclude === true }));
export function countsLabel(c: Catalog, s: Snapshot): string {
  const never = cats(s.qualifyingCategories).filter(x => x.exclude).map(x => categoryName(c, x.categoryId));
  const counted = [...ids(s.qualifyingProductIds).map(id => productName(c, id)), ...cats(s.qualifyingCategories).filter(x => !x.exclude).map(x => categoryName(c, x.categoryId))];
  const what = s.allProducts === true ? 'alle Produkte' : shortList(counted, 3) || '–';
  return `${what}${never.length ? ` (nie: ${shortList(never, 2)})` : ''}`;
}
const unitLabel = (s: Snapshot) => s.countUnit === 'order' ? 'je Bestellung ein Stempel' : 'je Stück ein Stempel';
const rewardLabel = (c: Catalog, s: Snapshot) => {
  const more = ids(s.rewardChoiceProductIds).map(id => productName(c, id));
  return `1× ${productName(c, s.rewardProductId)} gratis${more.length ? ` (oder: ${shortList(more, 3)})` : ''}`;
};
export function filtersLabel(s: Snapshot): string[] {
  const out: string[] = [];
  const types = ids(s.orderTypes), methods = ids(s.paymentMethods);
  if (types.length === 1) out.push(types[0] === 'delivery' ? 'nur Lieferungen' : 'nur Abholungen');
  if (methods.length) out.push(`Zahlart: ${methods.map(m => m === 'cash' ? 'bar' : m === 'stripe' ? 'Karte online' : m === 'paypal' ? 'PayPal' : m).join(', ')}`);
  if (int(s.minOrderCents)) out.push(`ab ${money(int(s.minOrderCents))} Warenwert`);
  if (s.oneOrderPerDay === true) out.push('höchstens 1 Bestellung pro Tag');
  if (typeof s.timeFrom === 'string' || typeof s.timeUntil === 'string') out.push(`Bestellzeit${typeof s.timeFrom === 'string' ? ` ab ${s.timeFrom}` : ''}${typeof s.timeUntil === 'string' ? ` vor ${s.timeUntil}` : ''}`);
  return out;
}
export function cardFields(c: Catalog, s: Snapshot): Array<[string, string]> {
  return [
    ['Name', text(s.name, 80) ?? '–'],
    ['Beschreibung', text(s.description, 200) ?? '–'],
    ['Stempel bis Prämie', String(int(s.stampsRequired) ?? '–')],
    ['Zählt', unitLabel(s)],
    ['Was zählt', countsLabel(c, s)],
    ['Prämie', rewardLabel(c, s)],
    ['Status', s.isActive === true ? 'aktiv' : 'aus'],
  ];
}
const rowsOf = (c: Catalog, before: Snapshot | null, after: Snapshot): ChangeRow[] => {
  const b = before ? cardFields(c, before) : null;
  return cardFields(c, after).flatMap(([label, value], i) => !b ? [{ label, before: '–', after: value }] : b[i][1] !== value ? [{ label, before: b[i][1], after: value }] : []);
};
const percentText = (v: unknown, factor = 1) => { const n = num(v); return n === null ? '–' : `${String(Math.round(n * factor * 100) / 100).replace('.', ',')} %`; };
export function settingsFields(s: Snapshot): Array<[string, string]> {
  return [
    ['Einlösequote (Plan)', percentText(s.plannedRedemptionRate, 100)],
    ['Kostenbudget', `${percentText(s.costBudgetPercent)} vom Netto-Umsatz`],
    ['Netto-Umsatz je Monat (Plan)', int(s.plannedNetRevenueCents) ? money(int(s.plannedNetRevenueCents)) : 'nicht gesetzt'],
  ];
}

function cardForModel(card: StampCard, c: Catalog): Obj {
  const s = card.snapshot;
  return {
    nr: card.ref, name: text(s.name, 80), ...(text(s.description, 200) ? { beschreibung: text(s.description, 200) } : {}), aktiv: s.isActive === true,
    regel: `${int(s.stampsRequired)} Stempel = ${rewardLabel(c, s)}`, zählt: unitLabel(s), wasZählt: countsLabel(c, s),
    ...(filtersLabel(s).length ? { bedingungen: filtersLabel(s) } : {}),
    sammelndeKundenkonten: card.collectors, offeneStempel: card.openStamps, prämienBereit: card.rewardsReady,
    eingelöstGesamt: card.redeemed, eingelöstLetzte30Tage: card.redeemed30,
  };
}
function programForModel(d: LoyaltyData): Obj {
  const t = d.totals, k = d.cost30;
  return {
    karten: d.cards.map(c => cardForModel(c, d.catalog)),
    ...(d.cards.length ? {} : { hinweis: 'Noch keine Stempelkarte angelegt.' }),
    gesamt: { teilnehmendeKundenkonten: int(t.members) ?? 0, prämienBereit: int(t.rewardsReady) ?? 0, eingelöstGesamt: int(t.redeemedTotal) ?? 0,
      eingelöstLetzte30Tage: int(t.redeemed30) ?? 0 },
    planwerte: Object.fromEntries(settingsFields(d.settings)),
    teilnahmebedingungen: d.hasTerms ? 'eigener Text hinterlegt' : 'noch Entwurf (kein eigener Text)',
    kostenLetzte30Tage: { prämienkosten: money(int(k.costCents) ?? num(k.costCents)), plan: money(num(k.plannedCostCents) === null ? null : Math.round(num(k.plannedCostCents)!)),
      treueErlös: money(num(k.loyaltyRevenueCents) === null ? null : Math.round(num(k.loyaltyRevenueCents)!)),
      deckung: ({ green: 'gedeckt', yellow: 'knapp', red: 'nicht gedeckt', none: 'keine Kosten' } as Record<string, string>)[String(k.coverage)] ?? '–',
      ...(num(k.redemptionRate) !== null ? { istEinlösequote12Monate: percentText(k.redemptionRate, 100) } : {}) },
    regelnDesProgramms: 'Es sammeln nur Kundenkonten mit Bestellungen über die Webseite; gezählt wird bei Abholung/Lieferung; Karten werden nicht gelöscht, nur ausgeschaltet; höchstens 10 aktive Karten.',
  };
}

// ---------------------------------------------------------------------------------------------
// Prompt and tools
// ---------------------------------------------------------------------------------------------
export const LOYALTY_SYSTEM_PROMPT = [
  'Du bist Usta, der Assistent eines Gastronomiebetriebs, hier für das Treueprogramm: digitale Stempelkarten (z. B. „10× Köfte = 1× Köfte gratis“), keine Punkte. Du antwortest ausschließlich anhand der Ergebnisse deiner Werkzeuge.',
  'loyalty_program liest die Karten (Nummer L…) mit Regeln und Anzahlen, die Planwerte und die Kosten der letzten 30 Tage; catalog_search findet Produkte (P…) und Kategorien (K…).',
  'Vorschlagen: propose_stamp_card legt eine Karte an (card leer) oder ändert eine (card = L…): Name, Beschreibung, Stempel bis zur Prämie (2 bis 100), Prämie, was zählt, Stück oder Bestellung, an/aus; nur Felder, die sich ändern. propose_loyalty_plan ändert die Planwerte (Einlösequote, Kostenbudget, Netto-Umsatz je Monat).',
  'Karten werden nie gelöscht, nur ausgeschaltet. Filter wie Zahlart, Mindestwarenwert oder Zeitfenster und weitere Prämien zur Wahl stellt die Person unter Marketing → Treueprogramm ein. Die Teilnahmebedingungen sind ein Rechtstext: den schreibt und ändert die Person dort selbst.',
  CHANGE_RULES,
  USTA_ANSWER_FORMAT,
].join('\n');

const EMPTY_INPUT = { type: 'object', properties: {}, required: [], additionalProperties: false };
export const LOYALTY_PROGRAM_TOOL: AgentTool = {
  name: 'loyalty_program',
  description: 'Liest die Stempelkarten (Nummer L…) mit Regeln und Anzahlen (sammelnde Kundenkonten, offene Stempel, Prämien bereit, eingelöst), die Planwerte und die Treuekosten der letzten 30 Tage. Nur Anzahlen, keine Kunden. Ändert nichts.',
  inputSchema: EMPTY_INPUT,
};
const KEEP = 'Leer: bleibt.';
export const PROPOSE_STAMP_CARD_TOOL: AgentTool = {
  name: 'propose_stamp_card',
  description: 'Schlägt eine neue Stempelkarte vor (card leer) oder eine Änderung an einer Karte L… (als Karte; geändert wird erst nach „Bestätigen“). Nur Felder angeben, die sich ändern.',
  inputSchema: {
    type: 'object',
    properties: {
      card: { type: 'string', description: 'L… zum Ändern, leer für eine neue Karte.' },
      name: { type: 'string', description: `Name, z. B. Köfte-Karte (bis 80 Zeichen). ${KEEP}` },
      description: { type: 'string', description: `Beschreibung im Shop (bis 200 Zeichen), „-“ zum Entfernen. ${KEEP}` },
      stampsRequired: { type: 'string', description: `Stempel bis zur Prämie, 2 bis 100. ${KEEP}` },
      reward: { type: 'string', description: `Prämie: Nummer P… aus catalog_search. ${KEEP}` },
      countsMode: { type: 'string', enum: ['unchanged', 'all_products', 'only'], description: 'all_products: jedes Produkt zählt; only: nur counts; unchanged: bleibt.' },
      counts: { type: 'array', items: { type: 'string' }, description: 'Bei only: Nummern P… und K…, sonst leer.' },
      countUnit: { type: 'string', enum: ['unchanged', 'item', 'order'], description: 'item: je Stück ein Stempel; order: je Bestellung; unchanged: bleibt.' },
      active: { type: 'string', enum: ['unchanged', 'on', 'off'], description: 'Karte an oder aus; unchanged: bleibt.' },
    },
    required: ['card', 'name', 'description', 'stampsRequired', 'reward', 'countsMode', 'counts', 'countUnit', 'active'],
    additionalProperties: false,
  },
};
export const PROPOSE_LOYALTY_PLAN_TOOL: AgentTool = {
  name: 'propose_loyalty_plan',
  description: 'Schlägt neue Planwerte des Treueprogramms vor (als Karte; erst nach „Bestätigen“). Nur Felder angeben, die sich ändern.',
  inputSchema: {
    type: 'object',
    properties: {
      redemptionRate: { type: 'string', description: `Geplante Einlösequote in Prozent, 10 bis 100 (z. B. 80). ${KEEP}` },
      budgetPercent: { type: 'string', description: `Kostenbudget in % vom Netto-Umsatz, 0 bis 20 (z. B. 2). ${KEEP}` },
      netRevenue: { type: 'string', description: `Geplanter Netto-Umsatz je Monat in Euro, „keiner“ zum Entfernen. ${KEEP}` },
    },
    required: ['redemptionRate', 'budgetPercent', 'netRevenue'],
    additionalProperties: false,
  },
};
export const LOYALTY_READ_TOOLS: readonly AgentTool[] = [LOYALTY_PROGRAM_TOOL, CATALOG_SEARCH_TOOL];
export const LOYALTY_PROPOSE_TOOLS: readonly AgentTool[] = [PROPOSE_STAMP_CARD_TOOL, PROPOSE_LOYALTY_PLAN_TOOL];
export const loyaltyTools = (access: ChangeAccess): AgentTool[] => access === 'propose' ? [...LOYALTY_READ_TOOLS, ...LOYALTY_PROPOSE_TOOLS] : [...LOYALTY_READ_TOOLS];

// ---------------------------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------------------------
const NEW_CARD: Snapshot = { name: '', description: null, countUnit: 'item', stampsRequired: null, rewardProductId: null, rewardChoiceProductIds: [],
  allProducts: false, qualifyingProductIds: [], qualifyingCategories: [], orderTypes: null, paymentMethods: null, minOrderCents: null,
  oneOrderPerDay: false, timeFrom: null, timeUntil: null, plannedUnitsPerMonth: null, isActive: true };

function cardDraft(input: Obj, data: LoyaltyData, run: ChangeRun<LoyaltyData>): ChangeProposal | string {
  const ref = plainInput(input.card).toUpperCase();
  const existing = ref ? data.cards.find(c => c.ref === ref) ?? null : null;
  if (ref && !existing) return 'Diese Karte gibt es nicht. Nimm eine Nummer L… aus loyalty_program.';
  if (existing && run.proposals.some(p => isObj(p.call.args.p_card) && p.call.args.p_card.id === existing.id)) return 'Für diese Karte gibt es in dieser Antwort schon einen Vorschlag.';
  const s: Snapshot = { ...(existing ? existing.snapshot : NEW_CARD) };
  const name = modelText(run, input.name, 80), description = modelText(run, input.description, 200);
  if (name === null) return 'Der Name ist zu lang (höchstens 80 Zeichen).';
  if (description === null) return 'Die Beschreibung ist zu lang (höchstens 200 Zeichen).';
  if (name) s.name = name;
  if (description) s.description = /^[-–]$/.test(description) ? null : description;
  const stamps = plainInput(input.stampsRequired);
  if (stamps) { const n = parseWhole(stamps); if (n === null || n < 2 || n > 100) return 'stampsRequired: 2 bis 100.'; s.stampsRequired = n; }
  const reward = plainInput(input.reward);
  if (reward) {
    const hit = catalogRef(data.catalog, reward);
    if (!hit || hit.kind !== 'product' || hit.item.archived) return 'reward: eine Nummer P… eines Produkts aus catalog_search.';
    s.rewardProductId = hit.item.id;
  }
  if (input.countsMode === 'all_products') {
    s.allProducts = true; s.qualifyingProductIds = [];
    s.qualifyingCategories = cats(s.qualifyingCategories).filter(x => x.exclude);
  } else if (input.countsMode === 'only') {
    const refs = Array.isArray(input.counts) ? input.counts : [];
    if (!refs.length || refs.length > 50) return 'Bei only: counts mit einer bis 50 Nummern P… oder K… aus catalog_search.';
    const products: string[] = [], categories: Array<{ categoryId: string; exclude: boolean }> = [];
    for (const r of refs) {
      const hit = catalogRef(data.catalog, r);
      if (!hit) return `${plainInput(r) || 'Eine Nummer'} gibt es nicht. Nimm Nummern aus catalog_search.`;
      if (hit.kind === 'product' && !products.includes(hit.item.id)) products.push(hit.item.id);
      if (hit.kind === 'category' && !categories.some(x => x.categoryId === hit.item.id)) categories.push({ categoryId: hit.item.id, exclude: false });
    }
    s.allProducts = false; s.qualifyingProductIds = products;
    s.qualifyingCategories = [...categories, ...cats(s.qualifyingCategories).filter(x => x.exclude && !categories.some(c => c.categoryId === x.categoryId))];
  }
  if (input.countUnit === 'item' || input.countUnit === 'order') s.countUnit = input.countUnit;
  if (input.active === 'on' || input.active === 'off') s.isActive = input.active === 'on';
  if (!existing) {
    if (!s.name || s.stampsRequired === null || !s.rewardProductId) return 'Eine neue Karte braucht name, stampsRequired und reward.';
    if (input.countsMode !== 'all_products' && input.countsMode !== 'only') return 'Eine neue Karte braucht countsMode (all_products oder only).';
  }
  if (s.isActive === true && (!existing || existing.snapshot.isActive !== true) && data.cards.filter(c => c.snapshot.isActive === true).length >= 10) {
    return 'Es sind schon 10 Karten aktiv (das Höchste). Erst eine andere ausschalten.';
  }
  const rows = rowsOf(data.catalog, existing ? existing.snapshot : null, s);
  if (existing && !rows.length) return 'So ist die Karte schon eingestellt. Nichts zu ändern.';
  return { area: 'loyalty', kind: existing ? 'loyalty.card.update' : 'loyalty.card.create', title: existing ? 'Stempelkarte ändern' : 'Neue Stempelkarte',
    subject: String(s.name), rows, call: { fn: 'usta_save_loyalty_card_v1', args: { p_card: { id: existing?.id ?? null, ...s }, p_expected: existing ? existing.snapshot : null } } };
}

function planDraft(input: Obj, data: LoyaltyData, run: ChangeRun<LoyaltyData>): ChangeProposal | string {
  if (run.proposals.some(p => p.kind === 'loyalty.settings')) return 'Für die Planwerte gibt es in dieser Antwort schon einen Vorschlag.';
  const s: Snapshot = { ...data.settings };
  const rate = plainInput(input.redemptionRate), budget = plainInput(input.budgetPercent), revenue = plainInput(input.netRevenue);
  if (rate) {
    const q = parseDecimal(rate);
    const pct = q === null ? null : q > 1 ? q : Math.round(q * 1e6) / 1e4;
    if (pct === null || !Number.isInteger(pct) || pct < 10 || pct > 100) return 'redemptionRate: 10 bis 100 Prozent, ganze Prozent.';
    s.plannedRedemptionRate = pct / 100;
  }
  if (budget) { const b = parseDecimal(budget); if (b === null || b > 20) return 'budgetPercent: 0 bis 20, höchstens zwei Nachkommastellen.'; s.costBudgetPercent = b; }
  if (revenue) {
    const none = /^(keine[nr]?|leer|-|–|nicht gesetzt)$/i.test(revenue);
    const cents = none ? null : parseEuro(revenue.replace(/\.(?=\d{3}\b)/g, ''));
    if (!none && (cents === null || cents < 1)) return 'netRevenue: Betrag in Euro über 0, oder „keiner“.';
    s.plannedNetRevenueCents = cents;
  }
  const before = settingsFields(data.settings), after = settingsFields(s);
  const rows = after.flatMap(([label, value], i) => before[i][1] !== value ? [{ label, before: before[i][1], after: value }] : []);
  if (!rows.length) return 'So sind die Planwerte schon eingestellt. Nichts zu ändern.';
  return { area: 'loyalty', kind: 'loyalty.settings', title: 'Planwerte ändern', subject: 'Treueprogramm', rows,
    call: { fn: 'usta_save_loyalty_settings_v1', args: { p_settings: s, p_expected: data.settings } } };
}

export const LOYALTY_SPEC: ChangeAreaSpec<LoyaltyData> = {
  area: 'loyalty',
  system: LOYALTY_SYSTEM_PROMPT,
  tools: loyaltyTools,
  proposeTools: LOYALTY_PROPOSE_TOOLS.map(t => t.name),
  parse: raw => loyaltyOf(raw),
  outOfCalls: 'Dafür müsste ich mehr nachlesen, als ich pro Frage darf. Bitte frag enger, z. B. nach einer Karte.',
  async runTool(call, run, input) {
    const data = await run.data();
    if (call.name === LOYALTY_PROGRAM_TOOL.name) return programForModel(data);
    if (call.name === CATALOG_SEARCH_TOOL.name) return catalogSearch(data.catalog, input.query);
    const draft = call.name === PROPOSE_STAMP_CARD_TOOL.name ? cardDraft(input, data, run)
      : call.name === PROPOSE_LOYALTY_PLAN_TOOL.name ? planDraft(input, data, run) : 'Dieses Werkzeug gibt es nicht.';
    return typeof draft === 'string' ? fail(draft) : propose(run, draft);
  },
};

export const answerLoyaltyQuestion = (options: ChangeQuestion): Promise<ChangeResult> => answerChangeQuestion(LOYALTY_SPEC, options);
