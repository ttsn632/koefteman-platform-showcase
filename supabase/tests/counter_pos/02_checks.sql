-- Counter / Theke sequential checks.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$ declare f text; begin
  foreach f in array array[
    'public.create_counter_order_v1(uuid,text,public.payment_method,text,text,text,jsonb,jsonb,jsonb,boolean,text)',
    'public.cancel_counter_order_v1(uuid,text)'
  ] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon '||f;
    assert has_function_privilege('authenticated', f, 'execute'), 'authenticated '||f;
  end loop;
  assert not has_table_privilege('anon', 'public.tenant_pickup_number_counters', 'select,insert,update,delete');
  assert not has_table_privilege('authenticated', 'public.tenant_pickup_number_counters', 'select,insert,update,delete');
  assert has_table_privilege('service_role', 'public.tenant_pickup_number_counters', 'select,insert,update,delete');
  raise notice 'PASS C-01 grants: desk RPCs authenticated only; pickup counters service_role only';
end $$;

-- Owner creates a free-line-only counter order: confirmed, pickup 1, channel counter, paid.
do $$
declare
  v text;
  o uuid;
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  u uuid := 'cf000000-0000-4000-8001-000000000001';
begin
  v := cf.member(u, format($q$
    select public.create_counter_order_v1(%L, 'counter', 'cash', 'Gast', null, null, '[]'::jsonb,
      '[{"name":"Extra","unitPriceCents":250,"quantity":1,"taxRate":19}]'::jsonb,
      '{"orderType":"pickup","expectedTotalCents":250}'::jsonb, true, 'admin_ui')::text
  $q$, t));
  assert v not like 'ERR:%', v;
  assert (v::jsonb->>'pickupNumber')::int = 1, v;
  assert v::jsonb->>'status' = 'confirmed', v;
  assert v::jsonb->>'paymentStatus' = 'paid', v;
  assert v::jsonb->>'channel' = 'counter', v;
  o := (v::jsonb->>'orderId')::uuid;
  assert (select status = 'confirmed' and channel = 'counter' and pickup_number = 1 and payment_method = 'cash'
            and payment_status = 'paid' and total_cents = 250 from public.orders where id = o);
  assert (select product_id is null and options = '[]'::jsonb from public.order_items where order_id = o);
  assert (select count(*) from public.tenant_admin_audit_events where action = 'order.counter_created' and target = o::text) = 1;
  raise notice 'PASS C-02 owner free-line counter order confirmed and paid with pickup 1';
end $$;

-- Staff and kitchen may not add a free line; kitchen may create a normal counter order (and cancel unpaid).
do $$
declare
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  staff uuid := 'cf000000-0000-4000-8001-000000000002';
  kitchen uuid := 'cf000000-0000-4000-8001-000000000003';
  p uuid := 'cf000000-0000-4000-8003-000000000001';
  v text;
  o uuid;
begin
  v := cf.member(staff, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','X',null,null,'[]'::jsonb,
      '[{"name":"X","unitPriceCents":100,"quantity":1,"taxRate":7}]'::jsonb,
      '{"expectedTotalCents":100}'::jsonb,false,'admin_ui')::text
  $q$, t));
  assert v like 'ERR:42501%', 'staff free line: '||v;
  v := cf.member(kitchen, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','X',null,null,'[]'::jsonb,
      '[{"name":"X","unitPriceCents":100,"quantity":1,"taxRate":7}]'::jsonb,
      '{"expectedTotalCents":100}'::jsonb,false,'admin_ui')::text
  $q$, t));
  assert v like 'ERR:42501%', 'kitchen free line: '||v;
  v := cf.member(kitchen, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Küche',null,null,
      %L::jsonb,'[]'::jsonb,'{"orderType":"pickup","expectedTotalCents":1000}'::jsonb,false,'admin_ui')::text
  $q$, t, jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb))));
  assert v not like 'ERR:%', 'kitchen create: '||v;
  assert v::jsonb->>'channel' = 'counter' and v::jsonb->>'status' = 'confirmed', v;
  o := (v::jsonb->>'orderId')::uuid;
  v := cf.member(kitchen, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, o));
  assert v not like 'ERR:%', 'kitchen cancel unpaid: '||v;
  assert (select status = 'cancelled' from public.orders where id = o);
  raise notice 'PASS C-03 staff/kitchen cannot free-line; kitchen may create and cancel unpaid';
end $$;

-- Phone later: unpaid, channel phone, next pickup number, staff cancel unpaid ok; paid cancel staff denied.
do $$
declare
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  owner uuid := 'cf000000-0000-4000-8001-000000000001';
  staff uuid := 'cf000000-0000-4000-8001-000000000002';
  v text; o uuid; paid uuid;
begin
  -- Free lines are owner/admin only (C-03); phone order here uses a free line via owner.
  v := cf.member(owner, format($q$
    select public.create_counter_order_v1(%L,'phone','card','Tel','+491234',null,'[]'::jsonb,
      '[{"name":"Cola","unitPriceCents":250,"quantity":1,"taxRate":19}]'::jsonb,
      '{"expectedTotalCents":250}'::jsonb,false,'admin_ui')::text
  $q$, t));
  assert v not like 'ERR:%', v;
  assert (v::jsonb->>'pickupNumber')::int = 3, 'pickup seq '||v;
  assert v::jsonb->>'channel' = 'phone' and v::jsonb->>'paymentStatus' = 'pending', v;
  o := (v::jsonb->>'orderId')::uuid;
  v := cf.member(staff, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, o));
  assert v not like 'ERR:%', v;
  assert (select status = 'cancelled' from public.orders where id = o);

  v := cf.member(owner, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Bezahlt',null,null,'[]'::jsonb,
      '[{"name":"X","unitPriceCents":100,"quantity":1,"taxRate":7}]'::jsonb,
      '{"expectedTotalCents":100}'::jsonb,true,'admin_ui')::text
  $q$, t));
  paid := (v::jsonb->>'orderId')::uuid;
  v := cf.member(staff, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, paid));
  assert v like 'ERR:42501%', 'staff cancel paid: '||v;
  -- Direct UPDATE must not bypass the paid-desk cancel rule either.
  v := cf.member(staff, format($q$
    update public.orders set status = 'cancelled', updated_at = now() where id = %L returning id::text
  $q$, paid));
  assert v like 'ERR:42501%', 'staff update cancel paid: '||v;
  assert (select status <> 'cancelled' from public.orders where id = paid);
  v := cf.member(owner, format($q$ select public.cancel_counter_order_v1(%L,'admin_ui')::text $q$, paid));
  assert v not like 'ERR:%', v;
  raise notice 'PASS C-04 phone pickup sequence, unpaid staff cancel, paid owner-only cancel';
end $$;

-- Desk keeps sticker price: active 10% shop promo must not reduce counter total or write redemptions.
do $$
declare
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  u uuid := 'cf000000-0000-4000-8001-000000000001';
  p uuid := 'cf000000-0000-4000-8003-000000000001';
  v text; o uuid; shop integer;
begin
  shop := (public.price_cart(t, null, '{"orderType":"pickup"}'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb)))
    ->> 'totalCents')::integer;
  assert shop = 900, 'fixture promo should make shop total 900, got '||shop;
  v := cf.member(u, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Promo',null,null,
      %L::jsonb,'[]'::jsonb,'{"orderType":"pickup","expectedTotalCents":1000}'::jsonb,true,'admin_ui')::text
  $q$, t, jsonb_build_array(jsonb_build_object('product_id', p, 'quantity', 1, 'option_ids', '[]'::jsonb))));
  assert v not like 'ERR:%', v;
  assert (v::jsonb->>'totalCents')::int = 1000, 'desk total '||v;
  o := (v::jsonb->>'orderId')::uuid;
  assert (select total_cents = 1000 and discount_cents = 0 from public.orders where id = o);
  assert (select discount_cents = 0 from public.order_items where order_id = o);
  assert (select count(*) from public.promotion_redemptions where order_id = o) = 0;
  raise notice 'PASS C-05 desk ignores automatic shop promotions (sticker 1000, shop would be 900)';
end $$;

do $$
declare
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  u uuid := 'cf000000-0000-4000-8001-000000000001';
  mystery uuid := 'cf000000-0000-4000-8003-000000000002';
  v text;
begin
  v := cf.member(u, format($q$
    select public.create_counter_order_v1(%L,'counter','cash','Allergen',null,null,
      %L::jsonb,'[]'::jsonb,'{"orderType":"pickup","expectedTotalCents":500}'::jsonb,true,'admin_ui')::text
  $q$, t, jsonb_build_array(jsonb_build_object('product_id', mystery, 'quantity', 1, 'option_ids', '[]'::jsonb))));
  assert v like 'ERR:22023%allergen information missing%', 'undeclared: '||v;
  raise notice 'PASS C-06 undeclared catalog product refused at the desk';
end $$;

-- Kassenlade öffnen (202611111101): owner/staff log an opening (who, when); kitchen and anon are refused, nothing written.
do $$
declare
  t uuid := 'cf000000-0000-4000-8000-000000000001';
  owner_u uuid := 'cf000000-0000-4000-8001-000000000001';
  staff_u uuid := 'cf000000-0000-4000-8001-000000000002';
  kitchen_u uuid := 'cf000000-0000-4000-8001-000000000003';
  f text := 'public.log_cash_drawer_open_v1(uuid,text)';
  v text;
  before_orders bigint := (select count(*) from public.orders);
begin
  assert not has_function_privilege('anon', f, 'execute'), 'anon '||f;
  assert has_function_privilege('authenticated', f, 'execute'), 'authenticated '||f;
  v := cf.member(owner_u, format($q$ select public.log_cash_drawer_open_v1(%L, 'admin_ui')::text $q$, t));
  assert v not like 'ERR:%', v;
  assert (select actor_user_id = owner_u and actor_role = 'owner' and source = 'admin_ui' and target = 'cash_drawer'
            and previous is null and next is null
          from public.tenant_admin_audit_events where id = (v::jsonb->>'id')::uuid), 'owner row '||v;
  v := cf.member(staff_u, format($q$ select public.log_cash_drawer_open_v1(%L, 'admin_ui')::text $q$, t));
  assert v not like 'ERR:%', v;
  v := cf.member(kitchen_u, format($q$ select public.log_cash_drawer_open_v1(%L, 'admin_ui')::text $q$, t));
  assert v like 'ERR:42501%', 'kitchen: '||v;
  v := cf.member(owner_u, format($q$ select public.log_cash_drawer_open_v1(%L, 'ai')::text $q$, t));
  assert v like 'ERR:22023%', 'ai source: '||v;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = t and action = 'cash_drawer.opened') = 2;
  assert (select count(*) from public.orders) = before_orders, 'no order created';
  raise notice 'PASS C-07 cash drawer opening logged for owner/staff, refused for kitchen and ai, no order';
end $$;
