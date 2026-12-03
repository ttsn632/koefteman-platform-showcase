-- DEV-004 RLS / tenant isolation fixtures. Synthetic data only; run in a disposable, networkless database.
-- IDs are deterministic: <kind>0<t>d4-0000-4000-8000-0000000000<t>0 for tenant t in a, b, c (C is
-- inactive).
-- Extra rows of the victim customer use literal ids d4000000-0000-4000-<kind>-0000000000a2. Kinds:
-- 8000 tenant, 8001 category, 8002 product, 8003 product_option (legacy), 8004 linked option group,
-- 8014 unlinked option group, 8005 item in 8004, 8015 item in 8014, 8006 customer, 8007 address,
-- 8008 cash order, 8009 stripe order, 800a order item, 800b payment, 800c delivery zone,
-- 800d external mapping, 800e checkout attempt.
\set ON_ERROR_STOP on
create schema dev004;

create table dev004.actors(key text primary key, id uuid not null, email text not null);
insert into dev004.actors values
 ('owner_a',  'd4000000-0000-4000-8000-00000000a001','owner-a@example.invalid'),
 ('kitchen_a','d4000000-0000-4000-8000-00000000a002','kitchen-a@example.invalid'),
 ('owner_b',  'd4000000-0000-4000-8000-00000000b001','owner-b@example.invalid'),
 ('member_c', 'd4000000-0000-4000-8000-00000000c001','member-c@example.invalid'),
 ('cust_a',   'd4000000-0000-4000-8000-00000000a101','cust-a@example.invalid'),
 ('victim',   'd4000000-0000-4000-8000-00000000a102','victim@example.invalid'),
 ('cust_b',   'd4000000-0000-4000-8000-00000000b101','cust-b@example.invalid'),
 ('outsider', 'd4000000-0000-4000-8000-00000000e001','outsider@example.invalid'),
 -- auth email equals the address the victim typed into their customer profile
 ('taker',    'd4000000-0000-4000-8000-00000000e002','shared-inbox@example.invalid');
-- All fixture users have a confirmed e-mail (the attacker controls the inbox it registered).
insert into auth.users(id,email,aud,role,raw_user_meta_data,confirmed_at)
select id,email,'authenticated','authenticated',jsonb_build_object('name',key,'phone','+49000'),now() from dev004.actors;

create function dev004.id(p_kind text,p_tenant text) returns uuid language sql immutable as
$$ select (p_kind||'0'||p_tenant||'d4-0000-4000-8000-0000000000'||p_tenant||'0')::uuid $$;

insert into public.tenants(id,name,slug,domain,email,phone,is_active) values
 (dev004.id('8000','a'),'DEV004 A','dev004-a','a.dev004.invalid','a@example.invalid','+49111',true),
 (dev004.id('8000','b'),'DEV004 B','dev004-b','b.dev004.invalid','b@example.invalid','+49222',true),
 (dev004.id('8000','c'),'DEV004 C (inactive)','dev004-c','c.dev004.invalid','c@example.invalid','+49333',false);
insert into public.tenant_users(tenant_id,user_id,role) values
 (dev004.id('8000','a'),'d4000000-0000-4000-8000-00000000a001','owner'),
 (dev004.id('8000','a'),'d4000000-0000-4000-8000-00000000a002','kitchen'),
 (dev004.id('8000','b'),'d4000000-0000-4000-8000-00000000b001','owner'),
 (dev004.id('8000','c'),'d4000000-0000-4000-8000-00000000c001','owner');

do $$ declare s text; t uuid; begin
 foreach s in array array['a','b','c'] loop
  t := dev004.id('8000',s);
  insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
   select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d;
  insert into public.tenant_delivery_settings(tenant_id,is_enabled) values(t,true);
  insert into public.tenant_delivery_zones(id,tenant_id,name,delivery_fee_cents) values(dev004.id('800c',s),t,'Zone '||s,200);
  insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code)
   values(dev004.id('800c',s),t,case s when 'a' then '10115' when 'b' then '20095' else '80331' end);
  insert into public.categories(id,tenant_id,name,slug) values(dev004.id('8001',s),t,'Kat '||s,'kat-'||s);
  insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,
    purchase_price_net_cents,stock_quantity,minimum_stock,sku,ean,food_cost_net_cents,packaging_cost_net_cents)
   values(dev004.id('8002',s),t,dev004.id('8001',s),'Produkt '||s,'produkt-'||s,900,900,420,12,3,'SKU-'||s,'40000000000'||s,310,25);
  insert into public.product_options(id,tenant_id,product_id,name) values(dev004.id('8003',s),t,dev004.id('8002',s),'Legacy '||s);
  insert into public.product_option_groups(id,tenant_id,name) values(dev004.id('8004',s),t,'Gruppe '||s),(dev004.id('8014',s),t,'Frei '||s);
  insert into public.product_option_group_items(id,tenant_id,group_id,name,price_delta_cents)
   values(dev004.id('8005',s),t,dev004.id('8004',s),'Extra '||s,50),(dev004.id('8015',s),t,dev004.id('8014',s),'Frei-Item '||s,0);
  insert into public.product_option_group_products(tenant_id,product_id,group_id) values(t,dev004.id('8002',s),dev004.id('8004',s));
  insert into public.product_external_mappings(id,tenant_id,product_id,provider,external_id) values(dev004.id('800d',s),t,dev004.id('8002',s),'hellocash','hc-'||s);
  insert into public.category_external_mappings(tenant_id,category_id,provider,external_id) values(t,dev004.id('8001',s),'hellocash','hc-cat-'||s);
  insert into public.integration_jobs(tenant_id,provider,kind,subject_type,subject_id) values(t,'hellocash','article.push','product',dev004.id('8002',s));
  insert into public.integration_sync_events(tenant_id,provider,kind,outcome) values(t,'hellocash','catalog.import','info');
  insert into public.integration_remote_items(tenant_id,provider,item_type,external_id) values(t,'hellocash','article','hc-'||s);
  insert into public.integration_batches(tenant_id,provider,kind) values(t,'hellocash','catalog.create');
  insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values(t,'stripe','connected','acct_dev004_'||s);
  insert into public.tenant_email_settings(tenant_id,primary_email) values(t,'orders-'||s||'@example.invalid');
  insert into public.tenant_order_acceptance(tenant_id,mode) values(t,'open');
  insert into public.tenant_order_acceptance_events(tenant_id,source,previous_mode,mode) values(t,'admin_ui','open','open');
 end loop;
end $$;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id)
 values(dev004.id('8000','a'),'paypal','connected','MERCHANTDEV004A');

-- Customers: cust_a and victim in A, cust_b in B, one account-less customer in C, and an orphaned row in A
-- (account deleted, auth_user_id nulled) that carries the outsider's e-mail.
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone) values
 (dev004.id('8006','a'),dev004.id('8000','a'),'d4000000-0000-4000-8000-00000000a101','Cust A','cust-a@example.invalid','+49100'),
 -- victim typed a different (shared/work) inbox at checkout than their login e-mail
 ('d4000000-0000-4000-8006-0000000000a2',dev004.id('8000','a'),'d4000000-0000-4000-8000-00000000a102','Victim','shared-inbox@example.invalid','+49101'),
 ('d4000000-0000-4000-8006-0000000000a3',dev004.id('8000','a'),null,'Orphan','outsider@example.invalid','+49103'),
 (dev004.id('8006','b'),dev004.id('8000','b'),'d4000000-0000-4000-8000-00000000b101','Cust B','cust-b@example.invalid','+49200'),
 (dev004.id('8006','c'),dev004.id('8000','c'),null,'Cust C','cust-c@example.invalid','+49300');
insert into public.customer_addresses(id,tenant_id,customer_id,address_line1,postal_code,city) values
 (dev004.id('8007','a'),dev004.id('8000','a'),dev004.id('8006','a'),'A-Strasse 1','10115','Berlin'),
 ('d4000000-0000-4000-8007-0000000000a2',dev004.id('8000','a'),'d4000000-0000-4000-8006-0000000000a2','Geheimweg 7','10115','Berlin'),
 (dev004.id('8007','b'),dev004.id('8000','b'),dev004.id('8006','b'),'B-Strasse 1','20095','Hamburg');

-- Orders (inserted as postgres: the online-payment guard only restricts anon/authenticated).
insert into public.orders(id,tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,subtotal_cents,total_cents) values
 (dev004.id('8008','a'),dev004.id('8000','a'),dev004.id('8006','a'),'Cust A','cust-a@example.invalid','+49100','cash','pending',900,900),
 ('d4000000-0000-4000-8008-0000000000a2',dev004.id('8000','a'),'d4000000-0000-4000-8006-0000000000a2','Victim','shared-inbox@example.invalid','+49101','cash','paid',900,900),
 (dev004.id('8009','a'),dev004.id('8000','a'),null,'Guest A','guest-a@example.invalid','+49102','stripe','pending',900,900),
 (dev004.id('8008','b'),dev004.id('8000','b'),dev004.id('8006','b'),'Cust B','cust-b@example.invalid','+49200','cash','pending',900,900),
 (dev004.id('8009','b'),dev004.id('8000','b'),null,'Guest B','guest-b@example.invalid','+49202','stripe','pending',900,900),
 (dev004.id('8008','c'),dev004.id('8000','c'),dev004.id('8006','c'),'Cust C','cust-c@example.invalid','+49300','cash','pending',900,900);
insert into public.order_items(id,tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents) values
 (dev004.id('800a','a'),dev004.id('8000','a'),dev004.id('8008','a'),dev004.id('8002','a'),'Produkt a',900,1,900),
 ('d4000000-0000-4000-800a-0000000000a2',dev004.id('8000','a'),'d4000000-0000-4000-8008-0000000000a2',dev004.id('8002','a'),'Produkt a',900,1,900),
 (dev004.id('800a','b'),dev004.id('8000','b'),dev004.id('8008','b'),dev004.id('8002','b'),'Produkt b',900,1,900),
 (dev004.id('800a','c'),dev004.id('8000','c'),dev004.id('8008','c'),dev004.id('8002','c'),'Produkt c',900,1,900);
insert into public.payments(id,tenant_id,order_id,provider,status,amount_cents) values
 (dev004.id('800b','a'),dev004.id('8000','a'),dev004.id('8008','a'),'cash','pending',900),
 (dev004.id('800b','b'),dev004.id('8000','b'),dev004.id('8008','b'),'cash','pending',900);

-- Online checkout state for the stripe orders (service-role tables).
insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
 select dev004.id('8009',s),dev004.id('8000',s),extensions.digest(repeat(s,64),'sha256'),now()+interval '15 minutes' from unnest(array['a','b']) s;
insert into public.checkout_attempts(id,order_id,tenant_id,provider,status,amount_cents,currency,provider_account,provider_reference,approval_url)
 select dev004.id('800e',s),dev004.id('8009',s),dev004.id('8000',s),'stripe','ready',900,'EUR','acct_dev004_'||s,'cs_dev004_'||s,'https://checkout.invalid/'||s
 from unnest(array['a','b']) s;
insert into public.checkout_webhook_events(provider,provider_account,event_id,attempt_id)
 select 'stripe','acct_dev004_'||s,'evt_dev004_'||s,dev004.id('800e',s) from unnest(array['a','b']) s;
insert into public.order_notification_outbox(tenant_id,order_id,event)
 select dev004.id('8000',s),dev004.id('8008',s),'order_confirmed' from unnest(array['a','b']) s;
-- Payment alert audit (DEV-002 Package B): one raised alert per tenant.
insert into public.order_payment_alert_events(tenant_id,order_id,alert,action,source,provider_event_id)
 select dev004.id('8000',s),dev004.id('8009',s),'payment_late_confirmed','raised','webhook','evt_dev004_'||s from unnest(array['a','b']) s;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
