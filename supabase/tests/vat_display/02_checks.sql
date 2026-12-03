-- VAT display SQL checks. Each block raises on failure and prints PASS on success. The shared cases arrive as the
-- psql variable "cases" (cases.json).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- V-01 grants: the calculation and the order helper are internal; the admin RPC needs a session.
do $$ begin
 assert not has_function_privilege('anon','public.vat_breakdown(jsonb,integer)','execute'),'anon may run vat_breakdown';
 assert not has_function_privilege('authenticated','public.vat_breakdown(jsonb,integer)','execute'),'authenticated may run vat_breakdown';
 assert not has_function_privilege('anon','public.order_vat_breakdown(uuid)','execute'),'anon may run order_vat_breakdown';
 assert not has_function_privilege('authenticated','public.order_vat_breakdown(uuid)','execute'),'authenticated may run order_vat_breakdown';
 assert not has_function_privilege('authenticated','public.guard_order_item_tax_rate()','execute'),'the guard is callable';
 assert not has_function_privilege('anon','public.get_order_vat_breakdown_v1(uuid,uuid)','execute'),'anon may read an order breakdown';
 assert has_function_privilege('authenticated','public.get_order_vat_breakdown_v1(uuid,uuid)','execute'),'members cannot read the breakdown';
 assert has_function_privilege('anon','public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the shop lost the order RPC';
 assert not has_function_privilege('anon','public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)','execute'),
  'the inner order RPC is open again';
 raise notice 'PASS V-01 calculation internal, admin RPC for members, order RPC grants unchanged';
end $$;

-- V-02 the shared cases: the same results as the cart preview (packages/orders/src/vat.ts).
\o /dev/null
select set_config('vt.cases', :'cases', false);
\o
do $$ declare c jsonb; v_got jsonb; n integer := 0; begin
 for c in select value from jsonb_array_elements(current_setting('vt.cases')::jsonb) loop
  v_got := public.vat_breakdown(c -> 'parts', (c ->> 'deliveryFeeCents')::integer);
  assert v_got is not distinct from nullif(c -> 'expected', 'null'::jsonb), format('%s: got %s, expected %s', c ->> 'name', v_got, c -> 'expected');
  -- Rates come out as plain JSON numbers (7, 5.5), exactly as the shop prints them.
  assert coalesce(v_got::text, 'null') = (c -> 'expected')::text, format('%s: text %s', c ->> 'name', v_got);
  n := n + 1;
 end loop;
 assert n >= 20, 'too few cases: ' || n;
 raise notice 'PASS V-02 % shared cases match the cart preview', n;
end $$;

-- V-03 a guest's online delivery order: every line stores its product's rate, every option the rate it is charged at, and
-- the answer carries the server total and breakdown. Köfte 2 × (7.50 € at 7 % + Cheddar 1.00 € at 19 % + Extra
-- scharf 0.50 € at 7 %), Cola 2.50 € at 19 %, delivery fee 2.50 €: 7 % 16.00 € and 19 % 4.50 € of goods; the fee
-- splits 1.95 € / 0.55 € (the left cent to the larger remainder, 19 %).
set role anon;
select vt.as_anon();
insert into vt.ids select 'delivery', (r ->> 'orderId')::uuid, r::text from (select vt.order('stripe','delivery') r) x;
reset role;
do $$ declare r jsonb := (select token::jsonb from vt.ids where name = 'delivery'); v_id uuid := (r ->> 'orderId')::uuid; i record; begin
 assert (r ->> 'totalCents')::int = 2300, 'total ' || r;
 assert r -> 'vatBreakdown' = '{"rates":[{"rate":7,"grossCents":1795,"netCents":1678,"vatCents":117},{"rate":19,"grossCents":505,"netCents":424,"vatCents":81}],"grossCents":2300,"netCents":2102,"vatCents":198}'::jsonb,
  'breakdown ' || (r -> 'vatBreakdown');
 select * into i from public.order_items where order_id = v_id and product_name = 'Köfte im Brot';
 assert i.tax_rate = 7, 'Köfte rate ' || i.tax_rate;
 assert (select jsonb_agg(jsonb_build_array(o ->> 'name', (o ->> 'price_delta_cents')::int, (o ->> 'tax_rate')::numeric) order by o ->> 'name') from jsonb_array_elements(i.options) o)
  = '[["Cheddar",100,19],["Extra scharf",50,7]]'::jsonb, 'option rates ' || i.options;
 assert (select tax_rate from public.order_items where order_id = v_id and product_name = 'Cola') = 19, 'Cola rate';
 assert public.order_vat_breakdown(v_id) = r -> 'vatBreakdown', 'the order breakdown differs from the answer';
 raise notice 'PASS V-03 order lines and options store their rates; the answer carries total and breakdown';
end $$;

-- V-04 the payment return page of the online order shows the same breakdown and the delivery fee.
set role anon;
select vt.as_anon();
do $$ declare v jsonb; begin
 select public.get_public_order_confirmation_v1(id, 'a1800000-0000-4000-8000-00000000000a', token::jsonb ->> 'checkoutToken') into v from vt.ids where name = 'delivery';
 assert (v ->> 'deliveryFeeCents')::int = 250 and (v ->> 'totalCents')::int = 2300, 'confirmation ' || v;
 assert v -> 'vatBreakdown' = (select token::jsonb -> 'vatBreakdown' from vt.ids where name = 'delivery'), 'confirmation breakdown ' || (v -> 'vatBreakdown');
 raise notice 'PASS V-04 the payment return page gets the breakdown and the delivery fee';
end $$;
reset role;
-- A signed-in shop customer's cash pickup of the same items, for the e-mail below (guests may not pay cash, 202611091001).
set role authenticated;
select vt.as_user('a1800000-0000-4000-8000-000000000121');
insert into vt.ids select 'pickup', (r ->> 'orderId')::uuid, r::text from (select vt.order('cash','pickup') r) x;
select vt.as_anon();
reset role;

-- V-05 the confirmation e-mail payload carries the breakdown and the delivery fee (0 for a pickup); {{order_vat}} is
-- a valid placeholder and the platform's confirmation texts list it under the total (as {{mwst}} under {{summe}}, the
-- German names of the v2 editor since 202611012301).
do $$ declare n record; v jsonb; begin
 select * into n from public.order_notification_outbox where order_id = (select id from vt.ids where name = 'pickup') and event = 'order_placed';
 assert found, 'no order_placed notification';
 v := public.get_order_notification_payload_v1(n.id, n.dispatch_token);
 assert (v -> 'order' ->> 'deliveryFeeCents')::int = 0 and (v -> 'order' ->> 'totalCents')::int = 2050, 'payload ' || v;
 assert v -> 'order' -> 'vatBreakdown' = '{"rates":[{"rate":7,"grossCents":1600,"netCents":1495,"vatCents":105},{"rate":19,"grossCents":450,"netCents":378,"vatCents":72}],"grossCents":2050,"netCents":1873,"vatCents":177}'::jsonb,
  'payload breakdown ' || (v -> 'order' -> 'vatBreakdown');
 assert v -> 'template' ->> 'body' like E'%Gesamt: {{summe}}\n{{mwst}}\n%', 'default text ' || (v -> 'template' ->> 'body');
 assert (select count(*) from public.notification_template_defaults where body like '%{{mwst}}%') = 2, 'mwst in other defaults';
 assert (select bool_and(body like '%{{mwst}}%') from public.notification_template_defaults where template_key in ('order_placed','order_paid')),
  'a confirmation default lacks mwst';
 assert public.notification_placeholders_valid('Gesamt {{order_total}} {{ order_vat }}'), 'order_vat is rejected';
 assert not public.notification_placeholders_valid('{{order_tax}}'), 'unknown placeholders pass';
 raise notice 'PASS V-05 e-mail payload with breakdown and fee; {{order_vat}} in the confirmation texts';
end $$;

-- V-06 admin: owners read the breakdown of their orders; the kitchen never sees prices; a driver reads delivery
-- orders only; another tenant reads nothing.
set role authenticated;
do $$ declare v_delivery uuid := (select id from vt.ids where name = 'delivery'); v_pickup uuid := (select id from vt.ids where name = 'pickup'); v jsonb; begin
 perform vt.as_user('a1800000-0000-4000-8000-000000000101');
 v := public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000a', v_delivery);
 assert (v ->> 'vatCents')::int = 198 and jsonb_array_length(v -> 'rates') = 2, 'owner ' || coalesce(v::text, 'null');
 perform vt.as_user('a1800000-0000-4000-8000-000000000103');
 begin perform public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000a', v_delivery); raise exception 'kitchen read prices';
 exception when insufficient_privilege then null; end;
 perform vt.as_user('a1800000-0000-4000-8000-000000000104');
 assert (public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000a', v_delivery) ->> 'vatCents')::int = 198, 'driver delivery';
 assert public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000a', v_pickup) is null, 'driver read a pickup order';
 perform vt.as_user('a1800000-0000-4000-8000-000000000111');
 begin perform public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000a', v_delivery); raise exception 'tenant B read A';
 exception when insufficient_privilege then null; end;
 assert public.get_order_vat_breakdown_v1('a1800000-0000-4000-8000-00000000000b', v_delivery) is null, 'tenant B read A through its own id';
 raise notice 'PASS V-06 admin breakdown for owners and drivers (delivery only); kitchen and other tenants refused';
end $$;

-- V-07 the rate is fixed with the line: an owner cannot change it, and a line an owner adds takes the product's
-- current rate whatever the request says.
do $$ declare v_delivery uuid := (select id from vt.ids where name = 'delivery'); v_rate numeric; begin
 perform vt.as_user('a1800000-0000-4000-8000-000000000101');
 begin
  update public.order_items set tax_rate = 19 where order_id = v_delivery and product_name = 'Köfte im Brot';
  raise exception 'the owner changed a line rate';
 exception when insufficient_privilege then null; end;
 insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents,tax_rate)
 values ('a1800000-0000-4000-8000-00000000000a', v_delivery, 'a1800000-0000-4000-8001-000000000001', 'Nachtrag', 750, 1, 750, 50)
 returning tax_rate into v_rate;
 assert v_rate = 7, 'owner line rate ' || v_rate;
 raise notice 'PASS V-07 line rates are fixed; an owner''s added line takes the product rate';
end $$;
reset role;

-- V-08 no breakdown instead of a wrong one: a line without a recorded rate (placed before it was recorded), or lines
-- that do not add up to the order total (the owner's added line above). A free loyalty reward (0 € product, paid
-- option) counts only the option.
do $$ declare v_order uuid; begin
 assert public.order_vat_breakdown((select id from vt.ids where name = 'delivery')) is null, 'lines beyond the total gave a breakdown';
 insert into public.orders(tenant_id,customer_name,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents)
 values ('a1800000-0000-4000-8000-00000000000a','Alt','pickup','new','cash','pending',750,0,0,750) returning id into v_order;
 insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents)
 values ('a1800000-0000-4000-8000-00000000000a', v_order, 'a1800000-0000-4000-8001-000000000001', 'Köfte im Brot', 750, 1, 750);
 assert (select tax_rate from public.order_items where order_id = v_order) is null, 'a line without a rate got one';
 assert public.order_vat_breakdown(v_order) is null, 'a line without a rate gave a breakdown';
 insert into public.orders(tenant_id,customer_name,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents)
 values ('a1800000-0000-4000-8000-00000000000a','Prämie','pickup','new','cash','pending',350,0,0,350) returning id into v_order;
 insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate) values
  ('a1800000-0000-4000-8000-00000000000a', v_order, 'a1800000-0000-4000-8001-000000000001', 'Köfte im Brot', 100, 1,
   '[{"name":"Cheddar","price_delta_cents":100,"tax_rate":19}]', 100, 7),
  ('a1800000-0000-4000-8000-00000000000a', v_order, 'a1800000-0000-4000-8001-000000000002', 'Cola', 250, 1, '[]', 250, 19);
 assert public.order_vat_breakdown(v_order) = '{"rates":[{"rate":19,"grossCents":350,"netCents":294,"vatCents":56}],"grossCents":350,"netCents":294,"vatCents":56}'::jsonb,
  'reward order ' || public.order_vat_breakdown(v_order);
 raise notice 'PASS V-08 unknown rates and totals that do not add up give no breakdown; a free reward counts its paid option only';
end $$;

-- V-09 no product rate was changed: the catalog keeps the rates it was given.
do $$ begin
 assert (select array_agg(tax_rate order by name) from public.products where tenant_id = 'a1800000-0000-4000-8000-00000000000a') = array[19,19,7]::numeric[],
  'product rates changed';
 raise notice 'PASS V-09 product rates unchanged';
end $$;
