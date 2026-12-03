// The orders as every staff screen reads them (Bestellungen, Küche, Lieferungen, Theke, overview, new-order alarm, ⌘K
// search): list_orders_v1 (202612021902_demo_mode.sql), never public.orders directly. The database masks the customer
// data there in the Vorführ-Modus and for a seller (docs/VORFUEHRMODUS.md), so no screen can show a real value by
// mistake. The answer is rows of public.orders, so columns, filters and order are chosen as on the table.
//
// Until that migration is applied (PostgREST PGRST202: no such function) the table is read as before: without the
// migration there is neither a Vorführ-Modus nor a seller, so nothing would be masked anyway, and the boards keep working
// whichever ships first. Only when get_tenant_demo_mode_v1 is absent too, or says this person sees real data: otherwise
// (masked, or not readable) the read error is passed on and nothing unmasked is shown.
// openOnly (the new-order alarm): only new orders and ready deliveries not yet seen, oldest first, chosen before the limit.
export type OrderRead = { ids?: readonly string[]; since?: string; until?: string; limit?: number; openOnly?: boolean };
type Result = { data: unknown; error: { code?: string; message?: string } | null };
// A PostgREST query on rows of public.orders (supabase-js filter builder): the part this module needs.
export type OrdersQuery = PromiseLike<Result> & {
  select(columns: string): OrdersQuery; eq(column: string, value: unknown): OrdersQuery; in(column: string, values: readonly unknown[]): OrdersQuery;
  gte(column: string, value: unknown): OrdersQuery; lt(column: string, value: unknown): OrdersQuery; or(filter: string): OrdersQuery;
  order(column: string, options?: { ascending?: boolean }): OrdersQuery; limit(count: number): OrdersQuery; maybeSingle(): OrdersQuery;
};
export type OrdersDb = { rpc(name: string, args: Record<string, unknown>): OrdersQuery; from(table: string): OrdersQuery };

export const DEFAULT_ORDER_LIMIT = 150;
export const MAX_ORDER_LIMIT = 5000;

const OPEN_ORDERS = 'status.eq.new,and(order_type.eq.delivery,status.eq.ready,delivery_seen_at.is.null)';

const missingFunction = (error: Result['error']) => error?.code === 'PGRST202';

async function tableAllowed(db: OrdersDb, tenantId: string): Promise<boolean> {
  const mode = await db.rpc('get_tenant_demo_mode_v1', { p_tenant_id: tenantId });
  if (mode.error) return missingFunction(mode.error);
  return !!mode.data && typeof mode.data === 'object' && (mode.data as { masked?: unknown }).masked === false;
}

// refine: further filters on the rows (.or(…), .eq(…)); the newest come first (openOnly: the oldest).
export async function readOrders(db: OrdersDb, tenantId: string, columns: string, read: OrderRead = {},
  refine: (query: OrdersQuery) => OrdersQuery = q => q): Promise<Result> {
  const limit = read.limit ?? DEFAULT_ORDER_LIMIT;
  const first = await refine(db.rpc('list_orders_v1', {
    p_tenant_id: tenantId, p_order_ids: read.ids ?? null, p_since: read.since ?? null, p_until: read.until ?? null, p_limit: limit,
    p_open_only: read.openOnly ?? false,
  }).select(columns));
  if (!missingFunction(first.error) || !await tableAllowed(db, tenantId)) return first;
  let table = db.from('orders').select(columns).eq('tenant_id', tenantId);
  if (read.ids) table = table.in('id', read.ids);
  if (read.since) table = table.gte('created_at', read.since);
  if (read.until) table = table.lt('created_at', read.until);
  if (read.openOnly) table = table.or(OPEN_ORDERS);
  const ascending = !!read.openOnly;
  return refine(table.order('created_at', { ascending }).order('id', { ascending }).limit(limit));
}

// One order by id (a ticket read back from the order), or null data when it is not visible.
export async function readOrder(db: OrdersDb, tenantId: string, columns: string, orderId: string): Promise<Result> {
  const r = await readOrders(db, tenantId, columns, { ids: [orderId], limit: 1 });
  if (r.error) return r;
  return { data: Array.isArray(r.data) ? r.data[0] ?? null : null, error: null };
}

// The customer values of an order row (columns of public.orders). A realtime change carries the stored row, unmasked:
// the boards take only the operational fields from it and leave these to the next read through list_orders_v1.
export const CUSTOMER_ORDER_FIELDS = ['customer_name', 'customer_email', 'customer_phone', 'delivery_address', 'notes',
  'contact_email_key', 'contact_phone_key'] as const;

// Printing: a ticket built in the browser (the PassPRNT Küchenbon with its Fahrer-Bon) carries the stored values, not
// the masked ones of the boards: paper is for the kitchen and the driver (docs/VORFUEHRMODUS.md). Read straight from
// public.orders, which every printing role reads (orders_member_select); a seller has no read and never prints. When
// the read fails the ticket prints with what the board has.
const TICKET_CUSTOMER_COLUMNS = 'customer_name,customer_phone,delivery_address,notes';
type TableDb = { from?(table: string): { select(columns: string): { eq(column: string, value: unknown): { eq(column: string, value: unknown): { maybeSingle(): PromiseLike<Result> } } } } };
export async function withStoredCustomerFields<T extends { id: string }>(db: TableDb, tenantId: string, order: T): Promise<T> {
  if (typeof db.from !== 'function') return order;
  try {
    const r = await db.from('orders').select(TICKET_CUSTOMER_COLUMNS).eq('tenant_id', tenantId).eq('id', order.id).maybeSingle();
    return !r.error && r.data && typeof r.data === 'object' ? { ...order, ...(r.data as Partial<T>) } : order;
  } catch {
    return order;
  }
}
