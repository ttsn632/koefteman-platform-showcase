-- Vorführ-Modus and role "Verkäufer" (seller): sequential checks at the database (and Data API) level.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- The switch: the owner only, audited; every member reads it.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  c uuid := 'de000000-0000-4000-8000-00000000000c';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  u uuid;
  v text;
begin
  assert 'seller' = any(enum_range(null::public.user_role)::text[]), 'enum value seller';
  v := dm.member(owner, format($q$ select public.get_tenant_demo_mode_v1(%L)::text $q$, a));
  assert v::jsonb->>'enabled' = 'false' and v::jsonb->>'canChange' = 'true' and v::jsonb->>'masked' = 'false', 'owner reads off: '||v;
  foreach u in array array['de000000-0000-4000-8001-000000000002', 'de000000-0000-4000-8001-000000000003',
      'de000000-0000-4000-8001-000000000004', 'de000000-0000-4000-8001-000000000005', 'de000000-0000-4000-8001-000000000006',
      'de000000-0000-4000-8001-000000000007']::uuid[] loop
    v := dm.member(u, format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a));
    assert v like 'ERR:42501%', 'only the owner switches, not '||u||': '||v;
    v := dm.member(u, format($q$ select public.get_tenant_demo_mode_v1(%L)->>'canChange' $q$, a));
    assert v = 'false', 'canChange false for '||u||': '||v;
  end loop;
  v := dm.member('de000000-0000-4000-8001-000000000008', format($q$ select public.get_tenant_demo_mode_v1(%L)::text $q$, a));
  assert v like 'ERR:42501%', 'a stranger reads nothing: '||v;
  v := dm.member('de000000-0000-4000-8001-000000000009', format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a));
  assert v like 'ERR:42501%', 'the owner of B cannot switch A: '||v;
  v := dm.member('de000000-0000-4000-8001-000000000011', format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, c));
  assert v like 'ERR:42501%', 'a suspended restaurant is read-only: '||v;
  v := dm.member(owner, format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'bogus')::text $q$, a));
  assert v like 'ERR:22023%', 'source checked: '||v;
  assert not exists (select 1 from public.tenant_demo_mode where tenant_id = a), 'nothing written by refused calls';
  raise notice 'PASS D-01 only the owner switches the Vorführ-Modus; every member reads it';
end $$;

-- Off: every board reads the real values through list_orders_v1, exactly the rows its role reads on the table.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  u uuid;
  v text;
  t text;
begin
  v := dm.member(owner, format($q$ select string_agg(customer_name || '|' || coalesce(customer_phone, '-') || '|' || coalesce(notes, '-'), ';' order by order_number)
    from public.list_orders_v1(%L) $q$, a));
  assert v = 'Mehmet Yılmaz|0176 1234 5612|Bitte bei Müller klingeln, 18:30;Ayşe Kaya|+90 532 123 45 67|-;Theke|-|-', 'owner reads real values: '||v;
  foreach u in array array['de000000-0000-4000-8001-000000000001', 'de000000-0000-4000-8001-000000000002',
      'de000000-0000-4000-8001-000000000003', 'de000000-0000-4000-8001-000000000004', 'de000000-0000-4000-8001-000000000005',
      'de000000-0000-4000-8001-000000000006']::uuid[] loop
    t := dm.member(u, format($q$ select string_agg(id::text, ',' order by id) from public.orders where tenant_id = %L $q$, a));
    v := dm.member(u, format($q$ select string_agg(id::text, ',' order by id) from public.list_orders_v1(%L) $q$, a));
    assert v is not distinct from t, 'list_orders_v1 rows = table rows for '||u||': '||coalesce(v, 'none')||' vs '||coalesce(t, 'none');
  end loop;
  v := dm.member('de000000-0000-4000-8001-000000000006', format($q$ select string_agg(order_type, ',') from public.list_orders_v1(%L) $q$, a));
  assert v = 'delivery', 'driver: deliveries only: '||v;
  v := dm.member('de000000-0000-4000-8001-000000000008', format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, a));
  assert v like 'ERR:42501%', 'stranger refused: '||v;
  v := dm.member('de000000-0000-4000-8001-000000000009', format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, a));
  assert v like 'ERR:42501%', 'owner of B refused in A: '||v;
  v := dm.run('anon', null, format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, a));
  assert v like 'ERR:42501%', 'anon refused: '||v;
  v := dm.member(owner, format($q$ select string_agg(order_number::text, ',') from public.list_orders_v1(%L, array[%L]::uuid[]) $q$,
    a, 'de000000-0000-4000-8005-000000000002'));
  assert v = (select order_number::text from public.orders where id = 'de000000-0000-4000-8005-000000000002'), 'by id: '||v;
  v := dm.member(owner, format($q$ select count(*)::text from public.list_orders_v1(%L, null, now() - interval '150 seconds') $q$, a));
  assert v = '2', 'since: '||v;
  v := dm.member(owner, format($q$ select count(*)::text from public.list_orders_v1(%L, null, null, null, 1) $q$, a));
  assert v = '1', 'limit: '||v;
  v := dm.member(owner, format($q$ select count(*)::text from public.list_orders_v1(%L, null, null, null, 0) $q$, a));
  assert v like 'ERR:22023%', 'limit checked: '||v;
  v := dm.member(owner, format($q$ select string_agg(o.id::text, ',' order by o.ordinality) from public.list_orders_v1(%L, null, null, null, 5, true) with ordinality o $q$, a));
  assert v = 'de000000-0000-4000-8005-000000000002,de000000-0000-4000-8005-000000000003', 'open only, oldest first: '||coalesce(v, 'none');
  v := dm.member(owner, format($q$ select string_agg(o.id::text, ',' order by o.ordinality) from public.list_orders_v1(%L, null, null, null, 1, true) with ordinality o $q$, a));
  assert v = 'de000000-0000-4000-8005-000000000002', 'open only: chosen before the limit, the oldest kept: '||coalesce(v, 'none');
  v := dm.member(owner, format($q$ select string_agg(o.id::text, ',' order by o.ordinality) from public.list_orders_v1(%L, null, null, null, 1) with ordinality o $q$, a));
  assert v = 'de000000-0000-4000-8005-000000000003', 'default: the newest: '||coalesce(v, 'none');
  raise notice 'PASS D-02 off: list_orders_v1 returns the real values and exactly the rows each role reads on public.orders';
end $$;

-- On: names, phones, e-mails, addresses and notes masked on every board; amounts, items, status and times unchanged; the
-- stored order unchanged.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  u uuid;
  v text;
  r jsonb;
begin
  v := dm.member(owner, format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a));
  assert v::jsonb->>'enabled' = 'true' and v::jsonb->>'masked' = 'true', 'owner switches on: '||v;
  assert (select count(*) = 1 from public.tenant_admin_audit_events where tenant_id = a and action = 'demo_mode.updated'
    and actor_role = 'owner' and source = 'admin_ui' and next->>'isEnabled' = 'true' and previous->>'isEnabled' = 'false'), 'audited';
  v := dm.member(owner, format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a));
  assert (select count(*) = 1 from public.tenant_admin_audit_events where tenant_id = a and action = 'demo_mode.updated'), 'no audit without a change';
  foreach u in array array['de000000-0000-4000-8001-000000000001', 'de000000-0000-4000-8001-000000000003',
      'de000000-0000-4000-8001-000000000004', 'de000000-0000-4000-8001-000000000005']::uuid[] loop
    v := dm.member(u, format($q$ select jsonb_agg(to_jsonb(o) order by order_number)::text from public.list_orders_v1(%L) o $q$, a));
    r := v::jsonb;
    assert r->0->>'customer_name' = 'M***' and r->0->>'customer_phone' = '+49 *** ** 12' and r->0->>'customer_email' = '***@***'
      and r->0->>'notes' = 'Hinweis ausgeblendet · 18:30' and r->0->>'total_cents' = '1800' and r->0->>'status' = 'confirmed',
      'pickup masked for '||u||': '||(r->0)::text;
    assert r->1->>'customer_name' = 'A***' and r->1->>'customer_phone' = '+** *** ** 67'
      and r->1->'delivery_address' = '{"address_line1":"Straße ausgeblendet","postal_code":"10***","city":"Berlin","masked":true}'::jsonb
      and r->1->>'total_cents' = '1150' and r->1->>'order_type' = 'delivery' and r->1->>'status' = 'ready',
      'delivery masked for '||u||': '||(r->1)::text;
    assert r->2->>'customer_name' = 'Theke', 'the Theke placeholder stays: '||(r->2)::text;
    assert v not like '%Yılmaz%' and v not like '%Mehmet%' and v not like '%Ayşe%' and v not like '%Teststraße%' and v not like '%Müller%'
      and v not like '%example.invalid%' and v not like '%1234 5612%' and v not like '%10115%', 'no clear value for '||u||': '||v;
    assert r->0->>'contact_email_key' is null and r->0->>'contact_phone_key' is null, 'contact keys dropped';
    -- The kitchen still sees what to make.
    v := dm.member(u, format($q$ select string_agg(product_name || ' x' || quantity, ',' order by order_id) from public.order_items where tenant_id = %L $q$, a));
    assert v = 'Köfte im Brot x2,Köfte im Brot x1,Köfte im Brot x1', 'items visible for '||u||': '||v;
  end loop;
  v := dm.member('de000000-0000-4000-8001-000000000006', format($q$ select customer_name || ' ' || (delivery_address->>'address_line1')
    from public.list_orders_v1(%L) $q$, a));
  assert v = 'A*** Straße ausgeblendet', 'driver board masked: '||v;
  assert (select customer_name = 'Mehmet Yılmaz' and notes = 'Bitte bei Müller klingeln, 18:30' from public.orders
    where id = 'de000000-0000-4000-8005-000000000001'), 'stored order unchanged';
  -- Another restaurant is not affected by A's switch.
  v := dm.member('de000000-0000-4000-8001-000000000009', format($q$ select customer_name from public.list_orders_v1(%L) $q$,
    'de000000-0000-4000-8000-00000000000b'));
  assert v = 'Fremd Kunde', 'B unmasked: '||v;
  raise notice 'PASS D-03 on: every board reads masked customer data (name, phone, e-mail, street, postcode, note) with amounts, items, status and times unchanged';
end $$;

-- On: the customer views (Kunden, newsletter, Gewinnspiel, Prüfliste) mask the same way; the customer display gets the banner.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  v text;
begin
  v := dm.member(owner, format($q$ select public.list_customers_v1(%L, null, 'all', 'all', 'name', 50, 0, 'admin_ui')::text $q$, a));
  assert v not like 'ERR:%' and v not like '%Yılmaz%' and v not like '%Kaya%' and v not like '%example.invalid%'
    and v not like '%5612%', 'customers masked: '||v;
  assert (select count(*) = 2 from jsonb_array_elements(v::jsonb->'customers') c where c->>'email' = '***@***'), 'customers rows: '||v;
  v := dm.member(owner, format($q$ select public.list_customers_v1(%L, 'yılmaz', 'all', 'all', 'name', 50, 0, 'admin_ui')::text $q$, a));
  assert jsonb_array_length(v::jsonb->'customers') = 1 and v::jsonb->'customers'->0->>'name' = 'M***', 'search still finds, masked: '||v;
  v := dm.member(owner, format($q$ select public.list_newsletter_subscribers_v1(%L, null, null, 50, 0, 'admin_ui')::text $q$, a));
  assert v::jsonb->'subscribers'->0->>'email' = '***@***', 'newsletter list masked: '||v;
  v := dm.member(owner, format($q$ select public.get_newsletter_subscriber_v1(%L, %L, 'admin_ui')::text $q$, a, 'de000000-0000-4000-8007-000000000001'));
  assert v::jsonb->'subscriber'->>'email' = '***@***', 'newsletter detail masked: '||v;
  v := dm.member(owner, format($q$ select public.list_student_raffle_v1(%L, 'admin_ui')::text $q$, a));
  assert v::jsonb->'entries'->0->>'name' = 'M***' and v::jsonb->'entries'->0->'guardianOnsite'->>'guardianName' = 'F***'
    and v::jsonb->'entries'->0->>'participantNumber' = '100' and v not like '%Yılmaz%' and v not like '%staff@%', 'raffle masked: '||v;
  v := dm.member(owner, format($q$ select public.get_marketing_fraud_v1(%L, 'all')::text $q$, a));
  assert v::jsonb->'reviews'->0->'customer'->>'name' = 'A***' and v::jsonb->'reviews'->0->'customer'->>'email' = '***@***'
    and v not like '%Kaya%', 'fraud review masked: '||v;
  v := dm.member(owner, format($q$ select public.get_customer_credit_v1(%L)::text $q$, a));
  assert v::jsonb->'accounts'->0->>'name' = 'M***' and v::jsonb->'accounts'->0->>'balanceCents' = '500', 'credit masked: '||v;
  v := dm.run('anon', null, format($q$ select public.get_customer_display_v1(%L)->>'demoMode' $q$, repeat('ab', 32)));
  assert v = 'true', 'customer display shows the banner: '||coalesce(v, 'null');
  raise notice 'PASS D-04 on: Kunden, Newsletter, Gewinnspiel, Prüfliste and Guthaben masked; the customer display shows the banner';
end $$;

-- Off again: everything real at once, for every board and view.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  v text;
begin
  v := dm.member(owner, format($q$ select public.set_tenant_demo_mode_v1(%L, false, 'api')::text $q$, a));
  assert v::jsonb->>'enabled' = 'false' and v::jsonb->>'masked' = 'false', 'off: '||v;
  v := dm.member('de000000-0000-4000-8001-000000000006', format($q$ select delivery_address->>'address_line1' from public.list_orders_v1(%L) $q$, a));
  assert v = 'Teststraße 1', 'driver sees the address again: '||v;
  v := dm.member(owner, format($q$ select public.list_student_raffle_v1(%L, 'admin_ui')->'entries'->0->>'name' $q$, a));
  assert v = 'Mehmet Yılmaz', 'raffle real again: '||v;
  v := dm.run('anon', null, format($q$ select public.get_customer_display_v1(%L)->>'demoMode' $q$, repeat('ab', 32)));
  assert v = 'false', 'customer display banner off: '||coalesce(v, 'null');
  raise notice 'PASS D-05 off again: every value real at once';
end $$;

-- Seller, with the switch off: always masked, and nothing of the customers, payments, receipts, settings, keys or team.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  seller uuid := 'de000000-0000-4000-8001-000000000007';
  o1 uuid := 'de000000-0000-4000-8005-000000000001';
  v text;
  tbl text;
begin
  v := dm.member(seller, format($q$ select public.get_tenant_demo_mode_v1(%L)::text $q$, a));
  assert v::jsonb->>'enabled' = 'false' and v::jsonb->>'masked' = 'true' and v::jsonb->>'canChange' = 'false', 'seller: masked although off: '||v;
  v := dm.member(seller, format($q$ select jsonb_agg(to_jsonb(o) order by order_number)::text from public.list_orders_v1(%L) o $q$, a));
  assert jsonb_array_length(v::jsonb) = 3 and v::jsonb->0->>'customer_name' = 'M***' and v::jsonb->0->>'total_cents' = '1800'
    and v not like '%Yılmaz%' and v not like '%Teststraße%' and v not like '%example.invalid%' and v not like '%Müller%',
    'seller reads every order of A, masked: '||v;
  v := dm.member(seller, format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, 'de000000-0000-4000-8000-00000000000b'));
  assert v like 'ERR:42501%', 'seller of A reads nothing of B: '||v;
  v := dm.member(seller, format($q$ select string_agg(product_name || ' x' || quantity, ',') from public.order_items where tenant_id = %L $q$, a));
  assert v like '%Köfte im Brot x2%', 'seller reads what was ordered: '||coalesce(v, 'none');
  v := dm.member(seller, format($q$ select count(*)::text from public.products where tenant_id = %L $q$, a));
  assert v = '1', 'seller reads the catalog: '||v;
  foreach tbl in array array['orders', 'customers', 'customer_addresses', 'payments', 'order_receipts', 'tenant_integrations',
      'tenant_email_settings', 'tenant_admin_audit_events', 'tenant_data_access_events', 'newsletter_subscribers',
      'student_raffle_entries', 'marketing_fraud_reviews', 'order_payment_alert_events', 'customer_credit_entries',
      'promotion_redemptions', 'staff_records', 'print_jobs', 'accounting_documents', 'tenant_invitations'] loop
    v := dm.member(seller, format('select count(*)::text from public.%I', tbl));
    assert v = '0' or v like 'ERR:42501%', 'seller reads no '||tbl||': '||v;
  end loop;
  v := dm.member(seller, format($q$ select count(*)::text from public.tenant_users where tenant_id = %L $q$, a));
  assert v = '1', 'seller sees only its own membership: '||v;
  foreach v in array array[
      format($q$ select public.list_customers_v1(%L, null, 'all', 'all', 'name', 50, 0, 'admin_ui')::text $q$, a),
      format($q$ select public.list_newsletter_subscribers_v1(%L, null, null, 50, 0, 'admin_ui')::text $q$, a),
      format($q$ select public.list_student_raffle_v1(%L, 'admin_ui')::text $q$, a),
      format($q$ select public.get_marketing_fraud_v1(%L, 'all')::text $q$, a),
      format($q$ select public.list_tenant_members_v1(%L)::text $q$, a),
      format($q$ select public.order_receipt_v1(%L, %L)::text $q$, a, o1),
      format($q$ select public.get_order_vat_breakdown_v1(%L, %L)::text $q$, a, o1)] loop
    tbl := dm.member(seller, v);
    assert tbl like 'ERR:42501%', 'seller refused ('||v||'): '||tbl;
  end loop;
  raise notice 'PASS D-06 seller: every order masked although the switch is off; no customers, payments, receipts, settings, keys or team';
end $$;

-- Seller writes, by the role checks alone (a client talking to the database directly, without the Data API's pre-request).
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  seller uuid := 'de000000-0000-4000-8001-000000000007';
  o1 uuid := 'de000000-0000-4000-8005-000000000001';
  o3 uuid := 'de000000-0000-4000-8005-000000000003';
  p uuid := 'de000000-0000-4000-8003-000000000001';
  stmt text;
  v text;
begin
  v := dm.member(seller, format($q$ with u as (update public.orders set status = 'ready' where id = %L returning 1) select count(*)::text from u $q$, o1));
  assert v = '0', 'seller cannot update an order: '||v;
  v := dm.member(seller, format($q$ with u as (update public.order_items set quantity = 9 where order_id = %L returning 1) select count(*)::text from u $q$, o1));
  assert v = '0', 'seller cannot update items: '||v;
  v := dm.member(seller, format($q$ with u as (update public.products set price_cents = 1 where id = %L returning 1) select count(*)::text from u $q$, p));
  assert v = '0', 'seller cannot change a price: '||v;
  v := dm.member(seller, format($q$ with u as (delete from public.order_items where order_id = %L returning 1) select count(*)::text from u $q$, o1));
  assert v = '0', 'seller cannot delete: '||v;
  v := dm.member(seller, format($q$ insert into public.orders(tenant_id, customer_name, payment_method, total_cents) values (%L, 'X', 'cash', 1) returning 'inserted' $q$, a));
  assert v like 'ERR:42501%', 'seller cannot insert an order: '||v;
  foreach stmt in array array[
      format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$, a, o3),
      format($q$ select public.complete_with_cash_v1(%L, 'admin_ui')::text $q$, o1),
      format($q$ select public.mark_delivery_seen_v1(%L, 'admin_ui')::text $q$, 'de000000-0000-4000-8005-000000000002'),
      format($q$ select public.create_counter_order_v1(%L,'counter','cash','Theke',null,null,%L::jsonb,'[]'::jsonb,
        '{"orderType":"pickup","expectedTotalCents":900}'::jsonb,true,'admin_ui')::text $q$, a,
        jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb))),
      format($q$ select public.cancel_counter_order_v1(%L, 'admin_ui')::text $q$, o3),
      format($q$ select public.request_order_print_v1(%L, %L, 'kitchen', false, 'admin_ui')::text $q$, a, o1),
      format($q$ select public.log_cash_drawer_open_v1(%L, 'admin_ui')::text $q$, a),
      format($q$ select public.set_order_acceptance_v1(%L, 'paused', now() + interval '1 hour', null, 'admin_ui')::text $q$, a),
      format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a),
      format($q$ select public.begin_customer_mail_test_v1(%L, 'order_confirmed', 'admin_ui')::text $q$, a),
      format($q$ select public.create_customer_display_pairing_v1(%L, 'theke-demo-1', 'admin_ui')::text $q$, a),
      format($q$ select public.save_delivery_settings_v1(%L, '{}'::jsonb, 'admin_ui')::text $q$, a),
      format($q$ select public.set_kitchen_alert_device_settings_v1(%L, gen_random_uuid(), '{"label":"Verkauf"}'::jsonb, 'admin_ui')::text $q$, a),
      format($q$ select public.set_tenant_member_role_v1(%L, %L, 'owner', 'admin_ui')::text $q$, a, seller)] loop
    v := dm.member(seller, stmt);
    assert v like 'ERR:%' and v not like 'ERR:22%', 'seller refused ('||stmt||'): '||coalesce(v, 'null');
  end loop;
  assert (select status = 'confirmed' and payment_status = 'pending' from public.orders where id = o1), 'order 1 unchanged';
  assert (select status = 'new' from public.orders where id = o3), 'order 3 unchanged';
  assert (select count(*) = 3 from public.orders where tenant_id = a), 'no new order';
  assert (select role = 'seller' from public.tenant_users where tenant_id = a and user_id = seller), 'role unchanged';
  assert not exists (select 1 from public.tenant_demo_mode where tenant_id = a and is_enabled), 'switch unchanged';
  raise notice 'PASS D-07 seller writes refused by the role checks alone: orders, items, prices, payments, prints, Theke, pause, mails, settings, team';
end $$;

-- Seller writes through the Data API: PostgREST's db-pre-request makes every request of a seller-only account read-only,
-- so even an RPC that lets any member write its own rows (the Usta guide progress) fails. Others are not touched.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  seller uuid := 'de000000-0000-4000-8001-000000000007';
  staff uuid := 'de000000-0000-4000-8001-000000000003';
  mixed uuid := 'de000000-0000-4000-8001-000000000010';
  v text;
begin
  assert (select c from pg_roles r, unnest(r.rolconfig) c where r.rolname = 'authenticator' and c like 'pgrst.db_pre_request=%')
    = 'pgrst.db_pre_request=public.seller_read_only_request', 'pre-request configured';
  v := dm.member(seller, format($q$ select public.set_usta_guide_step_v1(%L, 'zahlung', 'stripe', true)::text $q$, a));
  assert v not like 'ERR:%', 'without the pre-request the guide step would be written: '||v;
  delete from public.usta_guide_progress where user_id = seller;
  v := dm.api('authenticated', seller, format($q$ select public.set_usta_guide_step_v1(%L, 'zahlung', 'stripe', true)::text $q$, a));
  assert v like 'ERR:25006%', 'seller request is read-only: '||v;
  v := dm.api('authenticated', seller, format($q$ select public.set_tenant_demo_mode_v1(%L, true, 'admin_ui')::text $q$, a));
  assert v like 'ERR:%', 'seller: switch refused: '||v;
  v := dm.api('authenticated', seller, format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, a));
  assert v = '3', 'seller still reads through the API: '||v;
  v := dm.api('authenticated', seller, $q$ select current_setting('transaction_read_only') $q$);
  assert v = 'on', 'seller transaction read-only: '||v;
  v := dm.api('authenticated', staff, $q$ select current_setting('transaction_read_only') $q$);
  assert v = 'off', 'staff not read-only: '||v;
  v := dm.api('authenticated', staff, format($q$ select public.set_usta_guide_step_v1(%L, 'zahlung', 'stripe', true)::text $q$, a));
  assert v not like 'ERR:%', 'staff writes as before: '||v;
  v := dm.api('anon', null, $q$ select current_setting('transaction_read_only') $q$);
  assert v = 'off', 'anon not read-only: '||v;
  v := dm.api('service_role', null, $q$ select current_setting('transaction_read_only') $q$);
  assert v = 'off', 'service role not read-only: '||v;
  v := dm.api('authenticated', mixed, $q$ select current_setting('transaction_read_only') $q$);
  assert v = 'off', 'a person who also works in a restaurant is not read-only: '||v;
  -- ... but as seller in B it is masked and refused by the role checks.
  v := dm.api('authenticated', mixed, format($q$ select customer_name from public.list_orders_v1(%L) $q$, 'de000000-0000-4000-8000-00000000000b'));
  assert v = 'F***', 'mixed account masked in B: '||v;
  v := dm.api('authenticated', mixed, format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$,
    'de000000-0000-4000-8000-00000000000b', 'de000000-0000-4000-8005-000000000004'));
  assert v like 'ERR:42501%' or v like 'ERR:P0002%', 'mixed account refused in B: '||v;
  insert into public.tenant_invitations(tenant_id, email, role, token_hash, invited_by, expires_at)
  values ('de000000-0000-4000-8000-00000000000b', 'verkauf@example.invalid', 'seller',
    extensions.digest('dm-seller-second-invite', 'sha256'), 'de000000-0000-4000-8001-000000000009', now() + interval '1 day');
  perform set_config('request.path', '/rpc/accept_tenant_invitation_v1', true);
  v := dm.api('authenticated', seller, $q$ select public.accept_tenant_invitation_v1('dm-seller-second-invite', 'admin_ui')->>'tenantId' $q$);
  assert v = 'de000000-0000-4000-8000-00000000000b', 'a seller-only account accepts a new invitation: '||coalesce(v, 'null');
  perform set_config('request.path', '/rpc/set_usta_guide_step_v1', true);
  v := dm.api('authenticated', seller, format($q$ select public.set_usta_guide_step_v1(%L, 'zahlung', 'stripe', true)::text $q$, a));
  assert v like 'ERR:25006%', 'other seller requests stay read-only: '||v;
  perform set_config('request.path', '', true);
  delete from public.tenant_invitations where token_hash = extensions.digest('dm-seller-second-invite', 'sha256');
  raise notice 'PASS D-08 Data API: every request of a seller-only account is read-only (except accepting an invitation); staff, anon and service role unchanged';
end $$;

-- Only the owner invites a seller, changes someone to or from seller, revokes such an invitation or removes a seller.
do $$
declare
  a uuid := 'de000000-0000-4000-8000-00000000000a';
  owner uuid := 'de000000-0000-4000-8001-000000000001';
  admin uuid := 'de000000-0000-4000-8001-000000000002';
  staff uuid := 'de000000-0000-4000-8001-000000000003';
  seller uuid := 'de000000-0000-4000-8001-000000000007';
  inv uuid;
  v text;
begin
  v := dm.run('service_role', null, format($q$ select public.create_tenant_invitation_v1(%L, %L, 'verkauf-neu@example.invalid', 'seller', 'admin_ui')::text $q$, admin, a));
  assert v like 'ERR:42501%' and not exists (select 1 from public.tenant_invitations where email = 'verkauf-neu@example.invalid'), 'admin cannot invite a seller: '||v;
  v := dm.run('service_role', null, format($q$ select public.create_tenant_invitation_v1(%L, %L, 'verkauf-neu@example.invalid', 'seller', 'admin_ui')::text $q$, owner, a));
  assert v not like 'ERR:%', 'owner invites a seller: '||v;
  select id into inv from public.tenant_invitations where tenant_id = a and email = 'verkauf-neu@example.invalid' and role = 'seller';
  assert inv is not null, 'seller invitation stored';
  v := dm.run('service_role', null, format($q$ select public.resend_tenant_invitation_v1(%L, %L, %L, 'admin_ui')::text $q$, admin, a, inv));
  assert v like 'ERR:42501%', 'admin cannot resend it: '||v;
  v := dm.member(admin, format($q$ select public.revoke_tenant_invitation_v1(%L, %L, 'admin_ui')::text $q$, a, inv));
  assert v like 'ERR:42501%', 'admin cannot revoke it: '||v;
  v := dm.member(owner, format($q$ select public.revoke_tenant_invitation_v1(%L, %L, 'admin_ui')::text $q$, a, inv));
  assert v not like 'ERR:%' and (select status = 'revoked' from public.tenant_invitations where id = inv), 'owner revokes it: '||v;
  v := dm.member(admin, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'seller', 'admin_ui')::text $q$, a, staff));
  assert v like 'ERR:42501%' and (select role = 'staff' from public.tenant_users where tenant_id = a and user_id = staff), 'admin cannot make a seller: '||v;
  v := dm.member(admin, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'staff', 'admin_ui')::text $q$, a, seller));
  assert v like 'ERR:42501%', 'admin cannot change a seller: '||v;
  v := dm.member(admin, format($q$ select public.remove_tenant_member_v1(%L, %L, 'admin_ui')::text $q$, a, seller));
  assert v like 'ERR:42501%' and exists (select 1 from public.tenant_users where tenant_id = a and user_id = seller), 'admin cannot remove a seller: '||v;
  v := dm.member(owner, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'seller', 'admin_ui')::text $q$, a, staff));
  assert v not like 'ERR:%' and (select role = 'seller' from public.tenant_users where tenant_id = a and user_id = staff), 'owner makes a seller: '||v;
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = a and action = 'member.role_changed' and next->>'role' = 'seller'), 'audited';
  v := dm.member(owner, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'staff', 'admin_ui')::text $q$, a, staff));
  assert v not like 'ERR:%', 'owner changes back: '||v;
  v := dm.member(owner, format($q$ select public.remove_tenant_member_v1(%L, %L, 'admin_ui')::text $q$, a, seller));
  assert v not like 'ERR:%' and not exists (select 1 from public.tenant_users where tenant_id = a and user_id = seller), 'owner removes the seller: '||v;
  v := dm.member(seller, format($q$ select count(*)::text from public.list_orders_v1(%L) $q$, a));
  assert v like 'ERR:42501%', 'a removed seller reads nothing: '||v;
  raise notice 'PASS D-09 only the owner invites, changes, revokes or removes a seller';
end $$;

-- A new column of public.orders must be judged for customer data (demo_mask_order) before this list is updated.
do $$
declare v text;
begin
  select string_agg(column_name, ',' order by column_name) into v from information_schema.columns
   where table_schema = 'public' and table_name = 'orders';
  assert v = 'channel,contact_email_key,contact_phone_key,created_at,customer_email,customer_id,customer_name,customer_phone,'
    'delivery_address,delivery_fee_cents,delivery_seen_at,delivery_seen_by,deposit_cents,discount_cents,estimated_ready_at,'
    'external_reference,friendly_name,id,notes,order_number,order_type,payment_alert_acknowledged_at,payment_alert_acknowledged_by,'
    'payment_alert_decision,payment_expired_at,payment_late_confirmed_at,payment_method,payment_on_cancelled_at,payment_status,'
    'pickup_number,status,subtotal_cents,tenant_id,total_cents,updated_at',
    'public.orders has a new column: decide in demo_mask_order whether it carries customer data, then update this list: '||v;
  assert exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
    and tablename = 'tenant_demo_mode'), 'the switch is published to realtime';
  raise notice 'PASS D-10 every column of public.orders is judged by demo_mask_order; the switch is published to realtime';
end $$;
