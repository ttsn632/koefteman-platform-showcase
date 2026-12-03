-- Chef-Briefing (docs/CHEF_BRIEFING.md, gap report P18). Owner, 02.12.2026: "muss fertig sein" before the video shoot;
-- "ohne meta": the owner is reached by e-mail and in the Usta chat of the admin, never through WhatsApp or Meta.
-- Every morning Usta reports the day before: revenue and orders by channel (against the same weekday a week earlier),
-- what was left open or unpaid, HACCP gaps and values out of limit, new Belege and Briefe and what waits for a review,
-- open Personalbögen and the Z-Bericht. Only counts, sums and the names of cold stores: never a guest's name, e-mail,
-- phone, address or note, never a Beleg's sender or subject, never an employee's name. Computed in SQL from the
-- existing tables, without a model call. Usta only reports; it never acts on its own.
-- * tenant_briefing_settings: per tenant the hour of the morning e-mail (05–11, the tenant's time zone) and the last run
--   (at most one run per tenant and day, like the Z-Berichte). A row appears with the first change or run.
-- * tenant_member_preferences: per person and tenant the start page of the admin ('admin' or 'chef', the Chef-Chat) and
--   whether the person gets the briefing by e-mail (opt-in, owners and admins only). Removed with the membership.
-- * owner_briefing_facts (internal): the briefing of one tenant and day as JSON.
-- * owner_briefing_v1: the briefing for the admin (owners and admins of the tenant): Chef-Chat and Übersicht.
-- * get_owner_briefing_settings_v1 / set_owner_briefing_settings_v1: the person's start page and e-mail opt-in, the
--   tenant's hour (owners and admins of an active tenant; changes audited).
-- * claim_owner_briefings_v1 / record_owner_briefing_run_v1: the admin Worker's cron (service role).
-- Explicit GRANT/REVOKE on every new table and function (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.tenant_briefing_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- The hour of the morning e-mail in the tenant's time zone: the first cron tick from this hour (until 12:00).
  send_hour smallint not null default 7 check (send_hour between 5 and 11),
  -- The local day of the last claimed run (claim_owner_briefings_v1 claims each tenant at most once a day).
  run_date date,
  -- Outcome of the last run: when it ended, to how many people it went, and why it failed (null: it went through).
  checked_at timestamptz,
  last_sent integer check (last_sent is null or last_sent >= 0),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_.:-]{1,64}$'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.tenant_briefing_settings enable row level security;
create policy tenant_briefing_settings_select_manager on public.tenant_briefing_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.tenant_briefing_settings from public, anon, authenticated, service_role;
grant select on public.tenant_briefing_settings to authenticated;
comment on table public.tenant_briefing_settings is
  'Chef-Briefing: hour of the morning e-mail and the last run per tenant. Written by the briefing RPCs only.';

create table public.tenant_member_preferences (
  tenant_id uuid not null,
  user_id uuid not null,
  -- Where the admin opens: 'admin' (as before: the last page or the role's first page) or 'chef' (the Chef-Chat).
  start_page text not null default 'admin' check (start_page in ('admin','chef')),
  -- The Chef-Briefing every morning by e-mail to the person's login address (opt-in; owners and admins only).
  briefing_email boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id),
  foreign key (tenant_id, user_id) references public.tenant_users(tenant_id, user_id) on delete cascade
);
create index tenant_member_preferences_briefing_idx on public.tenant_member_preferences(tenant_id) where briefing_email;
alter table public.tenant_member_preferences enable row level security;
create policy tenant_member_preferences_select_own on public.tenant_member_preferences for select to authenticated
  using (user_id = auth.uid() and public.is_tenant_member(tenant_id));
revoke all on public.tenant_member_preferences from public, anon, authenticated, service_role;
grant select on public.tenant_member_preferences to authenticated;
comment on table public.tenant_member_preferences is
  'Per person and tenant: admin start page (admin or Chef-Chat) and the Chef-Briefing e-mail opt-in. Written by set_owner_briefing_settings_v1 only.';

-- ---------------------------------------------------------------------------------------------
-- The briefing
-- ---------------------------------------------------------------------------------------------
-- A tenant's wall-clock time; an unknown time zone falls back to Berlin instead of failing the run of every tenant.
create function public.owner_briefing_local(p_timezone text, p_at timestamptz) returns timestamp
language plpgsql stable set search_path = public, pg_temp as $$
begin
  return p_at at time zone coalesce(nullif(p_timezone, ''), 'Europe/Berlin');
exception when others then
  return p_at at time zone 'Europe/Berlin';
end $$;
revoke all on function public.owner_briefing_local(text, timestamptz) from public, anon, authenticated, service_role;

-- The briefing of one tenant for one day (its local day p_day). Aggregates only. Revenue counts like the Übersicht
-- (overviewModel.ts countsAsRevenue): not cancelled, payment neither failed nor refunded, and cash or card at the
-- counter or an online payment that is paid or authorised.
create function public.owner_briefing_facts(p_tenant_id uuid, p_day date, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_name text; v_from timestamptz; v_until timestamptz; v_week_from timestamptz; v_week_until timestamptz;
  v_hours public.tenant_opening_hours%rowtype; v_open boolean; v_remind_opening boolean := true; v_remind_closing boolean := true;
  v_devices integer; v_sales jsonb; v_week jsonb; v_channels jsonb; v_open_orders jsonb; v_haccp jsonb; v_documents jsonb; v_staff jsonb;
  v_z jsonb; v_health jsonb; v_missing jsonb;
begin
  select coalesce(nullif(timezone, ''), 'Europe/Berlin'), name into v_tz, v_name from public.tenants where id = p_tenant_id;
  if not found or p_day is null then raise exception 'Tenant or day missing' using errcode = '22023', hint = 'invalid_input'; end if;
  begin
    v_from := p_day::timestamp at time zone v_tz;
  exception when others then
    v_tz := 'Europe/Berlin'; v_from := p_day::timestamp at time zone v_tz;
  end;
  v_until := (p_day + 1)::timestamp at time zone v_tz;
  v_week_from := (p_day - 7)::timestamp at time zone v_tz;
  v_week_until := (p_day - 6)::timestamp at time zone v_tz;

  -- Revenue and orders of the day, by channel; the same weekday a week earlier for the comparison.
  with day_orders as (
    select o.channel::text as channel, o.total_cents,
      (o.status <> 'cancelled' and o.payment_status not in ('failed','refunded')
        and (o.payment_method in ('cash','card') or o.payment_status in ('paid','authorized'))) as counts,
      o.status = 'cancelled' as cancelled
    from public.orders o where o.tenant_id = p_tenant_id and o.created_at >= v_from and o.created_at < v_until
  )
  select jsonb_build_object(
      'revenueCents', coalesce(sum(total_cents) filter (where counts), 0),
      'orders', count(*) filter (where counts),
      'cancelled', count(*) filter (where cancelled)),
    coalesce((select jsonb_agg(jsonb_build_object('channel', c.channel, 'orders', c.n, 'revenueCents', c.cents) order by c.cents desc, c.channel)
      from (select channel, count(*) n, sum(total_cents) cents from day_orders where counts group by channel) c), '[]'::jsonb)
  into v_sales, v_channels from day_orders;

  select jsonb_build_object(
      'revenueCents', coalesce(sum(o.total_cents), 0),
      'orders', count(*))
  into v_week from public.orders o where o.tenant_id = p_tenant_id and o.created_at >= v_week_from and o.created_at < v_week_until
    and o.status <> 'cancelled' and o.payment_status not in ('failed','refunded')
    and (o.payment_method in ('cash','card') or o.payment_status in ('paid','authorized'));

  -- Left open: orders of the last seven days up to the end of the day that are not finished (neither handed over,
  -- delivered nor cancelled). An online order whose payment never came through is no order yet and is left out.
  select jsonb_build_object(
      'orders', count(*),
      'unpaid', count(*) filter (where o.payment_status = 'pending'))
  into v_open_orders from public.orders o
  where o.tenant_id = p_tenant_id and o.created_at >= v_until - interval '7 days' and o.created_at < v_until
    and o.status not in ('picked_up','delivered','cancelled')
    and not (o.status = 'new' and o.payment_method not in ('cash','card') and o.payment_status <> 'paid' and o.payment_status <> 'authorized');

  -- Payment alerts nobody acknowledged yet (late payment, payment on a cancelled order): as on the alarm.
  select jsonb_build_object('paymentAlerts', count(*)) into v_health from public.orders o where o.tenant_id = p_tenant_id
    and (o.payment_late_confirmed_at is not null or o.payment_on_cancelled_at is not null) and o.payment_alert_acknowledged_at is null;

  -- HACCP: on an opening day (tenant_opening_hours), each round the kitchen app asks for (haccp_settings) must have a
  -- value of every active cold store; the gaps are counted per round. Values out of limit of the day by cold store.
  select * into v_hours from public.tenant_opening_hours where tenant_id = p_tenant_id and weekday = extract(isodow from p_day);
  v_open := found and not v_hours.is_closed and v_hours.opens_at is not null and v_hours.closes_at is not null and v_hours.opens_at <> v_hours.closes_at;
  select remind_opening, remind_closing into v_remind_opening, v_remind_closing from public.haccp_settings where tenant_id = p_tenant_id;
  v_remind_opening := coalesce(v_remind_opening, true); v_remind_closing := coalesce(v_remind_closing, true);
  select count(*) into v_devices from public.haccp_devices where tenant_id = p_tenant_id and is_active;
  select coalesce(jsonb_agg(jsonb_build_object('round', r.round, 'devices', r.missing) order by r.ord), '[]'::jsonb) into v_missing
  from (
    select x.round, x.ord, (select count(*) from public.haccp_devices d where d.tenant_id = p_tenant_id and d.is_active
        and not exists (select 1 from public.haccp_temperature_readings h where h.tenant_id = p_tenant_id and h.kind = 'device'
          and h.device_id = d.id and h.business_date = p_day and h.round = x.round)) as missing
    from (values ('opening', 1, v_remind_opening), ('closing', 2, v_remind_closing)) x(round, ord, wanted)
    where v_open and x.wanted and v_devices > 0
  ) r where r.missing > 0;
  select jsonb_build_object('devices', v_devices, 'openDay', v_open, 'missing', v_missing,
      'outOfLimit', (select count(*) from public.haccp_temperature_readings h where h.tenant_id = p_tenant_id and h.business_date = p_day and h.out_of_limit),
      'outOfLimitPlaces', coalesce((select jsonb_agg(p.place order by p.place) from (
        select distinct coalesce(h.device_name, case h.core_type when 'koefte' then 'Kerntemperatur Köfte' when 'poultry' then 'Kerntemperatur Geflügel'
          when 'hot_holding' then 'Heißhalten' else 'Kerntemperatur' end) as place
        from public.haccp_temperature_readings h where h.tenant_id = p_tenant_id and h.business_date = p_day and h.out_of_limit) p), '[]'::jsonb))
  into v_haccp;

  -- Belege and Briefe: what came in on the day, what waits for a review, what could not be sent to the bookkeeping.
  select jsonb_build_object(
      'received', count(*) filter (where d.created_at >= v_from and d.created_at < v_until and d.source <> 'hellocash'),
      'letters', count(*) filter (where d.created_at >= v_from and d.created_at < v_until and d.document_type = 'letter'),
      'toReview', count(*) filter (where d.status = 'review'),
      'sendFailed', count(*) filter (where d.send_state = 'failed'))
  into v_documents from public.accounting_documents d where d.tenant_id = p_tenant_id;

  -- Personalbögen: still to be filled in by the employee, and handed in but not checked yet. Hours worked come with the
  -- time recording (Zeiterfassung); until then null.
  select jsonb_build_object(
      'formsOpen', count(*) filter (where s.status in ('invited','in_progress')),
      'formsToCheck', count(*) filter (where s.status = 'submitted'),
      'hours', null)
  into v_staff from public.staff_records s where s.tenant_id = p_tenant_id and (s.exit_date is null or s.exit_date >= p_day);

  -- The Z-Bericht from HelloCash: only while HelloCash is connected.
  if exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider = 'hellocash' and i.status = 'connected'
      and i.external_account_id is not null) then
    select jsonb_build_object(
        'stored', exists (select 1 from public.hellocash_z_reports z where z.tenant_id = p_tenant_id and z.closed_at >= v_from
          and z.closed_at < v_until + interval '12 hours'),
        'errorCode', (select s.last_error_code from public.hellocash_z_report_settings s where s.tenant_id = p_tenant_id))
    into v_z;
  end if;

  return jsonb_build_object('version', 1, 'tenantName', v_name, 'timezone', v_tz, 'day', p_day, 'generatedAt', p_now,
    'sales', v_sales || jsonb_build_object('channels', v_channels, 'lastWeek', v_week),
    'open', v_open_orders || v_health,
    'haccp', v_haccp, 'documents', v_documents, 'staff', v_staff, 'zReport', v_z);
end $$;
revoke all on function public.owner_briefing_facts(uuid, date, timestamptz) from public, anon, authenticated, service_role;

-- The briefing in the admin (Chef-Chat, Übersicht): owners and admins of the tenant (a suspended tenant stays
-- readable). Always yesterday in the tenant's time zone.
create function public.owner_briefing_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins see the briefing' using errcode = '42501';
  end if;
  return public.owner_briefing_facts(p_tenant_id,
    public.owner_briefing_local((select timezone from public.tenants where id = p_tenant_id), now())::date - 1);
end $$;
revoke all on function public.owner_briefing_v1(uuid) from public, anon;
grant execute on function public.owner_briefing_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Settings (the signed-in person)
-- ---------------------------------------------------------------------------------------------
-- {available, startPage, briefingEmail, sendHour, lastRun}. available: whether the person may have the briefing and the
-- Chef-Chat (owner or admin); for every other role startPage is 'admin' and nothing else is answered. lastRun.retrying:
-- the day was given back and claim_owner_briefings_v1 takes it again today (an hour after the check, before noon).
create function public.get_owner_briefing_settings_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_manager boolean; p public.tenant_member_preferences%rowtype; s public.tenant_briefing_settings%rowtype;
  v_tz text; v_next timestamp; v_local timestamp;
begin
  if p_tenant_id is null or not public.is_tenant_member(p_tenant_id) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  v_manager := public.has_tenant_role(p_tenant_id, '{owner,admin}');
  if not v_manager then return jsonb_build_object('available', false, 'startPage', 'admin'); end if;
  select * into p from public.tenant_member_preferences where tenant_id = p_tenant_id and user_id = auth.uid();
  select * into s from public.tenant_briefing_settings where tenant_id = p_tenant_id;
  select timezone into v_tz from public.tenants where id = p_tenant_id;
  v_next := public.owner_briefing_local(v_tz, s.checked_at + interval '1 hour');
  v_local := public.owner_briefing_local(v_tz, now());
  return jsonb_build_object('available', true, 'startPage', coalesce(p.start_page, 'admin'), 'briefingEmail', coalesce(p.briefing_email, false),
    'sendHour', coalesce(s.send_hour, 7),
    'lastRun', case when s.checked_at is null then null else jsonb_build_object('runDate', s.run_date, 'checkedAt', s.checked_at,
      'sent', s.last_sent, 'errorCode', s.last_error_code,
      'retrying', s.run_date is null and s.last_error_code is not null
        and v_next::date = v_local::date and extract(hour from greatest(v_next, v_local)) < 12) end);
end $$;
revoke all on function public.get_owner_briefing_settings_v1(uuid) from public, anon;
grant execute on function public.get_owner_briefing_settings_v1(uuid) to authenticated;

-- Partial update. Keys: startPage ('admin' | 'chef') and briefingEmail (boolean) for the person themself; sendHour
-- (5–11) for the tenant. Owners and admins of an active tenant; every change is audited (no address in the audit).
create function public.set_owner_briefing_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_actor uuid := auth.uid(); p public.tenant_member_preferences%rowtype; v_hour smallint; v_before_hour smallint;
  v_start text; v_email boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, v_actor, p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then raise exception 'settings must be an object' using errcode = '22023', hint = 'invalid_input'; end if;
  if exists (select 1 from jsonb_object_keys(p_settings) k where k not in ('startPage','briefingEmail','sendHour')) then
    raise exception 'unknown settings key' using errcode = '22023', hint = 'invalid_input';
  end if;
  if p_settings ? 'startPage' and (jsonb_typeof(p_settings->'startPage') <> 'string' or p_settings->>'startPage' not in ('admin','chef')) then
    raise exception 'startPage is admin or chef' using errcode = '22023', hint = 'invalid_input';
  end if;
  if p_settings ? 'briefingEmail' and jsonb_typeof(p_settings->'briefingEmail') <> 'boolean' then
    raise exception 'briefingEmail is a boolean' using errcode = '22023', hint = 'invalid_input';
  end if;
  if p_settings ? 'sendHour' then
    if jsonb_typeof(p_settings->'sendHour') <> 'number' or (p_settings->>'sendHour') !~ '^\d{1,2}$' or (p_settings->>'sendHour')::int not between 5 and 11 then
      raise exception 'sendHour is a whole hour from 5 to 11' using errcode = '22023', hint = 'invalid_input';
    end if;
    v_hour := (p_settings->>'sendHour')::smallint;
  end if;

  if p_settings ? 'startPage' or p_settings ? 'briefingEmail' then
    select * into p from public.tenant_member_preferences where tenant_id = p_tenant_id and user_id = v_actor for update;
    v_start := coalesce(p_settings->>'startPage', p.start_page, 'admin');
    v_email := coalesce((p_settings->>'briefingEmail')::boolean, p.briefing_email, false);
    if v_start is distinct from coalesce(p.start_page, 'admin') or v_email is distinct from coalesce(p.briefing_email, false) then
      insert into public.tenant_member_preferences(tenant_id, user_id, start_page, briefing_email, updated_at)
      values (p_tenant_id, v_actor, v_start, v_email, now())
      on conflict (tenant_id, user_id) do update set start_page = excluded.start_page, briefing_email = excluded.briefing_email, updated_at = now();
      insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
      values (p_tenant_id, v_actor, v_role, p_source, 'briefing.preferences_updated', 'owner_briefing',
        jsonb_build_object('start_page', coalesce(p.start_page, 'admin'), 'briefing_email', coalesce(p.briefing_email, false)),
        jsonb_build_object('start_page', v_start, 'briefing_email', v_email));
    end if;
  end if;

  if v_hour is not null then
    select send_hour into v_before_hour from public.tenant_briefing_settings where tenant_id = p_tenant_id for update;
    if v_hour is distinct from coalesce(v_before_hour, 7) then
      insert into public.tenant_briefing_settings(tenant_id, send_hour, updated_at, updated_by) values (p_tenant_id, v_hour, now(), v_actor)
      on conflict (tenant_id) do update set send_hour = excluded.send_hour, updated_at = now(), updated_by = v_actor;
      insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
      values (p_tenant_id, v_actor, v_role, p_source, 'briefing.settings_updated', 'owner_briefing',
        jsonb_build_object('send_hour', coalesce(v_before_hour, 7)), jsonb_build_object('send_hour', v_hour));
    end if;
  end if;
  return public.get_owner_briefing_settings_v1(p_tenant_id);
end $$;
revoke all on function public.set_owner_briefing_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_owner_briefing_settings_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs (service role)
-- ---------------------------------------------------------------------------------------------
-- Claims the morning run for up to p_limit tenants: active, with at least one owner or admin who opted in, its local
-- hour at or after send_hour and before 12:00, not run on its local day yet. A tenant is claimed at most once a day,
-- also when ticks overlap; a run that failed for a passing reason (mail service not reachable) is given back by
-- record_owner_briefing_run_v1 and claimed again an hour later, still only before noon. Answers
-- [{tenantId, tenantName, runDate, recipients: [{userId, email}], facts}] with the briefing of the day before runDate.
-- p_now: the tick's time (tests may pass another).
create function public.claim_owner_briefings_v1(p_limit integer default 10, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_claimed jsonb; begin
  insert into public.tenant_briefing_settings(tenant_id)
  select distinct p.tenant_id from public.tenant_member_preferences p
  join public.tenant_users tu on tu.tenant_id = p.tenant_id and tu.user_id = p.user_id and tu.role in ('owner','admin')
  where p.briefing_email
  on conflict (tenant_id) do nothing;
  with due as (
    select s.tenant_id, public.owner_briefing_local(t.timezone, p_now) as local from public.tenant_briefing_settings s
    join public.tenants t on t.id = s.tenant_id and t.is_active
    where extract(hour from public.owner_briefing_local(t.timezone, p_now)) >= s.send_hour
      and extract(hour from public.owner_briefing_local(t.timezone, p_now)) < 12
      and (s.run_date is null or s.run_date < public.owner_briefing_local(t.timezone, p_now)::date)
      and (s.last_error_code is null or s.checked_at is null or s.checked_at < p_now - interval '1 hour')
      and exists (select 1 from public.tenant_member_preferences p
        join public.tenant_users tu on tu.tenant_id = p.tenant_id and tu.user_id = p.user_id and tu.role in ('owner','admin')
        where p.tenant_id = s.tenant_id and p.briefing_email)
    order by s.run_date nulls first, s.tenant_id
    limit greatest(1, least(coalesce(p_limit, 10), 50))
    for update of s skip locked
  ), claimed as (
    update public.tenant_briefing_settings s set run_date = due.local::date, updated_at = now()
    from due where s.tenant_id = due.tenant_id
    returning s.tenant_id, s.run_date
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'tenantId', c.tenant_id,
      'tenantName', (select t.name from public.tenants t where t.id = c.tenant_id),
      'runDate', c.run_date,
      'recipients', coalesce((select jsonb_agg(jsonb_build_object('userId', u.id, 'email', u.email) order by u.id)
        from public.tenant_member_preferences p
        join public.tenant_users tu on tu.tenant_id = p.tenant_id and tu.user_id = p.user_id and tu.role in ('owner','admin')
        join auth.users u on u.id = p.user_id
        where p.tenant_id = c.tenant_id and p.briefing_email and u.email is not null), '[]'::jsonb),
      'facts', public.owner_briefing_facts(c.tenant_id, c.run_date - 1, p_now))
    order by c.tenant_id), '[]'::jsonb)
  into v_claimed from claimed c;
  return v_claimed;
end $$;
revoke all on function public.claim_owner_briefings_v1(integer, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_owner_briefings_v1(integer, timestamptz) to service_role;

-- The outcome of a tenant's run: how many e-mails went out, and p_error_code null when every one did, otherwise a code
-- (never content of the mail service's answer). p_retry gives the day back (the mail service was not reachable): it is
-- claimed again an hour later. An idempotency key per tenant, day and person keeps a retried run from sending twice.
create function public.record_owner_briefing_run_v1(p_tenant_id uuid, p_sent integer, p_error_code text default null,
  p_retry boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_error_code is not null and p_error_code !~ '^[a-z0-9_.:-]{1,64}$' then
    raise exception 'Invalid error code' using errcode = '22023', hint = 'invalid_input';
  end if;
  update public.tenant_briefing_settings set checked_at = now(), last_sent = greatest(coalesce(p_sent, 0), 0), last_error_code = p_error_code,
    run_date = case when p_error_code is not null and coalesce(p_retry, false) then null else run_date end, updated_at = now()
  where tenant_id = p_tenant_id;
end $$;
revoke all on function public.record_owner_briefing_run_v1(uuid, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.record_owner_briefing_run_v1(uuid, integer, text, boolean) to service_role;
