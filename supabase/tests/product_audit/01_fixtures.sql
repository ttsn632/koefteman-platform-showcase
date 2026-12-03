-- Product audit fixtures. Synthetic data only; disposable networkless DB.
-- A: a restaurant with owner and admin and six products. B: another restaurant with one product (deleted with it).
insert into public.tenants(id, name, slug, is_active) values
  ('ad000000-0000-4000-8000-00000000000a', 'Audit A', 'audit-a', true),
  ('ad000000-0000-4000-8000-00000000000b', 'Audit B', 'audit-b', true);
insert into auth.users(id, email, created_at) values
  ('ad000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('ad000000-0000-4000-8001-000000000002', 'admin@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('ad000000-0000-4000-8000-00000000000a', 'ad000000-0000-4000-8001-000000000001', 'owner'),
  ('ad000000-0000-4000-8000-00000000000a', 'ad000000-0000-4000-8001-000000000002', 'admin');
insert into public.products(id, tenant_id, name, slug, price_cents, is_available, is_sold_out) values
  ('ad000000-0000-4000-8003-000000000001', 'ad000000-0000-4000-8000-00000000000a', 'Toast Classic', 'toast-classic', 500, true, false),
  ('ad000000-0000-4000-8003-000000000002', 'ad000000-0000-4000-8000-00000000000a', 'Sucuk Toast', 'sucuk-toast', 550, true, false),
  ('ad000000-0000-4000-8003-000000000003', 'ad000000-0000-4000-8000-00000000000a', 'Ketchup', 'ketchup', 50, true, false),
  ('ad000000-0000-4000-8003-000000000004', 'ad000000-0000-4000-8000-00000000000a', 'Mayo', 'mayo', 50, true, false),
  ('ad000000-0000-4000-8003-000000000005', 'ad000000-0000-4000-8000-00000000000a', 'Knoblauch', 'knoblauch', 50, true, false),
  ('ad000000-0000-4000-8003-000000000006', 'ad000000-0000-4000-8000-00000000000a', 'Cola', 'cola', 250, true, false),
  ('ad000000-0000-4000-8003-000000000021', 'ad000000-0000-4000-8000-00000000000b', 'Fremd', 'fremd', 100, true, false);

create schema pa;
grant usage on schema pa to anon, authenticated, service_role;
-- Runs p_sql as p_role (authenticated with user p_user, or service_role) and keeps its effects; returns the value or
-- ERR:<sqlstate>:<message>. p_setup runs before, in the same transaction, as the caller of an RPC would (set_config).
create function pa.run(p_role text, p_user uuid, p_sql text, p_setup text default null) returns text language plpgsql as $$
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
  perform set_config('koefteman.integration_apply', '', true);
  return v;
end $$;
grant execute on function pa.run(text, uuid, text, text) to anon, authenticated, service_role;
-- The audit rows of one product, oldest first.
create function pa.rows(p_product uuid) returns setof public.tenant_admin_audit_events language sql as $$
  select * from public.tenant_admin_audit_events where target = p_product::text and action like 'product.%' order by created_at, id $$;
