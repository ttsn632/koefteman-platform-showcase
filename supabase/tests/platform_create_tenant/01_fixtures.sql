-- Fixtures after all migrations. Synthetic data only; run in a disposable, networkless database.
-- Users: super (platform admin, member of nothing), plain (no platform admin), owner_q (owner of Q), neu (the address the
-- new business's owner invitation goes to; has an account, accepts in the checks).
-- Ids: users f6000000-…-0000000006xx.
\set ON_ERROR_STOP on
insert into auth.users(id,email,created_at) values
 ('f6000000-0000-4000-8000-000000000601','super@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000611','plain@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000621','owner-q@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000631','neu@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f6000000-0000-4000-8000-000000000001','f6000000-0000-4000-8000-000000000621','owner');
insert into public.platform_admins(user_id, note) values ('f6000000-0000-4000-8000-000000000601','Inhaber');

-- ---------------------------------------------------------------------------------------------
-- Harness: pct.step(actor, aal, sql) runs one statement as a PostgREST caller and keeps its effects. Result: the
-- statement's single value, or ERR:<sqlstate>[:<hint>] (only the snake_case hints of the RPCs, not the server's own hints). 'anon' and 'service' map to those roles; every other actor is an
-- authenticated user from pct.actors.
-- ---------------------------------------------------------------------------------------------
create schema pct;
create table pct.actors(name text primary key, user_id uuid not null);
insert into pct.actors values
 ('super','f6000000-0000-4000-8000-000000000601'),('plain','f6000000-0000-4000-8000-000000000611'),
 ('owner_q','f6000000-0000-4000-8000-000000000621'),('neu','f6000000-0000-4000-8000-000000000631');

create function pct.step(p_actor text, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text; v_uid uuid := (select user_id from pct.actors where name = p_actor); v_role text; v_state text; v_hint text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  begin
    perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
    perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', v_uid, 'role', v_role, 'aal', p_aal))::text, true);
    execute format('set local role %I', v_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    v := 'ERR:' || v_state || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

-- The Worker's call: platform_create_tenant_v1 as the service role for p_actor's user id. Named arguments as PostgREST
-- sends them; p_args adds or overrides (null values allowed).
create function pct.create_sql(p_actor text, p_args jsonb) returns text language sql as $$
  select format('select public.platform_create_tenant_v1(%s)::text', string_agg(format('%s => %L', k, v), ', '))
  from (select key k, value #>> '{}' v from jsonb_each(jsonb_build_object(
    'p_actor_user_id', (select user_id from pct.actors where name = p_actor),
    'p_tenant_id', gen_random_uuid(), 'p_name', 'Neuer Betrieb', 'p_slug', 'neu', 'p_domain', null, 'p_locale', 'de',
    'p_owner_email', 'neu@example.invalid') || p_args)) a;
$$;
create function pct.create(p_actor text, p_args jsonb default '{}') returns text language sql as $$
  select pct.step('service', null, pct.create_sql(p_actor, p_args));
$$;
-- Row counts of every table a business owns (tenant_id column), for "nothing left behind" checks.
create function pct.tenant_rows(p_tenant uuid) returns bigint language plpgsql as $$
declare r record; n bigint := 0; c bigint; begin
  for r in select c.table_name from information_schema.columns c join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.column_name = 'tenant_id' loop
    execute format('select count(*) from public.%I where tenant_id = $1', r.table_name) into c using p_tenant;
    n := n + c;
  end loop;
  return n;
end $$;
