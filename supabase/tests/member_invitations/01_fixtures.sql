-- Team invitation fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant A (active) has one account per role, B is another restaurant, S is suspended.
-- 'existing' has an account but no membership; 'other' is a second account with another address;
-- 'member_b' already belongs to B. Ids: tenants e1000000-…-00000000000{a,b,5}, users …-0000000001xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('e1000000-0000-4000-8000-00000000000a','MI Restaurant A','mi-a',true),
 ('e1000000-0000-4000-8000-00000000000b','MI Restaurant B','mi-b',true),
 ('e1000000-0000-4000-8000-000000000005','MI Restaurant S','mi-s',true);
insert into auth.users(id,email,created_at) values
 ('e1000000-0000-4000-8000-000000000101','owner-a@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000102','admin-a@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000103','staff-a@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000104','kitchen-a@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000105','driver-a@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000111','owner-b@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000112','member-b@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000151','owner-s@example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000131','Existing.Cook@Example.invalid',now()),
 ('e1000000-0000-4000-8000-000000000132','other@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e1000000-0000-4000-8000-00000000000a','e1000000-0000-4000-8000-000000000101','owner'),
 ('e1000000-0000-4000-8000-00000000000a','e1000000-0000-4000-8000-000000000102','admin'),
 ('e1000000-0000-4000-8000-00000000000a','e1000000-0000-4000-8000-000000000103','staff'),
 ('e1000000-0000-4000-8000-00000000000a','e1000000-0000-4000-8000-000000000104','kitchen'),
 ('e1000000-0000-4000-8000-00000000000a','e1000000-0000-4000-8000-000000000105','driver'),
 ('e1000000-0000-4000-8000-00000000000b','e1000000-0000-4000-8000-000000000111','owner'),
 ('e1000000-0000-4000-8000-00000000000b','e1000000-0000-4000-8000-000000000112','driver'),
 ('e1000000-0000-4000-8000-000000000005','e1000000-0000-4000-8000-000000000151','owner');
insert into public.tenant_email_settings(tenant_id,sender_name,sender_email,email_domain,domain_status) values
 ('e1000000-0000-4000-8000-00000000000a','Restaurant A','team@restaurant-a.example.invalid','restaurant-a.example.invalid','verified')
 on conflict (tenant_id) do update set sender_name=excluded.sender_name,sender_email=excluded.sender_email,email_domain=excluded.email_domain,
  domain_status=excluded.domain_status;
update public.tenants set is_active = false where id = 'e1000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness: mi.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's snake_case reason). 'anon' and 'service' map to those
-- roles; every other actor is an authenticated user from mi.actors. mi.uid(actor) is the user id.
-- ---------------------------------------------------------------------------------------------
create schema mi;
create table mi.actors(name text primary key, user_id uuid not null);
insert into mi.actors values
 ('owner_a','e1000000-0000-4000-8000-000000000101'),('admin_a','e1000000-0000-4000-8000-000000000102'),
 ('staff_a','e1000000-0000-4000-8000-000000000103'),('kitchen_a','e1000000-0000-4000-8000-000000000104'),
 ('driver_a','e1000000-0000-4000-8000-000000000105'),('owner_b','e1000000-0000-4000-8000-000000000111'),
 ('member_b','e1000000-0000-4000-8000-000000000112'),('owner_s','e1000000-0000-4000-8000-000000000151'),
 ('existing','e1000000-0000-4000-8000-000000000131'),('other','e1000000-0000-4000-8000-000000000132');
create function mi.uid(p_actor text) returns uuid language sql stable as $$ select user_id from mi.actors where name = p_actor $$;

create function mi.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := mi.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function mi.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform mi.become(p_actor);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    -- Only the RPCs' own machine-readable hints (snake_case), not Postgres' advice texts.
    v := 'ERR:' || sqlstate || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- The admin Worker's create call: service role, acting user, address and role. Returns the RPC's jsonb.
create function mi.invite(p_actor text, p_tenant text, p_email text, p_role text, p_source text default 'admin_ui') returns text
language sql as $$
  select mi.step('service', format('select public.create_tenant_invitation_v1(%L,%L,%L,%L,%L)::text',
    mi.uid(p_actor), p_tenant, p_email, p_role, p_source));
$$;
-- Lets the next resend or renewal pass the one-minute cooldown.
create function mi.age(p_invitation uuid) returns void language sql as $$
  update public.tenant_invitations set sent_at = sent_at - interval '2 minutes' where id = p_invitation;
$$;
