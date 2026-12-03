-- Ad hashtag fixtures (after all migrations). Synthetic data only; run in a disposable database without network.
-- Köfteman …001 (from 00_before_migration.sql) with every role, Roma …002 with an admin, a suspended business …003.
insert into public.tenants(id, name, slug, is_active) values
 ('a4000000-0000-4000-8000-000000000003', 'Gesperrt', 'gesperrt', false);
insert into auth.users(id, email) values
 ('a4000000-0000-4000-8000-0000000000a1', 'ah-owner@example.invalid'),
 ('a4000000-0000-4000-8000-0000000000a2', 'ah-admin@example.invalid'),
 ('a4000000-0000-4000-8000-0000000000a3', 'ah-staff@example.invalid'),
 ('a4000000-0000-4000-8000-0000000000a4', 'ah-kitchen@example.invalid'),
 ('a4000000-0000-4000-8000-0000000000b1', 'ah-roma-admin@example.invalid'),
 ('a4000000-0000-4000-8000-0000000000c1', 'ah-suspended-owner@example.invalid');
insert into public.tenant_users(tenant_id, user_id, role) values
 ('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-0000000000a1', 'owner'),
 ('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-0000000000a2', 'admin'),
 ('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-0000000000a3', 'staff'),
 ('a4000000-0000-4000-8000-000000000001', 'a4000000-0000-4000-8000-0000000000a4', 'kitchen'),
 ('a4000000-0000-4000-8000-000000000002', 'a4000000-0000-4000-8000-0000000000b1', 'admin'),
 ('a4000000-0000-4000-8000-000000000003', 'a4000000-0000-4000-8000-0000000000c1', 'owner');

create schema ah;
-- Runs p_sql as the user (role authenticated with the JWT subject, as PostgREST does) or as a guest (null) and returns
-- its single value, or ERR:<sqlstate>.
create function ah.step(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('role', case when p_user is null then 'anon' else 'authenticated' end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- The update an admin client sends (PostgREST: update ... returning): the stored list as text, '' when RLS filtered the
-- row, or ERR:<sqlstate>.
create function ah.save(p_user uuid, p_tenant uuid, p_tags text) returns text language sql as $$
  select coalesce(ah.step(p_user, format('update public.tenants set ad_hashtags = %s where id = %L returning coalesce(ad_hashtags::text, %L)',
    coalesce(quote_literal(p_tags) || '::text[]', 'null'), p_tenant, 'null')), '') $$;
create function ah.stored(p_tenant uuid) returns text language sql as $$
  select coalesce(ad_hashtags::text, 'null') from public.tenants where id = p_tenant $$;
-- Whether the database accepts the list (as postgres, so only the check decides).
create function ah.accepts(p_tags text[]) returns boolean language plpgsql as $$
begin
  update public.tenants set ad_hashtags = p_tags where id = 'a4000000-0000-4000-8000-000000000002';
  update public.tenants set ad_hashtags = null where id = 'a4000000-0000-4000-8000-000000000002';
  return true;
exception when check_violation then return false; end $$;
