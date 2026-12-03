import { useEffect, useRef, useState } from 'react';
import { supabase } from './main';
import { mergeLiveOrderRow } from './orderDisplay';
import { fetchDrinkProductIds } from './orderActions';
import { creditDiscount, LIVE_ORDER_LIMIT, type Order, type OrderDiscount, type OrderItem } from './orderModel';
import { readOrders } from './orderReads';
import { useConnectionHealth } from './useNewOrderAlerts';

const BASE_ITEM_COLUMNS = 'id,order_id,product_id,product_name,quantity,options,line_total_cents,preparation_note,loyalty_reward:loyalty_stamp_redemptions(card_name)';
// removed_options ("ohne X", migration 202611092101) only once the database has it: without the column the items load as
// before (PostgREST 42703), so the boards keep working whichever ships first.
const ITEM_COLUMNS = `${BASE_ITEM_COLUMNS},removed_options`;
const isMissingColumn = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === '42703' || /removed_options/.test(error.message ?? ''));
const DISCOUNT_COLUMNS = 'order_id,source,label,code,discount_cents,delivery_discount_cents';

// The tenant's latest 150 orders, kept current by realtime plus a 3 s poll, a refresh on focus and the changes other
// tabs broadcast. Every board and the overview read orders this way; `key` names the realtime channel per screen.
// Read through list_orders_v1 (orderReads.ts): customer data masked in the Vorführ-Modus and for a seller.
// With the items come the order's discounts (promotion_redemptions, and the credit it used from
// customer_credit_entries). Without items (the overview) the order rows come
// with an empty item list.
export function useLiveOrders(tenantId: string, key: string, { withItems = true }: { withItems?: boolean } = {}) {
  const db = supabase as any;
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [realtimeStatus, setRealtimeStatus] = useState<string | null>(null);
  const [lastPollOkAt, setLastPollOkAt] = useState<number | null>(null);
  const [lastPollFailedAt, setLastPollFailedAt] = useState<number | null>(null);
  const health = useConnectionHealth(realtimeStatus, lastPollOkAt, lastPollFailedAt);
  const loadRef = useRef<(silent?: boolean) => Promise<void>>(async () => {});
  // Whether a product is a drink (isDrinkCategory), kept for the screen's lifetime so the 3 s poll reads products and
  // categories only for products it has not seen yet. A failed read is not kept: those items count as food until it works.
  const drinkCache = useRef(new Map<string, boolean>());

  async function load(silent = false) {
    if (!db) return;
    if (!silent) setLoading(true);
    setError('');
    const a = await readOrders(db, tenantId, '*', { limit: LIVE_ORDER_LIMIT });
    if (a.error) { setError(a.error.message ?? 'Bestellungen konnten nicht geladen werden.'); setLastPollFailedAt(Date.now()); if (!silent) setLoading(false); return; }
    const base = (a.data ?? []) as any[];
    const ids = base.map((o: any) => o.id);
    let itemRows: OrderItem[] = [];
    let discountRows: OrderDiscount[] = [];
    let itemsOk = true;
    if (withItems && ids.length) {
      const items = (columns: string) => db.from('order_items').select(columns).eq('tenant_id', tenantId).in('order_id', ids).order('created_at');
      const [first, c, d] = await Promise.all([
        items(ITEM_COLUMNS),
        db.from('promotion_redemptions').select(DISCOUNT_COLUMNS).eq('tenant_id', tenantId).in('order_id', ids).order('created_at'),
        db.from('customer_credit_entries').select('order_id,amount_cents').eq('tenant_id', tenantId).eq('kind', 'redemption').in('order_id', ids),
      ]);
      const b = isMissingColumn(first.error) ? await items(BASE_ITEM_COLUMNS) : first;
      const failed = b.error ?? c.error ?? d.error;
      if (failed) { itemsOk = false; setError(failed.message); setLastPollFailedAt(Date.now()); }
      else { itemRows = b.data ?? []; discountRows = [...(c.data ?? []), ...(d.data ?? []).map(creditDiscount)]; }
    }
    const unknown = [...new Set(itemRows.map(i => i.product_id).filter((id): id is string => !!id && !drinkCache.current.has(id)))];
    if (unknown.length) {
      const drinks = await fetchDrinkProductIds(db, tenantId, unknown);
      if (drinks) for (const id of unknown) drinkCache.current.set(id, drinks.has(id));
    }
    itemRows = itemRows.map(i => ({ ...i, is_drink: !!i.product_id && drinkCache.current.get(i.product_id) === true }));
    setOrders(base.map((o: any) => ({ ...o, order_items: itemRows.filter(i => i.order_id === o.id), discounts: discountRows.filter(d => d.order_id === o.id) })));
    if (itemsOk) setLastPollOkAt(Date.now());
    if (!silent) setLoading(false);
  }
  loadRef.current = load;

  useEffect(() => {
    void load();
    if (!db) return;
    const refresh = () => void loadRef.current(true);
    // Apply the orders row from realtime immediately (cancel → status cancelled drops off kitchen/delivery
    // via showsOnOpsBoard) and still reload for items and consistency.
    const onOrderChange = (payload: { eventType?: string; new?: Record<string, unknown> | null; old?: { id?: string } | null }) => {
      setOrders(prev => mergeLiveOrderRow(prev, payload));
      refresh();
    };
    const watch = db.channel(`ops-${tenantId}-${key}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `tenant_id=eq.${tenantId}` }, onOrderChange);
    const channel = (withItems ? watch.on('postgres_changes', { event: '*', schema: 'public', table: 'order_items', filter: `tenant_id=eq.${tenantId}` }, refresh) : watch)
      .subscribe((status: string) => setRealtimeStatus(status));
    const poll = window.setInterval(refresh, 3000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const syncChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`koefteman-orders-${tenantId}`) : null;
    if (syncChannel) syncChannel.onmessage = refresh;
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
      syncChannel?.close();
      void db.removeChannel(channel);
    };
  }, [tenantId, key, withItems]);

  return { orders, loading, error, setError, reload: (silent = true) => loadRef.current(silent), health };
}
