-- Usta-Fundament (Schritt 0) fixtures. Synthetic data only; disposable networkless DB.
-- A: one member per role (owner, admin, staff, kitchen, driver, cashier); categories Leer, Leer2 (empty) and Alt
-- (empty, to archive); two orders (one new, one confirmed). K: slug koefteman with today's release (kitchen agent on for
-- the kitchen, Sortiment for owner and admin). L: a legacy release with a driver and staff in the orders.
-- super: platform admin (no membership). Ids: c5800000-….
insert into public.tenants(id, name, slug, is_active) values
  ('c5800000-0000-4000-8000-00000000000a', 'Fundament A', 'fundament-a', true),
  ('c5800000-0000-4000-8000-00000000000c', 'Köfteman Test', 'koefteman', true),
  ('c5800000-0000-4000-8000-00000000000d', 'Altbestand L', 'altbestand-l', true);
insert into auth.users(id, email, created_at) values
  ('c5800000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000004', 'kitchen@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000005', 'driver@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000006', 'cashier@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000011', 'owner-k@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000012', 'kitchen-k@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000013', 'admin-k@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000021', 'kitchen-l@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000022', 'driver-l@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000023', 'staff-l@example.invalid', now()),
  ('c5800000-0000-4000-8001-000000000099', 'super@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000001', 'owner'),
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000002', 'admin'),
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000003', 'staff'),
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000004', 'kitchen'),
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000005', 'driver'),
  ('c5800000-0000-4000-8000-00000000000a', 'c5800000-0000-4000-8001-000000000006', 'cashier'),
  ('c5800000-0000-4000-8000-00000000000c', 'c5800000-0000-4000-8001-000000000011', 'owner'),
  ('c5800000-0000-4000-8000-00000000000c', 'c5800000-0000-4000-8001-000000000012', 'kitchen'),
  ('c5800000-0000-4000-8000-00000000000c', 'c5800000-0000-4000-8001-000000000013', 'admin'),
  ('c5800000-0000-4000-8000-00000000000d', 'c5800000-0000-4000-8001-000000000021', 'kitchen'),
  ('c5800000-0000-4000-8000-00000000000d', 'c5800000-0000-4000-8001-000000000022', 'driver'),
  ('c5800000-0000-4000-8000-00000000000d', 'c5800000-0000-4000-8001-000000000023', 'staff');
insert into public.platform_admins(user_id, note) values ('c5800000-0000-4000-8001-000000000099', 'Test');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('c5800000-0000-4000-8002-000000000001', 'c5800000-0000-4000-8000-00000000000a', 'Leer', 'leer', true, 0),
  ('c5800000-0000-4000-8002-000000000002', 'c5800000-0000-4000-8000-00000000000a', 'Leer2', 'leer2', true, 1),
  ('c5800000-0000-4000-8002-000000000003', 'c5800000-0000-4000-8000-00000000000a', 'Alt', 'alt', true, 2);
insert into public.orders(id, tenant_id, customer_name, customer_email, customer_phone, notes, order_type, status, payment_method,
  payment_status, subtotal_cents, total_cents, delivery_address) values
  ('c5800000-0000-4000-8005-000000000001', 'c5800000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', null, 'pickup', 'new', 'cash', 'pending', 1200, 1200, null),
  ('c5800000-0000-4000-8005-000000000002', 'c5800000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', null, 'pickup', 'confirmed', 'cash', 'pending', 1500, 1500, null);

-- K and L: today's releases as the legacy table holds them (written before this migration in production).
insert into public.tenant_kitchen_agent_settings(tenant_id, enabled, released_roles, sortiment_released_roles, updated_by) values
  ('c5800000-0000-4000-8000-00000000000c', true, '{kitchen}', '{owner,admin}', 'uf-test'),
  ('c5800000-0000-4000-8000-00000000000d', true, '{staff,kitchen,driver}', '{}', 'uf-test');

-- Runs p_sql as p_role with the JWT subject p_user (and p_aal); an error comes back as 'ERR:<sqlstate>:<message>'.
create schema uf;
create function uf.run(p_role text, p_user uuid, p_sql text, p_aal text default null) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', p_role, 'aal', p_aal))::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function uf.member(p_user uuid, p_sql text) returns text language sql as $$ select uf.run('authenticated', p_user, p_sql) $$;
-- The internal gate usta_area_role for p_user (as the owner of the function: it is not granted to anyone): the role,
-- or 'ERR:<hint>'.
create function uf.gate(p_tenant uuid, p_user uuid, p_area text, p_need text) returns text language plpgsql as $$
declare v text; h text; begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  begin v := public.usta_area_role(p_tenant, p_area, p_need)::text;
  exception when others then get stacked diagnostics h = pg_exception_hint; v := 'ERR:' || h; end;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- Runs p_sql as an authenticated member p_user; an error comes back as 'ERR:<sqlstate>:<hint>' (the hint, not the message).
create function uf.hint(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; h text; s text; begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin execute p_sql into v; exception when others then get stacked diagnostics h = pg_exception_hint, s = returned_sqlstate; v := 'ERR:' || s || ':' || h; end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
grant usage on schema uf to anon, authenticated, service_role;
grant execute on function uf.hint(uuid, text) to authenticated;
grant execute on function uf.run(text, uuid, text, text), uf.member(uuid, text) to anon, authenticated, service_role;
