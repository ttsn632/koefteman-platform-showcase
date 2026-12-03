-- D3 order-acceptance pause fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A (Europe/Berlin) is open every day from now-3h to now+3h local time, so "open now" holds
-- whenever the suite runs. Tenant B (America/New_York) and C (Europe/Berlin) have fixed hours for
-- checks at explicit instants (timezone, overnight service, DST end on 2026-10-25).
insert into public.tenants(id,name,slug,timezone) values
 ('d3000000-0000-4000-8000-000000000001','D3 Test A','d3-test-a','Europe/Berlin'),
 ('d3000000-0000-4000-8000-000000000002','D3 Test B','d3-test-b','America/New_York'),
 ('d3000000-0000-4000-8000-000000000003','D3 Test C','d3-test-c','Europe/Berlin');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'd3000000-0000-4000-8000-000000000001',d,false,
       ((now() at time zone 'Europe/Berlin')-interval '3 hours')::time,
       ((now() at time zone 'Europe/Berlin')+interval '3 hours')::time
from generate_series(1,7) d;
-- B: Monday closed, Friday 18:00-02:00 (overnight), other days 11:00-22:00.
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at) values
 ('d3000000-0000-4000-8000-000000000002',1,true,null,null),
 ('d3000000-0000-4000-8000-000000000002',2,false,'11:00','22:00'),
 ('d3000000-0000-4000-8000-000000000002',3,false,'11:00','22:00'),
 ('d3000000-0000-4000-8000-000000000002',4,false,'11:00','22:00'),
 ('d3000000-0000-4000-8000-000000000002',5,false,'18:00','02:00'),
 ('d3000000-0000-4000-8000-000000000002',6,false,'11:00','22:00'),
 ('d3000000-0000-4000-8000-000000000002',7,false,'11:00','22:00');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'd3000000-0000-4000-8000-000000000003',d,false,'11:00','22:00' from generate_series(1,7) d;
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('d3000000-0000-4000-8000-0000000000f1','d3000000-0000-4000-8000-000000000001','D3 Köfte','d3-koefte',1000);

-- Members: A owner, A staff, A kitchen, B admin (not a member of A). C1 is a shop customer without membership.
insert into auth.users(id,email) values
 ('d3000000-0000-4000-8000-0000000000a1','d3-owner-a@example.invalid'),
 ('d3000000-0000-4000-8000-0000000000a2','d3-staff-a@example.invalid'),
 ('d3000000-0000-4000-8000-0000000000a3','d3-kitchen-a@example.invalid'),
 ('d3000000-0000-4000-8000-0000000000b1','d3-admin-b@example.invalid'),
 ('d3000000-0000-4000-8000-0000000000c1','d3-customer@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-0000000000a1','owner'),
 ('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-0000000000a2','staff'),
 ('d3000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-0000000000a3','kitchen'),
 ('d3000000-0000-4000-8000-000000000002','d3000000-0000-4000-8000-0000000000b1','admin');

-- Places a cash pickup order through the public secure RPC; returns the order id or the error text. Cash needs a
-- customer account (202611091001), so the checks call it signed in as the shop customer C1.
create schema d3_test;
create function d3_test.try_order(p_tenant uuid default 'd3000000-0000-4000-8000-000000000001') returns text
language plpgsql as $$ begin
 return public.create_public_order_secure_v1(p_tenant,
   '{"name":"D3 Gast","email":"d3-guest@example.invalid","phone":"+49 30 000000"}'::jsonb,'pickup','cash',null,null,
   '[{"product_id":"d3000000-0000-4000-8000-0000000000f1","quantity":1}]'::jsonb)->>'orderId';
exception when others then return 'ERROR: '||sqlerrm;
end $$;
grant usage on schema d3_test to anon, authenticated;
grant execute on all functions in schema d3_test to anon, authenticated;
-- Only declared products and option items are orderable (202610151432); empty means none of the 14 allergens.
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products on conflict do nothing;
insert into public.food_declarations(tenant_id,option_item_id)
 select tenant_id,id from public.product_option_group_items where linked_product_id is null on conflict do nothing;
