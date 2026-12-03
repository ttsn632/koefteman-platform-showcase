-- Zeiterfassung fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has one account per role; B is another restaurant, S is suspended.
-- Employees (staff_records): A: Ayse Kaya, Ben Lutz (no PIN), Cem Alt (left 30.06.2026, PIN still on file), Dana Neu;
-- B: Emil Berg; S: Selin Sommer.
-- Ids: tenants f3000000-…-00000000000{a,b,5}, users …-0000000004xx, employees …-0000000005xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f3000000-0000-4000-8000-00000000000a','TC Restaurant A','tc-a',true),
 ('f3000000-0000-4000-8000-00000000000b','TC Restaurant B','tc-b',true),
 ('f3000000-0000-4000-8000-000000000005','TC Restaurant S','tc-s',true);
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000401','owner-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000402','admin-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000403','staff-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000404','kitchen-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000405','driver-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000406','cashier-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000411','owner-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000414','kitchen-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000451','owner-s@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000454','kitchen-s@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000499','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000401','owner'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000402','admin'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000403','staff'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000404','kitchen'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000405','driver'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000406','cashier'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000411','owner'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000414','kitchen'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000451','owner'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000454','kitchen');
insert into public.staff_records(id,tenant_id,first_name,last_name,start_date,exit_date) values
 ('f3000000-0000-4000-8000-000000000501','f3000000-0000-4000-8000-00000000000a','Ayse','Kaya','2026-01-01',null),
 ('f3000000-0000-4000-8000-000000000502','f3000000-0000-4000-8000-00000000000a','Ben','Lutz','2026-01-01',null),
 ('f3000000-0000-4000-8000-000000000503','f3000000-0000-4000-8000-00000000000a','Cem','Alt','2026-01-01','2026-06-30'),
 ('f3000000-0000-4000-8000-000000000504','f3000000-0000-4000-8000-00000000000a','Dana','Neu','2026-01-01',null),
 ('f3000000-0000-4000-8000-000000000511','f3000000-0000-4000-8000-00000000000b','Emil','Berg','2026-01-01',null),
 ('f3000000-0000-4000-8000-000000000551','f3000000-0000-4000-8000-000000000005','Selin','Sommer','2026-01-01',null);
-- The suspended restaurant's PIN exists from before it was suspended; Cem's from before he left.
insert into public.staff_time_pins(staff_record_id,tenant_id,pin_hash) values
 ('f3000000-0000-4000-8000-000000000551','f3000000-0000-4000-8000-000000000005',extensions.crypt('2580',extensions.gen_salt('bf',4))),
 ('f3000000-0000-4000-8000-000000000503','f3000000-0000-4000-8000-00000000000a',extensions.crypt('2580',extensions.gen_salt('bf',4)));
update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. tc.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role, and keeps its effects. Result: the statement's single value, or ERR:<sqlstate>[:<hint>].
-- ---------------------------------------------------------------------------------------------
create schema tc;
grant usage on schema tc to public;
create table tc.actors(name text primary key, user_id uuid not null);
insert into tc.actors values
 ('owner_a','f3000000-0000-4000-8000-000000000401'),('admin_a','f3000000-0000-4000-8000-000000000402'),
 ('staff_a','f3000000-0000-4000-8000-000000000403'),('kitchen_a','f3000000-0000-4000-8000-000000000404'),
 ('driver_a','f3000000-0000-4000-8000-000000000405'),('cashier_a','f3000000-0000-4000-8000-000000000406'),
 ('owner_b','f3000000-0000-4000-8000-000000000411'),('kitchen_b','f3000000-0000-4000-8000-000000000414'),
 ('owner_s','f3000000-0000-4000-8000-000000000451'),('kitchen_s','f3000000-0000-4000-8000-000000000454'),
 ('nobody','f3000000-0000-4000-8000-000000000499');
grant select on tc.actors to public;
create function tc.uid(p_actor text) returns uuid language sql stable as $$ select user_id from tc.actors where name = p_actor $$;

create function tc.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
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
create function tc.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return tc.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return tc.run('service_role', null, p_sql); end if;
  if tc.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return tc.run('authenticated', tc.uid(p_actor), p_sql);
end $$;

-- Shorthands for the RPCs as the pages call them.
create function tc.pin(p_actor text, p_tenant text, p_staff text, p_pin text, p_source text default 'admin_ui') returns text language sql as $$
  select tc.as(p_actor, format('select public.set_staff_time_pin_v1(%L,%L,%L,%L)::text', p_tenant, p_staff, p_pin, p_source));
$$;
create function tc.punch(p_actor text, p_tenant text, p_staff text, p_pin text, p_action text) returns text language sql as $$
  select tc.as(p_actor, format('select public.time_clock_punch_v1(%L,%L,%L,%L)::text', p_tenant, p_staff, p_pin, p_action));
$$;
create function tc.roster(p_actor text, p_tenant text) returns text language sql as $$
  select tc.as(p_actor, format('select public.time_clock_roster_v1(%L)::text', p_tenant));
$$;
create function tc.correct(p_actor text, p_tenant text, p_staff text, p_action text, p_entry uuid, p_kind text, p_at timestamptz, p_reason text) returns text language sql as $$
  select tc.as(p_actor, format('select public.correct_staff_time_v1(%L,%L,%L,%L,%L,%L,%L)::text', p_tenant, p_staff, p_action, p_entry, p_kind, p_at, p_reason));
$$;
-- The roster entry of one employee (null when he is not on it).
create function tc.tile(p_roster text, p_staff text) returns jsonb language sql as $$
  select x from jsonb_array_elements(p_roster::jsonb -> 'staff') x where x ->> 'id' = p_staff;
$$;
