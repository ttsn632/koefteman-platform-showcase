// Upselling in the shop (migration 202610231601, docs/UPSELLING.md): at most one suggestion per step, from the rules the
// restaurant keeps in the admin. The server picks the suggestion, prices it (price_cart, or the menu offer for "Zum Menü
// machen") and counts it as shown; the shop reports the line it added for a suggestion, which the server prices again.
// The shop never computes or sends a price of its own.
import { useEffect, useRef, useState } from 'react';
import { orderItem } from './loyalty';

type Line = Parameters<typeof orderItem>[0];
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

// product: product window ("Zum Menü machen"); add: right after adding a product; cart: the open cart; checkout: before paying.
export type UpsellStep = 'product' | 'add' | 'cart' | 'checkout';
// needsOptions: accepting opens the product window (required options) or the menu dialog; priceCents is then the price
// with the preselected options or the menu's offer. savingsCents and leadItemId: menus only.
export type UpsellSuggestion = {
  impressionId: string; ruleId: string; step: UpsellStep; headline: string | null; kind: 'menu' | 'product';
  productId: string; productName: string; imageUrl: string | null; priceCents: number; needsOptions: boolean;
  savingsCents: number; leadItemId: string | null;
};
// A suggestion taken that still needs the product window or the menu dialog: reported once that line is added.
export type PendingUpsell = { impressionId: string; productId: string };

const STEPS: readonly UpsellStep[] = ['product', 'add', 'cart', 'checkout'];
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

// get_upsell_suggestion_v1's answer, or null (nothing to suggest, rate limited, malformed).
export function parseSuggestion(raw: unknown): UpsellSuggestion | null {
  const s = raw as any;
  if (!s || typeof s !== 'object' || !text(s.impressionId) || !text(s.ruleId) || !text(s.productId) || !STEPS.includes(s.step)) return null;
  if ((s.kind !== 'menu' && s.kind !== 'product') || !Number.isInteger(s.priceCents) || s.priceCents < 0) return null;
  if (s.kind === 'menu' && !text(s.leadItemId)) return null;
  return {
    impressionId: s.impressionId, ruleId: s.ruleId, step: s.step, headline: text(s.headline), kind: s.kind, productId: s.productId,
    productName: text(s.productName) ?? '', imageUrl: text(s.imageUrl), priceCents: s.priceCents, needsOptions: s.needsOptions === true,
    savingsCents: Number.isInteger(s.savingsCents) ? s.savingsCents : 0, leadItemId: s.kind === 'menu' ? s.leadItemId : null,
  };
}

// productId: the product of the product window or the product just added. null when there is nothing (or no answer).
export async function loadSuggestion(db: Rpc, tenantId: string, step: UpsellStep, cart: readonly Line[], productId: string | null = null): Promise<UpsellSuggestion | null> {
  try {
    const { data, error } = await db.rpc('get_upsell_suggestion_v1', { p_tenant_id: tenantId, p_step: step, p_items: cart.map(orderItem), p_product_id: productId });
    return error ? null : parseSuggestion(data);
  } catch { return null; }
}

// The line added for a suggestion, as the order sends it. Fire and forget: the numbers must never block the cart.
export async function acceptSuggestion(db: Rpc, tenantId: string, impressionId: string, line: Line): Promise<boolean> {
  try {
    const { data, error } = await db.rpc('accept_upsell_suggestion_v1', { p_tenant_id: tenantId, p_impression_id: impressionId, p_item: orderItem(line) });
    return !error && (data as { accepted?: unknown } | null)?.accepted === true;
  } catch { return false; }
}

// The pending suggestion this added line answers, or null.
export function pendingFor(pending: PendingUpsell | null, productId: string) {
  return pending && pending.productId === productId ? pending : null;
}

// The suggestion's line; the restaurant's headline wins.
export function suggestionTitle(s: Pick<UpsellSuggestion, 'step' | 'headline' | 'productName'>) {
  if (s.headline) return s.headline;
  if (s.step === 'add') return `Dazu ${s.productName}?`;
  if (s.step === 'checkout') return `Noch ${s.productName} dazu?`;
  return `Passt dazu: ${s.productName}`;
}

// The openings of a view (the cart, the checkout), counted while rendering so the first render of an opening already
// has its number; take() runs once per opening (the product just added).
export function useVisits<T>(open: boolean, take: () => T): { n: number; data: T | null } {
  const ref = useRef<{ open: boolean; n: number; data: T | null }>({ open: false, n: 0, data: null });
  if (open && !ref.current.open) ref.current = { open: true, n: ref.current.n + 1, data: take() };
  else if (!open && ref.current.open) ref.current = { ...ref.current, open: false };
  return ref.current;
}

// One suggestion per step and visit: asked once when key changes to a new non-null value (the product window opened, a
// product added, the cart opened, the checkout shown), with the cart as it is then; null while it is not shown. After
// dismiss() (taken or "Nein, danke") nothing more is shown until the next visit.
export function useUpsell(db: Rpc | null, tenantId: string | undefined, step: UpsellStep, key: string | null, cart: readonly Line[], productId: string | null = null) {
  const [loaded, setLoaded] = useState<{ key: string; suggestion: UpsellSuggestion | null; dismissed: boolean }>({ key: '', suggestion: null, dismissed: false });
  const cartRef = useRef(cart); cartRef.current = cart;
  useEffect(() => {
    if (!key || !db || !tenantId) return;
    let live = true;
    void loadSuggestion(db, tenantId, step, cartRef.current, productId).then(suggestion => { if (live) setLoaded({ key, suggestion, dismissed: false }); });
    return () => { live = false; };
  }, [key, db, tenantId]);
  const current = key !== null && loaded.key === key && !loaded.dismissed ? loaded.suggestion : null;
  return { suggestion: current, dismiss: () => setLoaded(state => ({ ...state, dismissed: true })) };
}
