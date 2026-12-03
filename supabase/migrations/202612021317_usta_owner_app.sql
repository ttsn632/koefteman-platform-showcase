-- Usta als App für den Inhaber (docs/USTA_APP.md): the event feed and Web Push of the owner's phone app.
--
-- 1. usta_owner_signals_v1: the facts the feed is derived from, read from data the platform already has (orders,
--    payment attempts, SumUp, Belege, HelloCash, HACCP, opening hours). Only ids, order numbers, counts, amounts, device
--    names and codes: no customer name, e-mail, phone, address, free text or chat. Service role only; the Worker calls
--    it after checking that the caller is owner or admin of the business (or from its cron).
-- 2. usta_owner_events: one row per event (a clear rule in apps/admin/src/ustaEvents.ts). Owners and admins of the
--    business read them (RLS); only the service role writes them (sync_usta_owner_events_v1), and "erledigt" is
--    set_usta_event_status_v1 under the person's own login (audited).
-- 3. usta_push_subscriptions: the Web Push subscription of each phone of an owner or admin. Nobody reads the table
--    directly but the service role; the person registers, lists and revokes their own phones through RPCs. Leaving
--    the business or losing the owner/admin role deletes that person's phones of the business at once.
-- 4. purge_usta_owner_app_v1: events after 30 days, phones the push service keeps refusing or that are unused for
--    120 days.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.usta_owner_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('order_unaccepted','order_unpaid','payment_pending','payment_review','payment_alert',
    'sumup_problem','kiosk_payment','document_new','register_problem','haccp_missing','haccp_over_limit','day_summary')),
  -- The identity of the event within the business (kind:subject), e.g. order_unaccepted:<order id>.
  event_key text not null check (event_key ~ '^[a-z_]{1,40}:[A-Za-z0-9_.:-]{1,120}$'),
  severity text not null check (severity in ('critical','warning','info')),
  title text not null check (char_length(title) between 1 and 120),
  reason text not null check (char_length(reason) between 1 and 300),
  -- The admin page that shows it (apps/admin/src/roleModel.ts View) and, for an order, the order.
  admin_view text not null check (admin_view ~ '^[a-zA-Z]{1,40}$'),
  order_id uuid references public.orders(id) on delete set null,
  -- How many things the event stands for (e.g. failed receipts); a done event opens again when it grows.
  item_count integer not null default 1 check (item_count >= 0 and item_count <= 100000),
  occurred_at timestamptz not null,
  status text not null default 'open' check (status in ('open','done','resolved')),
  done_at timestamptz,
  done_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  pushed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, event_key)
);
create index usta_owner_events_tenant_status_idx on public.usta_owner_events (tenant_id, status, occurred_at desc);
alter table public.usta_owner_events enable row level security;
revoke all on table public.usta_owner_events from public, anon, authenticated, service_role;
grant select on table public.usta_owner_events to authenticated;
grant select, insert, update, delete on table public.usta_owner_events to service_role;
create policy usta_owner_events_manager_select on public.usta_owner_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.usta_owner_events is
  'Usta als App: events of the owner feed (docs/USTA_APP.md). No personal data; written by the service role only.';

create table public.usta_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The push service URL of the browser (only the known push services, webPush.ts isPushEndpoint) and its keys.
  endpoint text not null check (char_length(endpoint) <= 1024 and endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)/'),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{86,88}$'),
  auth_secret text not null check (auth_secret ~ '^[A-Za-z0-9_-]{22,24}$'),
  -- What the person sees in the list of phones, e.g. "iPhone · Safari" (no name, no number).
  device_label text check (device_label is null or char_length(device_label) <= 60),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0,
  unique (tenant_id, endpoint)
);
create index usta_push_subscriptions_user_idx on public.usta_push_subscriptions (tenant_id, user_id);
alter table public.usta_push_subscriptions enable row level security;
revoke all on table public.usta_push_subscriptions from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.usta_push_subscriptions to service_role;
comment on table public.usta_push_subscriptions is
  'Usta als App: Web Push subscriptions of owners and admins (docs/USTA_APP.md). Revocable in the app; service role only.';

-- When the cron last took each business (usta_owner_push_tenants_v1): the least recently taken go first.
create table public.usta_owner_push_state (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  last_processed_at timestamptz not null
);
alter table public.usta_owner_push_state enable row level security;
revoke all on table public.usta_owner_push_state from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.usta_owner_push_state to service_role;
comment on table public.usta_owner_push_state is
  'Usta als App: when the push cron last took each business (docs/USTA_APP.md). Service role only.';

-- A person who leaves the business or is no longer owner or admin gets no push of it any more.
create function public.usta_push_drop_on_membership_change() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' or new.role not in ('owner','admin') or new.user_id <> old.user_id or new.tenant_id <> old.tenant_id then
    delete from public.usta_push_subscriptions where tenant_id = old.tenant_id and user_id = old.user_id;
  end if;
  return null;
end $$;
revoke all on function public.usta_push_drop_on_membership_change() from public, anon, authenticated;
create trigger usta_push_drop_on_membership_change after update or delete on public.tenant_users
  for each row execute function public.usta_push_drop_on_membership_change();

-- ---------------------------------------------------------------------------------------------
-- Signals (service role)
-- ---------------------------------------------------------------------------------------------
create function public.usta_owner_signals_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  t jsonb := public.ops_alert_thresholds();
  v_tz text;
  v_today date;
  v_unaccepted interval := make_interval(mins => (t->>'ordersUnacknowledgedMinutes')::int);
  v_stuck interval := make_interval(mins => (t->>'checkoutStuckMinutes')::int);
begin
  select coalesce(nullif(timezone, ''), 'Europe/Berlin') into v_tz from public.tenants where id = p_tenant_id and is_active;
  if v_tz is null then return null; end if;
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object(
    'generatedAt', now(),
    'timezone', v_tz,
    'today', v_today,
    'thresholds', jsonb_build_object('ordersUnacknowledgedMinutes', (t->>'ordersUnacknowledgedMinutes')::int,
      'checkoutStuckMinutes', (t->>'checkoutStuckMinutes')::int, 'checkoutStuckCount', (t->>'checkoutStuckCount')::int),
    -- Bestellungen: not accepted (as the operator alarm, ops_health_snapshot), handed over but not paid (today and
    -- yesterday, as Usta's day overview), payment notes nobody decided on.
    'ordersUnaccepted', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.order_number, 'createdAt', o.created_at)
        order by o.created_at), '[]'::jsonb) from (select * from public.orders o where o.tenant_id = p_tenant_id
      and o.status = 'new' and (o.payment_status = 'paid' or (o.payment_method::text = 'cash' and o.payment_status = 'pending'))
      and o.created_at < now() - v_unaccepted and o.created_at > now() - interval '24 hours' order by o.created_at limit 20) o),
    'ordersUnpaid', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.order_number, 'totalCents', o.total_cents,
        'paymentMethod', o.payment_method::text, 'handedOverAt', o.updated_at) order by o.updated_at), '[]'::jsonb)
      from (select * from public.orders o where o.tenant_id = p_tenant_id
      and ((o.status = 'picked_up' and o.order_type::text = 'pickup') or o.status = 'delivered')
      and o.payment_method::text in ('cash','card') and o.payment_status <> 'paid'
      and o.created_at >= (v_today - 1)::timestamp at time zone v_tz order by o.updated_at limit 20) o),
    'paymentAlerts', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'number', o.order_number,
        'kind', case when o.payment_on_cancelled_at is not null then 'on_cancelled' else 'late' end,
        'at', coalesce(o.payment_on_cancelled_at, o.payment_late_confirmed_at)) order by o.created_at), '[]'::jsonb)
      from (select * from public.orders o where o.tenant_id = p_tenant_id
      and (o.payment_late_confirmed_at is not null or o.payment_on_cancelled_at is not null)
      and o.payment_alert_acknowledged_at is null order by o.created_at limit 20) o),
    -- Online payments: attempts without an end (as ops_health_snapshot) and those the reconciliation could not clear.
    'checkoutStuck', (select count(*) from public.checkout_attempts a
      join public.orders o on o.id = a.order_id and o.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and a.status in ('reserved','ready') and o.payment_status = 'pending'
        and a.created_at < now() - v_stuck and a.created_at > now() - interval '24 hours'),
    'checkoutNeedsReview', (select count(*) from public.checkout_attempts a
      join public.orders o on o.id = a.order_id and o.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and a.status in ('reserved','ready') and o.payment_status = 'pending'
        and a.reconcile_outcome ~ '(mismatch|ambiguous|unhandled|not_found|rejected|missing_reference)$'),
    -- SumUp: the connection, card payments that failed in the last hour, kiosk payments without a booked order (as
    -- list_kiosk_checkout_issues_v1).
    'sumup', jsonb_build_object(
      'status', (select status::text from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup'),
      'failedLastHour', (select count(*) from public.sumup_reader_checkouts c where c.tenant_id = p_tenant_id
        and c.status in ('failed','timeout') and c.updated_at > now() - interval '1 hour')),
    'kioskIssues', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'kioskName', d.name, 'totalCents', k.total_cents,
        'createdAt', k.created_at, 'state', case when c.status = 'successful' then 'paid' else 'open' end) order by k.created_at), '[]'::jsonb)
      from public.kiosk_checkouts k
      join public.kiosk_devices d on d.id = k.kiosk_id
      join public.sumup_reader_checkouts c on c.tenant_id = k.tenant_id and c.idempotency_key = k.idempotency_key and c.kiosk_id = k.kiosk_id
     where k.tenant_id = p_tenant_id and k.order_id is null and k.handled_at is null
       and k.created_at < now() - interval '2 minutes' and c.status in ('successful','pending')),
    -- Belege: recognized (text or extraction done) and still to review, from the last 3 days. No sender, no text.
    'documents', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'type', x.document_type, 'date', x.document_date,
        'totalCents', x.total_cents, 'createdAt', x.created_at) order by x.created_at), '[]'::jsonb)
      from (select * from public.accounting_documents d where d.tenant_id = p_tenant_id and d.status = 'review'
        and (d.extraction_status = 'done' or d.text_status = 'done') and d.created_at > now() - interval '3 days'
        order by d.created_at desc limit 20) x),
    -- Kasse (HelloCash): as hellocash_attention_v1, plus the last Z-Bericht run.
    'hellocash', jsonb_build_object(
      'status', (select status::text from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash'),
      'failedJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed' and kind not like 'receipt.%'),
      'failedReceipts', (select count(*) from public.order_receipts where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed'),
      'unclearReceipts', (select count(*) from public.order_receipts r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'
        and (r.status = 'unknown' or (r.status = 'issued' and r.error_code is not null)
          or (r.status in ('pending','parked') and r.error_code = 'company_changed')
          or (r.status = 'sending' and not exists (select 1 from public.integration_jobs j where j.tenant_id = r.tenant_id
            and j.provider = r.provider and j.subject_id = r.order_id and j.kind like 'receipt.%' and j.status in ('pending','running'))))),
      'zReportErrorCode', (select last_error_code from public.hellocash_z_report_settings where tenant_id = p_tenant_id),
      'zReportCheckedAt', (select checked_at from public.hellocash_z_report_settings where tenant_id = p_tenant_id)),
    -- HACCP: what haccpModel.ts needs to tell a missing round (devices, opening hours, reminder settings, the device
    -- readings of today and yesterday) and the readings out of limit of the last two days. No initials, no actions.
    'haccp', jsonb_build_object(
      'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'kind', kind, 'max_celsius', max_celsius,
          'is_active', is_active, 'sort_order', sort_order, 'external_id', null, 'created_at', created_at) order by sort_order, name), '[]'::jsonb)
        from public.haccp_devices where tenant_id = p_tenant_id and is_active),
      'settings', (select jsonb_build_object('remindOpening', remind_opening, 'remindClosing', remind_closing)
        from public.haccp_settings where tenant_id = p_tenant_id),
      'readings', (select coalesce(jsonb_agg(jsonb_build_object('device_id', device_id, 'round', round, 'business_date', business_date,
          'kind', kind)), '[]'::jsonb)
        from public.haccp_temperature_readings where tenant_id = p_tenant_id and kind = 'device' and business_date >= v_today - 1),
      'outOfLimit', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'deviceName', coalesce(r.device_name, r.core_type), 'kind', r.kind,
          'celsius', r.celsius, 'limitType', r.limit_type, 'limitCelsius', r.limit_celsius, 'enteredAt', r.entered_at,
          'businessDate', r.business_date) order by r.entered_at), '[]'::jsonb)
        from (select * from public.haccp_temperature_readings r where r.tenant_id = p_tenant_id and r.out_of_limit
          and r.business_date >= v_today - 1 order by r.entered_at desc limit 20) r)),
    'openingHours', (select coalesce(jsonb_agg(jsonb_build_object('weekday', weekday, 'is_closed', is_closed, 'opens_at', opens_at,
        'closes_at', closes_at) order by weekday), '[]'::jsonb) from public.tenant_opening_hours where tenant_id = p_tenant_id),
    -- Umsatz of today and yesterday and of the same weekdays a week before, counted like the admin overview
    -- (overviewModel.ts countsAsRevenue): without cancelled, failed and refunded orders and online payments still open.
    'revenue', (select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'cents', coalesce(g.cents, 0),
        'orders', coalesce(g.orders, 0), 'cancelled', coalesce(g.cancelled, 0)) order by d.day), '[]'::jsonb)
      from (select v_today - n as day from unnest(array[0, 1, 7, 8]) n) d
      left join (select (o.created_at at time zone v_tz)::date as day,
          sum(o.total_cents) filter (where o.status <> 'cancelled' and o.payment_status not in ('failed','refunded')
            and (o.payment_method::text in ('cash','card') or o.payment_status in ('paid','authorized'))) as cents,
          count(*) filter (where o.status <> 'cancelled' and o.payment_status not in ('failed','refunded')
            and (o.payment_method::text in ('cash','card') or o.payment_status in ('paid','authorized'))) as orders,
          count(*) filter (where o.status = 'cancelled') as cancelled
        from public.orders o where o.tenant_id = p_tenant_id
          and o.created_at >= (v_today - 8)::timestamp at time zone v_tz and o.created_at < (v_today + 1)::timestamp at time zone v_tz
        group by 1) g on g.day = d.day));
end $$;
revoke all on function public.usta_owner_signals_v1(uuid) from public, anon, authenticated;
grant execute on function public.usta_owner_signals_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Sync (service role): the events the rules found now (ustaEvents.ts deriveOwnerEvents).
-- New key: inserted open. Known key: title, reason, count updated; a resolved one that is back opens again (with its
-- new time, and is pushed again), a done one only when its count grew. An open or done event of a kind in
-- p_resolve_kinds that the rules no longer find is resolved (the order was accepted, the receipt went through), so the
-- next outage under the same key opens it again; p_resolve_keys resolves single events the rules know are over (a HACCP
-- round entered afterwards). Day summaries, readings out of limit and missed HACCP rounds are never in p_resolve_kinds:
-- they stay until "erledigt" or the purge.
-- p_claim: true (cron) claims the open events not pushed yet that are new or opened again in the last 12 hours
-- (pushed_at = now()) and returns them for the push; false (the app refreshed) never marks an event as delivered.
-- ---------------------------------------------------------------------------------------------
create function public.sync_usta_owner_events_v1(p_tenant_id uuid, p_events jsonb, p_resolve_kinds text[], p_resolve_keys text[],
  p_claim boolean default false)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e jsonb; v_keys text[] := '{}'; v_resolved integer; v_claimed jsonb;
begin
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then return jsonb_build_object('claimed', '[]'::jsonb); end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 200 then
    raise exception 'events must be an array of at most 200' using errcode = '22023';
  end if;
  for e in select * from jsonb_array_elements(p_events) loop
    if split_part(e->>'key', ':', 1) is distinct from e->>'kind' then
      raise exception 'event key does not match its kind' using errcode = '22023';
    end if;
    v_keys := v_keys || (e->>'key');
    insert into public.usta_owner_events as x (tenant_id, kind, event_key, severity, title, reason, admin_view, order_id, item_count, occurred_at)
    values (p_tenant_id, e->>'kind', e->>'key', e->>'severity', e->>'title', e->>'reason', e->>'view',
      case when (e->>'orderId') ~ '^[0-9a-f-]{36}$' then (select o.id from public.orders o where o.id = (e->>'orderId')::uuid and o.tenant_id = p_tenant_id) end,
      coalesce((e->>'count')::integer, 1), coalesce((e->>'occurredAt')::timestamptz, now()))
    on conflict (tenant_id, event_key) do update set
      severity = excluded.severity, title = excluded.title, reason = excluded.reason, admin_view = excluded.admin_view,
      item_count = excluded.item_count, updated_at = now(),
      status = case when x.status = 'resolved' or (x.status = 'done' and excluded.item_count > x.item_count) then 'open' else x.status end,
      resolved_at = case when x.status = 'resolved' then null else x.resolved_at end,
      done_at = case when x.status = 'done' and excluded.item_count > x.item_count then null else x.done_at end,
      done_by = case when x.status = 'done' and excluded.item_count > x.item_count then null else x.done_by end,
      occurred_at = case when x.status = 'resolved' or (x.status = 'done' and excluded.item_count > x.item_count)
        then excluded.occurred_at else x.occurred_at end,
      pushed_at = case when x.status = 'resolved' or (x.status = 'done' and excluded.item_count > x.item_count)
        then null else x.pushed_at end;
  end loop;
  update public.usta_owner_events set status = 'resolved', resolved_at = now(), updated_at = now()
   where tenant_id = p_tenant_id and status in ('open','done')
     and ((kind = any (coalesce(p_resolve_kinds, '{}')) and kind not in ('day_summary','haccp_over_limit','haccp_missing')
           and not (event_key = any (v_keys)))
       or (event_key = any (coalesce(p_resolve_keys, '{}')) and not (event_key = any (v_keys))));
  get diagnostics v_resolved = row_count;
  if p_claim then
    with claimed as (
      update public.usta_owner_events set pushed_at = now()
       where tenant_id = p_tenant_id and status = 'open' and pushed_at is null
         and greatest(created_at, occurred_at) > now() - interval '12 hours'
      returning id, kind, severity, occurred_at)
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'severity', severity) order by occurred_at), '[]'::jsonb)
      into v_claimed from claimed;
  end if;
  return jsonb_build_object('resolved', v_resolved, 'claimed', coalesce(v_claimed, '[]'::jsonb));
end $$;
revoke all on function public.sync_usta_owner_events_v1(uuid, jsonb, text[], text[], boolean) from public, anon, authenticated;
grant execute on function public.sync_usta_owner_events_v1(uuid, jsonb, text[], text[], boolean) to service_role;

-- The businesses the cron takes this run: active, with at least one phone of a current owner or admin, at most p_limit,
-- the least recently taken first (never taken before first). Taking them stamps them, whatever the run does with them.
create function public.usta_owner_push_tenants_v1(p_limit integer) returns uuid[]
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenants uuid[];
begin
  select coalesce(array_agg(c.tenant_id order by c.last_processed_at nulls first, c.tenant_id), '{}') into v_tenants
    from (select t.tenant_id, ps.last_processed_at
            from (select distinct s.tenant_id from public.usta_push_subscriptions s
                    join public.tenants t on t.id = s.tenant_id and t.is_active
                    join public.tenant_users tu on tu.tenant_id = s.tenant_id and tu.user_id = s.user_id and tu.role in ('owner','admin')) t
            left join public.usta_owner_push_state ps on ps.tenant_id = t.tenant_id
           order by ps.last_processed_at nulls first, t.tenant_id
           limit greatest(coalesce(p_limit, 0), 0)) c;
  insert into public.usta_owner_push_state(tenant_id, last_processed_at)
    select unnest(v_tenants), clock_timestamp()
    on conflict (tenant_id) do update set last_processed_at = excluded.last_processed_at;
  return v_tenants;
end $$;
revoke all on function public.usta_owner_push_tenants_v1(integer) from public, anon, authenticated;
grant execute on function public.usta_owner_push_tenants_v1(integer) to service_role;

-- The phones to push to: those of the current owners and admins of the business.
create function public.usta_push_targets_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth_secret) order by s.created_at), '[]'::jsonb)
    from public.usta_push_subscriptions s
    join public.tenant_users tu on tu.tenant_id = s.tenant_id and tu.user_id = s.user_id and tu.role in ('owner','admin')
   where s.tenant_id = p_tenant_id;
$$;
revoke all on function public.usta_push_targets_v1(uuid) from public, anon, authenticated;
grant execute on function public.usta_push_targets_v1(uuid) to service_role;

-- The outcome of one push round: delivered phones, phones the push service no longer knows (deleted) and failures.
create function public.record_usta_push_v1(p_tenant_id uuid, p_ok uuid[], p_gone uuid[], p_failed uuid[]) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.usta_push_subscriptions set last_success_at = now(), failure_count = 0
   where tenant_id = p_tenant_id and id = any (coalesce(p_ok, '{}'));
  delete from public.usta_push_subscriptions where tenant_id = p_tenant_id and id = any (coalesce(p_gone, '{}'));
  update public.usta_push_subscriptions set failure_count = failure_count + 1
   where tenant_id = p_tenant_id and id = any (coalesce(p_failed, '{}'));
end $$;
revoke all on function public.record_usta_push_v1(uuid, uuid[], uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.record_usta_push_v1(uuid, uuid[], uuid[], uuid[]) to service_role;

-- Retention: events 30 days after they occurred; phones refused 10 times in a row, or without a delivered push for
-- 120 days (and older than that).
create function public.purge_usta_owner_app_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_events integer; v_phones integer;
begin
  delete from public.usta_owner_events where occurred_at < now() - interval '30 days';
  get diagnostics v_events = row_count;
  delete from public.usta_push_subscriptions where failure_count >= 10
     or (created_at < now() - interval '120 days' and coalesce(last_success_at, created_at) < now() - interval '120 days');
  get diagnostics v_phones = row_count;
  return jsonb_build_object('events', v_events, 'subscriptions', v_phones);
end $$;
revoke all on function public.purge_usta_owner_app_v1() from public, anon, authenticated;
grant execute on function public.purge_usta_owner_app_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- The person (owners and admins of an active business)
-- ---------------------------------------------------------------------------------------------
-- "Erledigt" (p_done true) or open again (false). Only the person's own decision; audited. Returns the new status.
create function public.set_usta_event_status_v1(p_tenant_id uuid, p_event_id uuid, p_done boolean, p_source text default 'admin_ui')
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before text; v_after text;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select status into v_before from public.usta_owner_events where id = p_event_id and tenant_id = p_tenant_id for update;
  if v_before is null then raise exception 'event not found' using errcode = 'P0002', hint = 'not_found'; end if;
  v_after := case when p_done then 'done' else 'open' end;
  if v_before = v_after then return v_after; end if;
  update public.usta_owner_events set status = v_after, updated_at = now(),
    done_at = case when p_done then now() end, done_by = case when p_done then auth.uid() end,
    resolved_at = case when p_done then resolved_at end
   where id = p_event_id and tenant_id = p_tenant_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, case when p_done then 'usta_event.done' else 'usta_event.reopen' end, p_event_id::text,
    jsonb_build_object('status', v_before), jsonb_build_object('status', v_after));
  return v_after;
end $$;
revoke all on function public.set_usta_event_status_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_usta_event_status_v1(uuid, uuid, boolean, text) to authenticated;

-- "Push auf diesem Handy einschalten": stores (or takes over) the browser's subscription for the caller. One browser
-- belongs to one person of the business; at most 10 phones per person (the oldest goes). Returns the subscription id.
create function public.register_usta_push_v1(p_tenant_id uuid, p_endpoint text, p_p256dh text, p_auth text,
  p_device_label text default null, p_source text default 'admin_ui') returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_label text := nullif(left(btrim(coalesce(p_device_label, '')), 60), '');
begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  insert into public.usta_push_subscriptions as s (tenant_id, user_id, endpoint, p256dh, auth_secret, device_label, created_at)
  values (p_tenant_id, auth.uid(), p_endpoint, p_p256dh, p_auth, v_label, clock_timestamp())
  on conflict (tenant_id, endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh,
    auth_secret = excluded.auth_secret, device_label = excluded.device_label, failure_count = 0,
    created_at = case when s.user_id = excluded.user_id then s.created_at else excluded.created_at end
  returning id into v_id;
  delete from public.usta_push_subscriptions where id in (select id from public.usta_push_subscriptions
    where tenant_id = p_tenant_id and user_id = auth.uid() order by created_at desc, id offset 10);
  return v_id;
exception when check_violation then
  raise exception 'invalid push subscription' using errcode = '22023', hint = 'invalid_subscription';
end $$;
revoke all on function public.register_usta_push_v1(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.register_usta_push_v1(uuid, text, text, text, text, text) to authenticated;

-- The caller's own phones of the business (no endpoint, no keys).
create function public.usta_push_devices_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'deviceLabel', device_label, 'createdAt', created_at,
      'lastSuccessAt', last_success_at) order by created_at desc), '[]'::jsonb)
    from public.usta_push_subscriptions where tenant_id = p_tenant_id and user_id = auth.uid());
end $$;
revoke all on function public.usta_push_devices_v1(uuid) from public, anon;
grant execute on function public.usta_push_devices_v1(uuid) to authenticated;

-- "Abmelden" of a phone: deletes one of the caller's own subscriptions (any member may always revoke their own, also
-- in a suspended business). Returns whether one was deleted.
create function public.revoke_usta_push_v1(p_tenant_id uuid, p_subscription_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  delete from public.usta_push_subscriptions where id = p_subscription_id and tenant_id = p_tenant_id and user_id = auth.uid();
  return found;
end $$;
revoke all on function public.revoke_usta_push_v1(uuid, uuid) from public, anon;
grant execute on function public.revoke_usta_push_v1(uuid, uuid) to authenticated;
