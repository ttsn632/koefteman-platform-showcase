-- Category audit fixtures. Synthetic data only; disposable networkless DB.
-- A: a restaurant with owner, admin, staff and cashier and three categories. B: another restaurant with its owner.
insert into public.tenants(id, name, slug, is_active) values
  ('ca000000-0000-4000-8000-00000000000a', 'Kategorie A', 'kategorie-a', true),
  ('ca000000-0000-4000-8000-00000000000b', 'Kategorie B', 'kategorie-b', true);
insert into auth.users(id, email, created_at) values
  ('ca000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000004', 'cashier@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000001', 'owner'),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000002', 'admin'),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000003', 'staff'),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000004', 'cashier'),
  ('ca000000-0000-4000-8000-00000000000b', 'ca000000-0000-4000-8001-000000000005', 'owner');
insert into public.categories(id, tenant_id, name, slug, description, sort_order, is_active) values
  ('ca000000-0000-4000-8002-000000000001', 'ca000000-0000-4000-8000-00000000000a', 'Köfte', 'koefte', null, 0, true),
  ('ca000000-0000-4000-8002-000000000002', 'ca000000-0000-4000-8000-00000000000a', 'Getraenke', 'getraenke', null, 1, true),
  ('ca000000-0000-4000-8002-000000000003', 'ca000000-0000-4000-8000-00000000000a', 'Saucen', 'saucen', null, 2, true);

create schema ca;
grant usage on schema ca to anon, authenticated, service_role;
-- Runs p_sql as p_role (authenticated with user p_user, or service_role) and keeps its effects; returns the value or
-- ERR:<sqlstate>:<message>. p_setup runs before, in the same transaction, as the caller of an RPC would (set_config).
create function ca.run(p_role text, p_user uuid, p_sql text, p_setup text default null) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  if p_setup is not null then execute p_setup; end if;
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('koefteman.audit_source', '', true);
  return v;
end $$;
grant execute on function ca.run(text, uuid, text, text) to anon, authenticated, service_role;
-- The audit rows of one category, oldest first.
create function ca.rows(p_category uuid) returns setof public.tenant_admin_audit_events language sql as $$
  select * from public.tenant_admin_audit_events where target = p_category::text and action like 'category.%' order by created_at, id $$;
