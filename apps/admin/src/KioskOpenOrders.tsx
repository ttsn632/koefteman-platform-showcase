// The Theke's strip of kiosk orders to be paid at the counter (docs/KIOSK.md, "An der Kasse bezahlen"): the customer
// ordered at the kiosk and comes to the counter with their number. "Bar" or "Karte" takes the payment
// (settle_kiosk_order_v1): the order is confirmed, goes to the kitchen and HelloCash, and its till receipt prints as
// after a Theke sale. "Karte" sends the total to the Theke's Solo and pays only once SumUp confirmed it (KioskCardSheet.tsx;
// manual "Karte bezahlt" only without a ready Solo); while that card payment is open, "Bar" and "Storno" wait.
// "Storno" cancels an open order (cancel_kiosk_order_v1).
// Below them the kiosk's card payments it could not finish (list_kiosk_checkout_issues_v1): paid at SumUp but not booked,
// or still unclear after 2 minutes, with time, amount and lines. An unclear one is asked at SumUp again (at once, then
// after 30 s, doubling up to 5 minutes) and booked once paid (/api/kiosk/checkout/resolve); "Buchen" tries a paid one
// again; "Erledigt" (kiosk_checkout_handled_v1) once staff dealt with it by hand, only for a paid one or one that never
// reached SumUp (a checkout still running at SumUp may still be paid) or can no longer be queried there (not found, no
// SumUp credentials, the Solo no longer the kiosk's): that one is not asked again. Nothing shows while there is none.
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatMoney } from './counterModel';
import KioskCardSheet from './KioskCardSheet';
import { readKioskCardHeld } from './kioskCounterCard';
import { kickReceipts } from './orderActions';
import { printThekeReceipt } from './thekePrint';
import Button from './ui/Button';

// The open kiosk orders are read every 5 seconds (and right after a payment).
export const KIOSK_OPEN_POLL_MS = 5000;
const RECHECK_FIRST_MS = 30_000;
const RECHECK_MAX_MS = 5 * 60_000;
type OpenOrder = { id: string; order_number: number; total_cents: number; created_at: string };
type Issue = {
  id: string; kioskId: string; idempotencyKey: string; kioskName: string; createdAt: string; totalCents: number; state: 'paid' | 'open'; canHandle: boolean; unqueryable: boolean;
  lines: { name: string; quantity: number; options: string[] }[];
};
type Resolved = { status?: string; booked?: boolean; orderNumber?: number; problem?: string };

const clock = (iso: string) => new Date(iso).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const lineText = (l: Issue['lines'][number]) => `${l.quantity}× ${l.name}${l.options.length ? ` (${l.options.join(', ')})` : ''}`;

// The admin Worker with the staff session (as the Theke's SumUp calls).
async function resolveCall(db: any, tenantId: string, issue: Issue): Promise<Resolved> {
  const { data } = await db.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch('/api/kiosk/checkout/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ tenantId, kioskId: issue.kioskId, idempotencyKey: issue.idempotencyKey, source: 'admin_ui' }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'SumUp-Abfrage fehlgeschlagen.');
  return payload as Resolved;
}

export default function KioskOpenOrders({ db, tenantId }: { db: any; tenantId: string }) {
  const [orders, setOrders] = useState<OpenOrder[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [cardFor, setCardFor] = useState<OpenOrder | null>(null);

  const [issues, setIssues] = useState<Issue[]>([]);
  const checking = useRef(false);
  // When an unclear payment is asked at SumUp next: at once, then after 30 s, doubling up to 5 minutes.
  const recheck = useRef(new Map<string, { at: number; waitMs: number }>());

  const load = useCallback(async () => {
    const [r, i] = await Promise.all([
      db.from('orders').select('id,order_number,total_cents,created_at').eq('tenant_id', tenantId).eq('channel', 'kiosk')
        .eq('status', 'new').eq('payment_status', 'pending').order('created_at'),
      db.rpc('list_kiosk_checkout_issues_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' }),
    ]);
    if (!r?.error) setOrders(Array.isArray(r?.data) ? r.data : []);
    if (i?.error) return;
    const next: Issue[] = Array.isArray(i?.data) ? i.data : [];
    setIssues(next);
    for (const id of recheck.current.keys()) if (!next.some(x => x.id === id)) recheck.current.delete(id);
    // An unclear payment is never left behind: SumUp is asked again (and the order booked once paid), one round at a time.
    const now = Date.now();
    const open = next.filter(x => x.state === 'open' && !x.unqueryable && (recheck.current.get(x.id)?.at ?? 0) <= now);
    if (!open.length || checking.current) return;
    checking.current = true;
    try {
      const answers = await Promise.all(open.map(x => resolveCall(db, tenantId, x).catch(() => null)));
      open.forEach(x => {
        const waitMs = Math.min(RECHECK_MAX_MS, (recheck.current.get(x.id)?.waitMs ?? RECHECK_FIRST_MS / 2) * 2);
        recheck.current.set(x.id, { at: Date.now() + waitMs, waitMs });
      });
      if (answers.some(a => a && a.status !== 'pending')) await load();
    } finally { checking.current = false; }
  }, [db, tenantId]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, KIOSK_OPEN_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  async function paid(o: OpenOrder, method: 'cash' | 'card') {
    kickReceipts(db, tenantId);
    void printThekeReceipt(db, tenantId, o.id, { orderNumber: o.order_number, totalCents: o.total_cents, pay: method });
    await load();
  }
  async function settleCash(o: OpenOrder) {
    setBusy(o.id); setError('');
    const r = await db.rpc('settle_kiosk_order_v1', { p_tenant_id: tenantId, p_order_id: o.id, p_payment_method: 'cash', p_source: 'admin_ui' });
    setBusy(null);
    if (r.error) { setError(r.error.message ?? 'Kassieren fehlgeschlagen.'); return; }
    await paid(o, 'cash');
  }
  async function cancel(o: OpenOrder) {
    setBusy(o.id); setError('');
    const r = await db.rpc('cancel_kiosk_order_v1', { p_order_id: o.id, p_source: 'admin_ui' });
    setBusy(null);
    if (r.error) { setError(r.error.message ?? 'Storno fehlgeschlagen.'); return; }
    await load();
  }

  async function book(x: Issue) {
    setBusy(x.id); setError('');
    try {
      const r = await resolveCall(db, tenantId, x);
      if (r.booked) kickReceipts(db, tenantId);
      else if (r.status === 'successful') setError(r.problem === 'amount_mismatch'
        ? 'Der bezahlte Betrag passt nicht zur Bestellung. Bitte in der SumUp-App prüfen.'
        : 'Buchen fehlgeschlagen. Bitte die Bestellung an der Theke eingeben und „Erledigt“ tippen.');
      else if (r.status === 'pending') setError('SumUp meldet die Zahlung noch als offen.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'SumUp-Abfrage fehlgeschlagen.');
    }
    setBusy(null);
    await load();
  }
  async function handled(x: Issue) {
    setBusy(x.id); setError('');
    const r = await db.rpc('kiosk_checkout_handled_v1', { p_tenant_id: tenantId, p_checkout_id: x.id, p_source: 'admin_ui' });
    setBusy(null);
    if (r.error) { setError(r.error.message ?? 'Speichern fehlgeschlagen.'); return; }
    await load();
  }

  if (!orders.length && !issues.length && !error && !cardFor) return null;
  return <section className="theke-kiosk" aria-label="Kiosk: an der Kasse zahlen">
    <strong className="theke-kiosk-title">Kiosk · an der Kasse zahlen</strong>
    {orders.map(o => { const cardOpen = cardFor?.id === o.id || !!readKioskCardHeld(tenantId, o.id); return <span key={o.id} className="theke-kiosk-order">
      <span>Nr. {o.order_number} · {formatMoney(o.total_cents)}{cardOpen && ' · Kartenzahlung offen'}</span>
      <Button size="sm" busy={busy === o.id} disabled={cardOpen} onClick={() => void settleCash(o)}>Bar</Button>
      <Button size="sm" variant="secondary" disabled={busy === o.id} onClick={() => { setError(''); setCardFor(o); }}>Karte</Button>
      <Button size="sm" variant="ghost" disabled={busy === o.id || cardOpen} onClick={() => void cancel(o)}>Storno</Button>
    </span>; })}
    {issues.map(x => <span key={x.id} className="theke-kiosk-order theke-kiosk-issue">
      <span>
        <strong>{x.state === 'paid' ? 'Kartenzahlung bezahlt, nicht gebucht'
          : x.unqueryable ? 'Kartenzahlung nicht mehr prüfbar – bitte im SumUp-Konto prüfen'
            : x.canHandle ? 'Kartenzahlung unklar' : 'Kartenzahlung unklar – noch nicht bestätigt'}</strong>
        {' · '}{clock(x.createdAt)} · {x.kioskName} · {formatMoney(x.totalCents)}
        <small className="theke-kiosk-lines">{x.lines.map(lineText).join(' · ')}</small>
      </span>
      <Button size="sm" busy={busy === x.id} onClick={() => void book(x)}>{x.state === 'paid' ? 'Buchen' : 'Prüfen'}</Button>
      {x.canHandle && <Button size="sm" variant="ghost" disabled={busy === x.id} onClick={() => void handled(x)}>Erledigt</Button>}
    </span>)}
    {error && <span className="theke-kiosk-error" role="alert">{error}</span>}
    {cardFor && <KioskCardSheet db={db} tenantId={tenantId} order={cardFor} onClose={() => setCardFor(null)}
      onPaid={() => { const o = cardFor; setCardFor(null); void paid(o, 'card'); }} />}
  </section>;
}
