-- Fixtures for the two-session team-change race (R-01): tenant D with two owners and a staff member.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values ('a0a00000-0000-4000-8000-00000000000d','AA Restaurant D','aa-d',true);
insert into auth.users(id,email,created_at) values
 ('a0a00000-0000-4000-8000-000000000141','owner-d@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000142','coowner-d@example.invalid',now()),
 ('a0a00000-0000-4000-8000-000000000143','staff-d@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('a0a00000-0000-4000-8000-00000000000d','a0a00000-0000-4000-8000-000000000141','owner'),
 ('a0a00000-0000-4000-8000-00000000000d','a0a00000-0000-4000-8000-000000000142','owner'),
 ('a0a00000-0000-4000-8000-00000000000d','a0a00000-0000-4000-8000-000000000143','staff');
insert into aa.actors(name,user_id) values
 ('owner_d','a0a00000-0000-4000-8000-000000000141'),('coowner_d','a0a00000-0000-4000-8000-000000000142');
