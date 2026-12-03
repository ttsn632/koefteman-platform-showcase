-- Delivery for phone orders (202611281601). Each block raises on failure and prints PASS on success. Fixtures: ./01_fixtures.sql
-- on top of ../epson_server_print/01_fixtures.sql. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- PD-01 the signature and grants are unchanged: authenticated only.
do $$ declare f text := 'public.create_counter_order_v1(uuid,text,public.payment_method,text,text,text,jsonb,jsonb,jsonb,boolean,text)'; begin
 assert not has_function_privilege('anon', f, 'execute'), 'anon';
 assert has_function_privilege('authenticated', f, 'execute'), 'authenticated';
 assert (select count(*) from pg_proc where proname = 'create_counter_order_v1') = 1, 'one create_counter_order_v1';
 raise notice 'PASS PD-01 create_counter_order_v1: same signature, authenticated only';
end $$;

-- PD-02 a phone delivery in the zone: order type delivery with the address, the zone's fee in the total (2 × 10,00 € +
-- 2,50 €), no shop promotion, confirmed with the payment open; audited with the order type.
do $$ declare r jsonb; o public.orders%rowtype; begin
 r := pd.desk(pd.delivery('10115', 2250))::jsonb;
 assert r ->> 'orderType' = 'delivery' and (r ->> 'deliveryFeeCents')::integer = 250 and (r ->> 'totalCents')::integer = 2250, 'answer ' || r::text;
 select * into o from public.orders where id = (r ->> 'orderId')::uuid;
 assert o.order_type = 'delivery' and o.channel = 'phone' and o.status = 'confirmed' and o.payment_status = 'pending', 'order';
 assert o.delivery_address = '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Teststadt","country_code":"DE"}'::jsonb, 'address ' || o.delivery_address::text;
 assert o.delivery_fee_cents = 250 and o.subtotal_cents = 2000 and o.discount_cents = 0 and o.total_cents = 2250, 'amounts';
 assert o.customer_phone = '0170 0000000' and o.customer_name = 'Frau Test', 'customer';
 assert not exists (select 1 from public.promotion_redemptions where order_id = o.id), 'no promotion';
 assert (select next ->> 'orderType' from public.tenant_admin_audit_events where action = 'order.counter_created' and target = o.id::text) = 'delivery', 'audit';
 raise notice 'PASS PD-02 phone delivery: address, zone fee in the total, no shop promotion, confirmed and unpaid, audited';
end $$;

-- PD-03 the shop's quote (quote_cart_v1, same price_cart) gives the desk the same fee and minimum for this cart.
do $$ declare q jsonb; begin
 q := pd.run('authenticated', 'e7000000-0000-4000-8001-000000000002',
   'select public.quote_cart_v1(''e7000000-0000-4000-8000-000000000001'',''{"orderType":"delivery","postalCode":"10115"}''::jsonb,'
   '''[{"product_id":"e7000000-0000-4000-8003-000000000001","quantity":2}]''::jsonb)::text')::jsonb;
 assert (q ->> 'ok')::boolean and (q ->> 'deliveryFeeCents')::integer = 250 and (q -> 'delivery' ->> 'minimumOrderCents')::integer = 1500, 'quote ' || q::text;
 raise notice 'PASS PD-03 the shop quote gives the desk the same delivery fee and minimum';
end $$;

-- PD-04 the shop's refusals: below the minimum, outside the area; nothing is stored.
do $$ declare n integer := (select count(*) from public.orders); r text; begin
 r := pd.desk(pd.delivery('10115'), 1);
 assert r = 'ERR:P0001:Minimum order value for delivery is not reached', 'minimum ' || r;
 r := pd.desk(pd.delivery('99999'));
 assert r = 'ERR:P0001:Delivery address is outside the delivery area', 'outside ' || r;
 assert (select count(*) from public.orders) = n, 'an order was stored';
 raise notice 'PASS PD-04 below the minimum and outside the area refused as in the shop, nothing stored';
end $$;

-- PD-05 delivery switched off for the tenant: refused like the shop; the setting itself is untouched by the RPC.
do $$ declare r text; begin
 update public.tenant_delivery_settings set is_enabled = false where tenant_id = 'e7000000-0000-4000-8000-000000000001';
 r := pd.desk(pd.delivery('10115'));
 assert r = 'ERR:P0001:Delivery is currently unavailable', 'switched off ' || r;
 assert not (select is_enabled from public.tenant_delivery_settings where tenant_id = 'e7000000-0000-4000-8000-000000000001'), 'setting changed';
 -- A pickup phone order is still taken while delivery is off.
 r := pd.desk('{"orderType":"pickup","expectedTotalCents":2000}'::jsonb);
 assert r::jsonb ->> 'orderType' = 'pickup', 'pickup while delivery off ' || r;
 update public.tenant_delivery_settings set is_enabled = true where tenant_id = 'e7000000-0000-4000-8000-000000000001';
 raise notice 'PASS PD-05 delivery off: refused as in the shop, pickup by phone still taken';
end $$;

-- PD-06 what a delivery needs: the phone channel, an address, a phone number and a product of the catalogue.
do $$ declare r text; begin
 r := pd.desk(pd.delivery('10115'), 2, 'counter');
 assert r like 'ERR:22023:Only a phone order can be delivered', 'Theke delivery ' || r;
 r := pd.desk('{"orderType":"delivery","deliveryAddress":{"address_line1":"Teststraße 1","postal_code":"","city":"Teststadt"}}'::jsonb);
 assert r = 'ERR:22023:Delivery address is required', 'no postal code ' || r;
 r := pd.desk('{"orderType":"delivery"}'::jsonb);
 assert r = 'ERR:22023:Delivery address is required', 'no address ' || r;
 r := pd.desk(pd.delivery('10115'), 2, 'phone', '  ');
 assert r = 'ERR:22023:Phone number is required for delivery', 'no phone ' || r;
 r := pd.run('authenticated', 'e7000000-0000-4000-8001-000000000001', format(
   'select public.create_counter_order_v1(''e7000000-0000-4000-8000-000000000001'',''phone'',''cash'',''Frau Test'',''0170'',null,''[]''::jsonb,'
   '''[{"name":"Extra","unitPriceCents":2000,"quantity":1,"taxRate":7}]''::jsonb,%L::jsonb,false,''admin_ui'')::text', pd.delivery('10115')::text));
 assert r = 'ERR:22023:Delivery needs a product of the catalogue', 'free line only ' || r;
 r := pd.desk('{"orderType":"pickup","deliveryAddress":{"address_line1":"x","postal_code":"10115","city":"y"}}'::jsonb);
 assert r = 'ERR:22023:A pickup order has no delivery address', 'pickup with address ' || r;
 r := pd.desk('{"orderType":"boat"}'::jsonb);
 assert r = 'ERR:22023:Invalid order type', 'order type ' || r;
 raise notice 'PASS PD-06 delivery needs the phone channel, an address, a phone number and a catalogue product';
end $$;

-- PD-07 the fee counts for the expected total: a total shown without the fee is refused as price_changed.
do $$ declare r text; begin
 r := pd.desk(pd.delivery('10115', 2000));
 assert r = 'ERR:22023:The order total is higher than shown', 'expected without fee ' || r;
 raise notice 'PASS PD-07 the expected total must include the delivery fee';
end $$;

-- PD-08 pickup by phone and Theke orders are placed exactly as before (pickup, no address, no fee, no promotion).
do $$ declare r jsonb; t jsonb; o public.orders%rowtype; begin
 r := pd.desk('{"orderType":"pickup","expectedTotalCents":2000}'::jsonb)::jsonb;
 select * into o from public.orders where id = (r ->> 'orderId')::uuid;
 assert o.order_type = 'pickup' and o.delivery_address is null and o.delivery_fee_cents = 0 and o.total_cents = 2000, 'phone pickup';
 t := pd.desk('{}'::jsonb, 1, 'counter', null)::jsonb;
 select * into o from public.orders where id = (t ->> 'orderId')::uuid;
 assert o.order_type = 'pickup' and o.channel = 'counter' and o.delivery_address is null and o.total_cents = 1000, 'Theke';
 raise notice 'PASS PD-08 phone pickup and Theke orders unchanged';
end $$;

-- PD-09 kitchen printer assigned: a phone delivery queues its kitchen ticket on arrival, with the Fahrer-Bon in the claimed
-- context; a phone pickup and an online delivery ticket carry no Fahrer-Bon.
do $$ declare d uuid; p uuid; w uuid; j jsonb; seen integer := 0; begin
 perform es.assign('kitchen');
 d := (pd.desk(pd.delivery('10117', 2250))::jsonb ->> 'orderId')::uuid;
 p := (pd.desk('{"orderType":"pickup"}'::jsonb)::jsonb ->> 'orderId')::uuid;
 w := es.order('cash', 'online', 'delivery');
 assert es.jobs(d) = 'kitchen:pending' and es.jobs(p) = 'kitchen:pending' and es.jobs(w) = 'kitchen:pending', 'queued ' || es.jobs(d) || '/' || es.jobs(p) || '/' || es.jobs(w);
 loop
  j := es.svc(format('select public.claim_print_job_v1(%L)::text', (select id from es.printer)))::jsonb;
  exit when j is null;
  if (j ->> 'orderId')::uuid = d then
   assert j -> 'context' -> 'order' -> 'delivery' = jsonb_build_object('customer_name', 'Frau Test', 'customer_phone', '0170 0000000',
     'delivery_address', (select delivery_address from public.orders where id = d), 'total_cents', 2250, 'payment_status', 'pending'),
     'Fahrer-Bon ' || (j -> 'context')::text;
   assert j -> 'context' -> 'order' ->> 'order_type' = 'delivery' and j -> 'context' -> 'order' ->> 'channel' = 'phone', 'order';
   seen := seen + 1;
  elsif (j ->> 'orderId')::uuid in (p, w) then
   assert not (j -> 'context' -> 'order' ? 'delivery'), 'no Fahrer-Bon for ' || (j ->> 'orderId');
   seen := seen + 1;
  end if;
  perform es.svc(format('update public.print_jobs set status = ''printed'', completed_at = now(), leased_until = null where id = %L returning 1', j ->> 'id'));
 end loop;
 assert seen = 3, 'claimed ' || seen;
 perform es.assign('kitchen', false);
 raise notice 'PASS PD-09 the kitchen ticket of a phone delivery carries the Fahrer-Bon; pickup and online tickets unchanged';
end $$;

-- PD-10 the delivery moves like an online delivery: the kitchen marks it ready, the driver lane, cash collected at the door.
do $$ declare o uuid; r text; begin
 o := (pd.desk(pd.delivery('10115', 2250))::jsonb ->> 'orderId')::uuid;
 assert pd.set_status('e7000000-0000-4000-8001-000000000003', o, 'in_preparation') = 'in_preparation', 'kitchen starts';
 assert pd.set_status('e7000000-0000-4000-8001-000000000003', o, 'ready') = 'ready', 'kitchen finishes';
 assert pd.set_status('e7000000-0000-4000-8001-000000000002', o, 'picked_up') = 'picked_up', 'on its way';
 r := es.member('e7000000-0000-4000-8001-000000000002', format('select public.complete_with_cash_v1(%L,''admin_ui'')::text', o));
 assert r is not null and r not like 'ERR:%', 'cash at the door ' || coalesce(r, 'null');
 assert (select status::text || '/' || payment_status::text from public.orders where id = o) = 'delivered/paid', 'delivered and paid';
 raise notice 'PASS PD-10 phone delivery: kitchen, on its way, delivered with cash collected';
end $$;
