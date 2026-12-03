-- Menu SQL checks. Each block raises on failure and prints PASS on success. The shared cases arrive as the psql
-- variable "cases" (cases.json). Calls as a guest or a member run under that role and write their answers to
-- bm.results; the checks read them back as the test owner.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- M-01 grants: the menu rule, the share, the menu config are internal; the shop reads menus (rows of listed products)
-- but nobody writes them directly (save_product_bundle_v1, 03_admin.sql); the order RPC grants are unchanged.
do $$ begin
 assert not has_function_privilege('anon','public.menu_selection(jsonb,jsonb)','execute'),'anon may run menu_selection';
 assert not has_function_privilege('authenticated','public.menu_selection(jsonb,jsonb)','execute'),'authenticated may run menu_selection';
 assert not has_function_privilege('anon','public.bundle_shares(integer,jsonb)','execute'),'anon may run bundle_shares';
 assert not has_function_privilege('authenticated','public.bundle_shares(integer,jsonb)','execute'),'authenticated may run bundle_shares';
 assert not has_function_privilege('anon','public.product_menu_config(uuid,uuid)','execute'),'anon may read any menu config';
 assert not has_function_privilege('authenticated','public.product_menu_config(uuid,uuid)','execute'),'authenticated may read any menu config';
 assert not has_function_privilege('authenticated','public.product_option_config(uuid,uuid)','execute'),'the option config is callable';
 assert not has_function_privilege('authenticated','public.order_vat_breakdown(uuid)','execute'),'the VAT breakdown is callable';
 assert has_table_privilege('anon','public.product_bundles','select'),'the shop cannot read menus';
 assert has_table_privilege('authenticated','public.product_bundles','select'),'members cannot read menus';
 assert not has_table_privilege('authenticated','public.product_bundles','insert'),'members may insert menus directly';
 assert not has_table_privilege('authenticated','public.product_bundles','update'),'members may update menus directly';
 assert not has_table_privilege('anon','public.product_bundles','delete'),'guests may delete menus';
 assert has_function_privilege('anon','public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the shop lost the order RPC';
 assert not has_function_privilege('anon','public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the inner order RPC is open again';
 assert has_function_privilege('anon','public.get_product_options_v1(uuid,uuid)','execute'),'the shop cannot read product options';
 raise notice 'PASS M-01 menu rule, share and config internal; menus readable, not writable directly; order RPC grants unchanged';
end $$;

-- M-02 the shared cases: the same results as the shop (packages/orders/src/menus.ts). A case's "pricing" (a price mode,
-- 202610241702) is merged into its config.
\o /dev/null
select set_config('bm.cases', :'cases', false);
\o
do $$ declare d jsonb := current_setting('bm.cases')::jsonb; c jsonb; v_got jsonb; n integer := 0; s integer := 0; begin
 for c in select value from jsonb_array_elements(d -> 'cases') loop
  v_got := public.menu_selection((d -> 'configs' -> (c ->> 'config')) || coalesce(c -> 'pricing', '{}'::jsonb), c -> 'selection');
  assert v_got = c -> 'expected', format('%s: got %s, expected %s', c ->> 'name', v_got, c -> 'expected');
  n := n + 1;
 end loop;
 for c in select value from jsonb_array_elements(d -> 'shareCases') loop
  v_got := public.bundle_shares((c ->> 'priceCents')::integer, c -> 'parts');
  assert v_got = c -> 'expected', format('%s: got %s, expected %s', c ->> 'name', v_got, c -> 'expected');
  s := s + 1;
 end loop;
 assert n >= 25 and s >= 8, format('too few cases: %s / %s', n, s);
 raise notice 'PASS M-02 % shared menu cases and % share cases match the shop', n, s;
end $$;

-- M-03 what the shop reads (get_product_options_v1 as a guest): the menu offers its four slots only (not the options
-- group put on it), in their order, with the whole category Getränke; a slot option costs its surcharge and has its
-- product's rate; an option without a product and a menu inside a menu are not offered. The Köfte Classic offers its
-- option groups only (not the slot group put on it). The menu config carries each offered product with its price,
-- rate and options.
set role anon;
select bm.as_anon();
insert into bm.results values
 ('menu-config', public.get_product_options_v1('b0a20000-0000-4000-8000-00000000000a', 'b0a20000-0000-4000-8001-000000000051')::text),
 ('koefte-config', public.get_product_options_v1('b0a20000-0000-4000-8000-00000000000a', 'b0a20000-0000-4000-8001-000000000001')::text);
reset role;
do $$ declare c jsonb := (select value::jsonb from bm.results where name = 'menu-config');
  k jsonb := (select value::jsonb from bm.results where name = 'koefte-config');
  m jsonb := public.product_menu_config(bm.t('a'), bm.p('51')); begin
 assert (select jsonb_agg(g ->> 'name') from jsonb_array_elements(c -> 'groups') g) = '["Hauptgericht","Beilage","Getränk","Extras"]', 'slots ' || (c -> 'groups');
 assert (select bool_and(g ->> 'kind' = 'bundle_slot') from jsonb_array_elements(c -> 'groups') g), 'kind';
 assert (select jsonb_agg(i ->> 'name') from jsonb_array_elements(c -> 'items') i where i ->> 'groupId' = bm.g('13')::text)
  = '["Cola","Fanta","Sprite","Ayran","Wasser"]', 'drinks ' || (c -> 'items');
 assert (select jsonb_agg(i ->> 'name') from jsonb_array_elements(c -> 'items') i where i ->> 'groupId' = bm.g('14')::text)
  = '["Käse","Extra Fleisch"]', 'extras without the napkin and the mini menu ' || (c -> 'items');
 assert (select i -> 'chargeCents' from jsonb_array_elements(c -> 'items') i where i ->> 'id' = bm.i('1203')::text) = '100', 'salad +1 €';
 assert (select i -> 'chargeCents' from jsonb_array_elements(c -> 'items') i where i ->> 'id' = bm.i('1201')::text) = '0', 'fries included';
 assert (select i -> 'chargeCents' from jsonb_array_elements(c -> 'items') i where i ->> 'id' = bm.i('1301')::text) = '0', 'cola included, not its 2.50 €';
 assert (select (i ->> 'taxRate')::numeric from jsonb_array_elements(c -> 'items') i where i ->> 'id' = bm.i('1301')::text) = 19, 'cola rate';
 assert (select i -> 'maxQuantity' from jsonb_array_elements(c -> 'items') i where i ->> 'id' = bm.i('1402')::text) = '3', 'extra meat up to three times';
 assert (select jsonb_agg(g ->> 'name') from jsonb_array_elements(k -> 'groups') g) = '["Saucen","Extras Köfte"]', 'köfte groups ' || (k -> 'groups');
 assert (select bool_and(g ->> 'kind' = 'options') from jsonb_array_elements(k -> 'groups') g), 'köfte kind';
 assert (select i -> 'chargeCents' from jsonb_array_elements(k -> 'items') i where i ->> 'id' = bm.i('0201')::text) = '100', 'cheese on the köfte at its price';
 assert m -> 'slots' = c, 'menu config slots differ from the shop';
 assert (m ->> 'priceCents')::int = 1150 and (m ->> 'pricingMode') = 'fixed_plus_surcharges', 'menu price ' || m;
 assert m -> 'products' -> bm.p('01')::text -> 'options' = k, 'the köfte in the menu has its own options';
 assert (m -> 'products' -> bm.p('21')::text ->> 'priceCents')::int = 250 and (m -> 'products' -> bm.p('21')::text ->> 'taxRate')::numeric = 19, 'cola price';
 assert not (m -> 'products') ? bm.p('52')::text, 'the mini menu is no product of a slot';
 assert (select count(*) from jsonb_object_keys(m -> 'products')) = 13, 'products ' || (m -> 'products');
 assert public.product_menu_config(bm.t('a'), bm.p('01')) is null, 'a product that is not a menu has no menu config';
 raise notice 'PASS M-03 the shop reads the slots with surcharges and rates, each product keeps its own option groups';
end $$;

-- M-04 the spec order from a guest session (bm.order places it as customer G): Köfte Menü twice with Köfte Classic (Knoblauch free, Ketchup 0.50, Käse 1.00), Salat
-- (+1 €) and Cola. The server prices it: (11.50 + 1.00 + 0.50 + 1.00) x 2 = 28.00 €. The menu price is shared by single
-- selling price, the salad weighing 4.00 - 1.00: Köfte 6.64, Salat 2.65, Cola 2.21. The line keeps the menu's name
-- and rate; the components follow their slots, each component's options follow it with parent_id. The VAT per rate
-- adds up to the total: 7 % = (6.64 + 0.50 + 2.65 + 1.00) x 2, 19 % = (2.21 + 1.00) x 2. A price the client sends is
-- ignored.
set role anon;
select bm.as_anon();
insert into bm.results values ('spec', bm.order(jsonb_build_array(
  bm.menu('{1101,1203,1301}', '[["0101","0102","0201"],[],[]]', 2) || '{"unit_price_cents": 1, "line_total_cents": 2}'))::text);
reset role;
do $$ declare r jsonb := (select value::jsonb from bm.results where name = 'spec'); i public.order_items; begin
 assert (r ->> 'totalCents')::int = 2800, 'total ' || r;
 select * into i from public.order_items where order_id = (r ->> 'orderId')::uuid;
 assert i.product_name = 'Köfte Menü' and i.tax_rate = 7 and i.unit_price_cents = 1400 and i.quantity = 2 and i.line_total_cents = 2800,
  format('line %s %s %s %s', i.product_name, i.tax_rate, i.unit_price_cents, i.line_total_cents);
 assert i.options = jsonb_build_array(
  jsonb_build_object('id', bm.i('1101'), 'name', 'Köfte Classic', 'group_id', bm.g('11'), 'product_id', bm.p('01'), 'price_delta_cents', 0, 'included_cents', 664, 'tax_rate', 7),
  jsonb_build_object('id', bm.i('0101'), 'name', 'Knoblauch', 'group_id', bm.g('01'), 'parent_id', bm.i('1101'), 'price_delta_cents', 0, 'tax_rate', 7),
  jsonb_build_object('id', bm.i('0102'), 'name', 'Ketchup', 'group_id', bm.g('01'), 'parent_id', bm.i('1101'), 'price_delta_cents', 50, 'tax_rate', 7),
  jsonb_build_object('id', bm.i('0201'), 'name', 'Käse', 'group_id', bm.g('02'), 'parent_id', bm.i('1101'), 'price_delta_cents', 100, 'tax_rate', 19),
  jsonb_build_object('id', bm.i('1203'), 'name', 'Salat', 'group_id', bm.g('12'), 'product_id', bm.p('13'), 'price_delta_cents', 100, 'included_cents', 265, 'tax_rate', 7),
  jsonb_build_object('id', bm.i('1301'), 'name', 'Cola', 'group_id', bm.g('13'), 'product_id', bm.p('21'), 'price_delta_cents', 0, 'included_cents', 221, 'tax_rate', 19)),
  'snapshot ' || i.options;
 assert r -> 'vatBreakdown' = '{"rates":[{"rate":7,"grossCents":2158,"netCents":2017,"vatCents":141},{"rate":19,"grossCents":642,"netCents":539,"vatCents":103}],"grossCents":2800,"netCents":2556,"vatCents":244}'::jsonb,
  'vat ' || (r -> 'vatBreakdown');
 assert public.order_vat_breakdown((r ->> 'orderId')::uuid) = r -> 'vatBreakdown', 'stored breakdown';
 raise notice 'PASS M-04 the spec menu is priced by the server (28.00 €), shared 6.64 / 2.65 / 2.21, VAT per rate adds up';
end $$;

-- M-05 the scout example without surcharges (Köfte Classic with Knoblauch, Pommes, Cola: 6.39 / 2.98 / 2.13), next to a
-- plain product and a menu of only the chosen slot order: the slot order decides the stored order, not the order of
-- option_ids; the plain line is unchanged (no menu keys).
set role anon;
select bm.as_anon();
insert into bm.results values ('scout', bm.order(jsonb_build_array(
  bm.menu('{1301,1101,1201}', '[[],["0101"],[]]'), bm.line(bm.p('01'), '{0101,0201}')))::text);
reset role;
do $$ declare r jsonb := (select value::jsonb from bm.results where name = 'scout'); v_menu jsonb; v_plain jsonb; begin
 select options into v_menu from public.order_items where order_id = (r ->> 'orderId')::uuid and product_id = bm.p('51');
 select options into v_plain from public.order_items where order_id = (r ->> 'orderId')::uuid and product_id = bm.p('01');
 assert (select jsonb_agg(jsonb_build_array(x ->> 'name', x -> 'included_cents', x -> 'parent_id') order by n) from jsonb_array_elements(v_menu) with ordinality o(x, n))
  = jsonb_build_array(jsonb_build_array('Köfte Classic', 639, null), jsonb_build_array('Knoblauch', null, bm.i('1101')),
    jsonb_build_array('Pommes', 298, null), jsonb_build_array('Cola', 213, null)), 'menu ' || v_menu;
 assert v_plain = jsonb_build_array(
  jsonb_build_object('id', bm.i('0101'), 'name', 'Knoblauch', 'group_id', bm.g('01'), 'price_delta_cents', 0, 'tax_rate', 7),
  jsonb_build_object('id', bm.i('0201'), 'name', 'Käse', 'group_id', bm.g('02'), 'price_delta_cents', 100, 'tax_rate', 19)), 'plain ' || v_plain;
 assert (r ->> 'totalCents')::int = 1150 + 850, 'total ' || r;
 assert r -> 'vatBreakdown' -> 'rates' = '[{"rate":7,"grossCents":1687,"netCents":1577,"vatCents":110},{"rate":19,"grossCents":313,"netCents":263,"vatCents":50}]'::jsonb,
  'vat ' || (r -> 'vatBreakdown');
 raise notice 'PASS M-05 the scout example (6.39 / 2.98 / 2.13) next to a plain product line that keeps its old shape';
end $$;

-- M-06 slot and component validation through the order RPC: every wrong choice is refused with its rule as hint.
set role anon;
select bm.as_anon();
insert into bm.results values
 ('no-side', bm.try_order(jsonb_build_array(bm.menu('{1101,1301}', '[["0101"],[]]')))),
 ('two-mains', bm.try_order(jsonb_build_array(bm.menu('{1101,1102,1201,1301}', '[["0101"],[],[],[]]')))),
 ('four-extras', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1401,1402,1402,1402}')))),
 ('meat-four-times', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1402,1402,1402,1402}')))),
 ('meat-twice', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1402,1402}')))),
 ('napkin', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1403}')))),
 ('menu-in-menu', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1404}')))),
 ('options-group-on-menu', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301,1501}')))),
 ('other-menu-slot', bm.try_order(jsonb_build_array(bm.menu('{1701,1201,1301}')))),
 ('foreign-slot', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1901}')))),
 ('slot-on-koefte', bm.try_order(jsonb_build_array(bm.line(bm.p('01'), '{0101,1601}')))),
 ('sauce-missing', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[[],[],[]]')))),
 ('sauce-missing-null', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}')))),
 ('sauce-on-fries', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301}', '[[],["0101"],[]]')))),
 ('slot-as-component-option', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","1201"],[],[]]')))),
 ('sauce-twice', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","0101"],[],[]]')))),
 ('components-short', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101"]]')))),
 ('components-object', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}') || '{"component_options":{"a":["x"]}}'))),
 ('components-not-uuid', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["kein-uuid"],[],[]]')))),
 ('components-on-plain', bm.try_order(jsonb_build_array(bm.line(bm.p('01'), '{0101}', '{"component_options":[["x"]]}')))),
 ('components-empty-on-plain', bm.try_order(jsonb_build_array(bm.line(bm.p('01'), '{0101}', '{"component_options":[]}')))),
 ('two-chili-mains', bm.try_order(jsonb_build_array(bm.menu('{1102,1102,1201,1301}'))));
reset role;
do $$ declare
  v_expected jsonb := '{
   "no-side": "ERR Product option requirements are not satisfied [option_too_few]",
   "two-mains": "ERR Product option requirements are not satisfied [option_too_many]",
   "four-extras": "ERR Product option requirements are not satisfied [option_too_many]",
   "meat-four-times": "ERR Product option requirements are not satisfied [option_option_quantity]",
   "napkin": "ERR Invalid product option [option_unknown]",
   "menu-in-menu": "ERR Invalid product option [option_unknown]",
   "options-group-on-menu": "ERR Invalid product option [option_unknown]",
   "other-menu-slot": "ERR Invalid product option [option_unknown]",
   "foreign-slot": "ERR Invalid product option [option_unknown]",
   "slot-on-koefte": "ERR Invalid product option [option_unknown]",
   "sauce-missing": "ERR Product option requirements are not satisfied [option_too_few]",
   "sauce-missing-null": "ERR Product option requirements are not satisfied [option_too_few]",
   "sauce-on-fries": "ERR Invalid product option [option_unknown]",
   "slot-as-component-option": "ERR Invalid product option [option_unknown]",
   "sauce-twice": "ERR Product option requirements are not satisfied [option_option_quantity]",
   "components-short": "ERR Invalid product option [option_component_mismatch]",
   "components-object": "ERR Invalid product option [option_component_mismatch]",
   "components-not-uuid": "ERR Invalid product option [option_unknown]",
   "components-on-plain": "ERR Invalid product option [option_component_mismatch]",
   "two-chili-mains": "ERR Product option requirements are not satisfied [option_option_quantity]"}'; k text; begin
 for k in select jsonb_object_keys(v_expected) loop
  assert (select value from bm.results where name = k) = v_expected ->> k, format('%s: %s', k, (select value from bm.results where name = k));
 end loop;
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'meat-twice') = 1150 + 600, 'extra meat twice';
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'components-empty-on-plain') = 750, 'empty component_options on a plain line';
 assert not exists (select 1 from public.orders o where o.tenant_id = bm.t('a') and o.total_cents = 0), 'a refused order was kept';
 raise notice 'PASS M-06 % wrong menu choices refused with their rule (slots, extras, nested menus, component options, shape)', (select count(*) from jsonb_object_keys(v_expected));
end $$;

-- M-07 sold out and listed: a sold-out drink leaves the slot (refused, the others still fine); a product that is only
-- sold as an option (is_available off) stays in the slot; a sold-out sauce of the köfte is refused as its option; the
-- menu itself sold out or unlisted is not orderable; a required slot without anything left makes the menu unorderable.
update public.products set is_sold_out = true where id in (bm.p('21'), bm.p('41'));
update public.products set is_available = false where id = bm.p('11');
set role anon;
select bm.as_anon();
insert into bm.results values
 ('cola-sold-out', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301}')))),
 ('fanta-fine', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1302}')))),
 ('config-without-cola', public.get_product_options_v1(bm.t('a'), bm.p('51'))::text),
 ('garlic-sold-out', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1302}', '[["0101"],[],[]]')))),
 ('ketchup-fine', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1302}', '[["0102"],[],[]]'))));
reset role;
update public.products set is_sold_out = false where id in (bm.p('21'), bm.p('41'));
update public.products set is_sold_out = true where id = bm.p('51');
set role anon;
select bm.as_anon();
insert into bm.results values ('menu-sold-out', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301}'))));
reset role;
update public.products set is_sold_out = false, is_available = false where id = bm.p('51');
set role anon;
select bm.as_anon();
insert into bm.results values ('menu-unlisted', bm.try_order(jsonb_build_array(bm.menu('{1102,1201,1301}'))));
reset role;
update public.products set is_available = true where id = bm.p('51');
update public.products set is_sold_out = true where id in (bm.p('01'), bm.p('02'), bm.p('03'));
set role anon;
select bm.as_anon();
insert into bm.results values ('mains-sold-out', bm.try_order(jsonb_build_array(bm.menu('{1201,1301}'))));
reset role;
update public.products set is_sold_out = false where id in (bm.p('01'), bm.p('02'), bm.p('03'));
update public.products set is_available = true where id = bm.p('11');
do $$ begin
 assert (select value from bm.results where name = 'cola-sold-out') = 'ERR Invalid product option [option_unknown]', 'sold-out cola';
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'fanta-fine') = 1150, 'fanta with unlisted fries';
 assert not exists (select 1 from jsonb_array_elements((select value::jsonb from bm.results where name = 'config-without-cola') -> 'items') i
  where i ->> 'id' = bm.i('1301')::text), 'sold-out cola still offered';
 assert exists (select 1 from jsonb_array_elements((select value::jsonb from bm.results where name = 'config-without-cola') -> 'items') i
  where i ->> 'id' = bm.i('1201')::text), 'fries sold only in menus not offered';
 assert (select value from bm.results where name = 'garlic-sold-out') = 'ERR Invalid product option [option_unknown]', 'sold-out sauce';
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'ketchup-fine') = 1150, 'ketchup (1 inklusive)';
 assert (select value from bm.results where name = 'menu-sold-out') = 'ERR A product is no longer available', 'sold-out menu';
 assert (select value from bm.results where name = 'menu-unlisted') = 'ERR A product is no longer available', 'unlisted menu';
 assert (select value from bm.results where name = 'mains-sold-out') = 'ERR Product option requirements are not satisfied [option_too_few]', 'no main left';
 raise notice 'PASS M-07 sold out leaves slots and component options, listed only as option stays, the menu itself follows its switches';
end $$;

-- M-08 allergens: the menu needs no declaration of its own (M-04 ordered it without one); a component without a
-- declaration blocks the order like an option.
set role anon;
select bm.as_anon();
insert into bm.results values ('undeclared-component', bm.try_order(jsonb_build_array(bm.menu('{1103,1201,1301}'))));
reset role;
do $$ begin
 assert not exists (select 1 from public.food_declarations where product_id = bm.p('51')), 'the menu has a declaration';
 assert (select value from bm.results where name = 'undeclared-component') = 'ERR allergen information missing: Köfte Mediterran',
  'undeclared component ' || (select value from bm.results where name = 'undeclared-component');
 raise notice 'PASS M-08 a menu needs no declaration of its own; each component and option needs one';
end $$;

-- M-09 tenants stay apart: no menu row, slot or slot option across tenants; another tenant's menu is not orderable
-- here and has no config here.
do $$ declare v_state text; begin
 begin
  insert into public.product_bundles(tenant_id, product_id) values (bm.t('a'), bm.p('91'));
  v_state := 'inserted';
 exception when foreign_key_violation then v_state := 'refused'; end;
 assert v_state = 'refused', 'menu row on another tenant''s product';
 begin
  insert into public.product_option_group_products(tenant_id, product_id, group_id) values (bm.t('a'), bm.p('51'), bm.g('19'));
  v_state := 'inserted';
 exception when foreign_key_violation then v_state := 'refused'; end;
 assert v_state = 'refused', 'slot of another tenant on a menu';
 begin
  insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, linked_product_id) values (bm.t('a'), bm.g('13'), 'Wasser B', 0, bm.p('91'));
  v_state := 'inserted';
 exception when foreign_key_violation then v_state := 'refused'; end;
 assert v_state = 'refused', 'another tenant''s product in a slot';
 assert public.product_menu_config(bm.t('a'), bm.p('92')) is null, 'menu config across tenants';
 raise notice 'PASS M-09 menus, slots and slot products stay within their tenant';
end $$;
set role anon;
select bm.as_anon();
insert into bm.results values
 ('foreign-menu', bm.try_order(jsonb_build_array(bm.menu('{1901}', null, 1, bm.p('92'))))),
 ('own-menu-b', bm.try_order(jsonb_build_array(bm.menu('{1901}', null, 1, bm.p('92'))), bm.t('b')));
reset role;
do $$ begin
 assert (select value from bm.results where name = 'foreign-menu') = 'ERR A product is no longer available', 'menu of B ordered at A';
 assert (select value from bm.results where name = 'own-menu-b') is not null and (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'own-menu-b') = 900,
  'menu B at B ' || (select value from bm.results where name = 'own-menu-b');
 raise notice 'PASS M-09b another tenant''s menu is not orderable here';
end $$;

-- M-10 read access: guests (and any signed-in shop customer) read the menu rows of listed products of an active tenant,
-- members all of their tenant's, a member of another tenant only what a guest sees; nobody writes them through the API.
update public.products set is_available = false where id = bm.p('52');
set role anon;
select bm.as_anon();
insert into bm.results values ('anon-menus', (select jsonb_agg(product_id order by product_id)::text from public.product_bundles));
reset role;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000104');
insert into bm.results values ('kitchen-menus', (select jsonb_agg(product_id order by product_id)::text from public.product_bundles where tenant_id = bm.t('a')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111');
insert into bm.results values ('owner-b-menus', (select jsonb_agg(product_id order by product_id)::text from public.product_bundles where tenant_id = bm.t('a')));
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
do $$ begin
 insert into public.product_bundles(tenant_id, product_id) values ('b0a20000-0000-4000-8000-00000000000a', 'b0a20000-0000-4000-8001-000000000001');
 insert into bm.results values ('owner-insert', 'inserted');
exception when insufficient_privilege then insert into bm.results values ('owner-insert', 'refused');
end $$;
reset role;
update public.products set is_available = true where id = bm.p('52');
do $$ begin
 assert (select value from bm.results where name = 'anon-menus')::jsonb = jsonb_build_array(bm.p('51'), bm.p('92')), 'guest ' || (select value from bm.results where name = 'anon-menus');
 assert (select value from bm.results where name = 'kitchen-menus')::jsonb = jsonb_build_array(bm.p('51'), bm.p('52')), 'kitchen';
 assert (select value from bm.results where name = 'owner-b-menus')::jsonb = jsonb_build_array(bm.p('51')), 'another tenant reads unlisted menus';
 assert (select value from bm.results where name = 'owner-insert') = 'refused', 'owner wrote a menu row directly';
 raise notice 'PASS M-10 guests read listed menus, members all of their own, nobody writes them through the API';
end $$;

-- M-11 loyalty (decision A3): a Köfte Classic in a menu earns no stamp on a card for the Köfte Classic; the Köfte
-- Classic on its own does. A menu as the free reward costs only its surcharges, its components share 0 €.
insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id)
values ('b0a20000-0000-4000-8005-000000000001', bm.t('a'), 'Köfte-Karte', 2, bm.p('51'));
insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id) values (bm.t('a'), 'b0a20000-0000-4000-8005-000000000001', bm.p('01'));
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000201');
insert into bm.results values ('c-menu', bm.order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101"],[],[]]')))::text);
reset role;
update public.orders set status = 'picked_up' where id = (select (value::jsonb ->> 'orderId')::uuid from bm.results where name = 'c-menu');
do $$ declare c public.loyalty_stamp_cards; v_customer uuid; begin
 select * into c from public.loyalty_stamp_cards where id = 'b0a20000-0000-4000-8005-000000000001';
 select id into v_customer from public.customers where tenant_id = bm.t('a') and auth_user_id = 'b0a20000-0000-4000-8000-000000000201';
 assert public.loyalty_card_stamps(c, v_customer) = 0, 'a component earned a stamp';
end $$;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000201');
insert into bm.results values
 ('c-koefte', bm.order(jsonb_build_array(bm.line(bm.p('01'), '{0101}') || '{"quantity": 2}'))::text);
reset role;
update public.orders set status = 'picked_up' where id = (select (value::jsonb ->> 'orderId')::uuid from bm.results where name = 'c-koefte');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000201');
insert into bm.results values
 ('c-reward', bm.order(jsonb_build_array(bm.menu('{1101,1203,1301}', '[["0101"],[],[]]') || '{"stamp_card_id": "b0a20000-0000-4000-8005-000000000001"}'))::text);
reset role;
do $$ declare c public.loyalty_stamp_cards; v_customer uuid; r jsonb := (select value::jsonb from bm.results where name = 'c-reward'); begin
 select * into c from public.loyalty_stamp_cards where id = 'b0a20000-0000-4000-8005-000000000001';
 select id into v_customer from public.customers where tenant_id = bm.t('a') and auth_user_id = 'b0a20000-0000-4000-8000-000000000201';
 assert (r ->> 'totalCents')::int = 100, 'reward menu with salad costs the surcharge ' || r;
 assert (select bool_and(coalesce((x ->> 'included_cents')::int, 0) = 0) from public.order_items i cross join lateral jsonb_array_elements(i.options) x
   where i.order_id = (r ->> 'orderId')::uuid), 'reward components share more than 0 €';
 assert r -> 'vatBreakdown' -> 'rates' = '[{"rate":7,"grossCents":100,"netCents":93,"vatCents":7}]'::jsonb, 'reward vat ' || (r -> 'vatBreakdown');
 assert public.loyalty_card_stamps(c, v_customer) = 0, 'stamps after the reward ' || public.loyalty_card_stamps(c, v_customer);
 raise notice 'PASS M-11 components earn no stamps, the product on its own does; a menu as reward costs only its surcharges';
end $$;

-- M-12 the slot of a whole category takes a new drink by itself, priced as included with its own rate (Chili, Reis,
-- Eistee: 6.57 / 2.46 / 2.47; Reis and Eistee have the same remainder, the cent goes to the higher rate).
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, sort_order)
values (bm.p('26'), bm.t('a'), bm.c('03'), 'Eistee', 'eistee', 300, 19, true, 6);
insert into public.food_declarations(tenant_id, product_id) values (bm.t('a'), bm.p('26'));
do $$ declare v_item uuid; r jsonb; begin
 select id into v_item from public.product_option_group_items where group_id = bm.g('13') and linked_product_id = bm.p('26');
 assert v_item is not null, 'the new drink is no option of the drinks slot';
 r := public.create_public_order_secure_v1(bm.t('a'), '{"name":"Gast","email":"gast@example.invalid","phone":"0"}', 'pickup', 'cash', null, null,
  jsonb_build_array(jsonb_build_object('product_id', bm.p('51'), 'option_ids', jsonb_build_array(bm.i('1102'), bm.i('1202'), v_item))));
 assert (r ->> 'totalCents')::int = 1150, 'menu with the new drink ' || r;
 assert (select x ->> 'included_cents' from public.order_items i cross join lateral jsonb_array_elements(i.options) x
   where i.order_id = (r ->> 'orderId')::uuid and x ->> 'name' = 'Eistee') = '247', 'eistee share (1150 * 300 / 1400, the tie with the rice goes to 19 %)';
 raise notice 'PASS M-12 a slot with a source category offers a new product of it by itself';
end $$;

-- M-13 the e-mail payload carries each line's options, so the e-mail lists a menu's components.
do $$ declare n record; v jsonb; begin
 select * into n from public.order_notification_outbox
  where order_id = (select (value::jsonb ->> 'orderId')::uuid from bm.results where name = 'spec') and event = 'order_placed';
 assert found, 'no order_placed notification';
 v := public.get_order_notification_payload_v1(n.id, n.dispatch_token);
 assert jsonb_array_length(v -> 'order' -> 'items' -> 0 -> 'options') = 6, 'payload options ' || (v -> 'order' -> 'items');
 assert v -> 'order' -> 'items' -> 0 -> 'options' -> 0 ->> 'included_cents' = '664', 'payload component ' || (v -> 'order' -> 'items' -> 0);
 raise notice 'PASS M-13 the e-mail payload carries the menu components';
end $$;
