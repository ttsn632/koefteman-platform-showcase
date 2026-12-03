-- Kiosk checks (202611301802_kiosk.sql, docs/KIOSK.md). Each block raises on failure and prints PASS on success.
-- Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- K-01 privileges: the tables are closed to the Data API roles; anon executes only the kiosk's four RPCs; the payment
-- RPCs and the reader assignment are the service role's; pairing, list and disconnect need a session.
do $$ declare t text; p text; f text; begin
 foreach t in array array['kiosk_pairings','kiosk_devices','kiosk_checkouts'] loop
  foreach p in array array['select','insert','update','delete'] loop
   assert not has_table_privilege('anon','public.'||t,p), 'anon '||p||' '||t;
   assert not has_table_privilege('authenticated','public.'||t,p), 'authenticated '||p||' '||t;
  end loop;
 end loop;
 foreach f in array array['public.claim_kiosk_v1(text)','public.get_kiosk_v1(text)','public.get_kiosk_slides_v1(text)',
   'public.place_kiosk_order_v1(text,jsonb,integer)'] loop
  assert has_function_privilege('anon',f,'execute'), 'anon cannot '||f;
 end loop;
 foreach f in array array['public.kiosk_session_v1(text,boolean)','public.kiosk_claim_checkout_v1(uuid,text,jsonb,integer)',
   'public.kiosk_complete_checkout_v1(uuid,text)','public.kiosk_checkout_row_v1(uuid,text)',
   'public.kiosk_set_reader_v1(uuid,uuid,uuid,text,text,text,text)','public.kiosk_reader_of_v1(uuid,uuid)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'), 'API role may '||f;
  assert has_function_privilege('service_role',f,'execute'), 'service role cannot '||f;
 end loop;
 foreach f in array array['public.create_kiosk_pairing_v1(uuid,text,text)','public.list_kiosks_v1(uuid,text)',
   'public.revoke_kiosk_v1(uuid,uuid,text)','public.settle_kiosk_order_v1(uuid,uuid,public.payment_method,text,text)',
   'public.cancel_kiosk_order_v1(uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may '||f;
  assert has_function_privilege('authenticated',f,'execute'), 'authenticated cannot '||f;
 end loop;
 foreach f in array array['public.kiosk_price_cart(uuid,jsonb,integer)','public.kiosk_insert_order(public.kiosk_devices,jsonb,boolean)',
   'public.kiosk_by_token(text,boolean)','public.order_digital_receipt_url(uuid,uuid,bigint,public.order_channel)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute')
   and not has_function_privilege('service_role',f,'execute'), 'internal function callable: '||f;
 end loop;
 assert ki.as('anon', 'select count(*)::text from public.kiosk_devices') like 'ERR:42501%', 'anon reads kiosks';
 raise notice 'PASS K-01 privileges: tables closed, anon only the kiosk RPCs, payment and reader RPCs service role only';
end $$;

-- K-02 pairing: owners and admins of an active business only; a code is single use, expires and is rate-limited.
do $$ declare a text; c text; r jsonb; i integer; begin
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','nobody','owner_b'] loop
  assert ki.pair(a, 'f4000000-0000-4000-8000-00000000000a') like 'ERR:42501%', a||' may pair a kiosk';
 end loop;
 assert ki.pair('owner_s', 'f4000000-0000-4000-8000-000000000005') like 'ERR:42501%', 'suspended business pairs';
 assert ki.pair('anon', 'f4000000-0000-4000-8000-00000000000a') like 'ERR:42501%', 'anon pairs';
 assert ki.pair('owner_a', 'f4000000-0000-4000-8000-00000000000a', '  ') like 'ERR:22023%', 'empty name';
 r := ki.pair('admin_a', 'f4000000-0000-4000-8000-00000000000a', 'Kiosk Eingang')::jsonb;
 c := r ->> 'code';
 assert c ~ '^\d{6}$' and r ->> 'name' = 'Kiosk Eingang', 'code: '||r::text;
 assert not exists (select 1 from public.kiosk_pairings where position(c in encode(code_hash, 'escape')) > 0), 'code stored in clear';
 perform ki.new_client();
 r := ki.claim(c);
 assert r ->> 'ok' = 'true' and r ->> 'token' ~ '^[0-9a-f]{64}$', 'claim: '||r::text;
 insert into ki.vals values ('eingang', r ->> 'token');
 assert (select name from public.kiosk_devices where id = ki.kiosk_id(r ->> 'token')) = 'Kiosk Eingang', 'name';
 assert not exists (select 1 from public.kiosk_devices where position((r ->> 'token') in encode(token_hash, 'hex')) > 0), 'token stored in clear';
 assert ki.claim(c) ->> 'reason' = 'invalid', 'code used twice';
 assert ki.claim('12345') ->> 'reason' = 'invalid' and ki.claim('abcdef') ->> 'reason' = 'invalid', 'malformed code';
 -- Expired.
 c := ki.pair('owner_a', 'f4000000-0000-4000-8000-00000000000a')::jsonb ->> 'code';
 update public.kiosk_pairings set expires_at = now() - interval '1 second' where code_hash = extensions.digest(c, 'sha256');
 assert ki.claim(c) ->> 'reason' = 'invalid', 'expired code';
 -- Rate limit: 10 attempts per network in 10 minutes.
 perform ki.new_client();
 for i in 1..10 loop perform ki.claim('000000'); end loop;
 r := ki.claim('000001');
 assert r ->> 'reason' = 'rate_limited' and (r ->> 'retryAfterSeconds')::int > 0, 'rate limit: '||r::text;
 -- A business keeps at most 5 open codes.
 for i in 1..7 loop perform ki.pair('owner_a', 'f4000000-0000-4000-8000-00000000000a'); end loop;
 assert (select count(*) from public.kiosk_pairings where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and claimed_at is null) <= 5, 'open codes';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'kiosk.pairing_created'
   and tenant_id = 'f4000000-0000-4000-8000-00000000000a'), 'pairing not audited';
 raise notice 'PASS K-02 pairing: owners/admins only, single use, expiry, rate limit, hashes only, audited';
end $$;

-- K-03 what the kiosk reads: its business and name, whether its Solo takes cards; nothing for an unknown token; the
-- list for owners/admins only and never another business's kiosks.
do $$ declare r jsonb; t text := ki.val('eingang'); l text; begin
 r := ki.read(t);
 assert r ->> 'tenantId' = 'f4000000-0000-4000-8000-00000000000a' and r ->> 'tenantName' = 'KI Restaurant A'
   and r ->> 'kioskName' = 'Kiosk Eingang' and r ->> 'cardReady' = 'false', 'kiosk: '||r::text;
 assert (select array_agg(k order by k) from jsonb_object_keys(r) k) = array['cardReady','kioskName','tenantId','tenantName'], 'keys: '||r::text;
 assert ki.read(repeat('a', 64)) = 'null'::jsonb and ki.read('x') = 'null'::jsonb, 'unknown token reads';
 l := ki.as('admin_a', $q$select public.list_kiosks_v1('f4000000-0000-4000-8000-00000000000a')::text$q$);
 assert l::jsonb @> '[{"name":"Kiosk Eingang","cardReady":false,"online":true}]', 'list: '||l;
 assert ki.as('staff_a', $q$select public.list_kiosks_v1('f4000000-0000-4000-8000-00000000000a')::text$q$) like 'ERR:42501%', 'staff lists';
 assert ki.as('owner_b', $q$select public.list_kiosks_v1('f4000000-0000-4000-8000-00000000000a')::text$q$) like 'ERR:42501%', 'B lists A';
 assert ki.as('anon', format('select public.get_kiosk_slides_v1(%L)::text', t))::jsonb ? 'flyers', 'slides';
 assert ki.as('anon', format('select coalesce(public.get_kiosk_slides_v1(%L)::text, ''null'')', repeat('b', 64))) = 'null', 'slides unknown token';
 raise notice 'PASS K-03 kiosk reads its business, name and card state only; list for owners/admins of the business';
end $$;

-- K-04 "An der Kasse bezahlen": an open kiosk order (new, payment open, card until the counter says), priced by the
-- server, without contact data; not in the kitchen (no ticket), not in HelloCash (no receipt); it cannot be accepted
-- while unpaid; the shop's refusals hold.
do $$ declare t text := ki.val('eingang'); r jsonb; o public.orders%rowtype; v text; begin
 perform ki.new_client();
 r := ki.place(t, ki.items(2, 1), 2055)::jsonb;
 assert r ->> 'ok' = 'true' and (r ->> 'totalCents')::int = 2055, 'place: '||r::text;
 select * into o from public.orders where id = ki.order_of_number(r ->> 'orderNumber');
 assert o.channel = 'kiosk' and o.status = 'new' and o.payment_status = 'pending' and o.payment_method = 'card'
   and o.order_type = 'pickup' and o.customer_name = 'Kiosk' and o.customer_phone is null and o.customer_email is null
   and o.customer_id is null and o.notes is null, 'order: '||row_to_json(o)::text;
 assert o.total_cents = 2055 and o.subtotal_cents = 2030 and o.deposit_cents = 25, 'amounts: '||row_to_json(o)::text;
 assert (select count(*) from public.order_items where order_id = o.id) = 2, 'lines';
 assert (select preparation_note from public.order_items where order_id = o.id and product_name = 'Köfte im Brot') = 'ohne Zwiebeln', 'note';
 assert ki.receipts(o.id) = '' and ki.jobs(o.id) = '', 'unpaid kiosk order in HelloCash or the kitchen: '||ki.receipts(o.id)||' '||ki.jobs(o.id);
 insert into ki.vals values ('open', o.id::text);
 -- Accepting it is refused, for staff and the kitchen, by every path.
 v := ki.as('staff_a', format($q$update public.orders set status = 'confirmed' where id = %L returning id::text$q$, o.id));
 assert v like 'ERR:22023:kiosk_payment_open%', 'staff accepted an unpaid kiosk order: '||v;
 v := ki.as('kitchen_a', format($q$update public.orders set status = 'in_preparation' where id = %L returning id::text$q$, o.id));
 assert v like 'ERR:22023:kiosk_payment_open%', 'kitchen started an unpaid kiosk order: '||v;
 -- The shop's refusals: a higher price than shown, no allergen information, coming soon, another business's product.
 assert ki.place(t, ki.items(1), 800) like 'ERR:22023:price_changed%', 'price above shown';
 assert ki.place(t, '[{"product_id":"f4000000-0000-4000-8003-000000000003","quantity":1}]', null) like 'ERR:22023:allergen information missing%', 'allergens';
 assert ki.place(t, '[{"product_id":"f4000000-0000-4000-8003-000000000004","quantity":1}]', null) like 'ERR:%:product_coming_soon%', 'coming soon';
 v := ki.place(t, '[{"product_id":"f4000000-0000-4000-8003-000000000011","quantity":1}]', null);
 assert v like 'ERR:%' and v not like 'ERR:42501%', 'product of B: '||v;
 assert ki.place(t, '[]', null) like 'ERR:22023%', 'empty cart';
 assert ki.place(t, '[{"product_id":"not-a-uuid"}]', null) like 'ERR:22023%', 'malformed line';
 -- A loyalty reward line cannot sneak in a free product (the stamp card key is dropped; no account anyway).
 r := ki.place(t, '[{"product_id":"f4000000-0000-4000-8003-000000000001","quantity":1,"stamp_card_id":"f4000000-0000-4000-8009-000000000001"}]', null)::jsonb;
 assert (r ->> 'totalCents')::int = 890, 'stamp card line: '||r::text;
 assert ki.place(repeat('c', 64), ki.items(1), null)::jsonb ->> 'reason' = 'unpaired', 'unknown token orders';
 raise notice 'PASS K-04 pay at the counter: open kiosk order, server price, no contact data, not in kitchen or HelloCash, cannot be accepted unpaid';
end $$;

-- K-05 the counter takes the payment: desk roles of the business; the order is confirmed and goes to the kitchen (ticket)
-- and HelloCash (sale receipt); a drinks-only order goes straight to ready; twice changes nothing.
do $$ declare o uuid := ki.val('open')::uuid; v text; r jsonb; d uuid; begin
 foreach v in array array['driver_a','nobody','owner_b'] loop
  assert ki.as(v, format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash')::text$q$, o)) like 'ERR:%',
   v||' settled a kiosk order';
 end loop;
 assert ki.as('owner_b', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000b',%L,'cash')::text$q$, o)) like 'ERR:P0002%',
  'B settled A''s order through its own tenant';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'stripe')::text$q$, o)) like 'ERR:22023%',
  'stripe at the counter';
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash')::text$q$, o))::jsonb;
 assert r ->> 'changed' = 'true' and r ->> 'status' = 'confirmed' and r ->> 'paymentMethod' = 'cash', 'settle: '||r::text;
 assert (select payment_status::text || '/' || status::text from public.orders where id = o) = 'paid/confirmed', 'order state';
 assert ki.receipts(o) = 'sale:pending', 'receipt: '||ki.receipts(o);
 assert (select payment_method from public.order_receipts where order_id = o and kind = 'sale') = 'cash', 'receipt payment method';
 assert ki.jobs(o) = 'kitchen:pending', 'kitchen ticket: '||ki.jobs(o);
 r := ki.as('staff_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card')::text$q$, o))::jsonb;
 assert r ->> 'changed' = 'false' and r ->> 'paymentMethod' = 'cash', 'settled twice: '||r::text;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'order.kiosk_paid' and target = o::text) = 1, 'audit';
 -- Drinks only: straight to ready (the kitchen has nothing to cook).
 perform ki.new_client();
 r := ki.place(ki.val('eingang'), ki.items(0, 2), null)::jsonb;
 d := ki.order_of_number(r ->> 'orderNumber');
 perform ki.theke_paid('a1b2c3d4-0000-4000-8000-0000000000e0', (select total_cents from public.orders where id = d));
 r := ki.as('kitchen_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$,
   d, 'a1b2c3d4-0000-4000-8000-0000000000e0'))::jsonb;
 assert r ->> 'status' = 'ready', 'drinks only: '||r::text;
 -- The Bestellungen path (a direct payment update by staff) confirms it the same way (cash; card needs the Solo, K-05b).
 perform ki.new_client();
 r := ki.place(ki.val('eingang'), ki.items(1), null)::jsonb;
 d := ki.order_of_number(r ->> 'orderNumber');
 v := ki.as('staff_a', format($q$update public.orders set payment_method = 'cash', payment_status = 'paid' where id = %L returning status::text$q$, d));
 assert v = 'confirmed', 'direct payment update: '||v;
 assert ki.receipts(d) = 'sale:pending' and ki.jobs(d) = 'kitchen:pending', 'direct payment receipt/ticket';
 raise notice 'PASS K-05 counter payment: desk roles only, confirmed, kitchen ticket and HelloCash receipt, drinks only ready';
end $$;

-- K-05b "Karte" at the counter (bug of 30.11.2026, migration 202612010901_kiosk_counter_card_solo.sql): with the Theke's
-- Solo ready, an open kiosk order turns card-paid only with a successful Theke checkout of exactly its total, bound to it
-- (one checkout pays one order); no card without it, by RPC or by a direct update; declined/cancelled/pending leaves it
-- open. Without a ready Solo the manual card flow stays. Cash unchanged.
do $$ declare t text := ki.new_kiosk('Kiosk Theke-Karte'); r jsonb; o uuid; o2 uuid; total int; v text;
  k1 text := 'a1b2c3d4-0000-4000-8000-0000000000e1'; k2 text := 'a1b2c3d4-0000-4000-8000-0000000000e2';
  k3 text := 'a1b2c3d4-0000-4000-8000-0000000000e3'; k4 text := 'a1b2c3d4-0000-4000-8000-0000000000e4'; begin
 perform ki.new_client();
 r := ki.place(t, ki.items(1), null)::jsonb;
 o := ki.order_of_number(r ->> 'orderNumber'); total := (r ->> 'totalCents')::int;
 -- The bug: "Karte" without a payment on the Solo paid the order at once. Now refused, the order stays open.
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card')::text$q$, o))
   like 'ERR:22023:kiosk_card_needs_solo%', 'card without the Solo';
 assert ki.as('staff_a', format($q$update public.orders set payment_status = 'paid' where id = %L returning status::text$q$, o))
   like 'ERR:22023:kiosk_card_needs_solo%', 'card by a direct payment update';
 -- Still running at SumUp, then cancelled at the Solo: nothing booked.
 perform ki.as('service_role', format($q$select public.sumup_claim_checkout_v1('f4000000-0000-4000-8000-00000000000a',%L,%L,%s,'EUR','rdr_THEKE0000000000000000000001')::text$q$,
   ki.uid('cashier_a'), k1, total));
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k1))
   like 'ERR:22023:payment_open%', 'booked while the Solo still waits';
 perform public.sumup_set_checkout_status_v1('f4000000-0000-4000-8000-00000000000a', k1, 'cancelled', 'cancelled_by_desk');
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k1))
   like 'ERR:22023:payment_open%', 'booked after a cancel at the Solo';
 -- Another amount, an unknown key, a key with cash: refused.
 perform ki.theke_paid(k2, total - 1);
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k2))
   like 'ERR:22023:amount_mismatch%', 'another amount';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$,
   o, 'a1b2c3d4-0000-4000-8000-0000000000ff')) like 'ERR:P0002:checkout_not_found%', 'unknown key';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash','admin_ui',%L)::text$q$, o, k2))
   like 'ERR:22023%', 'cash with a card key';
 assert (select payment_status::text || '/' || status::text from public.orders where id = o) = 'pending/new', 'still open';
 assert ki.receipts(o) = '' and ki.jobs(o) = '', 'nothing in the kitchen or HelloCash: '||ki.receipts(o)||' '||ki.jobs(o);
 -- Paid on the Solo for exactly the total: paid, confirmed, kitchen and HelloCash; the checkout belongs to the order.
 perform ki.theke_paid(k3, total);
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k3))::jsonb;
 assert r ->> 'changed' = 'true' and r ->> 'paymentMethod' = 'card' and r ->> 'status' = 'confirmed', 'card on the Solo: '||r::text;
 assert ki.receipts(o) = 'sale:pending' and ki.jobs(o) = 'kitchen:pending', 'kitchen and HelloCash: '||ki.receipts(o)||' '||ki.jobs(o);
 assert (select order_id from public.sumup_reader_checkouts where idempotency_key = k3) = o, 'checkout bound to the order';
 -- Booked again with its own checkout: paid by it. With another successful checkout (a second payment on another device):
 -- not bound, the counter tells to refund it.
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k3))::jsonb;
 assert r ->> 'changed' = 'false' and r ->> 'bound' = 'true', 'retry with the bound checkout: '||r::text;
 perform ki.theke_paid('a1b2c3d4-0000-4000-8000-0000000000e5', total);
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$,
   o, 'a1b2c3d4-0000-4000-8000-0000000000e5'))::jsonb;
 assert r ->> 'changed' = 'false' and r ->> 'bound' = 'false', 'a second payment for a paid order: '||r::text;
 assert (select order_id from public.sumup_reader_checkouts where idempotency_key = 'a1b2c3d4-0000-4000-8000-0000000000e5') is null, 'second payment not bound';
 assert (select next ->> 'sumupCheckoutId' from public.tenant_admin_audit_events where action = 'order.kiosk_paid' and target = o::text)
   = (select id::text from public.sumup_reader_checkouts where idempotency_key = k3), 'audit names the checkout';
 -- One checkout pays one order; a checkout started before the order belongs to an earlier sale.
 perform ki.new_client();
 r := ki.place(t, ki.items(1), null)::jsonb;
 o2 := ki.order_of_number(r ->> 'orderNumber');
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o2, k3))
   like 'ERR:22023:checkout_used%', 'one checkout for two orders';
 perform ki.theke_paid(k4, total);
 update public.sumup_reader_checkouts set created_at = now() - interval '1 hour' where idempotency_key = k4;
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o2, k4))
   like 'ERR:P0002:checkout_not_found%', 'a checkout older than the order';
 assert (select payment_status::text from public.orders where id = o2) = 'pending', 'second order still open';
 -- Cash is unchanged.
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash')::text$q$, o2))::jsonb;
 assert r ->> 'paymentMethod' = 'cash' and r ->> 'status' = 'confirmed', 'cash: '||r::text;
 -- Cloud API at the Theke off (no ready Solo): the manual card flow of the Theke stays.
 update public.tenant_integrations set configuration = configuration || '{"enabled":false}'
  where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and provider = 'sumup';
 perform ki.new_client();
 r := ki.place(t, ki.items(1), null)::jsonb;
 o2 := ki.order_of_number(r ->> 'orderNumber');
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card')::text$q$, o2))::jsonb;
 assert r ->> 'paymentMethod' = 'card' and r ->> 'status' = 'confirmed', 'manual card without a ready Solo: '||r::text;
 update public.tenant_integrations set configuration = configuration || '{"enabled":true}'
  where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and provider = 'sumup';
 assert public.theke_solo_ready('f4000000-0000-4000-8000-00000000000a'), 'Solo ready again';
 assert not has_function_privilege('authenticated', 'public.theke_solo_ready(uuid)', 'execute')
   and not has_function_privilege('anon', 'public.theke_solo_ready(uuid)', 'execute'), 'theke_solo_ready callable';
 raise notice 'PASS K-05b counter card: only with a successful Theke Solo checkout of the total, bound once; open on decline/cancel; manual only without a Solo';
end $$;

-- K-05c "Karte" at the counter for an open online order paid by card (owner's decision 01.12.2026): with the Theke's
-- Solo ready, card-paid only with a successful Theke checkout of exactly its total, bound to it, by RPC or by a direct
-- update; the order keeps its status. Online cash ("Barzahlung bestätigen") and phone card ("Kartenzahlung bestätigen",
-- manual) are unchanged. Without a ready Solo the manual confirmation stays.
do $$ declare o uuid := 'f4000000-0000-4000-8005-000000000001'; c uuid := 'f4000000-0000-4000-8005-000000000002';
  ph uuid := 'f4000000-0000-4000-8005-000000000003'; m uuid := 'f4000000-0000-4000-8005-000000000004'; r jsonb; v text;
  k1 text := 'a1b2c3d4-0000-4000-8000-0000000000f1'; k2 text := 'a1b2c3d4-0000-4000-8000-0000000000f2'; begin
 insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, channel, subtotal_cents, total_cents) values
  (o, 'f4000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'confirmed', 'card', 'pending', 'online', 1290, 1290),
  (c, 'f4000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'confirmed', 'cash', 'pending', 'online', 1290, 1290),
  (ph, 'f4000000-0000-4000-8000-00000000000a', 'Telefon', 'pickup', 'confirmed', 'card', 'pending', 'phone', 1290, 1290),
  (m, 'f4000000-0000-4000-8000-00000000000a', 'Gast', 'pickup', 'confirmed', 'card', 'pending', 'online', 1290, 1290);
 -- "Kartenzahlung bestätigen" without a payment on the Solo: refused on every path, the order stays open.
 assert ki.as('staff_a', format($q$update public.orders set payment_status = 'paid' where id = %L returning status::text$q$, o))
   like 'ERR:22023:kiosk_card_needs_solo%', 'online card by a direct payment update';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card')::text$q$, o))
   like 'ERR:22023:kiosk_card_needs_solo%', 'online card without the Solo';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash')::text$q$, o))
   like 'ERR:P0002%', 'online order settled in cash by the kiosk RPC';
 perform ki.theke_paid(k1, 1289);
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k1))
   like 'ERR:22023:amount_mismatch%', 'online card, another amount';
 assert (select payment_status::text || '/' || status::text from public.orders where id = o) = 'pending/confirmed', 'online still open';
 -- Paid on the Solo for exactly the total: paid, status kept, the checkout belongs to the order (once).
 perform ki.theke_paid(k2, 1290);
 r := ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, o, k2))::jsonb;
 assert r ->> 'changed' = 'true' and r ->> 'paymentMethod' = 'card' and r ->> 'status' = 'confirmed', 'online card on the Solo: '||r::text;
 assert (select payment_status::text from public.orders where id = o) = 'paid', 'online paid';
 assert (select order_id from public.sumup_reader_checkouts where idempotency_key = k2) = o, 'checkout bound to the online order';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'order.online_card_paid' and target = o::text), 'audit';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'card','admin_ui',%L)::text$q$, m, k2))
   like 'ERR:22023:checkout_used%', 'one checkout for two online orders';
 -- Online cash and phone card: the manual confirmation is unchanged.
 v := ki.as('staff_a', format($q$update public.orders set payment_status = 'paid' where id = %L returning payment_status::text$q$, c));
 assert v = 'paid', 'online cash confirmation: '||v;
 v := ki.as('staff_a', format($q$update public.orders set payment_status = 'paid' where id = %L returning payment_status::text$q$, ph));
 assert v = 'paid', 'phone card confirmation: '||v;
 -- Without a ready Solo the manual confirmation of an online card order stays.
 update public.tenant_integrations set configuration = configuration || '{"enabled":false}'
  where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and provider = 'sumup';
 v := ki.as('staff_a', format($q$update public.orders set payment_status = 'paid' where id = %L returning payment_status::text$q$, m));
 assert v = 'paid', 'online card manual without a ready Solo: '||v;
 update public.tenant_integrations set configuration = configuration || '{"enabled":true}'
  where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and provider = 'sumup';
 raise notice 'PASS K-05c online card at the counter: only with a bound Theke Solo checkout of the total; online cash and phone card manual';
end $$;

-- K-06 Storno of a kiosk order: open, any desk role; paid, owners and admins only; never another business.
do $$ declare r jsonb; o uuid; p uuid := ki.val('open')::uuid; begin
 perform ki.new_client();
 r := ki.place(ki.val('eingang'), ki.items(1), null)::jsonb;
 o := ki.order_of_number(r ->> 'orderNumber');
 assert ki.as('owner_b', format($q$select public.cancel_kiosk_order_v1(%L)::text$q$, o)) like 'ERR:P0002%', 'B cancels';
 assert ki.as('driver_a', format($q$select public.cancel_kiosk_order_v1(%L)::text$q$, o)) like 'ERR:P0002%', 'driver cancels';
 assert ki.as('kitchen_a', format($q$select public.cancel_kiosk_order_v1(%L)::text$q$, o))::jsonb ->> 'status' = 'cancelled', 'kitchen cancels open';
 assert ki.as('cashier_a', format($q$select public.settle_kiosk_order_v1('f4000000-0000-4000-8000-00000000000a',%L,'cash')::text$q$, o))
   like 'ERR:22023:order_cancelled%', 'cancelled order settled';
 assert ki.as('staff_a', format($q$select public.cancel_kiosk_order_v1(%L)::text$q$, p)) like 'ERR:42501%', 'staff cancels a paid kiosk order';
 assert ki.as('admin_a', format($q$select public.cancel_kiosk_order_v1(%L)::text$q$, p))::jsonb ->> 'status' = 'cancelled', 'admin cancels paid';
 assert ki.receipts(p) like 'sale:%,cancellation:pending' or ki.receipts(p) = 'sale:pending,cancellation:pending', 'cancellation receipt: '||ki.receipts(p);
 raise notice 'PASS K-06 Storno: open by desk roles, paid by owners/admins, cancellation receipt';
end $$;

-- K-07 the kiosk's Solo: assigned only through the service role with an owner/admin as actor; never the Theke's Solo,
-- never two kiosks on one Solo; a card payment is claimed for the server's price on the kiosk's own Solo, without a
-- staff member; the order exists only after SumUp confirmed exactly that amount, once.
do $$ declare t text := ki.val('eingang'); k uuid; k2 uuid; t2 text; r jsonb; v text; key text := 'a1b2c3d4-0000-4000-8000-000000000001';
  c public.sumup_reader_checkouts%rowtype; o public.orders%rowtype; begin
 k := ki.kiosk_id(t);
 t2 := ki.new_kiosk('Kiosk 2'); k2 := ki.kiosk_id(t2);
 insert into ki.vals values ('k2', t2);
 assert ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000a',%L,'rdr_KIOSK000000000000000000001','Kiosk-Solo','solo')::text$q$,
   ki.uid('staff_a'), k)) like 'ERR:42501%', 'staff assigns a Solo';
 assert ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000b',%L,'rdr_KIOSK000000000000000000001')::text$q$,
   ki.uid('owner_b'), k)) like 'ERR:P0002%', 'B assigns a Solo to A''s kiosk';
 assert ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000a',%L,'rdr_THEKE0000000000000000000001')::text$q$,
   ki.uid('owner_a'), k)) like 'ERR:22023:reader_of_theke%', 'Theke''s Solo assigned to a kiosk';
 r := ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000a',%L,'rdr_KIOSK000000000000000000001','Kiosk-Solo','solo')::text$q$,
   ki.uid('admin_a'), k))::jsonb;
 assert r ->> 'readerId' = 'rdr_KIOSK000000000000000000001' and r ->> 'cardReady' = 'true', 'assign: '||r::text;
 assert ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000a',%L,'rdr_KIOSK000000000000000000001')::text$q$,
   ki.uid('owner_a'), k2)) like 'ERR:22023:reader_of_other_kiosk%', 'one Solo on two kiosks';
 assert ki.read(t) ->> 'cardReady' = 'true' and ki.read(t2) ->> 'cardReady' = 'false', 'card ready per kiosk';
 -- The Theke's Solo is unchanged.
 assert (select configuration ->> 'reader_id' from public.tenant_integrations where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and provider = 'sumup')
   = 'rdr_THEKE0000000000000000000001', 'Theke Solo changed';
 -- Session by token (the Worker): the kiosk, its business and its Solo.
 r := ki.as('service_role', format('select public.kiosk_session_v1(%L)::text', t))::jsonb;
 assert r ->> 'kioskId' = k::text and r ->> 'tenantId' = 'f4000000-0000-4000-8000-00000000000a' and r ->> 'readerId' = 'rdr_KIOSK000000000000000000001', 'session: '||r::text;
 -- No Solo: no card payment.
 assert ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k2, 'a1b2c3d4-0000-4000-8000-000000000009', ki.items(1)))
   like 'ERR:22023:reader_not_ready%', 'claim without a Solo';
 -- Claim: the server's total on the kiosk's Solo, no staff member, the kiosk recorded.
 r := ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,%s)::text$q$, k, key, ki.items(1, 1), 1165))::jsonb;
 assert r ->> 'created' = 'true' and (r ->> 'amountCents')::int = 1165 and r ->> 'readerId' = 'rdr_KIOSK000000000000000000001' and r ->> 'status' = 'pending', 'claim: '||r::text;
 select * into c from public.sumup_reader_checkouts where idempotency_key = key;
 assert c.actor_user_id is null and c.kiosk_id = k and c.amount_cents = 1165, 'sumup row';
 r := ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, key, ki.items(5)))::jsonb;
 assert r ->> 'created' = 'false' and (r ->> 'amountCents')::int = 1165, 'second claim with the same key: '||r::text;
 assert ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k2, key, ki.items(1)))
   like 'ERR:22023%', 'another kiosk takes the key';
 assert ki.as('service_role', format($q$select coalesce(public.kiosk_checkout_row_v1(%L,%L)::text,'null')$q$, k2, key)) = 'null', 'another kiosk reads the checkout';
 assert ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,1000)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000002', ki.items(1, 1)))
   like 'ERR:22023:price_changed%', 'claim above the shown total';
 -- Not paid yet: no order.
 assert ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, key)) like 'ERR:22023:payment_open%', 'booked before payment';
 assert not exists (select 1 from public.orders where channel = 'kiosk' and total_cents = 1165), 'order before payment';
 -- SumUp confirmed (the Worker sets it after asking SumUp): the order, once.
 perform public.sumup_set_checkout_status_v1(c.tenant_id, key, 'successful', null);
 r := ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, key))::jsonb;
 select * into o from public.orders where id = (r ->> 'orderId')::uuid;
 assert o.channel = 'kiosk' and o.payment_status = 'paid' and o.payment_method = 'card' and o.status = 'confirmed'
   and o.total_cents = 1165 and o.deposit_cents = 25 and o.customer_name = 'Kiosk', 'paid order: '||row_to_json(o)::text;
 assert (r ->> 'orderNumber')::bigint = o.order_number, 'number';
 assert r ->> 'receiptUrl' ~ '^https://ki-a\.example/beleg#[A-Za-z0-9_-]{32}$', 'receipt link: '||r::text;
 assert ki.receipts(o.id) = 'sale:pending' and ki.jobs(o.id) = 'kitchen:pending', 'kitchen and HelloCash: '||ki.receipts(o.id)||' '||ki.jobs(o.id);
 assert (select count(*) from public.order_digital_receipts where order_id = o.id) = 1, 'receipt token row';
 r := ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, key))::jsonb;
 assert (r ->> 'orderId')::uuid = o.id, 'second completion booked another order';
 assert (select count(*) from public.orders where channel = 'kiosk' and total_cents = 1165) = 1, 'one order';
 assert (ki.as('service_role', format($q$select public.kiosk_checkout_row_v1(%L,%L)::text$q$, k, key))::jsonb ->> 'orderNumber')::bigint = o.order_number, 'row order number';
 -- The receipt page shows it without customer data.
 v := ki.as('anon', format('select public.get_digital_receipt_v1(%L)::text', split_part(r ->> 'receiptUrl', '#', 2)));
 assert v::jsonb ->> 'ok' = 'true' and v !~* 'Kiosk Eingang|ohne Zwiebeln' and v::jsonb #>> '{receipt,orderNumber}' = o.order_number::text, 'receipt page: '||v;
 -- The Theke's display cannot mint a link for a kiosk order (counter only, as before).
 assert public.customer_display_receipt_url(o.tenant_id, o.id, o.order_number) is null, 'counter link for a kiosk order';
 -- An amount that does not match is never booked.
 r := ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000003', ki.items(1)))::jsonb;
 update public.sumup_reader_checkouts set amount_cents = 1, status = 'successful' where idempotency_key = 'a1b2c3d4-0000-4000-8000-000000000003';
 assert ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000003'))
   like 'ERR:22023:amount_mismatch%', 'mismatched amount booked';
 -- Drinks only on the Solo: straight to ready.
 r := ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000004', ki.items(0, 1)))::jsonb;
 perform public.sumup_set_checkout_status_v1(c.tenant_id, 'a1b2c3d4-0000-4000-8000-000000000004', 'successful', null);
 r := ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000004'))::jsonb;
 assert (select status from public.orders where id = (r ->> 'orderId')::uuid) = 'ready', 'drinks-only kiosk card order';
 raise notice 'PASS K-07 Solo per kiosk: assigned by owners/admins only, never the Theke''s or another kiosk''s; order only after the confirmed amount, once, with receipt link';
end $$;

-- K-08 rate limit per kiosk: at most 20 orders (or card payments started) in 10 minutes.
do $$ declare t text := ki.new_kiosk('Kiosk Flut'); i integer; r jsonb; begin
 for i in 1..20 loop perform ki.new_client(); perform ki.place(t, ki.items(1), null); end loop;
 perform ki.new_client();
 r := ki.place(t, ki.items(1), null)::jsonb;
 assert r ->> 'reason' = 'rate_limited' and (r ->> 'retryAfterSeconds')::int > 0, 'device limit: '||r::text;
 raise notice 'PASS K-08 rate limit per kiosk';
end $$;

-- K-09 "Kiosk trennen": owners/admins of the business only; the token stops at once (reads null, cannot order, no new
-- payment); a payment already running may finish for 15 minutes; the Solo is free for another kiosk afterwards.
do $$ declare t text := ki.val('eingang'); k uuid; r jsonb; begin
 k := ki.kiosk_id(t);
 assert ki.as('staff_a', format($q$select public.revoke_kiosk_v1('f4000000-0000-4000-8000-00000000000a',%L)::text$q$, k)) like 'ERR:42501%', 'staff disconnects';
 assert ki.as('owner_b', format($q$select public.revoke_kiosk_v1('f4000000-0000-4000-8000-00000000000b',%L)::text$q$, k)) = 'false', 'B disconnects A''s kiosk';
 assert ki.as('owner_a', format($q$select public.revoke_kiosk_v1('f4000000-0000-4000-8000-00000000000a',%L)::text$q$, k)) = 'true', 'owner disconnects';
 assert ki.read(t) = 'null'::jsonb, 'disconnected kiosk reads';
 assert ki.place(t, ki.items(1), null)::jsonb ->> 'reason' = 'unpaired', 'disconnected kiosk orders';
 assert ki.as('service_role', format('select coalesce(public.kiosk_session_v1(%L)::text,''null'')', t)) = 'null', 'session after disconnect';
 r := ki.as('service_role', format('select public.kiosk_session_v1(%L, true)::text', t))::jsonb;
 assert r ->> 'kioskId' = k::text and r ->> 'active' = 'false', 'running payment may finish: '||r::text;
 assert ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, 'a1b2c3d4-0000-4000-8000-000000000005', ki.items(1)))
   like 'ERR:P0002%', 'new payment on a disconnected kiosk';
 update public.kiosk_devices set revoked_at = now() - interval '16 minutes' where id = k;
 assert ki.as('service_role', format('select coalesce(public.kiosk_session_v1(%L, true)::text,''null'')', t)) = 'null', 'payment window ends';
 assert not (ki.as('admin_a', $q$select public.list_kiosks_v1('f4000000-0000-4000-8000-00000000000a')::text$q$)::jsonb @> '[{"name":"Kiosk Eingang"}]'), 'listed after disconnect';
 r := ki.as('service_role', format($q$select public.kiosk_set_reader_v1(%L,'f4000000-0000-4000-8000-00000000000a',%L,'rdr_KIOSK000000000000000000001')::text$q$,
   ki.uid('owner_a'), ki.kiosk_id(ki.val('k2'))))::jsonb;
 assert r ->> 'readerId' = 'rdr_KIOSK000000000000000000001', 'Solo free again: '||r::text;
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'kiosk.revoked' and target = k::text), 'disconnect audited';
 raise notice 'PASS K-09 Kiosk trennen: at once, owners/admins of the business only, running payment may finish, Solo free again';
end $$;

-- K-10 a suspended business: its kiosks read nothing and order nothing.
do $$ declare t text := ki.val('k2'); begin
 update public.tenants set is_active = false where id = 'f4000000-0000-4000-8000-00000000000a';
 assert ki.read(t) = 'null'::jsonb, 'suspended business kiosk reads';
 assert ki.place(t, ki.items(1), null)::jsonb ->> 'reason' = 'unpaired', 'suspended business kiosk orders';
 update public.tenants set is_active = true where id = 'f4000000-0000-4000-8000-00000000000a';
 raise notice 'PASS K-10 suspended business: kiosk reads and orders nothing';
end $$;

-- K-11 kiosk card payments the kiosk could not finish show at the Theke (desk roles of the business only): paid at SumUp
-- but not booked, or still open, after 2 minutes, with amount, lines and time; cancelled ones and running ones never.
-- Booking (the Worker's resolve) or "Erledigt" removes them; "Erledigt" is audited and never marks a booked payment.
do $$ declare k uuid := ki.kiosk_id(ki.val('k2')); t uuid := 'f4000000-0000-4000-8000-00000000000a'; r jsonb; e jsonb; f text;
  v_paid text := 'a1b2c3d4-0000-4000-8000-000000000011'; v_open text := 'a1b2c3d4-0000-4000-8000-000000000012';
  v_gone text := 'a1b2c3d4-0000-4000-8000-000000000013'; v_running text := 'a1b2c3d4-0000-4000-8000-000000000014'; begin
 f := 'public.list_kiosk_checkout_issues_v1(uuid,text)';
 assert not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), f;
 f := 'public.kiosk_checkout_handled_v1(uuid,uuid,text)';
 assert not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), f;
 foreach f in array array[v_paid, v_open, v_gone, v_running] loop
  r := ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, f, ki.items(1, 1)))::jsonb;
  assert r ->> 'created' = 'true', 'claim: '||r::text;
 end loop;
 update public.kiosk_checkouts set created_at = now() - interval '3 minutes' where idempotency_key in (v_paid, v_open, v_gone);
 perform public.sumup_set_checkout_status_v1(t, v_paid, 'successful', null);
 perform public.sumup_set_checkout_status_v1(t, v_gone, 'cancelled', null);
 r := ki.as('kitchen_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert jsonb_array_length(r) = 2, 'issues: '||r::text;
 select x into e from jsonb_array_elements(r) x where x ->> 'idempotencyKey' = v_paid;
 assert e ->> 'state' = 'paid' and (e ->> 'totalCents')::int = 1165 and e ->> 'kioskId' = k::text and e ->> 'kioskName' = 'Kiosk 2'
   and e ->> 'createdAt' is not null and e -> 'lines' = '[{"name":"Köfte im Brot","quantity":1,"options":[]},{"name":"Ayran","quantity":1,"options":[]}]'::jsonb
   and e ->> 'canHandle' = 'true', 'paid issue: '||e::text;
 assert r @> format('[{"idempotencyKey":"%s","state":"open","canHandle":true}]', v_open)::jsonb, 'open issue: '||r::text;
 assert ki.as('driver_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t)) like 'ERR:42501%', 'driver lists';
 assert ki.as('owner_b', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t)) like 'ERR:42501%', 'B lists A''s';
 assert ki.as('anon', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t)) like 'ERR:42501%', 'anon lists';
 -- Booked (the Theke's "Buchen" through the Worker): gone from the list, an order in the kitchen; "Erledigt" cannot mark it.
 r := ki.as('service_role', format($q$select public.kiosk_complete_checkout_v1(%L,%L)::text$q$, k, v_paid))::jsonb;
 assert (select payment_status::text || ':' || status::text from public.orders where id = (r ->> 'orderId')::uuid) = 'paid:confirmed', 'booked at the Theke';
 assert ki.as('cashier_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t,
   (select id from public.kiosk_checkouts where idempotency_key = v_paid))) = 'false', 'booked payment marked';
 -- "Erledigt": desk roles of the business only, once, audited.
 e := jsonb_build_object('id', (select id from public.kiosk_checkouts where idempotency_key = v_open));
 assert ki.as('owner_b', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, 'f4000000-0000-4000-8000-00000000000b', e ->> 'id')) = 'false', 'B marks A''s';
 assert ki.as('driver_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t, e ->> 'id')) like 'ERR:42501%', 'driver marks';
 assert ki.as('kitchen_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t, e ->> 'id')) = 'true', 'kitchen marks';
 assert ki.as('kitchen_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t, e ->> 'id')) = 'false', 'marked twice';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'kiosk.checkout_handled' and target = e ->> 'id'), 'handled audited';
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r = '[]'::jsonb, 'left after booking and Erledigt: '||r::text;
 -- A checkout still running at SumUp (bound to the Solo): listed without "Erledigt", refused server-side, until SumUp ends it.
 update public.sumup_reader_checkouts set checkout_id = 'chk-running', client_transaction_id = 'ctx-running' where idempotency_key = v_running;
 update public.kiosk_checkouts set created_at = now() - interval '3 minutes' where idempotency_key = v_running;
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r @> format('[{"idempotencyKey":"%s","state":"open","canHandle":false}]', v_running)::jsonb and jsonb_array_length(r) = 1, 'running issue: '||r::text;
 assert ki.as('kitchen_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t,
   (select id from public.kiosk_checkouts where idempotency_key = v_running))) like 'ERR:22023:payment_open%', 'running payment marked';
 perform public.sumup_set_checkout_status_v1(t, v_running, 'failed', null);
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r = '[]'::jsonb, 'declined at SumUp drops off: '||r::text;
 raise notice 'PASS K-11 unfinished kiosk card payments at the Theke: paid-unbooked and unclear listed, booked or Erledigt removes them, never Erledigt while SumUp runs';
end $$;

-- K-12 a pending kiosk checkout that can no longer be queried (SumUp "not found" recorded by the Worker, SumUp not
-- connected any more, or the Solo no longer the kiosk's) shows as not queryable with "Erledigt"; it never counts as unpaid.
do $$ declare k uuid := ki.kiosk_id(ki.val('k2')); t uuid := 'f4000000-0000-4000-8000-00000000000a'; r jsonb; f text;
  v_lost text := 'a1b2c3d4-0000-4000-8000-000000000021'; v_moved text := 'a1b2c3d4-0000-4000-8000-000000000022';
  v_reader text; begin
 f := 'public.kiosk_checkout_gone_v1(uuid,text)';
 assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')
   and has_function_privilege('service_role', f, 'execute'), f;
 foreach f in array array[v_lost, v_moved] loop
  perform ki.as('service_role', format($q$select public.kiosk_claim_checkout_v1(%L,%L,%L::jsonb,null)::text$q$, k, f, ki.items(1)));
  update public.sumup_reader_checkouts set checkout_id = 'chk-' || right(f, 2), client_transaction_id = 'ctx-' || right(f, 2) where idempotency_key = f;
 end loop;
 update public.kiosk_checkouts set created_at = now() - interval '3 minutes' where idempotency_key in (v_lost, v_moved);
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert jsonb_array_length(r) = 2 and not (r @> '[{"canHandle":true}]'::jsonb) and not (r @> '[{"unqueryable":true}]'::jsonb), 'queryable: '||r::text;
 -- SumUp "not found" (the Worker records it): not queryable, "Erledigt" allowed; still pending, never "not paid".
 perform ki.as('service_role', format($q$select public.kiosk_checkout_gone_v1(%L,%L)::text$q$, k, v_lost));
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r @> format('[{"idempotencyKey":"%s","state":"open","unqueryable":true,"canHandle":true}]', v_lost)::jsonb
   and r @> format('[{"idempotencyKey":"%s","unqueryable":false,"canHandle":false}]', v_moved)::jsonb, 'not found: '||r::text;
 assert (select status from public.sumup_reader_checkouts where idempotency_key = v_lost) = 'pending', 'not found turned the payment terminal';
 assert ki.as('kitchen_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t,
   (select id from public.kiosk_checkouts where idempotency_key = v_lost))) = 'true', 'not found cannot be marked';
 -- SumUp not connected any more: not queryable.
 update public.tenant_integrations set status = 'disabled' where tenant_id = t and provider = 'sumup';
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r @> format('[{"idempotencyKey":"%s","unqueryable":true,"canHandle":true}]', v_moved)::jsonb, 'no credentials: '||r::text;
 update public.tenant_integrations set status = 'connected' where tenant_id = t and provider = 'sumup';
 -- The kiosk's Solo unpaired: not queryable, "Erledigt" allowed.
 select reader_id into v_reader from public.kiosk_devices where id = k;
 update public.kiosk_devices set reader_id = null where id = k;
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r @> format('[{"idempotencyKey":"%s","unqueryable":true,"canHandle":true}]', v_moved)::jsonb, 'Solo unpaired: '||r::text;
 assert ki.as('cashier_a', format($q$select public.kiosk_checkout_handled_v1(%L,%L)::text$q$, t,
   (select id from public.kiosk_checkouts where idempotency_key = v_moved))) = 'true', 'unpaired Solo cannot be marked';
 update public.kiosk_devices set reader_id = v_reader where id = k;
 r := ki.as('staff_a', format($q$select public.list_kiosk_checkout_issues_v1(%L)::text$q$, t))::jsonb;
 assert r = '[]'::jsonb, 'left after Erledigt: '||r::text;
 raise notice 'PASS K-12 a kiosk checkout no longer queryable at SumUp: shown as such with Erledigt, never counted as unpaid';
end $$;
