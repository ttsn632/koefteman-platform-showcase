-- "Bar kassiert? Ja" fixtures. Synthetic data only; disposable networkless DB.
-- A: the restaurant with owner, kitchen and driver. B: another restaurant with an open cash pickup.
insert into public.tenants(id, name, slug, is_active) values
  ('cc000000-0000-4000-8000-00000000000a', 'Bar A', 'bar-a', true),
  ('cc000000-0000-4000-8000-00000000000b', 'Bar B', 'bar-b', true);
insert into auth.users(id, email, created_at) values
  ('cc000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('cc000000-0000-4000-8001-000000000002', 'kueche@example.invalid', now()),
  ('cc000000-0000-4000-8001-000000000003', 'fahrer@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('cc000000-0000-4000-8000-00000000000a', 'cc000000-0000-4000-8001-000000000001', 'owner'),
  ('cc000000-0000-4000-8000-00000000000a', 'cc000000-0000-4000-8001-000000000002', 'kitchen'),
  ('cc000000-0000-4000-8000-00000000000a', 'cc000000-0000-4000-8001-000000000003', 'driver');

-- Orders of A (last digits): 01 cash pickup ready, 02 cash delivery on its way, 03 card, 04 stripe, 05 paypal,
-- 06 cash already paid, 07 cash cancelled, 08 cash pickup still in preparation, 09 cash pickup ready (driver, direct
-- update), 10 cash delivery ready (not yet on its way), 11 cash delivery on its way (owner). 21 is B's open cash pickup.
insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, subtotal_cents, total_cents) values
  ('cc000000-0000-4000-8005-000000000001', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'cash', 'pending', 2150, 2150),
  ('cc000000-0000-4000-8005-000000000002', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'delivery', 'picked_up', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000003', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'card', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000004', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'stripe', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000005', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'paypal', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000006', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'cash', 'paid', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000007', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'cancelled', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000008', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'in_preparation', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000009', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'ready', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000010', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'delivery', 'ready', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000011', 'cc000000-0000-4000-8000-00000000000a', 'Gast', 'delivery', 'picked_up', 'cash', 'pending', 1000, 1000),
  ('cc000000-0000-4000-8005-000000000021', 'cc000000-0000-4000-8000-00000000000b', 'Fremd', 'pickup', 'ready', 'cash', 'pending', 1000, 1000);

create schema cw;
grant usage on schema cw to anon, authenticated, service_role;
create function cw.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function cw.complete(p_user uuid, p_order uuid) returns text language sql as $$
  select cw.run('authenticated', p_user, format('select public.complete_with_cash_v1(%L, ''admin_ui'')::text', p_order)) $$;
create function cw.state(p_order uuid) returns text language sql as $$
  select status || '/' || payment_status from public.orders where id = p_order $$;
grant execute on function cw.run(text, uuid, text), cw.complete(uuid, uuid) to anon, authenticated, service_role;
