-- Checkout payment method fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: Stripe connected, PayPal marked connected but without a bound account. Tenant two: PayPal connected,
-- Stripe disabled. Tenant three: Stripe connected but the tenant is suspended. Tenant four: no integration rows.
insert into public.tenants(id,name,slug) values
 ('c7000000-0000-4000-8000-000000000001','Payment Test One','payment-test-one'),
 ('c7000000-0000-4000-8000-000000000002','Payment Test Two','payment-test-two'),
 ('c7000000-0000-4000-8000-000000000003','Payment Test Suspended','payment-test-suspended'),
 ('c7000000-0000-4000-8000-000000000004','Payment Test Four','payment-test-four');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('c7000000-0000-4000-8000-000000000001','stripe','connected','acct_payment_one',now()),
 ('c7000000-0000-4000-8000-000000000001','paypal','connected',null,null),
 ('c7000000-0000-4000-8000-000000000002','paypal','connected','PAYPALMERCHANTTWO',now()),
 ('c7000000-0000-4000-8000-000000000002','stripe','disabled','acct_payment_two',null),
 ('c7000000-0000-4000-8000-000000000003','stripe','connected','acct_payment_three',now());
update public.tenants set is_active=false where id='c7000000-0000-4000-8000-000000000003';
-- Every tenant is open all week and sells one declared product.
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d,
 unnest(array['c7000000-0000-4000-8000-000000000001','c7000000-0000-4000-8000-000000000002','c7000000-0000-4000-8000-000000000004']::uuid[]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.products(id,tenant_id,name,slug,price_cents,is_available) values
 ('c7000000-0000-4000-8001-000000000001','c7000000-0000-4000-8000-000000000001','Köfte Teller','koefte-teller',1290,true),
 ('c7000000-0000-4000-8001-000000000002','c7000000-0000-4000-8000-000000000002','Pide','pide',900,true),
 ('c7000000-0000-4000-8001-000000000004','c7000000-0000-4000-8000-000000000004','Ayran','ayran',250,true);
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where id::text like 'c7000000-0000-4000-8001-%';
-- Places a guest pickup order of the tenant's product with the given payment method.
create function public.pm_test_order(p_tenant uuid, p_product uuid, p_method text) returns jsonb language sql as $$
 select public.create_public_order_secure_v1(p_tenant,'{"name":"Payment Guest","email":"guest@example.invalid","phone":"0"}',
  'pickup',p_method::public.payment_method,null,null,jsonb_build_array(jsonb_build_object('product_id',p_product))) $$;
grant execute on function public.pm_test_order(uuid,uuid,text) to anon;
-- Asserts the order is refused with 22023 and the given message.
create function public.pm_test_refused(p_tenant uuid, p_product uuid, p_method text, p_message text) returns void language plpgsql as $$
begin
 perform public.pm_test_order(p_tenant,p_product,p_method);
 raise exception 'expected the % order to be refused for tenant %', p_method, p_tenant;
exception when sqlstate '22023' then
 if sqlerrm<>p_message then raise exception 'expected "%" but got "%"', p_message, sqlerrm; end if;
end $$;
grant execute on function public.pm_test_refused(uuid,uuid,text,text) to anon;
-- A registered shop customer (auth user without membership) for the cash checks.
insert into auth.users(id,email,created_at) values ('c7000000-0000-4000-8002-000000000001','registered@example.invalid',now());
-- Makes the next statements run as that customer (p_signed_in) or as a guest.
create function public.pm_test_as(p_signed_in boolean) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', case when p_signed_in then 'c7000000-0000-4000-8002-000000000001' else '' end, false);
 perform set_config('request.jwt.claims', case when p_signed_in then json_build_object('sub','c7000000-0000-4000-8002-000000000001','role','authenticated')::text else '' end, false);
end $$;
grant execute on function public.pm_test_as(boolean) to anon, authenticated;
-- Places a cash order of the given type through the shop RPC (create_public_order_secure_v2).
create function public.pm_test_cash_order(p_tenant uuid, p_product uuid, p_type text) returns jsonb language sql as $$
 select public.create_public_order_secure_v2(p_tenant,'{"name":"Payment Cash","email":"cash@example.invalid","phone":"0"}',
  p_type,'cash'::public.payment_method,null,
  case when p_type='delivery' then '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Berlin"}'::jsonb end,
  jsonb_build_array(jsonb_build_object('product_id',p_product)),'{"expectedTotalCents":100000}'::jsonb) $$;
grant execute on function public.pm_test_cash_order(uuid,uuid,text) to anon, authenticated;
-- Asserts a cash order of the given type is refused as guest cash (22023, hint cash_requires_account).
create function public.pm_test_cash_refused(p_tenant uuid, p_product uuid, p_type text) returns void language plpgsql as $$
declare v_hint text; begin
 perform public.pm_test_cash_order(p_tenant,p_product,p_type);
 raise exception 'expected the guest % cash order to be refused', p_type;
exception when sqlstate '22023' then
 get stacked diagnostics v_hint = pg_exception_hint;
 if sqlerrm<>'Cash payment requires a customer account' or v_hint is distinct from 'cash_requires_account' then
  raise exception 'expected the guest cash refusal but got "%" (hint %)', sqlerrm, v_hint;
 end if;
end $$;
grant execute on function public.pm_test_cash_refused(uuid,uuid,text) to anon, authenticated;
