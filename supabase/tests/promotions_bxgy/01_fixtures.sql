-- Buy X get Y and free product fixtures (202610241301, docs/AKTIONEN_COUPONS.md), on top of
-- supabase/tests/promotions/01_fixtures.sql (schema pt, tenants A and B, customers, the Köfte Menü, the stamp card).
-- Synthetic data only; run in a disposable, networkless database after all migrations.
-- Tenant A gets the categories of plan 4.6:
--   Köfte: Köfte Teller 8.50, Köfte Wrap 6.50 (7 %). Beilagen: Pommes 3.00 (7 %). Pizza: Pizza Margherita 9.00 (7 %).
--   Getränke (already Cola 2.50, Ayran 2.00): Wasser 1.80 (19 %), Saft 3.00 (19 %) with the required option group Größe
--   (0,3 l +0.00, 0,5 l +1.00) and no preselection.
\set ON_ERROR_STOP on
insert into public.categories(id,tenant_id,name,slug,parent_id) values
 (pt.c('05'),pt.t('a'),'Köfte','koefte-kat',null),(pt.c('06'),pt.t('a'),'Beilagen','beilagen',null),(pt.c('07'),pt.t('a'),'Pizza','pizza',null);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order) values
 (pt.p('06'),pt.t('a'),pt.c('05'),'Köfte Teller','koefte-teller',850,null,7,true,false,6),
 (pt.p('07'),pt.t('a'),pt.c('05'),'Köfte Wrap','koefte-wrap',650,null,7,true,false,7),
 (pt.p('08'),pt.t('a'),pt.c('06'),'Pommes','pommes',300,null,7,true,false,8),
 (pt.p('09'),pt.t('a'),pt.c('07'),'Pizza Margherita','pizza-margherita',900,null,7,true,false,9),
 (pt.p('10'),pt.t('a'),pt.c('03'),'Wasser','wasser',180,null,19,true,false,10),
 (pt.p('11'),pt.t('a'),pt.c('03'),'Saft','saft',300,null,19,true,false,11);
insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,is_active,charge_additional_from_product,sort_order) values
 (pt.g('02'),pt.t('a'),'Größe','options',1,1,true,0,true,true,2);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (pt.i('0201'),pt.t('a'),pt.g('02'),'0,3 l',0,null,null,1,1),(pt.i('0202'),pt.t('a'),pt.g('02'),'0,5 l',100,null,null,1,2);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values (pt.t('a'),pt.p('11'),pt.g('02'),1);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products
 where id in (pt.p('06'),pt.p('07'),pt.p('08'),pt.p('09'),pt.p('10'),pt.p('11'));

-- ---------------------------------------------------------------------------------------------
-- Harness
-- pt.bxgy(label, buy, get, percent, extra): a buy_x_get_y promotion; pt.free(label, min order, get, extra): a
-- free_product promotion (100 %); pt.reward(promotion, product, category): a reward target.
-- pt.rewards(quote): the quote's rewards as {label: {missing, chosen, applied, products: [names]}}.
-- ---------------------------------------------------------------------------------------------
create function pt.bxgy(p_label text, p_buy integer, p_get integer, p_percent numeric default 100, p_extra jsonb default '{}') returns uuid
language sql as $$
 select pt.promo(pt.t('a'), p_label, 'automatic', 'buy_x_get_y', null,
   jsonb_build_object('buy_quantity', p_buy, 'get_quantity', p_get, 'reward_percent', p_percent) || p_extra) $$;
create function pt.free(p_label text, p_min_order integer, p_get integer default 1, p_extra jsonb default '{}') returns uuid
language sql as $$
 select pt.promo(pt.t('a'), p_label, 'automatic', 'free_product', null,
   jsonb_build_object('min_order_cents', p_min_order, 'get_quantity', p_get, 'reward_percent', 100) || p_extra) $$;
create function pt.reward(p_promotion uuid, p_product text default null, p_category text default null, p_exclude boolean default false) returns void
language sql as $$
 insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id, exclude, role)
 select tenant_id, id, pt.p(p_product), pt.c(p_category), p_exclude, 'reward' from public.promotions where id = p_promotion $$;
create function pt.rewards(p_quote jsonb) returns jsonb language sql immutable as $$
 select coalesce(jsonb_object_agg(r ->> 'label', jsonb_build_object('missing', r -> 'missingQuantity', 'chosen', r -> 'chosenProductId',
   'applied', r -> 'applied', 'products', (select coalesce(jsonb_agg(x ->> 'productName' order by n), '[]'::jsonb)
     from jsonb_array_elements(r -> 'products') with ordinality y(x, n)))), '{}'::jsonb)
 from jsonb_array_elements(p_quote -> 'rewards') r $$;
grant execute on all functions in schema pt to anon, authenticated, service_role;
