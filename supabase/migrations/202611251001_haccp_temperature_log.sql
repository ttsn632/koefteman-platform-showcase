-- HACCP-Temperaturprotokoll (docs/HACCP_TEMPERATUREN.md). Wish of the owner: "ja mach digital in der küchen app". The
-- kitchen enters the temperatures of the cold stores at opening and at closing (and optionally a core-temperature spot
-- check) in the kitchen app (kueche.koefteman.example, tab Temperaturen); owners and admins set up the devices and read the
-- history and the monthly list for the food inspection under Betrieb → Temperaturen. Limits from the owner's HACCP
-- concept: Kühlung <= 7 °C, Hackfleisch <= 2 °C, Geflügel <= 4 °C, Tiefkühlung <= -18 °C; core temperature Köfte >= 72 °C,
-- Geflügel >= 75 °C, Heißhalten >= 65 °C.
--
-- * haccp_devices: the cold stores of a restaurant (name, kind, upper limit). Every member who records temperatures
--   (owner, admin, staff, kitchen) reads them; owners and admins of an active restaurant create, change and delete them
--   (RLS). A device with entries cannot be deleted (the entries reference it); it is switched off (is_active) instead.
--   external_id is the id of a radio thermometer (e.g. Shelly, SwitchBot) for a later automatic import; nothing reads
--   it yet.
-- * haccp_temperature_readings: the log, append-only. No Data API role may update or delete a row; authenticated only
--   reads (owner, admin, staff, kitchen of the restaurant), writes go through record_haccp_readings_v1. Each row keeps a
--   copy of the device name and the limit at the time of the measurement, so a later change of the device does not
--   change the documentation. Who and when: recorded_by (the signed-in account), recorded_role, recorded_by_name (the
--   initials typed on the shared kitchen tablet) and measured_at (the server's time). A value outside its limit needs a
--   corrective action (Maßnahme); the table refuses the row without one, whatever the client does.
--   source 'manual' (typed in) or 'sensor' (prepared for radio thermometers: sensor rows carry the sensor's own reading
--   id, unique per device, and need no initials). No function, route or webhook writes sensor rows yet.
-- * Nachtragen (owner, 25.11.2026: "wir müssen die Temperaturen auch nachträglich eintragen ab dem 06.11.2026"): values
--   measured earlier (e.g. from notes) can be entered for a past day from 06.11.2026 on, for the opening (morgens) or
--   closing (abends) round. Such a row is always marked is_backfill, has no measuring time (measured_at null: only the
--   day and the round are known) and keeps entered_at (server time) and who entered it, so it never looks like a
--   measurement taken at that moment. The export marks it "nachgetragen am … von …".
-- * haccp_settings: when the kitchen app asks for the round (reminder dialog): at opening and/or at closing; default
--   both (2x a day). Owners and admins change it.
-- * Retention: at least 2 years. Nothing here deletes entries; deleting a restaurant deletes its log with it (as every
--   tenant table).
-- * record_haccp_readings_v1(tenant, round, initials, entries, business date, backfill, source): one round in one
--   transaction (all entries or none). Device entries take the limit from the device; core entries from the fixed core
--   limits.

-- ---------------------------------------------------------------------------------------------
-- Fixed core-temperature limits (the owner's HACCP concept). Device limits are stored per device (max_celsius).
-- ---------------------------------------------------------------------------------------------
create function public.haccp_core_min(p_core_type text) returns numeric
language sql immutable set search_path = public, pg_temp as $$
  select case p_core_type when 'koefte' then 72.0 when 'poultry' then 75.0 when 'hot_holding' then 65.0 end;
$$;
revoke all on function public.haccp_core_min(text) from public, anon;
grant execute on function public.haccp_core_min(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Devices
-- ---------------------------------------------------------------------------------------------
create table public.haccp_devices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (name = btrim(name) and length(name) between 1 and 60),
  kind text not null check (kind in ('cooling','freezer','minced_meat','poultry')),
  -- Upper limit in °C; a value above it is out of limit.
  max_celsius numeric(4,1) not null check (max_celsius between -40 and 15),
  is_active boolean not null default true,
  sort_order integer not null default 0 check (sort_order between 0 and 9999),
  -- Prepared for radio thermometers: the device id at the sensor provider. Not used yet.
  external_id text check (external_id is null or (external_id = btrim(external_id) and length(external_id) between 1 and 128)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index haccp_devices_tenant_name_uidx on public.haccp_devices(tenant_id, lower(name)) where is_active;
create unique index haccp_devices_tenant_external_uidx on public.haccp_devices(tenant_id, external_id) where external_id is not null;
create index haccp_devices_tenant_sort_idx on public.haccp_devices(tenant_id, sort_order, name);
create trigger haccp_devices_set_updated_at before update on public.haccp_devices
  for each row execute function public.set_updated_at();
alter table public.haccp_devices enable row level security;
revoke all on table public.haccp_devices from public, anon;
grant select, insert, update, delete on table public.haccp_devices to authenticated, service_role;
create policy haccp_devices_member_select on public.haccp_devices for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy haccp_devices_manager_insert on public.haccp_devices for insert to authenticated
  with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
create policy haccp_devices_manager_update on public.haccp_devices for update to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}')) with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
create policy haccp_devices_manager_delete on public.haccp_devices for delete to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}'));
comment on table public.haccp_devices is
  'HACCP: cold stores of a restaurant with their upper limit (°C). external_id is prepared for radio thermometers.';

-- ---------------------------------------------------------------------------------------------
-- Readings (append-only)
-- ---------------------------------------------------------------------------------------------
create table public.haccp_temperature_readings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- device: a cold store; core: a core-temperature spot check of a product.
  kind text not null check (kind in ('device','core')),
  device_id uuid,
  device_name text check (device_name is null or length(device_name) between 1 and 60),
  core_type text check (core_type is null or core_type in ('koefte','poultry','hot_holding')),
  product text check (product is null or (product = btrim(product) and length(product) between 1 and 80)),
  -- opening / closing: the round of the day; spot: an extra measurement (a core temperature, a re-measurement).
  round text not null check (round in ('opening','closing','spot')),
  celsius numeric(4,1) not null check (celsius between -60 and 150),
  -- max: the value must not be above the limit (cold store); min: not below it (core temperature).
  limit_type text not null check (limit_type in ('max','min')),
  limit_celsius numeric(4,1) not null,
  out_of_limit boolean generated always as (case when limit_type = 'max' then celsius > limit_celsius else celsius < limit_celsius end) stored,
  corrective_action text check (corrective_action is null or (corrective_action = btrim(corrective_action) and length(corrective_action) between 3 and 500)),
  source text not null default 'manual' check (source in ('manual','sensor')),
  -- The sensor's own id of the value (prepared for radio thermometers; unique per device so a resend is no duplicate).
  sensor_reading_id text check (sensor_reading_id is null or length(sensor_reading_id) between 1 and 128),
  -- The day of the restaurant the round belongs to (its time zone), so a closing after midnight stays on its day.
  business_date date not null,
  -- When the value was measured: the server's time for a live entry (and a sensor's time later); null for a backfilled
  -- value, of which only the day and the round (morgens/abends) are known.
  measured_at timestamptz default now(),
  -- Entered later from notes (Nachtrag): never shown as a live measurement.
  is_backfill boolean not null default false,
  -- When and by whom the row was entered (server time, never from the client).
  entered_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_role public.user_role,
  -- Initials typed on the (shared) kitchen tablet.
  recorded_by_name text check (recorded_by_name is null or (recorded_by_name = btrim(recorded_by_name) and length(recorded_by_name) between 1 and 40)),
  foreign key (tenant_id, device_id) references public.haccp_devices(tenant_id, id) on delete restrict,
  check ((kind = 'device' and device_id is not null and device_name is not null and core_type is null and product is null and limit_type = 'max')
      or (kind = 'core' and device_id is null and device_name is null and core_type is not null and product is not null and limit_type = 'min' and round = 'spot')),
  -- Out of limit only with a corrective action (enforced here, not only in the UI).
  check (corrective_action is not null or (case when limit_type = 'max' then celsius <= limit_celsius else celsius >= limit_celsius end)),
  check (source = 'sensor' or (recorded_by_name is not null and sensor_reading_id is null)),
  check (source = 'manual' or (kind = 'device' and sensor_reading_id is not null)),
  -- A live row has its measuring time; a backfilled one has none, is typed in, belongs to the opening or closing round
  -- and to a day from 06.11.2026 on.
  check (is_backfill or measured_at is not null),
  check (not is_backfill or (measured_at is null and source = 'manual' and round in ('opening','closing')
                             and business_date >= date '2026-11-06'))
);
create index haccp_readings_tenant_day_idx on public.haccp_temperature_readings(tenant_id, business_date, entered_at);
create index haccp_readings_device_day_idx on public.haccp_temperature_readings(tenant_id, device_id, business_date);
create unique index haccp_readings_sensor_uidx on public.haccp_temperature_readings(tenant_id, device_id, sensor_reading_id)
  where sensor_reading_id is not null;
alter table public.haccp_temperature_readings enable row level security;
revoke all on table public.haccp_temperature_readings from public, anon, authenticated, service_role;
grant select on table public.haccp_temperature_readings to authenticated;
-- The service role may add rows (a later sensor import runs there) but, like everyone, never changes or deletes one.
grant select, insert on table public.haccp_temperature_readings to service_role;
create policy haccp_readings_member_select on public.haccp_temperature_readings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
comment on table public.haccp_temperature_readings is
  'HACCP-Temperaturprotokoll: append-only (no update/delete for any Data API role), kept at least 2 years. Writes via record_haccp_readings_v1.';

-- ---------------------------------------------------------------------------------------------
-- Reminder settings (kitchen app dialog). No row: both rounds (the default, 2x a day).
-- ---------------------------------------------------------------------------------------------
create table public.haccp_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  remind_opening boolean not null default true,
  remind_closing boolean not null default true,
  updated_at timestamptz not null default now(),
  check (remind_opening or remind_closing)
);
create trigger haccp_settings_set_updated_at before update on public.haccp_settings
  for each row execute function public.set_updated_at();
alter table public.haccp_settings enable row level security;
revoke all on table public.haccp_settings from public, anon;
grant select, insert, update on table public.haccp_settings to authenticated;
grant select, insert, update, delete on table public.haccp_settings to service_role;
create policy haccp_settings_member_select on public.haccp_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy haccp_settings_manager_insert on public.haccp_settings for insert to authenticated
  with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
create policy haccp_settings_manager_update on public.haccp_settings for update to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}')) with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
comment on table public.haccp_settings is
  'HACCP: when the kitchen app asks for the temperatures (opening and/or closing). No row: both.';

-- ---------------------------------------------------------------------------------------------
-- Recording a round
-- ---------------------------------------------------------------------------------------------
-- p_entries: [{ "deviceId": uuid, "celsius": number, "action": text? }, { "coreType": "koefte", "product": text,
-- "celsius": number, "action": text? }, ...], 1 to 50 entries. Core entries only in round 'spot'.
-- p_business_date: the restaurant's day of the round; today or yesterday in its time zone (a closing after midnight),
-- default today. p_backfill (Nachtrag): values measured earlier, for the opening or closing round of a day from
-- 06.11.2026 up to today (p_business_date required); stored without measuring time and marked as backfilled; no core
-- entries. Errors (nothing is written): 42501 not owner/admin/staff/kitchen of an active restaurant; 22023 invalid
-- input (hint: invalid_round, invalid_name, invalid_entries, invalid_value, invalid_date, unknown_device, invalid_core);
-- 23514 out of limit without a corrective action (hint action_required).
create function public.record_haccp_readings_v1(p_tenant_id uuid, p_round text, p_recorded_by_name text, p_entries jsonb,
  p_business_date date default null, p_backfill boolean default false, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_tz text; v_today date; v_day date; v_name text; v_entry jsonb; v_celsius numeric;
  v_action text; v_device public.haccp_devices; v_core text; v_product text; v_limit numeric; v_id uuid;
  v_ids uuid[] := '{}'; v_out integer := 0;
begin
  if p_source is null or p_source not in ('admin_ui','api') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role, coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_role, v_tz
    from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if v_role is null or v_role not in ('owner','admin','staff','kitchen') then
    raise exception 'Only owners, admins, staff and the kitchen of an active restaurant record temperatures' using errcode = '42501';
  end if;
  if p_round is null or p_round not in ('opening','closing','spot') then
    raise exception 'Invalid round' using errcode = '22023', hint = 'invalid_round';
  end if;
  v_name := btrim(coalesce(p_recorded_by_name, ''));
  if length(v_name) not between 1 and 40 then raise exception 'Initials required' using errcode = '22023', hint = 'invalid_name'; end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) not between 1 and 50 then
    raise exception 'Invalid entries' using errcode = '22023', hint = 'invalid_entries';
  end if;
  v_today := (now() at time zone v_tz)::date;
  if coalesce(p_backfill, false) then
    if p_round not in ('opening','closing') then raise exception 'Backfill only for opening or closing' using errcode = '22023', hint = 'invalid_round'; end if;
    if p_business_date is null or p_business_date < date '2026-11-06' or p_business_date > v_today then
      raise exception 'Invalid business date' using errcode = '22023', hint = 'invalid_date';
    end if;
    v_day := p_business_date;
  else
    v_day := coalesce(p_business_date, v_today);
    if v_day not in (v_today, v_today - 1) then raise exception 'Invalid business date' using errcode = '22023', hint = 'invalid_date'; end if;
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(v_entry) <> 'object' or jsonb_typeof(v_entry -> 'celsius') is distinct from 'number' then
      raise exception 'Invalid value' using errcode = '22023', hint = 'invalid_value';
    end if;
    v_celsius := round((v_entry ->> 'celsius')::numeric, 1);
    if v_celsius not between -60 and 150 then raise exception 'Invalid value' using errcode = '22023', hint = 'invalid_value'; end if;
    v_action := nullif(btrim(coalesce(v_entry ->> 'action', '')), '');
    if v_action is not null and length(v_action) not between 3 and 500 then
      raise exception 'Invalid corrective action' using errcode = '22023', hint = 'invalid_entries';
    end if;
    if v_entry ? 'deviceId' then
      select * into v_device from public.haccp_devices d
        where d.tenant_id = p_tenant_id and d.is_active and d.id::text = v_entry ->> 'deviceId';
      if v_device.id is null then raise exception 'Unknown device' using errcode = '22023', hint = 'unknown_device'; end if;
      if v_celsius > v_device.max_celsius and v_action is null then
        raise exception 'Out of limit: corrective action required' using errcode = '23514', hint = 'action_required';
      end if;
      insert into public.haccp_temperature_readings(tenant_id, kind, device_id, device_name, round, celsius, limit_type, limit_celsius,
        corrective_action, source, business_date, measured_at, is_backfill, recorded_by, recorded_role, recorded_by_name)
      values (p_tenant_id, 'device', v_device.id, v_device.name, p_round, v_celsius, 'max', v_device.max_celsius,
        v_action, 'manual', v_day, case when p_backfill then null else now() end, coalesce(p_backfill, false), auth.uid(), v_role, v_name)
      returning id into v_id;
      if v_celsius > v_device.max_celsius then v_out := v_out + 1; end if;
    else
      v_core := v_entry ->> 'coreType';
      v_product := btrim(coalesce(v_entry ->> 'product', ''));
      v_limit := public.haccp_core_min(v_core);
      if p_round <> 'spot' or coalesce(p_backfill, false) or v_limit is null or length(v_product) not between 1 and 80 then
        raise exception 'Invalid core temperature check' using errcode = '22023', hint = 'invalid_core';
      end if;
      if v_celsius < v_limit and v_action is null then
        raise exception 'Out of limit: corrective action required' using errcode = '23514', hint = 'action_required';
      end if;
      insert into public.haccp_temperature_readings(tenant_id, kind, core_type, product, round, celsius, limit_type, limit_celsius,
        corrective_action, source, business_date, recorded_by, recorded_role, recorded_by_name)
      values (p_tenant_id, 'core', v_core, v_product, 'spot', v_celsius, 'min', v_limit,
        v_action, 'manual', v_day, auth.uid(), v_role, v_name)
      returning id into v_id;
      if v_celsius < v_limit then v_out := v_out + 1; end if;
    end if;
    v_ids := v_ids || v_id;
  end loop;
  return jsonb_build_object('ids', to_jsonb(v_ids), 'businessDate', v_day, 'outOfLimit', v_out, 'backfill', coalesce(p_backfill, false));
end $$;
revoke all on function public.record_haccp_readings_v1(uuid, text, text, jsonb, date, boolean, text) from public, anon;
grant execute on function public.record_haccp_readings_v1(uuid, text, text, jsonb, date, boolean, text) to authenticated;
comment on function public.record_haccp_readings_v1(uuid, text, text, jsonb, date, boolean, text) is
  'HACCP: records one round of temperatures (all or none). Owner, admin, staff, kitchen of an active restaurant. Out of limit needs a corrective action.';
