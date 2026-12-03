-- Funk-Thermometer for the HACCP-Temperaturprotokoll (docs/HACCP_TEMPERATUREN.md "Funk-Thermometer (SwitchBot)").
-- Captain, 02.12.2026: radio thermometers must be ready before the video shoot ("muss fertig sein"); standard SwitchBot
-- (cloud API, freezer down to -40 °C). Readings arrive automatically, are stored as HACCP entries and raise an alarm when
-- a reading is missing or out of range. Manual entry stays as it is.
--
-- * haccp_sensor_accounts: one SwitchBot account per restaurant. Token and secret live in Supabase Vault only (JSON
--   payload), never in a table any API role reads and never returned after saving. The admin Worker checks them with
--   SwitchBot before save_switchbot_account_v1 stores them; only the service role reads them back
--   (switchbot_credentials_v1). Owners and admins see the state through get_haccp_sensor_status_v1 (no secret).
--   Calls to SwitchBot are counted per day (the account's limit is 10,000 a day); polling stops at 9,000.
-- * haccp_devices: sensor_provider ('switchbot') with external_id (the SwitchBot device id) maps a sensor to an existing
--   HACCP cold store and its limit; set_haccp_device_sensor_v1 (owner/admin, audited) maps and unmaps.
-- * Readings: the admin Worker's cron polls each connected restaurant every 15 minutes (claim_haccp_sensor_polls_v1) and
--   stores the values with record_haccp_sensor_poll_v1 as ordinary log rows: source 'sensor', round 'spot', measured at
--   the server's time, the limit from the device, sensor_reading_id per 15-minute slot (a repeated poll is no
--   duplicate). The log stays append-only.
-- * A sensor value outside the limit is stored without a corrective action (a thermometer cannot write one); the
--   action is documented on the alarm instead and is required there (close_haccp_sensor_alarm_v1). Manual rows still
--   need their action on the row.
-- * Alarms (haccp_sensor_alarms, evaluate_haccp_sensor_alarms_v1 after every cron tick): 'out_of_range' once a device's
--   sensor values stay above the limit for haccp_settings.sensor_alarm_minutes (default 30); 'missing' once no fresh value
--   came for haccp_settings.sensor_missing_minutes (default 60). An out-of-range alarm stays open until someone enters
--   the corrective action; a missing alarm closes by itself when a fresh value comes again. Each new alarm writes an event for
--   the owner (tenant_owner_events) and is mailed once to the restaurant's alarm address, or its owners without one
--   (claim_haccp_sensor_alarm_mails_v1 / record_haccp_sensor_alarm_mail_v1).
-- * Stale values: SwitchBot's cloud status has no measuring time, and a hub may keep answering with the last value of a
--   sensor that died (battery, out of reach). Each sensor row therefore keeps humidity and battery too and is marked
--   sensor_unchanged when temperature, humidity and battery all equal the device's previous sensor row (the first one
--   after mapping is fresh). Unchanged rows stay in the log, but only fresh rows count for the 'missing' alarm.
-- * tenant_owner_events: a minimal feed of events for the owner (owner app / Chef-Briefing can adopt it). Written only
--   by security-definer functions; owners and admins read it.
-- Tenant isolation: every table carries tenant_id with RLS; every function checks the caller's role in that restaurant
-- (or is service role only).

-- ---------------------------------------------------------------------------------------------
-- The log: sensor rows may be out of limit without an action on the row (the action goes on the alarm)
-- ---------------------------------------------------------------------------------------------
do $$ declare v_name text; begin
  select conname into strict v_name from pg_constraint
   where conrelid = 'public.haccp_temperature_readings'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%corrective_action IS NOT NULL%' and pg_get_constraintdef(oid) like '%limit_celsius%';
  execute format('alter table public.haccp_temperature_readings drop constraint %I', v_name);
end $$;
alter table public.haccp_temperature_readings add constraint haccp_readings_action_when_out_of_limit
  check (corrective_action is not null or source = 'sensor'
         or (case when limit_type = 'max' then celsius <= limit_celsius else celsius >= limit_celsius end));
-- Funk-Thermometer: humidity and battery as SwitchBot reported them, and whether all three equal the previous sensor
-- row of the device (a hub repeating a dead sensor's last value). Null on manual rows.
alter table public.haccp_temperature_readings
  add column sensor_humidity numeric(4,1) check (sensor_humidity is null or sensor_humidity between 0 and 100),
  add column sensor_battery smallint check (sensor_battery is null or sensor_battery between 0 and 100),
  add column sensor_unchanged boolean,
  add constraint haccp_readings_sensor_fields_source check (source = 'sensor' or (sensor_unchanged is null and sensor_humidity is null and sensor_battery is null));
create index haccp_readings_sensor_device_time_idx on public.haccp_temperature_readings(tenant_id, device_id, measured_at desc)
  where source = 'sensor';

-- ---------------------------------------------------------------------------------------------
-- Devices: which sensor measures a cold store
-- ---------------------------------------------------------------------------------------------
alter table public.haccp_devices
  add column sensor_provider text check (sensor_provider is null or sensor_provider = 'switchbot'),
  add column sensor_name text check (sensor_name is null or (sensor_name = btrim(sensor_name) and length(sensor_name) between 1 and 80)),
  add column sensor_mapped_at timestamptz,
  add constraint haccp_devices_sensor_needs_id check (sensor_provider is null or external_id is not null);
comment on column public.haccp_devices.sensor_provider is
  'Funk-Thermometer: the provider of external_id (switchbot); null: no automatic import. Set by set_haccp_device_sensor_v1.';

-- When a device gets (another) sensor, the "no value yet" clock of the missing alarm starts at that moment.
create function public.haccp_devices_sensor_mapped() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.sensor_provider is null then
    new.sensor_mapped_at := null;
  elsif tg_op = 'INSERT' or new.sensor_provider is distinct from old.sensor_provider or new.external_id is distinct from old.external_id
        or (new.is_active and not old.is_active) then
    new.sensor_mapped_at := now();
  end if;
  return new;
end $$;
create trigger haccp_devices_sensor_mapped before insert or update on public.haccp_devices
  for each row execute function public.haccp_devices_sensor_mapped();

-- ---------------------------------------------------------------------------------------------
-- Alarm settings (per restaurant, in the existing reminder settings; no row: the defaults)
-- ---------------------------------------------------------------------------------------------
alter table public.haccp_settings
  add column sensor_alarm_minutes integer not null default 30 check (sensor_alarm_minutes between 0 and 720),
  add column sensor_missing_minutes integer not null default 60 check (sensor_missing_minutes between 30 and 1440);
comment on column public.haccp_settings.sensor_alarm_minutes is
  'Funk-Thermometer: alarm when sensor values stay above the limit this many minutes (0: at the first value).';
comment on column public.haccp_settings.sensor_missing_minutes is
  'Funk-Thermometer: alarm when a mapped sensor sends no value for this many minutes.';

-- ---------------------------------------------------------------------------------------------
-- SwitchBot account per restaurant (secret in Vault)
-- ---------------------------------------------------------------------------------------------
create table public.haccp_sensor_accounts (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  provider text not null default 'switchbot' check (provider = 'switchbot'),
  -- connected: the last call was answered; error: SwitchBot refused the credentials (or the day's limit was reached).
  status text not null default 'connected' check (status in ('connected','error')),
  vault_secret_id uuid not null unique,
  connected_at timestamptz not null default now(),
  connected_by uuid references auth.users(id) on delete set null,
  -- When the cron last claimed a poll, when SwitchBot last answered, and the code of the last failure (no message).
  poll_claimed_at timestamptz,
  last_success_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,40}$'),
  -- Calls to SwitchBot on calls_day (UTC), for the account's limit of 10,000 a day.
  calls_day date not null default (now() at time zone 'utc')::date,
  calls_count integer not null default 0 check (calls_count >= 0),
  updated_at timestamptz not null default now()
);
alter table public.haccp_sensor_accounts enable row level security;
revoke all on table public.haccp_sensor_accounts from public, anon, authenticated;
grant select, insert, update, delete on table public.haccp_sensor_accounts to service_role;
comment on table public.haccp_sensor_accounts is
  'Funk-Thermometer: the SwitchBot account of a restaurant. Token and secret only in Vault (vault_secret_id); no API role but the service role reads this table. Owners and admins see the state via get_haccp_sensor_status_v1.';

-- ---------------------------------------------------------------------------------------------
-- Alarms
-- ---------------------------------------------------------------------------------------------
create table public.haccp_sensor_alarms (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  device_id uuid not null,
  device_name text not null,
  kind text not null check (kind in ('out_of_range','missing')),
  limit_celsius numeric(4,1) not null,
  -- out_of_range: the first value above the limit; missing: the last fresh value (or when the sensor was mapped).
  started_at timestamptz not null,
  raised_at timestamptz not null default now(),
  last_celsius numeric(4,1),
  peak_celsius numeric(4,1),
  last_reading_at timestamptz,
  -- missing only: values kept coming but none changed since started_at (a hub repeating a dead sensor's last value).
  values_unchanged boolean not null default false,
  -- The condition is over (back within the limit / values come again); the alarm may still wait for its action.
  ended_at timestamptz,
  -- Done: an out-of-range alarm when someone entered the corrective action; a missing alarm when values come again
  -- (closed_by_name 'automatisch') or someone closed it.
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  closed_role public.user_role,
  closed_by_name text check (closed_by_name is null or (closed_by_name = btrim(closed_by_name) and length(closed_by_name) between 1 and 40)),
  corrective_action text check (corrective_action is null or (corrective_action = btrim(corrective_action) and length(corrective_action) between 3 and 500)),
  -- The e-mail to the owner: pending (to send), sending (claimed), sent, no_recipient, not_configured, failed.
  mail_status text not null default 'pending' check (mail_status in ('pending','sending','sent','no_recipient','not_configured','failed')),
  mail_attempts integer not null default 0,
  mail_claimed_at timestamptz,
  mailed_at timestamptz,
  foreign key (tenant_id, device_id) references public.haccp_devices(tenant_id, id) on delete restrict,
  check (kind = 'missing' or closed_at is null or corrective_action is not null),
  check (kind = 'missing' or not values_unchanged)
);
create unique index haccp_sensor_alarms_open_uidx on public.haccp_sensor_alarms(tenant_id, device_id, kind) where closed_at is null;
create index haccp_sensor_alarms_tenant_time_idx on public.haccp_sensor_alarms(tenant_id, started_at desc);
create index haccp_sensor_alarms_mail_idx on public.haccp_sensor_alarms(raised_at) where mail_status in ('pending','sending');
alter table public.haccp_sensor_alarms enable row level security;
revoke all on table public.haccp_sensor_alarms from public, anon, authenticated;
grant select on table public.haccp_sensor_alarms to authenticated;
grant select, insert, update on table public.haccp_sensor_alarms to service_role;
create policy haccp_sensor_alarms_member_select on public.haccp_sensor_alarms for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
comment on table public.haccp_sensor_alarms is
  'Funk-Thermometer alarms (out of range too long, no value too long). Read by owner/admin/staff/kitchen; written only by the evaluation and close_haccp_sensor_alarm_v1. Never deleted.';

-- ---------------------------------------------------------------------------------------------
-- Events for the owner (minimal feed; the owner app and the Chef-Briefing can adopt it)
-- ---------------------------------------------------------------------------------------------
create table public.tenant_owner_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- e.g. haccp.sensor_out_of_range, haccp.sensor_missing, haccp.sensor_back, haccp.sensor_account_error
  kind text not null check (kind ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$' and length(kind) <= 80),
  severity text not null check (severity in ('info','warning','critical')),
  title text not null check (length(title) between 1 and 200),
  body text check (body is null or length(body) <= 2000),
  subject_type text check (subject_type is null or subject_type ~ '^[a-z_]{1,40}$'),
  subject_id uuid,
  created_at timestamptz not null default now()
);
create index tenant_owner_events_tenant_time_idx on public.tenant_owner_events(tenant_id, created_at desc);
alter table public.tenant_owner_events enable row level security;
revoke all on table public.tenant_owner_events from public, anon, authenticated;
grant select on table public.tenant_owner_events to authenticated;
grant select, insert on table public.tenant_owner_events to service_role;
create policy tenant_owner_events_manager_select on public.tenant_owner_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.tenant_owner_events is
  'Events for the owner of a restaurant (feed). Written only by security-definer functions; owners and admins read. No personal data.';

-- ---------------------------------------------------------------------------------------------
-- Connecting and disconnecting the SwitchBot account (service role; the Worker checked the credentials first)
-- ---------------------------------------------------------------------------------------------
-- p_token / p_secret: SwitchBot app → Profil → Einstellungen → Entwickleroptionen. p_calls: calls the check used.
create function public.save_switchbot_account_v1(p_actor_user_id uuid, p_tenant_id uuid, p_token text, p_secret text,
  p_calls integer default 1, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_secret uuid; v_payload text; v_existed boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_token is null or p_token !~ '^[A-Za-z0-9]{16,255}$' or p_secret is null or p_secret !~ '^[A-Za-z0-9]{8,128}$' then
    raise exception 'Invalid SwitchBot credentials' using errcode = '22023', hint = 'invalid_credentials';
  end if;
  v_payload := jsonb_build_object('token', p_token, 'secret', p_secret)::text;
  select vault_secret_id into v_secret from public.haccp_sensor_accounts where tenant_id = p_tenant_id for update;
  v_existed := v_secret is not null;
  if v_secret is null then
    v_secret := vault.create_secret(v_payload, 'switchbot_credentials:' || p_tenant_id::text, 'SwitchBot token and secret (Funk-Thermometer)');
    insert into public.haccp_sensor_accounts(tenant_id, vault_secret_id, connected_by, calls_count, last_success_at)
    values (p_tenant_id, v_secret, p_actor_user_id, greatest(coalesce(p_calls, 0), 0), now());
  else
    perform vault.update_secret(v_secret, v_payload);
    update public.haccp_sensor_accounts set status = 'connected', connected_at = now(), connected_by = p_actor_user_id,
      last_success_at = now(), last_error_code = null, poll_claimed_at = null,
      calls_count = case when calls_day = (now() at time zone 'utc')::date then calls_count else 0 end + greatest(coalesce(p_calls, 0), 0),
      calls_day = (now() at time zone 'utc')::date, updated_at = now()
    where tenant_id = p_tenant_id;
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'switchbot',
    jsonb_build_object('connected', v_existed), jsonb_build_object('connected', true));
  return jsonb_build_object('provider', 'switchbot', 'connected', true, 'status', 'connected');
end $$;
revoke all on function public.save_switchbot_account_v1(uuid, uuid, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.save_switchbot_account_v1(uuid, uuid, text, text, integer, text) to service_role;

-- Removes token and secret. The mapping of the devices stays (reconnecting continues); open alarms stay until closed.
-- Without an account nothing is polled and no new alarm is raised.
create function public.clear_switchbot_account_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_secret uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  delete from public.haccp_sensor_accounts where tenant_id = p_tenant_id returning vault_secret_id into v_secret;
  if v_secret is not null then
    delete from vault.secrets where id = v_secret;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_cleared', 'switchbot',
      jsonb_build_object('connected', true), jsonb_build_object('connected', false));
  end if;
  return jsonb_build_object('provider', 'switchbot', 'connected', false);
end $$;
revoke all on function public.clear_switchbot_account_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.clear_switchbot_account_v1(uuid, uuid, text) to service_role;

-- The only way to token and secret: for the admin Worker's calls to SwitchBot. Null without an account or for a
-- suspended restaurant. Service role only.
create function public.switchbot_credentials_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select s.decrypted_secret::jsonb
  from public.haccp_sensor_accounts a
  join public.tenants t on t.id = a.tenant_id and t.is_active
  join vault.decrypted_secrets s on s.id = a.vault_secret_id
  where a.tenant_id = p_tenant_id;
$$;
revoke all on function public.switchbot_credentials_v1(uuid) from public, anon, authenticated;
grant execute on function public.switchbot_credentials_v1(uuid) to service_role;

-- The state for the admin (owners and admins of the restaurant): connected or not, last answer, last failure code, calls
-- today, mapped sensors. Never the token or the secret.
create function public.get_haccp_sensor_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_account public.haccp_sensor_accounts; begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins see the sensor connection' using errcode = '42501';
  end if;
  select * into v_account from public.haccp_sensor_accounts where tenant_id = p_tenant_id;
  return jsonb_build_object(
    'provider', 'switchbot',
    'connected', v_account.tenant_id is not null,
    'status', v_account.status,
    'connectedAt', v_account.connected_at,
    'lastSuccessAt', v_account.last_success_at,
    'lastErrorCode', v_account.last_error_code,
    'callsToday', case when v_account.calls_day = (now() at time zone 'utc')::date then v_account.calls_count else 0 end,
    'dailyLimit', 10000,
    'mappedDevices', (select count(*) from public.haccp_devices d where d.tenant_id = p_tenant_id and d.is_active and d.sensor_provider is not null));
end $$;
revoke all on function public.get_haccp_sensor_status_v1(uuid) from public, anon;
grant execute on function public.get_haccp_sensor_status_v1(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Mapping a sensor to a cold store (owners and admins of an active restaurant; audited)
-- ---------------------------------------------------------------------------------------------
-- p_external_id null: unmap. Errors: 42501 not owner/admin of an active restaurant; 22023 unknown_device /
-- invalid_sensor; 23505 the sensor already measures another device of the restaurant.
create function public.set_haccp_device_sensor_v1(p_tenant_id uuid, p_device_id uuid, p_external_id text, p_sensor_name text default null,
  p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_device public.haccp_devices; v_id text; v_name text; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if not public.can_write_tenant(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins of an active restaurant map sensors' using errcode = '42501';
  end if;
  v_role := public.tenant_member_role(p_tenant_id);
  select * into v_device from public.haccp_devices where tenant_id = p_tenant_id and id = p_device_id for update;
  if v_device.id is null then raise exception 'Unknown device' using errcode = '22023', hint = 'unknown_device'; end if;
  v_id := nullif(btrim(coalesce(p_external_id, '')), '');
  v_name := nullif(btrim(coalesce(p_sensor_name, '')), '');
  if v_id is not null and v_id !~ '^[A-Za-z0-9_:-]{4,128}$' then raise exception 'Invalid sensor' using errcode = '22023', hint = 'invalid_sensor'; end if;
  if v_name is not null then v_name := left(v_name, 80); end if;
  update public.haccp_devices set external_id = v_id, sensor_provider = case when v_id is null then null else 'switchbot' end,
    sensor_name = case when v_id is null then null else v_name end
  where id = v_device.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, case when v_id is null then 'haccp.sensor_unmapped' else 'haccp.sensor_mapped' end,
    'haccp_device:' || v_device.id::text,
    jsonb_build_object('external_id', v_device.external_id, 'sensor_provider', v_device.sensor_provider),
    jsonb_build_object('external_id', v_id, 'sensor_provider', case when v_id is null then null else 'switchbot' end));
  return jsonb_build_object('deviceId', v_device.id, 'externalId', v_id, 'mapped', v_id is not null);
end $$;
revoke all on function public.set_haccp_device_sensor_v1(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.set_haccp_device_sensor_v1(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Polling (service role; the admin Worker's cron)
-- ---------------------------------------------------------------------------------------------
-- Restaurants due for a poll: an account, an active restaurant, at least one active mapped device, the last claim at
-- least 15 minutes ago (60 after SwitchBot refused the credentials), and the day's calls leave room for one call per
-- device (polling stops at 9,000 of the 10,000 a day). p_tenant_id: only this restaurant ("Jetzt abfragen"), at most
-- once a minute. Claimed rows are stamped so two runs never poll the same restaurant at once.
create function public.claim_haccp_sensor_polls_v1(p_limit integer default 20, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_result jsonb; v_day date := (now() at time zone 'utc')::date; begin
  with due as (
    select a.tenant_id
    from public.haccp_sensor_accounts a
    join public.tenants t on t.id = a.tenant_id and t.is_active
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (a.poll_claimed_at is null or a.poll_claimed_at < now() - case
             when p_tenant_id is not null then interval '1 minute'
             when a.status = 'error' then interval '60 minutes' else interval '14 minutes 30 seconds' end)
      and (case when a.calls_day = v_day then a.calls_count else 0 end)
          + (select count(*) from public.haccp_devices d where d.tenant_id = a.tenant_id and d.is_active and d.sensor_provider is not null) <= 9000
      and exists (select 1 from public.haccp_devices d where d.tenant_id = a.tenant_id and d.is_active and d.sensor_provider is not null)
    order by a.poll_claimed_at nulls first
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update of a skip locked
  ), claimed as (
    update public.haccp_sensor_accounts a set poll_claimed_at = now(), updated_at = now() from due where a.tenant_id = due.tenant_id
    returning a.tenant_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('tenantId', c.tenant_id, 'devices',
    (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'externalId', d.external_id) order by d.sort_order, d.name), '[]'::jsonb)
       from public.haccp_devices d where d.tenant_id = c.tenant_id and d.is_active and d.sensor_provider is not null))), '[]'::jsonb)
  into v_result from claimed c;
  return v_result;
end $$;
revoke all on function public.claim_haccp_sensor_polls_v1(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_haccp_sensor_polls_v1(integer, uuid) to service_role;

-- One poll's outcome. p_samples: [{ "deviceId": uuid, "externalId": text, "celsius": number, "humidity": number|null,
-- "battery": number|null }, ...] (devices that did not answer are left out). A row is sensor_unchanged when temperature,
-- humidity and battery all equal the device's previous sensor row since its mapping. Each value becomes a log row (source sensor, round spot, measured now, limit from the device,
-- business date in the restaurant's time zone, sensor_reading_id 'switchbot:<external id>:<15-minute slot>' so a
-- second poll in the same slot adds nothing). Only active devices mapped to that external id are written; anything
-- else is skipped. p_calls: calls this poll made (counted for the daily limit). p_error_code: null when SwitchBot
-- answered; 'unauthorized' (credentials refused or the day's limit reached) turns the account to 'error' and writes an
-- event once; other codes are kept as last failure. Returns how many values were stored.
create function public.record_haccp_sensor_poll_v1(p_tenant_id uuid, p_samples jsonb, p_calls integer default 0, p_error_code text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_account public.haccp_sensor_accounts; v_tz text; v_sample jsonb; v_device public.haccp_devices; v_celsius numeric; v_stored integer := 0;
  v_humidity numeric; v_battery integer; v_previous public.haccp_temperature_readings;
  v_slot text; v_day date := (now() at time zone 'utc')::date; v_code text := nullif(btrim(coalesce(p_error_code, '')), '');
begin
  select * into v_account from public.haccp_sensor_accounts where tenant_id = p_tenant_id for update;
  if v_account.tenant_id is null then return jsonb_build_object('stored', 0, 'connected', false); end if;
  if v_code is not null and v_code !~ '^[a-z0-9_]{1,40}$' then v_code := 'error'; end if;
  select coalesce(nullif(timezone, ''), 'Europe/Berlin') into v_tz from public.tenants where id = p_tenant_id;
  update public.haccp_sensor_accounts set
    calls_count = case when calls_day = v_day then calls_count else 0 end + greatest(coalesce(p_calls, 0), 0),
    calls_day = v_day,
    status = case when v_code = 'unauthorized' then 'error' when v_code is null then 'connected' else status end,
    last_success_at = case when v_code is null then now() else last_success_at end,
    last_error_code = v_code,
    updated_at = now()
  where tenant_id = p_tenant_id;
  if v_code = 'unauthorized' and v_account.status <> 'error' then
    insert into public.tenant_owner_events(tenant_id, kind, severity, title, body, subject_type)
    values (p_tenant_id, 'haccp.sensor_account_error', 'warning', 'SwitchBot lehnt den Zugang ab',
      'Die Funk-Thermometer liefern keine Werte: Token oder Secret ungültig, oder das Tageslimit von 10.000 Abfragen ist erreicht. '
      || 'Bitte unter Temperaturen → Geräte → Funk-Thermometer neu verbinden.', 'haccp_sensor_account');
  end if;
  v_slot := to_char(date_bin('15 minutes', now(), timestamptz '2026-01-01 00:00+00') at time zone 'utc', 'YYYYMMDD"T"HH24MI');
  if p_samples is not null and jsonb_typeof(p_samples) = 'array' then
    for v_sample in select value from jsonb_array_elements(p_samples) loop
      continue when jsonb_typeof(v_sample) <> 'object' or jsonb_typeof(v_sample -> 'celsius') is distinct from 'number';
      v_celsius := round((v_sample ->> 'celsius')::numeric, 1);
      continue when v_celsius not between -60 and 150;
      select * into v_device from public.haccp_devices d
        where d.tenant_id = p_tenant_id and d.is_active and d.sensor_provider is not null
          and d.id::text = v_sample ->> 'deviceId' and d.external_id = v_sample ->> 'externalId';
      continue when v_device.id is null;
      v_humidity := case when jsonb_typeof(v_sample -> 'humidity') = 'number' and (v_sample ->> 'humidity')::numeric between 0 and 100
                         then round((v_sample ->> 'humidity')::numeric, 1) end;
      v_battery := case when jsonb_typeof(v_sample -> 'battery') = 'number' and (v_sample ->> 'battery')::numeric between 0 and 100
                        then round((v_sample ->> 'battery')::numeric) end;
      select * into v_previous from public.haccp_temperature_readings r
        where r.tenant_id = p_tenant_id and r.device_id = v_device.id and r.source = 'sensor' and r.measured_at >= v_device.sensor_mapped_at
        order by r.measured_at desc limit 1;
      insert into public.haccp_temperature_readings(tenant_id, kind, device_id, device_name, round, celsius, limit_type, limit_celsius,
        source, sensor_reading_id, business_date, measured_at, sensor_humidity, sensor_battery, sensor_unchanged)
      values (p_tenant_id, 'device', v_device.id, v_device.name, 'spot', v_celsius, 'max', v_device.max_celsius,
        'sensor', left('switchbot:' || v_device.external_id || ':' || v_slot, 128), (now() at time zone v_tz)::date, now(),
        v_humidity, v_battery,
        v_previous.id is not null and v_previous.celsius = v_celsius and v_previous.sensor_humidity is not distinct from v_humidity
          and v_previous.sensor_battery is not distinct from v_battery)
      on conflict (tenant_id, device_id, sensor_reading_id) where sensor_reading_id is not null do nothing;
      if found then v_stored := v_stored + 1; end if;
    end loop;
  end if;
  return jsonb_build_object('stored', v_stored, 'connected', true);
end $$;
revoke all on function public.record_haccp_sensor_poll_v1(uuid, jsonb, integer, text) from public, anon, authenticated;
grant execute on function public.record_haccp_sensor_poll_v1(uuid, jsonb, integer, text) to service_role;

-- "4,2" / "-18,0": a temperature as the event texts show it (German decimal comma).
create function public.haccp_celsius_text(p_celsius numeric) returns text
language sql immutable set search_path = public, pg_temp as $$ select replace(to_char(p_celsius, 'FM9990.0'), '.', ','); $$;
revoke all on function public.haccp_celsius_text(numeric) from public, anon;
grant execute on function public.haccp_celsius_text(numeric) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Alarm evaluation (service role; after every cron tick, for every restaurant with an account)
-- ---------------------------------------------------------------------------------------------
-- Per active mapped device of an active restaurant with a SwitchBot account (p_tenant_id: only that one):
-- * out_of_range: the latest sensor value is above the limit and the run of values above it started at least
--   sensor_alarm_minutes ago (counted from the later of the first value above the limit and the last closed
--   out-of-range alarm, so a closed alarm with the cold store still too warm alarms again after the same time) →
--   a new alarm. While it is open, the latest and the highest value are kept; when a value is within the limit
--   again, ended_at is set (the alarm stays until its corrective action is entered).
-- * missing: no fresh sensor value (sensor_unchanged not true) since sensor_missing_minutes (counted from the last fresh
--   value, or from the mapping; after a closed missing alarm not before the same delay counted from its closing) → a
--   new alarm; unchanged repeats do not count, the event then says so. When a fresh value comes again it ends and
--   closes by itself. Out of range uses every sensor value.
-- A new alarm writes an event for the owner and waits for its e-mail (mail_status pending). Returns the counts.
create function public.evaluate_haccp_sensor_alarms_v1(p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_dev record; v_latest public.haccp_temperature_readings; v_fresh public.haccp_temperature_readings; v_open public.haccp_sensor_alarms; v_start timestamptz; v_peak numeric;
  v_since timestamptz; v_last_closed timestamptz; v_alarm_min integer; v_missing_min integer; v_id uuid;
  v_opened integer := 0; v_ended integer := 0;
begin
  for v_dev in
    select d.*, coalesce(s.sensor_alarm_minutes, 30) as alarm_minutes, coalesce(s.sensor_missing_minutes, 60) as missing_minutes,
           coalesce(nullif(t.timezone, ''), 'Europe/Berlin') as tz
    from public.haccp_devices d
    join public.tenants t on t.id = d.tenant_id and t.is_active
    join public.haccp_sensor_accounts a on a.tenant_id = d.tenant_id
    left join public.haccp_settings s on s.tenant_id = d.tenant_id
    where d.is_active and d.sensor_provider is not null and (p_tenant_id is null or d.tenant_id = p_tenant_id)
    order by d.tenant_id, d.sort_order
  loop
    v_alarm_min := v_dev.alarm_minutes; v_missing_min := v_dev.missing_minutes;
    select * into v_latest from public.haccp_temperature_readings r
      where r.tenant_id = v_dev.tenant_id and r.device_id = v_dev.id and r.source = 'sensor' and r.measured_at >= v_dev.sensor_mapped_at
      order by r.measured_at desc limit 1;
    select * into v_fresh from public.haccp_temperature_readings r
      where r.tenant_id = v_dev.tenant_id and r.device_id = v_dev.id and r.source = 'sensor' and r.measured_at >= v_dev.sensor_mapped_at
        and r.sensor_unchanged is not true
      order by r.measured_at desc limit 1;

    -- Missing values
    select * into v_open from public.haccp_sensor_alarms where tenant_id = v_dev.tenant_id and device_id = v_dev.id and kind = 'missing' and closed_at is null;
    if v_open.id is not null then
      if v_fresh.id is not null and v_fresh.measured_at > v_open.started_at then
        update public.haccp_sensor_alarms set ended_at = v_fresh.measured_at, closed_at = now(), closed_by_name = 'automatisch',
          last_celsius = v_fresh.celsius, last_reading_at = v_fresh.measured_at
        where id = v_open.id;
        insert into public.tenant_owner_events(tenant_id, kind, severity, title, body, subject_type, subject_id)
        values (v_dev.tenant_id, 'haccp.sensor_back', 'info', v_dev.name || ': Funk-Thermometer sendet wieder',
          'Letzter Wert ' || public.haccp_celsius_text(v_fresh.celsius) || ' °C.', 'haccp_sensor_alarm', v_open.id);
        v_ended := v_ended + 1;
      end if;
    else
      v_since := greatest(coalesce(v_fresh.measured_at, v_dev.sensor_mapped_at), v_dev.sensor_mapped_at);
      select max(closed_at) into v_last_closed from public.haccp_sensor_alarms
        where tenant_id = v_dev.tenant_id and device_id = v_dev.id and kind = 'missing' and closed_at is not null;
      if v_since is not null and greatest(v_since, coalesce(v_last_closed, '-infinity')) <= now() - make_interval(mins => v_missing_min) then
        insert into public.haccp_sensor_alarms(tenant_id, device_id, device_name, kind, limit_celsius, started_at, last_celsius, last_reading_at,
          values_unchanged)
        values (v_dev.tenant_id, v_dev.id, v_dev.name, 'missing', v_dev.max_celsius, v_since, v_latest.celsius, v_latest.measured_at,
          coalesce(v_latest.measured_at > v_since, false))
        on conflict (tenant_id, device_id, kind) where closed_at is null do nothing
        returning id into v_id;
        if found then
        insert into public.tenant_owner_events(tenant_id, kind, severity, title, body, subject_type, subject_id)
        values (v_dev.tenant_id, 'haccp.sensor_missing', 'warning', v_dev.name || ': kein Wert vom Funk-Thermometer',
          case when coalesce(v_latest.measured_at > v_since, false)
            then 'Seit ' || to_char(v_since at time zone v_dev.tz, 'DD.MM.YYYY HH24:MI') || ' Uhr haben sich die Werte nicht geändert (immer '
              || public.haccp_celsius_text(v_latest.celsius) || ' °C). Bitte Sensor, Batterie und Hub prüfen und die Temperatur von Hand messen.'
            else 'Seit ' || to_char(v_since at time zone v_dev.tz, 'DD.MM.YYYY HH24:MI') || ' Uhr kam kein Wert. Bitte Batterie, Hub und WLAN prüfen und die Temperatur von Hand messen.'
          end,
          'haccp_sensor_alarm', v_id);
        v_opened := v_opened + 1;
        end if;
      end if;
    end if;

    -- Out of range
    continue when v_latest.id is null;
    select * into v_open from public.haccp_sensor_alarms where tenant_id = v_dev.tenant_id and device_id = v_dev.id and kind = 'out_of_range' and closed_at is null;
    if v_latest.celsius > v_dev.max_celsius then
      select max(closed_at) into v_last_closed from public.haccp_sensor_alarms
        where tenant_id = v_dev.tenant_id and device_id = v_dev.id and kind = 'out_of_range' and closed_at is not null;
      -- The run of values above the limit: from the first value after the last one within it.
      select min(r.measured_at), max(r.celsius) into v_start, v_peak from public.haccp_temperature_readings r
        where r.tenant_id = v_dev.tenant_id and r.device_id = v_dev.id and r.source = 'sensor' and r.celsius > v_dev.max_celsius
          and r.measured_at >= v_dev.sensor_mapped_at
          and r.measured_at > coalesce((select max(q.measured_at) from public.haccp_temperature_readings q
                                         where q.tenant_id = v_dev.tenant_id and q.device_id = v_dev.id and q.source = 'sensor'
                                           and q.celsius <= v_dev.max_celsius and q.measured_at >= v_dev.sensor_mapped_at), '-infinity');
      if v_open.id is not null then
        update public.haccp_sensor_alarms set ended_at = null, last_celsius = v_latest.celsius, last_reading_at = v_latest.measured_at,
          peak_celsius = greatest(coalesce(peak_celsius, v_latest.celsius), v_latest.celsius)
        where id = v_open.id;
      elsif greatest(v_start, coalesce(v_last_closed, '-infinity')) <= now() - make_interval(mins => v_alarm_min) then
        insert into public.haccp_sensor_alarms(tenant_id, device_id, device_name, kind, limit_celsius, started_at, last_celsius, peak_celsius, last_reading_at)
        values (v_dev.tenant_id, v_dev.id, v_dev.name, 'out_of_range', v_dev.max_celsius, v_start, v_latest.celsius, v_peak, v_latest.measured_at)
        on conflict (tenant_id, device_id, kind) where closed_at is null do nothing
        returning id into v_id;
        if found then
        insert into public.tenant_owner_events(tenant_id, kind, severity, title, body, subject_type, subject_id)
        values (v_dev.tenant_id, 'haccp.sensor_out_of_range', 'critical', v_dev.name || ': Temperatur über dem Grenzwert',
          public.haccp_celsius_text(v_latest.celsius) || ' °C (Grenzwert ≤ ' || public.haccp_celsius_text(v_dev.max_celsius) || ' °C) seit '
          || to_char(v_start at time zone v_dev.tz, 'DD.MM.YYYY HH24:MI') || ' Uhr. Bitte prüfen und die Maßnahme eintragen.',
          'haccp_sensor_alarm', v_id);
        v_opened := v_opened + 1;
        end if;
      end if;
    elsif v_open.id is not null and v_open.ended_at is null then
      update public.haccp_sensor_alarms set ended_at = v_latest.measured_at, last_celsius = v_latest.celsius, last_reading_at = v_latest.measured_at
      where id = v_open.id;
      insert into public.tenant_owner_events(tenant_id, kind, severity, title, body, subject_type, subject_id)
      values (v_dev.tenant_id, 'haccp.sensor_in_range', 'info', v_dev.name || ': wieder im Grenzwert',
        public.haccp_celsius_text(v_latest.celsius) || ' °C. Die Maßnahme zum Alarm fehlt noch.', 'haccp_sensor_alarm', v_open.id);
      v_ended := v_ended + 1;
    end if;
  end loop;
  return jsonb_build_object('opened', v_opened, 'ended', v_ended);
end $$;
revoke all on function public.evaluate_haccp_sensor_alarms_v1(uuid) from public, anon, authenticated;
grant execute on function public.evaluate_haccp_sensor_alarms_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Closing an alarm (owner, admin, staff, kitchen of an active restaurant — as recording a temperature)
-- ---------------------------------------------------------------------------------------------
-- An out-of-range alarm needs the corrective action (3 to 500 characters, e.g. "Tür war offen, Ware umgelagert, nach
-- 30 Min. 5,1 °C"); a missing alarm takes an optional note. p_initials: who (the shared kitchen tablet). Errors: 42501
-- not a member who records temperatures; 22023 unknown_alarm / invalid_name / invalid_action; 23514 action_required.
create function public.close_haccp_sensor_alarm_v1(p_tenant_id uuid, p_alarm_id uuid, p_action text, p_initials text, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_alarm public.haccp_sensor_alarms; v_action text; v_name text; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if v_role is null or v_role not in ('owner','admin','staff','kitchen') then
    raise exception 'Only owners, admins, staff and the kitchen of an active restaurant close alarms' using errcode = '42501';
  end if;
  select * into v_alarm from public.haccp_sensor_alarms where tenant_id = p_tenant_id and id = p_alarm_id and closed_at is null for update;
  if v_alarm.id is null then raise exception 'Unknown alarm' using errcode = '22023', hint = 'unknown_alarm'; end if;
  v_name := btrim(coalesce(p_initials, ''));
  if length(v_name) not between 1 and 40 then raise exception 'Initials required' using errcode = '22023', hint = 'invalid_name'; end if;
  v_action := nullif(btrim(coalesce(p_action, '')), '');
  if v_action is not null and length(v_action) not between 3 and 500 then raise exception 'Invalid action' using errcode = '22023', hint = 'invalid_action'; end if;
  if v_alarm.kind = 'out_of_range' and v_action is null then
    raise exception 'Corrective action required' using errcode = '23514', hint = 'action_required';
  end if;
  update public.haccp_sensor_alarms set closed_at = now(), closed_by = auth.uid(), closed_role = v_role, closed_by_name = v_name,
    corrective_action = v_action, ended_at = coalesce(ended_at, case when kind = 'missing' then now() end)
  where id = v_alarm.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'haccp.sensor_alarm_closed', 'haccp_sensor_alarm:' || v_alarm.id::text,
    jsonb_build_object('kind', v_alarm.kind), jsonb_build_object('kind', v_alarm.kind, 'initials', v_name, 'action', v_action));
  return jsonb_build_object('id', v_alarm.id, 'closed', true);
end $$;
revoke all on function public.close_haccp_sensor_alarm_v1(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.close_haccp_sensor_alarm_v1(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Alarm e-mails (service role; the admin Worker sends them through Resend)
-- ---------------------------------------------------------------------------------------------
-- New alarms whose e-mail is due (pending, or claimed over 10 minutes ago without an answer; at most 5 attempts, raised
-- within the last 24 hours), claimed for this run. Recipients: the restaurant's alarm address (Benachrichtigungen →
-- Betriebsalarme), otherwise the login addresses of its owners. Older ones are given up (failed).
create function public.claim_haccp_sensor_alarm_mails_v1(p_limit integer default 20) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_result jsonb; begin
  update public.haccp_sensor_alarms set mail_status = 'failed'
  where mail_status in ('pending','sending') and (raised_at < now() - interval '24 hours' or mail_attempts >= 5);
  with due as (
    select a.id from public.haccp_sensor_alarms a
    where a.mail_status = 'pending' or (a.mail_status = 'sending' and a.mail_claimed_at < now() - interval '10 minutes')
    order by a.raised_at
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  ), claimed as (
    update public.haccp_sensor_alarms a set mail_status = 'sending', mail_claimed_at = now(), mail_attempts = a.mail_attempts + 1
    from due where a.id = due.id
    returning a.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'tenantId', c.tenant_id, 'kind', c.kind, 'deviceName', c.device_name, 'limitCelsius', c.limit_celsius,
    'startedAt', c.started_at, 'lastCelsius', c.last_celsius, 'peakCelsius', c.peak_celsius, 'lastReadingAt', c.last_reading_at,
    'unchanged', c.values_unchanged,
    'tenantName', t.name, 'timezone', coalesce(nullif(t.timezone, ''), 'Europe/Berlin'),
    'recipients', coalesce(
      (select jsonb_build_array(s.alert_email) from public.tenant_alert_settings s where s.tenant_id = c.tenant_id and s.alert_email is not null),
      (select jsonb_agg(distinct u.email) from public.tenant_users tu join auth.users u on u.id = tu.user_id
        where tu.tenant_id = c.tenant_id and tu.role = 'owner' and u.email is not null),
      '[]'::jsonb))), '[]'::jsonb)
  into v_result
  from claimed c join public.tenants t on t.id = c.tenant_id;
  return v_result;
end $$;
revoke all on function public.claim_haccp_sensor_alarm_mails_v1(integer) from public, anon, authenticated;
grant execute on function public.claim_haccp_sensor_alarm_mails_v1(integer) to service_role;

-- The answer of the send: sent, no_recipient, not_configured (no mail key or sender), or failed (tried again later
-- while attempts and time allow; then given up).
create function public.record_haccp_sensor_alarm_mail_v1(p_alarm_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_status not in ('sent','no_recipient','not_configured','failed') then raise exception 'Invalid status' using errcode = '22023'; end if;
  update public.haccp_sensor_alarms set
    mail_status = case when p_status = 'failed' then 'pending' else p_status end,
    mailed_at = case when p_status = 'sent' then now() else mailed_at end
  where id = p_alarm_id and mail_status = 'sending';
  return jsonb_build_object('recorded', found);
end $$;
revoke all on function public.record_haccp_sensor_alarm_mail_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.record_haccp_sensor_alarm_mail_v1(uuid, text) to service_role;
