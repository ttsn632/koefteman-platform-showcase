-- HACCP-Temperaturprotokoll fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has one account per role; B is another restaurant, S is suspended.
-- Ids: tenants f2000000-…-00000000000{a,b,5}, users …-0000000002xx, devices …-0000000003xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f2000000-0000-4000-8000-00000000000a','HC Restaurant A','hc-a',true),
 ('f2000000-0000-4000-8000-00000000000b','HC Restaurant B','hc-b',true),
 ('f2000000-0000-4000-8000-000000000005','HC Restaurant S','hc-s',true);
insert into auth.users(id,email,created_at) values
 ('f2000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000214','kitchen-b@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000254','kitchen-s@example.invalid',now()),
 ('f2000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000201','owner'),
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000202','admin'),
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000203','staff'),
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000204','kitchen'),
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000205','driver'),
 ('f2000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000206','cashier'),
 ('f2000000-0000-4000-8000-00000000000b','f2000000-0000-4000-8000-000000000211','owner'),
 ('f2000000-0000-4000-8000-00000000000b','f2000000-0000-4000-8000-000000000214','kitchen'),
 ('f2000000-0000-4000-8000-000000000005','f2000000-0000-4000-8000-000000000254','kitchen');

-- Devices as the owner's HACCP concept has them (A) and one of restaurant B and S each.
insert into public.haccp_devices(id,tenant_id,name,kind,max_celsius,sort_order) values
 ('f2000000-0000-4000-8000-000000000301','f2000000-0000-4000-8000-00000000000a','Kühlschrank Küche','cooling',7,1),
 ('f2000000-0000-4000-8000-000000000302','f2000000-0000-4000-8000-00000000000a','Hackfleisch','minced_meat',2,2),
 ('f2000000-0000-4000-8000-000000000303','f2000000-0000-4000-8000-00000000000a','Geflügel','poultry',4,3),
 ('f2000000-0000-4000-8000-000000000304','f2000000-0000-4000-8000-00000000000a','Tiefkühltruhe','freezer',-18,4),
 ('f2000000-0000-4000-8000-000000000311','f2000000-0000-4000-8000-00000000000b','Kühlung B','cooling',7,1),
 ('f2000000-0000-4000-8000-000000000351','f2000000-0000-4000-8000-000000000005','Kühlung S','cooling',7,1);
update public.tenants set is_active = false where id = 'f2000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. hc.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT) or as anon and
-- keeps its effects. Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's reason).
-- ---------------------------------------------------------------------------------------------
create schema hc;
grant usage on schema hc to public;
create table hc.actors(name text primary key, user_id uuid not null);
insert into hc.actors values
 ('owner_a','f2000000-0000-4000-8000-000000000201'),('admin_a','f2000000-0000-4000-8000-000000000202'),
 ('staff_a','f2000000-0000-4000-8000-000000000203'),('kitchen_a','f2000000-0000-4000-8000-000000000204'),
 ('driver_a','f2000000-0000-4000-8000-000000000205'),('cashier_a','f2000000-0000-4000-8000-000000000206'),
 ('owner_b','f2000000-0000-4000-8000-000000000211'),('kitchen_b','f2000000-0000-4000-8000-000000000214'),
 ('kitchen_s','f2000000-0000-4000-8000-000000000254'),('nobody','f2000000-0000-4000-8000-000000000299');
grant select on hc.actors to public;
create function hc.uid(p_actor text) returns uuid language sql stable as $$ select user_id from hc.actors where name = p_actor $$;

create function hc.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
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
create function hc.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return hc.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return hc.run('service_role', null, p_sql); end if;
  if hc.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return hc.run('authenticated', hc.uid(p_actor), p_sql);
end $$;

-- record_haccp_readings_v1 as the kitchen app calls it.
create function hc.record(p_actor text, p_tenant text, p_round text, p_entries jsonb, p_name text default 'AK',
  p_day date default null, p_backfill boolean default false) returns text language sql as $$
  select hc.as(p_actor, format('select public.record_haccp_readings_v1(%L,%L,%L,%L::jsonb,%L,%L)::text', p_tenant, p_round, p_name, p_entries, p_day, p_backfill));
$$;
