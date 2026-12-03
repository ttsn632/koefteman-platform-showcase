-- Promotions and coupons fixtures (202610231501, docs/AKTIONEN_COUPONS.md). Synthetic data only; run in a disposable,
-- networkless database after all migrations.
-- Tenant A (open all week, Stripe connected, delivery to 10115 for 2.50 and to 10119 for free):
--   Categories: Hauptgerichte with the subcategory Pide, Getränke, Menüs.
--   Products: Köfte 7.50 (7 %, Hauptgerichte), Pide 9.50 (7 %, Pide), Cola 2.50 (19 %, Getränke), Ayran 2.00 (7 %,
--   Getränke), Käse 1.00 (19 %, no category), Köfte Menü 11.50 (7 %, Menüs; slots Hauptgericht = Köfte, Getränk = Cola).
--   Option group Extras on the Köfte: Käse (the product, 19 %).
--   Stamp card Köfte-Karte: 2 Köfte earn a Cola.
--   Customers: U1 (two picked-up Köfte: an earlier order and the stamps for a Cola), U2 (no order; a cancelled guest
--   order with the same e-mail), U3 (no account order, but a picked-up guest order with the same e-mail in other case),
--   U4 (customer row 40 days old, no order). Members: owner, staff and kitchen of A; owner of B.
-- Tenant B: open, its own Getränke category and Cola.
-- Promotions are created by each check (and rolled back) through pt.promo / pt.code / pt.target.
\set ON_ERROR_STOP on
create schema pt;
grant usage on schema pt to anon, authenticated, service_role;
create function pt.t(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function pt.p(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8001-0000000000' || $1)::uuid $$;
create function pt.c(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8002-0000000000' || $1)::uuid $$;
create function pt.g(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8003-0000000000' || $1)::uuid $$;
create function pt.i(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8004-00000000' || $1)::uuid $$;
create function pt.u(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8005-0000000000' || $1)::uuid $$;
create function pt.cu(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8006-0000000000' || $1)::uuid $$;
create function pt.k(text) returns uuid language sql immutable as $$ select ('b2000000-0000-4000-8007-0000000000' || $1)::uuid $$;

insert into public.tenants(id,name,slug,is_active) values (pt.t('a'),'Promo A','promo-a',true),(pt.t('b'),'Promo B','promo-b',true);
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d, unnest(array[pt.t('a'),pt.t('b')]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 (pt.t('a'),'stripe','connected','acct_promo_a',now());
insert into public.tenant_delivery_settings(tenant_id,is_enabled) values (pt.t('a'),true);
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active,sort_order) values
 ('b2000000-0000-4000-8008-000000000001',pt.t('a'),'Mitte',250,0,true,1),('b2000000-0000-4000-8008-000000000002',pt.t('a'),'Nah',0,0,true,2);
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values
 ('b2000000-0000-4000-8008-000000000001',pt.t('a'),'10115'),('b2000000-0000-4000-8008-000000000002',pt.t('a'),'10119');

insert into public.categories(id,tenant_id,name,slug,parent_id) values
 (pt.c('01'),pt.t('a'),'Hauptgerichte','hauptgerichte',null),(pt.c('03'),pt.t('a'),'Getränke','getraenke',null),
 (pt.c('04'),pt.t('a'),'Menüs','menues',null),(pt.c('51'),pt.t('b'),'Getränke B','getraenke-b',null);
insert into public.categories(id,tenant_id,name,slug,parent_id) values (pt.c('02'),pt.t('a'),'Pide','pide',pt.c('01'));
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order) values
 (pt.p('01'),pt.t('a'),pt.c('01'),'Köfte','koefte',750,null,7,true,false,1),
 (pt.p('02'),pt.t('a'),pt.c('02'),'Pide','pide',900,950,7,true,false,2),
 (pt.p('03'),pt.t('a'),pt.c('03'),'Cola','cola',250,null,19,true,false,3),
 (pt.p('04'),pt.t('a'),pt.c('03'),'Ayran','ayran',200,null,7,true,false,4),
 (pt.p('05'),pt.t('a'),null,'Käse','kaese',100,null,19,true,false,5),
 (pt.p('20'),pt.t('a'),pt.c('04'),'Köfte Menü','koefte-menue',1150,null,7,true,false,20),
 (pt.p('51'),pt.t('b'),pt.c('51'),'B Cola','b-cola',250,null,19,true,false,1);
insert into public.product_bundles(tenant_id,product_id) values (pt.t('a'),pt.p('20'));
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,is_active,charge_additional_from_product,sort_order) values
 (pt.g('01'),pt.t('a'),'Extras','options',0,2,false,0,true,true,1),
 (pt.g('11'),pt.t('a'),'Hauptgericht','bundle_slot',1,1,true,0,true,true,11),
 (pt.g('12'),pt.t('a'),'Getränk','bundle_slot',1,1,true,0,true,true,12);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (pt.i('0101'),pt.t('a'),pt.g('01'),'Käse',0,pt.p('05'),null,1,1),
 (pt.i('1101'),pt.t('a'),pt.g('11'),'Köfte',0,pt.p('01'),null,1,1),
 (pt.i('1201'),pt.t('a'),pt.g('12'),'Cola',0,pt.p('03'),null,1,1);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 (pt.t('a'),pt.p('01'),pt.g('01'),1),(pt.t('a'),pt.p('20'),pt.g('11'),1),(pt.t('a'),pt.p('20'),pt.g('12'),2);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products
 where id::text like 'b2000000-%' and id <> pt.p('20');

insert into auth.users(id,email,created_at) values
 (pt.u('01'),'u1@example.invalid',now()),(pt.u('02'),'u2@example.invalid',now()),(pt.u('03'),'u3@example.invalid',now()),
 (pt.u('04'),'u4@example.invalid',now()),(pt.u('91'),'owner-a@example.invalid',now()),(pt.u('92'),'staff-a@example.invalid',now()),
 (pt.u('93'),'kitchen-a@example.invalid',now()),(pt.u('94'),'owner-b@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 (pt.t('a'),pt.u('91'),'owner'),(pt.t('a'),pt.u('92'),'staff'),(pt.t('a'),pt.u('93'),'kitchen'),(pt.t('b'),pt.u('94'),'owner');
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone,created_at) values
 (pt.cu('01'),pt.t('a'),pt.u('01'),'Kunde Eins','u1@example.invalid','0151 1000001',now()),
 (pt.cu('02'),pt.t('a'),pt.u('02'),'Kunde Zwei','u2@example.invalid','0151 1000002',now()),
 (pt.cu('03'),pt.t('a'),pt.u('03'),'Kunde Drei','u3@example.invalid','0151 1000003',now()),
 (pt.cu('04'),pt.t('a'),pt.u('04'),'Kunde Vier','u4@example.invalid','0151 1000004',now() - interval '40 days');
insert into public.loyalty_stamp_cards(id,tenant_id,name,stamps_required,reward_product_id,is_active,created_at) values
 (pt.k('01'),pt.t('a'),'Köfte-Karte',2,pt.p('03'),true,now() - interval '1 day');
insert into public.loyalty_stamp_card_products(tenant_id,card_id,product_id) values (pt.t('a'),pt.k('01'),pt.p('01'));
-- U1: two Köfte, picked up. A cancelled guest order with U2's e-mail. A picked-up guest order with U3's e-mail.
insert into public.orders(id,tenant_id,customer_id,customer_name,customer_email,customer_phone,order_type,status,payment_method,payment_status,
  subtotal_cents,delivery_fee_cents,discount_cents,total_cents) values
 ('b2000000-0000-4000-8009-000000000001',pt.t('a'),pt.cu('01'),'Kunde Eins','u1@example.invalid','0151 1000001','pickup','picked_up','cash','paid',1500,0,0,1500),
 ('b2000000-0000-4000-8009-000000000002',pt.t('a'),null,'Gast','u2@example.invalid','0151 9999992','pickup','cancelled','cash','pending',750,0,0,750),
 ('b2000000-0000-4000-8009-000000000003',pt.t('a'),null,'Gast','U3@Example.INVALID ','0151 9999993','pickup','picked_up','cash','paid',750,0,0,750);
insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate) values
 (pt.t('a'),'b2000000-0000-4000-8009-000000000001',pt.p('01'),'Köfte',750,2,'[]',1500,7),
 (pt.t('a'),'b2000000-0000-4000-8009-000000000002',pt.p('01'),'Köfte',750,1,'[]',750,7),
 (pt.t('a'),'b2000000-0000-4000-8009-000000000003',pt.p('01'),'Köfte',750,1,'[]',750,7);

-- ---------------------------------------------------------------------------------------------
-- Harness
-- pt.as_user(uid) / pt.as_user(null): the next calls run for that shop account or as a guest (auth.uid()).
-- pt.l(product, options, quantity, extra): a cart line; pt.menu(): the Köfte Menü with Köfte and Cola.
-- pt.quote(tenant, context, items): quote_cart_v1. pt.place(...): create_public_order_secure_v2 like the shop, returns
-- its answer; pt.try_place(...) returns 'OK:<total>' or 'ERR:<hint or sqlstate>'. Without a payment method an account
-- pays cash and a guest pays with Stripe (guests cannot pay cash, 202611091001; tenant A has Stripe connected).
-- pt.promo(tenant, label, trigger, type, value, extra): a promotion (value: percent, cents or null); pt.code(...),
-- pt.target(...): its codes and filters.
-- ---------------------------------------------------------------------------------------------
create function pt.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, false);
end $$;
create function pt.l(p_product text, p_options text[] default '{}', p_quantity integer default 1, p_extra jsonb default '{}') returns jsonb
language sql immutable as $$
 select jsonb_build_object('product_id', pt.p(p_product), 'quantity', p_quantity,
   'option_ids', (select coalesce(jsonb_agg(pt.i(o)), '[]'::jsonb) from unnest(p_options) o)) || p_extra $$;
create function pt.menu(p_quantity integer default 1) returns jsonb language sql immutable as $$
 select pt.l('20', array['1101','1201'], p_quantity, jsonb_build_object('component_options', '[[],[]]'::jsonb)) $$;
create function pt.quote(p_tenant uuid, p_context jsonb, p_items jsonb) returns jsonb language sql as $$
 select public.quote_cart_v1(p_tenant, p_context, p_items) $$;
create function pt.place(p_tenant uuid, p_items jsonb, p_context jsonb default '{}', p_email text default 'gast@example.invalid',
  p_phone text default '0151 5550000', p_method text default null, p_type text default 'pickup') returns jsonb language sql as $$
 select public.create_public_order_secure_v2(p_tenant, jsonb_build_object('name','Promo Kunde','email',p_email,'phone',p_phone),
  p_type, coalesce(p_method, case when auth.uid() is null then 'stripe' else 'cash' end)::public.payment_method, null,
  case when p_type = 'delivery' then jsonb_build_object('address_line1','Straße 1','postal_code',coalesce(p_context ->> 'postalCode','10115'),'city','Berlin') end,
  p_items, p_context - 'postalCode' - 'orderType') $$;
create function pt.try_place(p_tenant uuid, p_items jsonb, p_context jsonb default '{}', p_email text default 'gast@example.invalid',
  p_phone text default '0151 5550000', p_method text default null, p_type text default 'pickup') returns text language plpgsql as $$
declare v jsonb; v_hint text; v_state text; begin
 v := pt.place(p_tenant, p_items, p_context, p_email, p_phone, p_method, p_type);
 if v ? 'orderId' then return 'OK:' || (v ->> 'totalCents'); end if;
 return 'ERR:' || coalesce(v ->> 'hint', v ->> 'code');
exception when others then
 get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate;
 return 'ERR:' || coalesce(nullif(v_hint, ''), v_state);
end $$;
create function pt.promo(p_tenant uuid, p_label text, p_trigger text, p_type text, p_value numeric default null, p_extra jsonb default '{}')
returns uuid language plpgsql as $$ declare v_id uuid := gen_random_uuid(); begin
 insert into public.promotions select * from jsonb_populate_record(null::public.promotions, jsonb_build_object(
   'id', v_id, 'tenant_id', p_tenant, 'name', p_label, 'public_label', p_label, 'trigger', p_trigger, 'type', p_type,
   'percent', case when p_type = 'percent_off' then p_value end, 'amount_cents', case when p_type = 'amount_off' then p_value end,
   'min_order_cents', 0, 'order_types', '{pickup,delivery}'::text[], 'audience', 'all', 'bundle_rule', 'exclude', 'is_combinable', false, 'repeatable', false,
   'is_active', true, 'priority', 0, 'requires_account', false, 'created_at', clock_timestamp(), 'updated_at', now()) || p_extra);
 return v_id;
end $$;
create function pt.code(p_promotion uuid, p_code text, p_max_uses integer default null) returns uuid language sql as $$
 insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses)
 select tenant_id, id, p_code, p_max_uses from public.promotions where id = p_promotion returning id $$;
create function pt.target(p_promotion uuid, p_product text default null, p_category text default null, p_exclude boolean default false) returns void
language sql as $$
 insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id, exclude)
 select tenant_id, id, pt.p(p_product), pt.c(p_category), p_exclude from public.promotions where id = p_promotion $$;
-- The cart most checks use: two Köfte and a Cola (17.50 €: 15.00 at 7 %, 2.50 at 19 %).
create function pt.cart() returns jsonb language sql immutable as $$ select jsonb_build_array(pt.l('01', '{}', 2), pt.l('03')) $$;
-- What a quote took off per line, in line order.
create function pt.line_discounts(p_quote jsonb) returns integer[] language sql immutable as $$
 select array_agg((l ->> 'discountCents')::integer order by n) from jsonb_array_elements(p_quote -> 'lines') with ordinality x(l, n) $$;
-- The reason a promotion (by label) was not applied, or null.
create function pt.reason(p_quote jsonb, p_label text) returns text language sql immutable as $$
 select n ->> 'reason' from jsonb_array_elements(p_quote -> 'notApplied') n where n ->> 'label' = p_label limit 1 $$;
-- The labels of the applied discounts, in pipeline order.
create function pt.applied(p_quote jsonb) returns text[] language sql immutable as $$
 select coalesce(array_agg(d ->> 'label' order by n), '{}') from jsonb_array_elements(p_quote -> 'discounts') with ordinality x(d, n) $$;
grant execute on all functions in schema pt to anon, authenticated, service_role;
