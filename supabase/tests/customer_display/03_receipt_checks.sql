-- Digitaler Bon (202611291431_customer_display_receipt_qr.sql). Runs after 02_checks.sql in the same session (cd.*
-- harness of 01_fixtures.sql). Each block raises on failure and prints PASS on success. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Setup: A has a shop domain and an address; a fresh display on Theke theke-rq-01; one paid card sale at that Theke
-- with a name, phone, notes and a line note typed (none of which may ever reach the display or the receipt page).
update public.tenants set domain = 'cd-a.example', address_line1 = 'Hauptstraße 5', postal_code = '61231', city = 'Bad Nauheim'
 where id = 'f3000000-0000-4000-8000-00000000000a';
update public.tenants set domain = 'cd-b.example' where id = 'f3000000-0000-4000-8000-00000000000b';
create temp table rq(name text primary key, value text);
grant select on rq to public;
create function cd.sale(p_actor text, p_tenant text, p_channel text, p_paid boolean) returns jsonb language sql as $$
  select cd.as(p_actor, format($q$select public.create_counter_order_v1(%L,%L,'card','Max Mustermann','0170 1234567','Klingel defekt','[]'::jsonb,
    '[{"name":"Köfte im Brot","unitPriceCents":850,"quantity":2,"taxRate":7,"preparationNote":"für Max"},{"name":"Ayran","unitPriceCents":210,"quantity":1,"taxRate":19}]'::jsonb,
    '{}'::jsonb,%L)::text$q$, p_tenant, p_channel, p_paid))::jsonb;
$$;
create function cd.thanks(p_actor text, p_tenant text, p_counter text, p_order text, p_number text) returns text language sql as $$
  select cd.publish(p_actor, p_tenant, p_counter, jsonb_build_object('phase', 'thanks', 'items', '[]'::jsonb, 'orderNumber', p_number::bigint, 'orderId', p_order));
$$;
create function cd.receipt(p_token text) returns jsonb language sql as $$
  select cd.as('anon', format('select public.get_digital_receipt_v1(%L)::text', p_token))::jsonb;
$$;
create function cd.state(p_counter text) returns jsonb language sql as $$
  select state from public.customer_display_states where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and counter_key = p_counter;
$$;
do $$ declare c text; s jsonb; begin
 perform cd.new_client();
 c := cd.pair('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-01')::jsonb ->> 'code';
 insert into rq values ('display', cd.claim(c) ->> 'token');
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 assert s ->> 'orderId' is not null, 'sale: '||s::text;
 insert into rq values ('order', s ->> 'orderId'), ('number', s ->> 'orderNumber');
 raise notice 'PASS RQ-00 setup: display paired, paid counter sale %', s ->> 'orderNumber';
end $$;

-- RQ-01 privileges: the receipt table is closed; anon executes only the lookup; the link builder is nobody's.
do $$ declare p text; begin
 foreach p in array array['select','insert','update','delete'] loop
  assert not has_table_privilege('anon','public.order_digital_receipts',p), 'anon '||p;
  assert not has_table_privilege('authenticated','public.order_digital_receipts',p), 'authenticated '||p;
 end loop;
 assert has_function_privilege('anon','public.get_digital_receipt_v1(text)','execute'), 'anon cannot look up';
 assert not has_function_privilege('anon','public.customer_display_receipt_url(uuid,uuid,bigint)','execute'), 'anon mints links';
 assert not has_function_privilege('authenticated','public.customer_display_receipt_url(uuid,uuid,bigint)','execute'), 'authenticated mints links';
 assert cd.as('anon', $q$select count(*)::text from public.order_digital_receipts$q$) = 'ERR:42501', 'anon reads receipts';
 raise notice 'PASS RQ-01 privileges: receipts closed, anon only looks up by token';
end $$;

-- RQ-02 "Danke" with the sale's id: the display gets https://<domain>/beleg#<32 characters>, never the order id; the token is
-- stored as SHA-256 only; the same "Danke" again keeps the same link (one row).
do $$ declare v text; s jsonb; r jsonb; url text; tok text; begin
 v := cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-01', (select value from rq where name = 'order'), (select value from rq where name = 'number'));
 assert v = '1', 'publish: '||v;
 r := cd.read((select value from rq where name = 'display'));
 s := r -> 'state';
 url := s ->> 'receiptUrl';
 assert url ~ '^https://cd-a\.example/beleg#[A-Za-z0-9_-]{32}$', 'receipt link: '||s::text;
 assert s ->> 'phase' = 'thanks' and (s ->> 'orderNumber') = (select value from rq where name = 'number'), 'thanks: '||s::text;
 assert not (s ? 'orderId') and r::text !~ (select value from rq where name = 'order'), 'the order id reached the display: '||r::text;
 tok := split_part(url, '#', 2);
 insert into rq values ('token', tok);
 assert (select count(*) from public.order_digital_receipts) = 1, 'receipts: '||(select count(*) from public.order_digital_receipts);
 assert (select token_hash from public.order_digital_receipts) = extensions.digest(tok, 'sha256'), 'hash';
 assert not exists (select 1 from public.order_digital_receipts where token_hash = convert_to(tok, 'UTF8')), 'token stored in clear';
 assert (select order_id::text from public.order_digital_receipts) = (select value from rq where name = 'order'), 'order';
 assert (select expires_at from public.order_digital_receipts) between now() + interval '89 days' and now() + interval '91 days', 'default expiry 90 days';
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-01', (select value from rq where name = 'order'), (select value from rq where name = 'number'));
 assert cd.state('theke-rq-01') ->> 'receiptUrl' = url, 'a repeated "Danke" changed the link';
 assert (select count(*) from public.order_digital_receipts) = 1, 'a repeated "Danke" minted another token';
 raise notice 'PASS RQ-02 receipt link on "Danke", order id dropped, token hashed, stable on repeat';
end $$;

-- RQ-03 token: 192 random bits, not the order id or derived from it; two sales get unrelated tokens.
do $$ declare s jsonb; tok text := (select value from rq where name = 'token'); other text; oid text := (select value from rq where name = 'order'); begin
 assert tok ~ '^[A-Za-z0-9_-]{32}$', 'format';
 assert position(replace(oid, '-', '') in tok) = 0 and tok <> encode(extensions.digest(oid, 'sha256'), 'base64'), 'derived from the order';
 -- Since 202611301802 (kiosk) the link is minted by order_digital_receipt_url, which the display calls for counter sales.
 assert pg_get_functiondef('public.order_digital_receipt_url(uuid,uuid,bigint,public.order_channel)'::regprocedure) ~ 'gen_random_bytes\(24\)', 'not 24 random bytes';
 assert pg_get_functiondef('public.customer_display_receipt_url(uuid,uuid,bigint)'::regprocedure) ~ 'order_digital_receipt_url\(.*''counter''', 'display link not for counter sales only';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-02', s ->> 'orderId', s ->> 'orderNumber');
 other := split_part(cd.state('theke-rq-02') ->> 'receiptUrl', '#', 2);
 assert other ~ '^[A-Za-z0-9_-]{32}$' and other <> tok, 'second token: '||other;
 -- Bits differ in about half the positions (random, not a counter).
 assert (select count(*) from generate_series(1, 32) i where substr(tok, i, 1) <> substr(other, i, 1)) >= 20, 'tokens look related';
 insert into rq values ('order2', s ->> 'orderId'), ('number2', s ->> 'orderNumber');
 raise notice 'PASS RQ-03 token unguessable: 192 random bits, unrelated to the order';
end $$;

-- RQ-04 no link: a link the client sends; no or another order id; another number; another business's order; a phone
-- order; an unpaid sale; an old sale; a cancelled sale; receipts switched off; no shop domain; at most 5 per order.
do $$ declare s jsonb; o text := (select value from rq where name = 'order'); n text := (select value from rq where name = 'number'); i int; begin
 perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03',
   '{"phase":"thanks","orderNumber":5,"items":[],"receiptUrl":"https://evil.example/beleg#Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0"}');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'client link kept';
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', 'not-a-uuid', n);
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'bad id';
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', o, (n::bigint + 1)::text);
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'another number';
 -- A's order id on B's Theke.
 perform cd.thanks('kitchen_b', 'f3000000-0000-4000-8000-00000000000b', 'theke-rq-03', o, n);
 assert not ((select state from public.customer_display_states where tenant_id = 'f3000000-0000-4000-8000-00000000000b' and counter_key = 'theke-rq-03') ? 'receiptUrl'),
   'B got a link to A''s order';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'phone', true);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'phone order';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', false);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'unpaid sale';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 update public.orders set created_at = now() - interval '16 minutes' where id = (s ->> 'orderId')::uuid;
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'old sale';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 update public.orders set status = 'cancelled' where id = (s ->> 'orderId')::uuid;
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'cancelled sale';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 insert into public.customer_display_settings(tenant_id, receipt_qr) values ('f3000000-0000-4000-8000-00000000000a', false);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'switched off';
 update public.customer_display_settings set receipt_qr = true where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 update public.tenants set domain = null where id = 'f3000000-0000-4000-8000-00000000000a';
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-03', s ->> 'orderId', s ->> 'orderNumber');
 assert not (cd.state('theke-rq-03') ? 'receiptUrl'), 'no domain';
 update public.tenants set domain = 'cd-a.example' where id = 'f3000000-0000-4000-8000-00000000000a';
 -- "Danke" is still shown without a link.
 assert cd.state('theke-rq-03') ->> 'phase' = 'thanks', 'thanks without link';
 -- At most 5 links per order (a new one after idle; the sixth is refused).
 for i in 1..6 loop
  perform cd.publish('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-04', '{"phase":"idle"}');
  perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-04', s ->> 'orderId', s ->> 'orderNumber');
  assert (cd.state('theke-rq-04') ? 'receiptUrl') = (i <= 5), 'link '||i;
 end loop;
 assert (select count(*) from public.order_digital_receipts where order_id = (s ->> 'orderId')::uuid) = 5, 'cap';
 raise notice 'PASS RQ-04 links only for this business''s fresh paid counter sale, never from the client; at most 5';
end $$;

-- RQ-05 the page: lines, totals, VAT per rate, payment, number, date, business; never the customer's name, phone, notes,
-- line notes or ids of customer or account.
do $$ declare r jsonb; d jsonb; begin
 perform cd.new_client();
 r := cd.receipt((select value from rq where name = 'token'));
 assert (r ->> 'ok')::boolean, 'lookup: '||r::text;
 d := r -> 'receipt';
 assert d ->> 'orderNumber' = (select value from rq where name = 'number'), 'number';
 assert d #>> '{business,name}' = 'CD Restaurant A' and d #>> '{business,city}' = 'Bad Nauheim', 'business';
 assert d ->> 'paymentMethod' = 'card' and d ->> 'paymentStatus' = 'paid' and not (d ->> 'cancelled')::boolean, 'payment';
 assert (d ->> 'totalCents')::int = 1910 and jsonb_array_length(d -> 'items') = 2, 'items/total: '||d::text;
 -- The lines of one sale share created_at (one transaction), so their order is not the cart's: find the line by name.
 assert exists (select 1 from jsonb_array_elements(d -> 'items') i
   where i ->> 'name' = 'Köfte im Brot' and (i ->> 'quantity')::int = 2 and (i ->> 'lineTotalCents')::int = 1700), 'line: '||(d -> 'items')::text;
 assert (d #>> '{vatBreakdown,grossCents}')::int = 1910 and jsonb_array_length(d #> '{vatBreakdown,rates}') = 2, 'vat: '||(d -> 'vatBreakdown')::text;
 assert d -> 'cashRegister' = 'null'::jsonb, 'no HelloCash receipt yet';
 assert d ->> 'createdAt' is not null and (d ->> 'expiresAt')::timestamptz > now() + interval '89 days', 'dates';
 assert r::text !~* 'Mustermann|0170|Klingel|für Max|customer|phone|note|email|deliveryAddress|delivery_address|user', 'customer data on the receipt: '||r::text;
 raise notice 'PASS RQ-05 receipt: lines, totals, VAT, payment, number, date; no customer data';
end $$;

-- RQ-06 HelloCash: once booked, the receipt number, test flag, link and TSE lines; after a cancellation "storniert" without link.
do $$ declare d jsonb; o uuid := (select value from rq where name = 'order')::uuid; begin
 perform cd.new_client();
 delete from public.order_receipts where order_id = o;
 insert into public.order_receipts(tenant_id, order_id, provider, kind, status, test_mode, payment_method, external_id, external_number, receipt_url, signature, gross_cents, issued_at)
 values ('f3000000-0000-4000-8000-00000000000a', o, 'hellocash', 'sale', 'issued', true, 'card', '991', '1042', 'https://hellocash.example/r/991',
   '{"qrCodeData":null,"text":null,"lines":[{"label":"TSE-Seriennummer","value":"tse-77"}]}'::jsonb, 1910, now());
 d := cd.receipt((select value from rq where name = 'token')) -> 'receipt';
 assert d #>> '{cashRegister,number}' = '1042' and (d #>> '{cashRegister,testMode}')::boolean and d #>> '{cashRegister,url}' = 'https://hellocash.example/r/991'
   and d #>> '{cashRegister,tse,0,value}' = 'tse-77', 'HelloCash: '||(d -> 'cashRegister')::text;
 update public.orders set status = 'cancelled' where id = o;
 d := cd.receipt((select value from rq where name = 'token')) -> 'receipt';
 assert (d ->> 'cancelled')::boolean and d #> '{cashRegister,url}' = 'null'::jsonb, 'cancelled: '||d::text;
 update public.orders set status = 'confirmed' where id = o;
 raise notice 'PASS RQ-06 HelloCash number, test flag, link and TSE data; cancelled without link';
end $$;

-- RQ-07 not found: malformed, unknown, expired token, suspended business; expired receipts are deleted on the next mint.
do $$ declare tok text := (select value from rq where name = 'token'); s jsonb; begin
 perform cd.new_client();
 assert cd.receipt('nope') ->> 'reason' = 'not_found', 'malformed';
 assert cd.receipt(repeat('A', 32)) ->> 'reason' = 'not_found', 'unknown';
 assert cd.receipt(null) ->> 'reason' = 'not_found', 'null';
 update public.tenants set is_active = false where id = 'f3000000-0000-4000-8000-00000000000a';
 assert cd.receipt(tok) ->> 'reason' = 'not_found', 'suspended business';
 update public.tenants set is_active = true where id = 'f3000000-0000-4000-8000-00000000000a';
 update public.order_digital_receipts set expires_at = now() - interval '1 second' where token_hash = extensions.digest(tok, 'sha256');
 assert cd.receipt(tok) ->> 'reason' = 'not_found', 'expired';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-05', s ->> 'orderId', s ->> 'orderNumber');
 assert not exists (select 1 from public.order_digital_receipts where token_hash = extensions.digest(tok, 'sha256')), 'expired receipt kept';
 -- receipt_days per business.
 update public.customer_display_settings set receipt_days = 7 where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 s := cd.sale('owner_a', 'f3000000-0000-4000-8000-00000000000a', 'counter', true);
 perform cd.thanks('kitchen_a', 'f3000000-0000-4000-8000-00000000000a', 'theke-rq-06', s ->> 'orderId', s ->> 'orderNumber');
 assert (select expires_at from public.order_digital_receipts where order_id = (s ->> 'orderId')::uuid) between now() + interval '6 days' and now() + interval '8 days', 'receipt_days';
 raise notice 'PASS RQ-07 unknown, expired and suspended read nothing; expired receipts deleted; expiry per business';
end $$;

-- RQ-08 rate limit: the 61st lookup from one network within 10 minutes is refused, even with a valid token.
do $$ declare tok text := split_part(cd.state('theke-rq-06') ->> 'receiptUrl', '#', 2); r jsonb; i int; begin
 update cd.client set ip = '203.0.113.61';
 for i in 1..60 loop
  r := cd.receipt(case when i % 2 = 0 then tok else repeat('B', 32) end);
  assert r ->> 'reason' is distinct from 'rate_limited', 'limited at '||i;
 end loop;
 r := cd.receipt(tok);
 assert r ->> 'reason' = 'rate_limited' and (r ->> 'retryAfterSeconds')::int > 0, '61st: '||r::text;
 update cd.client set ip = '203.0.113.62';
 assert (cd.receipt(tok) ->> 'ok')::boolean, 'another network is limited too';
 raise notice 'PASS RQ-08 lookups rate-limited per network';
end $$;

-- RQ-09 sign-up QR code: shown while signup_until lies ahead, never after; none without a URL.
do $$ declare r jsonb; begin
 assert cd.read((select value from rq where name = 'display')) -> 'signup' = 'null'::jsonb, 'signup without settings';
 update public.customer_display_settings set signup_url = 'https://cd-a.example/gewinnspiel', signup_label = 'Konto anlegen & Gewinnspiel-Lose sichern',
   signup_until = now() + interval '1 day' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 r := cd.read((select value from rq where name = 'display'));
 assert r -> 'signup' = '{"url":"https://cd-a.example/gewinnspiel","label":"Konto anlegen & Gewinnspiel-Lose sichern"}'::jsonb, 'signup: '||r::text;
 update public.customer_display_settings set signup_until = now() - interval '1 second' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 assert cd.read((select value from rq where name = 'display')) -> 'signup' = 'null'::jsonb, 'signup after its end';
 begin
  update public.customer_display_settings set signup_url = 'javascript:alert(1)' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
  raise exception 'non-https sign-up URL accepted';
 exception when check_violation then null;
 end;
 raise notice 'PASS RQ-09 sign-up QR code per business, only until its end, https only';
end $$;
