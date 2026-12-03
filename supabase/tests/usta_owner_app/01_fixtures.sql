-- Usta als App fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has one account per role; B is another restaurant, S is suspended.
-- Ids: tenants f3000000-…-00000000000{a,b,5}, users …-0000000002xx, orders …-0000000004xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f3000000-0000-4000-8000-00000000000a','UA Restaurant A','ua-a',true),
 ('f3000000-0000-4000-8000-00000000000b','UA Restaurant B','ua-b',true),
 ('f3000000-0000-4000-8000-000000000005','UA Restaurant S','ua-s',true);
insert into auth.users(id,email,created_at) values
 ('f3000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000207','admin2-a@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000251','owner-s@example.invalid',now()),
 ('f3000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000201','owner'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000202','admin'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000203','staff'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000204','kitchen'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000206','cashier'),
 ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000207','admin'),
 ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000211','owner'),
 ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000251','owner');

-- Orders: A 01 cash, new for 45 min (not accepted: event), 02 cash, new for 5 min (below the 20 min threshold),
-- 03 stripe, new and unpaid for 45 min (not an order yet), 04 accepted; B 11 cash, new for 45 min.
insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, subtotal_cents, total_cents, created_at) values
  ('f3000000-0000-4000-8000-000000000401', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'new', 'cash', 'pending', 2150, 2150, now() - interval '45 minutes'),
  ('f3000000-0000-4000-8000-000000000402', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'new', 'cash', 'pending', 1000, 1000, now() - interval '5 minutes'),
  ('f3000000-0000-4000-8000-000000000403', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'new', 'stripe', 'pending', 1000, 1000, now() - interval '45 minutes'),
  ('f3000000-0000-4000-8000-000000000404', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'confirmed', 'cash', 'pending', 1000, 1000, now() - interval '45 minutes'),
  ('f3000000-0000-4000-8000-000000000411', 'f3000000-0000-4000-8000-00000000000b', 'Fremd Fiktiv', 'pickup', 'new', 'cash', 'pending', 1000, 1000, now() - interval '45 minutes');
update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. ua.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role and keeps its effects. Result: the statement's single value, or ERR:<sqlstate>[:<hint>].
-- ---------------------------------------------------------------------------------------------
create schema ua;
grant usage on schema ua to public;
create table ua.actors(name text primary key, user_id uuid not null);
insert into ua.actors values
 ('owner_a','f3000000-0000-4000-8000-000000000201'),('admin_a','f3000000-0000-4000-8000-000000000202'),
 ('staff_a','f3000000-0000-4000-8000-000000000203'),('kitchen_a','f3000000-0000-4000-8000-000000000204'),
 ('cashier_a','f3000000-0000-4000-8000-000000000206'),('admin2_a','f3000000-0000-4000-8000-000000000207'),
 ('owner_b','f3000000-0000-4000-8000-000000000211'),('owner_s','f3000000-0000-4000-8000-000000000251'),
 ('nobody','f3000000-0000-4000-8000-000000000299');
grant select on ua.actors to public;
create function ua.uid(p_actor text) returns uuid language sql stable as $$ select user_id from ua.actors where name = p_actor $$;
create function ua.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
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
create function ua.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return ua.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return ua.run('service_role', null, p_sql); end if;
  if ua.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return ua.run('authenticated', ua.uid(p_actor), p_sql);
end $$;
-- A synthetic push subscription (the shape of a browser's keys; never a real one).
create function ua.p256dh(n int) returns text language sql immutable as $$ select 'B' || repeat(chr(65 + (n % 26)), 86) $$;
create function ua.auth(n int) returns text language sql immutable as $$ select repeat(chr(97 + (n % 26)), 22) $$;
create function ua.endpoint(n int) returns text language sql immutable as $$ select 'https://web.push.apple.com/fiktiv-' || n $$;
