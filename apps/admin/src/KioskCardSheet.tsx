// "Karte" for an open kiosk order (or an online order paid by card) at the counter (kioskCounterCard.ts): the total goes to the Theke's Solo, the sheet
// waits for SumUp, and only a confirmed payment of exactly the total pays the order (settle_kiosk_order_v1 with the
// checkout's key): confirmed, kitchen, HelloCash. Declined or cancelled at the Solo: nothing is booked, the order stays
// open. Without a ready Solo: the Theke's manual flow (amount on the terminal, "Karte bezahlt"). Used by the Theke's strip
// (KioskOpenOrders.tsx) and by "Karte kassiert" in Bestellungen (Operations.tsx).
import { useCallback, useEffect, useRef, useState } from 'react';
import { money as formatMoney } from './orderModel';
import {
  KIOSK_CARD_POLL_MS, KIOSK_CARD_UNCLEAR_MS, clearKioskCardHeld, kioskCardStep, kioskSettleMessage, newKioskCardKey, readKioskCardHeld,
  writeKioskCardHeld, type KioskCardHeld, type KioskCardStatus,
} from './kioskCounterCard';
import Button from './ui/Button';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';

export type KioskCardOrder = { id: string; order_number: number; total_cents: number; channel?: string | null };
export type KioskCardPaid = { status?: string; paymentMethod?: string; changed?: boolean; bound?: boolean };
type Phase = 'checking' | 'manual' | 'starting' | 'waiting' | 'booking' | 'declined' | 'unclear' | 'mismatch' | 'failed';

class DeskError extends Error { constructor(message: string, readonly code?: string, readonly httpStatus?: number) { super(message); } }

// The admin Worker's Theke routes (docs/SUMUP.md) with the staff session.
async function deskPost<T>(db: any, path: string, body: Record<string, unknown>): Promise<T> {
  const { data } = await db.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new DeskError('Bitte melde dich erneut an.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, source: 'admin_ui' }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new DeskError(typeof payload.error === 'string' ? payload.error : 'SumUp-Aktion fehlgeschlagen.', payload.code, response.status);
  return payload as T;
}

export default function KioskCardSheet({ db, tenantId, order, onClose, onPaid, pollMs = KIOSK_CARD_POLL_MS, unclearMs = KIOSK_CARD_UNCLEAR_MS }: {
  db: any; tenantId: string; order: KioskCardOrder; onClose: () => void; onPaid: (result: KioskCardPaid) => void;
  pollMs?: number; unclearMs?: number;
}) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelAsked = useRef(false);
  // The parent's latest callback (a running poll keeps the closure of its first render).
  const onPaidRef = useRef(onPaid);
  onPaidRef.current = onPaid;
  const total = order.total_cents;
  const amount = formatMoney(total);

  const stopPoll = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };

  const settle = useCallback(async (key: string | null) => {
    setPhase('booking'); setMessage('');
    const r = await db.rpc('settle_kiosk_order_v1', {
      p_tenant_id: tenantId, p_order_id: order.id, p_payment_method: 'card', p_source: 'admin_ui',
      ...(key ? { p_sumup_idempotency_key: key } : {}),
    });
    if (!alive.current) return;
    if (r.error) { setPhase(key ? 'failed' : 'manual'); setMessage(kioskSettleMessage(r.error)); return; }
    if (key) clearKioskCardHeld(tenantId, order.id);
    const result = (r.data ?? {}) as KioskCardPaid;
    if (result.changed === false && (key ? result.bound !== true : result.paymentMethod !== 'card')) {
      // Paid another way in the meantime (e.g. "Bar" or another Solo payment on another device) while this card was
      // charged: tell, never book twice.
      setPhase('failed');
      setMessage('Die Bestellung war schon bezahlt. Die Kartenzahlung bitte in der SumUp-App erstatten.');
      return;
    }
    onPaidRef.current(result);
  }, [db, tenantId, order.id]);

  const poll = useCallback(async (held: KioskCardHeld) => {
    stopPoll();
    let answer: KioskCardStatus = null;
    try {
      answer = await deskPost<KioskCardStatus>(db, '/api/sumup/checkout/status', { tenantId, idempotencyKey: held.key });
    } catch (e) {
      if (e instanceof DeskError && e.code === 'not_found') {
        // SumUp never got it: nothing can be charged, a new attempt may start.
        clearKioskCardHeld(tenantId, order.id);
        if (alive.current) { setPhase('declined'); setMessage('Zahlung am Solo nicht gestartet. Nicht gebucht.'); }
        return;
      }
    }
    if (!alive.current) return;
    const step = kioskCardStep(answer, total, Date.now() - held.startedAt, unclearMs);
    if (step === 'book') { await settle(held.key); return; }
    if (step === 'mismatch') {
      // Never booked; the payment is checked (and refunded) in the SumUp app, so the order is free again for "Bar".
      clearKioskCardHeld(tenantId, order.id);
      setPhase('mismatch');
      setMessage(`Am Solo bezahlt${typeof answer?.amountCents === 'number' ? ` (${formatMoney(answer.amountCents)})` : ''}, der Betrag passt nicht zur Bestellung. Nicht gebucht, bitte in der SumUp-App prüfen.`);
      return;
    }
    if (step === 'declined') {
      clearKioskCardHeld(tenantId, order.id);
      setPhase('declined'); setMessage('Zahlung abgelehnt oder abgebrochen. Nicht gebucht, die Bestellung bleibt offen.');
      return;
    }
    if (step === 'unclear') {
      setPhase('unclear'); setMessage('Status unklar – bitte am Solo prüfen, ob bezahlt. Nicht gebucht.');
      if (!cancelAsked.current) {
        cancelAsked.current = true;
        void deskPost(db, '/api/sumup/checkout/cancel', { tenantId, idempotencyKey: held.key }).catch(() => null);
      }
      return;
    }
    setPhase('waiting');
    timer.current = setTimeout(() => { void poll(held); }, pollMs);
  }, [db, tenantId, order.id, total, unclearMs, pollMs, settle]);

  const start = useCallback(async () => {
    setPhase('starting'); setMessage(''); cancelAsked.current = false;
    const held: KioskCardHeld = { key: newKioskCardKey(), orderId: order.id, amountCents: total, startedAt: Date.now() };
    // Kept before SumUp is asked: a reload asks this checkout again instead of charging a second time.
    writeKioskCardHeld(tenantId, held);
    try {
      const started = await deskPost<KioskCardStatus>(db, '/api/sumup/checkout', { tenantId, idempotencyKey: held.key, amountCents: total });
      if (!alive.current) return;
      if (started?.status === 'failed') {
        clearKioskCardHeld(tenantId, order.id);
        setPhase('declined'); setMessage('Zahlung am Solo nicht gestartet. Nicht gebucht.');
        return;
      }
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof DeskError && e.code === 'reader_not_ready') { clearKioskCardHeld(tenantId, order.id); setPhase('manual'); return; }
      if (e instanceof DeskError && e.httpStatus && e.httpStatus < 500) {
        // Refused before it reached the Solo (rights, reader busy, invalid): nothing charged.
        clearKioskCardHeld(tenantId, order.id);
        setPhase('declined'); setMessage(`${e.message} Nicht gebucht.`);
        return;
      }
      // No clear answer: the checkout may still have reached the Solo; ask its status, never start a second one.
    }
    void poll(held);
  }, [db, tenantId, order.id, total, poll]);

  useEffect(() => {
    alive.current = true;
    const held = readKioskCardHeld(tenantId, order.id);
    if (held) { setPhase('waiting'); void poll(held); }
    else {
      void deskPost<{ readerReady?: boolean }>(db, '/api/sumup/theke-status', { tenantId })
        .then(s => { if (!alive.current) return; if (s?.readerReady) void start(); else setPhase('manual'); })
        .catch(e => { if (alive.current) { setPhase('failed'); setMessage(e instanceof Error ? e.message : 'Solo-Status nicht abrufbar.'); } });
    }
    return () => { alive.current = false; stopPoll(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, order.id]);

  async function cancelAtSolo() {
    const held = readKioskCardHeld(tenantId, order.id);
    if (!held) return;
    setBusy(true);
    try {
      const r = await deskPost<KioskCardStatus>(db, '/api/sumup/checkout/cancel', { tenantId, idempotencyKey: held.key });
      if (r?.status !== 'cancelled' && alive.current) setMessage('Abbruch angefragt – das Solo antwortet noch.');
    } catch (e) {
      if (alive.current) setMessage(e instanceof Error ? e.message : 'Abbrechen fehlgeschlagen.');
    }
    if (alive.current) { setBusy(false); void poll(held); }
  }
  function notPaid() { clearKioskCardHeld(tenantId, order.id); onClose(); }
  function recheck() { const held = readKioskCardHeld(tenantId, order.id); if (held) { setPhase('waiting'); void poll(held); } }
  function retryBooking() { const held = readKioskCardHeld(tenantId, order.id); if (held) void settle(held.key); }

  // While the Solo may still charge the card, the sheet stays (the order would otherwise look payable in cash).
  const running = phase === 'checking' || phase === 'starting' || phase === 'waiting' || phase === 'booking';
  return <Sheet open onClose={() => { if (!running) onClose(); }} title={`Karte · Nr. ${order.order_number}`} subtitle={`${order.channel === 'online' ? 'Online' : 'Kiosk'} · ${amount}`}
    className="theke-sheet kiosk-card-sheet">
    {phase === 'checking' && <p className="theke-card-step">Solo wird geprüft …</p>}
    {phase === 'starting' && <p className="theke-card-step">Betrag geht aufs Solo …</p>}
    {phase === 'waiting' && <>
      <p className="theke-card-step">Warte auf Karte am Solo der Theke … Bitte Kunde {amount} zahlen lassen.</p>
      <Button variant="secondary" size="lg" busy={busy} onClick={() => void cancelAtSolo()}>Zahlung abbrechen</Button>
    </>}
    {phase === 'booking' && <p className="theke-card-step">Am Solo bezahlt – wird gebucht …</p>}
    {phase === 'manual' && <>
      <p className="theke-card-step">Kein Solo an der Theke bereit: {amount} am Kartenterminal eintippen, dann „Karte bezahlt“.</p>
      <Button size="lg" onClick={() => void settle(null)}>Karte bezahlt</Button>
      <Button variant="ghost" size="lg" onClick={onClose}>Abbrechen</Button>
    </>}
    {phase === 'declined' && <>
      <Button size="lg" onClick={() => void start()}>Erneut an Solo</Button>
      <Button variant="ghost" size="lg" onClick={onClose}>Schließen</Button>
    </>}
    {phase === 'unclear' && <>
      <Button size="lg" onClick={recheck}>Erneut prüfen</Button>
      <Button variant="secondary" size="lg" onClick={notPaid}>Nicht bezahlt (am Solo geprüft)</Button>
      <Button variant="ghost" size="lg" onClick={onClose}>Schließen</Button>
    </>}
    {phase === 'failed' && <>
      {readKioskCardHeld(tenantId, order.id) && <Button size="lg" onClick={retryBooking}>Erneut buchen</Button>}
      <Button variant="ghost" size="lg" onClick={onClose}>Schließen</Button>
    </>}
    {phase === 'mismatch' && <Button variant="ghost" size="lg" onClick={onClose}>Schließen</Button>}
    {message && <Notice tone={phase === 'declined' || phase === 'manual' ? 'warn' : 'danger'}>{message}</Notice>}
  </Sheet>;
}
