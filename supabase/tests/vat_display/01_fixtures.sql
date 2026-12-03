-- VAT display fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A is open all week, has Stripe connected and delivers to 10115 for 2.50 €. It sells Köfte (7.50 €, 7 %),
-- Cola (2.50 €, 19 %) and Cheddar (1.00 €, 19 %); the Köfte's extras are Cheddar (an option linked to the Cheddar
-- product) and "Extra scharf" (+0.50 €, no product of its own). Everything is declared. A has an owner, a kitchen
-- and a driver account; tenant B has an owner; a shop customer account has no tenant role. Ids: tenants a1800000-…-00000000000{a,b}.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug) values
 ('a1800000-0000-4000-8000-00000000000a','VAT Test A','vat-test-a'),
 ('a1800000-0000-4000-8000-00000000000b','VAT Test B','vat-test-b');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('a1800000-0000-4000-8000-00000000000a','stripe','connected','acct_vat_a',now());
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'a1800000-0000-4000-8000-00000000000a',d,false,time '00:00',time '23:59:59' from generate_series(1,7) d
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values ('a1800000-0000-4000-8000-00000000000a',true)
on conflict (tenant_id) do update set is_enabled=true;
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active) values
 ('a1800000-0000-4000-8003-000000000001','a1800000-0000-4000-8000-00000000000a','Mitte',250,0,true);
insert into public.tenant_delivery_zone_postal_codes(tenant_id,zone_id,postal_code) values
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8003-000000000001','10115');
insert into public.products(id,tenant_id,name,slug,price_cents,tax_rate,is_available) values
 ('a1800000-0000-4000-8001-000000000001','a1800000-0000-4000-8000-00000000000a','Köfte im Brot','koefte-im-brot',750,7,true),
 ('a1800000-0000-4000-8001-000000000002','a1800000-0000-4000-8000-00000000000a','Cola','cola',250,19,true),
 ('a1800000-0000-4000-8001-000000000003','a1800000-0000-4000-8000-00000000000a','Cheddar','cheddar',100,19,true);
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required) values
 ('a1800000-0000-4000-8002-000000000001','a1800000-0000-4000-8000-00000000000a','Extras',0,3,false);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,is_active) values
 ('a1800000-0000-4000-8002-000000000011','a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8002-000000000001','Cheddar',0,'a1800000-0000-4000-8001-000000000003',true),
 ('a1800000-0000-4000-8002-000000000012','a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8002-000000000001','Extra scharf',50,null,true);
insert into public.product_option_group_products(tenant_id,product_id,group_id) values
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8001-000000000001','a1800000-0000-4000-8002-000000000001');
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where id::text like 'a1800000-0000-4000-8001-%';
insert into public.food_declarations(tenant_id,option_item_id) values
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8002-000000000011'),
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8002-000000000012');
insert into auth.users(id,email,created_at) values
 ('a1800000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('a1800000-0000-4000-8000-000000000103','kitchen-a@example.invalid',now()),
 ('a1800000-0000-4000-8000-000000000104','driver-a@example.invalid',now()),
 ('a1800000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('a1800000-0000-4000-8000-000000000121','kunde@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8000-000000000101','owner'),
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8000-000000000103','kitchen'),
 ('a1800000-0000-4000-8000-00000000000a','a1800000-0000-4000-8000-000000000104','driver'),
 ('a1800000-0000-4000-8000-00000000000b','a1800000-0000-4000-8000-000000000111','owner');

-- ---------------------------------------------------------------------------------------------
-- Harness: vt.as_user(uid) makes the next statements run as that user (after `set role authenticated`), vt.as_anon()
-- as a guest. vt.order(...) places an order like the shop and returns the RPC's answer.
-- ---------------------------------------------------------------------------------------------
create schema vt;
grant usage on schema vt to anon, authenticated;
create function vt.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, false);
end $$;
create function vt.as_anon() returns void language sql as $$ select vt.as_user(null) $$;
-- Two Köfte with Cheddar and Extra scharf, one Cola.
create function vt.items() returns jsonb language sql as $$
 select jsonb_build_array(
  jsonb_build_object('product_id','a1800000-0000-4000-8001-000000000001','quantity',2,
   'option_ids',jsonb_build_array('a1800000-0000-4000-8002-000000000011','a1800000-0000-4000-8002-000000000012')),
  jsonb_build_object('product_id','a1800000-0000-4000-8001-000000000002','quantity',1)) $$;
create function vt.order(p_method text default 'cash', p_type text default 'pickup') returns jsonb
language sql as $$
 select public.create_public_order_secure_v1('a1800000-0000-4000-8000-00000000000a',
  jsonb_build_object('name','MwSt Kunde','email','kunde@example.invalid','phone','0'), p_type, p_method::public.payment_method, null,
  case when p_type = 'delivery' then jsonb_build_object('address_line1','Straße 1','postal_code','10115','city','Berlin') end,
  vt.items()) $$;
grant execute on all functions in schema vt to anon, authenticated;
create table vt.ids(name text primary key, id uuid not null, token text);
grant select, insert on vt.ids to anon, authenticated;
