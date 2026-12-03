-- Usta im Sortiment S2 fixtures (draft of a menu, archive). Synthetic data only; disposable networkless DB.
-- A: the restaurant with owner, admin and staff, an old category "Alt" with old products (three hidden, one in the
-- shop, one linked with HelloCash). B: another restaurant with its own owner and product.
insert into public.tenants(id, name, slug, is_active) values
  ('b7d00000-0000-4000-8000-00000000000a', 'Karte A', 'karte-a', true),
  ('b7d00000-0000-4000-8000-00000000000b', 'Karte B', 'karte-b', true);
insert into auth.users(id, email, created_at) values
  ('b7d00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('b7d00000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('b7d00000-0000-4000-8001-000000000003', 'service@example.invalid', now()),
  ('b7d00000-0000-4000-8001-000000000005', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8001-000000000001', 'owner'),
  ('b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8001-000000000002', 'admin'),
  ('b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8001-000000000003', 'staff'),
  ('b7d00000-0000-4000-8000-00000000000b', 'b7d00000-0000-4000-8001-000000000005', 'owner');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('b7d00000-0000-4000-8002-000000000001', 'b7d00000-0000-4000-8000-00000000000a', 'Alt', 'alt', true, 1),
  ('b7d00000-0000-4000-8002-000000000002', 'b7d00000-0000-4000-8000-00000000000b', 'Fremd', 'fremd', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, description, price_cents, selling_price_gross_cents, selling_price_net_cents,
  tax_rate, is_available, is_sold_out, sort_order) values
  -- Hidden old products; Köfte Teller is named again in the new menu, Alter Döner gets archived and comes back.
  ('b7d00000-0000-4000-8003-000000000001', 'b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8002-000000000001',
   'Köfte Teller', 'koefte-teller', 'Mit Reis', 1200, 1200, 1121, 7, false, false, 1),
  ('b7d00000-0000-4000-8003-000000000002', 'b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8002-000000000001',
   'Alter Döner', 'alter-doener', null, 700, 700, 654, 7, false, false, 2),
  ('b7d00000-0000-4000-8003-000000000003', 'b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8002-000000000001',
   'Altes Getränk', 'altes-getraenk', null, 300, 300, 252, 19, false, false, 3),
  -- In the shop until archived; linked with HelloCash.
  ('b7d00000-0000-4000-8003-000000000004', 'b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8002-000000000001',
   'Alte Pizza', 'alte-pizza', null, 900, 900, 841, 7, true, false, 4),
  ('b7d00000-0000-4000-8003-000000000009', 'b7d00000-0000-4000-8000-00000000000b', 'b7d00000-0000-4000-8002-000000000002',
   'Fremdes Produkt', 'fremdes-produkt', null, 900, 900, 841, 7, true, false, 1);
insert into public.product_external_mappings(tenant_id, product_id, provider, external_id)
values ('b7d00000-0000-4000-8000-00000000000a', 'b7d00000-0000-4000-8003-000000000004', 'hellocash', '4712');

-- Runs p_sql as p_role with the JWT subject p_user; an error comes back as 'ERR:<sqlstate>:<message>' (subtransaction).
create schema md;
create function md.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function md.member(p_user uuid, p_sql text) returns text language sql as $$
  select md.run('authenticated', p_user, p_sql) $$;
create table md.ids(name text primary key, id uuid);
grant usage on schema md to anon, authenticated, service_role;
grant select on md.ids to authenticated;
grant execute on function md.run(text, uuid, text), md.member(uuid, text) to anon, authenticated, service_role;
