-- "ohne X" in the kitchen (202611092101) on the menu fixtures of ../product_bundles. Each block raises on failure and
-- prints PASS on success. Orders are placed from a guest session (bm.order places them as customer G).
-- Added here: at the Köfte Classic, Knoblauch (Saucen) and Käse (Extras Köfte) are preselected, and a single-choice
-- group "Brot" (max 1) offers Fladenbrot (preselected) and Brötchen, both without a product and free.
\set ON_ERROR_STOP on
set client_min_messages = notice;

update public.product_option_group_items set default_selected = true where id in (bm.i('0101'), bm.i('0201'));
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,sort_order) values
 (bm.g('81'),bm.t('a'),'Brot','options',0,1,false,0,81);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order,default_selected) values
 (bm.i('8101'),bm.t('a'),bm.g('81'),'Fladenbrot',0,null,null,1,1,true),
 (bm.i('8102'),bm.t('a'),bm.g('81'),'Brötchen',0,null,null,1,2,false);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values (bm.t('a'),bm.p('01'),bm.g('81'),5);
insert into public.food_declarations(tenant_id,option_item_id) values (bm.t('a'),bm.i('8101')),(bm.t('a'),bm.i('8102'));

-- rm.line(name) is the stored line of the result "name" with that product.
create schema rm;
create function rm.line(p_result text, p_product uuid) returns public.order_items language sql as $$
 select i.* from public.order_items i where i.order_id = (select (value::jsonb ->> 'orderId')::uuid from bm.results where name = p_result)
  and i.product_id = p_product $$;

set role anon;
select bm.as_anon();
insert into bm.results values
 ('r-default', bm.order(jsonb_build_array(bm.line(bm.p('01'), '{0101,0201,8101}')))::text),
 ('r-no-kaese', bm.order(jsonb_build_array(bm.line(bm.p('01'), '{0101,8101}')))::text),
 ('r-swap', bm.order(jsonb_build_array(bm.line(bm.p('01'), '{0101,0201,8102,0203}')))::text),
 ('r-all', bm.order(jsonb_build_array(bm.line(bm.p('01'), '{0102}')))::text),
 ('r-menu', bm.order(jsonb_build_array(bm.menu('{1101,1201,1301}', '[["0101","8101"],[],[]]')))::text),
 ('r-plain-other', bm.order(jsonb_build_array(bm.line(bm.p('11'))))::text);
reset role;

-- R-01 the preselection as it is: no "ohne" line.
do $$ declare i public.order_items := rm.line('r-default', bm.p('01')); begin
 assert i.id is not null, 'r-default not placed: ' || (select value from bm.results where name = 'r-default');
 assert i.removed_options is null, 'r-default ' || i.removed_options;
 raise notice 'PASS R-01 a line with every preselected option has no removed options';
end $$;

-- R-02 Käse deselected: "ohne Käse"; the line's options and price are what the order RPC wrote (Knoblauch inklusive,
-- Fladenbrot free: 7.50 €).
do $$ declare i public.order_items := rm.line('r-no-kaese', bm.p('01')); begin
 assert i.removed_options = '[{"name": "Käse"}]'::jsonb, 'r-no-kaese ' || coalesce(i.removed_options::text, 'null');
 assert i.line_total_cents = 750 and i.unit_price_cents = 750, 'price ' || i.line_total_cents;
 assert (select array_agg(x ->> 'name' order by n) from jsonb_array_elements(i.options) with ordinality o(x, n)) = array['Knoblauch','Fladenbrot'],
  'options ' || i.options;
 raise notice 'PASS R-02 Classic without Käse stores [Käse]; options and price unchanged';
end $$;

-- R-03 in a single-choice group another option is a swap, not "ohne Fladenbrot"; an added option is no removal.
do $$ declare i public.order_items := rm.line('r-swap', bm.p('01')); begin
 assert i.removed_options is null, 'r-swap ' || i.removed_options;
 raise notice 'PASS R-03 Brötchen instead of Fladenbrot and an extra option store no removed options';
end $$;

-- R-04 every preselected option deselected (Ketchup instead of Knoblauch in a group of up to two): all of them, in the
-- order of the dialog.
do $$ declare i public.order_items := rm.line('r-all', bm.p('01')); begin
 assert i.removed_options = '[{"name": "Knoblauch"}, {"name": "Käse"}, {"name": "Fladenbrot"}]'::jsonb, 'r-all ' || coalesce(i.removed_options::text, 'null');
 raise notice 'PASS R-04 every deselected preselected option is stored in dialog order';
end $$;

-- R-05 a menu: the Köfte Classic chosen in it without Käse names its component (position 0); Pommes and Cola have no
-- preselected options. A product without options stores nothing.
do $$ declare i public.order_items := rm.line('r-menu', bm.p('51')); begin
 assert i.removed_options = '[{"name": "Käse", "component": 0}]'::jsonb, 'r-menu ' || coalesce(i.removed_options::text, 'null');
 assert (rm.line('r-plain-other', bm.p('11'))).removed_options is null, 'pommes';
 raise notice 'PASS R-05 a menu component stores its removed options with its position';
end $$;

-- R-06 the trigger never refuses a line and is server-only: unknown products and odd options give null, the functions
-- are not callable through the API.
do $$ begin
 assert public.order_line_removed_options(bm.t('a'), gen_random_uuid(), '[]') is null, 'unknown product';
 assert public.order_line_removed_options(bm.t('a'), bm.p('01'), '"kaputt"') = '[{"name": "Knoblauch"}, {"name": "Käse"}, {"name": "Fladenbrot"}]'::jsonb, 'odd options';
 assert public.order_line_removed_options(bm.t('a'), null, '[]') is null, 'no product';
 assert public.order_line_removed_options(bm.t('b'), bm.p('01'), '[]') is null, 'other tenant';
 assert not has_function_privilege('anon', 'public.order_line_removed_options(uuid,uuid,jsonb)', 'execute'), 'anon may call';
 assert not has_function_privilege('authenticated', 'public.order_line_removed_options(uuid,uuid,jsonb)', 'execute'), 'authenticated may call';
 assert not has_function_privilege('authenticated', 'public.removed_default_options(jsonb,text[])', 'execute'), 'authenticated may call the rule';
 raise notice 'PASS R-06 server-only, never refuses';
end $$;

-- R-07 the Epson kitchen ticket: claiming the kitchen job of the order without Käse hands its line's removed_options
-- to the Worker.
do $$ declare v_printer uuid; v_order uuid := (select (value::jsonb ->> 'orderId')::uuid from bm.results where name = 'r-no-kaese'); c jsonb; begin
 insert into public.tenant_printers(tenant_id, label, sdp_id) values (bm.t('a'), 'Küche', 'kp00000000a001') returning id into v_printer;
 insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id) values (bm.t('a'), v_printer, 'kitchen', v_order);
 c := public.claim_print_job_v1(v_printer, 60);
 assert c ->> 'receiptType' = 'kitchen', 'claimed ' || coalesce(c::text, 'null');
 assert c -> 'context' -> 'items' -> 0 -> 'removed_options' = '[{"name": "Käse"}]'::jsonb, 'context ' || coalesce(c -> 'context' ->> 'items', 'null');
 raise notice 'PASS R-07 the claimed Epson kitchen job carries removed_options';
end $$;
