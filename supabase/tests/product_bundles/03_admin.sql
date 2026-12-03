-- Menu editor SQL checks (202610222301, save_product_bundle_v1). Runs after 02_checks.sql on the same fixtures (the
-- category Getränke has the Eistee from M-12). Calls as a member run under that role and write their answers to
-- bm.results; the checks read them back as the test owner.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- bm.save(menu, tenant) saves as whoever is set and returns the answer, or "ERR <sqlstate> <message>".
-- bm.item(product, surcharge, max) and bm.slot(name, required, min, max, items, source, id) build the payload.
create function bm.save(p_menu jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin
 return public.save_product_bundle_v1(p_tenant, p_menu, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;
create function bm.item(p_product text, p_surcharge integer default null, p_max integer default 1, p_active boolean default true) returns jsonb
language sql as $$ select jsonb_build_object('productId', bm.p(p_product), 'priceOverrideCents', p_surcharge, 'maxQuantity', p_max,
  'defaultSelected', false, 'isActive', p_active) $$;
create function bm.slot(p_name text, p_required boolean, p_min integer, p_max integer, p_items jsonb, p_source uuid default null, p_id uuid default null)
returns jsonb language sql as $$ select jsonb_build_object('id', p_id, 'name', p_name, 'description', null, 'isRequired', p_required,
  'minSelections', p_min, 'maxSelections', p_max, 'isActive', true, 'sourceCategoryId', p_source, 'items', p_items) $$;
-- The spec menu: Hauptgericht (Classic, Chili, Mediterran), Beilage (Pommes, Reis, Salat +1 €), Getränk (the whole
-- category, Ayran +0.50 €), Extras (0 to 3: Käse +1 €, Extra Fleisch +3 € up to three times).
create function bm.spar_menu(p_id uuid default null, p_slots uuid[] default '{}') returns jsonb language sql as $$
 select jsonb_build_object('id', p_id, 'name', 'Spar Menü', 'description', 'Hauptgericht, Beilage und Getränk', 'imageUrl', '/images/spar.png',
  'priceCents', 1150, 'categoryId', bm.c('06'), 'isAvailable', false, 'slots', jsonb_build_array(
   bm.slot('Hauptgericht', true, 1, 1, jsonb_build_array(bm.item('01'), bm.item('02'), bm.item('03')), null, p_slots[1]),
   bm.slot('Beilage', true, 1, 1, jsonb_build_array(bm.item('11'), bm.item('12'), bm.item('13', 100)), null, p_slots[2]),
   bm.slot('Getränk', true, 1, 1, jsonb_build_array(bm.item('24', 50)), bm.c('03'), p_slots[3]),
   bm.slot('Extras', false, 0, 3, jsonb_build_array(bm.item('31', 100), bm.item('32', 300, 3)), null, p_slots[4]))) $$;
-- The slots of a menu in their order.
create function bm.slots(p_menu uuid) returns uuid[] language sql as $$
 select coalesce(array_agg(g.id order by gp.sort_order, g.sort_order, g.id), '{}') from public.product_option_group_products gp
 join public.product_option_groups g on g.id = gp.group_id and g.kind = 'bundle_slot' where gp.product_id = p_menu $$;
-- The option of a product in a slot.
create function bm.pick(p_slot uuid, p_product text) returns uuid language sql as $$
 select id from public.product_option_group_items where group_id = p_slot and linked_product_id = bm.p(p_product) $$;
grant execute on all functions in schema bm to anon, authenticated;

-- A-01 grants: saving needs a signed-in member (the RPC checks the role); the helpers and the trigger are internal.
do $$ begin
 assert not has_function_privilege('anon','public.save_product_bundle_v1(uuid,jsonb,text)','execute'),'anon may save menus';
 assert has_function_privilege('authenticated','public.save_product_bundle_v1(uuid,jsonb,text)','execute'),'members cannot save menus';
 assert not has_function_privilege('authenticated','public.product_bundle_snapshot(uuid)','execute'),'the snapshot is callable';
 assert not has_function_privilege('authenticated','public.free_product_slug(uuid,text)','execute'),'the slug helper is callable';
 assert not has_function_privilege('authenticated','public.delete_bundle_slots_with_product()','execute'),'the cleanup trigger is callable';
 assert not has_function_privilege('authenticated','public.hellocash_catalog_state_v1(uuid)','execute'),'the HelloCash catalog state is callable';
 assert has_function_privilege('service_role','public.hellocash_article_job_context_v1(uuid,uuid)','execute'),'the Worker lost the job context';
 raise notice 'PASS A-01 saving menus needs a member, helpers internal, HelloCash state for the Worker only';
end $$;

-- A-02 the owner creates the spec menu in one call: a product (slug, menu price, net price and the main dish's 7 %),
-- the menu row, four slots in order with their products (the drinks slot with the whole category), one audit event.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('a-create', bm.save(bm.spar_menu()));
reset role;
do $$ declare r jsonb := (select value::jsonb from bm.results where name = 'a-create'); v_id uuid; p public.products; s uuid[]; begin
 v_id := (r ->> 'savedId')::uuid;
 assert v_id is not null, 'create ' || (select value from bm.results where name = 'a-create');
 select * into p from public.products where id = v_id;
 assert (p.tenant_id, p.name, p.slug, p.price_cents, p.selling_price_gross_cents, p.selling_price_net_cents, p.tax_rate, p.category_id, p.image_url, p.is_available, p.is_sold_out)
  = (bm.t('a'), 'Spar Menü', 'spar-menue', 1150, 1150, 1075, 7.00, bm.c('06'), '/images/spar.png', false, false), 'product ' || row_to_json(p);
 assert exists (select 1 from public.product_bundles where product_id = v_id and tenant_id = bm.t('a') and pricing_mode = 'fixed_plus_surcharges'), 'no menu row';
 s := bm.slots(v_id);
 assert (select array_agg(name order by array_position(s, id)) from public.product_option_groups where id = any(s)) = array['Hauptgericht','Beilage','Getränk','Extras'], 'slots';
 assert (select bool_and(kind = 'bundle_slot' and tenant_id = bm.t('a') and show_images and free_selection_count = 0 and charge_additional_from_product)
  from public.product_option_groups where id = any(s)), 'slot settings';
 assert (select array_agg(linked_product_id order by sort_order) from public.product_option_group_items where group_id = s[3])
  = array[bm.p('24'), bm.p('21'), bm.p('22'), bm.p('23'), bm.p('25'), bm.p('26')], 'drinks slot: Ayran first (listed), then the category';
 assert (select price_override_cents from public.product_option_group_items where id = bm.pick(s[3], '24')) = 50, 'Ayran surcharge';
 assert (select (max_quantity, price_override_cents) from public.product_option_group_items where id = bm.pick(s[4], '32')) = (3, 300), 'Extra Fleisch';
 assert (select (min_selections, max_selections, is_required) from public.product_option_groups where id = s[4]) = (0, 3, false), 'extras rule';
 assert (select count(*) from public.tenant_admin_audit_events where target = v_id::text and action = 'bundle.created' and source = 'admin_ui'
  and actor_role = 'owner' and previous is null and jsonb_array_length(next -> 'slots') = 4) = 1, 'audit bundle.created';
 assert r -> 'menu' ->> 'priceCents' = '1150' and r -> 'menu' -> 'slots' -> 0 ->> 'id' = s[1]::text, 'answer ' || r;
 raise notice 'PASS A-02 one call creates the menu product (7 %% of its main dish), its four slots and the audit event';
end $$;

-- A-03 the server prices the new menu: a guest orders it with Köfte Classic (Knoblauch), Salat (+1 €), Ayran (+0.50 €)
-- and two Extra Fleisch (+3 € each): 11.50 + 1.00 + 0.50 + 6.00 = 19.00 €, the menu price split by single prices. The
-- menu is listed for this order only.
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); s uuid[]; r jsonb; begin
 s := bm.slots(v_id);
 update public.products set is_available = true where id = v_id;
 r := public.create_public_order_secure_v1(bm.t('a'), '{"name":"Gast","email":"gast@example.invalid","phone":"0"}', 'pickup', 'cash', null, null,
  jsonb_build_array(jsonb_build_object('product_id', v_id, 'option_ids', jsonb_build_array(bm.pick(s[1], '01'), bm.pick(s[2], '13'),
   bm.pick(s[3], '24'), bm.pick(s[4], '32'), bm.pick(s[4], '32')), 'component_options', jsonb_build_array(jsonb_build_array(bm.i('0101')), '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb))));
 assert (r ->> 'totalCents')::int = 1900, 'total ' || r;
 assert (select sum((x ->> 'included_cents')::int) from public.order_items i cross join lateral jsonb_array_elements(i.options) x
  where i.order_id = (r ->> 'orderId')::uuid) = 1150, 'shares do not add up to the menu price';
 update public.products set is_available = false where id = v_id;
 raise notice 'PASS A-03 the server prices the saved menu (19,00 €) and splits the menu price over its components';
end $$;

-- A-04 the owner edits it: new name and price, the drinks slot first (so the menu's nominal rate is now Cola's 19 %),
-- Extras removed (its group is deleted), the Beilage without Reis. One audit event with before and after; saving the
-- same again changes nothing and writes no event.
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); s uuid[]; m jsonb; begin
 s := bm.slots(v_id);
 m := bm.spar_menu(v_id, s);
 m := jsonb_set(m, '{slots}', jsonb_build_array(m -> 'slots' -> 2, m -> 'slots' -> 0,
  jsonb_set(m -> 'slots' -> 1, '{items}', jsonb_build_array(bm.item('11'), bm.item('13', 100)))));
 m := jsonb_set(jsonb_set(jsonb_set(m, '{name}', '"Spar Menü XL"'), '{priceCents}', '1290'), '{slots,0,items}', jsonb_build_array(bm.item('21')));
 perform set_config('bm.edit', m::text, false);
 perform set_config('bm.extras', s[4]::text, false);
end $$;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('a-edit', bm.save(current_setting('bm.edit')::jsonb));
insert into bm.results values ('a-again', bm.save(current_setting('bm.edit')::jsonb));
reset role;
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); s uuid[]; p public.products; e public.tenant_admin_audit_events; begin
 assert (select value::jsonb ->> 'savedId' from bm.results where name = 'a-edit') = v_id::text, 'edit ' || (select value from bm.results where name = 'a-edit');
 select * into p from public.products where id = v_id;
 assert (p.name, p.price_cents, p.selling_price_gross_cents, p.tax_rate, p.selling_price_net_cents, p.slug) = ('Spar Menü XL', 1290, 1290, 19.00, 1084, 'spar-menue'),
  'edited product ' || row_to_json(p);
 s := bm.slots(v_id);
 assert (select array_agg(name order by array_position(s, id)) from public.product_option_groups where id = any(s)) = array['Getränk','Hauptgericht','Beilage'], 'order';
 assert not exists (select 1 from public.product_option_groups where id = current_setting('bm.extras')::uuid), 'the removed slot is left behind';
 assert (select array_agg(linked_product_id order by sort_order) from public.product_option_group_items where group_id = s[3]) = array[bm.p('11'), bm.p('13')], 'beilage';
 assert (select count(*) from public.product_option_group_items where group_id = s[1]) = 6, 'the category slot keeps the category without listed settings';
 select * into e from public.tenant_admin_audit_events where target = v_id::text and action = 'bundle.updated';
 assert e.previous ->> 'name' = 'Spar Menü' and e.next ->> 'name' = 'Spar Menü XL' and e.next ->> 'taxRate' = '19.00', 'audit ' || row_to_json(e);
 assert (select count(*) from public.tenant_admin_audit_events where target = v_id::text and action like 'bundle.%') = 2, 'saving the same again wrote an event';
 raise notice 'PASS A-04 editing reorders and removes slots, follows the main dish''s rate (19 %%) and is audited once';
end $$;

-- A-05 refusals, nothing written: staff and kitchen (role), another tenant's owner (role on A; on B the menu of A is
-- unknown), a product of another tenant, a menu inside a menu, a category of another tenant, a slot of another menu, a
-- product that is not a menu, wrong shapes and rules.
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); m jsonb := bm.spar_menu(); begin
 perform set_config('bm.cases', jsonb_build_object(
  'b-product', jsonb_set(m, '{slots,0,items}', jsonb_build_array(bm.item('01'), jsonb_build_object('productId', bm.p('91'), 'priceOverrideCents', null,
    'maxQuantity', 1, 'defaultSelected', false, 'isActive', true))),
  'menu-in-menu', jsonb_set(m, '{slots,3,items}', jsonb_build_array(bm.item('52'))),
  'self-in-menu', jsonb_set(jsonb_set(m, '{id}', to_jsonb(v_id)), '{slots,0,items}', jsonb_build_array(jsonb_build_object('productId', v_id,
    'priceOverrideCents', null, 'maxQuantity', 1, 'defaultSelected', false, 'isActive', true))),
  'b-category', jsonb_set(m, '{slots,2,sourceCategoryId}', to_jsonb(bm.c('09'))),
  'b-menu-category', jsonb_set(m, '{categoryId}', to_jsonb(bm.c('09'))),
  'other-slot', jsonb_set(jsonb_set(m, '{id}', to_jsonb(v_id)), '{slots,0,id}', to_jsonb(bm.g('11'))),
  'new-with-slot', jsonb_set(m, '{slots,0,id}', to_jsonb(bm.g('11'))),
  'not-a-menu', jsonb_set(m, '{id}', to_jsonb(bm.p('01'))),
  'extra-key', m || '{"taxRate": 7}',
  'price-decimal', jsonb_set(m, '{priceCents}', '11.5'),
  'price-high', jsonb_set(m, '{priceCents}', '100001'),
  'no-slots', jsonb_set(m, '{slots}', '[]'),
  'min-over-max', jsonb_set(jsonb_set(m, '{slots,3,minSelections}', '3'), '{slots,3,maxSelections}', '2'),
  'unreachable', jsonb_set(jsonb_set(m, '{slots,3,minSelections}', '3'), '{slots,3,items}', jsonb_build_array(bm.item('31'))),
  'all-inactive', jsonb_set(m, '{slots,0,items}', jsonb_build_array(bm.item('01', null, 1, false))),
  'duplicate', jsonb_set(m, '{slots,0,items}', jsonb_build_array(bm.item('01'), bm.item('01'))),
  'repeat-over-max', jsonb_set(m, '{slots,0,items}', jsonb_build_array(bm.item('01', null, 2))),
  'not-in-category', jsonb_set(m, '{slots,2,items}', jsonb_build_array(bm.item('01'))),
  'script-image', jsonb_set(m, '{imageUrl}', '"javascript:alert(1)"'),
  'no-active-slot', jsonb_set(m, '{slots}', jsonb_build_array(jsonb_set(m -> 'slots' -> 0, '{isActive}', 'false'))),
  'empty-name', jsonb_set(m, '{name}', '"  "'),
  'bad-id', jsonb_set(m, '{slots,0,items,0,productId}', '"x"'))::text, false);
end $$;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103');
insert into bm.results values ('r-staff', bm.save(bm.spar_menu()));
select bm.as_user('b0a20000-0000-4000-8000-000000000104');
insert into bm.results values ('r-kitchen', bm.save(bm.spar_menu()));
select bm.as_user('b0a20000-0000-4000-8000-000000000111');
insert into bm.results values ('r-owner-b', bm.save(bm.spar_menu()));
insert into bm.results values ('r-owner-b-own', bm.save(jsonb_set(jsonb_set(bm.spar_menu(), '{categoryId}', 'null'), '{id}',
 to_jsonb((select (value::jsonb ->> 'savedId') from bm.results where name = 'a-create'))),
 'b0a20000-0000-4000-8000-00000000000b'));
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results select 'r-' || key, bm.save(value) from jsonb_each(current_setting('bm.cases')::jsonb);
reset role;
do $$ declare want jsonb := '{
  "r-staff": "ERR 42501 Only owners and admins", "r-kitchen": "ERR 42501 Only owners and admins", "r-owner-b": "ERR 42501 Only owners and admins",
  "r-owner-b-own": "ERR P0002 menu not found", "r-b-product": "ERR 22023 unknown product", "r-menu-in-menu": "ERR 22023 menu in menu",
  "r-self-in-menu": "ERR 22023 menu in menu", "r-b-category": "ERR 22023 unknown category", "r-b-menu-category": "ERR 22023 unknown category",
  "r-other-slot": "ERR P0002 slot not found", "r-new-with-slot": "ERR 22023 invalid menu", "r-not-a-menu": "ERR P0002 menu not found",
  "r-extra-key": "ERR 22023 invalid menu", "r-price-decimal": "ERR 22023 invalid menu", "r-price-high": "ERR 22023 invalid menu",
  "r-no-slots": "ERR 22023 invalid menu", "r-min-over-max": "ERR 22023 invalid menu", "r-unreachable": "ERR 22023 slot minimum not reachable",
  "r-all-inactive": "ERR 22023 slot has no products", "r-duplicate": "ERR 22023 invalid menu", "r-repeat-over-max": "ERR 22023 invalid menu",
  "r-not-in-category": "ERR 22023 product not in source category", "r-script-image": "ERR 22023 invalid menu",
  "r-no-active-slot": "ERR 22023 menu has no active slot", "r-empty-name": "ERR 22023 invalid menu", "r-bad-id": "ERR 22023 invalid menu"}';
  k text; v_got text; begin
 for k in select jsonb_object_keys(want) loop
  v_got := (select value from bm.results where name = k);
  assert v_got like (want ->> k) || '%', format('%s: got %s, expected %s', k, v_got, want ->> k);
 end loop;
 assert (select count(*) from public.product_bundles where tenant_id = bm.t('a')) = 3, 'a refused save left a menu behind';
 assert (select count(*) from public.products where name like 'Spar Menü%') = 1, 'a refused save left a product behind';
 assert (select count(*) from public.tenant_admin_audit_events where action like 'bundle.%') = 2, 'a refused save was audited';
 raise notice 'PASS A-05 % refusals (roles, tenants, menu in menu, foreign slots, shapes, rules) write nothing', (select count(*) from jsonb_object_keys(want));
end $$;

-- A-06 staff keep their switches on a menu ("Ausverkauft", "Im Shop") and cannot change anything else of it; since the
-- shop's menu dialog (202610231001) "Im Shop" goes on as for any product.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103');
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); begin
 update public.products set is_sold_out = true, is_available = false where id = v_id;
 insert into bm.results values ('staff-switch', 'ok');
 begin
  update public.products set price_cents = 1 where id = v_id;
  insert into bm.results values ('staff-price', 'changed');
 exception when insufficient_privilege then insert into bm.results values ('staff-price', 'refused');
 end;
 begin
  update public.products set is_available = true where id = v_id;
  insert into bm.results values ('staff-list', 'listed');
 exception when others then insert into bm.results values ('staff-list', sqlstate || ' ' || sqlerrm);
 end;
end $$;
reset role;
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); begin
 assert (select (is_sold_out, is_available, price_cents) from public.products where id = v_id) = (true, true, 1290), 'staff switches';
 assert (select value from bm.results where name = 'staff-price') = 'refused', 'staff changed the menu price';
 assert (select value from bm.results where name = 'staff-list') = 'listed', 'staff could not list a menu: ' || (select value from bm.results where name = 'staff-list');
 raise notice 'PASS A-06 staff flip "Ausverkauft" and "Im Shop" of a menu, nothing else';
end $$;

-- A-07 saving keeps "Ausverkauft" (the staff switch); the menu stays out of the shop.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('a-keep', bm.save(current_setting('bm.edit')::jsonb));
reset role;
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); begin
 assert (select (is_sold_out, is_available) from public.products where id = v_id) = (true, false), 'save touched sold out ' || (select value from bm.results where name = 'a-keep');
 raise notice 'PASS A-07 saving leaves "Ausverkauft" alone';
end $$;

-- A-08 HelloCash (decision M1): the catalog state and the job context say which products are menus; the menu article
-- carries the menu price and the main dish's rate.
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); c jsonb; begin
 c := public.hellocash_catalog_state_v1(bm.t('a'));
 assert (select bool_and((x ->> 'isMenu')::boolean = (x ->> 'id')::uuid in (bm.p('51'), bm.p('52'), v_id)) from jsonb_array_elements(c -> 'products') x), 'isMenu ' || (c -> 'products');
 c := public.hellocash_article_job_context_v1(bm.t('a'), v_id) -> 'product';
 assert (c ->> 'isMenu')::boolean and (c ->> 'grossCents')::int = 1290 and (c ->> 'taxRate')::numeric = 19, 'job context ' || c;
 assert not (public.hellocash_article_job_context_v1(bm.t('a'), bm.p('01')) -> 'product' ->> 'isMenu')::boolean, 'Köfte Classic is a menu';
 raise notice 'PASS A-08 HelloCash sees which products are menus';
end $$;

-- A-09 deleting a menu product deletes its slots; a slot also linked to another product stays (only unlinked).
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'a-create'); s uuid[] := bm.slots(v_id); begin
 insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order) values (bm.t('a'), bm.p('52'), s[1], 9);
 delete from public.products where id = v_id;
 assert not exists (select 1 from public.product_option_groups where id = any(s[2:])), 'slots left behind';
 assert exists (select 1 from public.product_option_groups where id = s[1]), 'a shared slot was deleted';
 assert not exists (select 1 from public.product_option_group_products where product_id = v_id), 'links left behind';
 raise notice 'PASS A-09 deleting a menu deletes its own slots, a shared slot stays';
end $$;

-- A-10 menus go "Im Shop" (202610231001 lifted the block of 202610222301): by a direct update of the owner (the API path
-- the list switch uses) and by save_product_bundle_v1 with "isAvailable": true; products that are not menus as before.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
do $$ begin
 begin
  update public.products set is_available = true where id = bm.p('52');
  insert into bm.results values ('owner-list', 'listed');
 exception when others then insert into bm.results values ('owner-list', sqlstate || ' ' || sqlerrm);
 end;
 update public.products set is_available = false where id = bm.p('12');
 update public.products set is_available = true where id = bm.p('12');
end $$;
insert into bm.results values ('owner-save-listed', bm.save(jsonb_set(jsonb_set(bm.spar_menu(), '{name}', '"Spar Menü im Shop"'), '{isAvailable}', 'true')));
reset role;
do $$ declare v_id uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'owner-save-listed'); begin
 assert (select value from bm.results where name = 'owner-list') = 'listed', 'owner could not list a menu: ' || (select value from bm.results where name = 'owner-list');
 assert (select is_available from public.products where id = bm.p('52')), 'the direct update did not list the menu';
 assert (select value from bm.results where name = 'owner-save-listed') not like 'ERR%', 'save refused "Im Shop": ' || (select value from bm.results where name = 'owner-save-listed');
 assert (select is_available from public.products where id = v_id), 'save did not list the menu';
 assert (select is_available from public.products where id = bm.p('12')), 'an ordinary product cannot be listed';
 update public.products set is_available = false where id = bm.p('52');
 delete from public.products where id = v_id;
 raise notice 'PASS A-10 menus go "Im Shop" by the list switch and by save_product_bundle_v1; ordinary products as before';
end $$;

-- A-11 a category source never offers a menu: the owner saves a menu whose Hauptgericht is the whole category Köfte,
-- then a second menu in that category whose slot is that category too. Neither menu shows up in a slot (nor in an
-- options group fed by the category), and the first menu saves again as the editor loads it.
create function bm.koefte_menu(p_name text, p_id uuid default null, p_slot uuid default null) returns jsonb language sql as $$
 select jsonb_build_object('id', p_id, 'name', p_name, 'description', null, 'imageUrl', null, 'priceCents', 990, 'categoryId', bm.c('01'),
  'isAvailable', false, 'slots', jsonb_build_array(bm.slot('Hauptgericht', true, 1, 1, '[]'::jsonb, bm.c('01'), p_slot))) $$;
grant execute on function bm.koefte_menu(text, uuid, uuid) to authenticated;
update public.product_option_groups set source_category_id = bm.c('01') where id = bm.g('02');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('c-first', bm.save(bm.koefte_menu('Köfte Teller')));
insert into bm.results values ('c-second', bm.save(bm.koefte_menu('Kinder Menü')));
reset role;
do $$ declare v_first uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'c-first');
  v_second uuid := (select (value::jsonb ->> 'savedId')::uuid from bm.results where name = 'c-second'); s1 uuid := (bm.slots(v_first))[1]; begin
 assert v_second is not null, 'second ' || (select value from bm.results where name = 'c-second');
 assert not exists (select 1 from public.product_option_group_items i join public.product_bundles b on b.product_id = i.linked_product_id
  join public.product_option_groups g on g.id = i.group_id where g.source_category_id is not null), 'a category source offers a menu';
 assert (select array_agg(linked_product_id order by sort_order) from public.product_option_group_items where group_id = s1)
  = array[bm.p('01'), bm.p('02'), bm.p('03')], 'first menu slot';
 perform set_config('bm.resave', jsonb_set(bm.koefte_menu('Köfte Teller', v_first, s1), '{slots,0,items}',
  (select jsonb_agg(bm.item(right(linked_product_id::text, 2)) order by sort_order) from public.product_option_group_items where group_id = s1))::text, false);
end $$;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('c-resave', bm.save(current_setting('bm.resave')::jsonb));
reset role;
do $$ begin
 assert (select value from bm.results where name = 'c-resave') not like 'ERR%', 'resave ' || (select value from bm.results where name = 'c-resave');
 raise notice 'PASS A-11 a category source never offers a menu; the menu saves again as loaded';
end $$;

-- A-12 save_option_group_v1 edits option groups only: a menu slot is "option group not found" there (no surcharge
-- turned off, no product linked, nothing audited as option_group.updated); an options group still saves.
create function bm.save_group(p_id uuid, p_free integer) returns text language plpgsql as $$
begin
 return public.save_option_group_v1(bm.t('a'), jsonb_build_object('id', p_id, 'name', 'Gruppe', 'isRequired', false, 'minSelections', 0,
  'maxSelections', 3, 'freeSelectionCount', p_free, 'chargeAdditional', false, 'showImages', true, 'showDescriptions', false, 'isActive', true,
  'sourceCategoryId', null, 'items', jsonb_build_array(bm.item('31')), 'productIds', jsonb_build_array(bm.p('01'))), 'api')::text;
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;
grant execute on function bm.save_group(uuid, integer) to authenticated;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('g-slot', bm.save_group(bm.g('12'), 3));
insert into bm.results values ('g-options', bm.save_group(bm.g('15'), 0));
reset role;
do $$ begin
 assert (select value from bm.results where name = 'g-slot') = 'ERR P0002 option group not found', 'slot ' || (select value from bm.results where name = 'g-slot');
 assert (select (charge_additional_from_product, free_selection_count, name) from public.product_option_groups where id = bm.g('12')) = (true, 0, 'Beilage'::text), 'slot changed';
 assert not exists (select 1 from public.product_option_group_products where group_id = bm.g('12') and product_id = bm.p('01')), 'slot linked';
 assert not exists (select 1 from public.tenant_admin_audit_events where target = bm.g('12')::text), 'slot audited as option group';
 assert (select value::jsonb ->> 'savedId' from bm.results where name = 'g-options') = bm.g('15')::text, 'options ' || (select value from bm.results where name = 'g-options');
 raise notice 'PASS A-12 save_option_group_v1 refuses menu slots, saves option groups';
end $$;

-- A-13 a listed menu needs no allergen declaration of its own (docs/MENUES.md): get_food_info_v1 does not report it
-- missing, while the undeclared Köfte Mediterran still is and the menu's slot options are still listed.
update public.products set is_available = true where id = bm.p('52');
create table bm.food(info jsonb);
grant insert on bm.food to authenticated;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.food select public.get_food_info_v1(bm.t('a'));
reset role;
do $$ declare v jsonb := (select info from bm.food); begin
 assert not exists (select 1 from jsonb_array_elements(v -> 'products') p where p ->> 'productId' in (bm.p('51')::text, bm.p('52')::text)),
  'a menu is listed as a product without declaration';
 assert exists (select 1 from jsonb_array_elements(v -> 'products') p where p ->> 'productId' = bm.p('03')::text
  and (p -> 'isAvailable')::boolean and p -> 'declaration' = 'null'::jsonb), 'the undeclared Köfte Mediterran is not listed as missing';
 assert (v -> 'missing' ->> 'products')::integer = 1, 'missing products ' || (v -> 'missing' ->> 'products');
 assert exists (select 1 from jsonb_array_elements(v -> 'optionItems') i where i ->> 'itemId' = bm.i('1101')::text), 'the slot options are gone';
 update public.products set is_available = false where id = bm.p('52');
 raise notice 'PASS A-13 a listed menu is not missing allergen data; an undeclared product still is';
end $$;
