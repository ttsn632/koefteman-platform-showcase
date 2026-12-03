-- Phone verification fixtures (202610241801, docs/HANDYNUMMER_BESTAETIGUNG.md), on top of the promotions fixtures
-- (supabase/tests/promotions/01_fixtures.sql: tenants A and B, customers U1-U4 of A, the pt.* price-run harness).
-- Synthetic data only; run in a disposable, networkless database after all migrations.
-- Adds U5, a customer of tenant B (for the same number in two restaurants), and the pv.* helpers.
\set ON_ERROR_STOP on
insert into auth.users(id,email,created_at) values (pt.u('05'),'u5@example.invalid',now());
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone,created_at) values
 (pt.cu('05'),pt.t('b'),pt.u('05'),'Kunde Fünf','u5@example.invalid','',now());

create schema pv;
grant usage on schema pv to anon, authenticated, service_role;
-- pv.send(tenant, user, phone, ip): start_phone_verification_v1 as the Worker calls it.
create function pv.send(p_tenant uuid, p_user uuid, p_phone text, p_ip text default '198.51.100.10') returns jsonb language sql as $$
 select public.start_phone_verification_v1(p_tenant, p_user, p_phone, p_ip) $$;
-- pv.verify(tenant, user, code): verify_phone_code_v1 as that signed-in customer.
create function pv.verify(p_tenant uuid, p_user uuid, p_code text) returns jsonb language plpgsql as $$ begin
 perform pt.as_user(p_user);
 return public.verify_phone_code_v1(p_tenant, p_code);
end $$;
-- pv.confirm(tenant, user, phone): sends a code and enters it; returns the verify answer.
create function pv.confirm(p_tenant uuid, p_user uuid, p_phone text, p_ip text default '198.51.100.10') returns jsonb language plpgsql as $$
declare v jsonb := pv.send(p_tenant, p_user, p_phone, p_ip); begin
 if v ->> 'status' <> 'ok' then return v; end if;
 return pv.verify(p_tenant, p_user, v ->> 'code');
end $$;
-- A 6-digit code that is not the one sent.
create function pv.other(p_code text) returns text language sql immutable as $$
 select lpad(((p_code::integer + 1) % 1000000)::text, 6, '0') $$;
grant execute on all functions in schema pv to anon, authenticated, service_role;
