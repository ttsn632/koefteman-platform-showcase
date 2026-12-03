-- DEV-002 Package A SQL fixtures. Synthetic data only; run in a disposable, networkless database.
create schema pkga_test;
create table pkga_test.kv(k text primary key, v text);
grant usage on schema pkga_test to anon, authenticated, service_role;
grant all on pkga_test.kv to anon, authenticated, service_role;
insert into public.tenants(id,name,slug) values
 ('a6000000-0000-4000-8000-000000000001','PKGA Test One','pkga-test-one');
-- Open around the clock (tenant_is_open guard of create_public_order_v1).
delete from public.tenant_opening_hours where tenant_id='a6000000-0000-4000-8000-000000000001';
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'a6000000-0000-4000-8000-000000000001',d,false,time '00:00',time '23:59:59' from generate_series(1,7) d;
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('a6000000-0000-4000-8000-0000000000f1','a6000000-0000-4000-8000-000000000001','PKGA Koefte','pkga-koefte',1500);
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('a6000000-0000-4000-8000-000000000001','stripe','connected','acct_pkga_one'),
 ('a6000000-0000-4000-8000-000000000001','paypal','connected','merchant_pkga_one');
-- Order RPC arguments as the ordering client sends them (pickup, one product).
create function pkga_test.legacy_order(p_method text) returns uuid language sql as $$
 select public.create_public_order_v1('a6000000-0000-4000-8000-000000000001',
   '{"name":"PKGA Guest","email":"guest@example.invalid","phone":"0"}','pickup',p_method::public.payment_method,null,null,
   '[{"product_id":"a6000000-0000-4000-8000-0000000000f1","quantity":1}]') $$;
create function pkga_test.secure_order(p_method text) returns jsonb language sql as $$
 select public.create_public_order_secure_v1('a6000000-0000-4000-8000-000000000001',
   '{"name":"PKGA Guest","email":"guest@example.invalid","phone":"0"}','pickup',p_method::public.payment_method,null,null,
   '[{"product_id":"a6000000-0000-4000-8000-0000000000f1","quantity":1}]') $$;
-- A shop customer (no tenant membership): cash needs a customer account (202611091001), so the authenticated
-- checks run signed in as this user; as_guest() clears the session again.
insert into auth.users(id,email,created_at) values
 ('a6000000-0000-4000-8000-0000000000c1','pkga-customer@example.invalid',now());
create function pkga_test.as_customer() returns void language sql as $$
 select set_config('request.jwt.claim.sub','a6000000-0000-4000-8000-0000000000c1',false),
  set_config('request.jwt.claims','{"sub":"a6000000-0000-4000-8000-0000000000c1","role":"authenticated"}',false) $$;
create function pkga_test.as_guest() returns void language sql as $$
 select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false) $$;
grant execute on all functions in schema pkga_test to anon, authenticated, service_role;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
