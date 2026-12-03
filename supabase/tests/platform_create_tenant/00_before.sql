-- Businesses that exist before ship B (202611020101) arrives, like Köfteman in production. Synthetic data only.
-- Q is the source of the assortment copy: categories (one nested), products (one with a legacy photo address, stock,
-- costs and a food declaration), a product option, option groups (options, a menu slot filled from a category, a menu
-- slot with a hand-linked item and a price override), a menu, a customer and an order. O is another business.
-- Q also holds what its shop does not show (the copy leaves it out): an inactive category with an active child, a
-- product in it, an unavailable product and an unavailable menu, an inactive product option, an inactive option group,
-- an inactive item, an item and a group link to the unavailable product, a slot sourced from the inactive category,
-- and SKU/EAN codes. Plus an available product without a category (shown in the shop, copied).
-- Ids: tenants f6000000-…-0000000000{q,o}0 → …-00000000000{1,2}; catalog …-8001-…, …-8002-…, …-8003-….
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,domain,is_active) values
 ('f6000000-0000-4000-8000-000000000001','PCT Quelle','pct-quelle','bestellen.pct-quelle.example',true),
 ('f6000000-0000-4000-8000-000000000002','PCT Andere','pct-andere',null,true);

insert into public.categories(id,tenant_id,name,slug,sort_order,parent_id) values
 ('f6000000-0000-4000-8001-000000000001','f6000000-0000-4000-8000-000000000001','Hauptgerichte','hauptgerichte',10,null),
 ('f6000000-0000-4000-8001-000000000002','f6000000-0000-4000-8000-000000000001','Beilagen','beilagen',20,'f6000000-0000-4000-8001-000000000001'),
 ('f6000000-0000-4000-8001-000000000003','f6000000-0000-4000-8000-000000000001','Getränke','getraenke',30,null);
insert into public.categories(id,tenant_id,name,slug,sort_order,parent_id,is_active) values
 ('f6000000-0000-4000-8001-000000000004','f6000000-0000-4000-8000-000000000001','Archiv','archiv',40,null,false),
 ('f6000000-0000-4000-8001-000000000005','f6000000-0000-4000-8000-000000000001','Archiv Unter','archiv-unter',50,'f6000000-0000-4000-8001-000000000004',true);
insert into public.products(id,tenant_id,category_id,name,slug,description,price_cents,selling_price_gross_cents,tax_rate,sort_order,
  image_url,image_alt,stock_quantity,is_sold_out,food_cost_net_cents,sku) values
 ('f6000000-0000-4000-8002-000000000001','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000001','Döner','doener','Im Brot',750,750,7,10,
  'https://cdn.example.invalid/doener.jpg','Foto Döner',5,true,210,'D-1'),
 ('f6000000-0000-4000-8002-000000000002','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000002','Pommes','pommes',null,350,350,7,20,
  null,null,0,false,null,null),
 ('f6000000-0000-4000-8002-000000000003','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000003','Cola','cola',null,250,250,19,30,
  null,null,0,false,null,null),
 ('f6000000-0000-4000-8002-000000000004','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000001','Döner-Menü','doener-menue',null,1190,1190,7,40,
  null,null,0,false,null,null);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,sort_order,is_available,sku,ean) values
 ('f6000000-0000-4000-8002-000000000005','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000004','Altgericht','altgericht',900,900,7,50,true,'A-5','4000000000005'),
 ('f6000000-0000-4000-8002-000000000006','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000001','Entwurf','entwurf',990,990,7,60,false,'E-6','4000000000006'),
 ('f6000000-0000-4000-8002-000000000007','f6000000-0000-4000-8000-000000000001',null,'Tüte','tuete',20,20,19,70,true,'T-7','4000000000007'),
 ('f6000000-0000-4000-8002-000000000008','f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8001-000000000001','Alt-Menü','alt-menue',1290,1290,7,80,false,null,null);
update public.products set ean = '4000000000001' where id = 'f6000000-0000-4000-8002-000000000001';
insert into public.product_options(tenant_id,product_id,name,price_delta_cents,sort_order,is_active) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000001','Extra Fleisch',200,10,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000001','Alt Option',100,20,false),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000006','Entwurf Option',100,10,true);
insert into public.product_bundles(tenant_id,product_id,pricing_mode,pricing_percent) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000004','sum_minus_percent',10),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000008','sum_minus_percent',5);
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required,sort_order,kind,source_category_id) values
 ('f6000000-0000-4000-8003-000000000001','f6000000-0000-4000-8000-000000000001','Sauce',1,1,true,10,'options',null),
 ('f6000000-0000-4000-8003-000000000002','f6000000-0000-4000-8000-000000000001','Getränk wählen',1,1,true,20,'bundle_slot','f6000000-0000-4000-8001-000000000003'),
 ('f6000000-0000-4000-8003-000000000003','f6000000-0000-4000-8000-000000000001','Beilage wählen',1,1,true,30,'bundle_slot',null),
 ('f6000000-0000-4000-8003-000000000005','f6000000-0000-4000-8000-000000000001','Archiv wählen',0,1,false,40,'bundle_slot','f6000000-0000-4000-8001-000000000004');
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required,sort_order,kind,is_active) values
 ('f6000000-0000-4000-8003-000000000004','f6000000-0000-4000-8000-000000000001','Alt Gruppe',0,1,false,50,'options',false);
insert into public.product_option_group_items(tenant_id,group_id,name,price_delta_cents,sort_order,linked_product_id,price_override_cents,default_selected,is_active) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000001','Knoblauch',0,10,null,null,true,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000001','Scharf',50,20,null,null,false,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000001','Mild alt',0,30,null,null,false,false),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000003','Pommes',0,10,'f6000000-0000-4000-8002-000000000002',150,true,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000003','Entwurf',0,20,'f6000000-0000-4000-8002-000000000006',null,false,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8003-000000000004','Alt Eintrag',0,10,null,null,false,true);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order,show_in_menus) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000001','f6000000-0000-4000-8003-000000000001',10,false),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000004','f6000000-0000-4000-8003-000000000002',20,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000004','f6000000-0000-4000-8003-000000000003',30,true),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000001','f6000000-0000-4000-8003-000000000004',40,false),
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000006','f6000000-0000-4000-8003-000000000001',50,false);
insert into public.food_declarations(tenant_id,product_id,allergens) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8002-000000000001','{}');
insert into public.customers(id,tenant_id,name,email) values
 ('f6000000-0000-4000-8006-000000000001','f6000000-0000-4000-8000-000000000001','PCT Kundin','kundin@example.invalid');
insert into public.orders(tenant_id,customer_name,customer_email,payment_method,status,payment_status,subtotal_cents,total_cents)
values ('f6000000-0000-4000-8000-000000000001','PCT Kundin','kundin@example.invalid','cash','new','pending',750,750);
