-- Orders that exist before 202610171001, like production: some named by the v1 trigger ("Sonnenschein 0001",
-- given explicitly here), the rest by the v2 trigger. Ids are not in created_at order, so the backfill must
-- sort by created_at (then id), not by id. Two orders of tenant B share created_at. Synthetic data only.
insert into public.tenants(id,name,slug) values
 ('ab000000-0000-4000-8000-000000000001','Nummern A','nummern-a'),
 ('ab000000-0000-4000-8000-000000000002','Nummern B','nummern-b'),
 ('ab000000-0000-4000-8000-000000000004','Nummern ohne Bestellungen','nummern-leer');
insert into public.orders(id,tenant_id,customer_name,payment_method,friendly_name,created_at,updated_at) values
 ('ab0000a5-0000-4000-8000-000000000001','ab000000-0000-4000-8000-000000000001','Alt 1','cash','Sonnenschein 0001','2026-09-20 10:00+00','2026-10-01 12:00+00'),
 ('ab0000a3-0000-4000-8000-000000000002','ab000000-0000-4000-8000-000000000001','Alt 2','cash','Goldstück 0002','2026-09-21 10:00+00','2026-10-01 12:00+00'),
 ('ab0000a1-0000-4000-8000-000000000003','ab000000-0000-4000-8000-000000000001','Alt 3','cash',null,'2026-09-22 10:00+00','2026-10-01 12:00+00'),
 ('ab0000a4-0000-4000-8000-000000000004','ab000000-0000-4000-8000-000000000001','Alt 4','cash',null,'2026-09-23 10:00+00','2026-10-01 12:00+00'),
 ('ab0000a2-0000-4000-8000-000000000005','ab000000-0000-4000-8000-000000000001','Alt 5','cash',null,'2026-09-24 10:00+00','2026-10-01 12:00+00'),
 ('ab0000b2-0000-4000-8000-000000000006','ab000000-0000-4000-8000-000000000002','Alt B1','cash',null,'2026-09-25 10:00+00','2026-10-01 12:00+00'),
 ('ab0000b1-0000-4000-8000-000000000007','ab000000-0000-4000-8000-000000000002','Alt B2','cash',null,'2026-09-25 10:00+00','2026-10-01 12:00+00'),
 ('ab0000b0-0000-4000-8000-000000000008','ab000000-0000-4000-8000-000000000002','Alt B3','cash',null,'2026-09-26 10:00+00','2026-10-01 12:00+00');
create schema order_numbers_test;
create table order_numbers_test.before_migration as select id, friendly_name, updated_at from public.orders;
