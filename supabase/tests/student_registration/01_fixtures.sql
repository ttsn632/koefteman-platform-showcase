-- Student registration fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A (active, verified sender domain) has owner, admin and staff, B is another restaurant, S is suspended.
-- Ids: tenants c5000000-…-00000000000{a,b,5}, members …-0000000001xx, shop accounts …-0000000003xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,currency) values
 ('c5000000-0000-4000-8000-00000000000a','SR Restaurant A','sr-a',true,'EUR'),
 ('c5000000-0000-4000-8000-00000000000b','SR Restaurant B','sr-b',true,'EUR'),
 ('c5000000-0000-4000-8000-000000000005','SR Restaurant S','sr-s',true,'EUR');
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000101','owner-a@example.invalid',now(),'{}',now()),
 ('c5000000-0000-4000-8000-000000000102','admin-a@example.invalid',now(),'{}',now()),
 ('c5000000-0000-4000-8000-000000000103','staff-a@example.invalid',now(),'{}',now()),
 ('c5000000-0000-4000-8000-000000000111','owner-b@example.invalid',now(),'{}',now()),
 ('c5000000-0000-4000-8000-000000000151','owner-s@example.invalid',now(),'{}',now()),
 ('c5000000-0000-4000-8000-000000000301','adult@example.invalid',now(),'{"name":"Ada Adult","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000302','Minor@Example.invalid',now(),'{"name":"Mia Minor"}',now()),
 ('c5000000-0000-4000-8000-000000000303','unconfirmed@example.invalid',null,'{"name":"Uwe Unbestätigt"}',now()),
 ('c5000000-0000-4000-8000-000000000304','second@example.invalid',now(),'{"name":"Sina Second"}',now()),
 ('c5000000-0000-4000-8000-000000000305','late@example.invalid',now(),'{"name":"Lea Late"}',now()),
 ('c5000000-0000-4000-8000-000000000306','race-a@example.invalid',now(),'{"name":"Race A"}',now()),
 ('c5000000-0000-4000-8000-000000000307','race-b@example.invalid',now(),'{"name":"Race B"}',now()),
 ('c5000000-0000-4000-8000-000000000401','legacy@example.invalid',now(),'{"name":"Lars Legacy"}',now()),
 ('c5000000-0000-4000-8000-000000000402','social@example.invalid',now(),'{"full_name":"Gina Google"}',now()),
 ('c5000000-0000-4000-8000-000000000403','junior@example.invalid',now(),'{"name":"Jan Junior","age_group":"14_15"}',now()),
 ('c5000000-0000-4000-8000-000000000404','teen@example.invalid',now(),'{"name":"Tom Teen","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000405','kid@example.invalid',now(),'{"name":"Kim Kid","age_group":"14_15"}',now()),
 ('c5000000-0000-4000-8000-000000000406','apple@example.invalid',now(),'{"full_name":"Andi Apple"}',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000101','owner'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000102','admin'),
 ('c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000103','staff'),
 ('c5000000-0000-4000-8000-00000000000b','c5000000-0000-4000-8000-000000000111','owner'),
 ('c5000000-0000-4000-8000-000000000005','c5000000-0000-4000-8000-000000000151','owner');
insert into public.tenant_email_settings(tenant_id,sender_name,sender_email,email_domain,domain_status,reply_to_email) values
 ('c5000000-0000-4000-8000-00000000000a','Restaurant A','hallo@restaurant-a.example.invalid','restaurant-a.example.invalid','verified','info@restaurant-a.example.invalid')
 on conflict (tenant_id) do update set sender_name=excluded.sender_name,sender_email=excluded.sender_email,email_domain=excluded.email_domain,
  domain_status=excluded.domain_status,reply_to_email=excluded.reply_to_email;
-- An account of A from before the age rule, an account of A without a registration (the admin sets its mark by hand),
-- and one of B. Then the rule is switched on for A only.
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone,created_at) values
 ('c5000000-0000-4000-8000-000000000221','c5000000-0000-4000-8000-00000000000a','c5000000-0000-4000-8000-000000000401','Lars Legacy','legacy@example.invalid','0151 4444444',now()-interval '90 days');
insert into public.customers(id,tenant_id,name,email,phone,created_at) values
 ('c5000000-0000-4000-8000-000000000201','c5000000-0000-4000-8000-00000000000a','Bert Ohneregistrierung','bert@example.invalid',null,now()-interval '20 days'),
 ('c5000000-0000-4000-8000-000000000211','c5000000-0000-4000-8000-00000000000b','Kim in B','kim@example.invalid',null,now()-interval '20 days');
insert into public.customer_age_rules(tenant_id) values ('c5000000-0000-4000-8000-00000000000a');
update public.tenants set is_active = false where id = 'c5000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness: sr.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>. 'anon' and 'service' map to those roles; every other
-- actor is an authenticated user from sr.actors.
-- ---------------------------------------------------------------------------------------------
create schema sr;
create table sr.actors(name text primary key, user_id uuid not null);
insert into sr.actors values
 ('owner_a','c5000000-0000-4000-8000-000000000101'),('admin_a','c5000000-0000-4000-8000-000000000102'),
 ('staff_a','c5000000-0000-4000-8000-000000000103'),('owner_b','c5000000-0000-4000-8000-000000000111'),
 ('owner_s','c5000000-0000-4000-8000-000000000151'),
 ('adult','c5000000-0000-4000-8000-000000000301'),('minor','c5000000-0000-4000-8000-000000000302'),
 ('unconfirmed','c5000000-0000-4000-8000-000000000303'),('second','c5000000-0000-4000-8000-000000000304'),
 ('late','c5000000-0000-4000-8000-000000000305'),('race_a','c5000000-0000-4000-8000-000000000306'),
 ('race_b','c5000000-0000-4000-8000-000000000307'),('legacy','c5000000-0000-4000-8000-000000000401'),
 ('social','c5000000-0000-4000-8000-000000000402'),('junior','c5000000-0000-4000-8000-000000000403'),('teen','c5000000-0000-4000-8000-000000000404'),
 ('kid','c5000000-0000-4000-8000-000000000405'),
 ('apple','c5000000-0000-4000-8000-000000000406');
create function sr.uid(p_actor text) returns uuid language sql stable as $$ select user_id from sr.actors where name = p_actor $$;

create function sr.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := sr.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function sr.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform sr.become(p_actor);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- The shop's and the Worker's calls for restaurant A.
create function sr.register(p_actor text, p_age text, p_name text default null, p_email text default null,
  p_version text default 'teilnahme-2026-11-16', p_tenant text default 'c5000000-0000-4000-8000-00000000000a') returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.register_as_student_v1(%L,%L,%L,%L,%L)::text', p_tenant, p_age, p_name, p_email, p_version))::jsonb
$$;
create function sr.mine(p_actor text) returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.get_my_student_status_v1(%L)::text', 'c5000000-0000-4000-8000-00000000000a'))::jsonb
$$;
create function sr.guardian_link(p_actor text) returns jsonb language sql as $$
  select sr.step('service', format('select public.request_guardian_confirmation_v1(%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', sr.uid(p_actor)))::jsonb
$$;
create function sr.confirm(p_token text) returns jsonb language sql as $$
  select sr.step('service', format('select public.confirm_guardian_v1(%L)::text', p_token))::jsonb
$$;
create function sr.customer(p_actor text) returns uuid language sql stable as $$
  select id from public.customers where tenant_id = 'c5000000-0000-4000-8000-00000000000a' and auth_user_id = sr.uid(p_actor)
$$;
create function sr.list(p_actor text, p_student text default 'all') returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.list_customers_v1(p_tenant_id => %L, p_source => %L, p_student => %L)::text',
    'c5000000-0000-4000-8000-00000000000a', 'admin_ui', p_student))::jsonb
$$;
create function sr.account(p_actor text) returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.get_my_account_status_v1(%L)::text', 'c5000000-0000-4000-8000-00000000000a'))::jsonb
$$;
create function sr.declare(p_actor text, p_age text, p_name text default null, p_email text default null) returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.declare_my_age_v1(%L,%L,%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', p_age, p_name, p_email))::jsonb
$$;
-- An order of the actor's account in A, inserted directly (the trigger guards every path); 'ok' or ERR:<sqlstate>:<hint>.
create function sr.order(p_actor text) returns text language plpgsql as $$
declare v_hint text; begin
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer(p_actor), 'Test', 'test@example.invalid', '0151 0', 'cash', 'pending', 'pickup', 'new', 500, 500);
  return 'ok';
exception when others then get stacked diagnostics v_hint = pg_exception_hint; return 'ERR:' || sqlstate || ':' || coalesce(v_hint, '');
end $$;
grant all on schema sr to public;
