-- Role "Kasse" (cashier): sequential checks of what the counter tablet may and may not do.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- The role exists, owners invite it and hand it out like any other non-owner role.
do $$
declare
  t uuid := 'ca000000-0000-4000-8000-00000000000a';
  owner uuid := 'ca000000-0000-4000-8001-000000000001';
  staff uuid := 'ca000000-0000-4000-8001-000000000003';
  v text;
begin
  assert 'cashier' = any(enum_range(null::public.user_role)::text[]), 'enum value cashier';
  v := ca.run('service_role', null, format($q$
    select public.create_tenant_invitation_v1(%L, %L, 'kasse-neu@example.invalid', 'cashier', 'admin_ui')::text
  $q$, owner, t));
  assert v not like 'ERR:%', 'invite cashier: '||v;
  assert (select role = 'cashier' from public.tenant_invitations where tenant_id = t and email = 'kasse-neu@example.invalid');
  v := ca.member(owner, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'cashier', 'admin_ui')::text $q$, t, staff));
  assert v not like 'ERR:%', 'owner sets cashier: '||v;
  assert (select role = 'cashier' from public.tenant_users where tenant_id = t and user_id = staff);
  v := ca.member(owner, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'staff', 'admin_ui')::text $q$, t, staff));
  assert v not like 'ERR:%', 'owner sets staff back: '||v;
  raise notice 'PASS K-01 role cashier exists, is invited and assigned by the owner';
end $$;

-- Bestellungen: every order of the own restaurant with items; accept, mark cash paid, decide a late payment.
do $$
declare
  t uuid := 'ca000000-0000-4000-8000-00000000000a';
  kasse uuid := 'ca000000-0000-4000-8001-000000000002';
  o_new uuid := 'ca000000-0000-4000-8005-000000000001';
  o_delivery uuid := 'ca000000-0000-4000-8005-000000000002';
  o_late uuid := 'ca000000-0000-4000-8005-000000000003';
  v text;
begin
  v := ca.member(kasse, format($q$ select count(*)::text from public.orders where tenant_id = %L $q$, t));
  assert v = '3', 'cashier reads all orders of A incl. delivery: '||v;
  v := ca.member(kasse, $q$ select count(*)::text from public.orders $q$);
  assert v = '4', 'cashier reads A and the suspended C, never B: '||v;
  v := ca.member(kasse, format($q$ select count(*)::text from public.order_items where tenant_id = %L $q$, t));
  assert v = '2', 'cashier reads order items: '||v;
  v := ca.member(kasse, format($q$
    with u as (update public.orders set status = 'confirmed', updated_at = now() where id = %L and status = 'new' returning 1)
    select count(*)::text from u $q$, o_new));
  assert v = '1', 'cashier accepts: '||v;
  v := ca.member(kasse, format($q$
    with u as (update public.orders set status = 'in_preparation', estimated_ready_at = now() + interval '15 minutes',
      updated_at = now() where id = %L returning 1) select count(*)::text from u $q$, o_new));
  assert v = '1', 'cashier sets status and ETA: '||v;
  v := ca.member(kasse, format($q$
    with u as (update public.orders set payment_status = 'paid', updated_at = now()
      where id = %L and payment_method in ('cash', 'card') and payment_status = 'pending' returning 1)
    select count(*)::text from u $q$, o_delivery));
  assert v = '1', 'cashier marks cash paid: '||v;
  assert (select payment_status = 'paid' from public.orders where id = o_delivery);
  v := ca.member(kasse, format($q$ select public.acknowledge_payment_alert_v1(%L, 'prepare')::text $q$, o_late));
  assert v = 'true', 'cashier decides a late payment: '||v;
  raise notice 'PASS K-02 cashier reads all orders and items, accepts, sets status, marks paid, decides payment alerts';
end $$;

-- Receipts and VAT like staff (every order type), credit redemptions of orders, the alarm device of the tablet.
do $$
declare
  t uuid := 'ca000000-0000-4000-8000-00000000000a';
  kasse uuid := 'ca000000-0000-4000-8001-000000000002';
  dev uuid := 'ca000000-0000-4000-8009-000000000001';
  v text;
begin
  v := ca.member(kasse, format($q$ select public.order_receipt_v1(%L, %L)::text $q$, t, 'ca000000-0000-4000-8005-000000000001'));
  assert v not like 'ERR:%', 'receipt pickup: '||v;
  v := ca.member(kasse, format($q$ select public.order_receipt_v1(%L, %L)::text $q$, t, 'ca000000-0000-4000-8005-000000000002'));
  assert v not like 'ERR:%', 'receipt delivery: '||v;
  v := ca.member(kasse, format($q$ select public.get_order_vat_breakdown_v1(%L, %L)::text $q$, t, 'ca000000-0000-4000-8005-000000000001'));
  assert v not like 'ERR:%' and v is not null, 'vat: '||coalesce(v, 'null');
  v := ca.member(kasse, $q$ select string_agg(kind, ',') from public.customer_credit_entries $q$);
  assert v = 'redemption', 'cashier sees redemptions of orders only, not the credit ledger: '||coalesce(v, 'none');
  v := ca.member(kasse, format($q$ select public.get_kitchen_alert_settings_v1(%L, %L)->>'canEditDevice' $q$, t, dev));
  assert v = 'true', 'cashier may register its device: '||v;
  v := ca.member(kasse, format($q$
    select public.set_kitchen_alert_device_settings_v1(%L, %L, '{"label":"Kasse","volumePercent":100}'::jsonb, 'admin_ui')->'device'->>'canEdit'
  $q$, t, dev));
  assert v = 'true', 'cashier names its device: '||v;
  v := ca.member(kasse, format($q$ select public.remove_kitchen_alert_device_v1(%L, %L, 'admin_ui')::text $q$, t, dev));
  assert v = 'true', 'cashier removes its device: '||v;
  raise notice 'PASS K-03 cashier reads receipts and VAT of every order, order credit redemptions, manages its alarm device';
end $$;

-- Theke: normal counter orders and unpaid cancel; free lines and paid cancel stay owner/admin.
do $$
declare
  t uuid := 'ca000000-0000-4000-8000-00000000000a';
  owner uuid := 'ca000000-0000-4000-8001-000000000001';
  kasse uuid := 'ca000000-0000-4000-8001-000000000002';
  p uuid := 'ca000000-0000-4000-8003-000000000001';
  v text; o uuid; paid uuid;
begin
  v := ca.member(kasse, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Theke',null,null,
      %L::jsonb,'[]'::jsonb,'{"orderType":"pickup","expectedTotalCents":1000}'::jsonb,false,'admin_ui')::text
  $q$, t, jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb))));
  assert v not like 'ERR:%', 'cashier create: '||v;
  o := (v::jsonb->>'orderId')::uuid;
  assert (select actor_role = 'cashier' from public.tenant_admin_audit_events where action = 'order.counter_created' and target = o::text);
  v := ca.member(kasse, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, o));
  assert v not like 'ERR:%', 'cashier cancel unpaid: '||v;
  assert (select status = 'cancelled' from public.orders where id = o);
  v := ca.member(kasse, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','X',null,null,'[]'::jsonb,
      '[{"name":"X","unitPriceCents":100,"quantity":1,"taxRate":7}]'::jsonb,
      '{"expectedTotalCents":100}'::jsonb,false,'admin_ui')::text
  $q$, t));
  assert v like 'ERR:42501%', 'cashier free line: '||v;
  v := ca.member(kasse, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Bar',null,null,
      %L::jsonb,'[]'::jsonb,'{"orderType":"pickup","expectedTotalCents":1000}'::jsonb,true,'admin_ui')::text
  $q$, t, jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb))));
  assert v not like 'ERR:%' and v::jsonb->>'paymentStatus' = 'paid', 'cashier takes cash: '||v;
  paid := (v::jsonb->>'orderId')::uuid;
  v := ca.member(kasse, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, paid));
  assert v like 'ERR:42501%', 'cashier cancel paid: '||v;
  v := ca.member(kasse, format($q$ update public.orders set status = 'cancelled', updated_at = now() where id = %L returning id::text $q$, paid));
  assert v like 'ERR:42501%', 'cashier update cancel paid: '||v;
  assert (select status <> 'cancelled' from public.orders where id = paid);
  v := ca.member(owner, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, paid));
  assert v not like 'ERR:%', 'owner cancel paid: '||v;
  raise notice 'PASS K-04 cashier works the Theke: create, take cash, cancel unpaid; free lines and paid cancel refused';
end $$;

-- Refused: the back office. Reads return nothing, writes change nothing or raise.
do $$
declare
  t uuid := 'ca000000-0000-4000-8000-00000000000a';
  kasse uuid := 'ca000000-0000-4000-8001-000000000002';
  p uuid := 'ca000000-0000-4000-8003-000000000001';
  o uuid := 'ca000000-0000-4000-8005-000000000001';
  v text;
begin
  -- Customers, payments and the customer credit ledger stay with owner/admin/staff.
  v := ca.member(kasse, $q$ select (select count(*) from public.customers) + (select count(*) from public.customer_addresses)
    + (select count(*) from public.payments) + (select count(*) from public.customer_credit_entries where kind <> 'redemption') $q$);
  assert v = '0', 'customers/payments/credit ledger: '||v;
  -- Catalog: no prices, no availability, no new rows.
  v := ca.member(kasse, format($q$ with u as (update public.products set price_cents = 1, is_available = false where id = %L returning 1)
    select count(*)::text from u $q$, p));
  assert v = '0', 'catalog update: '||v;
  assert (select price_cents = 1000 and is_available from public.products where id = p);
  v := ca.member(kasse, format($q$ insert into public.categories(tenant_id, name, slug) values (%L, 'X', 'x') returning id::text $q$, t));
  assert v like 'ERR:42501%', 'catalog insert: '||v;
  -- Restaurant profile, integrations, finance, team, audit.
  v := ca.member(kasse, format($q$ with u as (update public.tenants set name = 'Gekapert' where id = %L returning 1)
    select count(*)::text from u $q$, t));
  assert v = '0', 'tenant profile: '||v;
  v := ca.member(kasse, $q$ select ((select count(*) from public.tenant_integrations) + (select count(*) from public.tenant_usage_events)
    + (select count(*) from public.tenant_admin_audit_events) + (select count(*) from public.promotions))::text $q$);
  assert v = '0', 'integrations/usage/audit/promotions: '||v;
  v := ca.member(kasse, format($q$ select public.list_tenant_members_v1(%L)::text $q$, t));
  assert v like 'ERR:42501%', 'team: '||v;
  v := ca.member(kasse, format($q$ select public.set_tenant_member_role_v1(%L, %L, 'admin', 'admin_ui')::text $q$, t, kasse));
  assert v like 'ERR:42501%', 'self promotion: '||v;
  -- Settings and operations outside the counter.
  v := ca.member(kasse, format($q$ select public.set_order_acceptance_v1(%L, 'closed', null, null, 'admin_ui')::text $q$, t));
  assert v like 'ERR:42501%', 'order acceptance: '||v;
  v := ca.member(kasse, format($q$ select public.list_order_notifications_v1(%L)::text $q$, t));
  assert v like 'ERR:42501%', 'notifications: '||v;
  v := ca.member(kasse, format($q$ select public.set_kitchen_alert_settings_v1(%L, '{"volumePercent":50}'::jsonb, 'admin_ui')::text $q$, t));
  assert v like 'ERR:42501%', 'alarm defaults: '||v;
  v := ca.member(kasse, format($q$ select public.mark_delivery_seen_v1(%L, 'admin_ui')::text $q$, 'ca000000-0000-4000-8005-000000000002'));
  assert v like 'ERR:42501%', 'delivery seen: '||v;
  -- Orders: no delete, no direct insert, no new amounts.
  v := ca.member(kasse, format($q$ with d as (delete from public.orders where id = %L returning 1) select count(*)::text from d $q$, o));
  assert v = '0', 'order delete: '||v;
  v := ca.member(kasse, format($q$ insert into public.orders(tenant_id, customer_name, payment_method) values (%L, 'X', 'cash') returning id::text $q$, t));
  assert v like 'ERR:42501%', 'order insert: '||v;
  v := ca.member(kasse, format($q$ update public.orders set total_cents = 1 where id = %L returning id::text $q$, o));
  assert v like 'ERR:42501%', 'order amounts: '||v;
  raise notice 'PASS K-05 cashier is refused customers, payments, catalog, settings, integrations, finance, team, delete';
end $$;

-- Other restaurants and a suspended one.
do $$
declare
  kasse uuid := 'ca000000-0000-4000-8001-000000000002';
  c uuid := 'ca000000-0000-4000-8000-00000000000c';
  v text;
begin
  v := ca.member(kasse, format($q$ with u as (update public.orders set status = 'confirmed' where id = %L returning 1)
    select count(*)::text from u $q$, 'ca000000-0000-4000-8005-000000000004'));
  assert v = '0', 'other restaurant: '||v;
  v := ca.member(kasse, format($q$ select public.order_receipt_v1(%L, %L)::text $q$,
    'ca000000-0000-4000-8000-00000000000b', 'ca000000-0000-4000-8005-000000000004'));
  assert v like 'ERR:42501%', 'other restaurant receipt: '||v;
  v := ca.member(kasse, format($q$ with u as (update public.orders set status = 'confirmed' where id = %L returning 1)
    select count(*)::text from u $q$, 'ca000000-0000-4000-8005-000000000005'));
  assert v = '0', 'suspended restaurant: '||v;
  v := ca.member(kasse, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','X',null,null,'[]'::jsonb,'[]'::jsonb,'{}'::jsonb,false,'admin_ui')::text
  $q$, c));
  assert v like 'ERR:42501%', 'suspended Theke: '||v;
  raise notice 'PASS K-06 cashier is bound to its own active restaurant';
end $$;
