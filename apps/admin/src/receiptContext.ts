// The context of a receipt job (docs/BELEGE_KASSE.md): what order_receipt_job_context_v1 returns, turned into what the
// register module needs. The receipt lines are built by the industry-neutral core (@koefteman/orders/receipt); lines
// the core refuses become the reason (code and German sentence), never a receipt.
import type { ReceiptContext, ReceiptRow } from '@koefteman/integrations/hellocash-receipts';
import { RECEIPT_ERROR_MESSAGES, ReceiptError, receiptLines, type ReceiptItemInput } from '@koefteman/orders/receipt';
import { parseVatBreakdown } from '@koefteman/orders/vat';

export type ReceiptJobContext = {
  order: { id: string; orderNumber: string; status: string; paymentMethod: string; paymentStatus: string; totalCents: number; deliveryFeeCents: number; discountCents: number } | null;
  items?: ReceiptItemInput[];
  vat?: unknown;
  articles?: Record<string, string>;
  sale?: ReceiptRow | null;
  cancellation?: ReceiptRow | null;
  companyId?: string | null;
};

export function receiptContext(raw: ReceiptJobContext): ReceiptContext {
  const order = raw.order;
  let lines: ReceiptContext['lines'];
  try {
    lines = order ? receiptLines({ items: raw.items ?? [], deliveryFeeCents: order.deliveryFeeCents, discountCents: order.discountCents,
      totalCents: order.totalCents, vat: parseVatBreakdown(raw.vat) }) : [];
  } catch (error) {
    if (!(error instanceof ReceiptError)) throw error;
    lines = { error: error.code, message: RECEIPT_ERROR_MESSAGES[error.code] };
  }
  return { order, lines, articles: raw.articles ?? {}, sale: raw.sale ?? null, cancellation: raw.cancellation ?? null, companyId: raw.companyId ?? null };
}
