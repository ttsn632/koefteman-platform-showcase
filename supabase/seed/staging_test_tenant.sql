-- Staging test tenant (docs/STAGING.md). Synthetic data only: no real customer, tenant or payment
-- data. Run once in the STAGING project's SQL editor after all migrations. It is idempotent.
-- It refuses to run in a database that holds any other tenant, so it can never touch production.
do $guard$
begin
 if exists(select 1 from public.tenants where id<>'5ea90000-0000-4000-8000-000000000001') then
  raise exception 'This database already has other tenants. The staging seed only runs on the staging project.';
 end if;
end
$guard$;

insert into public.tenants(id,name,slug,domain,phone,email,address_line1,postal_code,city)
values('5ea90000-0000-4000-8000-000000000001','Teststube Staging','staging-test','test-bestellen.koefteman.example',
 '+49 30 0000000','staging-tenant@example.invalid','Musterstraße 1','10115','Berlin')
on conflict(id) do nothing;

-- Open around the clock, so test orders work at any time. Pause and close-for-today are tested in admin.
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select '5ea90000-0000-4000-8000-000000000001',d,false,time '00:00',time '23:59' from generate_series(1,7) d
on conflict do nothing;

insert into public.tenant_delivery_settings(tenant_id,is_enabled,delivery_fee_cents,minimum_order_cents)
values('5ea90000-0000-4000-8000-000000000001',true,250,1000)
on conflict(tenant_id) do nothing;
insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents,minimum_order_cents,sort_order)
values('5ea90000-0000-4000-8000-0000000000d1','5ea90000-0000-4000-8000-000000000001','Testzone Mitte',250,1000,10)
on conflict(id) do nothing;
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code)
select '5ea90000-0000-4000-8000-0000000000d1','5ea90000-0000-4000-8000-000000000001',p from unnest(array['10115','10117','10119']) p
on conflict do nothing;

-- Payment providers start disconnected; connect them in staging admin with Stripe test mode and the PayPal sandbox.
insert into public.tenant_integrations(tenant_id,provider)
values('5ea90000-0000-4000-8000-000000000001','stripe'),('5ea90000-0000-4000-8000-000000000001','paypal')
on conflict(tenant_id,provider) do nothing;

-- No mail domain and an undeliverable example.invalid address: staging sends no e-mail by default. Only the
-- optional opt-in in docs/STAGING.md section 11 enables it, with a test-only Resend key and operator-owned addresses.
insert into public.tenant_email_settings(tenant_id,primary_email)
values('5ea90000-0000-4000-8000-000000000001','staging-tenant@example.invalid')
on conflict(tenant_id) do nothing;

insert into public.categories(id,tenant_id,name,slug,sort_order) values
 ('5ea90000-0000-4000-8000-0000000000c1','5ea90000-0000-4000-8000-000000000001','Hauptgerichte','hauptgerichte',10),
 ('5ea90000-0000-4000-8000-0000000000c2','5ea90000-0000-4000-8000-000000000001','Getränke','getraenke',20)
on conflict(id) do nothing;

insert into public.products(id,tenant_id,category_id,name,slug,description,price_cents,
 selling_price_gross_cents,selling_price_net_cents,tax_rate,sort_order)
select v.id::uuid,'5ea90000-0000-4000-8000-000000000001',v.category::uuid,v.name,v.slug,v.description,v.price,
 v.price,round(v.price/(1+v.tax_rate/100.0)),v.tax_rate,v.sort_order
from (values
 ('5ea90000-0000-4000-8000-0000000000e1','5ea90000-0000-4000-8000-0000000000c1','Testgericht im Brot','testgericht-im-brot','Testprodukt für Staging.',750,7.0,10),
 ('5ea90000-0000-4000-8000-0000000000e2','5ea90000-0000-4000-8000-0000000000c1','Testteller','testteller','Testprodukt für Staging.',1350,7.0,20),
 ('5ea90000-0000-4000-8000-0000000000e3','5ea90000-0000-4000-8000-0000000000c2','Testgetränk 0,33 l','testgetraenk-033','Testprodukt für Staging.',250,19.0,30)
) as v(id,category,name,slug,description,price,tax_rate,sort_order)
on conflict(id) do nothing;

-- One required option group, so option pricing and the kitchen view can be checked.
insert into public.product_option_groups(id,tenant_id,name,min_selections,max_selections,is_required,sort_order)
values('5ea90000-0000-4000-8000-0000000000f1','5ea90000-0000-4000-8000-000000000001','Sauce wählen',1,1,true,10)
on conflict(id) do nothing;
insert into public.product_option_group_products(tenant_id,product_id,group_id,sort_order)
select '5ea90000-0000-4000-8000-000000000001','5ea90000-0000-4000-8000-0000000000e1','5ea90000-0000-4000-8000-0000000000f1',10
where not exists(select 1 from public.product_option_group_products
 where product_id='5ea90000-0000-4000-8000-0000000000e1' and group_id='5ea90000-0000-4000-8000-0000000000f1');
insert into public.product_option_group_items(tenant_id,group_id,name,price_delta_cents,sort_order)
select '5ea90000-0000-4000-8000-000000000001','5ea90000-0000-4000-8000-0000000000f1',v.name,v.delta,v.sort_order
from (values('Knoblauch',0,10),('Scharf',0,20),('Extra Käse',100,30)) as v(name,delta,sort_order)
where not exists(select 1 from public.product_option_group_items i
 where i.group_id='5ea90000-0000-4000-8000-0000000000f1' and i.name=v.name);

-- Only declared products and options are orderable (202610151432). The synthetic test items are declared empty
-- (none of the 14 allergens, no additives); change them in the admin to try the blocked state.
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where tenant_id='5ea90000-0000-4000-8000-000000000001'
on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
select tenant_id,id from public.product_option_group_items
where tenant_id='5ea90000-0000-4000-8000-000000000001' and linked_product_id is null
on conflict do nothing;
