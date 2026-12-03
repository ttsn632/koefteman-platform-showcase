// Admin-side helpers for the tenant order-acceptance switch (set_order_acceptance_v1).
// The database checks role, input and audit; these only prepare requests and labels.
export type OrderAcceptanceMode = 'open' | 'paused' | 'closed_today';
export type OrderAcceptanceStatus = {
  accepting_orders: boolean;
  state: 'open' | 'closed' | 'paused' | 'closed_today';
  paused_until: string | null;
  next_opening_at: string | null;
  timezone: string;
};
export type OrderAcceptanceEvent = {
  id: string;
  created_at: string;
  actor_role: string | null;
  source: 'admin_ui' | 'api' | 'ai';
  previous_mode: OrderAcceptanceMode;
  mode: OrderAcceptanceMode;
  paused_until: string | null;
  note: string | null;
};

// Mirrors the role check in set_order_acceptance_v1; the server stays authoritative.
export const ORDER_ACCEPTANCE_ROLES = ['owner', 'admin', 'staff'];
export const PAUSE_PRESETS_MINUTES = [15, 30, 60, 120];

export function canManageOrderAcceptance(role: string | null | undefined) {
  return Boolean(role && ORDER_ACCEPTANCE_ROLES.includes(role));
}

function offsetMs(at: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at).map(part => [part.type, part.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

// Next occurrence of a wall-clock time ("18:30") in the tenant timezone, today or tomorrow.
export function nextLocalTime(hhmm: string, timeZone: string, now = new Date()) {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) return null;
  const local = new Date(now.getTime() + offsetMs(now, timeZone));
  for (let dayOffset = 0; dayOffset < 2; dayOffset += 1) {
    const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + dayOffset, Number(match[1]), Number(match[2]));
    let instant = guess - offsetMs(new Date(guess), timeZone);
    instant = guess - offsetMs(new Date(instant), timeZone);
    if (instant > now.getTime()) return new Date(instant);
  }
  return null;
}

export function pauseRequest(tenantId: string, mode: OrderAcceptanceMode, pausedUntil: Date | null, note: string) {
  return {
    p_tenant_id: tenantId,
    p_mode: mode,
    p_paused_until: mode === 'paused' && pausedUntil ? pausedUntil.toISOString() : null,
    p_note: note.trim() || null,
    p_source: 'admin_ui',
  };
}

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }> };

// The only write path for the admin UI: the audited, role-checked RPC.
export async function setOrderAcceptance(db: RpcClient, tenantId: string, mode: OrderAcceptanceMode, pausedUntil: Date | null, note: string) {
  const { data, error } = await db.rpc('set_order_acceptance_v1', pauseRequest(tenantId, mode, pausedUntil, note));
  return { status: error ? null : data as OrderAcceptanceStatus, error: error?.message ?? null };
}

function clock(iso: string, timeZone: string) {
  return new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

export function describeOrderAcceptance(status: OrderAcceptanceStatus) {
  const next = status.next_opening_at ? ` Wieder offen ab ${clock(status.next_opening_at, status.timezone)} Uhr.` : '';
  if (status.state === 'paused') return `Bestellannahme pausiert bis ${clock(status.paused_until ?? '', status.timezone)} Uhr.${status.paused_until === status.next_opening_at ? '' : next}`;
  if (status.state === 'closed_today') return `Heute geschlossen: keine neuen Bestellungen.${next}`;
  if (status.state === 'closed') return `Außerhalb der Öffnungszeiten.${next}`;
  return 'Bestellungen werden angenommen. Es gelten die Öffnungszeiten.';
}

// Short form for the status chip in the header: the time alone today, with the weekday on another day.
function shortClock(iso: string, timeZone: string, now: Date) {
  const day = (at: Date) => new Intl.DateTimeFormat('de-DE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const at = new Date(iso);
  const time = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit' }).format(at);
  return day(at) === day(now) ? time : new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
}

// `short` is the phone form, so the chip and the alarm pills share one row there.
export function orderAcceptanceChipLabel(status: OrderAcceptanceStatus | null, now = new Date()) {
  if (!status) return { label: 'Bestellannahme …', short: 'Annahme …' };
  if (status.state === 'paused') {
    const until = status.paused_until ? ` bis ${shortClock(status.paused_until, status.timezone, now)}` : '';
    return { label: `Pausiert${until}`, short: `Pause${until}` };
  }
  if (status.state === 'closed_today') return { label: 'Heute geschlossen', short: 'Heute zu' };
  if (status.state === 'closed') return { label: 'Außerhalb der Öffnungszeiten', short: 'Geschlossen' };
  return { label: 'Bestellannahme offen', short: 'Annahme offen' };
}

const modeLabel: Record<OrderAcceptanceMode, string> = { open: 'Fortgesetzt', paused: 'Pausiert', closed_today: 'Heute geschlossen' };
const sourceLabel: Record<OrderAcceptanceEvent['source'], string> = { admin_ui: 'Admin', api: 'API', ai: 'KI' };

export function describeEvent(event: OrderAcceptanceEvent, timeZone: string) {
  const until = event.paused_until ? ` bis ${clock(event.paused_until, timeZone)} Uhr` : '';
  return `${clock(event.created_at, timeZone)} · ${modeLabel[event.mode]}${until} · ${sourceLabel[event.source]}${event.actor_role ? ` (${event.actor_role})` : ''}`;
}
