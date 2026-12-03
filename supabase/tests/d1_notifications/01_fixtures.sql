-- D1 SQL fixtures. Synthetic data only; run in a disposable, networkless database.
create schema d1_test;
insert into public.tenants(id,name,slug,currency) values
 ('d1000000-0000-4000-8000-000000000002','D1 New Two','d1-new-two','EUR');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 ('d1000000-0000-4000-8000-000000000001','stripe','connected','acct_d1_one'),
 ('d1000000-0000-4000-8000-000000000001','paypal','connected','merchant_d1_one');
insert into auth.users(id,email) values
 ('d1000000-0000-4000-8000-0000000000a1','d1-admin@example.invalid'),
 ('d1000000-0000-4000-8000-0000000000a2','d1-kitchen@example.invalid'),
 ('d1000000-0000-4000-8000-0000000000a3','d1-staff@example.invalid'),
 ('d1000000-0000-4000-8000-0000000000a4','d1-admin-two@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-0000000000a1','admin'),
 ('d1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-0000000000a2','kitchen'),
 ('d1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-0000000000a3','staff'),
 ('d1000000-0000-4000-8000-000000000002','d1000000-0000-4000-8000-0000000000a4','admin');

create table d1_test.tokens(order_id uuid primary key,token text not null);
-- A cash order as create_public_order_v1 stores it (the enqueue trigger does not care who inserts).
create function d1_test.cash_order(p_tenant uuid default 'd1000000-0000-4000-8000-000000000001',p_type text default 'pickup')
returns uuid language plpgsql security definer as $$
declare v uuid; begin
 insert into public.orders(tenant_id,customer_name,customer_email,customer_phone,payment_method,order_type,subtotal_cents,total_cents)
 values(p_tenant,'D1 Cash','cash@example.invalid','+490000','cash',p_type,1200,1200) returning id into v;
 insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,line_total_cents)
 values(p_tenant,v,'D1 Köfte',600,2,1200);
 return v;
end $$;
-- An online order with a guest token, claimed and started like the Worker does (status ready).
create function d1_test.online_order(p_provider text,p_reference text,p_tenant uuid default 'd1000000-0000-4000-8000-000000000001')
returns uuid language plpgsql security definer as $$
declare v uuid; v_token text := md5(random()::text)||md5(random()::text); v_attempt jsonb; begin
 insert into public.orders(tenant_id,customer_name,customer_email,customer_phone,payment_method,subtotal_cents,total_cents)
 values(p_tenant,'D1 Online','online@example.invalid','+491111',p_provider::public.payment_method,1500,1500) returning id into v;
 insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,line_total_cents)
 values(p_tenant,v,'D1 Teller',1500,1,1500);
 insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
 values(v,p_tenant,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
 insert into d1_test.tokens values(v,v_token);
 v_attempt := public.claim_checkout_attempt_v1(v,p_tenant,v_token,p_provider);
 if v_attempt is null then raise exception 'fixture claim failed'; end if;
 if not public.complete_checkout_attempt_v1((v_attempt->>'id')::uuid,p_reference,'https://provider.invalid/'||p_reference) then
  raise exception 'fixture complete failed';
 end if;
 return v;
end $$;
create function d1_test.token(p_order uuid) returns text language sql security definer as $$
 select token from d1_test.tokens where order_id=p_order $$;
create function d1_test.outbox(p_order uuid,p_event text) returns public.order_notification_outbox language sql security definer as $$
 select * from public.order_notification_outbox where order_id=p_order and event=p_event $$;
create function d1_test.events(p_order uuid) returns text language sql security definer as $$
 select coalesce(string_agg(event,',' order by event),'') from public.order_notification_outbox where order_id=p_order $$;
-- Ages an outbox row so the sweeper's 2-minute dispatch grace has passed.
create function d1_test.age(p_id uuid,p_age interval default interval '5 minutes') returns void language sql security definer as $$
 update public.order_notification_outbox set created_at=now()-p_age where id=p_id $$;
-- A cash order whose order_placed row is due for the sweeper; returns the outbox id.
create function d1_test.due_row() returns uuid language plpgsql security definer as $$
declare o uuid := d1_test.cash_order(); v uuid; begin
 select id into v from public.order_notification_outbox where order_id=o and event='order_placed';
 perform d1_test.age(v);
 return v;
end $$;
-- Hides rows of earlier checks from sweeper assertions.
create function d1_test.park_outbox() returns void language sql security definer as $$
 update public.order_notification_outbox set next_attempt_at=now()+interval '1 day' where processed_at is null and failed_at is null $$;
grant usage on schema d1_test to service_role,authenticated,anon;
grant execute on all functions in schema d1_test to service_role,authenticated,anon;
