-- Option groups SQL checks. Each block raises on failure and prints PASS on success. The shared cases arrive as the
-- psql variable "cases" (cases.json). Calls as a guest or a member run under that role and write their answers to
-- og.results; the checks read them back as the test owner.
\set ON_ERROR_STOP on
set client_min_messages = notice;
create table og.results(name text primary key, value text);
grant select, insert on og.results to anon, authenticated;

-- O-01 grants: the rule, the config and the sync helpers are internal; the shop reads a product's options; saving
-- needs a member session; the order RPC grants are unchanged.
do $$ begin
 assert not has_function_privilege('anon','public.option_selection(jsonb,jsonb)','execute'),'anon may run option_selection';
 assert not has_function_privilege('authenticated','public.option_selection(jsonb,jsonb)','execute'),'authenticated may run option_selection';
 assert not has_function_privilege('anon','public.product_option_config(uuid,uuid)','execute'),'anon may read any config';
 assert not has_function_privilege('authenticated','public.product_option_config(uuid,uuid)','execute'),'authenticated may read any config';
 assert not has_function_privilege('authenticated','public.sync_option_group_source(uuid)','execute'),'the sync is callable';
 assert not has_function_privilege('authenticated','public.sync_option_sources_on_product()','execute'),'the product trigger is callable';
 assert not has_function_privilege('authenticated','public.sync_option_sources_on_group()','execute'),'the group trigger is callable';
 assert not has_function_privilege('authenticated','public.option_group_snapshot(uuid)','execute'),'the snapshot is callable';
 assert has_function_privilege('anon','public.get_product_options_v1(uuid,uuid)','execute'),'the shop cannot read product options';
 assert has_function_privilege('authenticated','public.get_product_options_v1(uuid,uuid)','execute'),'signed-in customers cannot read product options';
 assert not has_function_privilege('anon','public.save_option_group_v1(uuid,jsonb,text)','execute'),'anon may save option groups';
 assert has_function_privilege('authenticated','public.save_option_group_v1(uuid,jsonb,text)','execute'),'members cannot save option groups';
 assert has_function_privilege('anon','public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the shop lost the order RPC';
 assert not has_function_privilege('anon','public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the inner order RPC is open again';
 raise notice 'PASS O-01 rule and helpers internal, shop reads product options, saving needs a member, order RPC grants unchanged';
end $$;

-- O-02 the shared cases: the same results as the product dialog (packages/orders/src/options.ts).
\o /dev/null
select set_config('og.cases', :'cases', false);
\o
do $$ declare d jsonb := current_setting('og.cases')::jsonb; c jsonb; v_got jsonb; n integer := 0; begin
 for c in select value from jsonb_array_elements(d -> 'cases') loop
  v_got := public.option_selection(d -> 'configs' -> (c ->> 'config'), c -> 'selection');
  assert v_got = c -> 'expected', format('%s: got %s, expected %s', c ->> 'name', v_got, c -> 'expected');
  n := n + 1;
 end loop;
 assert n >= 25, 'too few cases: ' || n;
 raise notice 'PASS O-02 % shared cases match the product dialog', n;
end $$;

-- O-03 existing data keeps working: the groups saved before this migration get "once per option", no images or
-- descriptions, no source category.
do $$ begin
 assert (select bool_and(max_quantity = 1 and price_override_cents is null) from public.product_option_group_items where tenant_id = 'c0a10000-0000-4000-8000-00000000000a'),
  'existing options changed';
 assert (select bool_and(not show_images and not show_descriptions and source_category_id is null) from public.product_option_groups
  where tenant_id = 'c0a10000-0000-4000-8000-00000000000a'), 'existing groups changed';
 raise notice 'PASS O-03 existing groups and options keep their behaviour (once per option, list without images)';
end $$;

-- O-04 P-1 / P-2 through the shop's order RPC (from the guest session; og.order places it as a shop customer). Köfte 7.50 €, Saucen 1 inklusive, max. 2, Ketchup 0.50 €,
-- Trüffel-Mayo 2.00 €. P-1: the first sauce chosen is the free one (decision A1), so the order of option_ids decides
-- and is documented; one given list always has one price. P-2: the same sauce more than once is refused, also
-- mixed in between, while "max. 2" counts units.
set role anon;
select og.as_anon();
insert into og.results values
 ('p1a', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012"]')),
 ('p1a-again', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012"]')),
 ('p1b', og.try_order('["c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000011"]')),
 ('p2', og.try_order('["c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000012"]')),
 ('p2-twice', og.try_order('["c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000012"]')),
 ('p2b', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000011"]')),
 ('three-sauces', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000013"]'));
reset role;
do $$ declare r jsonb; begin
 r := (select value::jsonb from og.results where name = 'p1a');
 assert (r ->> 'totalCents')::int = 950, 'P-1a total ' || r;
 assert (select jsonb_agg(jsonb_build_array(o ->> 'name', (o ->> 'price_delta_cents')::int) order by n)
   from public.order_items i, jsonb_array_elements(i.options) with ordinality x(o, n) where i.order_id = (r ->> 'orderId')::uuid)
  = '[["Ketchup",0],["Trüffel-Mayo",200]]'::jsonb, 'P-1a snapshot';
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'p1a-again') = '950', 'P-1a twice, two prices';
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'p1b') = '800', 'P-1b total';
 assert (select value from og.results where name = 'p2') = 'ERR Product option requirements are not satisfied', 'P-2: ' || (select value from og.results where name = 'p2');
 assert (select value from og.results where name = 'p2-twice') = 'ERR Product option requirements are not satisfied', 'P-2 twice';
 assert (select value from og.results where name = 'p2b') = 'ERR Product option requirements are not satisfied', 'P-2b';
 assert (select value from og.results where name = 'three-sauces') = 'ERR Product option requirements are not satisfied', 'three sauces > max 2';
 raise notice 'PASS O-04 P-1: one selection list, one price (the first sauce is included); P-2: the same sauce twice is refused';
end $$;

-- O-05 the hint names the rule that failed; unknown options keep their message.
do $$ declare v_hint text; begin
 begin
  perform og.order('["c0a10000-0000-4000-8002-000000000012","c0a10000-0000-4000-8002-000000000012"]');
 exception when others then get stacked diagnostics v_hint = pg_exception_hint; end;
 assert v_hint = 'option_option_quantity', 'hint ' || coalesce(v_hint, 'null');
 begin
  perform og.order('["c0a10000-0000-4000-8002-000000000091"]');
  raise exception 'an option of tenant B was accepted';
 exception when others then
  assert sqlerrm = 'Invalid product option', 'cross-tenant option: ' || sqlerrm;
 end;
 begin
  perform og.order('["c0a10000-0000-4000-8002-000000000013"]', 'c0a10000-0000-4000-8001-000000000002');
  raise exception 'an option of a group the Teller does not have was accepted';
 exception when others then
  assert sqlerrm = 'Invalid product option', 'foreign group: ' || sqlerrm;
 end;
 raise notice 'PASS O-05 hints name the failed rule; options of another tenant or another product are invalid';
end $$;

-- O-06 an option allowed several times (Extra Fleisch up to 3): each unit is one snapshot entry and is charged; the
-- units count against the group's max. 3; the VAT breakdown still adds up to the total.
update public.product_option_group_items set max_quantity = 3 where id = 'c0a10000-0000-4000-8002-000000000021';
set role anon;
select og.as_anon();
insert into og.results values
 ('fleisch2', og.try_order('["c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000022","c0a10000-0000-4000-8002-000000000021"]')),
 ('fleisch3-kaese', og.try_order('["c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000022"]')),
 ('fleisch4', og.try_order('["c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000021","c0a10000-0000-4000-8002-000000000021"]'));
reset role;
do $$ declare r jsonb := (select value::jsonb from og.results where name = 'fleisch2'); begin
 assert (r ->> 'totalCents')::int = 750 + 300 + 100 + 300, 'Fleisch twice + Käse total ' || r;
 assert (select jsonb_agg(jsonb_build_array(o ->> 'name', (o ->> 'price_delta_cents')::int, (o ->> 'tax_rate')::numeric) order by n)
   from public.order_items i, jsonb_array_elements(i.options) with ordinality x(o, n) where i.order_id = (r ->> 'orderId')::uuid)
  = '[["Extra Fleisch",300,7],["Käse",100,19],["Extra Fleisch",300,7]]'::jsonb, 'snapshot in selection order';
 assert (r -> 'vatBreakdown' ->> 'grossCents')::int = 1450, 'breakdown ' || (r -> 'vatBreakdown');
 assert (select value from og.results where name = 'fleisch3-kaese') = 'ERR Product option requirements are not satisfied', '4 units > max 3';
 assert (select value from og.results where name = 'fleisch4') = 'ERR Product option requirements are not satisfied', '4 Fleisch > 3';
 raise notice 'PASS O-06 repeats up to max_quantity are charged per unit, count against the group max and keep the VAT sum';
end $$;

-- O-07 surcharge per option and "weitere kostenlos": Trüffel-Mayo costs 1.00 € in this group instead of its 2.00 €;
-- with charge_additional_from_product = false every sauce is free. An option shows its product's current name.
update public.product_option_group_items set price_override_cents = 100 where id = 'c0a10000-0000-4000-8002-000000000012';
update public.products set name = 'Trüffel-Mayo (hausgemacht)' where id = 'c0a10000-0000-4000-8001-000000000022';
set role anon;
select og.as_anon();
insert into og.results values ('override', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012"]'));
reset role;
update public.product_option_groups set charge_additional_from_product = false where id = 'c0a10000-0000-4000-8002-000000000001';
set role anon;
select og.as_anon();
insert into og.results values ('all-free', og.try_order('["c0a10000-0000-4000-8002-000000000011","c0a10000-0000-4000-8002-000000000012"]'));
reset role;
update public.product_option_groups set charge_additional_from_product = true where id = 'c0a10000-0000-4000-8002-000000000001';
do $$ declare r jsonb := (select value::jsonb from og.results where name = 'override'); begin
 assert (r ->> 'totalCents')::int = 850, 'override total ' || r;
 assert (select o ->> 'name' from public.order_items i, jsonb_array_elements(i.options) o
   where i.order_id = (r ->> 'orderId')::uuid and (o ->> 'price_delta_cents')::int = 100) = 'Trüffel-Mayo (hausgemacht)', 'current product name';
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'all-free') = '750', 'further sauces free';
 raise notice 'PASS O-07 a surcharge per option replaces the product price; "weitere kostenlos" charges nothing; current product names';
end $$;

-- O-08 the shop's config (get_product_options_v1, as a guest) is exactly what the order is priced with, including an
-- option whose product is not on the menu by itself; nothing for an unavailable product, another tenant's product
-- or an inactive tenant.
update public.products set is_available = false where id = 'c0a10000-0000-4000-8001-000000000021';
update public.product_option_groups set show_images = true where id = 'c0a10000-0000-4000-8002-000000000001';
set role anon;
select og.as_anon();
insert into og.results values
 ('config', public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001')::text),
 ('config-foreign', coalesce(public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000b','c0a10000-0000-4000-8001-000000000001')::text, 'null')),
 ('config-option-product', coalesce(public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000021')::text, 'null')),
 ('ketchup-hidden', og.try_order('["c0a10000-0000-4000-8002-000000000011"]'));
reset role;
update public.tenants set is_active = false where id = 'c0a10000-0000-4000-8000-00000000000a';
set role anon;
select og.as_anon();
insert into og.results values ('config-inactive', coalesce(public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001')::text, 'null'));
reset role;
update public.tenants set is_active = true where id = 'c0a10000-0000-4000-8000-00000000000a';
do $$ declare c jsonb := (select value::jsonb from og.results where name = 'config'); begin
 assert c = public.product_option_config('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001'), 'shop config differs';
 assert (select jsonb_agg(g ->> 'name') from jsonb_array_elements(c -> 'groups') g) = '["Saucen","Extras"]'::jsonb, 'group order ' || c;
 assert c -> 'groups' -> 0 @> '{"showImages":true,"showDescriptions":false,"freeSelectionCount":1,"maxSelections":2}', 'group settings ' || (c -> 'groups' -> 0);
 assert c -> 'items' -> 0 @> '{"name":"Ketchup","description":"Tomate","chargeCents":50,"taxRate":7,"maxQuantity":1}', 'hidden sauce still offered ' || (c -> 'items' -> 0);
 assert c -> 'items' -> 1 @> '{"name":"Trüffel-Mayo (hausgemacht)","chargeCents":100}', 'override in config ' || (c -> 'items' -> 1);
 assert (select i -> 'taxRate' from jsonb_array_elements(c -> 'items') i where i ->> 'name' = 'Extra scharf') = '7.00', 'unlinked option takes the line rate';
 assert (select i ->> 'chargeCents' from jsonb_array_elements(c -> 'items') i where i ->> 'name' = 'Extra scharf') = '50', 'unlinked surcharge';
 assert (select value from og.results where name = 'config-foreign') = 'null', 'config across tenants';
 assert (select value from og.results where name = 'config-option-product') = 'null', 'config of an unavailable product';
 assert (select value from og.results where name = 'config-inactive') = 'null', 'config of an inactive tenant';
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'ketchup-hidden') = '750', 'order with an option product not on the menu';
 raise notice 'PASS O-08 the shop reads the same config the order is priced with; nothing across tenants or for unavailable products';
end $$;
update public.products set is_available = true where id = 'c0a10000-0000-4000-8001-000000000021';

-- O-09 saving a group (admin editor): only owners and admins of the tenant; a new group with its options in the given
-- order, settings per option and the products it is offered with; audited.
set role authenticated;
insert into og.results values
 ('save-staff', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))), 'c0a10000-0000-4000-8000-000000000103')),
 ('save-kitchen', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))), 'c0a10000-0000-4000-8000-000000000104')),
 ('save-owner-b', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))), 'c0a10000-0000-4000-8000-000000000111')),
 ('save-b-foreign-product', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))),
   'c0a10000-0000-4000-8000-000000000111', 'c0a10000-0000-4000-8000-00000000000b')),
 ('save-b-foreign-link', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000091')), '["c0a10000-0000-4000-8001-000000000001"]'),
   'c0a10000-0000-4000-8000-000000000111', 'c0a10000-0000-4000-8000-00000000000b')),
 ('save-new', og.save(og.group_payload('Getränk dazu', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000012', 1, 150), og.item('c0a10000-0000-4000-8001-000000000011')),
   '["c0a10000-0000-4000-8001-000000000001","c0a10000-0000-4000-8001-000000000002"]') || '{"maxSelections":1,"showImages":true,"showDescriptions":true,"description":"  Kalt dazu  "}',
   'c0a10000-0000-4000-8000-000000000102'));
reset role;
set role anon;
select og.as_anon();
insert into og.results values ('save-anon', og.save(og.group_payload('X', '[]'), null));
reset role;
do $$ declare r jsonb; v_id uuid; begin
 assert (select value from og.results where name = 'save-staff') like 'ERR 42501 %', 'staff saved: ' || (select value from og.results where name = 'save-staff');
 assert (select value from og.results where name = 'save-kitchen') like 'ERR 42501 %', 'kitchen saved';
 assert (select value from og.results where name = 'save-owner-b') like 'ERR 42501 %', 'owner of B saved into A';
 assert (select value from og.results where name = 'save-b-foreign-product') = 'ERR 22023 unknown product', 'B used A''s product: ' || (select value from og.results where name = 'save-b-foreign-product');
 assert (select value from og.results where name = 'save-b-foreign-link') = 'ERR 22023 unknown product', 'B offered its group with A''s product';
 assert (select value from og.results where name = 'save-anon') like 'ERR 42501 %', 'a guest saved: ' || (select value from og.results where name = 'save-anon');
 r := (select value::jsonb from og.results where name = 'save-new');
 v_id := (r ->> 'savedId')::uuid;
 assert v_id is not null, 'save-new: ' || (select value from og.results where name = 'save-new');
 insert into og.ids values ('drinks', v_id);
 assert (select jsonb_build_array(name, description, max_selections, show_images, show_descriptions, is_active) from public.product_option_groups where id = v_id)
  = '["Getränk dazu","Kalt dazu",1,true,true,true]'::jsonb, 'group fields';
 assert (select jsonb_agg(jsonb_build_array(name, sort_order, price_override_cents, max_quantity) order by sort_order) from public.product_option_group_items where group_id = v_id)
  = '[["Ayran",0,150,1],["Cola",1,null,1]]'::jsonb, 'options';
 assert (select count(*) from public.product_option_group_products where group_id = v_id) = 2, 'offered with Köfte and Teller';
 assert (select sort_order from public.product_option_group_products where group_id = v_id and product_id = 'c0a10000-0000-4000-8001-000000000001') = 3,
  'appended after the Köfte''s groups';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'option_group.created' and target = v_id::text
   and actor_user_id = 'c0a10000-0000-4000-8000-000000000102' and source = 'admin_ui' and previous is null and next = r -> 'group') = 1, 'audit created';
 raise notice 'PASS O-09 owners and admins save; staff, kitchen, guests and other tenants cannot; options, products and audit stored';
end $$;

-- O-10 the new group in the shop and the order: a drink with the Köfte (one of them), Ayran at its 1.50 € surcharge.
set role anon;
select og.as_anon();
insert into og.results select 'drink-order', og.try_order(jsonb_build_array(i.id)) from public.product_option_group_items i
 where i.group_id = (select id from og.ids where name = 'drinks') and i.name = 'Ayran';
reset role;
do $$ begin
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'drink-order') = '900', 'Köfte + Ayran ' || (select value from og.results where name = 'drink-order');
 raise notice 'PASS O-10 a drink offered as an option group is ordered with the product at its surcharge';
end $$;

-- O-11 invalid payloads are refused before anything is written.
set role authenticated;
insert into og.results select 'invalid-' || n, og.save(p, 'c0a10000-0000-4000-8000-000000000101') from (values
 (1, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"extra":1}'),
 (2, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) - 'showImages'),
 (3, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"freeSelectionCount":4}'),
 (4, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011', 4)))),
 (5, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'), og.item('c0a10000-0000-4000-8001-000000000011')))),
 (6, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011', 1, null, true), og.item('c0a10000-0000-4000-8001-000000000012', 1, null, true))) || '{"maxSelections":1}'),
 (7, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"minSelections":2,"maxSelections":1}'),
 (8, og.group_payload('   ', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011')))),
 (9, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011', 1, -5)))),
 (10, og.group_payload('X', '[]')),
 (11, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"minSelections":2}'),
 (12, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"id":"c0a10000-0000-4000-8002-000000000009"}'),
 (13, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"sourceCategoryId":"c0a10000-0000-4000-8004-000000000009"}'),
 (14, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000021'))) || '{"sourceCategoryId":"c0a10000-0000-4000-8004-000000000002"}'),
 (15, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"maxSelections":0}'),
 (16, og.group_payload('X', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000011'))) || '{"productIds":["nope"]}')) x(n, p);
reset role;
do $$ declare v text; begin
 for v in select format('%s: %s', name, value) from og.results where name like 'invalid-%' and value not like 'ERR %' loop
  raise exception 'accepted %', v;
 end loop;
 assert (select string_agg(value, ' | ' order by substr(name, 9)::int) from og.results where name like 'invalid-%') =
  'ERR 22023 invalid option group | ERR 22023 invalid option group | ERR 22023 invalid option group | ERR 22023 invalid option group | '
  'ERR 22023 invalid option group | ERR 22023 invalid option group | ERR 22023 invalid option group | ERR 22023 invalid option group | '
  'ERR 22023 invalid option group | ERR 22023 option group has no options | ERR 22023 option group minimum not reachable | '
  'ERR P0002 option group not found | ERR 22023 unknown category | ERR 22023 product not in source category | '
  'ERR 22023 invalid option group | ERR 22023 invalid option group',
  'messages: ' || (select string_agg(name || '=' || value, ' | ' order by substr(name, 9)::int) from og.results where name like 'invalid-%');
 assert not exists (select 1 from public.product_option_groups where name = 'X'), 'a refused group was written';
 raise notice 'PASS O-11 malformed payloads, impossible rules, other tenants'' groups and categories are refused without a write';
end $$;

-- O-12 updating: options removed, reordered and changed; options without a product are kept; the products it is offered
-- with are replaced; an unchanged save writes no audit event.
set role authenticated;
insert into og.results values
 ('update-extras', og.save(og.group_payload('Extras', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000032', 1, 80), og.item('c0a10000-0000-4000-8001-000000000031', 3)),
   '["c0a10000-0000-4000-8001-000000000002"]') || '{"id":"c0a10000-0000-4000-8002-000000000002"}', 'c0a10000-0000-4000-8000-000000000101'));
insert into og.results values
 ('update-again', og.save(og.group_payload('Extras', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000032', 1, 80), og.item('c0a10000-0000-4000-8001-000000000031', 3)),
   '["c0a10000-0000-4000-8001-000000000002"]') || '{"id":"c0a10000-0000-4000-8002-000000000002"}', 'c0a10000-0000-4000-8000-000000000101')),
 ('update-drop', og.save(og.group_payload('Extras', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000031', 3))) || '{"id":"c0a10000-0000-4000-8002-000000000002"}',
   'c0a10000-0000-4000-8000-000000000101'));
reset role;
do $$ begin
 assert (select value from og.results where name = 'update-extras') like '{%', 'update: ' || (select value from og.results where name = 'update-extras');
 assert (select value from og.results where name = 'update-drop') like '{%', 'drop: ' || (select value from og.results where name = 'update-drop');
 assert (select jsonb_agg(jsonb_build_array(name, sort_order, price_override_cents, max_quantity) order by sort_order) from public.product_option_group_items
   where group_id = 'c0a10000-0000-4000-8002-000000000002') = '[["Extra Fleisch",0,null,3],["Extra scharf",1,null,1]]'::jsonb,
  'after drop: ' || (select jsonb_agg(jsonb_build_array(name, sort_order, price_override_cents, max_quantity) order by sort_order) from public.product_option_group_items
   where group_id = 'c0a10000-0000-4000-8002-000000000002');
 assert (select array_agg(product_id) from public.product_option_group_products where group_id = 'c0a10000-0000-4000-8002-000000000002')
  = array['c0a10000-0000-4000-8001-000000000002'::uuid], 'offered with the Teller only (productIds replaced, then kept when absent)';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'option_group.updated' and target = 'c0a10000-0000-4000-8002-000000000002') = 2,
  'two changing saves, one unchanged save';
 assert (select previous -> 'items' -> 0 ->> 'name' from public.tenant_admin_audit_events where action = 'option_group.updated'
   and target = 'c0a10000-0000-4000-8002-000000000002' order by created_at, id limit 1) = 'Extra Fleisch', 'audit keeps the previous state';
 raise notice 'PASS O-12 updates replace options and products, keep options without a product, audit only changes';
end $$;

-- O-13 a category as option source: every product of Getränke is an option; a new drink joins, a drink moved away or
-- deleted leaves, settings of the others stay; another category's product cannot be listed.
set role authenticated;
insert into og.results values
 ('source', og.save(og.group_payload('Getränke', jsonb_build_array(og.item('c0a10000-0000-4000-8001-000000000012', 2, 120))) ||
   '{"sourceCategoryId":"c0a10000-0000-4000-8004-000000000002","maxSelections":2}', 'c0a10000-0000-4000-8000-000000000101'));
reset role;
do $$ declare v_id uuid := ((select value::jsonb from og.results where name = 'source') ->> 'savedId')::uuid; begin
 assert v_id is not null, 'source save: ' || (select value from og.results where name = 'source');
 insert into og.ids values ('source', v_id);
 assert (select jsonb_agg(jsonb_build_array(name, price_override_cents, max_quantity) order by sort_order) from public.product_option_group_items where group_id = v_id)
  = '[["Ayran",120,2],["Cola",null,1]]'::jsonb, 'source options';
 insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,sort_order) values
  ('c0a10000-0000-4000-8001-000000000013','c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8004-000000000002','Fanta','fanta',250,19,true,3);
 update public.products set category_id = 'c0a10000-0000-4000-8004-000000000004' where id = 'c0a10000-0000-4000-8001-000000000011';
 assert (select jsonb_agg(jsonb_build_array(name, price_override_cents, max_quantity) order by sort_order) from public.product_option_group_items where group_id = v_id)
  = '[["Ayran",120,2],["Fanta",null,1]]'::jsonb,
  'after Fanta joined and Cola left: ' || (select jsonb_agg(name order by sort_order) from public.product_option_group_items where group_id = v_id);
 assert exists (select 1 from public.product_option_group_items where group_id = (select id from og.ids where name = 'drinks') and name = 'Cola'),
  'a group with a fixed list keeps its Cola';
 delete from public.product_option_group_items where group_id = (select id from og.ids where name = 'drinks') and name = 'Fanta';
 delete from public.products where id = 'c0a10000-0000-4000-8001-000000000013';
 assert (select jsonb_agg(name order by sort_order) from public.product_option_group_items where group_id = v_id) = '["Ayran"]'::jsonb, 'deleted Fanta left';
 update public.products set category_id = 'c0a10000-0000-4000-8004-000000000002' where id = 'c0a10000-0000-4000-8001-000000000011';
 raise notice 'PASS O-13 a category source follows its products (join, move away, delete) and keeps the settings of the others';
end $$;

-- O-14 a product listed with a source category must belong to it; switching a group to a category drops the products
-- of other categories; switching back to a fixed list keeps the options.
set role authenticated;
insert into og.results values
 ('switch', og.save(og.group_payload('Saucen', '[]') || '{"id":"c0a10000-0000-4000-8002-000000000001","sourceCategoryId":"c0a10000-0000-4000-8004-000000000003","freeSelectionCount":1,"maxSelections":2}',
   'c0a10000-0000-4000-8000-000000000101'));
reset role;
do $$ begin
 assert (select value from og.results where name = 'switch') like '{%', 'switch: ' || (select value from og.results where name = 'switch');
 assert (select jsonb_agg(name order by sort_order) from public.product_option_group_items where group_id = 'c0a10000-0000-4000-8002-000000000001')
  = '["Ketchup","Trüffel-Mayo (hausgemacht)","Knoblauch"]'::jsonb, 'sauces of the category';
 assert (select price_override_cents from public.product_option_group_items where id = 'c0a10000-0000-4000-8002-000000000012') = 100,
  'an option missing from the list keeps its settings when it comes from the category';
 raise notice 'PASS O-14 a group switched to its category keeps the matching options and their settings';
end $$;

-- O-15 the old direct table path (owner/admin RLS) is unchanged, and staff still only toggle availability.
set role authenticated;
select og.as_user('c0a10000-0000-4000-8000-000000000103');
do $$ begin
 update public.product_option_group_items set max_quantity = 5 where id = 'c0a10000-0000-4000-8002-000000000011';
 raise exception 'staff changed max_quantity';
exception when insufficient_privilege then null;
end $$;
update public.product_option_group_items set is_active = false where id = 'c0a10000-0000-4000-8002-000000000013';
reset role;
do $$ begin
 assert (select not is_active from public.product_option_group_items where id = 'c0a10000-0000-4000-8002-000000000013'), 'staff cannot mark a sauce sold out';
 assert (select max_quantity from public.product_option_group_items where id = 'c0a10000-0000-4000-8002-000000000011') = 1, 'staff changed a setting';
 raise notice 'PASS O-15 staff still only switch options on and off';
end $$;

-- O-16 sold out (202610221202): a separate switch from is_available. Staff mark Ketchup sold out: the Köfte's config no
-- longer offers it and the order RPC refuses it, the other sauces stay; kitchen cannot switch it; staff still cannot
-- change anything else. A sold-out Köfte has no config and cannot be ordered. The column is readable through the API.
do $$ begin
 assert has_column_privilege('anon','public.products','is_sold_out','select'), 'the shop cannot read is_sold_out';
 assert has_column_privilege('authenticated','public.products','is_sold_out','select'), 'members cannot read is_sold_out';
 assert not has_column_privilege('anon','public.products','purchase_price_net_cents','select'), 'internal columns readable again';
 raise notice 'PASS O-16a is_sold_out is readable through the API, internal columns stay hidden';
end $$;
set role authenticated;
select og.as_user('c0a10000-0000-4000-8000-000000000104');
update public.products set is_sold_out = true where id = 'c0a10000-0000-4000-8001-000000000021';
select og.as_user('c0a10000-0000-4000-8000-000000000103');
do $$ begin
 update public.products set is_sold_out = true, price_cents = 1 where id = 'c0a10000-0000-4000-8001-000000000021';
 raise exception 'staff changed the price with the sold-out switch';
exception when insufficient_privilege then null;
end $$;
insert into og.results values ('kitchen-sold-out', (select is_sold_out::text from public.products where id = 'c0a10000-0000-4000-8001-000000000021'));
update public.products set is_sold_out = true where id = 'c0a10000-0000-4000-8001-000000000021';
reset role;
set role anon;
select og.as_anon();
insert into og.results values
 ('sold-out-config', public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001')::text),
 ('sold-out-option', og.try_order('["c0a10000-0000-4000-8002-000000000011"]')),
 ('sold-out-other-sauce', og.try_order('["c0a10000-0000-4000-8002-000000000012"]'));
reset role;
set role authenticated;
select og.as_user('c0a10000-0000-4000-8000-000000000103');
update public.products set is_sold_out = true where id = 'c0a10000-0000-4000-8001-000000000001';
reset role;
set role anon;
select og.as_anon();
insert into og.results values
 ('sold-out-product-config', coalesce(public.get_product_options_v1('c0a10000-0000-4000-8000-00000000000a','c0a10000-0000-4000-8001-000000000001')::text, 'null')),
 ('sold-out-product', og.try_order('[]'));
reset role;
do $$ declare c jsonb := (select value::jsonb from og.results where name = 'sold-out-config'); begin
 assert (select value from og.results where name = 'kitchen-sold-out') = 'false', 'kitchen switched sold out';
 assert (select is_sold_out and price_cents = 50 from public.products where id = 'c0a10000-0000-4000-8001-000000000021'), 'staff sold-out switch';
 assert not exists (select 1 from jsonb_array_elements(c -> 'items') i where i ->> 'id' = 'c0a10000-0000-4000-8002-000000000011'), 'sold-out Ketchup offered ' || c;
 assert exists (select 1 from jsonb_array_elements(c -> 'items') i where i ->> 'id' = 'c0a10000-0000-4000-8002-000000000012'), 'Trüffel-Mayo gone ' || c;
 assert (select value from og.results where name = 'sold-out-option') = 'ERR Invalid product option', 'sold-out option: ' || (select value from og.results where name = 'sold-out-option');
 assert (select value::jsonb ->> 'totalCents' from og.results where name = 'sold-out-other-sauce') = '750', 'other sauce: ' || (select value from og.results where name = 'sold-out-other-sauce');
 assert (select value from og.results where name = 'sold-out-product-config') = 'null', 'config of a sold-out product';
 assert (select value from og.results where name = 'sold-out-product') = 'ERR A product is no longer available', 'sold-out product: ' || (select value from og.results where name = 'sold-out-product');
 raise notice 'PASS O-16 staff mark a product sold out: not offered or orderable as an option or on its own; kitchen cannot';
end $$;
update public.products set is_sold_out = false where id in ('c0a10000-0000-4000-8001-000000000001','c0a10000-0000-4000-8001-000000000021');
