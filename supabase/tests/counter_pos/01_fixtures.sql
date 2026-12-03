-- Counter / Theke fixtures. Synthetic data only; disposable networkless DB.
insert into public.tenants(id, name, slug, is_active) values
  ('cf000000-0000-4000-8000-000000000001', 'Counter One', 'cf-one', true);
insert into auth.users(id, email, created_at) values
  ('cf000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('cf000000-0000-4000-8001-000000000002', 'staff@example.invalid', now()),
  ('cf000000-0000-4000-8001-000000000003', 'kitchen@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8001-000000000001', 'owner'),
  ('cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8001-000000000002', 'staff'),
  ('cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8001-000000000003', 'kitchen');

-- Catalog + 10% automatic pickup promo (shop would discount; desk must keep sticker price).
insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('cf000000-0000-4000-8002-000000000001', 'cf000000-0000-4000-8000-000000000001', 'Haupt', 'haupt', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order) values
  ('cf000000-0000-4000-8003-000000000001', 'cf000000-0000-4000-8000-000000000001',
   'cf000000-0000-4000-8002-000000000001', 'Klassik', 'klassik', 1000, 7, true, false, 1),
  ('cf000000-0000-4000-8003-000000000002', 'cf000000-0000-4000-8000-000000000001',
   'cf000000-0000-4000-8002-000000000001', 'Mystery', 'mystery', 500, 7, true, false, 2);
insert into public.food_declarations(tenant_id, product_id) values
  ('cf000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8003-000000000001');
insert into public.promotions(id, tenant_id, name, public_label, trigger, type, percent, amount_cents,
  min_order_cents, order_types, audience, bundle_rule, is_combinable, is_active, priority, repeatable) values
  ('cf000000-0000-4000-8004-000000000001', 'cf000000-0000-4000-8000-000000000001',
   'Theke 10%', '10 % Pickup', 'automatic', 'percent_off', 10, null, 0, '{pickup,delivery}', 'all',
   'exclude', false, true, 0, false);

create schema cf;
grant usage on schema cf to anon, authenticated, service_role;
create function cf.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function cf.member(p_user uuid, p_sql text) returns text language sql as $$
  select cf.run('authenticated', p_user, p_sql) $$;
grant execute on function cf.run(text, uuid, text), cf.member(uuid, text) to anon, authenticated, service_role;
