// Storefront view of the tenant's order acceptance (opening hours plus pause / closed today).
// The server enforces it inside the order RPC; this only explains the state to the customer.
export type OrderAcceptanceState = 'open' | 'closed' | 'paused' | 'closed_today';
export type OrderAcceptanceStatus = {
  accepting_orders: boolean;
  state: OrderAcceptanceState;
  paused_until: string | null;
  next_opening_at: string | null;
  timezone: string;
};
export type OrderAcceptanceNotice = { title: string; detail: string };

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

// Server message raised by create_public_order_v1 when tenant_is_open is false.
export const CLOSED_ORDER_ERROR = 'Restaurant is currently closed';

export function isClosedOrderError(error: unknown) {
  return Boolean(error && typeof error === 'object' && (error as { message?: unknown }).message === CLOSED_ORDER_ERROR);
}

export function blocksOrders(status: OrderAcceptanceStatus | null) {
  return status?.accepting_orders === false;
}

// Unknown status (null) never blocks: the order RPC stays authoritative and its closed rejection triggers a refetch.
export async function loadOrderAcceptance(supabase: RpcClient, tenantId: string): Promise<OrderAcceptanceStatus | null> {
  const { data, error } = await supabase.rpc('get_order_acceptance_status_v1', { p_tenant_id: tenantId });
  return !error && data && typeof data === 'object' ? data as OrderAcceptanceStatus : null;
}

export const CLOSED_RETRY_MESSAGE = 'Wir haben gerade geschlossen. Bitte versuche es gleich noch einmal.';

// After the order RPC rejects as closed: the refreshed status explains a block with its notice, otherwise the customer gets an error.
export async function recheckAfterClosedRejection(supabase: RpcClient, tenantId: string) {
  const status = await loadOrderAcceptance(supabase, tenantId);
  return { status, error: blocksOrders(status) ? '' : CLOSED_RETRY_MESSAGE };
}

export const ORDER_ACCEPTANCE_REFRESH_MS = 60000;

// Loads the status now and every minute, so a pause that ends while the page is open lifts without a reload.
export function watchOrderAcceptance(supabase: RpcClient, tenantId: string, onStatus: (status: OrderAcceptanceStatus | null) => void) {
  const refresh = () => { void loadOrderAcceptance(supabase, tenantId).then(onStatus); };
  refresh();
  const timer = setInterval(refresh, ORDER_ACCEPTANCE_REFRESH_MS);
  return () => clearInterval(timer);
}

function dateKey(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function nextDateKey(key: string) {
  const next = new Date(`${key}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

// "heute um 17:30 Uhr", "morgen um 11:00 Uhr" or "am Dienstag, 20.10., um 11:00 Uhr", in the tenant's timezone.
export function formatNextOpening(iso: string, timeZone: string, now = new Date()) {
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit' }).format(at);
  const today = dateKey(now, timeZone);
  const day = dateKey(at, timeZone);
  if (day === today) return `heute um ${time} Uhr`;
  if (day === nextDateKey(today)) return `morgen um ${time} Uhr`;
  const date = new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'long', day: '2-digit', month: '2-digit' }).format(at);
  return `am ${date}, um ${time} Uhr`;
}

export function orderAcceptanceNotice(status: OrderAcceptanceStatus | null, now = new Date()): OrderAcceptanceNotice | null {
  if (!status || status.accepting_orders) return null;
  const title = status.state === 'paused' ? 'Wir nehmen gerade keine Bestellungen an.'
    : status.state === 'closed_today' ? 'Heute nehmen wir keine Bestellungen mehr an.'
    : 'Wir haben gerade geschlossen.';
  const detail = status.next_opening_at
    ? `Bestellungen sind wieder ${formatNextOpening(status.next_opening_at, status.timezone, now)} möglich.`
    : 'Bestellungen sind während unserer Öffnungszeiten möglich.';
  return { title, detail };
}

// One row of tenant_opening_hours (weekday 1 = Monday ... 7 = Sunday, times "HH:MM:SS"). closes_at before opens_at
// means the service runs past midnight into the next day, as in the server's tenant_hours_open_at.
export type OpeningHour = { weekday: number; is_closed: boolean; opens_at: string | null; closes_at: string | null };

const WEEKDAY_NUMBER: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function minutesOf(time: string) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

// Closing time ("22:00", "02:00") of the opening-hours window the tenant's local clock is in now, or null outside
// every window. Overlapping windows (yesterday's late service and today's) end at the later of the two.
export function openUntil(hours: OpeningHour[], timeZone: string, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(part => [part.type, part.value]));
  const day = WEEKDAY_NUMBER[parts.weekday];
  const previous = day === 1 ? 7 : day - 1;
  const clock = Number(parts.hour) * 60 + Number(parts.minute);
  let best: { end: number; closes: string } | null = null;
  for (const row of hours) {
    if (row.is_closed || !row.opens_at || !row.closes_at) continue;
    const opens = minutesOf(row.opens_at);
    const closes = minutesOf(row.closes_at);
    const end = opens < closes ? (row.weekday === day && clock >= opens && clock < closes ? closes : null)
      : opens > closes ? (row.weekday === day && clock >= opens ? 1440 + closes : row.weekday === previous && clock < closes ? closes : null)
      : null;
    if (end !== null && (!best || end > best.end)) best = { end, closes: row.closes_at.slice(0, 5) };
  }
  return best?.closes ?? null;
}

// The opening part of the shop header info line while orders are accepted: "Geöffnet bis 22:00" (just "Jetzt
// geöffnet" when the hours give no window). Null otherwise; the closed notice already names the next opening.
export function headerOpeningText(status: OrderAcceptanceStatus | null, hours: OpeningHour[], now = new Date()) {
  if (!status?.accepting_orders) return null;
  const until = openUntil(hours, status.timezone, now);
  return until ? `Geöffnet bis ${until}` : 'Jetzt geöffnet';
}
