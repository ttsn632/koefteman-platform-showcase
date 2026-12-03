// The VAT contained in an order's total, per rate, in the order detail (docs/MWST_AUSWEIS.md). The numbers are the
// database's (get_order_vat_breakdown_v1), the same the customer saw on the confirmation and in the e-mail.
import { useEffect, useState } from 'react';
import { parseVatBreakdown, vatRateLabel, type VatBreakdown } from '@koefteman/orders/vat';
import { money } from './orderModel';

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }> };

// null: the order's rates are unknown (placed before they were recorded) or could not be read.
export async function loadOrderVat(db: RpcClient, tenantId: string, orderId: string): Promise<VatBreakdown | null> {
  const { data, error } = await db.rpc('get_order_vat_breakdown_v1', { p_tenant_id: tenantId, p_order_id: orderId });
  return error ? null : parseVatBreakdown(data);
}

export function OrderVatRows({ breakdown }: { breakdown: VatBreakdown | null }) {
  if (!breakdown || !breakdown.rates.length) return <p className="order-vat order-vat-plain">inkl. MwSt.</p>;
  return <dl className="order-vat" aria-label="Enthaltene Mehrwertsteuer">{breakdown.rates.map(r => <div key={r.rate}><dt>{vatRateLabel(r.rate)}</dt><dd>{money(r.vatCents)}</dd></div>)}</dl>;
}

// Read again when the order's total changes; nothing is shown until the first answer.
export default function OrderVat({ db, tenantId, orderId, totalCents }: { db: RpcClient | null; tenantId: string; orderId: string; totalCents: number }) {
  const [state, setState] = useState<{ key: string; breakdown: VatBreakdown | null } | null>(null);
  const key = `${orderId}:${totalCents}`;
  useEffect(() => {
    if (!db) return;
    let live = true;
    void loadOrderVat(db, tenantId, orderId).then(breakdown => { if (live) setState({ key, breakdown }); });
    return () => { live = false; };
  }, [db, tenantId, key]);
  if (!state || state.key !== key) return null;
  return <OrderVatRows breakdown={state.breakdown} />;
}
