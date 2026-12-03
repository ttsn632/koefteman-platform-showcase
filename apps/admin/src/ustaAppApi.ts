// The admin Worker's part of the app "Usta" (docs/USTA_APP.md, migration 202612021317_usta_owner_app.sql).
//
//   POST /api/usta/events {tenantId}   owners and admins only: the rules run once on the business's current data
//                                      (usta_owner_signals_v1 → ustaEvents.ts → sync_usta_owner_events_v1, service role,
//                                      the business from the checked login, never from the client) and the feed is
//                                      read under the person's own login (RLS). Also the public VAPID key when push is
//                                      set up. A failing refresh still answers with the stored feed (stale: true).
// Cron (every 5 minutes, only with the three USTA_PUSH_VAPID_* settings): the same rules for every business with a
// phone of an owner or admin; new events are pushed once (sync claims them), a gone phone is deleted. Once an hour the
// retention purge (purge_usta_owner_app_v1). "Erledigt" and the phones themselves are RPCs the app calls under the
// person's login (set_usta_event_status_v1, register_usta_push_v1, usta_push_devices_v1, revoke_usta_push_v1).
// Nothing here changes an order, a payment or a setting, and no model is called: Usta answers in its own chat.
import { deriveOwnerEvents, pushPayload, type EventKind, type OwnerSignals, type Severity } from './ustaEvents';
import { pushConfig, sendPush, type VapidConfig } from './webPush';
import { MAIL_EVENT_MASKED } from './ustaMailModel';

export const USTA_APP_PATHS = ['/api/usta/events'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The feed: every open event and what was closed in the last 7 days, newest first.
const FEED_DAYS = 7;
const FEED_LIMIT = 100;
// event_key: a mail event's mail (mail_new:<id>, docs/USTA_MAIL.md) for "Antwort entwerfen".
const FEED_COLUMNS = 'id,kind,event_key,severity,title,reason,admin_view,order_id,item_count,occurred_at,status,done_at,resolved_at';
// Businesses per cron run (the least recently taken first, usta_owner_push_tenants_v1); phones per business and run.
const CRON_TENANTS = 50;
const CRON_PHONES = 20;

export type UstaAppEnv = {
  VITE_SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string;
  USTA_PUSH_VAPID_PUBLIC_KEY?: string; USTA_PUSH_VAPID_PRIVATE_KEY?: string; USTA_PUSH_VAPID_SUBJECT?: string;
};
type Access = { token: string; tenantId: string; userId: string; role: string };
export type UstaAppDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: never, roles: string[]) => Promise<Access | Response>;
  serviceRpcJson: <T>(env: never, name: string, args: Record<string, unknown>) => Promise<T>;
  supabaseRequest: (env: never, path: string, token: string, init?: RequestInit) => Promise<Response>;
  logEvent: (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void;
  now?: () => Date;
  fetcher?: typeof fetch;
};
type Claimed = { id: string; kind: EventKind; severity: Severity };

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

export function createUstaAppRoutes(deps: UstaAppDeps) {
  const now = () => deps.now?.() ?? new Date();
  function rpc<T>(env: UstaAppEnv, name: string, args: Record<string, unknown>): Promise<T> {
    return deps.serviceRpcJson<T>(env as never, name, args);
  }

  // The rules on the business's data now, then the sync. Returns the claimed events (claim: true) or null when the
  // business is not active.
  async function refresh(env: UstaAppEnv, tenantId: string, claim: boolean): Promise<Claimed[] | null> {
    const [signals, letters] = await Promise.all([
      rpc<OwnerSignals | null>(env, 'usta_owner_signals_v1', { p_tenant_id: tenantId }),
      // Letters Usta read (docs/USTA_BELEGE.md): their deadlines in the feed. A failed read keeps the feed without them,
      // and their events stay as they are (letter_due is then not resolved in this round).
      rpc<OwnerSignals['letters'] | null>(env, 'usta_letter_signals_v1', { p_tenant_id: tenantId }).then(l => Array.isArray(l) ? l : [], () => null),
    ]);
    if (!signals) return null;
    const derived = deriveOwnerEvents({ ...signals, letters: letters ?? [] }, now());
    if (letters === null) derived.resolveKinds = derived.resolveKinds.filter(k => k !== 'letter_due');
    const result = await rpc<{ claimed?: Claimed[] } | null>(env, 'sync_usta_owner_events_v1', {
      p_tenant_id: tenantId, p_events: derived.events, p_resolve_kinds: derived.resolveKinds, p_resolve_keys: derived.resolveKeys, p_claim: claim,
    });
    return Array.isArray(result?.claimed) ? result.claimed : [];
  }

  async function events(req: Request, env: UstaAppEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env as never, ['owner', 'admin']);
    if (access instanceof Response) return access;
    let stale = false;
    try {
      await refresh(env, access.tenantId, false);
    } catch (error) {
      stale = true;
      deps.logEvent('error', 'usta_app', { outcome: 'refresh_failed', tenantId: access.tenantId, errorName: errorName(error) });
    }
    const since = new Date(now().getTime() - FEED_DAYS * 86_400_000).toISOString();
    const query = new URLSearchParams({
      select: FEED_COLUMNS, tenant_id: `eq.${access.tenantId}`, or: `(status.eq.open,updated_at.gt.${since})`,
      order: 'occurred_at.desc', limit: String(FEED_LIMIT),
    });
    const res = await deps.supabaseRequest(env as never, `usta_owner_events?${query}`, access.token);
    if (!res.ok) return deps.json({ error: 'Die Ereignisse konnten nicht geladen werden.' }, 503, 'upstream_error', 'usta_events_read');
    const config = pushConfig(env);
    return deps.json({ events: await maskedMailEvents(env, access, await res.json()), stale, push: config ? { publicKey: config.publicKey } : null });
  }

  // Vorführ-Modus (docs/VORFUEHRMODUS.md): a mail event's reason is Usta's summary of a customer's mail; while customer
  // data is masked (or the switch cannot be read) the feed shows a neutral line instead. The stored reason is unchanged.
  async function maskedMailEvents(env: UstaAppEnv, access: Access, events: unknown): Promise<unknown> {
    if (!Array.isArray(events) || !events.some(e => e?.kind === 'mail_new')) return events;
    let masked = true;
    try {
      const res = await deps.supabaseRequest(env as never, 'rpc/get_tenant_demo_mode_v1', access.token,
        { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) });
      masked = !res.ok || (await res.json().catch(() => null))?.masked !== false;
    } catch {
      masked = true;
    }
    return masked ? events.map(e => e?.kind === 'mail_new' ? { ...e, reason: MAIL_EVENT_MASKED } : e) : events;
  }

  async function pushTenant(env: UstaAppEnv, tenantId: string, config: VapidConfig): Promise<{ claimed: number; sent: number; gone: number; failed: number }> {
    const claimed = await refresh(env, tenantId, true);
    const payload = pushPayload(claimed ?? []);
    if (!payload) return { claimed: 0, sent: 0, gone: 0, failed: 0 };
    const phones = (await rpc<{ id: string; endpoint: string; p256dh: string; auth: string }[] | null>(env, 'usta_push_targets_v1', { p_tenant_id: tenantId }) ?? [])
      .filter(p => UUID.test(p.id)).slice(0, CRON_PHONES);
    const urgency = claimed!.some(e => e.severity === 'critical') ? 'high' : 'normal';
    const results = await Promise.all(phones.map(async phone => ({ id: phone.id,
      result: await sendPush(phone, payload, config, { urgency, fetcher: deps.fetcher }) })));
    const ok = results.filter(r => r.result.ok).map(r => r.id);
    const gone = results.filter(r => !r.result.ok && r.result.gone).map(r => r.id);
    const failed = results.filter(r => !r.result.ok && !r.result.gone).map(r => r.id);
    for (const r of results) if (!r.result.ok && !r.result.gone) deps.logEvent('warn', 'usta_push', { outcome: 'failed', tenantId, reason: r.result.reason });
    if (results.length) await rpc(env, 'record_usta_push_v1', { p_tenant_id: tenantId, p_ok: ok, p_gone: gone, p_failed: failed });
    return { claimed: claimed!.length, sent: ok.length, gone: gone.length, failed: failed.length };
  }

  // Whether the cron step has anything to do: the purge in the first run of each hour (tick: the cron's own time),
  // the push only with the VAPID settings.
  const purgeDue = (tick: Date | null) => !!tick && tick.getUTCMinutes() < 5;
  const due = (env: UstaAppEnv, tick: Date | null) => purgeDue(tick) || !!pushConfig(env);

  // The cron step.
  async function scheduled(env: UstaAppEnv, tick: Date | null): Promise<void> {
    const started = Date.now();
    if (purgeDue(tick)) {
      try {
        const purged = await rpc<{ events?: number; subscriptions?: number }>(env, 'purge_usta_owner_app_v1', {});
        deps.logEvent('info', 'cron_job', { job: 'usta_app_purge', outcome: 'ok', count: (purged?.events ?? 0) + (purged?.subscriptions ?? 0) });
      } catch (error) {
        deps.logEvent('error', 'cron_job', { job: 'usta_app_purge', outcome: 'failed', errorName: errorName(error) });
      }
    }
    const config = pushConfig(env);
    if (!config) return;
    let tenants: string[] = [];
    try {
      tenants = (await rpc<string[] | null>(env, 'usta_owner_push_tenants_v1', { p_limit: CRON_TENANTS }) ?? []).filter(id => UUID.test(id));
    } catch (error) {
      deps.logEvent('error', 'cron_job', { job: 'usta_app_push', outcome: 'failed', errorName: errorName(error) });
      return;
    }
    let sent = 0;
    for (const tenantId of tenants) {
      try {
        sent += (await pushTenant(env, tenantId, config)).sent;
      } catch (error) {
        deps.logEvent('error', 'usta_push', { outcome: 'tenant_failed', tenantId, errorName: errorName(error) });
      }
    }
    deps.logEvent('info', 'cron_job', { job: 'usta_app_push', outcome: 'ok', count: sent, ms: Date.now() - started });
  }

  return { routes: { '/api/usta/events': events } as Record<(typeof USTA_APP_PATHS)[number], (req: Request, env: UstaAppEnv) => Promise<Response>>, due, scheduled };
}
