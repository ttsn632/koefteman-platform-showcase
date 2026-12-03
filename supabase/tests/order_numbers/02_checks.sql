-- Order numbers: sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- N-01 backfill: every pre-migration order has a number, per tenant ascending in created_at (then id) order,
-- starting above the random offset, steps within the tenant's step range; names and updated_at unchanged.
do $$ declare t record; r record; v_prev bigint; v_max integer; begin
 assert not exists(select 1 from public.orders where order_number is null),'order without number';
 for t in select tenant_id from public.tenant_order_number_counters where tenant_id in
   ('ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-000000000002') loop
  v_prev := null;
  select step_max into v_max from public.tenant_order_number_counters where tenant_id=t.tenant_id;
  for r in select o.order_number from public.orders o where o.tenant_id=t.tenant_id order by o.created_at, o.id loop
   if v_prev is null then
    assert r.order_number between 10001 and 89999 + v_max,'first number out of range '||r.order_number;
   else
    assert r.order_number - v_prev between 1 and v_max,'step '||(r.order_number - v_prev)||' outside 1..'||v_max;
   end if;
   v_prev := r.order_number;
  end loop;
  assert (select last_number from public.tenant_order_number_counters where tenant_id=t.tenant_id)=v_prev,'counter is not the last number';
 end loop;
 assert (select string_agg(customer_name,',' order by order_number) from public.orders where tenant_id='ab000000-0000-4000-8000-000000000001')
   ='Alt 1,Alt 2,Alt 3,Alt 4,Alt 5','tenant A order';
 -- Same created_at: the smaller id comes first.
 assert (select string_agg(customer_name,',' order by order_number) from public.orders where tenant_id='ab000000-0000-4000-8000-000000000002')
   ='Alt B2,Alt B1,Alt B3','tenant B order';
 assert not exists(select 1 from order_numbers_test.before_migration b join public.orders o using(id)
   where o.friendly_name is distinct from b.friendly_name or o.updated_at is distinct from b.updated_at),'name or updated_at changed';
 assert (select count(*) from public.orders where friendly_name='Sonnenschein 0001')=1,'v1 name kept';
 assert (select last_number between 10000 and 89999 and step_max between 4 and 16 from public.tenant_order_number_counters
   where tenant_id='ab000000-0000-4000-8000-000000000004'),'tenant without orders has no fresh counter';
 assert not exists(select 1 from public.tenant_order_number_counters where step_max not between 4 and 16),'step_max out of range';
 raise notice 'PASS N-01 backfill in created_at order per tenant, random offset and steps, names and updated_at kept';
end $$;

-- N-02 catalog: friendly-name generation is gone, the number is required and unique per tenant, and the
-- counter table is closed to the API roles.
do $$ declare t text; begin
 assert not exists(select 1 from pg_trigger where tgrelid='public.orders'::regclass and tgname in ('orders_set_friendly_name','orders_assign_friendly_name')),'friendly-name trigger left';
 assert not exists(select 1 from pg_proc where pronamespace='public'::regnamespace
   and proname in ('order_friendly_name','set_order_friendly_name','assign_order_friendly_name')),'friendly-name function left';
 assert to_regclass('public.orders_tenant_friendly_name_uidx') is null,'friendly-name unique index left';
 assert (select not attnotnull from pg_attribute where attrelid='public.orders'::regclass and attname='friendly_name'),'friendly_name still required';
 assert (select attnotnull from pg_attribute where attrelid='public.orders'::regclass and attname='order_number'),'order_number nullable';
 assert (select indisunique and pg_get_indexdef(indexrelid) like '%(tenant_id, order_number)' from pg_index
   where indexrelid='public.orders_tenant_order_number_uidx'::regclass),'no unique (tenant_id, order_number)';
 assert (select relrowsecurity from pg_class where oid='public.tenant_order_number_counters'::regclass),'counter table without RLS';
 foreach t in array array['anon','authenticated'] loop
  assert not has_table_privilege(t,'public.tenant_order_number_counters','select,insert,update,delete'),t||' may touch counters';
  assert not has_function_privilege(t,'public.assign_order_number()','execute'),t||' may execute assign_order_number';
 end loop;
 raise notice 'PASS N-02 no friendly-name generation; order_number required and unique per tenant; counters closed';
end $$;

-- N-03 the public order RPC returns the number of a cash order (placed by a signed-in shop customer, guests may
-- not pay cash), friendly_name stays empty.
do $$ declare v jsonb; o public.orders%rowtype; v_before bigint; begin
 select max(order_number) into v_before from public.orders where tenant_id='ab000000-0000-4000-8000-000000000001';
 perform set_config('request.jwt.claim.sub','ab000000-0000-4000-8000-0000000000d1',false),
         set_config('request.jwt.claims','{"sub":"ab000000-0000-4000-8000-0000000000d1","role":"authenticated"}',false);
 v := order_numbers_test.place('cash');
 perform set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false);
 select * into o from public.orders where id=(v->>'orderId')::uuid;
 assert v->>'orderNumber'=o.order_number::text,'RPC number '||v::text;
 assert o.order_number>v_before,'not above the backfill';
 assert o.friendly_name is null,'friendly name generated';
 raise notice 'PASS N-03 the order RPC returns the number of a cash order';
end $$;

-- N-12 an online order shows its number to the guest only once it is paid or accepted: not from the order RPC,
-- not in the confirmation and not in the customer e-mail payload before. Staff fields keep the number.
do $$ declare m public.payment_method; v jsonb; c jsonb; p jsonb; o public.orders%rowtype; v_token uuid; v_outbox uuid; begin
 foreach m in array array['stripe','paypal']::public.payment_method[] loop
  v := order_numbers_test.place(m);
  select * into o from public.orders where id=(v->>'orderId')::uuid;
  assert o.order_number is not null and v ? 'orderNumber' and v->>'orderNumber' is null,m||' RPC '||v::text;
  c := public.get_public_order_confirmation_v1(o.id,o.tenant_id,v->>'checkoutToken');
  assert c is not null and c->>'orderNumber' is null and not c ? 'orderName' and (c->>'paymentOpen')::boolean,m||' unpaid confirmation '||c::text;
  v_token := gen_random_uuid();
  insert into public.order_notification_outbox(tenant_id,order_id,event,dispatch_token) values(o.tenant_id,o.id,'order_confirmed',v_token)
  returning id into v_outbox;
  p := public.get_order_notification_payload_v1(v_outbox,v_token);
  assert p->'order'->>'orderNumber'=o.order_number::text and p->'order'->>'customerOrderNumber' is null,m||' unpaid payload '||(p->'order')::text;
  update public.orders set payment_status='paid' where id=o.id;
  c := public.get_public_order_confirmation_v1(o.id,o.tenant_id,v->>'checkoutToken');
  assert c->>'orderNumber'=o.order_number::text and not (c->>'paymentOpen')::boolean,m||' paid confirmation '||c::text;
  p := public.get_order_notification_payload_v1(v_outbox,v_token);
  assert p->'order'->>'customerOrderNumber'=o.order_number::text,m||' paid payload '||(p->'order')::text;
 end loop;
 -- An online order accepted while unpaid, as staff could before 202611111001 (such rows are still in the database).
 v := order_numbers_test.place('stripe');
 alter table public.orders disable trigger orders_unpaid_online_status_guard;
 update public.orders set status='confirmed' where id=(v->>'orderId')::uuid;
 alter table public.orders enable trigger orders_unpaid_online_status_guard;
 c := public.get_public_order_confirmation_v1((v->>'orderId')::uuid,'ab000000-0000-4000-8000-000000000001',v->>'checkoutToken');
 assert c->>'paymentStatus'='pending' and c->>'orderNumber' ~ '^[0-9]+$','accepted unpaid confirmation '||c::text;
 v := order_numbers_test.place('stripe');
 update public.orders set status='cancelled', payment_status='failed' where id=(v->>'orderId')::uuid;
 c := public.get_public_order_confirmation_v1((v->>'orderId')::uuid,'ab000000-0000-4000-8000-000000000001',v->>'checkoutToken');
 assert c->>'orderNumber' is null and not (c->>'paymentOpen')::boolean,'failed online order shows its number '||c::text;
 raise notice 'PASS N-12 online orders: no number for the guest until paid or accepted; staff payload keeps it';
end $$;

-- N-16 an abandoned checkout is not open: guest token expired and no live attempt. A PayPal approval stays open
-- for 3 hours, a running capture until it resolves.
do $$ declare v jsonb; c jsonb; v_id uuid; t uuid := 'ab000000-0000-4000-8000-000000000001'; begin
 v := order_numbers_test.place('paypal'); v_id := (v->>'orderId')::uuid;
 update public.checkout_capabilities set expires_at=now()-interval '1 minute' where order_id=v_id;
 c := public.get_public_order_confirmation_v1(v_id,t,v->>'checkoutToken');
 assert c->>'paymentStatus'='pending' and not (c->>'paymentOpen')::boolean,'abandoned without attempt '||c::text;
 insert into public.checkout_attempts(order_id,tenant_id,provider,status,amount_cents,currency,provider_account,provider_reference)
 values(v_id,t,'paypal','ready',1000,'EUR','acct_nummern','PAYPAL-NUMMERN-1');
 c := public.get_public_order_confirmation_v1(v_id,t,v->>'checkoutToken');
 assert (c->>'paymentOpen')::boolean,'fresh approval '||c::text;
 update public.checkout_attempts set created_at=now()-interval '4 hours' where order_id=v_id;
 c := public.get_public_order_confirmation_v1(v_id,t,v->>'checkoutToken');
 assert c->>'paymentStatus'='pending' and c->>'orderNumber' is null and not (c->>'paymentOpen')::boolean,'expired approval '||c::text;
 update public.checkout_attempts set capture_started_at=now() where order_id=v_id;
 c := public.get_public_order_confirmation_v1(v_id,t,v->>'checkoutToken');
 assert (c->>'paymentOpen')::boolean,'running capture '||c::text;
 raise notice 'PASS N-16 abandoned or expired checkouts are not open; a fresh approval or running capture is';
end $$;

-- N-13 a signed-in customer: the order list shows "number follows" for an unpaid online order, and the orders
-- table does not hand the number out around it.
insert into auth.users(id,email) values ('ab000000-0000-4000-8000-0000000000c1','nummern-kunde@example.invalid');
insert into public.customers(id,tenant_id,auth_user_id,name,email,phone) values
 ('ab000000-0000-4000-8000-0000000000c2','ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000c1',
  'Nummern Kunde','nummern-kunde@example.invalid','+49 30 1');
insert into public.orders(id,tenant_id,customer_id,customer_name,payment_method,created_at) values
 ('ab000000-0000-4000-8000-0000000000c3','ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000c2','Nummern Kunde','cash',now()-interval '1 minute'),
 ('ab000000-0000-4000-8000-0000000000c4','ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000c2','Nummern Kunde','stripe',now());
insert into public.checkout_attempts(order_id,tenant_id,provider,status,amount_cents,currency,provider_account)
values('ab000000-0000-4000-8000-0000000000c4','ab000000-0000-4000-8000-000000000001','stripe','reserved',1000,'EUR','acct_nummern');
insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents)
values('ab000000-0000-4000-8000-000000000001','ab000000-0000-4000-8000-0000000000c4','ab000000-0000-4000-8000-0000000000f1','Nummern Köfte',1000,1,1000);
set role authenticated;
select set_config('request.jwt.claim.sub','ab000000-0000-4000-8000-0000000000c1',false),
       set_config('request.jwt.claims','{"sub":"ab000000-0000-4000-8000-0000000000c1","role":"authenticated"}',false);
do $$ declare v jsonb; begin
 v := public.list_customer_orders_v1('ab000000-0000-4000-8000-000000000001');
 assert jsonb_array_length(v)=2,'list '||v::text;
 assert v->0->>'id'='ab000000-0000-4000-8000-0000000000c4' and v->0->>'order_number' is null and (v->0->>'payment_open')::boolean
   and v->0->'order_items'->0->>'product_name'='Nummern Köfte','unpaid online order '||(v->0)::text;
 assert v->1->>'id'='ab000000-0000-4000-8000-0000000000c3' and v->1->>'order_number' ~ '^[0-9]+$','cash order '||(v->1)::text;
 assert (select count(*) from public.orders where id='ab000000-0000-4000-8000-0000000000c4')=0,'table shows the unpaid online order';
 assert (select count(*) from public.orders where id='ab000000-0000-4000-8000-0000000000c3')=1,'table hides the cash order';
 assert not (v->1->>'payment_open')::boolean,'cash order open';
 assert jsonb_array_length(public.list_customer_orders_v1('ab000000-0000-4000-8000-000000000003'))=0,'other tenant';
 raise notice 'PASS N-13 customer list: unpaid online order without number, the table hides it';
end $$;
reset role;
update public.orders set payment_status='paid' where id='ab000000-0000-4000-8000-0000000000c4';
set role authenticated;
do $$ declare v jsonb; v_number text; begin
 v := public.list_customer_orders_v1('ab000000-0000-4000-8000-000000000001');
 select order_number::text into v_number from public.orders where id='ab000000-0000-4000-8000-0000000000c4';
 assert v_number is not null and v->0->>'order_number'=v_number and not (v->0->>'payment_open')::boolean,'paid order '||(v->0)::text;
 raise notice 'PASS N-14 once paid, the customer sees the number in the list and the table';
end $$;
reset role;
set role anon;
do $$ begin
 begin
  perform public.list_customer_orders_v1('ab000000-0000-4000-8000-000000000001');
  raise exception 'anon listed customer orders';
 exception when insufficient_privilege then null;
 end;
 raise notice 'PASS N-15 anon cannot call the customer order list';
end $$;
reset role;

-- N-04 the database assigns the number: a client value is ignored and nobody can change it later.
do $$ declare v_id uuid; v_number bigint; begin
 insert into public.orders(tenant_id,customer_name,payment_method,order_number)
 values('ab000000-0000-4000-8000-000000000001','Selbst gewählt','cash',1) returning id,order_number into v_id,v_number;
 assert v_number>10000,'client number accepted';
 begin
  update public.orders set order_number=order_number+1 where id=v_id;
  raise exception 'postgres changed an order number';
 exception when insufficient_privilege then null;
 end;
 raise notice 'PASS N-04 client-supplied numbers are ignored; postgres cannot change a number';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','ab000000-0000-4000-8000-0000000000a2',false),
       set_config('request.jwt.claims','{"sub":"ab000000-0000-4000-8000-0000000000a2","role":"authenticated"}',false);
do $$ declare v_id uuid; v_number bigint; begin
 insert into public.orders(tenant_id,customer_name,payment_method,order_number)
 values('ab000000-0000-4000-8000-000000000001','Theke','cash',5) returning id,order_number into v_id,v_number;
 assert v_number>10000,'staff chose the number';
 begin
  update public.orders set order_number=5 where id=v_id;
  raise exception 'staff changed an order number';
 exception when insufficient_privilege then null;
 end;
 assert (select order_number from public.orders where id=v_id)=v_number,'number changed';
 begin
  perform 1 from public.tenant_order_number_counters;
  raise exception 'staff read the counter';
 exception when insufficient_privilege then null;
 end;
 raise notice 'PASS N-05 staff desk orders get a number, staff cannot change it or read the counter';
end $$;
reset role;

-- N-06 the old collision: two orders whose ids share the first 8 hex digits (same v2 name) both insert.
do $$ begin
 insert into public.orders(id,tenant_id,customer_name,payment_method) values
  ('cafe0001-0000-4000-8000-000000000001','ab000000-0000-4000-8000-000000000001','Gleich 1','cash'),
  ('cafe0001-0000-4000-8000-000000000002','ab000000-0000-4000-8000-000000000001','Gleich 2','cash');
 assert (select count(distinct order_number) from public.orders where id::text like 'cafe0001-%')=2,'collision';
 raise notice 'PASS N-06 orders that collided under the friendly-name scheme both insert with distinct numbers';
end $$;

-- N-07 2000 orders in a row: all insert, strictly ascending in insert order, steps within 1..step_max, and the
-- span is not the count (consecutive numbers would reveal volume).
do $$ declare v_prev bigint; v_number bigint; v_first bigint; v_max integer; v_steps integer[] := '{}'; begin
 select step_max into v_max from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000001';
 select last_number into v_prev from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000001';
 for i in 1..2000 loop
  v_number := order_numbers_test.insert_order('ab000000-0000-4000-8000-000000000001','Serie');
  if i=1 then v_first := v_number; end if;
  assert v_number - v_prev between 1 and v_max,'step '||(v_number - v_prev);
  v_steps := v_steps || (v_number - v_prev)::integer;
  v_prev := v_number;
 end loop;
 assert (select count(distinct s) from unnest(v_steps) s)>1,'constant step';
 assert v_prev - v_first > 2000,'span '||(v_prev - v_first)||' reveals the count';
 assert (select count(*) from public.orders where tenant_id='ab000000-0000-4000-8000-000000000001')
   =(select count(distinct order_number) from public.orders where tenant_id='ab000000-0000-4000-8000-000000000001'),'duplicate number';
 raise notice 'PASS N-07 2000 orders: ascending, unique, random steps 1..%, span % for 2000 orders',v_max,v_prev - v_first;
end $$;

-- N-08 tenants are independent; a tenant created after the migration gets its counter with its first order.
do $$ declare v_b bigint; v_c bigint; begin
 select last_number into v_b from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000002';
 assert not exists(select 1 from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000003'),'C counter exists early';
 v_c := order_numbers_test.insert_order('ab000000-0000-4000-8000-000000000003');
 assert v_c between 10001 and 90015,'C first number '||v_c;
 assert (select last_number from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000003')=v_c,'C counter';
 assert (select last_number from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000002')=v_b,'B moved';
 raise notice 'PASS N-08 per-tenant counters; a new tenant starts at its own random offset (%)',v_c;
end $$;

-- N-09 a rolled-back order leaves the counter as it was, so no committed order ever shares a number.
do $$ declare v_before bigint; begin
 select last_number into v_before from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000001';
 begin
  perform order_numbers_test.insert_order('ab000000-0000-4000-8000-000000000001','Abgebrochen');
  raise exception 'roll back';
 exception when raise_exception then null;
 end;
 assert (select last_number from public.tenant_order_number_counters where tenant_id='ab000000-0000-4000-8000-000000000001')=v_before,'counter moved';
 assert not exists(select 1 from public.orders where customer_name='Abgebrochen'),'order kept';
 raise notice 'PASS N-09 a rolled-back order does not move the counter';
end $$;

-- N-10 notifications: the log and the e-mail payload carry the order number; default texts say "Nr.".
do $$ declare v_outbox uuid; v_token uuid := gen_random_uuid(); v jsonb; v_number text; begin
 select n.id, o.order_number::text into v_outbox, v_number from public.order_notification_outbox n
   join public.orders o on o.id=n.order_id where n.tenant_id='ab000000-0000-4000-8000-000000000001' limit 1;
 assert v_outbox is not null,'no outbox row';
 update public.order_notification_outbox set dispatch_token=v_token where id=v_outbox;
 v := public.get_order_notification_payload_v1(v_outbox,v_token);
 assert v->'order'->>'orderNumber'=v_number,'payload '||(v->'order')::text;
 assert not (v->'order') ? 'orderName','payload still has orderName';
 assert not exists(select 1 from public.notification_template_defaults where subject ~ '#\{\{(order_number|bestellnummer)\}\}' or body ~ '#\{\{(order_number|bestellnummer)\}\}'),'"#" left in defaults';
 assert (select subject from public.notification_template_defaults where template_key='order_placed')
   ='Deine Bestellung ist eingegangen – Nr. {{bestellnummer}}','order_placed subject';
 raise notice 'PASS N-10 notification payload has the order number; default texts use "Nr. {{bestellnummer}}"';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','ab000000-0000-4000-8000-0000000000a1',false),
       set_config('request.jwt.claims','{"sub":"ab000000-0000-4000-8000-0000000000a1","role":"authenticated"}',false);
do $$ declare v jsonb; begin
 v := public.list_order_notifications_v1('ab000000-0000-4000-8000-000000000001','all',200);
 assert jsonb_array_length(v)>0,'empty log';
 assert not exists(select 1 from jsonb_array_elements(v) e where e->>'orderNumber' is null or e->>'orderNumber' !~ '^[0-9]+$'),'log number '||v::text;
 raise notice 'PASS N-11 the notification log shows order numbers';
end $$;
reset role;
