-- DEV-002 Package B SQL fixtures. Synthetic data only; run in a disposable, networkless database.
\set ON_ERROR_STOP on
create schema pkgb_test;
grant usage on schema pkgb_test to anon, authenticated, service_role;
create table pkgb_test.kv(k text primary key, v text);
grant all on pkgb_test.kv to anon, authenticated, service_role;
insert into public.tenants(id,name,slug) values
 ('b5000000-0000-4000-8000-000000000001','PkgB One','pkgb-one'),
 ('b5000000-0000-4000-8000-000000000002','PkgB Two','pkgb-two');
-- Open around the clock so the public order RPC accepts orders at any test time.
delete from public.tenant_opening_hours where tenant_id in ('b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-000000000002');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59'
from unnest(array['b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-000000000002']::uuid[]) t
cross join generate_series(1,7) d;
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('b5000000-0000-4000-8000-0000000000f1','b5000000-0000-4000-8000-000000000001','PkgB Koefte','pkgb-koefte',1500);
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('b5000000-0000-4000-8000-000000000001','stripe','connected','acct_pkgb_one'),
 ('b5000000-0000-4000-8000-000000000001','paypal','connected','merchant_pkgb_one');
insert into auth.users(id,email) values
 ('b5000000-0000-4000-8000-0000000000a1','pkgb-admin@example.invalid'),
 ('b5000000-0000-4000-8000-0000000000b1','pkgb-staff@example.invalid'),
 ('b5000000-0000-4000-8000-0000000000c1','pkgb-kitchen@example.invalid'),
 ('b5000000-0000-4000-8000-0000000000d1','pkgb-driver@example.invalid'),
 ('b5000000-0000-4000-8000-0000000000e2','pkgb-other-admin@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-0000000000a1','admin'),
 ('b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-0000000000b1','staff'),
 ('b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-0000000000c1','kitchen'),
 ('b5000000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-0000000000d1','driver'),
 ('b5000000-0000-4000-8000-000000000002','b5000000-0000-4000-8000-0000000000e2','admin');

-- Acts as a signed-in tenant member, as the admin app's PostgREST requests would.
create function pkgb_test.as_member(p_user uuid) returns void language sql as $$
 select set_config('request.jwt.claim.sub',coalesce(p_user::text,''),false),
        set_config('request.jwt.claims',case when p_user is null then '' else json_build_object('sub',p_user,'role','authenticated')::text end,false) $$;
-- A guest order through the real public RPC, so the capability token is issued as in production.
create function pkgb_test.guest_order(p_method text) returns jsonb language sql as $$
 select public.create_public_order_secure_v1('b5000000-0000-4000-8000-000000000001',
   '{"name":"PkgB Guest","email":"guest@example.invalid","phone":"0"}','pickup',p_method::public.payment_method,null,null,
   '[{"product_id":"b5000000-0000-4000-8000-0000000000f1","quantity":1}]') $$;
-- Claims and starts the provider checkout for a guest order; returns the attempt.
create function pkgb_test.start(p_order jsonb,p_provider text,p_reference text) returns jsonb language plpgsql as $$
declare a jsonb; begin
 a := public.claim_checkout_attempt_v1((p_order->>'orderId')::uuid,'b5000000-0000-4000-8000-000000000001',p_order->>'checkoutToken',p_provider);
 if a is null or not public.complete_checkout_attempt_v1((a->>'id')::uuid,p_reference,'https://provider.invalid/'||p_reference) then
  raise exception 'fixture start failed for %',p_reference;
 end if;
 return a;
end $$;
create function pkgb_test.outbox(p_order uuid,p_event text) returns bigint language sql security definer as $$
 select count(*) from public.order_notification_outbox where order_id=p_order and event=p_event $$;
create function pkgb_test.alerts(p_order uuid) returns text language sql security definer as $$
 select coalesce(string_agg(alert||':'||action||':'||coalesce(source,'-')||':'||coalesce(decision,'-'),',' order by id),'')
 from public.order_payment_alert_events where order_id=p_order $$;
grant execute on all functions in schema pkgb_test to anon, authenticated, service_role;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
