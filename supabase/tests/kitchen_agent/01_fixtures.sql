-- Kitchen agent fixtures. Synthetic data only; disposable networkless DB.
-- A: the restaurant with owner, kitchen, staff and driver. B: another restaurant with its own kitchen. C: suspended.
insert into public.tenants(id, name, slug, is_active) values
  ('a9e00000-0000-4000-8000-00000000000a', 'Agent A', 'agent-a', true),
  ('a9e00000-0000-4000-8000-00000000000b', 'Agent B', 'agent-b', true),
  ('a9e00000-0000-4000-8000-00000000000c', 'Agent C', 'agent-c', false);
insert into auth.users(id, email, created_at) values
  ('a9e00000-0000-4000-8001-000000000001', 'owner@example.invalid', now()),
  ('a9e00000-0000-4000-8001-000000000002', 'kueche@example.invalid', now()),
  ('a9e00000-0000-4000-8001-000000000003', 'service@example.invalid', now()),
  ('a9e00000-0000-4000-8001-000000000004', 'fahrer@example.invalid', now()),
  ('a9e00000-0000-4000-8001-000000000005', 'kueche-b@example.invalid', now()),
  ('a9e00000-0000-4000-8001-000000000006', 'kueche-c@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8001-000000000001', 'owner'),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8001-000000000002', 'kitchen'),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8001-000000000003', 'staff'),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8001-000000000004', 'driver'),
  ('a9e00000-0000-4000-8000-00000000000b', 'a9e00000-0000-4000-8001-000000000005', 'kitchen'),
  ('a9e00000-0000-4000-8000-00000000000c', 'a9e00000-0000-4000-8001-000000000006', 'kitchen');

insert into public.categories(id, tenant_id, name, slug, is_active, sort_order) values
  ('a9e00000-0000-4000-8002-000000000001', 'a9e00000-0000-4000-8000-00000000000a', 'Haupt', 'haupt', true, 1);
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order) values
  ('a9e00000-0000-4000-8003-000000000001', 'a9e00000-0000-4000-8000-00000000000a',
   'a9e00000-0000-4000-8002-000000000001', 'Köfte Teller', 'koefte-teller', 1200, 7, true, false, 1);
insert into public.food_declarations(tenant_id, product_id) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8003-000000000001');

-- Orders of A, each with a customer's name, contact data and a note that must never reach the agent:
-- 1 new pickup (cash), 2 picked up without "Barzahlung bestätigen" (cash still pending), 3 paid delivery with a receipt
-- and a failed kitchen print, 4 confirmed pickup, 7 another new pickup. 5 is B's, 6 is C's.
insert into public.orders(id, tenant_id, customer_name, customer_email, customer_phone, notes, order_type, status, payment_method,
  payment_status, subtotal_cents, total_cents, delivery_address) values
  ('a9e00000-0000-4000-8005-000000000001', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', 'Bitte klingeln bei Mustermann', 'pickup', 'new', 'cash', 'pending', 1200, 1200, null),
  ('a9e00000-0000-4000-8005-000000000002', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', 'Allergie: Nüsse', 'pickup', 'picked_up', 'cash', 'pending', 2400, 2400, null),
  ('a9e00000-0000-4000-8005-000000000003', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', 'Hinterhof', 'delivery', 'confirmed', 'stripe', 'paid', 1200, 1500,
   '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Berlin"}'::jsonb),
  ('a9e00000-0000-4000-8005-000000000004', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', null, 'pickup', 'confirmed', 'cash', 'pending', 1200, 1200, null),
  ('a9e00000-0000-4000-8005-000000000007', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', null, 'pickup', 'new', 'cash', 'pending', 1200, 1200, null),
  ('a9e00000-0000-4000-8005-000000000005', 'a9e00000-0000-4000-8000-00000000000b', 'Fremd', 'fremd@example.invalid',
   null, null, 'pickup', 'new', 'cash', 'pending', 1200, 1200, null),
  ('a9e00000-0000-4000-8005-000000000006', 'a9e00000-0000-4000-8000-00000000000c', 'Gesperrt', 'c@example.invalid',
   null, null, 'pickup', 'new', 'cash', 'pending', 1200, 1200, null);
-- 8: yesterday's paid pickup, created 07:30 and last changed 08:00 restaurant time (always older than the 12-hour window of
-- the current orders); 9: a pickup of 20 days ago (outside the 14 days a day can be asked for).
insert into public.orders(id, tenant_id, customer_name, customer_email, customer_phone, notes, order_type, status, payment_method,
  payment_status, subtotal_cents, total_cents, delivery_address, created_at, updated_at) values
  ('a9e00000-0000-4000-8005-000000000008', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', 'Gestern abgeholt', 'pickup', 'picked_up', 'cash', 'paid', 1200, 1200, null,
   (((now() at time zone 'Europe/Berlin')::date - 1) + time '07:30') at time zone 'Europe/Berlin',
   (((now() at time zone 'Europe/Berlin')::date - 1) + time '08:00') at time zone 'Europe/Berlin'),
  ('a9e00000-0000-4000-8005-000000000009', 'a9e00000-0000-4000-8000-00000000000a', 'Erika Mustermann', 'erika@example.invalid',
   '+49 170 1111111', null, 'pickup', 'picked_up', 'cash', 'paid', 1200, 1200, null,
   (((now() at time zone 'Europe/Berlin')::date - 20) + time '12:00') at time zone 'Europe/Berlin',
   (((now() at time zone 'Europe/Berlin')::date - 20) + time '12:30') at time zone 'Europe/Berlin');
insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000001', 'a9e00000-0000-4000-8003-000000000001', 'Köfte Teller', 1200, 1, 1200),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000002', 'a9e00000-0000-4000-8003-000000000001', 'Köfte Teller', 1200, 2, 2400),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000002', null, 'Extra für Herrn Yilmaz', 0, 1, 0),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000003', 'a9e00000-0000-4000-8003-000000000001', 'Köfte Teller', 1200, 1, 1200),
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000008', 'a9e00000-0000-4000-8003-000000000001', 'Köfte Teller', 1200, 1, 1200);

-- The receipt of the delivery (issued) and a failed kitchen print; error texts carry a name the agent must not see.
insert into public.order_receipts(tenant_id, order_id, provider, kind, status, test_mode, payment_method, request, issued_at,
  error_code, error_message, receipt_url, lines) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8005-000000000003', 'hellocash', 'sale', 'issued', true, 'stripe',
   'invoice', now(), null, 'Rückfrage an Erika Mustermann', 'https://receipt.example.invalid/r/1', '[{"name":"Köfte Teller"}]'::jsonb);
insert into public.tenant_printers(id, tenant_id, label, sdp_id) values
  ('a9e00000-0000-4000-8007-000000000001', 'a9e00000-0000-4000-8000-00000000000a', 'Küche', 'kp00000000a9e0');
insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, status, attempts, last_error_code, last_error) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8007-000000000001', 'kitchen', 'a9e00000-0000-4000-8005-000000000003',
   'failed', 5, 'EPTR_COVER_OPEN', 'Deckel offen, Bon für Erika Mustermann');
insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, status, attempts) values
  ('a9e00000-0000-4000-8000-00000000000a', 'a9e00000-0000-4000-8007-000000000001', 'kitchen', 'a9e00000-0000-4000-8005-000000000002',
   'printed', 1);

create schema ka;
grant usage on schema ka to anon, authenticated, service_role;
create function ka.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
create function ka.member(p_user uuid, p_sql text) returns text language sql as $$
  select ka.run('authenticated', p_user, p_sql) $$;
grant execute on function ka.run(text, uuid, text), ka.member(uuid, text) to anon, authenticated, service_role;
