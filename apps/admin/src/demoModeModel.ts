// Vorführ-Modus (docs/VORFUEHRMODUS.md): the restaurant's switch that masks customer data on every staff screen, and
// the seller (Verkäufer), who always sees masked data. The masking itself happens in the database (list_orders_v1 and
// the customer views, 202612021902_demo_mode.sql); the admin only shows the switch and the banner, so nobody films a
// real name thinking the mode is on. Same RPCs an API client would call (get_/set_tenant_demo_mode_v1).
type Db = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string; hint?: string } | null }> };

// enabled: the switch; masked: what the caller sees (the switch, or always for a seller); canChange: an owner of an active
// restaurant.
export type DemoMode = { enabled: boolean; masked: boolean; canChange: boolean; updatedAt: string | null };
export const DEMO_MODE_OFF: DemoMode = { enabled: false, masked: false, canChange: false, updatedAt: null };

export const DEMO_MODE_TITLE = 'Vorführ-Modus';
export const DEMO_BANNER_TEXT = 'Vorführ-Modus an: Kundendaten sind unkenntlich. Umsatz, Bestellungen und Abläufe bleiben sichtbar.';
export const SELLER_BANNER_TEXT = 'Nur ansehen: Kundendaten sind unkenntlich, Änderungen sind nicht möglich.';
export const CUSTOMER_DISPLAY_BADGE = 'Vorführ-Modus';

export function parseDemoMode(raw: unknown): DemoMode | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.enabled !== 'boolean') return null;
  return { enabled: v.enabled, masked: v.masked === true || v.enabled, canChange: v.canChange === true,
    updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : null };
}

// The banner for the caller: the seller's own (always on), the switch's, or none.
export function demoBanner(mode: DemoMode | null, seller: boolean): string | null {
  if (seller) return SELLER_BANNER_TEXT;
  return mode?.enabled ? DEMO_BANNER_TEXT : null;
}

// null: not read (no migration yet, no network): the admin shows no banner and the boards read as the database says.
export async function loadDemoMode(db: Db, tenantId: string): Promise<DemoMode | null> {
  const { data, error } = await db.rpc('get_tenant_demo_mode_v1', { p_tenant_id: tenantId });
  return error ? null : parseDemoMode(data);
}

export function demoModeError(error: { code?: string; hint?: string }): string {
  if (error.hint === 'owner_only' || error.code === '42501') return 'Nur Inhaber eines aktiven Betriebs schalten den Vorführ-Modus.';
  return 'Der Vorführ-Modus konnte nicht geändert werden. Bitte erneut versuchen.';
}

export async function setDemoMode(db: Db, tenantId: string, enabled: boolean): Promise<{ mode: DemoMode | null; error: string | null }> {
  const { data, error } = await db.rpc('set_tenant_demo_mode_v1', { p_tenant_id: tenantId, p_enabled: enabled, p_source: 'admin_ui' });
  if (error) return { mode: null, error: demoModeError(error) };
  return { mode: parseDemoMode(data), error: null };
}
