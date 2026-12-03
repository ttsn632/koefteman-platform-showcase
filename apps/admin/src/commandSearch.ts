// The records of the ⌘K palette, read the way the pages read them: the latest orders like the boards (useLiveOrders),
// the products like Sortiment, receipts with list_accounting_documents_v1 and customers with list_customers_v1 (its
// own server-side search). Each list only for a role whose page shows it; RLS and the RPCs decide again. One failed
// list does not hide the others.
import { DEFAULT_QUERY, toCustomerList } from './customerModel';
import type { CustomerHit, OrderHit, PaletteRecords, ProductHit, ReceiptHit } from './commandPaletteModel';
import { productPrice } from './optionGroupModel';
import { isManager, type Role, type View } from './roleModel';
import { readOrders, type OrdersDb } from './orderReads';

type Result = PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
type Query = Result & { eq(column: string, value: unknown): Query; order(column: string, options?: { ascending?: boolean }): Query; limit(count: number): Query };
export type PaletteDb = { from(table: string): { select(columns: string): Query }; rpc(name: string, args: Record<string, unknown>): Result };

export type PaletteSource = {
  loadRecords: () => Promise<{ records: PaletteRecords; failed: string[] }>;
  searchCustomers?: (query: string) => Promise<CustomerHit[]>;
};

const ORDER_COLUMNS = 'id,order_number,customer_name,status,order_type,channel,total_cents,created_at';

async function rows<T>(result: Result): Promise<T> {
  const { data, error } = await result;
  if (error) throw new Error(error.message ?? 'refused');
  return data as T;
}

export function paletteSource(db: PaletteDb, tenantId: string, role: Role | null | undefined, allowed: readonly View[]): PaletteSource {
  const manager = isManager(role);
  async function loadRecords() {
    const records: PaletteRecords = {};
    const failed: string[] = [];
    const lists: Promise<void>[] = [];
    const read = (label: string, load: () => Promise<void>) => lists.push(load().catch(() => { failed.push(label); }));
    if (allowed.includes('orders')) read('Bestellungen', async () => {
      // Through list_orders_v1 (orderReads.ts): the names masked in the Vorführ-Modus and for a seller.
      records.orders = await rows<OrderHit[]>(readOrders(db as unknown as OrdersDb, tenantId, ORDER_COLUMNS, { limit: 150 }));
    });
    if (allowed.includes('products')) read('Produkte', async () => {
      const [products, internal] = await Promise.all([
        rows<(ProductHit & { selling_price_gross_cents: number | null })[]>(db.from('products').select('id,name,price_cents,selling_price_gross_cents').eq('tenant_id', tenantId).order('sort_order').order('name')),
        // SKU and EAN are internal fields, readable by owners and admins only.
        manager ? rows<{ product_id: string; sku: string | null; ean: string | null }[]>(db.rpc('product_internal_fields_v1', { p_tenant_id: tenantId })).catch(() => []) : [],
      ]);
      const codes = new Map((internal ?? []).map(i => [i.product_id, i]));
      records.products = (products ?? []).map(p => ({ id: p.id, name: p.name, price_cents: productPrice(p), sku: codes.get(p.id)?.sku ?? null, ean: codes.get(p.id)?.ean ?? null }));
    });
    if (manager && allowed.includes('documents')) read('Belege', async () => {
      const result = await rows<{ documents: ReceiptHit[] }>(db.rpc('list_accounting_documents_v1', { p_tenant_id: tenantId, p_status: null, p_limit: 200, p_before: null, p_before_id: null }));
      records.receipts = result?.documents ?? [];
    });
    await Promise.all(lists);
    return { records, failed };
  }
  const searchCustomers = manager && allowed.includes('customers')
    // Only the three rows the palette shows; the RPC logs the read like the Kunden page's search.
    ? async (query: string) => toCustomerList(await rows(db.rpc('list_customers_v1', { p_tenant_id: tenantId, p_search: query.trim(), p_kind: DEFAULT_QUERY.kind,
      p_newsletter: DEFAULT_QUERY.newsletter, p_sort: DEFAULT_QUERY.sort, p_limit: 3, p_offset: 0, p_source: 'admin_ui' }))).customers
    : undefined;
  return { loadRecords, searchCustomers };
}
