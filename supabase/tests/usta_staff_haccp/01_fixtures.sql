-- Usta in Arbeitszeiten und HACCP (Stufe 3) fixtures. Synthetic data only; disposable networkless DB. Ids: c5c00000-….
-- A: owner, admin, kitchen; Usta on (orders for the kitchen) and the two areas switched on by the operator in the checks.
-- B: another restaurant with its own owner, employee and device (never read for A).
-- Employees of A (staff_records, with weekly hours and the § 43 IfSG dates of the Personalbogen, which never reach Usta): Ayse Kaya (PIN),
-- Ben Lutz, Cem Okur (left 31.03.2026, no rows since); of B: Emil Berg.
-- Log of A: Ayse clocked in 3 hours ago (running); Ben yesterday 09:00-17:00 with a break 12:00-12:30 (Berlin), and two
-- days ago Kommen 10:00 without Gehen; his yesterday's Gehen was first stamped 17:00 and corrected to 17:15 (before kept).
-- Devices of A: Kühlung 1 (cooling, 7 °C, radio thermometer), Tiefkühler (freezer, -18 °C). Readings today: Kühlung 1
-- 4.5 (manual, opening, initials "AK"), 9.1 (sensor, out of limit); Tiefkühler -20.0 (manual). Alarms of A: Kühlung 1
-- out_of_range (open), Tiefkühler missing (open), Kühlung 1 out_of_range closed 2 days ago with an action.
insert into public.tenants(id, name, slug, is_active) values
  ('c5c00000-0000-4000-8000-00000000000a', 'Team A', 'team-a', true),
  ('c5c00000-0000-4000-8000-00000000000b', 'Team B', 'team-b', true);
insert into auth.users(id, email, created_at) values
  ('c5c00000-0000-4000-8001-000000000001', 'owner-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000002', 'admin-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000003', 'kitchen-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000011', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000001', 'owner'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000002', 'admin'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000003', 'kitchen'),
  ('c5c00000-0000-4000-8000-00000000000b', 'c5c00000-0000-4000-8001-000000000011', 'owner');

create schema us;
create function us.tenant(t text default 'a') returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8000-00000000000' || t)::uuid $$;
create function us.id(kind int, n int) returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-800' || kind || '-' || lpad(n::text, 12, '0'))::uuid $$;
-- A wall-clock time of the restaurant (Berlin) on the day p_days before today.
create function us.at(p_days int, p_time time) returns timestamptz language sql stable as $$
  select (((now() at time zone 'Europe/Berlin')::date - p_days) + p_time) at time zone 'Europe/Berlin' $$;

insert into public.staff_records(id, tenant_id, first_name, last_name, start_date, weekly_hours, ifsg_certificate_date, ifsg_briefing_date) values
  (us.id(4, 1), us.tenant('a'), 'Ayse', 'Kaya', '2026-01-01', 30, '2025-12-01', '2026-01-02'),
  (us.id(4, 2), us.tenant('a'), 'Ben', 'Lutz', '2026-01-01', 20, '2025-12-02', '2026-01-02'),
  (us.id(4, 11), us.tenant('b'), 'Emil', 'Berg', '2026-01-01', 40, '2025-12-03', '2026-01-02');
insert into public.staff_records(id, tenant_id, first_name, last_name, start_date, exit_date, weekly_hours, ifsg_certificate_date, ifsg_briefing_date) values
  (us.id(4, 3), us.tenant('a'), 'Cem', 'Okur', '2026-01-01', '2026-03-31', 10, '2025-12-04', '2026-01-02');
insert into public.staff_time_pins(staff_record_id, tenant_id, pin_hash) values
  (us.id(4, 1), us.tenant('a'), extensions.crypt('2580', extensions.gen_salt('bf', 4)));

-- Punches of the clock (origin clock: occurred_at = entered_at).
create function us.punch(n int, staff int, kind text, at timestamptz, t text default 'a') returns void language sql as $$
  insert into public.staff_time_entries(id, tenant_id, staff_record_id, kind, occurred_at, origin, entered_at, recorded_role)
  values (us.id(5, n), us.tenant(t), us.id(4, staff), kind, at, 'clock', at, 'kitchen') $$;
select us.punch(1, 1, 'clock_in', now() - interval '3 hours');
select us.punch(2, 2, 'clock_in', us.at(1, '09:00'));
select us.punch(3, 2, 'break_start', us.at(1, '12:00'));
select us.punch(4, 2, 'break_end', us.at(1, '12:30'));
select us.punch(5, 2, 'clock_out', us.at(1, '17:00'));
select us.punch(6, 2, 'clock_in', us.at(2, '10:00'));
select us.punch(11, 11, 'clock_in', us.at(1, '08:00'), 'b');
-- The correction of Ben's Gehen (17:00 → 17:15) by the owner, with its reason.
insert into public.staff_time_entries(id, tenant_id, staff_record_id, kind, occurred_at, origin, replaces_id, reason, recorded_by, recorded_role)
values (us.id(5, 7), us.tenant('a'), us.id(4, 2), 'clock_out', us.at(1, '17:15'), 'correction', us.id(5, 5), 'Kasse gezählt, später gegangen',
  'c5c00000-0000-4000-8001-000000000001', 'owner');

insert into public.haccp_devices(id, tenant_id, name, kind, max_celsius, sort_order, external_id, sensor_provider, sensor_name, sensor_mapped_at) values
  (us.id(6, 1), us.tenant('a'), 'Kühlung 1', 'cooling', 7, 1, 'C0FFEE000001', 'switchbot', 'Meter Küche', now() - interval '10 days'),
  (us.id(6, 2), us.tenant('a'), 'Tiefkühler', 'freezer', -18, 2, null, null, null, null),
  (us.id(6, 11), us.tenant('b'), 'Kühlung B', 'cooling', 7, 1, null, null, null, null);
insert into public.haccp_temperature_readings(tenant_id, kind, device_id, device_name, round, celsius, limit_type, limit_celsius, source,
  business_date, measured_at, entered_at, recorded_by_name, recorded_role, corrective_action, sensor_reading_id)
values
  (us.tenant('a'), 'device', us.id(6, 1), 'Kühlung 1', 'opening', 4.5, 'max', 7, 'manual', (now() at time zone 'Europe/Berlin')::date, now() - interval '2 hours', now() - interval '2 hours', 'AK', 'kitchen', null, null),
  (us.tenant('a'), 'device', us.id(6, 1), 'Kühlung 1', 'spot', 9.1, 'max', 7, 'sensor', (now() at time zone 'Europe/Berlin')::date, now() - interval '20 minutes', now() - interval '20 minutes', null, null, null, 'switchbot:C0FFEE000001:1'),
  (us.tenant('a'), 'device', us.id(6, 2), 'Tiefkühler', 'opening', -20.0, 'max', -18, 'manual', (now() at time zone 'Europe/Berlin')::date, now() - interval '2 hours', now() - interval '2 hours', 'AK', 'kitchen', null, null),
  (us.tenant('a'), 'device', us.id(6, 1), 'Kühlung 1', 'closing', 8.4, 'max', 7, 'manual', (now() at time zone 'Europe/Berlin')::date - 2, now() - interval '2 days', now() - interval '2 days', 'BL', 'kitchen', 'Tür war offen, nach 30 Min. 5,9 °C', null),
  (us.tenant('b'), 'device', us.id(6, 11), 'Kühlung B', 'opening', 12.0, 'max', 7, 'manual', (now() at time zone 'Europe/Berlin')::date, now() - interval '1 hour', now() - interval '1 hour', 'EB', 'owner', 'Ware entsorgt', null);
insert into public.haccp_sensor_alarms(id, tenant_id, device_id, device_name, kind, limit_celsius, started_at, raised_at, last_celsius, peak_celsius, last_reading_at,
  closed_at, closed_by_name, corrective_action, mail_status)
values
  (us.id(7, 1), us.tenant('a'), us.id(6, 1), 'Kühlung 1', 'out_of_range', 7, now() - interval '50 minutes', now() - interval '20 minutes', 9.1, 9.4, now() - interval '20 minutes', null, null, null, 'sent'),
  (us.id(7, 2), us.tenant('a'), us.id(6, 2), 'Tiefkühler', 'missing', -18, now() - interval '3 hours', now() - interval '2 hours', null, null, null, null, null, null, 'sent'),
  (us.id(7, 3), us.tenant('a'), us.id(6, 1), 'Kühlung 1', 'out_of_range', 7, now() - interval '2 days 1 hour', now() - interval '2 days', 8.4, 8.6, now() - interval '2 days',
    now() - interval '2 days' + interval '30 minutes', 'BL', 'Tür war offen, nach 30 Min. 5,9 °C', 'sent'),
  (us.id(7, 11), us.tenant('b'), us.id(6, 11), 'Kühlung B', 'out_of_range', 7, now() - interval '1 hour', now() - interval '30 minutes', 12, 12, now() - interval '30 minutes', null, null, null, 'sent');

-- Runs p_sql as an authenticated member p_user (or anon without one); an error comes back as 'ERR:<sqlstate>:<hint>'.
create function us.run(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; h text; s text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', case when p_user is null then 'anon' else 'authenticated' end))::text, true);
  if p_user is null then set local role anon; else set local role authenticated; end if;
  begin execute p_sql into v; exception when others then get stacked diagnostics h = pg_exception_hint, s = returned_sqlstate; v := 'ERR:' || s || ':' || coalesce(h, ''); end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
grant usage on schema us to authenticated, anon;
grant execute on all functions in schema us to authenticated, anon;
