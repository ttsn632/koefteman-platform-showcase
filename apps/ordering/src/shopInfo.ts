// The shop header info line (v2): opening text, pickup and delivery time and the shop address. Every part comes from
// the tenant's own settings (Einstellungen) and is left out while it is not set; nothing here is a placeholder.
import type { OpeningHour } from './orderAcceptance';

export type ShopInfo = {
  hours: OpeningHour[];
  address: string | null;
  pickupMinutes: number | null;
  deliveryMinutes: number | null;
  deliveryEnabled: boolean | null;
};
export type ShopInfoItem = { icon: 'clock' | 'pickup' | 'delivery' | 'address'; text: string };

export const NO_SHOP_INFO: ShopInfo = { hours: [], address: null, pickupMinutes: null, deliveryMinutes: null, deliveryEnabled: null };

const minutes = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

// Delivery minutes only count while delivery is switched on; the address is the street line, as in the prototype.
export function shopInfoItems(info: ShopInfo, opening: string | null): ShopInfoItem[] {
  const items: ShopInfoItem[] = [];
  if (opening) items.push({ icon: 'clock', text: opening });
  if (info.pickupMinutes) items.push({ icon: 'pickup', text: `Abholung ca. ${info.pickupMinutes} Min.` });
  if (info.deliveryEnabled && info.deliveryMinutes) items.push({ icon: 'delivery', text: `Lieferung ca. ${info.deliveryMinutes} Min.` });
  if (info.address) items.push({ icon: 'address', text: info.address });
  return items;
}

type QueryResult = { data: unknown; error: unknown };
type Query = PromiseLike<QueryResult> & { eq(column: string, value: unknown): Query; maybeSingle(): PromiseLike<QueryResult> };
type Client = { from(table: string): { select(columns: string): Query } };

// Public reads (active tenant). A failed read only drops its own parts. Without the wait-time columns (database not
// migrated yet) the address is still read on its own.
export async function loadShopInfo(supabase: Client, tenantId: string): Promise<ShopInfo> {
  const tenantRow = (columns: string) => supabase.from('tenants').select(columns).eq('id', tenantId).maybeSingle();
  const [tenant, hours, delivery] = await Promise.all([
    tenantRow('address_line1, pickup_minutes, delivery_minutes'),
    supabase.from('tenant_opening_hours').select('weekday, is_closed, opens_at, closes_at').eq('tenant_id', tenantId),
    supabase.from('tenant_delivery_settings').select('is_enabled').eq('tenant_id', tenantId).maybeSingle(),
  ]);
  const row = (tenant.error ? (await tenantRow('address_line1')).data : tenant.data) as Record<string, unknown> | null;
  return {
    hours: !hours.error && Array.isArray(hours.data) ? hours.data as OpeningHour[] : [],
    address: text(row?.address_line1),
    pickupMinutes: minutes(row?.pickup_minutes),
    deliveryMinutes: minutes(row?.delivery_minutes),
    deliveryEnabled: delivery.error ? null : (delivery.data as { is_enabled?: unknown } | null)?.is_enabled === true,
  };
}
