-- Upselling (202610231601, docs/UPSELLING.md) on the menu fixtures (../product_bundles/01_fixtures.sql). Each block raises
-- on failure and prints PASS on success. Shop calls run as a guest and write their answers to bm.results; admin calls
-- run as the members of the fixtures; the checks read everything back as the test owner.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- The Knoblauch sauce is preselected, so a Köfte Classic can be priced with its preselected options.
update public.product_option_group_items set default_selected = true where id = bm.i('0101');
create function bm.up(p_name text, p_step text, p_items jsonb, p_product uuid default null,
  p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns void language sql as $$
 insert into bm.results values (p_name, coalesce(public.get_upsell_suggestion_v1(p_tenant, p_step, p_items, p_product)::text, 'null')) $$;
create function bm.accept(p_name text, p_impression text, p_item jsonb,
  p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns void language sql as $$
 insert into bm.results values (p_name, public.accept_upsell_suggestion_v1(p_tenant, p_impression::uuid, p_item)::text) $$;
create function bm.r(p_name text) returns jsonb language sql as $$ select value::jsonb from bm.results where name = p_name $$;
grant execute on function bm.up(text, text, jsonb, uuid, uuid), bm.accept(text, text, jsonb, uuid), bm.r(text) to anon, authenticated;
create function bm.owner() returns void language sql as $$ select bm.as_user('b0a20000-0000-4000-8000-000000000101') $$;
-- The rule of tenant A that the migration (here: the tenant trigger) created.
create function bm.menu_rule() returns uuid language sql as $$
 select id from public.upsell_rules where tenant_id = 'b0a20000-0000-4000-8000-00000000000a' and name = 'Zum Menü machen' $$;

-- U-01 grants: the shop asks and accepts; rules, numbers and helpers are for owners and admins only.
do $$ begin
 assert has_function_privilege('anon','public.get_upsell_suggestion_v1(uuid,text,jsonb,uuid)','execute'),'the shop cannot ask for a suggestion';
 assert has_function_privilege('anon','public.accept_upsell_suggestion_v1(uuid,uuid,jsonb)','execute'),'the shop cannot accept a suggestion';
 assert has_function_privilege('authenticated','public.get_upsell_suggestion_v1(uuid,text,jsonb,uuid)','execute'),'customers cannot ask';
 assert not has_function_privilege('anon','public.get_upsell_rules_v1(uuid)','execute'),'anon may read the rules';
 assert not has_function_privilege('anon','public.save_upsell_rule_v1(uuid,jsonb,text)','execute'),'anon may save a rule';
 assert not has_function_privilege('anon','public.delete_upsell_rule_v1(uuid,uuid,text)','execute'),'anon may delete a rule';
 assert not has_function_privilege('anon','public.set_upsell_enabled_v1(uuid,boolean,text)','execute'),'anon may switch upselling';
 assert not has_function_privilege('authenticated','public.upsell_product_offer(uuid,uuid,uuid[])','execute'),'the product offer is internal';
 assert not has_function_privilege('authenticated','public.upsell_product_quote(uuid,uuid)','execute'),'the product quote is internal';
 assert not has_function_privilege('authenticated','public.upsell_menu_offer(uuid,uuid,uuid)','execute'),'the menu offer is internal';
 assert not has_function_privilege('authenticated','public.upsell_rule_snapshot(uuid)','execute'),'the snapshot is internal';
 assert not has_table_privilege('anon','public.upsell_rules','select'),'anon reads rules';
 assert not has_table_privilege('anon','public.upsell_impressions','select'),'anon reads impressions';
 assert not has_table_privilege('authenticated','public.upsell_rules','insert'),'members write rules directly';
 assert not has_table_privilege('authenticated','public.upsell_impressions','update'),'members write impressions directly';
 assert not has_table_privilege('authenticated','public.upsell_settings','update'),'members write the switch directly';
 raise notice 'PASS U-01 the shop asks and accepts; rules, numbers and helpers are for owners and admins';
end $$;

-- U-02 every tenant has the rule "Zum Menü machen" (product window, every product, best menu) and upselling is on.
do $$ begin
 assert (select count(*) from public.upsell_rules where tenant_id in (bm.t('a'), bm.t('b')) and name = 'Zum Menü machen'
   and step = 'product' and trigger_product_id is null and trigger_category_id is null and suggest_product_id is null and is_active) = 2,
   'the default rule is missing';
 assert not exists (select 1 from public.upsell_settings where tenant_id in (bm.t('a'), bm.t('b'))), 'no switch row means on';
 raise notice 'PASS U-02 every tenant starts with the rule "Zum Menü machen", upselling on';
end $$;

-- U-03 product window: the menu with the largest saving for the product, priced by the menu offer; one impression each.
set role anon; select bm.as_anon();
select bm.up('p-classic', 'product', '[]', bm.p('01')), bm.up('p-chili', 'product', '[]', bm.p('02')),
 bm.up('p-ayran', 'product', '[]', bm.p('24')), bm.up('p-none', 'product', '[]', null),
 bm.up('p-other', 'product', '[]', bm.p('91'));
reset role;
do $$ declare c jsonb := bm.r('p-classic'); h jsonb := bm.r('p-chili'); begin
 assert c ->> 'kind' = 'menu' and c ->> 'productId' = bm.p('51')::text and (c ->> 'priceCents')::integer = 1150
   and (c ->> 'savingsCents')::integer = 100 and c ->> 'leadItemId' = bm.i('1101')::text and (c ->> 'needsOptions')::boolean
   and c ->> 'step' = 'product' and c ->> 'ruleId' = bm.menu_rule()::text and c ->> 'productName' = 'Köfte Menü', format('classic %s', c);
 -- Köfte Chili starts the Köfte Menü (saves 1.50) and the Mini Menü (saves nothing): the Köfte Menü.
 assert h ->> 'productId' = bm.p('51')::text and (h ->> 'savingsCents')::integer = 150 and h ->> 'leadItemId' = bm.i('1102')::text, format('chili %s', h);
 assert bm.r('p-ayran') = 'null'::jsonb and bm.r('p-none') = 'null'::jsonb, 'a product in no menu, or none, gets no menu';
 assert bm.r('p-other') = 'null'::jsonb, 'a product of tenant B is no subject in tenant A';
 assert (select count(*) from public.upsell_impressions where tenant_id = bm.t('a')) = 2
   and (select price_cents from public.upsell_impressions where id = (c ->> 'impressionId')::uuid) = 1150
   and (select product_id from public.upsell_impressions where id = (c ->> 'impressionId')::uuid) = bm.p('51'),
   'one impression per suggestion given, with its server price';
 raise notice 'PASS U-03 product window: best menu per product (Köfte Menü 11.50, saves 1.00 / 1.50), one impression each';
end $$;

-- Rules of the owner of A for the other steps (U-04 to U-07). The admin RPC is tested in U-09.
select bm.owner(); set role authenticated;
select set_config('bm.rule_mini', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Chili als Mini', 'step', 'product',
  'triggerProductId', bm.p('02'), 'suggestProductId', bm.p('52'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
select set_config('bm.rule_ayran', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Ayran zur Köfte', 'step', 'add',
  'headline', 'Dazu ein Ayran?', 'triggerCategoryId', bm.c('01'), 'suggestProductId', bm.p('24'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
select set_config('bm.rule_cola', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Cola zur Chili', 'step', 'add',
  'triggerProductId', bm.p('02'), 'suggestProductId', bm.p('21'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
select set_config('bm.rule_mediterran', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Mediterran', 'step', 'cart',
  'suggestProductId', bm.p('03'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
select set_config('bm.rule_classic', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Köfte zu Getränken', 'step', 'cart',
  'triggerCategoryId', bm.c('03'), 'suggestProductId', bm.p('01'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
select set_config('bm.rule_pommes', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('name', 'Pommes vor dem Bezahlen', 'step', 'checkout',
  'suggestProductId', bm.p('11'), 'isActive', true), 'admin_ui') ->> 'savedId', false);
reset role;

-- U-04 a rule for the product beats the default rule: Köfte Chili now suggests the Mini Menü.
set role anon; select bm.as_anon();
select bm.up('p-chili-mini', 'product', '[]', bm.p('02'));
reset role;
do $$ declare h jsonb := bm.r('p-chili-mini'); begin
 assert h ->> 'productId' = bm.p('52')::text and (h ->> 'priceCents')::integer = 800 and h ->> 'ruleId' = current_setting('bm.rule_mini'), format('mini %s', h);
 raise notice 'PASS U-04 a rule for the product (Chili -> Mini Menü 8.00) goes before the rule for every product';
end $$;

-- U-05 on adding: product rule before category rule; price from price_cart; what is in the cart or just added is not
-- suggested.
set role anon; select bm.as_anon();
select bm.up('a-classic', 'add', jsonb_build_array(bm.line(bm.p('01'), array['0101'])), bm.p('01')),
 bm.up('a-chili', 'add', jsonb_build_array(bm.line(bm.p('02'))), bm.p('02')),
 bm.up('a-classic-ayran', 'add', jsonb_build_array(bm.line(bm.p('24')), bm.line(bm.p('01'), array['0101'])), bm.p('01')),
 bm.up('a-pommes', 'add', jsonb_build_array(bm.line(bm.p('11'))), bm.p('11'));
reset role;
do $$ declare a jsonb := bm.r('a-classic'); begin
 assert a ->> 'kind' = 'product' and a ->> 'productId' = bm.p('24')::text and (a ->> 'priceCents')::integer = 200
   and not (a ->> 'needsOptions')::boolean and a ->> 'headline' = 'Dazu ein Ayran?' and a ->> 'productName' = 'Ayran', format('ayran %s', a);
 assert bm.r('a-chili') ->> 'productId' = bm.p('21')::text and (bm.r('a-chili') ->> 'priceCents')::integer = 250
   and bm.r('a-chili') -> 'headline' = 'null'::jsonb, format('the product rule (Cola) goes first: %s', bm.r('a-chili'));
 assert bm.r('a-classic-ayran') = 'null'::jsonb, 'Ayran is in the cart already';
 assert bm.r('a-pommes') = 'null'::jsonb, 'no rule for side dishes';
 raise notice 'PASS U-05 on adding: Ayran 2.00 for the category, Cola 2.50 for the Chili, nothing that is in the cart';
end $$;

-- U-06 cart and checkout: rules match any product in the cart and its category; a product without allergen
-- declaration (Mediterran) is skipped; a product with required options is priced with its preselected options.
set role anon; select bm.as_anon();
select bm.up('c-cola', 'cart', jsonb_build_array(bm.line(bm.p('21')))),
 bm.up('c-pommes', 'cart', jsonb_build_array(bm.line(bm.p('11')))),
 bm.up('c-empty', 'cart', '[]'),
 bm.up('k-ayran', 'checkout', jsonb_build_array(bm.line(bm.p('24')))),
 bm.up('k-pommes', 'checkout', jsonb_build_array(bm.line(bm.p('11'))));
reset role;
do $$ declare c jsonb := bm.r('c-cola'); begin
 assert c ->> 'productId' = bm.p('01')::text and (c ->> 'priceCents')::integer = 750 and (c ->> 'needsOptions')::boolean,
   format('Köfte Classic with Knoblauch preselected: %s', c);
 assert bm.r('c-pommes') = 'null'::jsonb, 'the rule for every product suggests the Mediterran, which has no allergen declaration';
 assert bm.r('c-empty') = 'null'::jsonb, 'an empty cart gets nothing';
 assert bm.r('k-ayran') ->> 'productId' = bm.p('11')::text and (bm.r('k-ayran') ->> 'priceCents')::integer = 350, 'Pommes before paying';
 assert bm.r('k-pommes') = 'null'::jsonb, 'Pommes already in the cart';
 raise notice 'PASS U-06 cart and checkout: category of a cart product, preselected options, no undeclared product, nothing twice';
end $$;

-- U-07 the switches: a rule switched off, a sold-out product, upselling switched off (for A only), a suspended tenant.
update public.products set is_sold_out = true where id = bm.p('24');
update public.upsell_rules set is_active = false where id = current_setting('bm.rule_pommes')::uuid;
set role anon; select bm.as_anon();
select bm.up('s-sold-out', 'add', jsonb_build_array(bm.line(bm.p('01'), array['0101'])), bm.p('01')),
 bm.up('s-rule-off', 'checkout', jsonb_build_array(bm.line(bm.p('24'))));
reset role;
update public.products set is_sold_out = false where id = bm.p('24');
update public.upsell_rules set is_active = true where id = current_setting('bm.rule_pommes')::uuid;
insert into public.upsell_settings(tenant_id, is_enabled) values (bm.t('a'), false);
set role anon; select bm.as_anon();
select bm.up('s-off-product', 'product', '[]', bm.p('01')), bm.up('s-off-add', 'add', '[]', bm.p('01')),
 bm.up('s-other-tenant', 'product', '[]', bm.p('91'), bm.t('b'));
reset role;
delete from public.upsell_settings where tenant_id = bm.t('a');
update public.tenants set is_active = false where id = bm.t('a');
set role anon; select bm.as_anon();
select bm.up('s-suspended', 'product', '[]', bm.p('01'));
reset role;
update public.tenants set is_active = true where id = bm.t('a');
do $$ declare v text; begin
 assert bm.r('s-sold-out') = 'null'::jsonb, 'a sold-out Ayran is suggested';
 assert bm.r('s-rule-off') = 'null'::jsonb, 'a rule switched off is used';
 assert bm.r('s-off-product') = 'null'::jsonb and bm.r('s-off-add') = 'null'::jsonb, 'upselling switched off still suggests';
 assert bm.r('s-other-tenant') ->> 'productId' = bm.p('92')::text, 'switching off A switched off B (Menü B starts with Wasser B)';
 assert bm.r('s-suspended') = 'null'::jsonb, 'a suspended tenant suggests';
 begin perform public.get_upsell_suggestion_v1(bm.t('a'), 'banner', '[]', null); v := 'no error';
 exception when others then get stacked diagnostics v = pg_exception_hint; end;
 assert v = 'upsell_step_invalid', format('unknown step: %s', v);
 begin perform public.get_upsell_suggestion_v1(bm.t('a'), 'cart', '{"a":1}', null); v := 'no error';
 exception when others then get stacked diagnostics v = pg_exception_hint; end;
 assert v = 'upsell_cart_invalid', format('cart not an array: %s', v);
 raise notice 'PASS U-07 rule off, sold out, upselling off and suspended tenant give no suggestion; bad input is refused';
end $$;

-- U-08 accepting: once per impression, only the suggested product, priced by price_cart; a menu counts what it costs
-- more than its main dish with that dish's options.
set role anon; select bm.as_anon();
select bm.up('x-add', 'add', jsonb_build_array(bm.line(bm.p('01'), array['0101'])), bm.p('01')),
 bm.up('x-menu', 'product', '[]', bm.p('01')), bm.up('x-wrong', 'add', jsonb_build_array(bm.line(bm.p('01'), array['0101'])), bm.p('01'));
select bm.accept('x-add-1', bm.r('x-add') ->> 'impressionId', bm.line(bm.p('24')) || '{"quantity": 3}'),
 bm.accept('x-add-2', bm.r('x-add') ->> 'impressionId', bm.line(bm.p('24'))),
 bm.accept('x-wrong-product', bm.r('x-wrong') ->> 'impressionId', bm.line(bm.p('21'))),
 bm.accept('x-wrong-tenant', bm.r('x-wrong') ->> 'impressionId', bm.line(bm.p('24')), bm.t('b')),
 bm.accept('x-unknown', gen_random_uuid()::text, bm.line(bm.p('24'))),
 bm.accept('x-menu-accept', bm.r('x-menu') ->> 'impressionId', bm.menu(array['1101','1202','1304'], '[["0101","0102"],[],[]]'::jsonb));
reset role;
do $$ begin
 assert bm.r('x-add-1') = '{"accepted": true}'::jsonb, format('accept %s', bm.r('x-add-1'));
 assert bm.r('x-add-2') = '{"accepted": false}'::jsonb, 'accepted twice';
 assert bm.r('x-wrong-product') = '{"accepted": false}'::jsonb, 'Cola accepted for an Ayran suggestion';
 assert bm.r('x-wrong-tenant') = '{"accepted": false}'::jsonb, 'accepted for another tenant';
 assert bm.r('x-unknown') = '{"accepted": false}'::jsonb, 'an unknown impression accepted';
 assert bm.r('x-menu-accept') = '{"accepted": true}'::jsonb, format('menu %s', bm.r('x-menu-accept'));
 -- One Ayran (2.00) whatever the quantity sent.
 assert (select extra_cents from public.upsell_impressions where id = (bm.r('x-add') ->> 'impressionId')::uuid) = 200, 'Ayran extra';
 -- Köfte Menü with Köfte Classic (Knoblauch, Ketchup +0.50), Reis, Ayran = 12.00; Köfte Classic with the same sauces 8.00.
 assert (select extra_cents from public.upsell_impressions where id = (bm.r('x-menu') ->> 'impressionId')::uuid) = 400, 'menu extra';
 assert (select accepted_at is null and extra_cents is null from public.upsell_impressions where id = (bm.r('x-wrong') ->> 'impressionId')::uuid), 'wrong product counted';
 update public.upsell_impressions set shown_at = now() - interval '2 days' where id = (bm.r('x-wrong') ->> 'impressionId')::uuid;
 assert public.accept_upsell_suggestion_v1(bm.t('a'), (bm.r('x-wrong') ->> 'impressionId')::uuid, bm.line(bm.p('24'))) = '{"accepted": false}'::jsonb,
   'a suggestion shown two days ago accepted';
 raise notice 'PASS U-08 accepted once, only the suggested product, Ayran +2.00, Köfte Menü +4.00 over its Köfte';
end $$;

-- U-09 the admin RPCs: owners and admins of the tenant only, checked like the database, audited, with the numbers.
select bm.owner(); set role authenticated;
insert into bm.results values ('admin', public.get_upsell_rules_v1(bm.t('a'))::text);
reset role;
do $$ declare a jsonb := bm.r('admin'); r jsonb; begin
 assert (a ->> 'canEdit')::boolean and (a ->> 'isEnabled')::boolean, format('admin %s', a - 'rules');
 assert (select array_agg(x ->> 'name' order by n) from jsonb_array_elements(a -> 'rules') with ordinality y(x, n)) = array[
   'Chili als Mini', 'Zum Menü machen', 'Cola zur Chili', 'Ayran zur Köfte', 'Köfte zu Getränken', 'Mediterran', 'Pommes vor dem Bezahlen'],
   format('rules in step order, then as the shop tries them: %s', a -> 'rules');
 select x into r from jsonb_array_elements(a -> 'rules') x where x ->> 'name' = 'Zum Menü machen';
 -- Shown: Classic, Chili (U-03) and x-menu; accepted: x-menu (+4.00).
 assert (r ->> 'shown')::integer = 3 and (r ->> 'accepted')::integer = 1 and (r ->> 'extraCents')::integer = 400, format('menu numbers %s', r);
 select x into r from jsonb_array_elements(a -> 'rules') x where x ->> 'name' = 'Ayran zur Köfte';
 assert (r ->> 'shown')::integer = 3 and (r ->> 'accepted')::integer = 1 and (r ->> 'extraCents')::integer = 200
   and r ->> 'headline' = 'Dazu ein Ayran?' and r ->> 'triggerCategoryId' = bm.c('01')::text and r ->> 'suggestProductId' = bm.p('24')::text
   and r ->> 'step' = 'add' and (r ->> 'isActive')::boolean, format('ayran numbers %s', r);
 raise notice 'PASS U-09a the owner reads the rules in order with shown, accepted and extra revenue';
end $$;

create function bm.try_admin(p_call text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_call; return 'ok';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ' ' || v_message;
end $$;
grant execute on function bm.try_admin(text) to authenticated;
select bm.owner(); set role authenticated;
insert into bm.results
select 'refusal-' || n, to_jsonb(bm.try_admin(c))::text from (values
 (1, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('51')::text))),
 (2, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"product","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('24')::text))),
 (3, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"cart","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('91')::text))),
 (4, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"cart","triggerCategoryId":%s,"suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.c('09')::text), to_jsonb(bm.p('24')::text))),
 (5, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"cart","isActive":true}', 'admin_ui')$q$, bm.t('a'))),
 (6, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"banner","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('24')::text))),
 (7, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","triggerProductId":%s,"triggerCategoryId":%s,"suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('01')::text), to_jsonb(bm.c('01')::text), to_jsonb(bm.p('24')::text))),
 (8, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","triggerProductId":%s,"suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('24')::text), to_jsonb(bm.p('24')::text))),
 (9, format($q$select public.save_upsell_rule_v1(%L, '{"id":%s,"name":"x","step":"add","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(gen_random_uuid()::text), to_jsonb(bm.p('24')::text))),
 (10, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"product","triggerProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('51')::text))),
 (11, format($q$select public.get_upsell_rules_v1(%L)$q$, bm.t('b'))),
 (12, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","suggestProductId":%s,"isActive":true}', 'banner')$q$, bm.t('a'), to_jsonb(bm.p('24')::text))),
 (13, format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","suggestProductId":%s,"isActive":true,"price":1}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('24')::text)))
) v(n, c);
reset role;
select bm.as_user('b0a20000-0000-4000-8000-000000000103'); set role authenticated;
insert into bm.results values
 ('refusal-staff-read', to_jsonb(bm.try_admin(format('select public.get_upsell_rules_v1(%L)', bm.t('a'))))::text),
 ('refusal-staff-save', to_jsonb(bm.try_admin(format($q$select public.set_upsell_enabled_v1(%L, false, 'admin_ui')$q$, bm.t('a'))))::text),
 ('staff-rows', (select count(*) from public.upsell_rules)::text);
reset role;
select bm.as_user('b0a20000-0000-4000-8000-000000000111'); set role authenticated;
insert into bm.results values
 ('refusal-owner-b', to_jsonb(bm.try_admin(format($q$select public.delete_upsell_rule_v1(%L, %L, 'admin_ui')$q$, bm.t('a'), current_setting('bm.rule_ayran'))))::text),
 ('owner-b-rows', (select count(*) from public.upsell_rules)::text);
reset role;
do $$ declare e text; begin
 for e in select n || ' ' || (bm.r('refusal-' || n) #>> '{}') from generate_series(1, 13) n
   where (bm.r('refusal-' || n) #>> '{}') not like case n when 1 then '22023 menu not allowed' when 2 then '22023 not a menu'
     when 3 then '22023 unknown product' when 4 then '22023 unknown category' when 5 then '22023 invalid upsell rule'
     when 6 then '22023 invalid upsell rule' when 7 then '22023 invalid upsell rule' when 8 then '22023 invalid upsell rule'
     when 9 then 'P0002 upsell rule not found' when 10 then '22023 menu not allowed' when 11 then '42501 %'
     when 12 then '22023 Invalid source' else '22023 invalid upsell rule' end
 loop raise exception 'refusal %', e; end loop;
 assert bm.r('refusal-staff-read') #>> '{}' like '42501 %' and bm.r('refusal-staff-save') #>> '{}' like '42501 %', 'staff manages upselling';
 assert bm.r('staff-rows') = '0'::jsonb, 'staff reads the rules';
 assert bm.r('refusal-owner-b') #>> '{}' like '42501 %', 'the owner of B deletes a rule of A';
 assert bm.r('owner-b-rows') = '1'::jsonb, 'the owner of B reads only the rule of B';
 assert exists (select 1 from public.upsell_rules where id = current_setting('bm.rule_ayran')::uuid), 'the rule of A is gone';
 raise notice 'PASS U-09b refusals: menu as add-on, product as menu, other tenant''s product or category, bad shape, roles';
end $$;

-- U-09c switches and deletion are audited; saving without a change writes no audit row; at most 50 rules.
select bm.owner(); set role authenticated;
select public.set_upsell_enabled_v1(bm.t('a'), false, 'admin_ui'), public.set_upsell_enabled_v1(bm.t('a'), false, 'ai');
select public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('id', current_setting('bm.rule_cola'), 'name', 'Cola zur Chili', 'step', 'add',
  'triggerProductId', bm.p('02'), 'suggestProductId', bm.p('21'), 'isActive', true), 'api');
select public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('id', current_setting('bm.rule_cola'), 'name', 'Cola zur Chili', 'step', 'add',
  'triggerProductId', bm.p('02'), 'suggestProductId', bm.p('21'), 'isActive', false), 'api');
insert into bm.results values ('after-delete', public.delete_upsell_rule_v1(bm.t('a'), current_setting('bm.rule_mediterran')::uuid, 'admin_ui')::text);
reset role;
do $$ begin
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id = bm.t('a') and action = 'upsell.updated') = 1
   and (select next ->> 'isEnabled' from public.tenant_admin_audit_events where tenant_id = bm.t('a') and action = 'upsell.updated') = 'false',
   'the switch is audited once';
 assert not (bm.r('after-delete') ->> 'isEnabled')::boolean, 'the switch is off';
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id = bm.t('a') and action = 'upsell_rule.created') = 6, 'six rules created';
 assert (select count(*) from public.tenant_admin_audit_events where target = current_setting('bm.rule_cola') and action = 'upsell_rule.updated') = 1
   and (select previous ->> 'isActive' || '>' || (next ->> 'isActive') || ' ' || source from public.tenant_admin_audit_events
     where target = current_setting('bm.rule_cola') and action = 'upsell_rule.updated') = 'true>false api', 'the per-rule switch is audited once';
 assert (select previous ->> 'name' from public.tenant_admin_audit_events where action = 'upsell_rule.deleted'
   and target = current_setting('bm.rule_mediterran')) = 'Mediterran', 'deletion audited';
 assert not exists (select 1 from public.upsell_impressions where rule_id = current_setting('bm.rule_mediterran')::uuid)
   and jsonb_array_length(bm.r('after-delete') -> 'rules') = 6, 'the deleted rule and its numbers are gone';
end $$;
insert into public.upsell_rules(tenant_id, name, step, suggest_product_id)
 select bm.t('a'), 'Füller ' || n, 'cart', bm.p('24') from generate_series(1, 44) n;
select bm.owner(); set role authenticated;
insert into bm.results values ('refusal-limit', to_jsonb(bm.try_admin(format($q$select public.save_upsell_rule_v1(%L, '{"name":"x","step":"add","suggestProductId":%s,"isActive":true}', 'admin_ui')$q$, bm.t('a'), to_jsonb(bm.p('24')::text))))::text);
reset role;
do $$ begin
 assert bm.r('refusal-limit') #>> '{}' = '23514 too many upsell rules', format('limit %s', bm.r('refusal-limit'));
 raise notice 'PASS U-09c switch, per-rule switch and deletion audited once each; at most 50 rules';
end $$;

-- U-10 deleting a product removes the rules that name it (with their numbers); the tenant's other rules stay.
delete from public.upsell_rules where name like 'Füller %';
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,sort_order)
 values (bm.p('61'),bm.t('a'),bm.c('04'),'Baklava','baklava',300,7,true,9);
insert into public.upsell_rules(tenant_id, name, step, suggest_product_id) values (bm.t('a'), 'Baklava', 'checkout', bm.p('61'));
delete from public.products where id = bm.p('61');
do $$ begin
 assert not exists (select 1 from public.upsell_rules where name = 'Baklava'), 'a rule for a deleted product stays';
 assert exists (select 1 from public.upsell_rules where id = current_setting('bm.rule_ayran')::uuid), 'another rule went with it';
 raise notice 'PASS U-10 a deleted product takes its rules along';
end $$;

-- U-11 an automatic promotion (10 % on everything, menus included) does not lower the suggestion price or the extra revenue: both are
-- the gross line price before promotions, as the cart line shows it.
delete from public.upsell_settings where tenant_id = bm.t('a');
insert into public.promotions(tenant_id, name, public_label, trigger, type, percent, bundle_rule)
 values (bm.t('a'), '10 % auf alles', '10 % auf alles', 'automatic', 'percent_off', 10, 'include');
set role anon; select bm.as_anon();
select bm.up('pr-add', 'add', jsonb_build_array(bm.line(bm.p('01'), array['0101'])), bm.p('01')),
 bm.up('pr-menu', 'product', '[]', bm.p('01'));
select bm.accept('pr-add-accept', bm.r('pr-add') ->> 'impressionId', bm.line(bm.p('24'))),
 bm.accept('pr-menu-accept', bm.r('pr-menu') ->> 'impressionId', bm.menu(array['1101','1202','1304'], '[["0101","0102"],[],[]]'::jsonb));
reset role;
do $$ begin
 assert (public.price_cart(bm.t('a'), null, '{}'::jsonb, jsonb_build_array(bm.line(bm.p('24')))) ->> 'totalCents')::integer = 180
   and (public.price_cart(bm.t('a'), null, '{}'::jsonb, jsonb_build_array(bm.menu(array['1101','1202','1304'], '[["0101","0102"],[],[]]'::jsonb))) ->> 'totalCents')::integer = 1080,
   'the promotion applies to a single Ayran and to the menu';
 assert bm.r('pr-add') ->> 'productId' = bm.p('24')::text and (bm.r('pr-add') ->> 'priceCents')::integer = 200, format('ayran %s', bm.r('pr-add'));
 assert bm.r('pr-add-accept') = '{"accepted": true}'::jsonb and bm.r('pr-menu-accept') = '{"accepted": true}'::jsonb, 'accepted';
 assert (select extra_cents from public.upsell_impressions where id = (bm.r('pr-add') ->> 'impressionId')::uuid) = 200, 'Ayran extra after promotion';
 -- Köfte Menü 12.00 minus Köfte Classic 8.00 with the same sauces, not 10.80 minus 7.20 after the promotion (3.60).
 assert (select extra_cents from public.upsell_impressions where id = (bm.r('pr-menu') ->> 'impressionId')::uuid) = 400, 'menu extra after promotion';
 raise notice 'PASS U-11 automatic promotion: Ayran still suggested at 2.00 and counted +2.00, Köfte Menü +4.00';
end $$;
delete from public.promotions where tenant_id = bm.t('a');

-- U-12 a suggested product whose required option group has no preselection is skipped in the shop, and the admin is
-- told so per rule (in the list and in the answer of saving).
update public.product_option_group_items set default_selected = false where id = bm.i('0101');
set role anon; select bm.as_anon();
select bm.up('d-cola', 'cart', jsonb_build_array(bm.line(bm.p('21'))));
reset role;
select bm.owner(); set role authenticated;
insert into bm.results values ('d-admin', public.get_upsell_rules_v1(bm.t('a'))::text),
 ('d-saved', public.save_upsell_rule_v1(bm.t('a'), jsonb_build_object('id', current_setting('bm.rule_classic'), 'name', 'Köfte zu Getränken',
   'step', 'cart', 'triggerCategoryId', bm.c('03'), 'suggestProductId', bm.p('01'), 'isActive', true), 'admin_ui')::text);
reset role;
update public.product_option_group_items set default_selected = true where id = bm.i('0101');
select bm.owner(); set role authenticated;
insert into bm.results values ('d-fixed', public.get_upsell_rules_v1(bm.t('a'))::text);
reset role;
do $$ declare flags jsonb; begin
 assert bm.r('d-cola') = 'null'::jsonb, format('Köfte Classic without preselected sauce suggested: %s', bm.r('d-cola'));
 select jsonb_object_agg(x ->> 'name', x -> 'missingDefaults') into flags from jsonb_array_elements(bm.r('d-admin') -> 'rules') x;
 assert flags = '{"Zum Menü machen": false, "Chili als Mini": false, "Cola zur Chili": false, "Ayran zur Köfte": false,
   "Köfte zu Getränken": true, "Pommes vor dem Bezahlen": false}'::jsonb, format('flags %s', flags);
 assert bm.r('d-saved') ->> 'savedId' = current_setting('bm.rule_classic')
   and (select (x ->> 'missingDefaults')::boolean from jsonb_array_elements(bm.r('d-saved') -> 'rules') x
     where x ->> 'id' = current_setting('bm.rule_classic')), 'saving does not name the missing preselection';
 assert not exists (select 1 from jsonb_array_elements(bm.r('d-fixed') -> 'rules') x where (x ->> 'missingDefaults')::boolean),
   'the flag stays after the sauce is preselected again';
 raise notice 'PASS U-12 no preselection for a required option: not suggested, flagged in the rule list and when saving';
end $$;
