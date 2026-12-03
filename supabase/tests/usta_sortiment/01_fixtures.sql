-- Usta in Sortiment fixtures. Synthetic data only; disposable networkless DB.
-- A: the restaurant with owner, admin, staff and kitchen. B: another restaurant with its own owner.
insert into public.tenants(id, name, slug, is_active) values
  ('a9f00000-0000-4000-8000-00000000000a', 'Sortiment A', 'sortiment-a', true),
  ('a9f00000-0000-4000-8000-00000000000b', 'Sortiment B', 'sortiment-b', true);
insert into auth.users(id, email, created_at) values
  ('a9f00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('a9f00000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('a9f00000-0000-4000-8001-000000000003', 'service@example.invalid', now()),
  ('a9f00000-0000-4000-8001-000000000004', 'kueche@example.invalid', now()),
  ('a9f00000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8001-000000000001', 'owner'),
  ('a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8001-000000000002', 'admin'),
  ('a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8001-000000000003', 'staff'),
  ('a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8001-000000000004', 'kitchen'),
  ('a9f00000-0000-4000-8000-00000000000b', 'a9f00000-0000-4000-8001-000000000005', 'owner');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('a9f00000-0000-4000-8002-000000000001', 'a9f00000-0000-4000-8000-00000000000a', 'Haupt', 'haupt', true, 1),
  ('a9f00000-0000-4000-8002-000000000002', 'a9f00000-0000-4000-8000-00000000000b', 'Fremd', 'fremd', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, description, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  ('a9f00000-0000-4000-8003-000000000001', 'a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8002-000000000001',
   'Köfte Teller', 'koefte-teller', 'Mit Reis', 1200, 1200, 1121, 7, true, false, 1),
  ('a9f00000-0000-4000-8003-000000000002', 'a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8002-000000000001',
   'Ayran', 'ayran', null, 250, 250, 210, 19, true, false, 2),
  ('a9f00000-0000-4000-8003-000000000003', 'a9f00000-0000-4000-8000-00000000000b', 'a9f00000-0000-4000-8002-000000000002',
   'Fremdes Produkt', 'fremdes-produkt', null, 900, 900, 841, 7, true, false, 1);
-- Köfte Teller is linked with HelloCash: a price change queues an article push (trigger products_integration_sync).
insert into public.product_external_mappings(tenant_id, product_id, provider, external_id)
values ('a9f00000-0000-4000-8000-00000000000a', 'a9f00000-0000-4000-8003-000000000001', 'hellocash', '4711');

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<message>' (subtransaction).
create schema us;
create function us.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function us.member(p_user uuid, p_sql text) returns text language sql as $$
  select us.run('authenticated', p_user, p_sql) $$;
grant usage on schema us to anon, authenticated, service_role;
grant execute on function us.run(text, uuid, text), us.member(uuid, text) to anon, authenticated, service_role;
