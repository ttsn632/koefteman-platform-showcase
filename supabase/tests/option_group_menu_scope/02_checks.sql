-- Option groups in menus (202610240901) on the menu fixtures of ../product_bundles. Each block raises on failure and
-- prints PASS on success. Calls as a guest or a member run under that role and write their answers to bm.results; the
-- checks read them back as the test owner.
-- Added here: the options group "Getränk dazu" (Cola) is also offered with the Köfte Classic, the owner's example of a
-- group wanted with the product alone but not again inside the Köfte Menü (which has its own drinks slot).
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values (bm.t('a'),bm.p('01'),bm.g('15'),4);

-- ms.group(group, productIds, menuProductIds) is the save_option_group_v1 payload of a saved group as it is, with the
-- given products (null = key absent; it reads the internal snapshot, so it runs as the test owner); ms.save(…) saves it
-- as the current user and returns the answer or "ERR <state> <message>".
create schema ms;
grant usage on schema ms to anon, authenticated;
create function ms.group(p_group uuid, p_products uuid[], p_menu_products uuid[]) returns jsonb language sql security definer as $$
 select (s - 'items' - 'productIds' - 'menuProductIds') || jsonb_build_object('id', p_group,
   'items', (select coalesce(jsonb_agg(i - 'name'), '[]'::jsonb) from jsonb_array_elements(s -> 'items') i))
  || case when p_products is null then '{}'::jsonb else jsonb_build_object('productIds', to_jsonb(p_products)) end
  || case when p_menu_products is null then '{}'::jsonb else jsonb_build_object('menuProductIds', to_jsonb(p_menu_products)) end
 from (select public.option_group_snapshot(p_group) s) x $$;
create function ms.save(p_group jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin
 return public.save_option_group_v1(p_tenant, p_group, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate || ' ' || sqlerrm;
end $$;
grant execute on all functions in schema ms to anon, authenticated;
create function ms.groups(p_config jsonb) returns text[] language sql immutable as $$
 select coalesce(array_agg(g ->> 'name' order by n), '{}') from jsonb_array_elements(p_config -> 'groups') with ordinality x(g, n) $$;

-- S-01 default: every assignment, old and new, shows in menus, so the Köfte Classic in the menu offers all three of its
-- groups as before; the in-menu config is internal like the plain one.
do $$ begin
 assert (select count(*) from public.product_option_group_products where not show_in_menus) = 0, 'an assignment is hidden by default';
 assert ms.groups(public.product_menu_config(bm.t('a'), bm.p('51')) -> 'products' -> bm.p('01')::text -> 'options')
  = array['Saucen','Extras Köfte','Getränk dazu'], 'menu groups before';
 assert public.product_menu_config(bm.t('a'), bm.p('51')) -> 'products' -> bm.p('01')::text -> 'options'
  = public.product_option_config(bm.t('a'), bm.p('01')), 'menu config differs from the plain one while every box is ticked';
 assert not has_function_privilege('anon','public.product_option_config(uuid,uuid,boolean)','execute'),'anon may read the in-menu config';
 assert not has_function_privilege('authenticated','public.product_option_config(uuid,uuid,boolean)','execute'),'authenticated may read the in-menu config';
 raise notice 'PASS S-01 existing and new assignments show in menus by default; nothing changes until a box is unticked';
end $$;

-- S-02 the owner unticks "auch bei Combos und Menüs anzeigen" for "Getränk dazu" at the Köfte Classic (audited); staff,
-- another tenant's owner and malformed payloads are refused and change nothing.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103');
insert into bm.results values ('s-staff', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], array[bm.p('51')])));
select bm.as_user('b0a20000-0000-4000-8000-000000000111');
insert into bm.results values ('s-foreign', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], array[bm.p('51')])));
insert into bm.results values ('s-foreign-b', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], array[bm.p('51')]), bm.t('b')));
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values
 ('s-not-subset', ms.save(ms.group(bm.g('15'), array[bm.p('51')], array[bm.p('01')]))),
 ('s-without-products', ms.save(ms.group(bm.g('15'), null, array[bm.p('51')]))),
 ('s-not-list', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], null) || '{"menuProductIds": true}')),
 ('s-not-uuid', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], null) || '{"menuProductIds": ["kein-uuid"]}')),
 ('s-number', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], null) || '{"menuProductIds": [1]}'));
insert into bm.results values ('s-untick', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], array[bm.p('51')])));
insert into bm.results values ('s-again', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51')], array[bm.p('51')])));
reset role;
do $$ declare e record; k text; begin
 assert (select value from bm.results where name = 's-staff') like 'ERR 42501 %', 'staff ' || (select value from bm.results where name = 's-staff');
 assert (select value from bm.results where name = 's-foreign') like 'ERR 42501 %', 'foreign ' || (select value from bm.results where name = 's-foreign');
 assert (select value from bm.results where name = 's-foreign-b') like 'ERR 22023 unknown product%'
  or (select value from bm.results where name = 's-foreign-b') like 'ERR P0002 %', 'foreign b ' || (select value from bm.results where name = 's-foreign-b');
 foreach k in array array['s-not-subset','s-without-products','s-not-list','s-not-uuid','s-number'] loop
  assert (select value from bm.results where name = k) = 'ERR 22023 invalid option group', k || ' ' || (select value from bm.results where name = k);
 end loop;
 assert (select value from bm.results where name = 's-untick') not like 'ERR%', 'untick ' || (select value from bm.results where name = 's-untick');
 assert (select array_agg(product_id::text || '=' || show_in_menus order by product_id) from public.product_option_group_products where group_id = bm.g('15'))
  = array[bm.p('01') || '=false', bm.p('51') || '=true'], 'scope saved';
 assert (select count(*) from public.tenant_admin_audit_events where target = bm.g('15')::text and action = 'option_group.updated') = 1,
  'one audit for the untick, none for the unchanged save or the refusals';
 select * into e from public.tenant_admin_audit_events where target = bm.g('15')::text and action = 'option_group.updated';
 assert e.tenant_id = bm.t('a') and e.actor_role = 'owner' and e.source = 'admin_ui', 'audit actor';
 assert e.previous -> 'menuProductIds' = jsonb_build_array(bm.p('01'), bm.p('51')) and e.next -> 'menuProductIds' = jsonb_build_array(bm.p('51')),
  'audit before/after ' || e.previous::text || ' ' || e.next::text;
 assert (select count(*) from public.product_option_group_products where not show_in_menus) = 1, 'other assignments changed';
 raise notice 'PASS S-02 the owner unticks the menu box (audited once); staff, other tenants and malformed menuProductIds are refused';
end $$;

-- S-03 the product alone still offers the group; in the menu it is gone from the config the shop reads and from the
-- price check: a Cola as option of the Köfte Classic in the menu is refused by the order RPC and quote_cart_v1 (a
-- direct API call), alone it is still sold.
set role anon;
select bm.as_anon();
insert into bm.results values
 ('o-alone', bm.try_order(jsonb_build_array(bm.line(bm.p('01'), '{0101,1501}')))),
 ('o-menu', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","1501"],[],[]]')))),
 ('o-menu-ok', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","0201"],[],[]]')))),
 ('q-alone', public.quote_cart_v1(bm.t('a'), '{}', jsonb_build_array(bm.line(bm.p('01'), '{0101,1501}')))::text),
 ('q-menu', public.quote_cart_v1(bm.t('a'), '{}', jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","1501"],[],[]]')))::text),
 ('shop-product', public.get_product_options_v1(bm.t('a'), bm.p('01'))::text),
 ('shop-menus', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
do $$ declare v_menu jsonb; begin
 assert ms.groups((select value::jsonb from bm.results where name = 'shop-product')) = array['Saucen','Extras Köfte','Getränk dazu'], 'product dialog';
 select m -> 'config' into v_menu from jsonb_array_elements((select value::jsonb from bm.results where name = 'shop-menus')) m
  where m ->> 'productId' = bm.p('51')::text;
 assert ms.groups(v_menu -> 'products' -> bm.p('01')::text -> 'options') = array['Saucen','Extras Köfte'], 'shop menu config '
  || (v_menu -> 'products' -> bm.p('01')::text -> 'options')::text;
 assert not exists (select 1 from jsonb_array_elements(v_menu -> 'products' -> bm.p('01')::text -> 'options' -> 'items') i where i ->> 'groupId' = bm.g('15')::text),
  'a Cola option is left in the menu config';
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'o-alone') = 750 + 250, 'alone ' || (select value from bm.results where name = 'o-alone');
 assert (select value from bm.results where name = 'o-menu') = 'ERR Invalid product option [option_unknown]', 'menu ' || (select value from bm.results where name = 'o-menu');
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'o-menu-ok') = 1150 + 100, 'menu ok ' || (select value from bm.results where name = 'o-menu-ok');
 assert (select (value::jsonb ->> 'ok')::boolean from bm.results where name = 'q-alone'), 'quote alone ' || (select value from bm.results where name = 'q-alone');
 assert (select value::jsonb -> 'error' ->> 'code' from bm.results where name = 'q-menu') = 'option_unknown', 'quote menu ' || (select value from bm.results where name = 'q-menu');
 assert not (select (value::jsonb ->> 'ok')::boolean from bm.results where name = 'q-menu'), 'quote menu ok';
 raise notice 'PASS S-03 alone the group is offered and sold; in the menu the shop does not see it and the order RPC and quote_cart_v1 refuse it';
end $$;

-- S-04 a required group not shown in menus is not required there: with "Saucen" unticked the Köfte Classic goes into
-- the menu without a sauce (and a sauce is refused), alone it still needs one.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('s-sauce', ms.save(ms.group(bm.g('01'), array[bm.p('01')], '{}')));
set role anon;
select bm.as_anon();
insert into bm.results values
 ('o-menu-no-sauce', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[[],[],[]]')))),
 ('o-menu-sauce', bm.try_order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101"],[],[]]')))),
 ('o-alone-no-sauce', bm.try_order(jsonb_build_array(bm.line(bm.p('01'))))),
 ('o-alone-sauce', bm.try_order(jsonb_build_array(bm.line(bm.p('01'), '{0101}'))));
reset role;
do $$ begin
 assert (select value from bm.results where name = 's-sauce') not like 'ERR%', 'sauce ' || (select value from bm.results where name = 's-sauce');
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'o-menu-no-sauce') = 1150, 'menu without sauce ' || (select value from bm.results where name = 'o-menu-no-sauce');
 assert (select value from bm.results where name = 'o-menu-sauce') = 'ERR Invalid product option [option_unknown]', 'menu sauce ' || (select value from bm.results where name = 'o-menu-sauce');
 assert (select value from bm.results where name = 'o-alone-no-sauce') = 'ERR Product option requirements are not satisfied [option_too_few]', 'alone no sauce';
 assert (select (value::jsonb ->> 'totalCents')::int from bm.results where name = 'o-alone-sauce') = 750, 'alone sauce';
 raise notice 'PASS S-04 a required group not shown in menus is neither required nor allowed in the menu, still required alone';
end $$;

-- S-05 without menuProductIds (older API clients, AI) the scope of existing assignments stays and a new one shows in
-- menus; ticking the box again brings the group back in the menu. A menu's audit state carries no menuProductIds.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101');
insert into bm.results values ('s-keep', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51'), bm.p('02')], null)));
insert into bm.results values ('s-tick', ms.save(ms.group(bm.g('15'), array[bm.p('01'), bm.p('51'), bm.p('02')], array[bm.p('01'), bm.p('51'), bm.p('02')])));
reset role;
do $$ begin
 assert (select value from bm.results where name = 's-keep') not like 'ERR%', 'keep ' || (select value from bm.results where name = 's-keep');
 assert (select value::jsonb -> 'group' -> 'menuProductIds' from bm.results where name = 's-keep') @> jsonb_build_array(bm.p('51'), bm.p('02'))
  and not (select value::jsonb -> 'group' -> 'menuProductIds' from bm.results where name = 's-keep') @> jsonb_build_array(bm.p('01')),
  'absent menuProductIds ' || (select value from bm.results where name = 's-keep');
 assert (select value from bm.results where name = 's-tick') not like 'ERR%', 'tick ' || (select value from bm.results where name = 's-tick');
 assert ms.groups(public.product_menu_config(bm.t('a'), bm.p('51')) -> 'products' -> bm.p('01')::text -> 'options') = array['Extras Köfte','Getränk dazu'],
  'ticked again (Saucen still unticked)';
 assert not exists (select 1 from jsonb_array_elements(public.product_bundle_snapshot(bm.p('51')) -> 'slots') s where s ? 'menuProductIds' or s ? 'productIds'),
  'menu audit state carries assignments';
 raise notice 'PASS S-05 absent menuProductIds keeps the scope (new assignments shown); ticking again restores the group in the menu';
end $$;
