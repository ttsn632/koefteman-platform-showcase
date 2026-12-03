-- Menus in the shop (202610222341, docs/MENUES.md) on the menu fixtures (../product_bundles/01_fixtures.sql). Each block
-- raises on failure and prints PASS on success. Calls as a guest run under that role and write their answers to
-- bm.results; the checks read them back as the test owner.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- S-01 grants: the shop reads its menus; the offer is internal; the confirmation stays callable by guests.
do $$ begin
 assert has_function_privilege('anon','public.get_storefront_menus_v1(uuid)','execute'),'the shop cannot read its menus';
 assert has_function_privilege('authenticated','public.get_storefront_menus_v1(uuid)','execute'),'customers cannot read the menus';
 assert not has_function_privilege('anon','public.menu_offer(jsonb,text)','execute'),'anon may run menu_offer';
 assert not has_function_privilege('authenticated','public.menu_offer(jsonb,text)','execute'),'authenticated may run menu_offer';
 assert has_function_privilege('anon','public.get_public_order_confirmation_v1(uuid,uuid,text)','execute'),'the payment return page lost its RPC';
 raise notice 'PASS S-01 storefront menus readable by the shop, the offer internal, the confirmation still callable';
end $$;

-- S-02 what the shop reads as a guest: the menus of tenant A in product order, each with the config the order RPC
-- prices with, the offer of its cheapest choice and one offer per main dish.
set role anon;
select bm.as_anon();
insert into bm.results values ('menus-a', public.get_storefront_menus_v1('b0a20000-0000-4000-8000-00000000000a')::text),
 ('menus-b', public.get_storefront_menus_v1('b0a20000-0000-4000-8000-00000000000b')::text);
reset role;
do $$ declare a jsonb := (select value::jsonb from bm.results where name = 'menus-a'); m jsonb; begin
 assert jsonb_array_length(a) = 2, format('two menus expected: %s', a);
 assert (select array_agg(x ->> 'productId' order by n) from jsonb_array_elements(a) with ordinality y(x, n)) = array[bm.p('51')::text, bm.p('52')::text], 'menus in product order';
 m := a -> 0;
 assert m -> 'config' = public.product_menu_config(bm.t('a'), bm.p('51')), 'the config is not the one the order RPC prices with';
 -- Cheapest choice: Köfte Classic (7.50) with its required sauce (Knoblauch, inklusive), Reis (3.00, no surcharge,
 -- cheaper than Pommes), Ayran (2.00, before Wasser).
 assert m -> 'offer' = jsonb_build_object('priceCents', 1150, 'singleCents', 1250, 'savingsCents', 100,
   'optionIds', jsonb_build_array(bm.i('1101'), bm.i('1202'), bm.i('1304')),
   'componentOptions', jsonb_build_array(jsonb_build_array(bm.i('0101')), '[]'::jsonb, '[]'::jsonb)), format('offer %s', m -> 'offer');
 assert (select jsonb_agg(jsonb_build_array(l ->> 'productId', l -> 'offer' -> 'priceCents', l -> 'offer' -> 'singleCents', l -> 'offer' -> 'savingsCents') order by n)
   from jsonb_array_elements(m -> 'leads') with ordinality y(l, n)) = jsonb_build_array(
   jsonb_build_array(bm.p('01'), 1150, 1250, 100), jsonb_build_array(bm.p('02'), 1150, 1300, 150), jsonb_build_array(bm.p('03'), 1150, 1350, 200)),
   format('leads %s', m -> 'leads');
 assert (a -> 1 -> 'offer' ->> 'savingsCents')::integer = 0, 'the Mini Menü costs what its Köfte Chili costs';
 assert (select value::jsonb from bm.results where name = 'menus-b') -> 0 ->> 'productId' = bm.p('92')::text
   and jsonb_array_length((select value::jsonb from bm.results where name = 'menus-b')) = 1, 'tenant B sees only its own menu';
 raise notice 'PASS S-02 guest reads the menus with config, cheapest offer (11.50 vs 12.50) and one offer per main dish';
end $$;

-- S-03 the offer follows the catalog: a sold-out product leaves the choice, a sold-out or unlisted menu and a suspended
-- tenant are not offered.
update public.products set is_sold_out = true where id = bm.p('12');
do $$ declare m jsonb := public.get_storefront_menus_v1(bm.t('a')) -> 0; begin
 assert m -> 'offer' ->> 'singleCents' = '1300' and m -> 'offer' -> 'optionIds' -> 1 = to_jsonb(bm.i('1201')::text), format('Reis sold out, Pommes next: %s', m -> 'offer');
 raise notice 'PASS S-03a a sold-out side dish leaves the offer (Pommes instead of Reis)';
end $$;
update public.products set is_sold_out = false where id = bm.p('12');
update public.products set is_sold_out = true where id = bm.p('51');
do $$ begin
 assert (select count(*) from jsonb_array_elements(public.get_storefront_menus_v1(bm.t('a'))) x where x ->> 'productId' = bm.p('51')::text) = 0, 'a sold-out menu is offered';
end $$;
update public.products set is_sold_out = false, is_available = false where id = bm.p('51');
do $$ begin
 assert (select count(*) from jsonb_array_elements(public.get_storefront_menus_v1(bm.t('a'))) x where x ->> 'productId' = bm.p('51')::text) = 0, 'a menu not in the shop is offered';
end $$;
update public.products set is_available = true where id = bm.p('51');
update public.tenants set is_active = false where id = bm.t('b');
do $$ begin
 assert public.get_storefront_menus_v1(bm.t('b')) = '[]'::jsonb, 'a suspended tenant offers menus';
 assert public.get_storefront_menus_v1(gen_random_uuid()) = '[]'::jsonb, 'an unknown tenant offers menus';
 raise notice 'PASS S-03b sold-out or unlisted menus and suspended tenants are not offered';
end $$;
update public.tenants set is_active = true where id = bm.t('b');

-- S-04 menu_offer itself: a lead that is not an option of the first slot, a slot that cannot be filled, no config.
do $$ declare c jsonb := public.product_menu_config(bm.t('a'), bm.p('51')); begin
 assert public.menu_offer(c, bm.i('1201')::text) is null, 'a side dish is not a main dish';
 assert public.menu_offer(c, 'nope') is null, 'an unknown lead';
 assert public.menu_offer(null) is null, 'no menu';
 assert public.menu_offer(jsonb_set(c, '{slots,groups,1,minSelections}', '5'), null) is null, 'a side slot needing 5 different units of 1 each cannot be filled';
 assert public.menu_offer(c, bm.i('1103')::text) ->> 'priceCents' = '1150' and public.menu_offer(c, bm.i('1103')::text) ->> 'singleCents' = '1350', 'the Mediterran lead';
 raise notice 'PASS S-04 menu_offer: wrong or unknown lead, unfillable slot and no config give no offer';
end $$;

-- S-05 the payment return page lists a menu's components: the confirmation's items carry their stored options.
select set_config('bm.order', (bm.order(jsonb_build_array(bm.menu(array['1101','1201','1301'], '[["0101"],[],[]]'::jsonb))) ->> 'orderId'), false);
insert into public.checkout_capabilities(order_id, tenant_id, token_hash, expires_at)
 values (current_setting('bm.order')::uuid, bm.t('a'), extensions.digest(repeat('c', 64), 'sha256'), now() + interval '15 minutes');
set role anon;
select bm.as_anon();
insert into bm.results values ('confirmation', public.get_public_order_confirmation_v1(current_setting('bm.order')::uuid, 'b0a20000-0000-4000-8000-00000000000a', repeat('c', 64))::text);
reset role;
do $$ declare c jsonb := (select value::jsonb from bm.results where name = 'confirmation'); o jsonb; begin
 o := c -> 'items' -> 0 -> 'options';
 assert c -> 'items' -> 0 ->> 'name' = 'Köfte Menü', format('confirmation %s', c);
 assert (select array_agg(x ->> 'name' order by n) from jsonb_array_elements(o) with ordinality y(x, n)) = array['Köfte Classic','Knoblauch','Pommes','Cola'], format('options %s', o);
 assert o -> 0 ? 'included_cents' and o -> 1 ->> 'parent_id' = bm.i('1101')::text, 'components and their options are not marked';
 assert (c ->> 'totalCents')::integer = 1150, 'total';
 raise notice 'PASS S-05 the confirmation lists the menu''s components with their options';
end $$;

-- S-06 a product's required options that cost extra are part of the offer (202610241001): the "Köfte XXL" (12.00 €)
-- with two Köfte Spezial (7.50, own group "Sauce": required, 1 to 2, nothing inklusive: Knoblauch 0.50, Ketchup 0.80)
-- and a drink. Shown is what the cheapest order costs: 12.00 + 2 x 0.50 = 13.00; without the sauces the order is refused.
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,sort_order) values
 (bm.p('04'),bm.t('a'),bm.c('01'),'Köfte Spezial','koefte-spezial',750,7,true,4),
 (bm.p('53'),bm.t('a'),bm.c('06'),'Köfte XXL','koefte-xxl',1200,7,true,3);
insert into public.product_bundles(tenant_id,product_id) values (bm.t('a'),bm.p('53'));
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,sort_order) values
 (bm.g('03'),bm.t('a'),'Sauce','options',1,2,true,0,3),
 (bm.g('18'),bm.t('a'),'Köfte','bundle_slot',2,2,true,0,18),
 (bm.g('20'),bm.t('a'),'Getränk XXL','bundle_slot',1,1,true,0,20);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (bm.i('0301'),bm.t('a'),bm.g('03'),'Ketchup',0,bm.p('42'),80,1,1),
 (bm.i('0302'),bm.t('a'),bm.g('03'),'Knoblauch',0,bm.p('41'),null,1,2),
 (bm.i('1801'),bm.t('a'),bm.g('18'),'Köfte Spezial',0,bm.p('04'),null,2,1),
 (bm.i('2001'),bm.t('a'),bm.g('20'),'Cola',0,bm.p('21'),null,1,1),
 (bm.i('2002'),bm.t('a'),bm.g('20'),'Ayran',0,bm.p('24'),null,1,2);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 (bm.t('a'),bm.p('04'),bm.g('03'),1),(bm.t('a'),bm.p('53'),bm.g('18'),1),(bm.t('a'),bm.p('53'),bm.g('20'),2);
do $$ declare m jsonb := (select x from jsonb_array_elements(public.get_storefront_menus_v1(bm.t('a'))) x where x ->> 'productId' = bm.p('53')::text);
  sel jsonb; q jsonb; bare jsonb; dear jsonb; begin
 -- Cheapest: 2 x Köfte Spezial each with Knoblauch (0.50, cheaper than Ketchup 0.80), Ayran (2.00, cheaper than Cola).
 assert m -> 'offer' = jsonb_build_object('priceCents', 1300, 'singleCents', 1800, 'savingsCents', 500,
   'optionIds', jsonb_build_array(bm.i('1801'), bm.i('1801'), bm.i('2002')),
   'componentOptions', jsonb_build_array(jsonb_build_array(bm.i('0302')), jsonb_build_array(bm.i('0302')), '[]'::jsonb)),
   format('XXL offer %s', m -> 'offer');
 assert m -> 'leads' -> 0 -> 'offer' -> 'priceCents' = '1300' and m -> 'leads' -> 0 -> 'offer' -> 'savingsCents' = '500', format('XXL lead %s', m -> 'leads');
 -- The shown price is what quote_cart_v1 charges for that choice ...
 sel := jsonb_build_object('product_id', bm.p('53'), 'quantity', 1, 'option_ids', m -> 'offer' -> 'optionIds',
   'component_options', m -> 'offer' -> 'componentOptions');
 q := public.quote_cart_v1(bm.t('a'), '{}'::jsonb, jsonb_build_array(sel));
 assert (q ->> 'ok')::boolean and (q ->> 'totalCents')::integer = (m -> 'offer' ->> 'priceCents')::integer, format('quote %s', q);
 -- ... without the sauces the menu cannot be ordered (the old 12.00) ...
 bare := public.quote_cart_v1(bm.t('a'), '{}'::jsonb, jsonb_build_array(sel || jsonb_build_object('component_options', '[[],[],[]]'::jsonb)));
 assert not (bare ->> 'ok')::boolean and bare -> 'error' ->> 'code' = 'option_too_few', format('without sauces %s', bare);
 -- ... and any other choice costs at least as much.
 dear := public.quote_cart_v1(bm.t('a'), '{}'::jsonb, jsonb_build_array(jsonb_build_object('product_id', bm.p('53'), 'quantity', 1,
   'option_ids', jsonb_build_array(bm.i('1801'), bm.i('1801'), bm.i('2001')),
   'component_options', jsonb_build_array(jsonb_build_array(bm.i('0301')), jsonb_build_array(bm.i('0302')), '[]'::jsonb))));
 assert (dear ->> 'totalCents')::integer > 1300, format('dearer choice %s', dear);
 raise notice 'PASS S-06 Köfte XXL shows 13.00 (Du sparst 5.00), what quote_cart_v1 charges for its cheapest choice; 12.00 without sauces is refused';
end $$;
-- A slot option without paid required options is cheaper than one with them at the same surcharge.
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (bm.i('1802'),bm.t('a'),bm.g('18'),'Köfte Chili',0,bm.p('02'),null,2,2);
do $$ declare o jsonb := public.menu_offer(public.product_menu_config(bm.t('a'), bm.p('53'))); begin
 assert o -> 'optionIds' = jsonb_build_array(bm.i('1802'), bm.i('1802'), bm.i('2002')) and o -> 'priceCents' = '1200'
   and o -> 'singleCents' = '1800', format('Köfte Chili x2 expected: %s', o);
 assert public.menu_offer(public.product_menu_config(bm.t('a'), bm.p('53')), bm.i('1801')::text) -> 'priceCents' = '1250', 'the Spezial lead pays its sauce';
 raise notice 'PASS S-06b the slot takes the option whose surcharge plus required options cost least';
end $$;
delete from public.product_option_group_items where id = bm.i('1802');

-- S-07 cheapest_required_options itself; menus without paid required options keep their offer.
do $$ declare c jsonb := jsonb_build_object('groups', jsonb_build_array(jsonb_build_object('id', 'g', 'minSelections', 2, 'maxSelections', 3,
    'isRequired', true, 'freeSelectionCount', 1)), 'items', jsonb_build_array(
    jsonb_build_object('id', 'a', 'groupId', 'g', 'chargeCents', 50, 'maxQuantity', 1),
    jsonb_build_object('id', 'b', 'groupId', 'g', 'chargeCents', 80, 'maxQuantity', 1),
    jsonb_build_object('id', 'c', 'groupId', 'g', 'chargeCents', 120, 'maxQuantity', 1))); begin
 assert public.cheapest_required_options(c) = '{"optionIds": ["b", "a"], "chargeCents": 50}', format('two of three, one inklusive: %s', public.cheapest_required_options(c));
 assert public.cheapest_required_options(jsonb_set(c, '{groups,0,minSelections}', '4')) is null, 'four units of three options';
 assert public.cheapest_required_options(jsonb_set(c, '{groups,0,isRequired}', 'false') #- '{groups,0,minSelections}') = '{"optionIds": [], "chargeCents": 0}', 'an optional group';
 assert public.cheapest_required_options('{}'::jsonb) = '{"optionIds": [], "chargeCents": 0}', 'no options';
 -- The Mini Menü (Köfte Chili, no options) is priced as before.
 assert public.menu_offer(public.product_menu_config(bm.t('a'), bm.p('52'))) = jsonb_build_object('priceCents', 800, 'singleCents', 800,
   'savingsCents', 0, 'optionIds', jsonb_build_array(bm.i('1701')), 'componentOptions', '[[]]'::jsonb), 'Mini Menü';
 -- A required paid sauce the lead cannot satisfy leaves no offer for that lead.
 update public.product_option_group_items set is_active = false where group_id = bm.g('03');
 assert (select x -> 'offer' from jsonb_array_elements(public.get_storefront_menus_v1(bm.t('a'))) x where x ->> 'productId' = bm.p('53')::text) = 'null',
   'a menu whose Köfte cannot get its required sauce has no offer';
 update public.product_option_group_items set is_active = true where group_id = bm.g('03');
 raise notice 'PASS S-07 cheapest_required_options; menus without paid required options unchanged; unsatisfiable options leave no offer';
end $$;
update public.products set is_available = false where id = bm.p('53');
