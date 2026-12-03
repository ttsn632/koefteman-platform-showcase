// Pickup and delivery time for the shop header ("Abholung ca. 15 Min."), saved on the tenant row
// (tenants.pickup_minutes / delivery_minutes, 1-240 or empty). An empty field hides that part in the shop.
export type WaitTimes = { pickup: string; delivery: string };
export const MAX_WAIT_MINUTES = 240;

export const waitForm = (row: { pickup_minutes?: number | null; delivery_minutes?: number | null } | null): WaitTimes =>
  ({ pickup: row?.pickup_minutes ? String(row.pickup_minutes) : '', delivery: row?.delivery_minutes ? String(row.delivery_minutes) : '' });

// "" -> null (not shown), "15" -> 15; anything else is refused instead of saved as something else.
export function parseWaitMinutes(value: string): number | null | undefined {
  const text = value.trim();
  if (text === '') return null;
  if (!/^\d{1,3}$/.test(text)) return undefined;
  const minutes = Number(text);
  return minutes >= 1 && minutes <= MAX_WAIT_MINUTES ? minutes : undefined;
}

export function waitUpdate(form: WaitTimes): { update: { pickup_minutes: number | null; delivery_minutes: number | null } | null; error: string } {
  const pickup = parseWaitMinutes(form.pickup);
  const delivery = parseWaitMinutes(form.delivery);
  const invalid = pickup === undefined ? 'Abholzeit' : delivery === undefined ? 'Lieferzeit' : '';
  if (invalid) return { update: null, error: `${invalid}: bitte ganze Minuten von 1 bis ${MAX_WAIT_MINUTES} eingeben oder das Feld leeren.` };
  return { update: { pickup_minutes: pickup ?? null, delivery_minutes: delivery ?? null }, error: '' };
}
