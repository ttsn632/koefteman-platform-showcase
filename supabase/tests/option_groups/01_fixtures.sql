-- Option groups fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A is open all week and sells Köfte im Brot (7.50 €, 7 %) and Köfte Teller (11.50 €); sauces Ketchup (0.50 €),
-- Trüffel-Mayo (2.00 €), Knoblauch (0.50 €) in category Saucen; Extra Fleisch (3.00 €, 7 %) and Käse (1.00 €, 19 %)
-- in Extras; Cola (2.50 €, 19 %) and Ayran (2.00 €, 7 %) in Getränke. The Köfte has the group "Saucen" (1 inklusive,
-- max. 2, further sauces at the product price) as it was saved before this migration, and "Extras" (max. 3) with
-- Extra Fleisch, Käse and "Extra scharf" (+0.50 €, no product). Everything is declared. A has an owner, an admin,
-- staff and a kitchen account; tenant B has an owner, a category and a product. Ids: tenants c0a10000-…-00000000000{a,b}.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug) values
 ('c0a10000-0000-4000-8000-00000000000a','Options Test A','options-test-a'),
 ('c0a10000-0000-4000-8000-00000000000b','Options Test B','options-test-b');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'c0a10000-0000-4000-8000-00000000000a',d,false,time '00:00',time '23:59:59' from generate_series(1,7) d
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.categories(id,tenant_id,name,slug,sort_order) values
 ('c0a10000-0000-4000-8004-000000000001','c0a10000-0000-4000-8000-00000000000a','Köfte','koefte',1),
 ('c0a10000-0000-4000-8004-000000000002','c0a10000-0000-4000-8000-00000000000a','Getränke','getraenke',2),
 ('c0a10000-0000-4000-8004-000000000003','c0a10000-0000-4000-8000-00000000000a','Saucen','saucen',3),
 ('c0a10000-0000-4000-8004-000000000004','c0a10000-0000-4000-8000-00000000000a','Extras','extras',4),
 ('c0a10000-0000-4000-8004-000000000009','c0a10000-0000-4000-8000-00000000000b','Getränke B','getraenke-b',1);
insert into public.products(id,tenant_id,category_id,name,slug,description,price_cents,tax_rate,is_available,sort_order,image_url) values
 ('c0a10000-0000-4000-8001-000000000001','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000001','Köfte im Brot','koefte-brot',null,750,7,true,1,null),
 ('c0a10000-0000-4000-8001-000000000002','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000001','Köfte Teller','koefte-teller',null,1150,7,true,2,null),
 ('c0a10000-0000-4000-8001-000000000011','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000002','Cola','cola','0,33 l',250,19,true,1,'/img/cola.png'),
 ('c0a10000-0000-4000-8001-000000000012','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000002','Ayran','ayran','hausgemacht',200,7,true,2,null),
 ('c0a10000-0000-4000-8001-000000000021','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000003','Ketchup','ketchup','Tomate',50,7,true,1,null),
 ('c0a10000-0000-4000-8001-000000000022','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000003','Trüffel-Mayo','trueffel-mayo',null,200,7,true,2,null),
 ('c0a10000-0000-4000-8001-000000000023','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000003','Knoblauch','knoblauch',null,50,7,true,3,null),
 ('c0a10000-0000-4000-8001-000000000031','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000004','Extra Fleisch','extra-fleisch',null,300,7,true,1,null),
 ('c0a10000-0000-4000-8001-000000000032','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000004','Käse','kaese',null,100,19,true,2,null),
 ('c0a10000-0000-4000-8001-000000000091','c0a10000-0000-4000-8000-00000000000b','c0a10000-0000-4000-8004-000000000009','Wasser B','wasser-b',null,150,19,true,1,null);
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required,free_selection_count,charge_additional_from_product,sort_order) values
 ('c0a10000-0000-4000-8002-000000000001','c0a10000-0000-4000-8000-00000000000a','Saucen',0,2,false,1,true,1),
 ('c0a10000-0000-4000-8002-000000000002','c0a10000-0000-4000-8000-00000000000a','Extras',0,3,false,0,true,2),
 ('c0a10000-0000-4000-8002-000000000009','c0a10000-0000-4000-8000-00000000000b','Extras B',0,1,false,0,true,1);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,sort_order) values
 ('c0a10000-0000-4000-8002-000000000011','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000001','Ketchup',0,'c0a10000-0000-4000-8001-000000000021',1),
 ('c0a10000-0000-4000-8002-000000000012','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000001','Trüffel-Mayo',0,'c0a10000-0000-4000-8001-000000000022',2),
 ('c0a10000-0000-4000-8002-000000000013','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000001','Knoblauch',0,'c0a10000-0000-4000-8001-000000000023',3),
 ('c0a10000-0000-4000-8002-000000000021','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000002','Extra Fleisch',0,'c0a10000-0000-4000-8001-000000000031',1),
 ('c0a10000-0000-4000-8002-000000000022','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000002','Käse',0,'c0a10000-0000-4000-8001-000000000032',2),
 ('c0a10000-0000-4000-8002-000000000023','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000002','Extra scharf',50,null,3),
 ('c0a10000-0000-4000-8002-000000000091','c0a10000-0000-4000-8000-00000000000b','c0a10000-0000-4000-8002-000000000009','Wasser B',0,'c0a10000-0000-4000-8001-000000000091',1);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001','c0a10000-0000-4000-8002-000000000001',1),
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001','c0a10000-0000-4000-8002-000000000002',2);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products where id::text like 'c0a10000-%';
insert into public.food_declarations(tenant_id,option_item_id) values
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8002-000000000023');
insert into auth.users(id,email,created_at) values
 ('c0a10000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('c0a10000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('c0a10000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('c0a10000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('c0a10000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('c0a10000-0000-4000-8000-000000000121','kunde-a@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8000-000000000101','owner'),
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8000-000000000102','admin'),
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8000-000000000103','staff'),
 ('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8000-000000000104','kitchen'),
 ('c0a10000-0000-4000-8000-00000000000b','c0a10000-0000-4000-8000-000000000111','owner');

-- ---------------------------------------------------------------------------------------------
-- Harness: og.as_user(uid) makes the next statements run as that user (after `set role authenticated`), og.as_anon()
-- as a guest. og.order(option_ids) places a cash pickup of one Köfte im Brot like the shop and returns the RPC's
-- answer; it is placed by the shop customer …0121 (no membership; guests may not pay cash since 202611091001), the
-- caller's session is restored afterwards. og.try_order(option_ids) returns the error message instead of raising. og.save(payload, user) saves
-- a group as that user and returns the answer or the error ("ERR <sqlstate> <message>").
-- ---------------------------------------------------------------------------------------------
create schema og;
grant usage on schema og to anon, authenticated;
create function og.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, false);
end $$;
create function og.as_anon() returns void language sql as $$ select og.as_user(null) $$;
create function og.order(p_option_ids jsonb, p_product uuid default 'c0a10000-0000-4000-8001-000000000001',
  p_tenant uuid default 'c0a10000-0000-4000-8000-00000000000a') returns jsonb language plpgsql as $$
declare
 v_sub text := current_setting('request.jwt.claim.sub', true); v_claims text := current_setting('request.jwt.claims', true); r jsonb;
begin
 perform og.as_user('c0a10000-0000-4000-8000-000000000121');
 r := public.create_public_order_secure_v1(p_tenant,
  jsonb_build_object('name','Options Kunde','email','kunde-a@example.invalid','phone','0'), 'pickup', 'cash'::public.payment_method, null, null,
  jsonb_build_array(jsonb_build_object('product_id', p_product, 'quantity', 1, 'option_ids', p_option_ids)));
 perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), false);
 perform set_config('request.jwt.claims', coalesce(v_claims, ''), false);
 return r;
end $$;
create function og.try_order(p_option_ids jsonb) returns text language plpgsql as $$
begin
 return og.order(p_option_ids)::text;
exception when others then
 return 'ERR ' || sqlerrm;
end $$;
create function og.save(p_group jsonb, p_user uuid, p_tenant uuid default 'c0a10000-0000-4000-8000-00000000000a') returns text
language plpgsql as $$
begin
 perform og.as_user(p_user);
 return public.save_option_group_v1(p_tenant, p_group, 'admin_ui')::text;
exception when others then
 return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;
-- A complete payload (keys can be overridden with ||).
create function og.group_payload(p_name text, p_items jsonb, p_products jsonb default null) returns jsonb language sql as $$
 select jsonb_build_object('id', null, 'name', p_name, 'description', null, 'isRequired', false, 'minSelections', 0, 'maxSelections', 3,
  'freeSelectionCount', 0, 'chargeAdditional', true, 'showImages', false, 'showDescriptions', false, 'isActive', true,
  'sourceCategoryId', null, 'items', p_items) || case when p_products is null then '{}'::jsonb else jsonb_build_object('productIds', p_products) end $$;
create function og.item(p_product uuid, p_max integer default 1, p_override integer default null, p_default boolean default false) returns jsonb
language sql as $$ select jsonb_build_object('productId', p_product, 'priceOverrideCents', p_override, 'maxQuantity', p_max,
 'defaultSelected', p_default, 'isActive', true) $$;
grant execute on all functions in schema og to anon, authenticated;
create table og.ids(name text primary key, id uuid not null);
grant select, insert, update on og.ids to anon, authenticated;
