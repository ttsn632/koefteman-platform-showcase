-- Order-number fixtures after all migrations. Synthetic data only; run in a disposable, networkless database.
-- Tenant A has the pre-migration orders, is open all day and sells one declared product. Tenant C is created
-- after the migration and has no counter row until its first order. Members of A: owner, staff, kitchen. Shop
-- customers …d1-…d4 (no membership) place the cash orders: guests may not pay cash since 202611091001.
insert into public.tenants(id,name,slug) values ('ab000000-0000-4000-8000-000000000003','Nummern C','nummern-c');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,'00:00','23:59:59' from generate_series(1,7) d,
 unnest(array['ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-000000000003']::uuid[]) t;
-- Online test orders need a connected provider; the order RPC refuses an unconnected one.
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 ('ab000000-0000-4000-8000-000000000001','stripe','connected','acct_nummern',now()),
 ('ab000000-0000-4000-8000-000000000001','paypal','connected','PAYPALNUMMERN',now());
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('ab000000-0000-4000-8000-0000000000f1','ab000000-0000-4000-8000-000000000001','Nummern Köfte','nummern-koefte',1000);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products where tenant_id='ab000000-0000-4000-8000-000000000001';

insert into auth.users(id,email) values
 ('ab000000-0000-4000-8000-0000000000a1','nummern-owner-a@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000a2','nummern-staff-a@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000a3','nummern-kitchen-a@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000d1','nummern-bar-1@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000d2','nummern-bar-2@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000d3','nummern-bar-3@example.invalid'),
 ('ab000000-0000-4000-8000-0000000000d4','nummern-bar-4@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000a1','owner'),
 ('ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000a2','staff'),
 ('ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000a3','kitchen');

-- Places a pickup order through the public secure RPC and returns its jsonb result.
create function order_numbers_test.place(p_method public.payment_method default 'cash') returns jsonb
language sql as $$
 select public.create_public_order_secure_v1('ab000000-0000-4000-8000-000000000001',
   '{"name":"Nummern Gast","email":"nummern-guest@example.invalid","phone":"+49 30 000000"}'::jsonb,'pickup',p_method,null,null,
   '[{"product_id":"ab000000-0000-4000-8000-0000000000f1","quantity":1}]'::jsonb)
$$;
-- Inserts one minimal order directly and returns its number (the staff desk path, and the concurrency runs).
create function order_numbers_test.insert_order(p_tenant uuid, p_name text default 'Direkt') returns bigint
language sql as $$
 insert into public.orders(tenant_id,customer_name,payment_method) values (p_tenant,p_name,'cash') returning order_number
$$;
grant usage on schema order_numbers_test to anon, authenticated;
grant execute on all functions in schema order_numbers_test to anon, authenticated;
