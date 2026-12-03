-- DEV-002 Package C SQL fixtures. Synthetic data only; run in a disposable, networkless database.
\set ON_ERROR_STOP on
create schema pkgc_test;
grant usage on schema pkgc_test to anon, authenticated, service_role;
create table pkgc_test.kv(k text primary key, v text);
grant all on pkgc_test.kv to anon, authenticated, service_role;
insert into public.tenants(id,name,slug) values
 ('c6000000-0000-4000-8000-000000000001','PkgC One','pkgc-one'),
 ('c6000000-0000-4000-8000-000000000002','PkgC Two','pkgc-two');
-- Open around the clock so the public order RPC accepts orders at any test time.
delete from public.tenant_opening_hours where tenant_id in ('c6000000-0000-4000-8000-000000000001','c6000000-0000-4000-8000-000000000002');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59'
from unnest(array['c6000000-0000-4000-8000-000000000001','c6000000-0000-4000-8000-000000000002']::uuid[]) t
cross join generate_series(1,7) d;
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('c6000000-0000-4000-8000-0000000000f1','c6000000-0000-4000-8000-000000000001','PkgC Koefte','pkgc-koefte',1500);
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('c6000000-0000-4000-8000-000000000001','stripe','connected','acct_pkgc_one'),
 ('c6000000-0000-4000-8000-000000000001','paypal','connected','merchant_pkgc_one');
-- A guest order through the real public RPC, so the capability token is issued as in production.
create function pkgc_test.guest_order(p_method text) returns jsonb language sql as $$
 select public.create_public_order_secure_v1('c6000000-0000-4000-8000-000000000001',
   '{"name":"PkgC Guest","email":"guest@example.invalid","phone":"0"}','pickup',p_method::public.payment_method,null,null,
   '[{"product_id":"c6000000-0000-4000-8000-0000000000f1","quantity":1}]') $$;
-- A shop customer without tenant membership: cash needs a customer account (202611091001), so the cash
-- order is placed signed in as this user.
insert into auth.users(id,email,created_at) values
 ('c6000000-0000-4000-8000-0000000000c1','pkgc-customer@example.invalid',now());
-- Claims and starts the provider checkout for a guest order; returns the attempt.
create function pkgc_test.start(p_order jsonb,p_provider text,p_reference text) returns jsonb language plpgsql as $$
declare a jsonb; begin
 a := public.claim_checkout_attempt_v1((p_order->>'orderId')::uuid,'c6000000-0000-4000-8000-000000000001',p_order->>'checkoutToken',p_provider);
 if a is null or not public.complete_checkout_attempt_v1((a->>'id')::uuid,p_reference,'https://provider.invalid/'||p_reference) then
  raise exception 'fixture start failed for %',p_reference;
 end if;
 return a;
end $$;
-- Ages a capture reservation so reconciliation may release it (its 5-minute guard).
create function pkgc_test.age_capture(p_order uuid) returns void language sql security definer as $$
 update public.checkout_attempts set capture_started_at=now()-interval '11 minutes' where order_id=p_order $$;
create function pkgc_test.attempt(p_order uuid) returns public.checkout_attempts language sql security definer as $$
 select * from public.checkout_attempts where order_id=p_order $$;
grant execute on all functions in schema pkgc_test to anon, authenticated, service_role;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
