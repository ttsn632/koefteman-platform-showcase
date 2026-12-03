// Client for the tenant-scoped, audited upselling RPCs (migration 202610231601, docs/UPSELLING.md). The admin page
// Marketing -> Upselling uses exactly these calls, so an API or AI client with a member's JWT has the same capabilities.
import { formatEuro } from '@koefteman/database/product-labels';

export type UpsellStep = 'product' | 'add' | 'cart' | 'checkout';
export const UPSELL_STEPS: readonly UpsellStep[] = ['product', 'add', 'cart', 'checkout'];
export const STEP_LABELS: Record<UpsellStep, string> = { product: 'Im Produktfenster', add: 'Beim Hinzufügen', cart: 'Im Warenkorb', checkout: 'Vor dem Bezahlen' };
export const STEP_HINTS: Record<UpsellStep, string> = {
  product: '„Zum Menü machen“: das Menü, das mit dem Produkt als Hauptgericht beginnt.',
  add: 'Direkt nachdem ein Produkt im Warenkorb gelandet ist, z. B. „Dazu ein Ayran?“.',
  cart: 'Im geöffneten Warenkorb, passend zu dem, was schon darin liegt.',
  checkout: 'An der Kasse über der Zahlung, als letzte Gelegenheit.',
};
// What the shop shows when a rule has no headline of its own (apps/ordering/src/upsell.ts).
export const DEFAULT_HEADLINES: Record<UpsellStep, string> = { product: 'ALS MENÜ', add: 'Dazu …?', cart: 'Passt dazu: …', checkout: 'Noch … dazu?' };

// shown, accepted, extraCents: the rule's numbers since it was created (extra revenue priced by the server).
// missingDefaults: the suggested product has a required option group without a preselection, so the shop skips it.
export type UpsellRule = {
  id: string; name: string; step: UpsellStep; headline: string | null; triggerProductId: string | null; triggerCategoryId: string | null;
  suggestProductId: string | null; isActive: boolean; createdAt: string; shown: number; accepted: number; extraCents: number; missingDefaults: boolean;
};
// What the form edits; id null for a rule that is not saved yet.
export type UpsellRuleForm = Omit<UpsellRule, 'id' | 'createdAt' | 'shown' | 'accepted' | 'extraCents' | 'missingDefaults'> & { id: string | null };
export type UpsellState = { isEnabled: boolean; canEdit: boolean; rules: UpsellRule[] };
export type CatalogItem = { id: string; name: string };

export const MAX_RULES = 50;
export const MISSING_DEFAULTS_HINT = 'Wird nicht vorgeschlagen, bis jede Pflicht-Optionsgruppe des Produkts eine vorausgewählte Option hat.';
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const id = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
function rule(raw: any): UpsellRule | null {
  if (!raw || typeof raw.id !== 'string' || !UPSELL_STEPS.includes(raw.step)) return null;
  return {
    id: raw.id, name: text(raw.name), step: raw.step, headline: id(raw.headline), triggerProductId: id(raw.triggerProductId),
    triggerCategoryId: id(raw.triggerCategoryId), suggestProductId: id(raw.suggestProductId), isActive: raw.isActive === true,
    createdAt: text(raw.createdAt), shown: count(raw.shown), accepted: count(raw.accepted), extraCents: count(raw.extraCents),
    missingDefaults: raw.missingDefaults === true,
  };
}

export function toUpsellState(raw: any): UpsellState {
  return {
    isEnabled: raw?.isEnabled !== false, canEdit: raw?.canEdit === true,
    rules: Array.isArray(raw?.rules) ? raw.rules.map(rule).filter((r: UpsellRule | null): r is UpsellRule => r !== null) : [],
  };
}

export function newRuleForm(step: UpsellStep): UpsellRuleForm {
  return { id: null, name: '', step, headline: null, triggerProductId: null, triggerCategoryId: null, suggestProductId: null, isActive: true };
}
export function ruleForm(r: UpsellRule): UpsellRuleForm {
  const { createdAt: _c, shown: _s, accepted: _a, extraCents: _e, missingDefaults: _m, ...form } = r;
  return form;
}

// The first problem of the form in German, or null. Same rules as save_upsell_rule_v1.
export function ruleProblem(form: UpsellRuleForm, rules: UpsellRule[], menuIds: ReadonlySet<string>): string | null {
  const name = form.name.trim();
  if (!name || name.length > 80) return 'Bitte einen Namen mit höchstens 80 Zeichen eingeben.';
  if ((form.headline ?? '').trim().length > 120) return 'Die Überschrift darf höchstens 120 Zeichen lang sein.';
  if (form.triggerProductId && form.triggerCategoryId) return 'Bitte entweder ein Produkt oder eine Kategorie als Auslöser wählen.';
  if (form.step === 'product') {
    if (form.triggerProductId && menuIds.has(form.triggerProductId)) return 'Ein Menü öffnet den Menü-Dialog; wähle ein Hauptgericht als Auslöser.';
    if (form.suggestProductId && !menuIds.has(form.suggestProductId)) return 'Im Produktfenster wird ein Menü vorgeschlagen.';
  } else {
    if (!form.suggestProductId) return 'Bitte das Produkt wählen, das vorgeschlagen wird.';
    if (menuIds.has(form.suggestProductId)) return 'Menüs werden im Produktfenster vorgeschlagen („Zum Menü machen“).';
    if (form.suggestProductId === form.triggerProductId) return 'Das vorgeschlagene Produkt ist schon der Auslöser.';
  }
  if (form.id === null && rules.length >= MAX_RULES) return `Höchstens ${MAX_RULES} Regeln pro Betrieb.`;
  return null;
}

// "Jedes Produkt", "Köfte Classic" or "Kategorie Köfte".
export function triggerText(r: Pick<UpsellRuleForm, 'triggerProductId' | 'triggerCategoryId'>, products: CatalogItem[], categories: CatalogItem[]) {
  if (r.triggerProductId) return products.find(p => p.id === r.triggerProductId)?.name ?? 'Unbekanntes Produkt';
  if (r.triggerCategoryId) return `Kategorie ${categories.find(c => c.id === r.triggerCategoryId)?.name ?? '—'}`;
  return 'Jedes Produkt';
}
export function suggestionText(r: Pick<UpsellRuleForm, 'step' | 'suggestProductId'>, products: CatalogItem[]) {
  if (!r.suggestProductId) return r.step === 'product' ? 'das passende Menü mit der größten Ersparnis' : '—';
  return products.find(p => p.id === r.suggestProductId)?.name ?? 'Unbekanntes Produkt';
}

// "12× angezeigt · 3× angenommen (25 %) · 7,50 € Mehrumsatz".
export function statsText(r: Pick<UpsellRule, 'shown' | 'accepted' | 'extraCents'>) {
  const rate = r.shown > 0 ? ` (${Math.round((r.accepted / r.shown) * 100)} %)` : '';
  return `${r.shown}× angezeigt · ${r.accepted}× angenommen${rate} · ${formatEuro(r.extraCents)} Mehrumsatz`;
}
export function totals(rules: UpsellRule[]) {
  return rules.reduce((sum, r) => ({ shown: sum.shown + r.shown, accepted: sum.accepted + r.accepted, extraCents: sum.extraCents + r.extraCents }), { shown: 0, accepted: 0, extraCents: 0 });
}

export function upsellError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.';
  if (error.code === '23514') return `Höchstens ${MAX_RULES} Regeln pro Betrieb.`;
  if (error.code === 'P0002') return 'Diese Regel gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '22023') {
    if (error.message === 'not a menu') return 'Im Produktfenster wird ein Menü vorgeschlagen.';
    if (error.message === 'menu not allowed') return 'Menüs werden nur im Produktfenster vorgeschlagen, und ein Menü ist dort kein Auslöser.';
    if (error.message === 'unknown product' || error.message === 'unknown category') return 'Ein gewähltes Produkt oder eine Kategorie gibt es nicht mehr. Bitte neu laden.';
    return 'Die Regel ist ungültig. Bitte Name, Auslöser und Vorschlag prüfen.';
  }
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(upsellError(error));
  return data;
}

export async function loadUpsell(db: RpcClient, tenantId: string): Promise<UpsellState | null> {
  const { data, error } = await db.rpc('get_upsell_rules_v1', { p_tenant_id: tenantId });
  return error ? null : toUpsellState(data);
}
// The rules after saving and the saved rule (null if the answer does not list it).
export async function saveUpsellRule(db: RpcClient, tenantId: string, form: UpsellRuleForm): Promise<UpsellState & { saved: UpsellRule | null }> {
  const data = await call(db, 'save_upsell_rule_v1', {
    p_tenant_id: tenantId, p_source: 'admin_ui',
    p_rule: { id: form.id, name: form.name.trim(), step: form.step, headline: form.headline?.trim() || null, triggerProductId: form.triggerProductId,
      triggerCategoryId: form.triggerCategoryId, suggestProductId: form.suggestProductId, isActive: form.isActive },
  });
  const state = toUpsellState(data);
  return { ...state, saved: state.rules.find(r => r.id === data?.savedId) ?? null };
}
// "Regel gespeichert." and, when the shop cannot suggest the saved rule's product, why.
export function savedText(saved: UpsellRule | null) {
  return saved?.missingDefaults ? `Regel gespeichert. ${MISSING_DEFAULTS_HINT}` : 'Regel gespeichert.';
}
export async function deleteUpsellRule(db: RpcClient, tenantId: string, ruleId: string) {
  return toUpsellState(await call(db, 'delete_upsell_rule_v1', { p_tenant_id: tenantId, p_rule_id: ruleId, p_source: 'admin_ui' }));
}
export async function setUpsellEnabled(db: RpcClient, tenantId: string, enabled: boolean) {
  return toUpsellState(await call(db, 'set_upsell_enabled_v1', { p_tenant_id: tenantId, p_enabled: enabled, p_source: 'admin_ui' }));
}
