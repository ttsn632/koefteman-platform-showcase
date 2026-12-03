-- AI usage metering fixtures. Synthetic data only (fake usage, no content); run in a disposable, networkless database.
-- Restaurant A (active, Europe/Berlin) has an owner, an admin and kitchen staff; B is another restaurant with its own
-- owner; S is suspended. Ids: tenants e3000000-…-00000000000{a,b,5}, users …-0000000003xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('e3000000-0000-4000-8000-00000000000a','AU Restaurant A','au-a',true),
 ('e3000000-0000-4000-8000-00000000000b','AU Restaurant B','au-b',true),
 ('e3000000-0000-4000-8000-000000000005','AU Restaurant S','au-s',true);
insert into auth.users(id,email,created_at) values
 ('e3000000-0000-4000-8000-000000000301','owner-a@example.invalid',now()),
 ('e3000000-0000-4000-8000-000000000302','admin-a@example.invalid',now()),
 ('e3000000-0000-4000-8000-000000000303','kitchen-a@example.invalid',now()),
 ('e3000000-0000-4000-8000-000000000311','owner-b@example.invalid',now()),
 ('e3000000-0000-4000-8000-000000000351','owner-s@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e3000000-0000-4000-8000-00000000000a','e3000000-0000-4000-8000-000000000301','owner'),
 ('e3000000-0000-4000-8000-00000000000a','e3000000-0000-4000-8000-000000000302','admin'),
 ('e3000000-0000-4000-8000-00000000000a','e3000000-0000-4000-8000-000000000303','kitchen'),
 ('e3000000-0000-4000-8000-00000000000b','e3000000-0000-4000-8000-000000000311','owner'),
 ('e3000000-0000-4000-8000-000000000005','e3000000-0000-4000-8000-000000000351','owner');
update public.tenants set is_active = false where id = 'e3000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness: au.step(actor, sql) runs one statement as a PostgREST caller and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>[:<hint>] (hint: the RPC's snake_case reason). 'anon' and
-- 'service' map to those roles; every other actor is an authenticated user from au.actors.
-- ---------------------------------------------------------------------------------------------
create schema au;
create table au.actors(name text primary key, user_id uuid not null);
insert into au.actors values
 ('owner_a','e3000000-0000-4000-8000-000000000301'),('admin_a','e3000000-0000-4000-8000-000000000302'),
 ('kitchen_a','e3000000-0000-4000-8000-000000000303'),('owner_b','e3000000-0000-4000-8000-000000000311'),
 ('owner_s','e3000000-0000-4000-8000-000000000351');
create function au.uid(p_actor text) returns uuid language sql stable as $$ select user_id from au.actors where name = p_actor $$;

create function au.become(p_actor text) returns void language plpgsql as $$
declare v_uid uuid := au.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', v_role)::text, true);
  execute format('set local role %I', v_role);
end $$;

create function au.step(p_actor text, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform au.become(p_actor);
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

-- record_ai_usage_v1 as p_actor (default the service role); returns the JSON answer or the error.
create function au.record(p_tenant text, p_feature text, p_model text, p_in integer, p_out integer default 0,
  p_request text default null, p_actor text default 'service') returns text language sql as $$
  select au.step(p_actor, format('select public.record_ai_usage_v1(%L,%L,%L,%s,%s,%L)::text', p_tenant, p_feature, p_model,
    coalesce(p_in::text, 'null'), coalesce(p_out::text, 'null'), p_request));
$$;
-- ai_budget_allows_v1 as the service role.
create function au.allows(p_tenant text) returns jsonb language sql as $$
  select au.step('service', format('select public.ai_budget_allows_v1(%L)::text', p_tenant))::jsonb;
$$;
-- get_ai_usage_month_v1 as p_actor; JSON or the error.
create function au.month(p_actor text, p_tenant text) returns text language sql as $$
  select au.step(p_actor, format('select public.get_ai_usage_month_v1(%L)::text', p_tenant));
$$;
-- set_ai_budget_v1 as p_actor; JSON or the error.
create function au.set_budget(p_actor text, p_tenant text, p_budget numeric, p_source text default 'admin_ui') returns text language sql as $$
  select au.step(p_actor, format('select public.set_ai_budget_v1(%L,%s,%L)::text', p_tenant, coalesce(p_budget::text, 'null'), p_source));
$$;
