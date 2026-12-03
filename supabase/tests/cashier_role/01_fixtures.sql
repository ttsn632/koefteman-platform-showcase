-- Role "Kasse" (cashier) fixtures. Synthetic data only; disposable networkless DB.
-- A: the restaurant with owner, cashier and staff. B: another restaurant. C: suspended, the cashier is a member.
insert into public.tenants(id, name, slug, is_active) values
  ('ca000000-0000-4000-8000-00000000000a', 'Kasse A', 'ca-a', true),
  ('ca000000-0000-4000-8000-00000000000b', 'Kasse B', 'ca-b', true),
  ('ca000000-0000-4000-8000-00000000000c', 'Kasse C', 'ca-c', false);
insert into auth.users(id, email, created_at) values
  ('ca000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000002', 'kasse@example.invalid', now()),
  ('ca000000-0000-4000-8001-000000000003', 'staff@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000001', 'owner'),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000002', 'cashier'),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8001-000000000003', 'staff'),
  ('ca000000-0000-4000-8000-00000000000c', 'ca000000-0000-4000-8001-000000000002', 'cashier');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('ca000000-0000-4000-8002-000000000001', 'ca000000-0000-4000-8000-00000000000a', 'Haupt', 'haupt', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order) values
  ('ca000000-0000-4000-8003-000000000001', 'ca000000-0000-4000-8000-00000000000a',
   'ca000000-0000-4000-8002-000000000001', 'Klassik', 'klassik', 1000, 7, true, false, 1);
insert into public.food_declarations(tenant_id, product_id) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8003-000000000001');
insert into public.customers(id, tenant_id, name, email, phone) values
  ('ca000000-0000-4000-8006-000000000001', 'ca000000-0000-4000-8000-00000000000a', 'Kundin', 'kundin@example.invalid', '+49100');

-- Orders of A: a new online pickup (cash), a delivery paid partly with credit, a late online payment. One in B, one in C.
insert into public.orders(id, tenant_id, customer_id, customer_name, customer_email, order_type, status, payment_method,
  payment_status, subtotal_cents, total_cents, delivery_address) values
  ('ca000000-0000-4000-8005-000000000001', 'ca000000-0000-4000-8000-00000000000a', null, 'Gast', 'gast@example.invalid',
   'pickup', 'new', 'cash', 'pending', 1000, 1000, null),
  ('ca000000-0000-4000-8005-000000000002', 'ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8006-000000000001',
   'Kundin', 'kundin@example.invalid', 'delivery', 'confirmed', 'cash', 'pending', 1000, 800,
   '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Berlin"}'::jsonb),
  ('ca000000-0000-4000-8005-000000000003', 'ca000000-0000-4000-8000-00000000000a', null, 'Spät', 'spaet@example.invalid',
   'pickup', 'confirmed', 'stripe', 'paid', 1000, 1000, null),
  ('ca000000-0000-4000-8005-000000000004', 'ca000000-0000-4000-8000-00000000000b', null, 'Fremd', 'fremd@example.invalid',
   'pickup', 'new', 'cash', 'pending', 1000, 1000, null),
  ('ca000000-0000-4000-8005-000000000005', 'ca000000-0000-4000-8000-00000000000c', null, 'Gesperrt', 'c@example.invalid',
   'pickup', 'new', 'cash', 'pending', 1000, 1000, null);
update public.orders set payment_late_confirmed_at = now() where id = 'ca000000-0000-4000-8005-000000000003';
insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8005-000000000001', 'ca000000-0000-4000-8003-000000000001',
   'Klassik', 1000, 1, '[]'::jsonb, 1000, 7),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8005-000000000002', 'ca000000-0000-4000-8003-000000000001',
   'Klassik', 1000, 1, '[]'::jsonb, 1000, 7);
insert into public.payments(tenant_id, order_id, provider, status, amount_cents) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8005-000000000003', 'stripe', 'paid', 1000);
insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id) values
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8006-000000000001', 'grant', 500, null),
  ('ca000000-0000-4000-8000-00000000000a', 'ca000000-0000-4000-8006-000000000001', 'redemption', -200,
   'ca000000-0000-4000-8005-000000000002');

create schema ca;
grant usage on schema ca to anon, authenticated, service_role;
create function ca.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function ca.member(p_user uuid, p_sql text) returns text language sql as $$
  select ca.run('authenticated', p_user, p_sql) $$;
grant execute on function ca.run(text, uuid, text), ca.member(uuid, text) to anon, authenticated, service_role;
