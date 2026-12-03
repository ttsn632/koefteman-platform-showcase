-- Unpaid online orders stay out of the kitchen (202611111001). Each block raises on failure and prints PASS on success.
-- Fixtures of ../epson_server_print: tenant ...8000-01, owner ...8001-01, staff -02, kitchen -03; es.order() writes a new
-- online order with payment pending, es.jobs() lists its print jobs. Payment changes run as postgres, the way the
-- verified provider paths (security definer) write them.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create function es.accept(p_user uuid, p_order uuid) returns text language sql as $$
  select es.member(p_user, format('select public.accept_order_v1(''e7000000-0000-4000-8000-000000000001'',%L,''admin_ui'')->>''status''', p_order)) $$;
create function es.set_status(p_user uuid, p_order uuid, p_status text) returns text language sql as $$
  select es.member(p_user, format('update public.orders set status=%L where id=%L returning status::text', p_status, p_order)) $$;
create function es.kitchen_print(p_user uuid, p_order uuid) returns text language sql as $$
  select es.member(p_user, format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''kitchen'')->>''status''', p_order)) $$;

-- U-01 both guards are triggers only, closed to every API role.
do $$ declare f text; r text; begin
 foreach f in array array['public.guard_unpaid_online_order_status()','public.guard_unpaid_online_kitchen_print()'] loop
  foreach r in array array['anon','authenticated','service_role'] loop
   assert not has_function_privilege(r,f,'execute'),r||' may execute '||f;
  end loop;
 end loop;
 assert exists(select 1 from pg_trigger where tgname='orders_unpaid_online_status_guard' and tgrelid='public.orders'::regclass),'orders trigger';
 assert exists(select 1 from pg_trigger where tgname='print_jobs_unpaid_online_kitchen_guard' and tgrelid='public.print_jobs'::regclass),'print_jobs trigger';
 raise notice 'PASS U-01 guards are triggers on orders and print_jobs, closed to API roles';
end $$;

-- U-02 aborted checkout (payment still pending): Bestellungen, the kitchen and Usta cannot accept it, nor move it on to
-- preparation or ready; the order stays new. A kitchen ticket is refused too. No HelloCash sale is queued.
do $$ declare s uuid; p uuid; o uuid; u uuid; st text; begin
 perform es.assign('kitchen');
 perform es.receipts(true);
 s := es.order('stripe'); p := es.order('paypal','online','delivery');
 foreach o in array array[s,p] loop
  foreach u in array array['e7000000-0000-4000-8001-000000000001','e7000000-0000-4000-8001-000000000002','e7000000-0000-4000-8001-000000000003']::uuid[] loop
   assert es.accept(u,o)='ERR:22023','accept_order_v1 '||coalesce(es.accept(u,o),'null');
   foreach st in array array['confirmed','in_preparation','ready','picked_up','delivered'] loop
    assert es.set_status(u,o,st)='ERR:22023','direct update to '||st||': '||coalesce(es.set_status(u,o,st),'null');
   end loop;
   assert es.kitchen_print(u,o)='ERR:22023','kitchen ticket '||coalesce(es.kitchen_print(u,o),'null');
  end loop;
  assert (select status from public.orders where id=o)='new','status changed';
  assert es.jobs(o)='','print job '||es.jobs(o);
  assert not exists(select 1 from public.order_receipts where order_id=o),'HelloCash receipt for an unpaid online order';
 end loop;
 -- Also a security-definer path (no API role) cannot accept it.
 begin
  update public.orders set status='confirmed' where id=s;
  assert false,'definer path accepted an unpaid order';
 exception when sqlstate '22023' then null;
 end;
 insert into es.ids values ('aborted_stripe', s), ('aborted_paypal', p);
 raise notice 'PASS U-02 aborted payment: no accept on any path, no kitchen ticket, no HelloCash receipt';
end $$;

-- U-03 failed payment (reconciliation marked it failed): still refused; Storno works as before.
do $$ declare o uuid := es.id('aborted_stripe'); begin
 update public.orders set payment_status='failed' where id=o;
 assert es.accept('e7000000-0000-4000-8001-000000000002',o)='ERR:22023','accept failed payment';
 assert es.set_status('e7000000-0000-4000-8001-000000000003',o,'confirmed')='ERR:22023','direct accept failed payment';
 assert es.kitchen_print('e7000000-0000-4000-8001-000000000002',o)='ERR:22023','kitchen ticket failed payment';
 assert es.set_status('e7000000-0000-4000-8001-000000000002',o,'cancelled')='cancelled','Storno refused';
 assert es.jobs(o)='','print job '||es.jobs(o);
 assert not exists(select 1 from public.order_receipts where order_id=o),'HelloCash receipt';
 raise notice 'PASS U-03 failed payment: no accept, no kitchen ticket; Storno allowed';
end $$;

-- U-04 payment succeeds later: accepted as before (Bestellungen and Usta), the online till receipt prints once, a kitchen
-- ticket may be requested once.
do $$ declare o uuid := es.id('aborted_paypal'); begin
 perform es.assign('online_fiscal');
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='online_fiscal:pending','paid '||es.jobs(o);
 assert (select count(*) from public.order_receipts where order_id=o and kind='sale')=1,'sale queued on payment';
 assert es.accept('e7000000-0000-4000-8001-000000000003',o)='confirmed','accept after payment';
 assert es.set_status('e7000000-0000-4000-8001-000000000003',o,'in_preparation')='in_preparation','on to preparation';
 assert es.kitchen_print('e7000000-0000-4000-8001-000000000002',o)='pending','kitchen ticket after payment';
 assert es.kitchen_print('e7000000-0000-4000-8001-000000000002',o)='pending','second automatic request';
 -- The webhook again: no second till receipt.
 update public.orders set payment_status='paid', updated_at=now() where id=o;
 assert es.jobs(o)='kitchen:pending,online_fiscal:pending','printed once '||es.jobs(o);
 raise notice 'PASS U-04 paid later: accepted, till receipt and kitchen ticket once each';
end $$;

-- U-05 a Stripe order paid in the same update that accepts it is fine (the guard reads the new row).
do $$ declare o uuid; begin
 o := es.order('stripe');
 update public.orders set payment_status='paid', status='confirmed' where id=o;
 assert (select status from public.orders where id=o)='confirmed','accept with payment';
 raise notice 'PASS U-05 accept in the same update as the payment';
end $$;

-- U-06 cash and card orders unchanged: accepted while payment is open, kitchen ticket on arrival.
do $$ declare c uuid; k uuid; begin
 c := es.order('cash'); k := es.order('card');
 assert es.jobs(c)='kitchen:pending' and es.jobs(k)='kitchen:pending','kitchen ticket on arrival '||es.jobs(c)||' / '||es.jobs(k);
 assert es.set_status('e7000000-0000-4000-8001-000000000002',c,'confirmed')='confirmed','cash accept';
 assert es.accept('e7000000-0000-4000-8001-000000000003',k)='confirmed','card accept';
 raise notice 'PASS U-06 cash and card: accepted with payment open, kitchen ticket on arrival';
end $$;
