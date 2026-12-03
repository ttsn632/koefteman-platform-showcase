-- Kundendisplay fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has one account per role; B is another restaurant, S is suspended.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f3000000-0000-4000-8000-00000000000a','CD Restaurant A','cd-a',true),
 ('f3000000-0000-4000-8000-00000000000b','CD Restaurant B','cd-b',true),
 ('f3000000-0000-4000-8000-000000000005','CD Restaurant S','cd-s',true);
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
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
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000214','kitchen'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000254','kitchen');
update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. cd.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT) or as anon, with
-- the client address PostgREST passes on (request.headers cf-connecting-ip), and keeps its effects. Result: the
-- statement's single value, or ERR:<sqlstate>.
-- ---------------------------------------------------------------------------------------------
create schema cd;
grant usage on schema cd to public;
create table cd.actors(name text primary key, user_id uuid not null);
insert into cd.actors values
 ('owner_a','f3000000-0000-4000-8000-000000000201'),('admin_a','f3000000-0000-4000-8000-000000000202'),
 ('staff_a','f3000000-0000-4000-8000-000000000203'),('kitchen_a','f3000000-0000-4000-8000-000000000204'),
 ('driver_a','f3000000-0000-4000-8000-000000000205'),('cashier_a','f3000000-0000-4000-8000-000000000206'),
 ('kitchen_b','f3000000-0000-4000-8000-000000000214'),('kitchen_s','f3000000-0000-4000-8000-000000000254'),
 ('nobody','f3000000-0000-4000-8000-000000000299');
grant select on cd.actors to public;
create table cd.client(ip text);
insert into cd.client values ('198.51.100.7');
grant select on cd.client to public;

create function cd.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    perform set_config('request.headers', json_build_object('cf-connecting-ip', (select ip from cd.client))::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.headers', '', true);
  return v;
end $$;
create function cd.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return cd.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return cd.run('service_role', null, p_sql); end if;
  if (select user_id from cd.actors where name = p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return cd.run('authenticated', (select user_id from cd.actors where name = p_actor), p_sql);
end $$;

create function cd.pair(p_actor text, p_tenant text, p_counter text) returns text language sql as $$
  select cd.as(p_actor, format('select public.create_customer_display_pairing_v1(%L,%L)::text', p_tenant, p_counter));
$$;
create function cd.claim(p_code text) returns jsonb language sql as $$
  select cd.as('anon', format('select public.claim_customer_display_v1(%L)::text', p_code))::jsonb;
$$;
create function cd.read(p_token text) returns jsonb language sql as $$
  select cd.as('anon', format('select coalesce(public.get_customer_display_v1(%L)::text, ''null'')', p_token))::jsonb;
$$;
create function cd.publish(p_actor text, p_tenant text, p_counter text, p_state jsonb) returns text language sql as $$
  select cd.as(p_actor, format('select public.publish_customer_display_v1(%L,%L,%L::jsonb)::text', p_tenant, p_counter, p_state));
$$;
-- A fresh client network for the next attempts (the limiter counts per network).
create function cd.new_client() returns void language sql as $$
  update cd.client set ip = '198.51.100.' || (1 + floor(random() * 250))::int;
$$;
