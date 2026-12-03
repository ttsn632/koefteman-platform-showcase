// Admin-side helpers for the delivery settings (get_delivery_settings_v1, save_delivery_settings_v1).
// The database validates the whole configuration, checks the role, saves it in one transaction and audits it;
// these only turn the form into a request and the server's error reasons into texts. Limits are only stated in the
// server's error message, never repeated here.
export type DeliveryZone = {
  id: string;
  name: string;
  delivery_fee_cents: number;
  minimum_order_cents: number;
  is_active: boolean;
  sort_order: number;
  postal_codes: string[];
};
export type DeliverySettings = { is_enabled: boolean; zones: DeliveryZone[] };
export type ZoneForm = { id: string; name: string; postal_codes: string; delivery_fee: string; minimum_order: string; is_active: boolean };
export type DeliveryError = { code?: string; message?: string; details?: string | null };

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: DeliveryError | null }> };

export function euros(cents: number) {
  const value = (cents ?? 0) / 100;
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace('.', ',');
}

// "2,50", "2.5", "2 €" -> 250; empty -> 0; anything else -> null (never silently 0).
export function parseAmount(value: string) {
  const text = value.replace(/€/g, '').trim();
  if (text === '') return 0;
  if (!/^\d{1,7}([.,]\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text.replace(',', '.')) * 100);
}

// Postal codes separated by commas, semicolons or line breaks; spaces stay inside a code ("W1D 3QF").
export function postalCodes(value: string) {
  return [...new Set(value.split(/[,;\n]/).map(code => code.trim()).filter(Boolean))];
}

export function toForm(settings: DeliverySettings): { isEnabled: boolean; zones: ZoneForm[] } {
  return {
    isEnabled: settings.is_enabled,
    zones: settings.zones.map(zone => ({
      id: zone.id, name: zone.name, postal_codes: zone.postal_codes.join(', '),
      delivery_fee: euros(zone.delivery_fee_cents), minimum_order: euros(zone.minimum_order_cents), is_active: zone.is_active,
    })),
  };
}

function zoneLabel(zones: ZoneForm[], position: number | undefined) {
  if (!position) return 'Ein Liefergebiet';
  const name = zones[position - 1]?.name.trim();
  return `Liefergebiet ${position}${name ? ` („${name}“)` : ''}`;
}

// The p_settings payload, or the first amount that is not a number.
export function buildRequest(tenantId: string, isEnabled: boolean, zones: ZoneForm[]) {
  const settings: Omit<DeliveryZone, 'sort_order'>[] = [];
  for (const [index, zone] of zones.entries()) {
    const fee = parseAmount(zone.delivery_fee);
    if (fee === null) return { request: null, error: `${zoneLabel(zones, index + 1)}: Die Liefergebühr ist kein gültiger Betrag (z. B. 2,50).` };
    const minimum = parseAmount(zone.minimum_order);
    if (minimum === null) return { request: null, error: `${zoneLabel(zones, index + 1)}: Der Mindestbestellwert ist kein gültiger Betrag (z. B. 15,00).` };
    settings.push({ id: zone.id, name: zone.name.trim(), delivery_fee_cents: fee, minimum_order_cents: minimum, is_active: zone.is_active, postal_codes: postalCodes(zone.postal_codes) });
  }
  return { request: { p_tenant_id: tenantId, p_settings: { is_enabled: isEnabled, zones: settings }, p_source: 'admin_ui' }, error: null };
}

function errorDetail(error: DeliveryError): { reason?: string; zone?: number; postal_code?: string; other_zone?: number } {
  try { return JSON.parse(error.details ?? '') ?? {}; } catch { return {}; }
}

const NOTHING_SAVED = 'Es wurde nichts gespeichert.';

export function deliveryErrorMessage(error: DeliveryError, zones: ZoneForm[]) {
  if (error.code === '42501') return `Liefereinstellungen dürfen nur Inhaber und Admins eines aktiven Betriebs ändern. ${NOTHING_SAVED}`;
  const detail = error.code === '22023' ? errorDetail(error) : {};
  const zone = zoneLabel(zones, detail.zone);
  const text = (() => {
    switch (detail.reason) {
      case 'duplicate_postal_code': return `Die PLZ ${detail.postal_code} steht in ${zoneLabel(zones, detail.other_zone)} und in ${zone}. Eine PLZ darf nur in einem Liefergebiet vorkommen.`;
      case 'empty_active_zone': return `${zone}: Ein aktives Liefergebiet braucht mindestens eine PLZ.`;
      case 'missing_name': return `${zone}: Bitte einen Namen eingeben.`;
      case 'invalid_fee': return `${zone}: Die Liefergebühr ist kein gültiger Betrag.`;
      case 'invalid_minimum': return `${zone}: Der Mindestbestellwert ist kein gültiger Betrag.`;
      case 'invalid_postal_code': return `${zone}: ${detail.postal_code ? `„${detail.postal_code}“ ist keine gültige PLZ` : 'Eine PLZ ist leer'}. ${error.message}.`;
      case 'name_too_long': case 'too_many_postal_codes': return `${zone}: ${error.message}.`;
      case 'too_many_zones': return `${error.message}.`;
      case 'no_active_zone': return 'Lieferung ist eingeschaltet, aber kein Liefergebiet ist aktiv. Aktiviere ein Liefergebiet oder schalte die Lieferung aus.';
      case 'invalid_zone_id': return `${zone} gibt es so nicht mehr. Bitte die Seite neu laden.`;
      default: return 'Die Liefereinstellungen konnten nicht gespeichert werden. Bitte erneut versuchen.';
    }
  })();
  return `${text} ${NOTHING_SAVED}`;
}

export async function loadDeliverySettings(db: RpcClient, tenantId: string) {
  const { data, error } = await db.rpc('get_delivery_settings_v1', { p_tenant_id: tenantId });
  return { settings: error ? null : data as DeliverySettings, error: error ? 'Die Liefereinstellungen konnten nicht geladen werden.' : null };
}

// The only write path for the admin UI: one atomic, role-checked and audited RPC call. The save replaces the whole
// configuration, so it is refused until the current one has been loaded.
export async function saveDeliverySettings(db: RpcClient, tenantId: string, loaded: boolean, isEnabled: boolean, zones: ZoneForm[]) {
  if (!loaded) return { settings: null, error: `Die Liefereinstellungen sind noch nicht geladen. Bitte neu laden. ${NOTHING_SAVED}` };
  const { request, error: formError } = buildRequest(tenantId, isEnabled, zones);
  if (!request) return { settings: null, error: formError };
  const { data, error } = await db.rpc('save_delivery_settings_v1', request);
  return { settings: error ? null : data as DeliverySettings, error: error ? deliveryErrorMessage(error, zones) : null };
}
