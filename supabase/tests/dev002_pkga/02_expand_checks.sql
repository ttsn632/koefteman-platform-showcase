-- DEV-002 Package A checks in the EXPAND state (all migrations except the contract revoke).
-- Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A-01 (review V-D1/V-D2): during the release window both clients can order.
-- The live client calls create_public_order_v1, the new client create_public_order_secure_v1.
-- Guests pay online; both RPCs refuse guest cash (202611091001), signed-in customers keep cash.
set role anon;
do $$ declare r jsonb; begin
 begin perform pkga_test.legacy_order('cash'); raise exception 'legacy cash order accepted for a guest';
 exception when sqlstate '22023' then
  assert sqlerrm='Cash payment requires a customer account','legacy guest cash: '||sqlerrm; end;
 assert pkga_test.legacy_order('stripe') is not null,'legacy stripe order failed for anon';
 begin perform pkga_test.secure_order('cash'); raise exception 'secure cash order accepted for a guest';
 exception when sqlstate '22023' then
  assert sqlerrm='Cash payment requires a customer account','secure guest cash: '||sqlerrm; end;
 r := pkga_test.secure_order('stripe');
 assert r->>'checkoutToken' ~ '^[0-9a-f]{64}$','secure stripe order has no token: '||r::text;
 insert into pkga_test.kv values('stripe_order',r->>'orderId'),('stripe_token',r->>'checkoutToken');
end $$;
reset role;
set role authenticated;
select pkga_test.as_customer() \g /dev/null
do $$ begin
 assert pkga_test.legacy_order('cash') is not null,'legacy cash order failed for authenticated';
 assert (pkga_test.secure_order('cash'))->>'orderId' is not null,'secure cash order failed for authenticated';
end $$;
select pkga_test.as_guest() \g /dev/null
reset role;
do $$ begin raise notice 'PASS A-01 expand state: legacy and secure order RPCs both work for anon (online) and signed-in customers (cash); guest cash refused'; end $$;

-- A-02 the reason RPC is service-role only.
do $$ declare f text := 'public.explain_checkout_event_v1(text,text,text,integer,text)'; begin
 assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
 assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
 assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
 assert (select provolatile='s' and prosecdef from pg_proc where oid=f::regprocedure),'explain must be stable security definer';
 assert (select proconfig @> array['search_path=public, pg_temp'] from pg_proc where oid=f::regprocedure),'explain search_path';
end $$;
set role anon;
do $$ begin
 begin perform public.explain_checkout_event_v1('stripe','a','r',1,'EUR'); raise exception 'A-02 anon explained';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
 begin perform public.explain_checkout_event_v1('stripe','a','r',1,'EUR'); raise exception 'A-02 authenticated explained';
 exception when insufficient_privilege then null; end;
 raise notice 'PASS A-02 explain_checkout_event_v1 is service-role only (anon/authenticated denied at runtime)';
end $$;
reset role;

-- A-03 (F-04) every rejection of apply_checkout_event_v2 has a reason code; explain changes nothing.
set role service_role;
do $$ declare a jsonb; o uuid := (select v::uuid from pkga_test.kv where k='stripe_order'); legacy uuid;
 events bigint; begin
 a := public.claim_checkout_attempt_v1(o,'a6000000-0000-4000-8000-000000000001',(select v from pkga_test.kv where k='stripe_token'),'stripe');
 assert (a->>'mayInitiate')::boolean,'claim failed: '||coalesce(a::text,'null');
 assert public.complete_checkout_attempt_v1((a->>'id')::uuid,'cs_pkga_one','https://checkout.invalid/one');
 -- A legacy in-flight order exactly as the live Worker leaves it (review V-L1): no checkout attempt.
 select id into legacy from public.orders where tenant_id='a6000000-0000-4000-8000-000000000001'
  and payment_method='stripe' and id<>o order by created_at limit 1;
 update public.orders set external_reference='cs_pkga_legacy' where id=legacy;
 events := (select count(*) from public.checkout_webhook_events);

 assert not public.apply_checkout_event_v2('stripe','acct_pkga_one','evt_a03_1','cs_pkga_one',1499,'eur','paid','webhook');
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one','cs_pkga_one',1499,'eur')='amount_mismatch';
 assert not public.apply_checkout_event_v2('stripe','acct_pkga_other','evt_a03_2','cs_pkga_one',1500,'eur','paid','webhook');
 assert public.explain_checkout_event_v1('stripe','acct_pkga_other','cs_pkga_one',1500,'eur')='account_mismatch';
 assert public.explain_checkout_event_v1('stripe',null,'cs_pkga_one',1500,'eur')='account_mismatch';
 assert not public.apply_checkout_event_v2('stripe','acct_pkga_one','evt_a03_3','cs_pkga_one',1500,'usd','paid','webhook');
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one','cs_pkga_one',1500,'usd')='currency_mismatch';
 assert not public.apply_checkout_event_v2('stripe','acct_pkga_one','evt_a03_4','cs_pkga_unknown',1500,'eur','paid','webhook');
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one','cs_pkga_unknown',1500,'eur')='unknown_reference';
 assert not public.apply_checkout_event_v2('stripe','acct_pkga_one','evt_a03_5','cs_pkga_legacy',1500,'eur','paid','webhook');
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one','cs_pkga_legacy',1500,'eur')='legacy_order';
 assert public.explain_checkout_event_v1('paypal','merchant_pkga_one','cs_pkga_legacy',1500,'EUR')='unknown_reference';
 assert public.explain_checkout_event_v1('paypal','merchant_pkga_one','cs_pkga_one',1500,'EUR')='unknown_reference';
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one',null,1500,'eur')='invalid_event';
 assert public.explain_checkout_event_v1('other','acct_pkga_one','cs_pkga_one',1500,'eur')='invalid_event';
 assert public.explain_checkout_event_v1(null,'acct_pkga_one','cs_pkga_one',1500,'eur')='invalid_event';
 -- A matching event that was still not applied (e.g. a race) is never reported as harmless.
 assert public.explain_checkout_event_v1('stripe','acct_pkga_one','cs_pkga_one',1500,'eur')='not_applied';
 assert (select count(*) from public.checkout_webhook_events)=events,'explain or rejected apply wrote events';
 assert (select payment_status from public.orders where id=o)='pending';
 assert (select payment_status from public.orders where id=legacy)='pending';
 -- The matching event still applies normally.
 assert public.apply_checkout_event_v2('stripe','acct_pkga_one','evt_a03_ok','cs_pkga_one',1500,'eur','paid','webhook');
 assert (select payment_status from public.orders where id=o)='paid';
 raise notice 'PASS A-03 reason codes: amount/account/currency mismatch, unknown_reference, legacy_order, invalid_event, not_applied; read-only';
end $$;
reset role;
