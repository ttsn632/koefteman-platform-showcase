-- Personalbogen (staff_records) fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has one account per role plus the employees 'emp_a' (cashier) and 'emp_k' (kitchen);
-- B is another restaurant, S is suspended. 'newbie' has an account but no membership (accepts an invitation later).
-- Ids: tenants f1000000-…-00000000000{a,b,5}, users …-0000000001xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f1000000-0000-4000-8000-00000000000a','SR Restaurant A','sr-a',true),
 ('f1000000-0000-4000-8000-00000000000b','SR Restaurant B','sr-b',true),
 ('f1000000-0000-4000-8000-000000000005','SR Restaurant S','sr-s',true);
insert into auth.users(id,email,created_at) values
 ('f1000000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000105','driver-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000106','cashier-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000107','emp-a@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000108','emp-k@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000112','member-b@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000151','owner-s@example.invalid',now()),
 ('f1000000-0000-4000-8000-000000000131','newbie@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000101','owner'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000102','admin'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000103','staff'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000104','kitchen'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000105','driver'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000106','cashier'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000107','cashier'),
 ('f1000000-0000-4000-8000-00000000000a','f1000000-0000-4000-8000-000000000108','kitchen'),
 ('f1000000-0000-4000-8000-00000000000b','f1000000-0000-4000-8000-000000000111','owner'),
 ('f1000000-0000-4000-8000-00000000000b','f1000000-0000-4000-8000-000000000112','cashier'),
 ('f1000000-0000-4000-8000-000000000005','f1000000-0000-4000-8000-000000000151','owner');
update public.tenants set is_active = false where id = 'f1000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. sr.svc(sql) runs one statement as the service role (the admin Worker) and keeps its effects;
-- sr.as(actor, sql) runs it as a signed-in user (PostgREST with that user's JWT) or as anon.
-- Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's snake_case reason).
-- sr.uid(actor) is the user id; sr.ct(tag) is a well-formed opaque envelope (the Worker's ciphertext).
-- ---------------------------------------------------------------------------------------------
create schema sr;
grant usage on schema sr to public;
create table sr.actors(name text primary key, user_id uuid not null);
insert into sr.actors values
 ('owner_a','f1000000-0000-4000-8000-000000000101'),('admin_a','f1000000-0000-4000-8000-000000000102'),
 ('staff_a','f1000000-0000-4000-8000-000000000103'),('kitchen_a','f1000000-0000-4000-8000-000000000104'),
 ('driver_a','f1000000-0000-4000-8000-000000000105'),('cashier_a','f1000000-0000-4000-8000-000000000106'),
 ('emp_a','f1000000-0000-4000-8000-000000000107'),('emp_k','f1000000-0000-4000-8000-000000000108'),
 ('owner_b','f1000000-0000-4000-8000-000000000111'),('member_b','f1000000-0000-4000-8000-000000000112'),
 ('owner_s','f1000000-0000-4000-8000-000000000151'),('newbie','f1000000-0000-4000-8000-000000000131');
grant select on sr.actors to public;
create function sr.uid(p_actor text) returns uuid language sql stable as $$ select user_id from sr.actors where name = p_actor $$;
create function sr.ct(p_tag text) returns text language sql immutable as $$
  select 'v1.k1.AAAAAAAAAAAAAAAA.' || repeat('Q', 24) || translate(encode(convert_to(p_tag, 'utf8'), 'base64'), '+/=', '-_');
$$;

create function sr.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function sr.svc(p_sql text) returns text language sql as $$ select sr.run('service_role', null, p_sql) $$;
create function sr.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return sr.run('anon', null, p_sql); end if;
  if sr.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return sr.run('authenticated', sr.uid(p_actor), p_sql);
end $$;

-- Shorthands for the RPCs, called the way the admin Worker calls them (service role, acting user, source).
create function sr.create(p_actor text, p_tenant text, p_first text, p_last text, p_user text default null,
  p_invitation uuid default null, p_source text default 'admin_ui') returns text language sql as $$
  select sr.svc(format('select public.create_staff_record_v1(%L,%L,%L,%L,p_invitation_id=>%L,p_user_id=>%L,p_start_date=>%L,p_weekly_hours=>20,p_source=>%L)::text',
    sr.uid(p_actor), p_tenant, p_first, p_last, p_invitation, sr.uid(p_user), '2026-11-15', p_source));
$$;
create function sr.manager_get(p_actor text, p_tenant text, p_record uuid, p_source text default 'admin_ui') returns text language sql as $$
  select sr.svc(format('select public.staff_record_for_manager_v1(%L,%L,%L,null,%L)::text', sr.uid(p_actor), p_tenant, p_record, p_source));
$$;
create function sr.self_get(p_actor text, p_tenant text, p_source text default 'admin_ui') returns text language sql as $$
  select sr.svc(format('select public.staff_record_for_self_v1(%L,%L,null,%L)::text', sr.uid(p_actor), p_tenant, p_source));
$$;
create function sr.self_status(p_actor text, p_tenant text, p_source text default 'admin_ui') returns text language sql as $$
  select sr.svc(format('select public.staff_record_status_for_self_v1(%L,%L,%L)::text', sr.uid(p_actor), p_tenant, p_source));
$$;
create function sr.self_save(p_actor text, p_tenant text, p_ct text, p_sensitive_ct text, p_submit boolean default false,
  p_source text default 'admin_ui', p_fields text[] default '{taxId,iban}') returns text language sql as $$
  select sr.svc(format('select public.save_staff_record_self_v1(%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)::text',
    sr.uid(p_actor), p_tenant, 'Emma', 'Beispiel', p_ct, p_sensitive_ct, '2026-11-01', '{}', p_fields, p_submit, p_source));
$$;
create function sr.employment_save(p_actor text, p_tenant text, p_record uuid, p_ct text, p_residence boolean default true,
  p_source text default 'admin_ui') returns text language sql as $$
  select sr.svc(format('select public.save_staff_record_employment_v1(%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L,%L)::text',
    sr.uid(p_actor), p_tenant, p_record, 'Emma', 'Beispiel', '2026-11-15', 25, '2026-11-15', p_residence, p_ct, '{}',
    '{payAmount,weekly_hours}', p_source));
$$;
