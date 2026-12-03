-- Price run fixtures (202610231002, docs/PREISBERECHNUNG.md). Synthetic data only; run in a disposable, networkless
-- database. Loaded BEFORE the price_cart migration, so the same carts run through the old and the new order RPC.
-- Tenant A (open all week, Stripe connected, PayPal without payee account):
--   Products: Köfte 7.50 (7 %), Pide 9.00 sold at 9.50 (7 %), Cola 2.50 (19 %), Ayran 2.00 (7 %), Käse 1.00 (19 %),
--   Extra Fleisch 3.00 (7 %), Knoblauch / Ketchup 0.50 (7 %), Wasser 2.00 (19 %), Gratis-Beilage 0.00 (7 %),
--   Brötchen 0.50 (7 %), "Ausverkauft" (sold out), "Versteckt" (not available), "Mystery" (no allergen declaration),
--   Köfte Menü 11.50 (7 %) and Spar Menü 5.00 (7 %).
--   Groups on the Köfte: Saucen (required, 1 inklusive, max. 2), Extras (max. 3: Käse, Extra Fleisch up to twice,
--   Extra scharf +0.50, Ohne Zwiebeln 0, Ohne Soße -0.20), Getränk dazu (Cola at an override of 1.50), an inactive
--   group, Gratis-Extras (charge_additional_from_product off). On the Pide: Größe (required single: Normal, Groß +2.00)
--   and the Extras. On the Brötchen: Ohne Brot -1.00 (a unit below 0).
--   Köfte Menü slots: Hauptgericht (Köfte or Pide), Getränk (Cola, Ayran +0.50), Extras 0-2 (Käse +1.00, Extra Fleisch
--   +3.00 up to twice). Spar Menü slots: Beilage (Gratis-Beilage), Getränk (Wasser).
--   Delivery on: Innenstadt 2.50 from 15.00 (10115, "AB 12"), Alt inactive (10117), Nah free from 0 (10119), Teuer
--   5.90 from 0 (20095).
--   Stamp cards: Köfte-Karte (2 stamps, Cola), inactive Pide-Karte (2, Pide), Beilagen-Karte (2, Gratis-Beilage).
--   Customer U1 has two picked-up Köfte (2 stamps on each card), U2 has none, U3 has an account but no customer row.
-- Tenant B: open, no delivery settings, its own product and option. Tenant C: inactive. Tenant D: closed all week.
-- Tenant E: delivery switched off.
\set ON_ERROR_STOP on
create schema pc;
grant usage on schema pc to anon, authenticated, service_role;
create function pc.t(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function pc.p(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8001-0000000000' || $1)::uuid $$;
create function pc.g(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8002-0000000000' || $1)::uuid $$;
create function pc.i(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8003-00000000' || $1)::uuid $$;
create function pc.z(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8005-0000000000' || $1)::uuid $$;
create function pc.k(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8006-0000000000' || $1)::uuid $$;
create function pc.u(text) returns uuid language sql immutable as $$ select ('c0a30000-0000-4000-8007-0000000000' || $1)::uuid $$;
grant execute on all functions in schema pc to anon, authenticated, service_role;

insert into public.tenants(id,name,slug,is_active) values
 (pc.t('a'),'Preis A','preis-a',true),(pc.t('b'),'Preis B','preis-b',true),(pc.t('c'),'Preis C','preis-c',false),
 (pc.t('d'),'Preis D','preis-d',true),(pc.t('e'),'Preis E','preis-e',true);
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,t=pc.t('d'),time '00:00',time '23:59:59' from generate_series(1,7) d, unnest(array[pc.t('a'),pc.t('b'),pc.t('c'),pc.t('d'),pc.t('e')]) t
on conflict (tenant_id,weekday) do update set is_closed=excluded.is_closed,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 (pc.t('a'),'stripe','connected','acct_price_a',now()),(pc.t('a'),'paypal','connected',null,null);

insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order) values
 (pc.p('01'),pc.t('a'),'Köfte','koefte',750,null,7,true,false,1),
 (pc.p('02'),pc.t('a'),'Pide','pide',900,950,7,true,false,2),
 (pc.p('03'),pc.t('a'),'Cola','cola',250,null,19,true,false,3),
 (pc.p('04'),pc.t('a'),'Ayran','ayran',200,null,7,true,false,4),
 (pc.p('05'),pc.t('a'),'Käse','kaese',100,null,19,true,false,5),
 (pc.p('06'),pc.t('a'),'Extra Fleisch','extra-fleisch',300,null,7,true,false,6),
 (pc.p('07'),pc.t('a'),'Knoblauch','knoblauch',50,null,7,true,false,7),
 (pc.p('08'),pc.t('a'),'Ketchup','ketchup',50,null,7,true,false,8),
 (pc.p('09'),pc.t('a'),'Ausverkauft','ausverkauft',400,null,7,true,true,9),
 (pc.p('10'),pc.t('a'),'Versteckt','versteckt',400,null,7,false,false,10),
 (pc.p('11'),pc.t('a'),'Mystery','mystery',500,null,19,true,false,11),
 (pc.p('12'),pc.t('a'),'Wasser','wasser',200,null,19,true,false,12),
 (pc.p('13'),pc.t('a'),'Gratis-Beilage','gratis-beilage',0,null,7,true,false,13),
 (pc.p('14'),pc.t('a'),'Brötchen','broetchen',50,null,7,true,false,14),
 (pc.p('20'),pc.t('a'),'Köfte Menü','koefte-menue',1150,null,7,true,false,20),
 (pc.p('22'),pc.t('a'),'Spar Menü','spar-menue',500,null,7,true,false,22),
 (pc.p('51'),pc.t('b'),'B Döner','b-doener',700,null,7,true,false,1),
 (pc.p('61'),pc.t('c'),'C Döner','c-doener',700,null,7,true,false,1),
 (pc.p('71'),pc.t('d'),'D Döner','d-doener',700,null,7,true,false,1),
 (pc.p('81'),pc.t('e'),'E Döner','e-doener',700,null,7,true,false,1);
insert into public.product_bundles(tenant_id,product_id) values (pc.t('a'),pc.p('20')),(pc.t('a'),pc.p('22'));

insert into public.product_option_groups(id,tenant_id,name,kind,min_selections,max_selections,is_required,free_selection_count,is_active,charge_additional_from_product,sort_order) values
 (pc.g('01'),pc.t('a'),'Saucen','options',0,2,true,1,true,true,1),
 (pc.g('02'),pc.t('a'),'Extras','options',0,3,false,0,true,true,2),
 (pc.g('03'),pc.t('a'),'Getränk dazu','options',0,1,false,0,true,true,3),
 (pc.g('04'),pc.t('a'),'Größe','options',1,1,true,0,true,true,4),
 (pc.g('05'),pc.t('a'),'Alt','options',0,1,false,0,false,true,5),
 (pc.g('06'),pc.t('a'),'Gratis-Extras','options',0,1,false,0,true,false,6),
 (pc.g('07'),pc.t('a'),'Brot','options',0,1,false,0,true,true,7),
 (pc.g('11'),pc.t('a'),'Hauptgericht','bundle_slot',1,1,true,0,true,true,11),
 (pc.g('12'),pc.t('a'),'Getränk','bundle_slot',1,1,true,0,true,true,12),
 (pc.g('13'),pc.t('a'),'Menü-Extras','bundle_slot',0,2,false,0,true,true,13),
 (pc.g('21'),pc.t('a'),'Spar-Beilage','bundle_slot',1,1,true,0,true,true,21),
 (pc.g('22'),pc.t('a'),'Spar-Getränk','bundle_slot',1,1,true,0,true,true,22),
 (pc.g('51'),pc.t('b'),'B Extras','options',0,1,false,0,true,true,1);
insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents,linked_product_id,price_override_cents,max_quantity,sort_order) values
 (pc.i('0101'),pc.t('a'),pc.g('01'),'Knoblauch',0,pc.p('07'),null,1,1),
 (pc.i('0102'),pc.t('a'),pc.g('01'),'Ketchup',0,pc.p('08'),null,1,2),
 (pc.i('0201'),pc.t('a'),pc.g('02'),'Käse',0,pc.p('05'),null,1,1),
 (pc.i('0202'),pc.t('a'),pc.g('02'),'Extra Fleisch',0,pc.p('06'),null,2,2),
 (pc.i('0203'),pc.t('a'),pc.g('02'),'Extra scharf',50,null,null,1,3),
 (pc.i('0204'),pc.t('a'),pc.g('02'),'Ohne Zwiebeln',0,null,null,1,4),
 (pc.i('0205'),pc.t('a'),pc.g('02'),'Ohne Soße',-20,null,null,1,5),
 (pc.i('0301'),pc.t('a'),pc.g('03'),'Cola',0,pc.p('03'),150,1,1),
 (pc.i('0401'),pc.t('a'),pc.g('04'),'Normal',0,null,null,1,1),
 (pc.i('0402'),pc.t('a'),pc.g('04'),'Groß',200,null,null,1,2),
 (pc.i('0501'),pc.t('a'),pc.g('05'),'Alte Sauce',30,null,null,1,1),
 (pc.i('0601'),pc.t('a'),pc.g('06'),'Käse gratis',0,pc.p('05'),null,1,1),
 (pc.i('0701'),pc.t('a'),pc.g('07'),'Ohne Brot',-100,null,null,1,1),
 (pc.i('1101'),pc.t('a'),pc.g('11'),'Köfte',0,pc.p('01'),null,1,1),
 (pc.i('1102'),pc.t('a'),pc.g('11'),'Pide',0,pc.p('02'),null,1,2),
 (pc.i('1201'),pc.t('a'),pc.g('12'),'Cola',0,pc.p('03'),null,1,1),
 (pc.i('1202'),pc.t('a'),pc.g('12'),'Ayran',0,pc.p('04'),50,1,2),
 (pc.i('1301'),pc.t('a'),pc.g('13'),'Käse',0,pc.p('05'),100,1,1),
 (pc.i('1302'),pc.t('a'),pc.g('13'),'Extra Fleisch',0,pc.p('06'),300,2,2),
 (pc.i('2101'),pc.t('a'),pc.g('21'),'Gratis-Beilage',0,pc.p('13'),null,1,1),
 (pc.i('2201'),pc.t('a'),pc.g('22'),'Wasser',0,pc.p('12'),null,1,1),
 (pc.i('5101'),pc.t('b'),pc.g('51'),'B Käse',80,null,null,1,1);
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order) values
 (pc.t('a'),pc.p('01'),pc.g('01'),1),(pc.t('a'),pc.p('01'),pc.g('02'),2),(pc.t('a'),pc.p('01'),pc.g('03'),3),
 (pc.t('a'),pc.p('01'),pc.g('05'),4),(pc.t('a'),pc.p('01'),pc.g('06'),5),
 (pc.t('a'),pc.p('02'),pc.g('04'),1),(pc.t('a'),pc.p('02'),pc.g('02'),2),
 (pc.t('a'),pc.p('14'),pc.g('07'),1),
 (pc.t('a'),pc.p('20'),pc.g('11'),1),(pc.t('a'),pc.p('20'),pc.g('12'),2),(pc.t('a'),pc.p('20'),pc.g('13'),3),
 (pc.t('a'),pc.p('22'),pc.g('21'),1),(pc.t('a'),pc.p('22'),pc.g('22'),2),
 (pc.t('b'),pc.p('51'),pc.g('51'),1);
-- Declared: every product except the Mystery and the menus; every option without a product.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products
 where id::text like 'c0a30000-%' and id not in (pc.p('11'),pc.p('20'),pc.p('22'));
insert into public.food_declarations(tenant_id,option_item_id) select tenant_id,id from public.product_option_group_items
 where id::text like 'c0a30000-%' and linked_product_id is null;

insert into public.tenant_delivery_settings(tenant_id,is_enabled) values (pc.t('a'),true),(pc.t('e'),false);
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,is_active,sort_order) values
 (pc.z('01'),pc.t('a'),'Innenstadt',250,1500,true,1),(pc.z('02'),pc.t('a'),'Alt',100,0,false,2),
 (pc.z('03'),pc.t('a'),'Nah',0,0,true,3),(pc.z('04'),pc.t('a'),'Teuer',590,0,true,4);
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code) values
 (pc.z('01'),pc.t('a'),'10115'),(pc.z('01'),pc.t('a'),'AB 12'),(pc.z('02'),pc.t('a'),'10117'),
 (pc.z('03'),pc.t('a'),'10119'),(pc.z('04'),pc.t('a'),'20095');

insert into auth.users(id,email,created_at) values
 (pc.u('01'),'u1@example.invalid',now()),(pc.u('02'),'u2@example.invalid',now()),(pc.u('03'),'u3@example.invalid',now());
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone) values
 ('c0a30000-0000-4000-8008-000000000001',pc.t('a'),pc.u('01'),'Kunde Eins','u1@example.invalid','0101'),
 ('c0a30000-0000-4000-8008-000000000002',pc.t('a'),pc.u('02'),'Kunde Zwei','u2@example.invalid','0202');
insert into public.loyalty_stamp_cards(id,tenant_id,name,stamps_required,reward_product_id,is_active,created_at) values
 (pc.k('01'),pc.t('a'),'Köfte-Karte',2,pc.p('03'),true,now()-interval '1 day'),
 (pc.k('02'),pc.t('a'),'Pide-Karte',2,pc.p('02'),false,now()-interval '1 day'),
 (pc.k('03'),pc.t('a'),'Beilagen-Karte',2,pc.p('13'),true,now()-interval '1 day');
insert into public.loyalty_stamp_card_products(tenant_id,card_id,product_id) values
 (pc.t('a'),pc.k('01'),pc.p('01')),(pc.t('a'),pc.k('02'),pc.p('01')),(pc.t('a'),pc.k('03'),pc.p('01'));
-- U1's earlier order: two Köfte, picked up.
insert into public.orders(id,tenant_id,customer_id,customer_name,customer_email,customer_phone,order_type,status,payment_method,payment_status,
  subtotal_cents,delivery_fee_cents,discount_cents,total_cents)
values ('c0a30000-0000-4000-8009-000000000001',pc.t('a'),'c0a30000-0000-4000-8008-000000000001','Kunde Eins','u1@example.invalid','0101',
  'pickup','picked_up','cash','paid',1500,0,0,1500);
insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate) values
 (pc.t('a'),'c0a30000-0000-4000-8009-000000000001',pc.p('01'),'Köfte',750,2,'[]',1500,7);
