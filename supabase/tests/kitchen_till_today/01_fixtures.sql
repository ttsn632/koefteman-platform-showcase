-- "Kasse heute" fixtures (202612022001_kitchen_till_today.sql). Synthetic data only; run in a disposable, networkless
-- database. Restaurant A (Europe/Berlin) has one account per role; B is another restaurant; T is in Asia/Tokyo.
-- The RPC always reads the current local day, so the orders are placed relative to now(): "today" lies between local
-- midnight and now, "yesterday" one minute before midnight, "later" one hour after now.
-- Ids: tenants f4000000-…-00000000000{a,b,c}, users …-0000000002xx, orders …-0000000004xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,timezone) values
 ('f4000000-0000-4000-8000-00000000000a','KT Restaurant A','kt-a',true,'Europe/Berlin'),
 ('f4000000-0000-4000-8000-00000000000b','KT Restaurant B','kt-b',true,'Europe/Berlin'),
 ('f4000000-0000-4000-8000-00000000000c','KT Restaurant T','kt-t',true,'Asia/Tokyo');
insert into auth.users(id,email,created_at) values
 ('f4000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000221','kitchen-t@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000201','owner'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000202','admin'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000203','staff'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000204','kitchen'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000206','cashier'),
 ('f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8000-000000000211','owner'),
 ('f4000000-0000-4000-8000-00000000000c','f4000000-0000-4000-8000-000000000221','kitchen');

-- ---------------------------------------------------------------------------------------------
-- Harness. kt.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role. Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's reason).
-- ---------------------------------------------------------------------------------------------
create schema kt;
grant usage on schema kt to public;
create table kt.actors(name text primary key, user_id uuid not null);
insert into kt.actors values
 ('owner_a','f4000000-0000-4000-8000-000000000201'),('admin_a','f4000000-0000-4000-8000-000000000202'),
 ('staff_a','f4000000-0000-4000-8000-000000000203'),('kitchen_a','f4000000-0000-4000-8000-000000000204'),
 ('cashier_a','f4000000-0000-4000-8000-000000000206'),('owner_b','f4000000-0000-4000-8000-000000000211'),
 ('kitchen_t','f4000000-0000-4000-8000-000000000221'),('nobody','f4000000-0000-4000-8000-000000000299');
grant select on kt.actors to public;
create function kt.uid(p_actor text) returns uuid language sql stable as $$ select user_id from kt.actors where name = p_actor $$;

create function kt.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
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

create function kt.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return kt.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return kt.run('service_role', null, p_sql); end if;
  if kt.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return kt.run('authenticated', kt.uid(p_actor), p_sql);
end $$;

-- Local midnight of today in a time zone, and a moment of today between that midnight and now.
create function kt.midnight(p_tz text) returns timestamptz language sql stable as $$
  select (now() at time zone p_tz)::date::timestamp at time zone p_tz $$;
create function kt.today(p_tz text) returns timestamptz language sql stable as $$
  select kt.midnight(p_tz) + (now() - kt.midnight(p_tz)) / 2 $$;

-- Orders of A. Today: counter cash 10 € and 7 € (paid), counter card 15 € (paid), online Stripe 25 € and PayPal 12 €
-- (paid); a counter cash order still ready and unpaid 8 €; a phone cash order cancelled unpaid 9 €; a counter card order
-- paid and then cancelled 6 €; an online Stripe order refunded 30 €; an online Stripe order only authorized 20 €.
-- Yesterday (one minute before midnight): counter cash 50 € paid. Later (one hour after now): counter cash 40 € paid.
-- B: counter cash 999 € today that A must never see.
insert into public.orders(id,tenant_id,customer_name,order_type,status,payment_method,payment_status,channel,subtotal_cents,total_cents,created_at) values
 ('f4000000-0000-4000-8000-000000000401','f4000000-0000-4000-8000-00000000000a','Gast 1','pickup','picked_up','cash','paid','counter',1000,1000,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000402','f4000000-0000-4000-8000-00000000000a','Gast 2','pickup','picked_up','cash','paid','counter',700,700,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000403','f4000000-0000-4000-8000-00000000000a','Gast 3','pickup','picked_up','card','paid','counter',1500,1500,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000404','f4000000-0000-4000-8000-00000000000a','Gast 4','delivery','delivered','stripe','paid','online',2500,2500,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000405','f4000000-0000-4000-8000-00000000000a','Gast 5','pickup','picked_up','paypal','paid','online',1200,1200,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000406','f4000000-0000-4000-8000-00000000000a','Gast 6','pickup','ready','cash','pending','counter',800,800,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000407','f4000000-0000-4000-8000-00000000000a','Gast 7','pickup','cancelled','cash','pending','phone',900,900,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000408','f4000000-0000-4000-8000-00000000000a','Gast 8','pickup','cancelled','card','paid','counter',600,600,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000409','f4000000-0000-4000-8000-00000000000a','Gast 9','delivery','delivered','stripe','refunded','online',3000,3000,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000410','f4000000-0000-4000-8000-00000000000a','Gast 10','pickup','confirmed','stripe','authorized','online',2000,2000,kt.today('Europe/Berlin')),
 ('f4000000-0000-4000-8000-000000000411','f4000000-0000-4000-8000-00000000000a','Gast 11','pickup','picked_up','cash','paid','counter',5000,5000,kt.midnight('Europe/Berlin') - interval '1 minute'),
 ('f4000000-0000-4000-8000-000000000412','f4000000-0000-4000-8000-00000000000a','Gast 12','pickup','picked_up','cash','paid','counter',4000,4000,now() + interval '1 hour'),
 ('f4000000-0000-4000-8000-000000000421','f4000000-0000-4000-8000-00000000000b','Gast B','pickup','picked_up','cash','paid','counter',99900,99900,kt.today('Europe/Berlin'));
