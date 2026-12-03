-- DEV-017: health snapshot and alerting for go-live.
-- Prepared migration ONLY. Never apply to production without review.
-- * ops_health_v1 (tenant, owner/admin) and ops_platform_health_v1 (service role): one snapshot of
--   what needs a human: stuck online payments, payment alerts without a decision, failed or stuck
--   order e-mails, paid orders nobody accepted, reconciliation lag, job heartbeats. Counts only.
-- * platform_alert_settings: platform alert recipients, sender, thresholds. Superadmin (operator)
--   only; the operator's recipient is configuration (supabase/seed/platform_alert_settings.sql).
-- * tenant_alert_settings: a tenant's own alert e-mail, empty by default (then only the platform
--   recipients are alerted). Owners and admins edit it in admin; API and AI clients use the same
--   role-checked RPC, audited in tenant_admin_audit_events.
-- * ops_alert_runs / ops_alert_state: lease and dedupe state of the ordering Worker's alert cron.
--   The Worker decides what is due and sends the mail; the database only stores what was sent.
-- Nothing here holds customer data: no name, e-mail, phone, address, token or provider body.

create table public.platform_alert_settings (
  id boolean primary key default true check (id),
  recipients text[] not null default '{}' check (cardinality(recipients) <= 10),
  sender text,
  timezone text not null default 'Europe/Berlin',
  thresholds jsonb not null default '{}'::jsonb check (jsonb_typeof(thresholds) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.platform_alert_settings(id) values (true);

create table public.platform_audit_events (
  id bigint generated always as identity primary key,
  actor text,
  source text not null check (source in ('sql','api','ai')),
  action text not null,
  previous jsonb,
  next jsonb,
  created_at timestamptz not null default now()
);

create table public.tenant_alert_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  alert_email text check (alert_email is null or (length(alert_email) <= 254 and alert_email ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$')),
  -- Failed alert mails to alert_email since its last delivery; the Worker backs off and admin shows it.
  delivery_failed_count integer not null default 0,
  delivery_failed_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- One row: the alert cron's lease (a second run while one holds it does nothing) and heartbeat.
create table public.ops_alert_runs (
  id boolean primary key default true check (id),
  run_id uuid,
  lease_until timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz,
  last_summary jsonb,
  test_requested_at timestamptz
);
insert into public.ops_alert_runs(id) values (true);

-- Dedupe: one row per active signal and audience. Rows of signals that cleared are deleted, so the
-- next occurrence alerts at once.
create table public.ops_alert_state (
  key text primary key check (key ~ '^[a-z0-9:_-]{1,200}$'),
  last_value integer not null,
  first_seen_at timestamptz not null,
  last_sent_at timestamptz,
  sent_count integer not null default 0
);

alter table public.platform_alert_settings enable row level security;
alter table public.platform_audit_events enable row level security;
alter table public.tenant_alert_settings enable row level security;
alter table public.ops_alert_runs enable row level security;
alter table public.ops_alert_state enable row level security;
revoke all on public.platform_alert_settings, public.platform_audit_events, public.tenant_alert_settings,
  public.ops_alert_runs, public.ops_alert_state from public, anon, authenticated;

-- max(reconciled_at) for the public /api/health probe.
create index checkout_attempts_reconciled_at_idx on public.checkout_attempts(reconciled_at);
create index order_notification_outbox_failed_idx on public.order_notification_outbox(failed_at)
  where processed_at is null and failed_at is not null;

-- Thresholds: *Minutes are ages, *Count the number of hits that raise an alert (0 = signal off).
-- repeatMinutes is the first reminder for an unchanged signal; reminders double up to maxRepeatMinutes.
create function public.ops_alert_default_thresholds() returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select '{"checkoutStuckMinutes":30,"checkoutStuckCount":1,"checkoutNeedsReviewCount":1,"paymentAlertsOpenCount":1,
    "outboxFailedCount":1,"outboxStuckMinutes":90,"outboxStuckCount":1,"ordersUnacknowledgedMinutes":20,
    "ordersUnacknowledgedCount":1,"reconciliationOverdueMinutes":15,"reconciliationOverdueCount":1,
    "jobStaleMinutes":20,"repeatMinutes":60,"maxRepeatMinutes":1440}'::jsonb;
$$;
create function public.ops_alert_thresholds() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.ops_alert_default_thresholds() || coalesce((select thresholds from public.platform_alert_settings where id), '{}'::jsonb);
$$;
revoke all on function public.ops_alert_default_thresholds() from public, anon, authenticated;
revoke all on function public.ops_alert_thresholds() from public, anon, authenticated;

-- The snapshot of one tenant. Windows: stuck payments and unaccepted orders look back 24 hours (an
-- abandoned checkout is not news forever); review cases and payment alerts stay until a human acts.
-- reconciliationOverdue mirrors the Worker's claim windows (2 min Stripe grace, 30 min PayPal abandon,
-- 10 min stale): attempts that reconciliation should have picked up but has not, lease included.
create function public.ops_health_snapshot(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t jsonb := public.ops_alert_thresholds();
  v_stuck interval := make_interval(mins => (t->>'checkoutStuckMinutes')::int);
  v_outbox interval := make_interval(mins => (t->>'outboxStuckMinutes')::int);
  v_orders interval := make_interval(mins => (t->>'ordersUnacknowledgedMinutes')::int);
  v_overdue interval := make_interval(mins => (t->>'reconciliationOverdueMinutes')::int);
begin
  return jsonb_build_object(
    'checkoutStuck', (select count(*) from public.checkout_attempts a
      join public.orders o on o.id = a.order_id and o.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and a.status in ('reserved','ready') and o.payment_status = 'pending'
        and a.created_at < now() - v_stuck and a.created_at > now() - interval '24 hours'),
    'checkoutNeedsReview', (select count(*) from public.checkout_attempts a
      join public.orders o on o.id = a.order_id and o.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and a.status in ('reserved','ready') and o.payment_status = 'pending'
        and a.reconcile_outcome ~ '(mismatch|ambiguous|unhandled|not_found|rejected|missing_reference)$'),
    'paymentAlertsOpen', (select count(*) from public.orders o where o.tenant_id = p_tenant_id
      and (o.payment_late_confirmed_at is not null or o.payment_on_cancelled_at is not null)
      and o.payment_alert_acknowledged_at is null),
    'outboxFailed', (select count(*) from public.order_notification_outbox n where n.tenant_id = p_tenant_id
      and n.processed_at is null and n.failed_at > now() - interval '24 hours'
      and n.last_error is distinct from 'legacy_unprocessed'),
    'outboxStuck', (select count(*) from public.order_notification_outbox n where n.tenant_id = p_tenant_id
      and n.processed_at is null and n.failed_at is null and n.created_at < now() - v_outbox),
    'ordersUnacknowledged', (select count(*) from public.orders o where o.tenant_id = p_tenant_id
      and o.status = 'new' and (o.payment_status = 'paid' or (o.payment_method = 'cash' and o.payment_status = 'pending'))
      and o.created_at < now() - v_orders and o.created_at > now() - interval '24 hours'),
    'reconciliationOverdue', (select count(*) from public.checkout_attempts a
      join public.orders o on o.id = a.order_id and o.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and o.payment_status = 'pending'
        and (a.reconcile_lease_until is null or a.reconcile_lease_until < now() - v_overdue)
        and ((a.status = 'reserved' and a.provider_reference is null
              and a.created_at < now() - v_overdue - case when a.provider = 'stripe' then interval '2 minutes' else interval '30 minutes' end)
          or (a.status = 'ready' and a.provider = 'paypal' and a.capture_started_at < now() - v_overdue - interval '10 minutes')
          or (a.status = 'ready' and a.provider = 'stripe' and a.updated_at < now() - v_overdue - interval '10 minutes'))),
    'outboxErrors', (select coalesce(jsonb_object_agg(e, c), '{}'::jsonb) from (
      select coalesce(n.last_error, 'no_attempt') e, count(*) c from public.order_notification_outbox n
      where n.tenant_id = p_tenant_id and n.processed_at is null and n.last_error is distinct from 'legacy_unprocessed'
        and (n.failed_at > now() - interval '24 hours' or (n.failed_at is null and n.created_at < now() - v_outbox))
      group by 1) x),
    'lastReconciledAt', (select max(a.reconciled_at) from public.checkout_attempts a where a.tenant_id = p_tenant_id));
end $$;
revoke all on function public.ops_health_snapshot(uuid) from public, anon, authenticated;

create function public.ops_job_heartbeats() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'notificationSweeperLastRunAt', (select last_run_at from public.order_notification_sweeper_status where id),
    'opsAlertsLastRunAt', r.last_started_at, 'opsAlertsLastFinishedAt', r.last_finished_at,
    'opsAlertsMailFailed', coalesce((r.last_summary->>'mailFailed')::int, 0),
    'lastReconciledAt', (select max(reconciled_at) from public.checkout_attempts))
  from public.ops_alert_runs r where r.id;
$$;
revoke all on function public.ops_job_heartbeats() from public, anon, authenticated;

-- Tenant view: owners and admins of the tenant (suspended tenants stay readable). The same RPC serves
-- the admin UI and API/AI clients. Superadmin access to a tenant comes later (ticket-scoped, audited).
create function public.ops_health_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('generatedAt', now(), 'tenantId', p_tenant_id) || public.ops_health_snapshot(p_tenant_id);
end $$;
revoke all on function public.ops_health_v1(uuid) from public, anon;
grant execute on function public.ops_health_v1(uuid) to authenticated;

-- Platform view for the operator (SQL editor or service role): every tenant with something to report,
-- plus the job heartbeats.
create function public.ops_platform_health_v1() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('generatedAt', now(), 'thresholds', public.ops_alert_thresholds(),
    'jobs', public.ops_job_heartbeats(),
    'tenants', coalesce((select jsonb_agg(x.v order by x.v->>'name') from (
      select jsonb_build_object('tenantId', t.id, 'name', t.name, 'isActive', t.is_active) || public.ops_health_snapshot(t.id) v
      from public.tenants t) x
      where (x.v->>'checkoutStuck')::int + (x.v->>'checkoutNeedsReview')::int + (x.v->>'paymentAlertsOpen')::int
        + (x.v->>'outboxFailed')::int + (x.v->>'outboxStuck')::int + (x.v->>'ordersUnacknowledged')::int
        + (x.v->>'reconciliationOverdue')::int > 0), '[]'::jsonb));
$$;
revoke all on function public.ops_platform_health_v1() from public, anon, authenticated;
grant execute on function public.ops_platform_health_v1() to service_role;

-- /api/health of the ordering Worker: one cheap call that proves the database answers and reports the
-- job heartbeats. No tenant data.
create function public.ops_status_v1() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.ops_job_heartbeats() || jsonb_build_object(
    'jobStaleMinutes', (public.ops_alert_thresholds()->>'jobStaleMinutes')::int,
    'alertRecipientsConfigured', (select cardinality(recipients) > 0 and sender is not null from public.platform_alert_settings where id));
$$;
revoke all on function public.ops_status_v1() from public, anon, authenticated;
grant execute on function public.ops_status_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Platform alert settings (superadmin only: service role or the SQL editor, audited).
-- ---------------------------------------------------------------------------------------------
create function public.platform_alert_settings_snapshot() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('recipients', to_jsonb(s.recipients), 'sender', s.sender, 'timezone', s.timezone,
    'thresholds', public.ops_alert_thresholds(), 'updatedAt', s.updated_at, 'updatedBy', s.updated_by)
  from public.platform_alert_settings s where s.id;
$$;
revoke all on function public.platform_alert_settings_snapshot() from public, anon, authenticated;

create function public.get_platform_alert_settings_v1() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.platform_alert_settings_snapshot();
$$;
revoke all on function public.get_platform_alert_settings_v1() from public, anon, authenticated;
grant execute on function public.get_platform_alert_settings_v1() to service_role;

-- Partial update. Keys: recipients (array of addresses), sender ("Name <address>" on a Resend-verified
-- domain), timezone, thresholds (object; a key set to null returns to its default).
create function public.set_platform_alert_settings_v1(p_settings jsonb, p_source text default 'sql', p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_before jsonb; v_after jsonb; v_email text := '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$';
  v_recipients text[]; v_sender text; v_tz text; v_key text; v_value jsonb; v_thresholds jsonb;
begin
  if p_source is null or p_source not in ('sql','api','ai') then raise exception 'invalid source' using errcode = '22023'; end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then raise exception 'settings must be an object' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_object_keys(p_settings) k where k not in ('recipients','sender','timezone','thresholds')) then
    raise exception 'unknown settings key' using errcode = '22023';
  end if;
  if p_settings ? 'recipients' then
    if jsonb_typeof(p_settings->'recipients') <> 'array' then raise exception 'recipients must be an array' using errcode = '22023'; end if;
    select coalesce(array_agg(distinct lower(btrim(r))), '{}') into v_recipients from jsonb_array_elements_text(p_settings->'recipients') r;
    if cardinality(v_recipients) > 10 or exists (select 1 from unnest(v_recipients) r where r !~ v_email or length(r) > 254) then
      raise exception 'invalid recipient' using errcode = '22023';
    end if;
  end if;
  v_sender := nullif(btrim(p_settings->>'sender'), '');
  if v_sender is not null and v_sender !~ ('^([^<>"\r\n]{1,80} <[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+>|[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+)$') then
    raise exception 'invalid sender' using errcode = '22023';
  end if;
  v_tz := nullif(btrim(p_settings->>'timezone'), '');
  if p_settings ? 'timezone' and (v_tz is null or not exists (select 1 from pg_timezone_names where name = v_tz)) then
    raise exception 'invalid timezone' using errcode = '22023';
  end if;
  select thresholds into v_thresholds from public.platform_alert_settings where id for update;
  if p_settings ? 'thresholds' then
    if jsonb_typeof(p_settings->'thresholds') <> 'object' then raise exception 'thresholds must be an object' using errcode = '22023'; end if;
    for v_key, v_value in select * from jsonb_each(p_settings->'thresholds') loop
      if not public.ops_alert_default_thresholds() ? v_key then raise exception 'unknown threshold %', v_key using errcode = '22023'; end if;
      if jsonb_typeof(v_value) = 'null' then v_thresholds := v_thresholds - v_key; continue; end if;
      if jsonb_typeof(v_value) <> 'number' or v_value::text !~ '^\d+$' or v_value::text::bigint > 10080
         or (v_key like '%Minutes' and v_value::text::bigint < 1) then
        raise exception 'invalid value for threshold %', v_key using errcode = '22023';
      end if;
      v_thresholds := v_thresholds || jsonb_build_object(v_key, v_value);
    end loop;
  end if;
  v_before := public.platform_alert_settings_snapshot();
  update public.platform_alert_settings set
    recipients = case when p_settings ? 'recipients' then v_recipients else recipients end,
    sender = case when p_settings ? 'sender' then v_sender else sender end,
    timezone = coalesce(v_tz, timezone),
    thresholds = v_thresholds,
    updated_at = now(), updated_by = left(nullif(btrim(p_actor), ''), 80)
  where id;
  v_after := public.platform_alert_settings_snapshot();
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (left(nullif(btrim(p_actor), ''), 80), p_source, 'platform_alert_settings.updated', v_before - 'updatedAt', v_after - 'updatedAt');
  return v_after;
end $$;
revoke all on function public.set_platform_alert_settings_v1(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.set_platform_alert_settings_v1(jsonb, text, text) to service_role;

-- Fire drill: the next alert run mails a test alert to the platform recipients.
create function public.request_ops_test_alert_v1(p_source text default 'sql', p_actor text default null) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_source is null or p_source not in ('sql','api','ai') then raise exception 'invalid source' using errcode = '22023'; end if;
  update public.ops_alert_runs set test_requested_at = now() where id;
  insert into public.platform_audit_events(actor, source, action) values (left(nullif(btrim(p_actor), ''), 80), p_source, 'ops_alert.test_requested');
  return true;
end $$;
revoke all on function public.request_ops_test_alert_v1(text, text) from public, anon, authenticated;
grant execute on function public.request_ops_test_alert_v1(text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Tenant alert e-mail (owners and admins; admin UI, API and AI use the same audited RPCs).
-- ---------------------------------------------------------------------------------------------
create function public.get_tenant_alert_settings_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return (select jsonb_build_object('alertEmail', s.alert_email, 'alertDeliveryFailedAt', s.delivery_failed_at,
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'))
    from (select 1) x left join public.tenant_alert_settings s on s.tenant_id = p_tenant_id);
end $$;
revoke all on function public.get_tenant_alert_settings_v1(uuid) from public, anon;
grant execute on function public.get_tenant_alert_settings_v1(uuid) to authenticated;

-- Keys: alertEmail (empty or null clears it). p_source: admin_ui, api or ai.
create function public.set_tenant_alert_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before text; v_after text;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then raise exception 'settings must be an object' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_object_keys(p_settings) k where k <> 'alertEmail') then
    raise exception 'unknown settings key' using errcode = '22023';
  end if;
  v_after := lower(nullif(btrim(p_settings->>'alertEmail'), ''));
  if v_after is not null and (length(v_after) > 254 or v_after !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$') then
    raise exception 'invalid e-mail address' using errcode = '22023';
  end if;
  select alert_email into v_before from public.tenant_alert_settings where tenant_id = p_tenant_id for update;
  if p_settings ? 'alertEmail' and v_after is distinct from v_before then
    insert into public.tenant_alert_settings(tenant_id, alert_email, updated_at, updated_by)
    values (p_tenant_id, v_after, now(), auth.uid())
    on conflict (tenant_id) do update set alert_email = excluded.alert_email, delivery_failed_count = 0, delivery_failed_at = null,
      updated_at = now(), updated_by = auth.uid();
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'alert_settings.updated', 'ops_alerts',
      jsonb_build_object('alert_email', v_before), jsonb_build_object('alert_email', v_after));
  end if;
  return public.get_tenant_alert_settings_v1(p_tenant_id);
end $$;
revoke all on function public.set_tenant_alert_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_tenant_alert_settings_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Alert cron (ordering Worker, service role). begin takes the lease and returns everything the
-- Worker needs in one call; finish stores the new dedupe state and releases the lease.
-- ---------------------------------------------------------------------------------------------
create function public.begin_ops_alert_run_v1(p_lease_seconds integer default 240) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run uuid := gen_random_uuid(); v_test boolean;
begin
  update public.ops_alert_runs set run_id = v_run,
    lease_until = now() + make_interval(secs => least(greatest(coalesce(p_lease_seconds, 240), 30), 900)),
    last_started_at = now()
  where id and (lease_until is null or lease_until <= now())
  returning test_requested_at is not null into v_test;
  if not found then return null; end if;
  return jsonb_build_object('runId', v_run, 'testRequested', v_test,
    'settings', (select jsonb_build_object('recipients', to_jsonb(s.recipients), 'sender', s.sender, 'timezone', s.timezone,
      'thresholds', public.ops_alert_thresholds()) from public.platform_alert_settings s where s.id),
    'jobs', public.ops_job_heartbeats(),
    'tenants', coalesce((select jsonb_agg(x.v) from (
      select jsonb_build_object('tenantId', t.id, 'name', t.name, 'timezone', t.timezone,
        'alertEmail', a.alert_email, 'alertFailedCount', coalesce(a.delivery_failed_count, 0), 'alertFailedAt', a.delivery_failed_at,
        'health', public.ops_health_snapshot(t.id) - 'outboxErrors' - 'lastReconciledAt') v
      from public.tenants t left join public.tenant_alert_settings a on a.tenant_id = t.id) x
      where exists (select 1 from jsonb_each(x.v->'health') h where h.value::text::int > 0)), '[]'::jsonb),
    'state', coalesce((select jsonb_agg(jsonb_build_object('key', s.key, 'lastValue', s.last_value, 'firstSeenAt', s.first_seen_at,
      'lastSentAt', s.last_sent_at, 'sentCount', s.sent_count)) from public.ops_alert_state s), '[]'::jsonb));
end $$;
revoke all on function public.begin_ops_alert_run_v1(integer) from public, anon, authenticated;
grant execute on function public.begin_ops_alert_run_v1(integer) to service_role;

-- p_state replaces the whole dedupe state. p_summary keeps counts only (non-negative integers).
-- p_tenant_delivery: [{tenantId, alertEmail, delivered}] per tenant mail sent; applies only while the address is unchanged.
create function public.finish_ops_alert_run_v1(p_run_id uuid, p_state jsonb, p_summary jsonb, p_test_sent boolean default false,
  p_tenant_delivery jsonb default '[]')
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from public.ops_alert_runs where id and run_id = p_run_id and lease_until > now() for update;
  if not found or jsonb_typeof(p_state) is distinct from 'array' then return false; end if;
  delete from public.ops_alert_state where true;
  insert into public.ops_alert_state(key, last_value, first_seen_at, last_sent_at, sent_count)
  select e->>'key', (e->>'lastValue')::int, (e->>'firstSeenAt')::timestamptz, (e->>'lastSentAt')::timestamptz,
    coalesce((e->>'sentCount')::int, 0)
  from jsonb_array_elements(p_state) e;
  update public.tenant_alert_settings a set
    delivery_failed_count = case when (d->>'delivered')::boolean then 0 else a.delivery_failed_count + 1 end,
    delivery_failed_at = case when (d->>'delivered')::boolean then null else now() end
  from jsonb_array_elements(case when jsonb_typeof(p_tenant_delivery) = 'array' then p_tenant_delivery else '[]' end) d
  where a.tenant_id::text = d->>'tenantId' and a.alert_email = d->>'alertEmail';
  update public.ops_alert_runs set lease_until = null, last_finished_at = now(),
    last_summary = (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(coalesce(p_summary, '{}'::jsonb)) s(k, v)
      where k ~ '^[A-Za-z]{1,40}$' and jsonb_typeof(v) = 'number' and v::text ~ '^\d{1,9}$'),
    test_requested_at = case when p_test_sent then null else test_requested_at end
  where id;
  return true;
end $$;
revoke all on function public.finish_ops_alert_run_v1(uuid, jsonb, jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ops_alert_run_v1(uuid, jsonb, jsonb, boolean, jsonb) to service_role;
