-- Checkout payment method sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- C-01 grants: the shop RPC is public, the helper is closed, integrations stay unreadable for anon.
do $$ begin
 assert has_function_privilege('anon','public.get_checkout_payment_methods_v1(uuid)','execute'),'anon may not read the payment methods';
 assert has_function_privilege('authenticated','public.get_checkout_payment_methods_v1(uuid)','execute'),'authenticated may not read the payment methods';
 assert not has_function_privilege('anon','public.tenant_accepts_payment_method(uuid,public.payment_method)','execute')
  and not has_function_privilege('authenticated','public.tenant_accepts_payment_method(uuid,public.payment_method)','execute'),'API role may execute the helper';
 assert not has_table_privilege('anon','public.tenant_integrations','select'),'anon may read tenant_integrations';
 raise notice 'PASS C-01 grants: shop RPC public, helper and integrations closed';
end $$;

-- C-02 anon reads one boolean per method: a provider counts only when connected with a bound account;
-- a suspended or unknown tenant returns null. No account id or status detail is exposed.
set role anon;
do $$ declare v jsonb; begin
 v := public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-000000000001');
 assert v='{"cash":true,"stripe":true,"paypal":false}'::jsonb,'tenant one '||v::text;
 v := public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-000000000002');
 assert v='{"cash":true,"stripe":false,"paypal":true}'::jsonb,'tenant two '||v::text;
 v := public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-000000000004');
 assert v='{"cash":true,"stripe":false,"paypal":false}'::jsonb,'tenant four '||v::text;
 assert public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-000000000003') is null,'suspended tenant';
 assert public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-0000000000ff') is null,'unknown tenant';
 raise notice 'PASS C-02 storefront sees only connected providers; suspended and unknown tenants get null';
end $$;

-- C-03 the order RPC refuses a provider the tenant has not connected before any order exists, and still
-- accepts connected providers; a guest cash order is refused (cash is only for registered customers, C-05).
do $$ declare v jsonb; begin
 perform public.pm_test_refused('c7000000-0000-4000-8000-000000000001','c7000000-0000-4000-8001-000000000001','paypal','payment method not available: paypal');
 perform public.pm_test_refused('c7000000-0000-4000-8000-000000000002','c7000000-0000-4000-8001-000000000002','stripe','payment method not available: stripe');
 perform public.pm_test_refused('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','stripe','payment method not available: stripe');
 perform public.pm_test_refused('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','paypal','payment method not available: paypal');
 v := public.pm_test_order('c7000000-0000-4000-8000-000000000001','c7000000-0000-4000-8001-000000000001','stripe');
 assert v->>'orderId' is not null and length(v->>'checkoutToken')=64,'stripe order '||v::text;
 v := public.pm_test_order('c7000000-0000-4000-8000-000000000002','c7000000-0000-4000-8001-000000000002','paypal');
 assert v->>'orderId' is not null and length(v->>'checkoutToken')=64,'paypal order '||v::text;
end $$;
reset role;
do $$ begin
 assert (select string_agg(payment_method::text,',' order by payment_method::text) from public.orders where tenant_id::text like 'c7000000-%')='paypal,stripe',
  'refused orders leave no order behind';
 raise notice 'PASS C-03 unconnected providers are refused (22023) without an order; connected providers are accepted';
end $$;

-- C-04 a provider that loses its connection disappears from the shop and is refused by the order RPC.
update public.tenant_integrations set status='error' where tenant_id='c7000000-0000-4000-8000-000000000001' and provider='stripe';
set role anon;
do $$ begin
 assert public.get_checkout_payment_methods_v1('c7000000-0000-4000-8000-000000000001')='{"cash":true,"stripe":false,"paypal":false}'::jsonb,'after error';
 perform public.pm_test_refused('c7000000-0000-4000-8000-000000000001','c7000000-0000-4000-8001-000000000001','stripe','payment method not available: stripe');
 raise notice 'PASS C-04 a disconnected provider is hidden and refused';
end $$;
reset role;

-- C-05 cash is only for registered customers: a guest cash order is refused for pickup and for delivery (through the
-- shop RPC and the legacy secure_v1 path) before any order exists; a signed-in customer keeps cash at pickup.
set role anon;
do $$ begin
 perform public.pm_test_as(false);
 perform public.pm_test_cash_refused('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','pickup');
 perform public.pm_test_cash_refused('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','delivery');
 begin
  perform public.pm_test_order('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','cash');
  raise exception 'expected the guest pickup cash order (secure_v1) to be refused';
 exception when sqlstate '22023' then
  assert sqlerrm='Cash payment requires a customer account','secure_v1 '||sqlerrm;
 end;
end $$;
reset role;
do $$ begin
 assert not exists (select 1 from public.orders where tenant_id='c7000000-0000-4000-8000-000000000004'),'a refused guest cash order left an order behind';
end $$;
set role authenticated;
do $$ declare v jsonb; begin
 perform public.pm_test_as(true);
 v := public.pm_test_cash_order('c7000000-0000-4000-8000-000000000004','c7000000-0000-4000-8001-000000000004','pickup');
 assert v->>'orderId' is not null and v->>'checkoutToken' is null,'registered pickup cash order '||v::text;
 perform public.pm_test_as(false);
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders o join public.customers c on c.id=o.customer_id
  where o.tenant_id='c7000000-0000-4000-8000-000000000004' and o.payment_method='cash' and o.order_type='pickup'
   and c.auth_user_id='c7000000-0000-4000-8002-000000000001')=1,'registered pickup cash order stored for the customer';
 raise notice 'PASS C-05 guest cash is refused for pickup and delivery (22023, cash_requires_account) without an order; registered pickup cash is accepted';
end $$;
