-- Admin authorization fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A (active) has one account per role, tenant B (active) is another restaurant, tenant C is
-- suspended (is_active = false). Ids: tenants a0a00000-…-00000000000{a,b,c}, users …-0000000001xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('a0a00000-0000-4000-8000-00000000000a','AA Restaurant A','aa-a',true),
 ('a0a00000-0000-4000-8000-00000000000b','AA Restaurant B','aa-b',true),
 ('a0a00000-0000-4000-8000-00000000000c','AA Restaurant C','aa-c',true);
insert into auth.users(id,email,created_at) values
 ('a0a00000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000105','driver-a@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000121','owner-c@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000122','staff-c@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000131','outsider@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000132','New.Hire@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-000000000101','owner'),
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-000000000102','admin'),
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-000000000103','staff'),
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-000000000104','kitchen'),
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-000000000105','driver'),
 ('a0a00000-0000-4000-8000-00000000000b','a0a00000-0000-4000-8000-000000000111','owner'),
 ('a0a00000-0000-4000-8000-00000000000c','a0a00000-0000-4000-8000-000000000121','owner'),
 ('a0a00000-0000-4000-8000-00000000000c','a0a00000-0000-4000-8000-000000000122','staff');

-- Catalog and settings of A.
insert into public.categories(id,tenant_id,name,slug) values
 ('a0a00000-0000-4000-8000-0000000002c1','a0a00000-0000-4000-8000-00000000000a','Grill','grill');
insert into public.products(id,tenant_id,category_id,name,slug,price_cents) values
 ('a0a00000-0000-4000-8000-0000000002a1','a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-0000000002c1','Köfte','koefte',1000),
 ('a0a00000-0000-4000-8000-0000000002b1','a0a00000-0000-4000-8000-00000000000b',null,'Köfte B','koefte-b',900),
 ('a0a00000-0000-4000-8000-0000000002e1','a0a00000-0000-4000-8000-00000000000c',null,'Köfte C','koefte-c',800);
insert into public.product_option_groups(id,tenant_id,name) values
 ('a0a00000-0000-4000-8000-0000000002d1','a0a00000-0000-4000-8000-00000000000a','Soßen');
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents) values
 ('a0a00000-0000-4000-8000-0000000002d2','a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-0000000002d1','Knoblauch',50);
-- Open every day from now-3h to now+3h local time, so the public order RPC accepts orders whenever the suite runs.
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'a0a00000-0000-4000-8000-00000000000a',d,false,
       ((now() at time zone 'Europe/Berlin')-interval '3 hours')::time,
       ((now() at time zone 'Europe/Berlin')+interval '3 hours')::time
from generate_series(1,7) d;
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values ('a0a00000-0000-4000-8000-00000000000a',true);
insert into public.tenant_delivery_zones(id,tenant_id,name) values
 ('a0a00000-0000-4000-8000-0000000002f1','a0a00000-0000-4000-8000-00000000000a','Innenstadt');
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values
 ('a0a00000-0000-4000-8000-0000000002f1','a0a00000-0000-4000-8000-00000000000a','10115');
insert into public.tenant_email_settings(tenant_id,primary_email) values
 ('a0a00000-0000-4000-8000-00000000000a','inhaber@restaurant-a.example.invalid');

-- Payee bindings: A and B each have their own connected Stripe account; A also PayPal.
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('a0a00000-0000-4000-8000-00000000000a','stripe','connected','acct_aa_a',now()),
 ('a0a00000-0000-4000-8000-00000000000a','paypal','connected','MERCHANT_AA_A',now()),
 ('a0a00000-0000-4000-8000-00000000000b','stripe','connected','acct_aa_b',now());

-- Customers and orders of A: cash pickup (new), cash delivery (ready), Stripe pickup (pending payment).
insert into public.customers(id,tenant_id,name,email) values
 ('a0a00000-0000-4000-8000-0000000003c1','a0a00000-0000-4000-8000-00000000000a','Kundin A','kundin@example.invalid');
insert into public.customer_addresses(tenant_id,customer_id,address_line1,postal_code,city) values
 ('a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-0000000003c1','Teststraße 1','10115','Berlin');
insert into public.orders(id,tenant_id,customer_id,customer_name,payment_method,order_type,status,subtotal_cents,total_cents,delivery_address) values
 ('a4a10000-0000-4000-8000-0000000004a1','a0a00000-0000-4000-8000-00000000000a','a0a00000-0000-4000-8000-0000000003c1','Kundin A','cash','pickup','new',1000,1000,null),
 ('a4a20000-0000-4000-8000-0000000004a2','a0a00000-0000-4000-8000-00000000000a',null,'Lieferkunde','cash','delivery','ready',1000,1000,
  '{"address_line1":"Teststraße 2","postal_code":"10115","city":"Berlin"}'),
 ('a4a30000-0000-4000-8000-0000000004a3','a0a00000-0000-4000-8000-00000000000a',null,'Online-Gast','stripe','pickup','new',1000,1000,null),
 ('a4c10000-0000-4000-8000-0000000004c1','a0a00000-0000-4000-8000-00000000000c',null,'Gast C','cash','pickup','new',800,800,null);
insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents) values
 ('a0a00000-0000-4000-8000-00000000000a','a4a10000-0000-4000-8000-0000000004a1','a0a00000-0000-4000-8000-0000000002a1','Köfte',1000,1,1000),
 ('a0a00000-0000-4000-8000-00000000000a','a4a20000-0000-4000-8000-0000000004a2','a0a00000-0000-4000-8000-0000000002a1','Köfte',1000,1,1000),
 ('a0a00000-0000-4000-8000-00000000000a','a4a30000-0000-4000-8000-0000000004a3','a0a00000-0000-4000-8000-0000000002a1','Köfte',1000,1,1000);
insert into public.payments(tenant_id,order_id,provider,amount_cents) values
 ('a0a00000-0000-4000-8000-00000000000a','a4a10000-0000-4000-8000-0000000004a1','cash',1000);

-- Open payment alerts (provider confirmed late) on A's Stripe order and C's order, for the alert decision cases.
update public.orders set payment_late_confirmed_at = now()
 where id in ('a4a30000-0000-4000-8000-0000000004a3','a4c10000-0000-4000-8000-0000000004c1');

-- C is suspended after its data exists.
update public.tenants set is_active = false where id = 'a0a00000-0000-4000-8000-00000000000c';

-- ---------------------------------------------------------------------------------------------
-- Harness: aa.try(actor, sql) runs one statement as a PostgREST caller and rolls it back.
-- Result: the statement's single value, or ERR:<sqlstate>. Actor 'anon' and 'service' map to those
-- roles; every other actor is an authenticated user from aa.actors.
-- ---------------------------------------------------------------------------------------------
create schema aa;
create table aa.actors(name text primary key, user_id uuid not null);
insert into aa.actors values
 ('owner_a','a0a00000-0000-4000-8000-000000000101'),('admin_a','a0a00000-0000-4000-8000-000000000102'),
 ('staff_a','a0a00000-0000-4000-8000-000000000103'),('kitchen_a','a0a00000-0000-4000-8000-000000000104'),
 ('driver_a','a0a00000-0000-4000-8000-000000000105'),('owner_b','a0a00000-0000-4000-8000-000000000111'),
 ('owner_c','a0a00000-0000-4000-8000-000000000121'),('staff_c','a0a00000-0000-4000-8000-000000000122'),
 ('outsider','a0a00000-0000-4000-8000-000000000131'),('new_hire','a0a00000-0000-4000-8000-000000000132');

-- Sets role and JWT claims for the rest of the current (sub)transaction. 'postgres' keeps the superuser.
create function aa.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := (select user_id from aa.actors where name = p_actor); v_role text; begin
  if p_actor = 'postgres' then return; end if;
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function aa.try(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform aa.become(p_actor);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    raise exception using errcode = 'AA000', message = coalesce(v, '<null>');
  exception when sqlstate 'AA000' then v := sqlerrm;
  end;
  return v;
end $$;

-- Runs p_sql as p_actor and keeps its effects (scenario steps); returns the value or ERR:<sqlstate>.
create function aa.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform aa.become(p_actor);
    execute p_sql into v;
  exception when others then v := 'ERR:' || sqlstate;
  end;
  reset role;
  return v;
end $$;

create table aa.cases(id text primary key, actor text not null, sql text not null, expect text not null, title text not null);
create function aa.add(p_id text, p_actor text, p_sql text, p_expect text, p_title text) returns void language sql as $$
  insert into aa.cases values (p_id, p_actor,
    replace(replace(replace(p_sql, '{A}', 'a0a00000-0000-4000-8000-00000000000a'), '{B}', 'a0a00000-0000-4000-8000-00000000000b'),
      '{C}', 'a0a00000-0000-4000-8000-00000000000c'), p_expect, p_title);
$$;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
