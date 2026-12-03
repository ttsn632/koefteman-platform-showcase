-- Vorführ-Modus and seller fixtures. Invented data only; disposable networkless DB.
-- A: the restaurant with one member per role. B: another restaurant. C: suspended.
-- "mixed" works as staff in A and is a seller in B (no read-only transaction, still masked and refused in B).
insert into public.tenants(id, name, slug, is_active) values
  ('de000000-0000-4000-8000-00000000000a', 'Demo A', 'de-a', true),
  ('de000000-0000-4000-8000-00000000000b', 'Demo B', 'de-b', true),
  ('de000000-0000-4000-8000-00000000000c', 'Demo C', 'de-c', false);
insert into auth.users(id, email, created_at) values
  ('de000000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000002', 'admin@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000003', 'staff@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000004', 'kasse@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000005', 'kueche@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000006', 'fahrer@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000007', 'verkauf@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000008', 'fremd@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000009', 'owner-b@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000010', 'mixed@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000011', 'owner-c@example.invalid', now()),
  ('de000000-0000-4000-8001-000000000012', 'neu@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000001', 'owner'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000002', 'admin'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000003', 'staff'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000004', 'cashier'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000005', 'kitchen'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000006', 'driver'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000007', 'seller'),
  ('de000000-0000-4000-8000-00000000000b', 'de000000-0000-4000-8001-000000000009', 'owner'),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8001-000000000010', 'staff'),
  ('de000000-0000-4000-8000-00000000000b', 'de000000-0000-4000-8001-000000000010', 'seller'),
  ('de000000-0000-4000-8000-00000000000c', 'de000000-0000-4000-8001-000000000011', 'owner');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('de000000-0000-4000-8002-000000000001', 'de000000-0000-4000-8000-00000000000a', 'Haupt', 'haupt', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order) values
  ('de000000-0000-4000-8003-000000000001', 'de000000-0000-4000-8000-00000000000a',
   'de000000-0000-4000-8002-000000000001', 'Köfte im Brot', 'koefte-im-brot', 900, 7, true, false, 1);
insert into public.customers(id, tenant_id, name, email, phone) values
  ('de000000-0000-4000-8006-000000000001', 'de000000-0000-4000-8000-00000000000a', 'Mehmet Yılmaz',
   'mehmet@example.invalid', '0176 1234 5612'),
  ('de000000-0000-4000-8006-000000000002', 'de000000-0000-4000-8000-00000000000a', 'Ayşe Kaya',
   'ayse@example.invalid', '+90 532 123 45 67');
insert into public.customer_addresses(tenant_id, customer_id, address_line1, postal_code, city) values
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000002', 'Teststraße 1', '10115', 'Berlin');

-- Orders of A: an online pickup with a note, a delivery, a Theke order without a name. One in B.
insert into public.orders(id, tenant_id, customer_id, customer_name, customer_email, customer_phone, order_type, status,
  payment_method, payment_status, subtotal_cents, total_cents, delivery_address, notes, created_at) values
  ('de000000-0000-4000-8005-000000000001', 'de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000001',
   'Mehmet Yılmaz', 'mehmet@example.invalid', '0176 1234 5612', 'pickup', 'confirmed', 'cash', 'pending', 1800, 1800, null,
   'Bitte bei Müller klingeln, 18:30', now() - interval '3 minutes'),
  ('de000000-0000-4000-8005-000000000002', 'de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000002',
   'Ayşe Kaya', 'ayse@example.invalid', '+90 532 123 45 67', 'delivery', 'ready', 'cash', 'pending', 900, 1150,
   '{"address_line1":"Teststraße 1","address_line2":"3. OG links","postal_code":"10115","city":"Berlin"}'::jsonb,
   null, now() - interval '2 minutes'),
  ('de000000-0000-4000-8005-000000000003', 'de000000-0000-4000-8000-00000000000a', null,
   'Theke', null, null, 'pickup', 'new', 'cash', 'pending', 900, 900, null, null, now() - interval '1 minute'),
  ('de000000-0000-4000-8005-000000000004', 'de000000-0000-4000-8000-00000000000b', null,
   'Fremd Kunde', 'fremd-kunde@example.invalid', '0170 0000 0001', 'pickup', 'new', 'cash', 'pending', 900, 900, null, null, now());
update public.orders set channel = 'counter' where id = 'de000000-0000-4000-8005-000000000003';
insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate) values
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8005-000000000001', 'de000000-0000-4000-8003-000000000001',
   'Köfte im Brot', 900, 2, '[]'::jsonb, 1800, 7),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8005-000000000002', 'de000000-0000-4000-8003-000000000001',
   'Köfte im Brot', 900, 1, '[]'::jsonb, 900, 7),
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8005-000000000003', 'de000000-0000-4000-8003-000000000001',
   'Köfte im Brot', 900, 1, '[]'::jsonb, 900, 7);
insert into public.payments(tenant_id, order_id, provider, status, amount_cents) values
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8005-000000000001', 'cash', 'pending', 1800);

-- Customer views: a newsletter subscriber, a raffle entry with an on-site guardian consent, a fraud review, a credit.
insert into public.newsletter_subscribers(id, tenant_id, email, status, confirmed_at) values
  ('de000000-0000-4000-8007-000000000001', 'de000000-0000-4000-8000-00000000000a', 'mehmet@example.invalid', 'confirmed', now());
insert into public.student_raffle_entries(id, tenant_id, customer_id, participant_number, under_18, terms_version, entry_source) values
  ('de000000-0000-4000-8008-000000000001', 'de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000001',
   100, true, 'v1', 'online');
insert into public.student_raffle_guardian_onsite(entry_id, tenant_id, guardian_name, consented_on, recorded_by) values
  ('de000000-0000-4000-8008-000000000001', 'de000000-0000-4000-8000-00000000000a', 'Fatma Yılmaz', current_date,
   'de000000-0000-4000-8001-000000000003');
insert into public.marketing_fraud_reviews(id, tenant_id, customer_id, order_id, reason) values
  ('de000000-0000-4000-8009-000000000001', 'de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000002',
   'de000000-0000-4000-8005-000000000002', 'account_match');
insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents) values
  ('de000000-0000-4000-8000-00000000000a', 'de000000-0000-4000-8006-000000000001', 'grant', 500);

-- Customer display of A's Theke.
insert into public.customer_displays(tenant_id, counter_key, token_hash) values
  ('de000000-0000-4000-8000-00000000000a', 'theke-demo-1', extensions.digest(repeat('ab', 32), 'sha256'));

create schema dm;
grant usage on schema dm to anon, authenticated, service_role;
-- A statement as the role and user, the way a database client runs it, without the Data API's pre-request.
create function dm.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function dm.member(p_user uuid, p_sql text) returns text language sql as $$
  select dm.run('authenticated', p_user, p_sql) $$;
-- A statement as the Data API runs it: PostgREST sets role and claims, then calls the db-pre-request function
-- (pgrst.db_pre_request of the authenticator role) and then the request. Everything is rolled back afterwards (also
-- a read-only transaction), so a call that succeeds leaves no trace.
create function dm.api(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_pre text; begin
  select substring(c from '^pgrst\.db_pre_request=(.*)$') into v_pre
    from pg_roles r, unnest(r.rolconfig) c where r.rolname = 'authenticator' and c like 'pgrst.db_pre_request=%';
  if v_pre is null then raise exception 'authenticator has no pgrst.db_pre_request'; end if;
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    execute format('select %s()', v_pre);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
    raise exception using errcode = 'P0001', message = 'dm_rollback', detail = coalesce(v, '<null>');
  exception when sqlstate 'P0001' then
    get stacked diagnostics v = pg_exception_detail;
  end;
  return nullif(v, '<null>');
end $$;
grant execute on function dm.run(text, uuid, text), dm.member(uuid, text), dm.api(text, uuid, text) to anon, authenticated, service_role;
