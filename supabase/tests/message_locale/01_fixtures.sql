-- Message language fixtures. Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active) has two owners (owner_a joined first), an admin and staff; B is another restaurant whose
-- driver 'shared' also cooks in A; S is suspended; N has no members. 'guest' has an account but no membership,
-- 'invitee' has an account and will be invited. 'dual' is staff in A and owner of B; 'owner_ab' owns A and B; 'mixed'
-- owns A and is admin of B (all joined after owner_a and owner_b, so those stay the first owners). Ids: tenants e2000000-…-00000000000{a,b,5,e}, users …-0000000002xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('e2000000-0000-4000-8000-00000000000a','ML Restaurant A','ml-a',true),
 ('e2000000-0000-4000-8000-00000000000b','ML Restaurant B','ml-b',true),
 ('e2000000-0000-4000-8000-000000000005','ML Restaurant S','ml-s',true),
 ('e2000000-0000-4000-8000-00000000000e','ML Restaurant N','ml-n',true);
insert into auth.users(id,email,created_at) values
 ('e2000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000202','owner2-a@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000203','admin-a@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000204','Kitchen-A@Example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000206','staff-a@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000212','shared@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000213','driver-b@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000251','owner-s@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000252','kitchen-s@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000231','guest@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000232','invitee@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000214','dual@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000215','owner-ab@example.invalid',now()),
 ('e2000000-0000-4000-8000-000000000216','mixed@example.invalid',now());
-- owner2_a is listed first but joined later: the resolver picks the owner by membership age, not by insert order.
insert into public.tenant_users(tenant_id,user_id,role,created_at) values
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000202','owner',now() - interval '1 day'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000201','owner',now() - interval '30 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000203','admin',now() - interval '20 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000204','kitchen',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000205','driver',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000206','staff',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000212','kitchen',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000211','owner',now() - interval '30 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000212','driver',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000213','driver',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-000000000005','e2000000-0000-4000-8000-000000000251','owner',now() - interval '30 days'),
 ('e2000000-0000-4000-8000-000000000005','e2000000-0000-4000-8000-000000000252','kitchen',now() - interval '10 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000214','staff',now() - interval '5 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000214','owner',now() - interval '5 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000215','owner',now() - interval '5 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000215','owner',now() - interval '5 days'),
 ('e2000000-0000-4000-8000-00000000000a','e2000000-0000-4000-8000-000000000216','owner',now() - interval '5 days'),
 ('e2000000-0000-4000-8000-00000000000b','e2000000-0000-4000-8000-000000000216','admin',now() - interval '5 days');
update public.tenants set is_active = false where id = 'e2000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness: ml.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's snake_case reason). 'anon' and
-- 'service' map to those roles; every other actor is an authenticated user from ml.actors. ml.uid(actor) is the id.
-- ---------------------------------------------------------------------------------------------
create schema ml;
create table ml.actors(name text primary key, user_id uuid not null);
insert into ml.actors values
 ('owner_a','e2000000-0000-4000-8000-000000000201'),('owner2_a','e2000000-0000-4000-8000-000000000202'),
 ('admin_a','e2000000-0000-4000-8000-000000000203'),('kitchen_a','e2000000-0000-4000-8000-000000000204'),
 ('driver_a','e2000000-0000-4000-8000-000000000205'),('staff_a','e2000000-0000-4000-8000-000000000206'),
 ('owner_b','e2000000-0000-4000-8000-000000000211'),('shared','e2000000-0000-4000-8000-000000000212'),
 ('driver_b','e2000000-0000-4000-8000-000000000213'),('owner_s','e2000000-0000-4000-8000-000000000251'),
 ('kitchen_s','e2000000-0000-4000-8000-000000000252'),('guest','e2000000-0000-4000-8000-000000000231'),
 ('invitee','e2000000-0000-4000-8000-000000000232'),('dual','e2000000-0000-4000-8000-000000000214'),
 ('owner_ab','e2000000-0000-4000-8000-000000000215'),('mixed','e2000000-0000-4000-8000-000000000216');
create function ml.uid(p_actor text) returns uuid language sql stable as $$ select user_id from ml.actors where name = p_actor $$;

create function ml.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := ml.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function ml.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform ml.become(p_actor);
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

-- set_my_message_locale_v1 as p_actor; returns the stored locale or the error.
create function ml.set_my(p_actor text, p_locale text, p_source text default 'admin_ui') returns text language sql as $$
  select ml.step(p_actor, format('select public.set_my_message_locale_v1(%L,%L)->>''locale''', p_locale, p_source));
$$;
-- set_member_message_locale_v1 as p_actor for p_member in p_tenant; returns the stored locale or the error.
create function ml.set_member(p_actor text, p_tenant text, p_member text, p_locale text, p_source text default 'admin_ui')
returns text language sql as $$
  select ml.step(p_actor, format('select public.set_member_message_locale_v1(%L,%L,%L,%L)->>''locale''',
    p_tenant, ml.uid(p_member), p_locale, p_source));
$$;
-- message_locale_for_v1 as the service role.
create function ml.resolve(p_tenant text, p_email text) returns text language sql as $$
  select ml.step('service', format('select public.message_locale_for_v1(%L,%L)', p_tenant, p_email));
$$;
-- Ids of the message settings rows p_actor can read through the table (RLS).
create function ml.visible(p_actor text) returns text language sql as $$
  select ml.step(p_actor, 'select coalesce(string_agg(user_id::text, '','' order by user_id), '''') from public.user_message_settings');
$$;
create function ml.ids(variadic p_actors text[]) returns text language sql as $$
  select coalesce(string_agg(ml.uid(a)::text, ',' order by ml.uid(a)), '') from unnest(p_actors) a;
$$;
