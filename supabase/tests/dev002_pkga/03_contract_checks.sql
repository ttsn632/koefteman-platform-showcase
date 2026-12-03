-- DEV-002 Package A checks after the CONTRACT migration (revoke of the legacy order RPC).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A-04 the legacy RPC is closed for clients; the secure wrapper keeps creating orders through it.
do $$ declare f text := 'public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)'; begin
 assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
 assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
 assert has_function_privilege('anon','public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute');
end $$;
set role anon;
do $$ declare r jsonb; begin
 begin perform pkga_test.legacy_order('cash'); raise exception 'A-04 anon still calls the legacy RPC';
 exception when insufficient_privilege then null; end;
 -- Guests cannot pay cash (202611091001); the secure RPC refuses it before creating anything.
 begin perform pkga_test.secure_order('cash'); raise exception 'A-04 secure cash order accepted for a guest';
 exception when sqlstate '22023' then
  assert sqlerrm='Cash payment requires a customer account','secure guest cash: '||sqlerrm; end;
 r := pkga_test.secure_order('paypal');
 assert r->>'checkoutToken' ~ '^[0-9a-f]{64}$','secure paypal order has no token: '||r::text;
end $$;
reset role;
set role authenticated;
select pkga_test.as_customer() \g /dev/null
do $$ declare r jsonb; begin
 begin perform pkga_test.legacy_order('cash'); raise exception 'A-04 authenticated still calls the legacy RPC';
 exception when insufficient_privilege then null; end;
 r := pkga_test.secure_order('cash');
 assert r ? 'orderId' and r->>'checkoutToken' is null,'secure cash order for a signed-in customer: '||r::text;
 raise notice 'PASS A-04 contract state: legacy order RPC denied to anon/authenticated; secure RPC creates cash (signed in) and online orders, refuses guest cash';
end $$;
select pkga_test.as_guest() \g /dev/null
reset role;
