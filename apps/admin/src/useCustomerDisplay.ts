// Kundendisplay (docs/KUNDENDISPLAY.md): the Theke publishes its current cart for the displays paired to it
// (publish_customer_display_v1). Called once from Counter.tsx; everything else of the Theke stays as it is.
// Only what customerDisplayModel.displayStateFromCounter keeps leaves the Theke: never the name, phone or notes. On
// "Danke" the sale's order id goes along, for the database to add the digital receipt's QR link (the display never sees
// the id). "Danke" ends after THANKS_SECONDS or at once when the next sale starts (an item in the cart, or a product
// opened in the configurator). Live mitschauen: the product or menu open in the configurator goes along as "building"
// (customerDisplayDraft.displayBuilding), every choice as it is tapped; publishQueue keeps a series of taps to a few
// requests, one at a time, and always sends the last state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from './main';
import { THANKS_SECONDS, counterKey, displayStateFromCounter, type CounterSnapshot } from './customerDisplayModel';
import { publishQueue, type PublishQueue } from './customerDisplayDraft';

type Last = { orderId: string; orderNumber: number } | null;
type Input = Omit<CounterSnapshot, 'thanksOrderNumber' | 'thanksOrderId'> & { tenantId: string; last: Last };

// While a sale is open the state is sent again now and then, so a display does not take it for a closed Theke (30 min).
const HEARTBEAT_MS = 5 * 60 * 1000;
const randomId = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

export function useCustomerDisplay({ tenantId, cart, when, payOpen, last, building = null }: Input) {
  const db = supabase as any;
  const key = useMemo(() => counterKey(typeof localStorage === 'undefined' ? null : localStorage, tenantId, randomId), [tenantId]);
  const [displays, setDisplays] = useState<number | null>(null);
  // "Danke! Deine Nr. …" only for a sale booked here while this Theke is open, and only a counter sale (not a phone order).
  const [thanks, setThanks] = useState<{ orderId: string; orderNumber: number } | null>(null);
  const seenOrder = useRef(last?.orderId ?? null);
  useEffect(() => {
    const id = last?.orderId ?? null;
    if (!id || id === seenOrder.current) return;
    seenOrder.current = id;
    setThanks(when === 'now' && last && last.orderNumber > 0 ? { orderId: id, orderNumber: last.orderNumber } : null);
  }, [last?.orderId]); // eslint-disable-line react-hooks/exhaustive-deps
  const started = cart.length > 0 || !!building;
  useEffect(() => { if (started) setThanks(null); }, [started]);
  useEffect(() => {
    if (thanks === null) return;
    const timer = setTimeout(() => setThanks(null), THANKS_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [thanks]);

  const state = displayStateFromCounter({
    cart, when, payOpen, building, thanksOrderNumber: thanks?.orderNumber ?? null, thanksOrderId: thanks?.orderId ?? null,
  });
  const json = JSON.stringify(state);
  const latest = useRef(json);
  latest.current = json;

  const send = useCallback(async (body: string) => {
    if (!db) return;
    const { data, error } = await db.rpc('publish_customer_display_v1', {
      p_tenant_id: tenantId, p_counter_key: key, p_state: JSON.parse(body), p_source: 'admin_ui',
    });
    // Without the migration (or offline) the Theke works as before; the display just is not updated.
    if (!error && typeof data === 'number') setDisplays(data);
  }, [db, tenantId, key]);

  const queue = useRef<PublishQueue | null>(null);
  useEffect(() => {
    const q = publishQueue(send);
    queue.current = q;
    q.push(latest.current);
    return () => { q.stop(); if (queue.current === q) queue.current = null; };
  }, [send]);
  useEffect(() => { queue.current?.push(json); }, [json]);
  const refresh = useCallback(async () => { queue.current?.flush(); }, []);
  useEffect(() => {
    if (state.phase === 'idle') return;
    const timer = setInterval(() => { void refresh(); }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [state.phase, refresh]);

  return { counterKey: key, displays, refresh };
}
