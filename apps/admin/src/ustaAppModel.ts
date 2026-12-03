// The app "Usta" (docs/USTA_APP.md): the pure part of the owner's phone app. The feed as the Worker returns it
// (ustaAppApi.ts), how an event reads (tone, time), where "ansehen" leads in the admin, what "Usta fragen" asks, and
// whether this phone can get pushes. No network, no storage: unit-testable.
import type { EventKind, Severity } from './ustaEvents';
import type { StatusTone } from './ui/StatusBadge';
import { isView, type View } from './roleModel';
import { VIEW_PARAM, viewFromSearch } from './ownerBriefingModel';

export const USTA_APP_PATH = '/usta';
export const USTA_MANIFEST_PATH = '/usta.webmanifest';
export const USTA_SW_PATH = '/usta-sw.js';
export const USTA_TENANT_KEY = 'koefteman-usta-tenant';
// The subscription id of this phone (register_usta_push_v1), to mark "dieses Handy" and revoke it on sign-out.
export const USTA_PUSH_KEY = 'koefteman-usta-push';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OwnerEvent = {
  id: string; kind: EventKind; severity: Severity; title: string; reason: string; admin_view: View; order_id: string | null;
  item_count: number; occurred_at: string; status: 'open' | 'done' | 'resolved'; done_at: string | null; resolved_at: string | null;
  // kind:subject (a mail event: mail_new:<mail id>, docs/USTA_MAIL.md).
  event_key?: string | null;
};

export const SEVERITY: Record<Severity, { label: string; tone: StatusTone; rank: number }> = {
  critical: { label: 'Dringend', tone: 'danger', rank: 0 },
  warning: { label: 'Prüfen', tone: 'warn', rank: 1 },
  info: { label: 'Info', tone: 'neutral', rank: 2 },
};
export const STATUS_LABELS: Record<OwnerEvent['status'], string> = { open: 'Offen', done: 'Erledigt', resolved: 'Hat sich erledigt' };

export function parseEvents(raw: unknown): OwnerEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is OwnerEvent => !!e && typeof e === 'object' && typeof (e as OwnerEvent).id === 'string' && UUID.test((e as OwnerEvent).id)
    && typeof (e as OwnerEvent).title === 'string' && (e as OwnerEvent).severity in SEVERITY && (e as OwnerEvent).status in STATUS_LABELS);
}

// Open events first: the urgent ones, then the newest; below, what was closed (by the person or by itself), newest first.
export function splitFeed(events: readonly OwnerEvent[]): { open: OwnerEvent[]; closed: OwnerEvent[] } {
  const time = (e: OwnerEvent) => new Date(e.occurred_at).getTime() || 0;
  const open = events.filter(e => e.status === 'open')
    .sort((a, b) => SEVERITY[a.severity].rank - SEVERITY[b.severity].rank || time(b) - time(a));
  const closed = events.filter(e => e.status !== 'open')
    .sort((a, b) => (new Date(b.done_at ?? b.resolved_at ?? b.occurred_at).getTime() || 0) - (new Date(a.done_at ?? a.resolved_at ?? a.occurred_at).getTime() || 0));
  return { open, closed };
}

// "gerade eben", "vor 12 Min.", "vor 3 Std.", then the date and time.
export function relativeTime(iso: string, now: number, timeZone = 'Europe/Berlin'): string {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return '';
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  if (minutes < 12 * 60) return `vor ${Math.floor(minutes / 60)} Std.`;
  try {
    return new Intl.DateTimeFormat('de-DE', { timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(at)).replace(',', ',');
  } catch {
    return '';
  }
}

// "Ansehen": the admin page of the event in this business (App.tsx reads ?ansicht, ?bestellung and ?betrieb once).
export function adminLink(e: Pick<OwnerEvent, 'admin_view' | 'order_id'>, tenantId: string): string {
  const p = new URLSearchParams({ [VIEW_PARAM]: e.admin_view });
  if (e.order_id && UUID.test(e.order_id)) p.set('bestellung', e.order_id);
  if (UUID.test(tenantId)) p.set('betrieb', tenantId);
  return `/?${p}`;
}
export function adminViewLink(view: View, tenantId: string, orderId?: string): string {
  return adminLink({ admin_view: view, order_id: orderId ?? null }, tenantId);
}

// The admin's side of that link (App.tsx, once at the first render): the page and order it names, the business saved
// under tenantKey as the one to open; the parameters leave the address bar. Null when the address has none of them.
export type AdminLinkWindow = {
  location: { search: string; pathname: string; hash: string };
  history: { replaceState(data: unknown, unused: string, url: string): void };
  localStorage: { setItem(key: string, value: string): void };
};
export function readAdminLink(win: AdminLinkWindow, tenantKey: string): { view: View | null; order: string | null } | null {
  const p = new URLSearchParams(win.location.search);
  const order = p.get('bestellung');
  const tenant = p.get('betrieb');
  if (!p.get(VIEW_PARAM) && !order && !tenant) return null;
  const view = viewFromSearch(win.location.search, isView);
  p.delete(VIEW_PARAM);
  p.delete('bestellung');
  p.delete('betrieb');
  if (tenant && UUID.test(tenant)) try { win.localStorage.setItem(tenantKey, tenant); } catch { /* storage blocked */ }
  const rest = p.toString();
  win.history.replaceState({}, '', win.location.pathname + (rest ? `?${rest}` : '') + win.location.hash);
  return { view, order: order && UUID.test(order) ? order : null };
}

// "Usta fragen": the event as a question in Usta's chat. Only the event's own title and reason (no personal data in
// them, ustaEvents.ts); Usta suggests, the owner decides ("Annehmen" on a card is the owner's own click).
export function ustaQuestion(e: Pick<OwnerEvent, 'title' | 'reason'>): string {
  return `Ereignis „${e.title}“: ${e.reason} Was ist da los, und was schlägst du vor?`;
}

// The event to open from the address (?ereignis=<id>, the tap on a push).
export function eventFromUrl(search: string): string | null {
  const id = new URLSearchParams(search).get('ereignis');
  return id && UUID.test(id) ? id : null;
}

// Whether this phone can get pushes now. iPhone and iPad: only from the app on the home screen (iOS 16.4+).
export type PushSupport = 'ready' | 'install_first' | 'unsupported' | 'blocked';
export function pushSupport(env: { serviceWorker: boolean; pushManager: boolean; notification: boolean; permission: string | null; standalone: boolean; userAgent: string }): PushSupport {
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && /Mobile/.test(env.userAgent));
  if (ios && !env.standalone) return 'install_first';
  if (!env.serviceWorker || !env.pushManager || !env.notification) return 'unsupported';
  if (env.permission === 'denied') return 'blocked';
  return 'ready';
}

// The name of this phone in the list of phones: kind and browser only.
export function deviceLabel(userAgent: string): string {
  const device = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent) ? 'Android' : /Mac OS X|Macintosh/.test(userAgent) ? 'Mac'
    : /Windows/.test(userAgent) ? 'Windows' : 'Gerät';
  const browser = /EdgA?\//.test(userAgent) ? 'Edge' : /Firefox|FxiOS/.test(userAgent) ? 'Firefox' : /Chrome|CriOS/.test(userAgent) ? 'Chrome' : /Safari/.test(userAgent) ? 'Safari' : '';
  return browser ? `${device} · ${browser}` : device;
}

// The web app manifest of the app: its own name, start on /usta, standalone (no browser bar), portrait.
export function ustaManifestBody(): Record<string, unknown> {
  return {
    name: 'Usta – Büro',
    short_name: 'Usta',
    description: 'Ereignisse deines Betriebs und Usta, dein Büroassistent.',
    id: USTA_APP_PATH,
    start_url: USTA_APP_PATH,
    scope: USTA_APP_PATH,
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    lang: 'de',
    icons: [192, 512].map(size => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
  };
}

// The VAPID public key as the bytes PushManager.subscribe wants.
export function applicationServerKey(base64Url: string): Uint8Array {
  const b64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

// What register_usta_push_v1 needs from a browser subscription (PushSubscription.toJSON()).
export function subscriptionArgs(json: unknown): { p_endpoint: string; p_p256dh: string; p_auth: string } | null {
  const s = json as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s.endpoint !== 'string' || typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') return null;
  return { p_endpoint: s.endpoint, p_p256dh: s.keys.p256dh, p_auth: s.keys.auth };
}

export const PRIVACY_POINTS: readonly string[] = [
  'Gespeichert werden die Ereignisse deines Betriebs (Titel, kurzer Grund, Zeit, Status) und je Handy die Push-Adresse deines Browsers mit ihren Schlüsseln und einer Gerätebezeichnung wie „iPhone · Safari“.',
  'Ereignisse enthalten keine Kundendaten: nur Bestellnummern, Beträge, Gerätenamen und Zahlen. Sehen können sie nur Inhaber und Admins dieses Betriebs.',
  'Eine Push-Nachricht enthält nur einen allgemeinen Titel und eine Kennung. Die Einzelheiten lädt die App erst nach deiner Anmeldung.',
  'Ereignisse werden nach 30 Tagen gelöscht, ein Handy ohne zugestellte Nachricht nach 120 Tagen.',
  'Du kannst Push hier jederzeit für jedes Handy abmelden. Abmelden in der App meldet auch Push auf diesem Handy ab.',
];
