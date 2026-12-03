-- Applied right before 202610241401_referrals.sql: a tenant with two accounts as the order RPC created them (legacy
-- customers.referral_code), one with a code that does not fit, and a guest customer row without an account.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values ('c1000000-0000-4000-8000-000000000001','Backfill','backfill',true);
insert into auth.users(id,email,created_at) values
 ('c1000000-0000-4000-8005-000000000001','legacy1@example.invalid',now()),
 ('c1000000-0000-4000-8005-000000000002','legacy2@example.invalid',now());
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone,referral_code) values
 ('c1000000-0000-4000-8006-000000000001','c1000000-0000-4000-8000-000000000001','c1000000-0000-4000-8005-000000000001','Legacy Eins','legacy1@example.invalid','','A1B2C3D4E5'),
 ('c1000000-0000-4000-8006-000000000002','c1000000-0000-4000-8000-000000000001','c1000000-0000-4000-8005-000000000002','Legacy Zwei','legacy2@example.invalid','','no-fit!'),
 ('c1000000-0000-4000-8006-000000000003','c1000000-0000-4000-8000-000000000001',null,'Gast','gast@example.invalid','',null);
