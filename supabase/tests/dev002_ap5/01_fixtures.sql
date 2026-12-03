-- DEV-002 / AP5 SQL fixtures. Synthetic data only; run in a disposable, networkless database.
create schema ap5_test;
insert into public.tenants(id,name,slug) values
 ('a5000000-0000-4000-8000-000000000001','AP5 Test One','ap5-test-one'),
 ('a5000000-0000-4000-8000-000000000002','AP5 Test Two','ap5-test-two');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('a5000000-0000-4000-8000-000000000001','stripe','connected','acct_ap5_one'),
 ('a5000000-0000-4000-8000-000000000001','paypal','connected','merchant_ap5_one'),
 ('a5000000-0000-4000-8000-000000000002','stripe','connected','acct_ap5_two');

-- Creates an order with a guest capability and claims it through the real AP4 RPC.
create function ap5_test.checkout(p_provider text,p_tenant uuid default 'a5000000-0000-4000-8000-000000000001')
returns uuid language plpgsql security definer as $$
declare v_order uuid; v_token text := md5(random()::text)||md5(random()::text); v_attempt jsonb; begin
 insert into public.orders(tenant_id,customer_name,customer_email,payment_method,subtotal_cents,total_cents)
 values(p_tenant,'AP5 Test','ap5@example.invalid',p_provider::public.payment_method,1500,1500) returning id into v_order;
 insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
 values(v_order,p_tenant,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
 v_attempt := public.claim_checkout_attempt_v1(v_order,p_tenant,v_token,p_provider);
 if v_attempt is null or (v_attempt->>'mayInitiate')::boolean is not true then raise exception 'fixture claim failed'; end if;
 return (v_attempt->>'id')::uuid;
end $$;
-- Moves an attempt (and its order/capability) into the past.
create function ap5_test.age(p_attempt uuid,p_age interval,p_expire_token boolean default true)
returns void language plpgsql security definer as $$
begin
 update public.checkout_attempts set created_at=now()-p_age,updated_at=now()-p_age where id=p_attempt;
 if p_expire_token then
  update public.checkout_capabilities c set expires_at=now()-interval '1 minute'
  from public.checkout_attempts a where a.id=p_attempt and c.order_id=a.order_id;
 end if;
end $$;
create function ap5_test.ready(p_attempt uuid,p_reference text,p_age interval default interval '20 minutes')
returns void language plpgsql security definer as $$
begin
 if not public.complete_checkout_attempt_v1(p_attempt,p_reference,'https://provider.invalid/'||p_reference) then raise exception 'fixture complete failed'; end if;
 perform ap5_test.age(p_attempt,p_age);
end $$;
create function ap5_test.order_of(p_attempt uuid) returns public.orders language sql security definer as $$
 select o.* from public.orders o join public.checkout_attempts a on a.order_id=o.id where a.id=p_attempt $$;
create function ap5_test.attempt(p_attempt uuid) returns public.checkout_attempts language sql security definer as $$
 select * from public.checkout_attempts where id=p_attempt $$;
create function ap5_test.notifications(p_attempt uuid) returns bigint language sql security definer as $$
 select count(*) from public.order_notification_outbox n join public.checkout_attempts a on a.order_id=n.order_id
 where a.id=p_attempt and n.event='payment_late_confirmed' $$;
-- Hides attempts of earlier checks from claim assertions.
create function ap5_test.park_all() returns void language sql security definer as $$
 update public.checkout_attempts set reconcile_lease_until=now()+interval '1 day' $$;
grant usage on schema ap5_test to service_role;
grant execute on all functions in schema ap5_test to service_role;
-- A tenant member as the admin app uses it (role authenticated, RLS orders_member_access).
insert into auth.users(id,email) values('a5000000-0000-4000-8000-0000000000a1','ap5-member@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a5000000-0000-4000-8000-000000000001','a5000000-0000-4000-8000-0000000000a1','admin');
