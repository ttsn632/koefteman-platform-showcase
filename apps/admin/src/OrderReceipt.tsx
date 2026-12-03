// The cash-register receipt of an order in the order detail (docs/BELEGE_KASSE.md): whether it is booked, its number,
// a test receipt or not, and the digital receipt as link and QR code to show the customer at the handover (a QR code
// on a screen is a valid electronic receipt). Read through order_receipt_v1 (owners, admins and staff; drivers for
// deliveries); read again when the order's status or payment changes and every few seconds while a receipt is on its
// way.
import { useEffect, useState } from 'react';
import { orderReceiptView, type OrderReceipt as Receipt } from './receiptModel';
import StatusBadge from './ui/StatusBadge';

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }> };
type Data = { enabled: boolean; receipts: Receipt[] };
const POLL_MS = 8000;
const POLL_ROUNDS = 30;

export default function OrderReceipt({ db, tenantId, orderId, revision }: { db: RpcClient | null; tenantId: string; orderId: string; revision: string }) {
  const [data, setData] = useState<{ key: string; value: Data | null } | null>(null);
  const [round, setRound] = useState(0);
  const key = `${orderId}:${revision}`;
  useEffect(() => { setRound(0); }, [key]);
  useEffect(() => {
    if (!db) return;
    let live = true;
    void Promise.resolve(db.rpc('order_receipt_v1', { p_tenant_id: tenantId, p_order_id: orderId })).then(
      r => { if (live) setData({ key, value: r.error ? null : r.data as Data }); }, () => { if (live) setData({ key, value: null }); });
    return () => { live = false; };
  }, [db, tenantId, orderId, key, round]);
  const value = data?.key === key ? data.value : null;
  const onTheWay = value?.receipts.some(r => r.status === 'pending' || r.status === 'sending') ?? false;
  useEffect(() => {
    if (!onTheWay || round >= POLL_ROUNDS) return;
    const t = window.setTimeout(() => setRound(n => n + 1), POLL_MS);
    return () => window.clearTimeout(t);
  }, [onTheWay, round]);
  const view = orderReceiptView(value);
  if (!view) return null;
  return <div className="order-receipt" aria-label="Kassenbeleg">
    {view.lines.map(line => <div className="order-receipt-line" key={line.id}>
      <span>{line.title}{line.facts ? ` · ${line.facts}` : ''}</span>
      <StatusBadge tone={line.badge.tone}>{line.badge.label}</StatusBadge>
      {line.message && <small>{line.message}</small>}
    </div>)}
    {(view.link || view.qr) && <div className="order-receipt-digital">
      {view.qr && <img src={view.qr} alt="QR-Code des digitalen Belegs" width={132} height={132} />}
      {view.link && <a href={view.link} target="_blank" rel="noreferrer noopener">Digitalen Beleg öffnen</a>}
      <small>Zum Vorzeigen: Der Kunde scannt den Code und bekommt seinen Beleg.</small>
    </div>}
    {view.signature && view.signature.lines.length > 0 && <details className="order-receipt-tse"><summary>TSE-Daten</summary>
      <dl>{view.signature.lines.map((l, i) => <div key={i}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl></details>}
  </div>;
}
