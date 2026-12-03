-- Abuse protection fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A and B are open all week, sell one declared product and have Stripe and PayPal connected.
-- A has an owner, an admin and a kitchen account; B has an owner. Ids: tenants ab500000-…-00000000000{a,b}.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug) values
 ('ab500000-0000-4000-8000-00000000000a','Abuse Test A','abuse-test-a'),
 ('ab500000-0000-4000-8000-00000000000b','Abuse Test B','abuse-test-b');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('ab500000-0000-4000-8000-00000000000a','stripe','connected','acct_abuse_a',now()),
 ('ab500000-0000-4000-8000-00000000000a','paypal','connected','PAYPALABUSEA',now()),
 ('ab500000-0000-4000-8000-00000000000b','stripe','connected','acct_abuse_b',now());
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d,
 unnest(array['ab500000-0000-4000-8000-00000000000a','ab500000-0000-4000-8000-00000000000b']::uuid[]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.products(id,tenant_id,name,slug,price_cents,is_available) values
 ('ab500000-0000-4000-8001-00000000000a','ab500000-0000-4000-8000-00000000000a','Köfte Teller','koefte-teller',1290,true),
 ('ab500000-0000-4000-8001-00000000000b','ab500000-0000-4000-8000-00000000000b','Pide','pide',900,true);
insert into public.food_declarations(tenant_id,product_id)
select tenant_id,id from public.products where id::text like 'ab500000-0000-4000-8001-%';
insert into auth.users(id,email,created_at) values
 ('ab500000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('ab500000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('ab500000-0000-4000-8000-000000000103','kitchen-a@example.invalid',now()),
 ('ab500000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('ab500000-0000-4000-8000-000000000201','cash-customer@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('ab500000-0000-4000-8000-00000000000a','ab500000-0000-4000-8000-000000000101','owner'),
 ('ab500000-0000-4000-8000-00000000000a','ab500000-0000-4000-8000-000000000102','admin'),
 ('ab500000-0000-4000-8000-00000000000a','ab500000-0000-4000-8000-000000000103','kitchen'),
 ('ab500000-0000-4000-8000-00000000000b','ab500000-0000-4000-8000-000000000111','owner');

-- ---------------------------------------------------------------------------------------------
-- Harness
-- ap.api(ip) makes the session look like a PostgREST request from that client address (null: a request without
-- cf-connecting-ip); ap.no_api() makes it a direct database session again. ap.order(...) places a guest pickup
-- order as anon and returns the RPC result; it pays with Stripe by default, because guests cannot pay cash
-- (202611091001). ap.as_user(uid) runs the next statements as that member or shop customer.
-- ---------------------------------------------------------------------------------------------
create schema ap;
grant usage on schema ap to anon, authenticated, service_role;
create function ap.api(p_ip text, p_extra jsonb default '{}') returns void language sql as $$
 select set_config('request.headers', (jsonb_build_object('user-agent','test') || case when p_ip is null then '{}'::jsonb
   else jsonb_build_object('cf-connecting-ip', p_ip) end || p_extra)::text, false),
  set_config('response.status', '', false), set_config('response.headers', '', false) $$;
create function ap.no_api() returns void language sql as $$
 select set_config('request.headers', '', false), set_config('response.status', '', false) $$;
create function ap.order(p_tenant uuid, p_email text, p_method text default 'stripe') returns jsonb language sql as $$
 select public.create_public_order_secure_v1(p_tenant, jsonb_build_object('name','Abuse Guest','email',p_email,'phone','0'),
  'pickup', p_method::public.payment_method, null, null,
  jsonb_build_array(jsonb_build_object('product_id', (select id from public.products where tenant_id = p_tenant limit 1)))) $$;
grant execute on all functions in schema ap to anon, authenticated, service_role;
create function ap.as_user(p_uid uuid) returns void language plpgsql as $$ begin
 perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
 perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, false);
end $$;
grant execute on function ap.as_user(uuid) to authenticated;
-- Moves every counter window into the past, as if the windows had elapsed.
create function ap.elapse() returns void language sql as $$ delete from public.rate_limit_counters $$;
