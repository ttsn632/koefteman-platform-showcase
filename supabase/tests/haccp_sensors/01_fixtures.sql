-- Funk-Thermometer (SwitchBot) fixtures: the HACCP fixtures with own ids. Synthetic data only; run in a disposable,
-- networkless database. Restaurant A (active) has one account per role; B is another restaurant, S is suspended (it
-- has a SwitchBot account and a mapped sensor, so a suspended restaurant is shown to be skipped). No real token.
-- Ids: tenants f3000000-…-00000000000{a,b,5}, users …-0000000002xx, devices …-0000000003xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f3000000-0000-4000-8000-00000000000a','HS Restaurant A','hs-a',true),
 ('f3000000-0000-4000-8000-00000000000b','HS Restaurant B','hs-b',true),
 ('f3000000-0000-4000-8000-000000000005','HS Restaurant S','hs-s',true);
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000214','kitchen-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000254','kitchen-s@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000201','owner'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000202','admin'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000203','staff'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000204','kitchen'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000205','driver'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000206','cashier'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000211','owner'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000214','kitchen'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000254','kitchen');

-- Devices as the owner's HACCP concept has them (A) and one of restaurant B and S each.
insert into public.haccp_devices(id,tenant_id,name,kind,max_celsius,sort_order) values
 ('f3000000-0000-4000-8000-000000000301','f3000000-0000-4000-8000-00000000000a','Kühlschrank Küche','cooling',7,1),
 ('f3000000-0000-4000-8000-000000000302','f3000000-0000-4000-8000-00000000000a','Hackfleisch','minced_meat',2,2),
 ('f3000000-0000-4000-8000-000000000303','f3000000-0000-4000-8000-00000000000a','Geflügel','poultry',4,3),
 ('f3000000-0000-4000-8000-000000000304','f3000000-0000-4000-8000-00000000000a','Tiefkühltruhe','freezer',-18,4),
 ('f3000000-0000-4000-8000-000000000305','f3000000-0000-4000-8000-00000000000a','Getränke','cooling',7,5),
 ('f3000000-0000-4000-8000-000000000306','f3000000-0000-4000-8000-00000000000a','Theke','cooling',7,6),
 ('f3000000-0000-4000-8000-000000000311','f3000000-0000-4000-8000-00000000000b','Kühlung B','cooling',7,1),
 ('f3000000-0000-4000-8000-000000000351','f3000000-0000-4000-8000-000000000005','Kühlung S','cooling',7,1);
update public.haccp_devices set external_id = 'S0SENSOR0001', sensor_provider = 'switchbot', sensor_name = 'Meter S'
 where id = 'f3000000-0000-4000-8000-000000000351';
insert into public.haccp_sensor_accounts(tenant_id, vault_secret_id)
 values ('f3000000-0000-4000-8000-000000000005', vault.create_secret('{"token":"STOKEN0123456789abcd","secret":"SSECRET01"}', 'switchbot_credentials:f3000000-0000-4000-8000-000000000005'));
update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. hs.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT) or as anon and
-- keeps its effects. Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's reason).
-- ---------------------------------------------------------------------------------------------
create schema hs;
grant usage on schema hs to public;
create table hs.actors(name text primary key, user_id uuid not null);
insert into hs.actors values
 ('owner_a','f3000000-0000-4000-8000-000000000201'),('admin_a','f3000000-0000-4000-8000-000000000202'),
 ('staff_a','f3000000-0000-4000-8000-000000000203'),('kitchen_a','f3000000-0000-4000-8000-000000000204'),
 ('driver_a','f3000000-0000-4000-8000-000000000205'),('cashier_a','f3000000-0000-4000-8000-000000000206'),
 ('owner_b','f3000000-0000-4000-8000-000000000211'),('kitchen_b','f3000000-0000-4000-8000-000000000214'),
 ('kitchen_s','f3000000-0000-4000-8000-000000000254'),('nobody','f3000000-0000-4000-8000-000000000299');
grant select on hs.actors to public;
create function hs.uid(p_actor text) returns uuid language sql stable as $$ select user_id from hs.actors where name = p_actor $$;

create function hs.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function hs.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return hs.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return hs.run('service_role', null, p_sql); end if;
  if hs.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return hs.run('authenticated', hs.uid(p_actor), p_sql);
end $$;

-- A sensor value of device p_device measured p_minutes ago (as the poll stores it, backdated for the alarm checks).
create function hs.sample(p_device uuid, p_celsius numeric, p_minutes integer) returns void language sql as $$
  insert into public.haccp_temperature_readings(tenant_id, kind, device_id, device_name, round, celsius, limit_type, limit_celsius,
    source, sensor_reading_id, business_date, measured_at)
  select d.tenant_id, 'device', d.id, d.name, 'spot', p_celsius, 'max', d.max_celsius, 'sensor',
    'test:' || d.id || ':' || p_minutes, current_date, now() - make_interval(mins => p_minutes)
  from public.haccp_devices d where d.id = p_device;
$$;
