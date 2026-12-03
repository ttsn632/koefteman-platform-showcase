-- Loyalty stamp card fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A and B are open all week, deliver to 10115 and have Stripe connected. A sells Köfte (with a paid Käse
-- extra), Cola and Pide, all declared; B sells Pide. A has an owner, an admin and a kitchen account, B an owner.
-- Customers C1, C2 and C3 are shop accounts (auth users without membership). Ids: tenants a1700000-…-00000000000{a,b}.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug) values
 ('a1700000-0000-4000-8000-00000000000a','Loyalty Test A','loyalty-test-a'),
 ('a1700000-0000-4000-8000-00000000000b','Loyalty Test B','loyalty-test-b');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('a1700000-0000-4000-8000-00000000000a','stripe','connected','acct_loyalty_a',now()),
 ('a1700000-0000-4000-8000-00000000000b','stripe','connected','acct_loyalty_b',now());
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d,
 unnest(array['a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8000-00000000000b']::uuid[]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values ('a1700000-0000-4000-8000-00000000000a',true)
on conflict (tenant_id) do update set is_enabled=true;
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active) values
 ('a1700000-0000-4000-8003-000000000001','a1700000-0000-4000-8000-00000000000a','Mitte',0,0,true);
insert into public.tenant_delivery_zone_postal_codes(tenant_id,zone_id,postal_code) values
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8003-000000000001','10115');
insert into public.products(id,tenant_id,name,slug,price_cents,is_available) values
 ('a1700000-0000-4000-8001-000000000001','a1700000-0000-4000-8000-00000000000a','Köfte im Brot','koefte-im-brot',750,true),
 ('a1700000-0000-4000-8001-000000000002','a1700000-0000-4000-8000-00000000000a','Cola','cola',250,true),
 ('a1700000-0000-4000-8001-000000000003','a1700000-0000-4000-8000-00000000000a','Pide','pide',900,true),
 ('a1700000-0000-4000-8001-000000000011','a1700000-0000-4000-8000-00000000000b','Pide B','pide-b',900,true);
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required) values
 ('a1700000-0000-4000-8002-000000000001','a1700000-0000-4000-8000-00000000000a','Extras',0,2,false);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,is_active) values
 ('a1700000-0000-4000-8002-000000000011','a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8002-000000000001','Käse',100,true);
insert into public.product_option_group_products(tenant_id,product_id,group_id) values
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8001-000000000001','a1700000-0000-4000-8002-000000000001');
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where id::text like 'a1700000-0000-4000-8001-%';
insert into public.food_declarations(tenant_id,option_item_id) values
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8002-000000000011');
insert into auth.users(id,email,created_at) values
 ('a1700000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000103','kitchen-a@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000201','c1@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000202','c2@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000203','c3@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8000-000000000101','owner'),
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8000-000000000102','admin'),
 ('a1700000-0000-4000-8000-00000000000a','a1700000-0000-4000-8000-000000000103','kitchen'),
 ('a1700000-0000-4000-8000-00000000000b','a1700000-0000-4000-8000-000000000111','owner');

-- ---------------------------------------------------------------------------------------------
-- Harness
-- lt.as_user(uid) makes the next statements run as that user (after `set role authenticated`); lt.as_anon() as a
-- guest. lt.order(...) places an order like the shop and returns the order id; lt.try_order(...) returns
-- 'OK' or 'ERR:<hint or sqlstate>' instead of raising. lt.complete(order) marks an order done like the restaurant.
-- ---------------------------------------------------------------------------------------------
create schema lt;
grant usage on schema lt to anon, authenticated, service_role;
create function lt.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, false);
end $$;
create function lt.as_anon() returns void language sql as $$ select lt.as_user(null) $$;
create function lt.line(p_product uuid, p_quantity integer default 1, p_card uuid default null, p_options uuid[] default '{}') returns jsonb
language sql as $$
 select jsonb_build_object('product_id', p_product, 'quantity', p_quantity, 'option_ids', to_jsonb(p_options))
  || case when p_card is null then '{}'::jsonb else jsonb_build_object('stamp_card_id', p_card) end $$;
create function lt.order(p_tenant uuid, p_items jsonb, p_method text default 'cash', p_type text default 'pickup') returns uuid
language sql as $$
 select (public.create_public_order_secure_v1(p_tenant, jsonb_build_object('name','Loyalty Kunde','email','kunde@example.invalid','phone','0'),
  p_type, p_method::public.payment_method, null,
  case when p_type = 'delivery' then jsonb_build_object('address_line1','Straße 1','postal_code','10115','city','Berlin') end,
  p_items) ->> 'orderId')::uuid $$;
create function lt.try_order(p_tenant uuid, p_items jsonb, p_method text default 'cash', p_type text default 'pickup') returns text
language plpgsql as $$ declare v_hint text; v_state text; begin
 perform lt.order(p_tenant, p_items, p_method, p_type);
 return 'OK';
exception when others then
 get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate;
 return 'ERR:' || coalesce(nullif(v_hint, ''), v_state);
end $$;
-- The signed-in caller's stamps on a card, as the shop reads them.
create function lt.stamps(p_tenant uuid, p_card uuid) returns integer language sql as $$
 select (c ->> 'stamps')::integer from jsonb_array_elements(public.get_loyalty_status_v1(p_tenant) -> 'cards') c where c ->> 'id' = p_card::text $$;
grant execute on all functions in schema lt to anon, authenticated, service_role;
-- Runs as the database owner, like the restaurant moving the order through its states.
-- A Stripe/PayPal order reaches the kitchen only once paid (202611111001): its open payment is confirmed first, as the
-- provider path does.
create function lt.complete(p_order uuid, p_status text default null) returns void language sql as $$
 update public.orders set payment_status = 'paid' where id = p_order and payment_method in ('stripe', 'paypal') and payment_status = 'pending';
 update public.orders set status = coalesce(p_status, case when order_type = 'pickup' then 'picked_up' else 'delivered' end)::public.order_status,
  updated_at = now() where id = p_order $$;

-- ---------------------------------------------------------------------------------------------
-- Stamp card 2.0 (202610300401): tenant C (Europe/Berlin), open all week, delivers to 10115, Stripe connected. Categories
-- Getränke with the subcategories Heißgetränke and Alkohol, and Speisen. Products: Latte (Heißgetränke, 3,50 €, food cost
-- 0,60 € + packaging 0,15 €), Ayran (Getränke, 2,00 €), Bier (Alkohol, 4,00 €), Köfte C (Speisen, 8,00 €) and Pide C
-- (no category, 9,00 €), all declared. C has an owner; customers C11 to C17 are shop accounts.
-- ---------------------------------------------------------------------------------------------
insert into public.tenants(id,name,slug,timezone) values ('a1700000-0000-4000-8000-00000000000c','Loyalty Test C','loyalty-test-c','Europe/Berlin');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('a1700000-0000-4000-8000-00000000000c','stripe','connected','acct_loyalty_c',now());
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'a1700000-0000-4000-8000-00000000000c',d,false,time '00:00',time '23:59:59' from generate_series(1,7) d
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values ('a1700000-0000-4000-8000-00000000000c',true)
on conflict (tenant_id) do update set is_enabled=true;
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active) values
 ('a1700000-0000-4000-8003-000000000021','a1700000-0000-4000-8000-00000000000c','Mitte C',0,0,true);
insert into public.tenant_delivery_zone_postal_codes(tenant_id,zone_id,postal_code) values
 ('a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8003-000000000021','10115');
insert into public.categories(id,tenant_id,name,slug,parent_id) values
 ('a1700000-0000-4000-8004-000000000001','a1700000-0000-4000-8000-00000000000c','Getränke','getraenke',null),
 ('a1700000-0000-4000-8004-000000000002','a1700000-0000-4000-8000-00000000000c','Heißgetränke','heissgetraenke','a1700000-0000-4000-8004-000000000001'),
 ('a1700000-0000-4000-8004-000000000003','a1700000-0000-4000-8000-00000000000c','Alkohol','alkohol','a1700000-0000-4000-8004-000000000001'),
 ('a1700000-0000-4000-8004-000000000004','a1700000-0000-4000-8000-00000000000c','Speisen','speisen',null);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,is_available,food_cost_net_cents,packaging_cost_net_cents) values
 ('a1700000-0000-4000-8001-000000000021','a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8004-000000000002','Latte','latte',350,true,60,15),
 ('a1700000-0000-4000-8001-000000000022','a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8004-000000000001','Ayran','ayran',200,true,null,null),
 ('a1700000-0000-4000-8001-000000000023','a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8004-000000000003','Bier','bier',400,true,null,null),
 ('a1700000-0000-4000-8001-000000000024','a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8004-000000000004','Köfte C','koefte-c',800,true,null,null),
 ('a1700000-0000-4000-8001-000000000025','a1700000-0000-4000-8000-00000000000c',null,'Pide C','pide-c',900,true,null,null);
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where id::text like 'a1700000-0000-4000-8001-00000000002%';
insert into auth.users(id,email,created_at) values
 ('a1700000-0000-4000-8000-000000000121','owner-c@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000211','c11@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000212','c12@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000213','c13@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000214','c14@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000215','c15@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000216','c16@example.invalid',now()),
 ('a1700000-0000-4000-8000-000000000217','c17@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a1700000-0000-4000-8000-00000000000c','a1700000-0000-4000-8000-000000000121','owner');
-- Runs as the database owner: the order was placed at this local time of tenant C (Europe/Berlin).
create function lt.at(p_order uuid, p_local text) returns void language sql as $$
 update public.orders set created_at = p_local::timestamp at time zone 'Europe/Berlin' where id = p_order $$;
