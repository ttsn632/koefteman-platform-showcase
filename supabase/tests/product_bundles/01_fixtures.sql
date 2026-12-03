-- Menu fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A is open all week. The "Köfte Menü" of the spec (11.50 €, 7 %) has four slots:
--   Hauptgericht (required, 1 of Köfte Classic 7.50, Chili 8.00, Mediterran 8.50 - Mediterran has no allergen
--   declaration), Beilage (required, 1 of Pommes 3.50, Reis 3.00, Salat 4.00 at +1 €), Getränk (required, 1 of the
--   category Getränke: Cola, Fanta, Sprite 2.50 at 19 %, Ayran 2.00 at 7 %, Wasser 2.00 at 19 %), Extras (0 to 3 of Käse
--   1.00 at 19 % for +1 €, Extra Fleisch 3.00 for +3 € up to three times, "Serviette" without a product and the "Mini Menü",
--   neither of which may be offered in a slot). The Köfte Classic has its own groups: "Saucen" (required, 1 inklusive,
--   max. 2: Knoblauch, Ketchup 0.50) and "Extras Köfte" (Käse, Extra Fleisch up to twice, "Extra scharf" +0.50 without a
--   product). Misplaced on purpose: an options group "Getränk dazu" on the menu and a slot group on the Köfte Classic.
-- Tenant B has its own menu with a slot. Members of A: owner, staff, kitchen; customer C is a shop account, and so is
-- customer G (…0202), who places the orders the checks make from a guest session (guests may not pay cash).
-- Ids: tenants b0a20000-…-00000000000{a,b}; products …-8001-…; groups …-8002-…; options …-8003-….
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug) values
 ('b0a20000-0000-4000-8000-00000000000a','Menu Test A','menu-test-a'),
 ('b0a20000-0000-4000-8000-00000000000b','Menu Test B','menu-test-b');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d,
 unnest(array['b0a20000-0000-4000-8000-00000000000a','b0a20000-0000-4000-8000-00000000000b']::uuid[]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.categories(id,tenant_id,name,slug,sort_order) values
 ('b0a20000-0000-4000-8004-000000000001','b0a20000-0000-4000-8000-00000000000a','Köfte','koefte',1),
 ('b0a20000-0000-4000-8004-000000000002','b0a20000-0000-4000-8000-00000000000a','Beilagen','beilagen',2),
 ('b0a20000-0000-4000-8004-000000000003','b0a20000-0000-4000-8000-00000000000a','Getränke','getraenke',3),
 ('b0a20000-0000-4000-8004-000000000004','b0a20000-0000-4000-8000-00000000000a','Extras','extras',4),
 ('b0a20000-0000-4000-8004-000000000005','b0a20000-0000-4000-8000-00000000000a','Saucen','saucen',5),
 ('b0a20000-0000-4000-8004-000000000006','b0a20000-0000-4000-8000-00000000000a','Menüs','menues',0),
 ('b0a20000-0000-4000-8004-000000000009','b0a20000-0000-4000-8000-00000000000b','Menüs B','menues-b',1);

-- bm.p('01') is product …-8001-0000000000 01; bm.g('11') group …-8002-0000000000 11; bm.i('1301') option …-8003-00000000 1301.
create schema bm;
grant usage on schema bm to anon, authenticated;
create function bm.p(text) returns uuid language sql immutable as $$ select ('b0a20000-0000-4000-8001-0000000000' || $1)::uuid $$;
create function bm.g(text) returns uuid language sql immutable as $$ select ('b0a20000-0000-4000-8002-0000000000' || $1)::uuid $$;
create function bm.i(text) returns uuid language sql immutable as $$ select ('b0a20000-0000-4000-8003-00000000' || $1)::uuid $$;
create function bm.c(text) returns uuid language sql immutable as $$ select ('b0a20000-0000-4000-8004-0000000000' || $1)::uuid $$;
create function bm.t(text) returns uuid language sql immutable as $$ select ('b0a20000-0000-4000-8000-00000000000' || $1)::uuid $$;

insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,sort_order) values
 (bm.p('01'),bm.t('a'),bm.c('01'),'Köfte Classic','koefte-classic',750,7,true,1),
 (bm.p('02'),bm.t('a'),bm.c('01'),'Köfte Chili','koefte-chili',800,7,true,2),
 (bm.p('03'),bm.t('a'),bm.c('01'),'Köfte Mediterran','koefte-mediterran',850,7,true,3),
 (bm.p('11'),bm.t('a'),bm.c('02'),'Pommes','pommes',350,7,true,1),
 (bm.p('12'),bm.t('a'),bm.c('02'),'Reis','reis',300,7,true,2),
 (bm.p('13'),bm.t('a'),bm.c('02'),'Salat','salat',400,7,true,3),
 (bm.p('21'),bm.t('a'),bm.c('03'),'Cola','cola',250,19,true,1),
 (bm.p('22'),bm.t('a'),bm.c('03'),'Fanta','fanta',250,19,true,2),
 (bm.p('23'),bm.t('a'),bm.c('03'),'Sprite','sprite',250,19,true,3),
 (bm.p('24'),bm.t('a'),bm.c('03'),'Ayran','ayran',200,7,true,4),
 (bm.p('25'),bm.t('a'),bm.c('03'),'Wasser','wasser',200,19,true,5),
 (bm.p('31'),bm.t('a'),bm.c('04'),'Käse','kaese',100,19,true,1),
 (bm.p('32'),bm.t('a'),bm.c('04'),'Extra Fleisch','extra-fleisch',300,7,true,2),
 (bm.p('41'),bm.t('a'),bm.c('05'),'Knoblauch','knoblauch',50,7,true,1),
 (bm.p('42'),bm.t('a'),bm.c('05'),'Ketchup','ketchup',50,7,true,2),
 (bm.p('51'),bm.t('a'),bm.c('06'),'Köfte Menü','koefte-menue',1150,7,true,1),
 (bm.p('52'),bm.t('a'),bm.c('06'),'Mini Menü','mini-menue',800,7,true,2),
 (bm.p('91'),bm.t('b'),bm.c('09'),'Wasser B','wasser-b',150,19,true,1),
 (bm.p('92'),bm.t('b'),bm.c('09'),'Menü B','menue-b',900,7,true,2);
insert into public.product_bundles(tenant_id,product_id) values (bm.t('a'),bm.p('51')),(bm.t('a'),bm.p('52')),(bm.t('b'),bm.p('92'));

insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,sort_order) values
 (bm.g('01'),bm.t('a'),'Saucen','options',0,2,true,1,1),
 (bm.g('02'),bm.t('a'),'Extras Köfte','options',0,3,false,0,2),
 (bm.g('11'),bm.t('a'),'Hauptgericht','bundle_slot',1,1,true,0,11),
 (bm.g('12'),bm.t('a'),'Beilage','bundle_slot',1,1,true,0,12),
 (bm.g('13'),bm.t('a'),'Getränk','bundle_slot',1,1,true,0,13),
 (bm.g('14'),bm.t('a'),'Extras','bundle_slot',0,3,false,0,14),
 (bm.g('15'),bm.t('a'),'Getränk dazu','options',0,1,false,0,15),
 (bm.g('16'),bm.t('a'),'Beilage falsch','bundle_slot',0,1,false,0,16),
 (bm.g('17'),bm.t('a'),'Mini Hauptgericht','bundle_slot',1,1,true,0,17),
 (bm.g('19'),bm.t('b'),'Getränk B','bundle_slot',1,1,true,0,1);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (bm.i('0101'),bm.t('a'),bm.g('01'),'Knoblauch',0,bm.p('41'),null,1,1),
 (bm.i('0102'),bm.t('a'),bm.g('01'),'Ketchup',0,bm.p('42'),null,1,2),
 (bm.i('0201'),bm.t('a'),bm.g('02'),'Käse',0,bm.p('31'),null,1,1),
 (bm.i('0202'),bm.t('a'),bm.g('02'),'Extra Fleisch',0,bm.p('32'),null,2,2),
 (bm.i('0203'),bm.t('a'),bm.g('02'),'Extra scharf',50,null,null,1,3),
 (bm.i('1101'),bm.t('a'),bm.g('11'),'Köfte Classic',0,bm.p('01'),null,1,1),
 (bm.i('1102'),bm.t('a'),bm.g('11'),'Köfte Chili',0,bm.p('02'),null,1,2),
 (bm.i('1103'),bm.t('a'),bm.g('11'),'Köfte Mediterran',0,bm.p('03'),null,1,3),
 (bm.i('1201'),bm.t('a'),bm.g('12'),'Pommes',0,bm.p('11'),null,1,1),
 (bm.i('1202'),bm.t('a'),bm.g('12'),'Reis',0,bm.p('12'),null,1,2),
 (bm.i('1203'),bm.t('a'),bm.g('12'),'Salat',0,bm.p('13'),100,1,3),
 (bm.i('1301'),bm.t('a'),bm.g('13'),'Cola',0,bm.p('21'),null,1,1),
 (bm.i('1302'),bm.t('a'),bm.g('13'),'Fanta',0,bm.p('22'),null,1,2),
 (bm.i('1303'),bm.t('a'),bm.g('13'),'Sprite',0,bm.p('23'),null,1,3),
 (bm.i('1304'),bm.t('a'),bm.g('13'),'Ayran',0,bm.p('24'),null,1,4),
 (bm.i('1305'),bm.t('a'),bm.g('13'),'Wasser',0,bm.p('25'),null,1,5),
 (bm.i('1401'),bm.t('a'),bm.g('14'),'Käse',0,bm.p('31'),100,1,1),
 (bm.i('1402'),bm.t('a'),bm.g('14'),'Extra Fleisch',0,bm.p('32'),300,3,2),
 (bm.i('1403'),bm.t('a'),bm.g('14'),'Serviette',0,null,null,1,3),
 (bm.i('1404'),bm.t('a'),bm.g('14'),'Mini Menü',0,bm.p('52'),null,1,4),
 (bm.i('1501'),bm.t('a'),bm.g('15'),'Cola',0,bm.p('21'),null,1,1),
 (bm.i('1601'),bm.t('a'),bm.g('16'),'Pommes',0,bm.p('11'),null,1,1),
 (bm.i('1701'),bm.t('a'),bm.g('17'),'Köfte Chili',0,bm.p('02'),null,1,1),
 (bm.i('1901'),bm.t('b'),bm.g('19'),'Wasser B',0,bm.p('91'),null,1,1);
-- The drinks slot takes the whole category Getränke (its options exist already, so the sync adds none).
update public.product_option_groups set source_category_id = bm.c('03') where id = bm.g('13');
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 (bm.t('a'),bm.p('01'),bm.g('01'),1),(bm.t('a'),bm.p('01'),bm.g('02'),2),(bm.t('a'),bm.p('01'),bm.g('16'),3),
 (bm.t('a'),bm.p('51'),bm.g('11'),1),(bm.t('a'),bm.p('51'),bm.g('12'),2),(bm.t('a'),bm.p('51'),bm.g('13'),3),
 (bm.t('a'),bm.p('51'),bm.g('14'),4),(bm.t('a'),bm.p('51'),bm.g('15'),5),
 (bm.t('a'),bm.p('52'),bm.g('17'),1),(bm.t('b'),bm.p('92'),bm.g('19'),1);
-- Every product is declared except the Köfte Mediterran and the menus (a menu needs no declaration of its own).
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products
 where id::text like 'b0a20000-%' and id not in (bm.p('03'),bm.p('51'),bm.p('52'),bm.p('92'));
insert into public.food_declarations(tenant_id,option_item_id) values (bm.t('a'),bm.i('0203')),(bm.t('a'),bm.i('1403'));

insert into auth.users(id,email,created_at) values
 ('b0a20000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('b0a20000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('b0a20000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('b0a20000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('b0a20000-0000-4000-8000-000000000201','kunde-c@example.invalid',now()),
 ('b0a20000-0000-4000-8000-000000000202','kunde-g@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 (bm.t('a'),'b0a20000-0000-4000-8000-000000000101','owner'),
 (bm.t('a'),'b0a20000-0000-4000-8000-000000000103','staff'),
 (bm.t('a'),'b0a20000-0000-4000-8000-000000000104','kitchen'),
 (bm.t('b'),'b0a20000-0000-4000-8000-000000000111','owner');

-- ---------------------------------------------------------------------------------------------
-- Harness: bm.as_user(uid) makes the next statements run as that user (after `set role authenticated`), bm.as_anon()
-- as a guest. bm.menu(option_ids, component_options, quantity) is a cart line of the Köfte Menü as the shop sends it;
-- bm.line(product, option_ids) one of another product. bm.order(lines) places a cash pickup (as whoever is set; from a
-- guest session as customer G, since 202611091001 refuses guest cash, restoring the guest session afterwards) and
-- returns the RPC's answer; bm.try_order(lines) returns "ERR <message> [<hint>]" instead of raising.
-- ---------------------------------------------------------------------------------------------
create function bm.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, false);
end $$;
create function bm.as_anon() returns void language sql as $$ select bm.as_user(null) $$;
create function bm.menu(p_option_ids text[], p_components jsonb default null, p_quantity integer default 1, p_menu uuid default null) returns jsonb
language sql as $$
 select jsonb_build_object('product_id', coalesce(p_menu, bm.p('51')), 'quantity', p_quantity,
   'option_ids', (select coalesce(jsonb_agg(bm.i(x) order by n), '[]'::jsonb) from unnest(p_option_ids) with ordinality u(x, n)))
  || case when p_components is null then '{}'::jsonb else jsonb_build_object('component_options', (
    select jsonb_agg(case when jsonb_typeof(c) = 'array'
      then (select coalesce(jsonb_agg(case when e #>> '{}' ~ '^\d{4}$' then to_jsonb(bm.i(e #>> '{}')) else e end order by m), '[]'::jsonb)
        from jsonb_array_elements(c) with ordinality y(e, m)) else c end order by n)
    from jsonb_array_elements(p_components) with ordinality x(c, n))) end $$;
create function bm.line(p_product uuid, p_option_ids text[] default '{}', p_extra jsonb default '{}') returns jsonb language sql as $$
 select jsonb_build_object('product_id', p_product, 'quantity', 1,
   'option_ids', (select coalesce(jsonb_agg(bm.i(x) order by n), '[]'::jsonb) from unnest(p_option_ids) with ordinality u(x, n))) || p_extra $$;
create function bm.order(p_lines jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns jsonb language plpgsql as $$
declare v_guest boolean := coalesce(current_setting('request.jwt.claim.sub', true), '') = ''; r jsonb; begin
 if v_guest then perform bm.as_user('b0a20000-0000-4000-8000-000000000202'); end if;
 r := public.create_public_order_secure_v1(p_tenant,
  jsonb_build_object('name','Menü Gast','email','gast@example.invalid','phone','0'), 'pickup', 'cash'::public.payment_method, null, null, p_lines);
 if v_guest then perform bm.as_anon(); end if;
 return r;
end $$;
create function bm.try_order(p_lines jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
declare v_hint text; begin
 return bm.order(p_lines, p_tenant)::text;
exception when others then
 get stacked diagnostics v_hint = pg_exception_hint;
 return 'ERR ' || sqlerrm || coalesce(' [' || nullif(v_hint, '') || ']', '');
end $$;
grant execute on all functions in schema bm to anon, authenticated;
create table bm.results(name text primary key, value text);
grant select, insert on bm.results to anon, authenticated;
