-- Phone orders go to the kitchen while unpaid (202611132101); every other unpaid channel is unchanged. Each block raises
-- on failure and prints PASS on success. Fixtures of ../epson_server_print: tenant ...8000-01, owner ...8001-01, staff
-- -02, kitchen -03; es.order() writes a new online order with payment pending, es.jobs() lists its print jobs.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A Theke order as the Theke screen places it (create_counter_order_v1 as the owner, one free line so no catalogue is
-- needed), payment open.
create function es.desk(p_channel text, p_method text default 'cash', p_notes text default null) returns uuid language sql as $$
  select (es.member('e7000000-0000-4000-8001-000000000001', format(
    'select public.create_counter_order_v1(''e7000000-0000-4000-8000-000000000001'',%L,%L::public.payment_method,''Telefon'',null,%L,'
    '''[]''::jsonb,''[{"name":"Köfte Teller","unitPriceCents":1290,"quantity":1,"taxRate":7}]''::jsonb,''{}''::jsonb,false,''admin_ui'')::text',
    p_channel, p_method, p_notes))::jsonb ->> 'orderId')::uuid $$;
create function es.set_status(p_user uuid, p_order uuid, p_status text) returns text language sql as $$
  select es.member(p_user, format('update public.orders set status=%L where id=%L returning status::text', p_status, p_order)) $$;
create function es.set_paid(p_user uuid, p_order uuid) returns text language sql as $$
  select es.member(p_user, format('update public.orders set payment_status=''paid'' where id=%L returning payment_status::text', p_order)) $$;
create function es.accept(p_user uuid, p_order uuid) returns text language sql as $$
  select es.member(p_user, format('select public.accept_order_v1(''e7000000-0000-4000-8000-000000000001'',%L,''admin_ui'')->>''status''', p_order)) $$;

-- P-01 the trigger function stays closed to every API role.
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  assert not has_function_privilege(r,'public.queue_order_server_print()','execute'),r||' may execute queue_order_server_print';
 end loop;
 assert exists(select 1 from pg_trigger where tgname='orders_queue_server_print' and tgrelid='public.orders'::regclass),'trigger';
 raise notice 'PASS P-01 queue_order_server_print is a trigger only, closed to API roles';
end $$;

-- P-02 no kitchen printer assigned: a phone order is placed as before (confirmed, payment open) and no job is queued.
do $$ declare o uuid; begin
 o := es.desk('phone');
 assert o is not null,'phone order not placed';
 assert (select status::text||'/'||payment_status::text||'/'||channel::text from public.orders where id=o)='confirmed/pending/phone','placed as';
 assert es.jobs(o)='','print job without a printer '||es.jobs(o);
 raise notice 'PASS P-02 without a kitchen printer: phone order placed confirmed and unpaid, nothing queued';
end $$;

-- P-03 kitchen printer assigned: an unpaid phone order (cash or card) gets its kitchen ticket on arrival, once; the note
-- with the pickup time is on the order. A Theke order gets none.
do $$ declare c uuid; k uuid; t uuid; begin
 perform es.assign('kitchen');
 c := es.desk('phone','cash','Abholung 18:30'); k := es.desk('phone','card');
 t := es.desk('counter');
 assert es.jobs(c)='kitchen:pending','phone cash '||es.jobs(c);
 assert es.jobs(k)='kitchen:pending','phone card '||es.jobs(k);
 assert es.jobs(t)='','Theke order '||es.jobs(t);
 assert (select notes from public.orders where id=c)='Abholung 18:30','note';
 assert (select count(*) from public.tenant_admin_audit_events where action='print_job.enqueued' and next->>'orderId'=c::text
   and next->>'trigger'='phone_order_received' and next->>'requestedBy'='server')=1,'audit';
 insert into es.ids values ('phone_cash', c), ('phone_card', k), ('counter', t);
 raise notice 'PASS P-03 kitchen ticket on arrival for an unpaid phone order (cash and card), none for a Theke order';
end $$;

-- P-04 the kitchen works the unpaid phone order like any order; paying at pickup queues no second kitchen ticket.
do $$ declare o uuid := es.id('phone_cash'); begin
 assert es.set_status('e7000000-0000-4000-8001-000000000003',o,'in_preparation')='in_preparation','kitchen starts';
 assert es.set_status('e7000000-0000-4000-8001-000000000003',o,'ready')='ready','kitchen finishes';
 assert (select payment_status from public.orders where id=o)='pending','still unpaid';
 assert es.set_paid('e7000000-0000-4000-8001-000000000002',o)='paid','paid at pickup';
 assert es.set_status('e7000000-0000-4000-8001-000000000002',o,'picked_up')='picked_up','handed over';
 assert es.jobs(o)='kitchen:pending','one kitchen ticket '||es.jobs(o);
 raise notice 'PASS P-04 kitchen moves the unpaid phone order; paid at pickup, one kitchen ticket';
end $$;

-- P-05 a second automatic request (a tablet) gets the server's job back, never a second ticket.
do $$ declare o uuid := es.id('phone_card'); r text; begin
 r := es.member('e7000000-0000-4000-8001-000000000002', format(
   'select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''kitchen'')->>''status''', o));
 assert r='pending','tablet request '||coalesce(r,'null');
 assert es.jobs(o)='kitchen:pending','no second ticket '||es.jobs(o);
 raise notice 'PASS P-05 tablet request returns the server kitchen ticket';
end $$;

-- P-06 unpaid online Stripe/PayPal orders unchanged: no kitchen ticket, cannot be accepted; online cash/card unchanged.
do $$ declare s uuid; p uuid; c uuid; begin
 s := es.order('stripe'); p := es.order('paypal');
 c := es.order('cash');
 assert es.jobs(s)='' and es.jobs(p)='','online unpaid ticket '||es.jobs(s)||' / '||es.jobs(p);
 assert es.accept('e7000000-0000-4000-8001-000000000002',s)='ERR:22023','accept unpaid stripe';
 assert es.set_status('e7000000-0000-4000-8001-000000000003',p,'confirmed')='ERR:22023','accept unpaid paypal';
 assert es.jobs(c)='kitchen:pending','online cash '||es.jobs(c);
 raise notice 'PASS P-06 unpaid online Stripe/PayPal still blocked; online cash unchanged';
end $$;

-- P-07 kitchen printer unassigned again: a phone order queues nothing.
do $$ declare o uuid; begin
 perform es.assign('kitchen', false);
 o := es.desk('phone');
 assert es.jobs(o)='','printer unassigned '||es.jobs(o);
 raise notice 'PASS P-07 kitchen printer unassigned again: nothing queued';
end $$;
