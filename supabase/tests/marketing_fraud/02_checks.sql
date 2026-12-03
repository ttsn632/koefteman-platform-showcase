-- Fraud signals and reward eligibility (202610241501, docs/BETRUGSSIGNALE.md) on the promotions fixtures
-- (../promotions/01_fixtures.sql): owner 91, staff 92 and kitchen 93 of tenant A, owner 94 of tenant B; shop accounts
-- U1-U4 of A. Each block creates its accounts, orders and promotions, checks and rolls back (sqlstate PT000), so every
-- block starts from the fixtures; it raises on failure and prints PASS on success.
-- mf.account(key, e-mail, phone) signs a new shop account up like the shop does (ensure_customer_account) and returns
-- its customer id; mf.api(ip) / mf.no_api() make the session a PostgREST request from that address or a direct one.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema mf;
grant usage on schema mf to anon, authenticated, service_role;
create function mf.u(text) returns uuid language sql immutable as $$ select ('c3000000-0000-4000-8005-0000000000' || $1)::uuid $$;
create function mf.api(p_ip text) returns void language sql as $$
 select set_config('request.headers', jsonb_build_object('user-agent', 'test', 'cf-connecting-ip', p_ip)::text, false) $$;
create function mf.no_api() returns void language sql as $$ select set_config('request.headers', '', false) $$;
create function mf.account(p_key text, p_email text, p_phone text default null, p_tenant uuid default pt.t('a')) returns uuid
language plpgsql as $$ declare v public.customers; begin
 insert into auth.users(id, email, raw_user_meta_data, created_at)
 values (mf.u(p_key), p_email, case when p_phone is null then '{}'::jsonb else jsonb_build_object('phone', p_phone) end, now())
 on conflict (id) do nothing;
 perform pt.as_user(mf.u(p_key));
 v := public.ensure_customer_account(p_tenant);
 return v.id;
end $$;
-- A cash delivery of pt.cart() for the signed-in account (or guest): 'OK:<total>' or 'ERR:<hint or sqlstate>'.
create function mf.deliver(p_email text, p_phone text, p_line1 text, p_postal text, p_context jsonb default '{}') returns text
language plpgsql as $$ declare v jsonb; v_hint text; v_state text; begin
 v := public.create_public_order_secure_v2(pt.t('a'), jsonb_build_object('name', 'Kunde', 'email', p_email, 'phone', p_phone), 'delivery',
   'cash'::public.payment_method, null, jsonb_build_object('address_line1', p_line1, 'postal_code', p_postal, 'city', 'Berlin'), pt.cart(), p_context);
 if v ? 'orderId' then return 'OK:' || (v ->> 'totalCents'); end if;
 return 'ERR:' || coalesce(v ->> 'hint', v ->> 'code');
exception when others then
 get stacked diagnostics v_hint = pg_exception_hint, v_state = returned_sqlstate;
 return 'ERR:' || coalesce(nullif(v_hint, ''), v_state);
end $$;
-- The account's newest review, and the reason a promotion (by label) was not applied in the account's quote.
create function mf.review(p_customer uuid) returns public.marketing_fraud_reviews language sql stable as $$
 select * from public.marketing_fraud_reviews where customer_id = p_customer order by created_at desc limit 1 $$;
create function mf.quote_reason(p_label text, p_context jsonb default '{}') returns text language sql as $$
 select coalesce(pt.reason(pt.quote(pt.t('a'), p_context, pt.cart()), p_label), 'applied') $$;
-- 'OK' or '<sqlstate>:<message>' of a statement.
create function mf.try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_sql; return 'OK';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ':' || v_message;
end $$;
grant execute on all functions in schema mf to anon, authenticated, service_role;

-- MF-01 grants: the tables are closed to clients (the key even to the service role); the internal functions are not
-- callable by clients; the Prüfliste RPCs are for signed-in members (checked inside), the Worker's for the service role.
do $$ declare t text; f text; begin
  foreach t in array array['marketing_fraud_signals', 'marketing_fraud_reviews', 'marketing_fraud_settings', 'marketing_fraud_secret',
      'disposable_email_domains'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), 'RLS off: ' || t;
    foreach f in array array['select', 'insert', 'update', 'delete'] loop
      assert not has_table_privilege('anon', 'public.' || t, f) and not has_table_privilege('authenticated', 'public.' || t, f), t || ' ' || f;
    end loop;
  end loop;
  assert not has_table_privilege('service_role', 'public.marketing_fraud_secret', 'select'), 'the service role reads the key';
  assert has_table_privilege('service_role', 'public.marketing_fraud_signals', 'select'), 'the service role cannot read signals';
  foreach f in array array['public.fraud_email_key(text)', 'public.fraud_address_key(jsonb)', 'public.is_disposable_email(text)',
      'public.marketing_fraud_hash(uuid,text,text)', 'public.marketing_fraud_client_connection()',
      'public.reward_phone_verified(uuid,uuid)', 'public.purge_marketing_fraud_v1()',
      'public.record_marketing_fraud_signal(uuid,text,uuid,uuid,uuid,text,text,jsonb,text,text)', 'public.reward_eligibility_v1(uuid,uuid,jsonb)',
      'public.cart_reward_reason(uuid,uuid,jsonb)', 'public.open_marketing_fraud_review(uuid,uuid,uuid,text,jsonb,jsonb)',
      'public.record_payment_fingerprint_v1(text,text,text)', 'public.marketing_fraud_settings_json(uuid)',
      'public.marketing_fraud_review_matches(public.marketing_fraud_reviews)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'client calls ' || f;
  end loop;
  foreach f in array array['public.record_payment_fingerprint_v1(text,text,text)', 'public.purge_marketing_fraud_v1()',
      'public.reward_eligibility_v1(uuid,uuid,jsonb)'] loop
    assert has_function_privilege('service_role', f, 'execute'), 'service role cannot call ' || f;
  end loop;
  foreach f in array array['public.get_marketing_fraud_v1(uuid,text,integer,integer)', 'public.decide_marketing_fraud_review_v1(uuid,uuid,text,text,text)',
      'public.set_marketing_fraud_settings_v1(uuid,jsonb,text)'] loop
    assert not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), 'grants of ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  end loop;
  raise notice 'PASS MF-01 tables closed to clients (key closed to the service role too), internal functions not callable, Prüfliste RPCs for members, Worker RPCs for the service role';
end $$;

-- MF-02 normalising: one mailbox one key (case, +tag, Gmail dots and googlemail.com), one address one key (ß, umlauts,
-- "Str."), throwaway domains and their subdomains.
do $$ begin
  assert public.fraud_email_key(' Max.Muster+Promo@GoogleMail.com ') = 'maxmuster@gmail.com', public.fraud_email_key(' Max.Muster+Promo@GoogleMail.com ');
  assert public.fraud_email_key('max.muster+x@web.de') = 'max.muster@web.de', 'plus tag elsewhere';
  assert public.fraud_email_key('kein-at') is null and public.fraud_email_key('+x@web.de') is null and public.fraud_email_key(null) is null, 'invalid e-mail';
  assert public.fraud_address_key('{"address_line1":"Hauptstraße 5","postal_code":"10115"}') = '10115:hauptstr5'
    and public.fraud_address_key('{"address_line1":" hauptstr. 5 ","postal_code":" 10115"}') = '10115:hauptstr5', 'street spellings';
  assert public.fraud_address_key('{"address_line1":"Müllerstrasse 3a","postal_code":"10115","address_line2":"3. OG"}') = '10115:muellerstr3a', 'umlaut, second line ignored';
  assert public.fraud_address_key('{"address_line1":"","postal_code":"10115"}') is null and public.fraud_address_key(null) is null
    and public.fraud_address_key('"Hauptstraße 5"') is null, 'incomplete address';
  assert public.is_disposable_email('x@mailinator.com') and public.is_disposable_email('X@EU.Mailinator.com') and not public.is_disposable_email('x@gmail.com')
    and not public.is_disposable_email('x@notmailinator.com') and not public.is_disposable_email(null), 'disposable domains';
  raise notice 'PASS MF-02 e-mail (case, +tag, Gmail dots, googlemail), address (ß, umlauts, Str., second line) and throwaway domains are normalised';
end $$;

-- MF-03 HMACs only: every stored value is a 32-byte HMAC, no text column holds a value, the same value hashes
-- differently in another tenant; the fixtures' registrations and orders have their signals.
do $$ begin
  assert (select array_agg(column_name::text order by column_name::text) from information_schema.columns
    where table_schema = 'public' and table_name = 'marketing_fraud_signals' and data_type = 'text') = '{kind}', 'a text column besides kind';
  assert (select count(*) from public.marketing_fraud_signals where tenant_id = pt.t('a') and kind = 'registration') = 4, 'fixture registrations';
  assert (select count(*) from public.marketing_fraud_signals where tenant_id = pt.t('a') and kind = 'order') = 3, 'fixture orders';
  assert not exists (select 1 from public.marketing_fraud_signals where octet_length(email_hash) <> 32 or octet_length(phone_hash) <> 32
    or octet_length(address_hash) <> 32 or octet_length(connection_hash) <> 32 or octet_length(payment_hash) <> 32), 'not an HMAC';
  assert public.marketing_fraud_hash(pt.t('a'), 'email', 'a@b.de') = public.marketing_fraud_hash(pt.t('a'), 'email', 'a@b.de')
    and public.marketing_fraud_hash(pt.t('a'), 'email', 'a@b.de') <> public.marketing_fraud_hash(pt.t('b'), 'email', 'a@b.de')
    and public.marketing_fraud_hash(pt.t('a'), 'email', 'a@b.de') <> public.marketing_fraud_hash(pt.t('a'), 'phone', 'a@b.de'), 'hash scope';
  assert public.marketing_fraud_hash(pt.t('a'), 'email', '') is null and public.marketing_fraud_hash(pt.t('a'), 'email', null) is null, 'empty value hashed';
  assert (select expires_at - created_at from public.marketing_fraud_signals where tenant_id = pt.t('a') limit 1) = interval '90 days', 'default retention';
  raise notice 'PASS MF-03 only 32-byte HMACs scoped by tenant and field are stored; fixture registrations and orders have signals for 90 days';
end $$;

-- MF-04 registration: the shop's first ensure_customer_account stores e-mail, phone and connection; a second account
-- from the same connection is held (account_match, connection_match), the third within 24 hours is a
-- registration_cluster; another connection, a repeated sign-in, a direct session and a Worker (service role) add none.
do $$ declare c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; r public.marketing_fraud_reviews; begin
  begin
    perform mf.api('203.0.113.7');
    c1 := mf.account('11', 'r1@example.invalid', '0151 2000011');
    assert (select count(*) from public.marketing_fraud_signals where customer_id = c1 and kind = 'registration' and connection_hash is not null
      and email_hash is not null and phone_hash is not null) = 1, 'registration signal';
    assert mf.review(c1) is null, 'the first account is held';
    c2 := mf.account('12', 'r2@example.invalid', '0151 2000012');
    r := mf.review(c2);
    assert r.reason = 'account_match' and r.signals = '{connection_match}' and r.status = 'open' and r.expires_at > now() + interval '89 days', 'second account ' || row_to_json(r)::text;
    c3 := mf.account('13', 'r3@example.invalid', '0151 2000013');
    r := mf.review(c3);
    assert r.reason = 'registration_cluster' and r.details = '{"registrations": 3, "windowHours": 24}'::jsonb, 'third account ' || row_to_json(r)::text;
    perform mf.account('11', 'r1@example.invalid');
    assert (select count(*) from public.marketing_fraud_signals where customer_id = c1) = 1, 'a repeated sign-in adds a signal';
    perform mf.api('198.51.100.9');
    c4 := mf.account('14', 'r4@example.invalid', '0151 2000014');
    assert mf.review(c4) is null, 'another connection is held';
    perform mf.no_api();
    c5 := mf.account('15', 'r5@example.invalid');
    assert (select connection_hash is null and phone_hash is null from public.marketing_fraud_signals where customer_id = c5), 'direct session connection';
    perform mf.api('203.0.113.7');
    perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
    assert public.marketing_fraud_client_connection() is null, 'a Worker request has a connection';
    perform pt.as_user(c1);
    assert public.marketing_fraud_client_connection() = '203.0.113.7', 'the shop request has none';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-04 registrations store e-mail, phone and connection once; a second account on one connection is held, the third in 24 h is a registration cluster; Worker and direct sessions have no connection';
end $$;

-- MF-05 eligibility in the price run, for a promotion for new customers (automatic 20 % and the coupon WILLKOMMEN):
-- an alias of another account's e-mail, another account's phone, another order's delivery address in another spelling
-- and a throwaway domain take it away (not_new_customer; the order answers coupon_not_available), each before the old
-- rule would; a cancelled order no longer counts; a clean account still gets it.
do $$ declare v_c uuid; n0 uuid; n1 uuid; n2 uuid; n3 uuid; n4 uuid; n5 uuid; n6 uuid; r public.marketing_fraud_reviews; begin
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    v_c := pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 500, '{"audience": "new_customers"}'); perform pt.code(v_c, 'WILLKOMMEN');
    n0 := mf.account('20', 'n0@example.invalid', '0151 3000020');
    n1 := mf.account('21', 'max.muster@gmail.com', '0151 3000021');
    assert mf.quote_reason('Neu 20') = 'applied', 'n1 is new';
    assert mf.deliver('max.muster@gmail.com', '0151 3000021', 'Hauptstraße 5', '10115', '{"couponCode":"WILLKOMMEN"}') = 'OK:1500', 'n1 first order';
    -- An alias of n1's Gmail address.
    n2 := mf.account('22', 'Max.Muster+neu@googlemail.com', '0151 3000022');
    r := mf.review(n2);
    assert r.reason = 'account_match' and r.signals = '{email_match}', 'alias account ' || row_to_json(r)::text;
    assert mf.quote_reason('Neu 20') = 'not_new_customer' and mf.quote_reason('Willkommen', '{"couponCode":"WILLKOMMEN"}') = 'not_new_customer', 'alias quote';
    assert mf.deliver('Max.Muster+neu@googlemail.com', '0151 3000022', 'Andere Str. 1', '10119', '{"couponCode":"WILLKOMMEN"}') = 'ERR:coupon_not_available', 'alias order';
    -- n0's phone (n0 never ordered, so the old rule does not see it).
    n3 := mf.account('23', 'n3@example.invalid');
    assert mf.review(n3) is null and mf.quote_reason('Neu 20') = 'applied', 'n3 registers clean, the quote knows no phone';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'n3@example.invalid', '+49 151 3000020') = 'ERR:coupon_not_available', 'phone order';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'n3@example.invalid', '+49 151 3000020') = 'OK:1750', 'automatic one is left out, the order is placed';
    r := mf.review(n3);
    assert r.reason = 'order_match' and r.signals = '{phone_match}' and r.order_id is not null, 'the order puts n3 into the Prüfliste ' || row_to_json(r)::text;
    -- n1's delivery address, spelled differently.
    n4 := mf.account('24', 'n4@example.invalid');
    assert mf.deliver('n4@example.invalid', '0151 3000024', 'hauptstr. 5', '10115', '{"couponCode":"WILLKOMMEN"}') = 'ERR:coupon_not_available', 'address order';
    -- A throwaway address.
    n5 := mf.account('25', 'neu@mailinator.com');
    assert (mf.review(n5)).signals = '{disposable_email}' and mf.quote_reason('Neu 20') = 'not_new_customer', 'throwaway account';
    -- A clean account.
    n6 := mf.account('26', 'n6@example.invalid', '0151 3000026');
    assert mf.deliver('n6@example.invalid', '0151 3000026', 'Neue Straße 9', '10119', '{"couponCode":"WILLKOMMEN"}') = 'OK:1250', 'clean account';
    -- n1's order cancelled: its address no longer counts for n4.
    update public.orders set status = 'cancelled' where customer_id = n1;
    perform pt.as_user(mf.u('24'));
    assert mf.deliver('n4@example.invalid', '0151 3000024', 'hauptstr. 5', '10115', '{"couponCode":"WILLKOMMEN"}') = 'OK:1500', 'cancelled order';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS MF-05 a Gmail alias, another account''s phone, another order''s address (other spelling) and a throwaway domain lose the new-customer benefit (coupon_not_available); cancelled orders do not count; clean accounts keep it';
end $$;

-- MF-06 held and the Prüfliste: an account on another account's connection is held (reward_review in quote and order);
-- the owner sees it with whom it matches and by what (never a value), releases it (benefit applies), blocks it (never)
-- or opens it again; decisions are audited; wrong input, other roles and tenants are refused.
do $$ declare h1 uuid; h2 uuid; v jsonb; v_id uuid; v_c uuid; begin
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    v_c := pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 500, '{"audience": "new_customers"}'); perform pt.code(v_c, 'WILLKOMMEN');
    perform mf.api('203.0.113.50');
    h1 := mf.account('31', 'h1@example.invalid', '0151 4000031');
    h2 := mf.account('32', 'h2@example.invalid', '0151 4000032');
    assert mf.quote_reason('Neu 20') = 'reward_review', 'held quote';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'h2@example.invalid', '0151 4000032') = 'ERR:coupon_reward_review', 'held order';
    perform pt.as_user(pt.u('91'));
    v := public.get_marketing_fraud_v1(pt.t('a'));
    assert v -> 'counts' = '{"open": 1, "approved": 0, "rejected": 0}'::jsonb and (v ->> 'canEdit')::boolean and not (v ->> 'hasMore')::boolean, 'counts ' || v::text;
    v_id := (v -> 'reviews' -> 0 ->> 'id')::uuid;
    assert v -> 'reviews' -> 0 -> 'customer' ->> 'id' = h2::text and v -> 'reviews' -> 0 ->> 'reason' = 'account_match'
      and v -> 'reviews' -> 0 -> 'signals' = '["connection_match"]'::jsonb, 'review ' || v::text;
    assert v -> 'reviews' -> 0 -> 'matches' -> 0 ->> 'customerId' = h1::text and v -> 'reviews' -> 0 -> 'matches' -> 0 -> 'kinds' = '["connection"]'::jsonb
      and jsonb_array_length(v -> 'reviews' -> 0 -> 'matches') = 1, 'matches ' || v::text;
    assert position('\x' in v::text) = 0 and position('203.0.113' in v::text) = 0 and position('4000032' in v::text) = 0, 'a value in the answer';
    v := public.decide_marketing_fraud_review_v1(pt.t('a'), v_id, 'approved', '  Mitbewohner, bekannt ', 'admin_ui');
    assert v -> 'counts' = '{"open": 0, "approved": 1, "rejected": 0}'::jsonb and v -> 'reviews' -> 0 ->> 'note' = 'Mitbewohner, bekannt'
      and v -> 'reviews' -> 0 ->> 'expiresAt' is null, 'approved ' || v::text;
    assert (select count(*) from public.tenant_admin_audit_events where action = 'fraud_review.decided' and target = v_id::text
      and previous ->> 'status' = 'open' and next ->> 'status' = 'approved' and source = 'admin_ui') = 1, 'audit';
    perform public.decide_marketing_fraud_review_v1(pt.t('a'), v_id, 'approved', 'Mitbewohner, bekannt', 'admin_ui');
    assert (select count(*) from public.tenant_admin_audit_events where action = 'fraud_review.decided') = 1, 'unchanged decision audited';
    perform pt.as_user(mf.u('32'));
    assert mf.quote_reason('Neu 20') = 'applied' and public.reward_eligibility_v1(pt.t('a'), h2) = '{"status": "eligible", "reasons": ["approved"]}'::jsonb, 'released';
    perform pt.as_user(pt.u('91'));
    perform public.decide_marketing_fraud_review_v1(pt.t('a'), v_id, 'rejected', null, 'api');
    perform pt.as_user(mf.u('32'));
    assert mf.quote_reason('Neu 20') = 'not_new_customer', 'blocked';
    perform pt.as_user(pt.u('91'));
    v := public.decide_marketing_fraud_review_v1(pt.t('a'), v_id, 'open', null, 'ai');
    assert v -> 'reviews' -> 0 ->> 'status' = 'open' and v -> 'reviews' -> 0 ->> 'decidedAt' is null, 'reopened';
    perform pt.as_user(mf.u('32'));
    assert mf.quote_reason('Neu 20') = 'reward_review', 'held again';
    perform pt.as_user(pt.u('91'));
    assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''a''), %L, ''maybe'', null, ''admin_ui'')', v_id)) like '22023:%', 'bad status';
    assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''a''), %L, ''approved'', repeat(''x'', 501), ''admin_ui'')', v_id)) like '22023:%', 'long note';
    assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''a''), %L, ''approved'', null, ''shop'')', v_id)) like '22023:%', 'bad source';
    assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''a''), %L, ''approved'', null, ''admin_ui'')', gen_random_uuid())) like 'P0002:%', 'unknown review';
    assert mf.try('select public.get_marketing_fraud_v1(pt.t(''a''), ''later'')') like '22023:%'
      and mf.try('select public.get_marketing_fraud_v1(pt.t(''a''), ''open'', 0)') like '22023:%', 'bad filter';
    assert jsonb_array_length(public.get_marketing_fraud_v1(pt.t('a'), 'approved') -> 'reviews') = 0
      and jsonb_array_length(public.get_marketing_fraud_v1(pt.t('a'), 'all') -> 'reviews') = 1, 'status filter';
    foreach v_c in array array[pt.u('92'), pt.u('93'), pt.u('94'), mf.u('31')] loop
      perform pt.as_user(v_c);
      assert mf.try('select public.get_marketing_fraud_v1(pt.t(''a''))') like '42501:%', 'reads: ' || v_c;
      assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''a''), %L, ''approved'', null, ''admin_ui'')', v_id)) like '42501:%', 'decides: ' || v_c;
    end loop;
    perform pt.as_user(pt.u('94'));
    assert mf.try(format('select public.decide_marketing_fraud_review_v1(pt.t(''b''), %L, ''approved'', null, ''admin_ui'')', v_id)) like 'P0002:%', 'other tenant review';
    assert jsonb_array_length(public.get_marketing_fraud_v1(pt.t('b')) -> 'reviews') = 0, 'B sees A''s review';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-06 a shared connection holds the benefit (reward_review); the Prüfliste shows whom and by what kind it matches, never a value; release, block and reopen work and are audited; others are refused';
end $$;

-- MF-07 settings and retention (F3, fixed): signals 90 days; the connection check is the only setting (on by default);
-- the owner switches it (validated, audited once per change), staff cannot; without it a shared connection holds
-- nothing; expired signals never match and are purged.
do $$ declare v jsonb; n1 uuid; n2 uuid; begin
  begin
    perform pt.as_user(pt.u('91'));
    v := public.get_marketing_fraud_v1(pt.t('a'));
    assert v -> 'settings' = '{"connectionCheck": true}'::jsonb, 'defaults ' || v::text;
    assert mf.try('select public.set_marketing_fraud_settings_v1(pt.t(''a''), null, ''admin_ui'')') like '22023:%'
      and mf.try('select public.set_marketing_fraud_settings_v1(pt.t(''a''), ''{}'', ''admin_ui'')') like '22023:%'
      and mf.try('select public.set_marketing_fraud_settings_v1(pt.t(''a''), ''{"connectionCheck": "nein"}'', ''admin_ui'')') like '22023:%'
      and mf.try('select public.set_marketing_fraud_settings_v1(pt.t(''a''), ''{"connectionCheck": false, "retentionDays": 30}'', ''admin_ui'')') like '22023:%', 'invalid values';
    v := public.set_marketing_fraud_settings_v1(pt.t('a'), '{"connectionCheck": false}', 'admin_ui');
    assert v -> 'settings' = '{"connectionCheck": false}'::jsonb, 'saved ' || v::text;
    perform public.set_marketing_fraud_settings_v1(pt.t('a'), '{"connectionCheck": false}', 'admin_ui');
    assert (select count(*) from public.tenant_admin_audit_events where action = 'fraud_settings.updated' and target = pt.t('a')::text
      and previous = '{"connectionCheck": true}'::jsonb and next = '{"connectionCheck": false}'::jsonb) = 1
      and (select count(*) from public.tenant_admin_audit_events where action = 'fraud_settings.updated') = 1, 'audited once';
    perform pt.as_user(pt.u('92'));
    assert mf.try('select public.set_marketing_fraud_settings_v1(pt.t(''a''), ''{"connectionCheck": true}'', ''admin_ui'')') like '42501:%', 'staff';
    perform mf.api('203.0.113.70');
    n1 := mf.account('41', 'k1@example.invalid');
    n2 := mf.account('42', 'k2@example.invalid');
    assert mf.review(n2) is null and public.reward_eligibility_v1(pt.t('a'), n2) ->> 'status' = 'eligible', 'held without the connection check';
    assert (select expires_at - created_at from public.marketing_fraud_signals where customer_id = n2) = interval '90 days', 'new signals 90 days';
    perform pt.as_user(pt.u('91'));
    perform public.set_marketing_fraud_settings_v1(pt.t('a'), '{"connectionCheck": true}', 'admin_ui');
    assert (select count(*) from public.tenant_admin_audit_events where action = 'fraud_settings.updated') = 2, 'switched on again';
    perform pt.as_user(mf.u('42'));
    assert public.reward_eligibility_v1(pt.t('a'), n2) = '{"status": "held", "reasons": ["connection_match"]}'::jsonb, 'checked again';
    -- Expired signals: n1's address no longer matches; the purge removes them.
    perform mf.no_api();
    perform pt.as_user(mf.u('41'));
    assert mf.deliver('k1@example.invalid', '0151 8000041', 'Ablaufweg 1', '10119') like 'OK:%', 'k1 order';
    perform pt.as_user(mf.u('42'));
    assert public.reward_eligibility_v1(pt.t('a'), n2, jsonb_build_object('address', '{"address_line1":"Ablaufweg 1","postal_code":"10119"}'::jsonb)) ->> 'status' = 'ineligible', 'live match';
    update public.marketing_fraud_signals set expires_at = now() - interval '1 second' where customer_id = n1;
    assert public.reward_eligibility_v1(pt.t('a'), n2, jsonb_build_object('address', '{"address_line1":"Ablaufweg 1","postal_code":"10119"}'::jsonb)) ->> 'status' = 'eligible', 'expired match';
    v := to_jsonb(public.purge_marketing_fraud_v1());
    assert not exists (select 1 from public.marketing_fraud_signals where customer_id = n1),
      'purge ' || v::text || ' ' || (select string_agg(kind || ' ' || expires_at::text || ' ' || now()::text, '; ') from public.marketing_fraud_signals where customer_id = n1);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-07 signals are kept 90 days; the connection check is the only setting, validated, audited once per change and only for owners and admins; without it a shared connection holds nothing; expired signals never match and are purged';
end $$;

-- MF-08 account deletion (F3): the signals stay (account_deleted_at) and catch a new account with the same phone;
-- removing the shop account (auth user) is a deletion too; the review of a deleted account expires within 90 days.
do $$ declare d1 uuid; d2 uuid; d3 uuid; r public.marketing_fraud_reviews; begin
  begin
    d1 := mf.account('51', 'd1@example.invalid', '0151 5000051');
    delete from public.customers where id = d1;
    assert (select count(*) from public.marketing_fraud_signals where customer_id is null and kind = 'registration' and account_deleted_at is not null) = 1, 'kept';
    d2 := mf.account('52', 'd2@example.invalid', '0151 5000051');
    assert (mf.review(d2)).signals = '{phone_match}', 'the deleted account still matches';
    d3 := mf.account('53', 'd3@example.invalid', '0151 5000053');
    delete from auth.users where id = mf.u('53');
    assert (select account_deleted_at is not null from public.marketing_fraud_signals where customer_id = d3), 'auth user removed';
    r := mf.review(d2);
    delete from public.customers where id = d2;
    assert (select customer_id is null and account_deleted_at is not null and expires_at <= now() + interval '90 days'
      from public.marketing_fraud_reviews where id = r.id), 'the review of a deleted account expires';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS MF-08 a deleted account''s signals stay until they expire (90 days) and still match; its review expires too';
end $$;

-- MF-09 payment fingerprints (Worker, service role): stored once per order as HMAC of provider and fingerprint; unknown
-- references answer false, bad input 22023; the same card on another account's new-customer order puts that account into
-- the Prüfliste (payment_match), and the eligibility of that order reports it.
do $$ declare p1 uuid; p2 uuid; v jsonb; o1 uuid; o2 uuid; r public.marketing_fraud_reviews; begin
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    p1 := mf.account('61', 'p1@example.invalid');
    v := pt.place(pt.t('a'), pt.cart(), '{}', 'p1@example.invalid', '0151 6000061', 'stripe');
    o1 := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 1400, 'p1 gets it ' || v::text;
    insert into public.checkout_attempts(order_id, tenant_id, provider, status, amount_cents, currency, provider_account, provider_reference)
    values (o1, pt.t('a'), 'stripe', 'paid', 1400, 'EUR', 'acct_promo_a', 'cs_test_p1')
    on conflict (order_id) do update set provider_reference = excluded.provider_reference;
    assert public.record_payment_fingerprint_v1('stripe', 'cs_test_p1', 'fpCard111') and public.record_payment_fingerprint_v1('stripe', 'cs_test_p1', 'fpCard111'), 'recorded';
    assert (select count(*) from public.marketing_fraud_signals where order_id = o1 and kind = 'payment' and payment_hash is not null) = 1, 'once per order';
    assert not public.record_payment_fingerprint_v1('stripe', 'cs_unknown', 'fpCard111'), 'unknown reference';
    assert mf.try('select public.record_payment_fingerprint_v1(''stripe'', ''cs_test_p1'', ''a b'')') like '22023:%'
      and mf.try('select public.record_payment_fingerprint_v1(''cash'', ''cs_test_p1'', ''fp'')') like '22023:%', 'bad input';
    p2 := mf.account('62', 'p2@example.invalid');
    v := pt.place(pt.t('a'), pt.cart(), '{}', 'p2@example.invalid', '0151 6000062', 'stripe');
    o2 := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 1400, 'p2 gets it before paying ' || v::text;
    insert into public.checkout_attempts(order_id, tenant_id, provider, status, amount_cents, currency, provider_account, provider_reference)
    values (o2, pt.t('a'), 'stripe', 'paid', 1400, 'EUR', 'acct_promo_a', 'cs_test_p2')
    on conflict (order_id) do update set provider_reference = excluded.provider_reference;
    assert public.record_payment_fingerprint_v1('stripe', 'cs_test_p2', 'fpCard111'), 'p2 card';
    r := mf.review(p2);
    assert r.reason = 'payment_match' and r.order_id = o2 and r.signals = '{payment_match}', 'payment review ' || row_to_json(r)::text;
    assert public.reward_eligibility_v1(pt.t('a'), p2, jsonb_build_object('orderId', o2)) -> 'reasons' ? 'payment_match', 'eligibility of the order';
    assert public.marketing_fraud_hash(pt.t('a'), 'payment', 'stripe:fp1') <> public.marketing_fraud_hash(pt.t('a'), 'payment', 'paypal:fp1'), 'provider scope';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS MF-09 payment fingerprints are stored once per order; the same card on another account''s new-customer order puts it into the Prüfliste';
end $$;

-- MF-10 referral claims (C1): referrer and invitee must not match on any signal, the connection included even outside
-- the connection window; record_marketing_fraud_signal stores a referral claim; a bad context is refused.
do $$ declare r1 uuid; r2 uuid; r3 uuid; v_ref uuid := gen_random_uuid(); begin
  begin
    perform mf.api('203.0.113.61');
    r1 := mf.account('71', 'ref1@example.invalid', '0151 7000071');
    update public.marketing_fraud_signals set created_at = now() - interval '8 days' where customer_id = r1;
    perform mf.api('203.0.113.62');
    r2 := mf.account('72', 'ref2@example.invalid', '0151 7000072');
    assert public.reward_eligibility_v1(pt.t('a'), r2, jsonb_build_object('relatedCustomerId', r1, 'purpose', 'referral')) ->> 'status' = 'eligible', 'clean invitee';
    perform mf.api('203.0.113.61');
    r3 := mf.account('73', 'ref3@example.invalid', '0151 7000073');
    assert mf.review(r3) is null, 'outside the connection window nobody is held';
    assert public.reward_eligibility_v1(pt.t('a'), r3, jsonb_build_object('relatedCustomerId', r1, 'purpose', 'referral'))
      = '{"status": "ineligible", "reasons": ["referrer_match"]}'::jsonb, 'invitee on the referrer''s connection';
    assert public.record_marketing_fraud_signal(pt.t('a'), 'referral_claim', r3, null, v_ref, 'ref3@example.invalid', null, null, '203.0.113.61') is not null, 'no claim id';
    assert exists (select 1 from public.marketing_fraud_signals where kind = 'referral_claim' and reference_id = v_ref and customer_id = r3), 'claim stored';
    assert mf.try(format('select public.reward_eligibility_v1(pt.t(''a''), %L, ''{"relatedCustomerId": "x"}'')', r3)) like '22023:%', 'bad context';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-10 referrer and invitee must not match, the connection included outside its window; referral claims are stored';
end $$;

-- MF-11 the hooks never block: with signals failing to store, registration and orders still work; the phone
-- verification hook (kp-sms-verify) makes an unverified account ineligible once it answers false.
do $$ declare b1 uuid; begin
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    alter table public.marketing_fraud_signals add constraint mf_test_fail check (false) not valid;
    b1 := mf.account('81', 'b1@example.invalid', '0151 8000081');
    assert b1 is not null and pt.try_place(pt.t('a'), pt.cart(), '{}', 'b1@example.invalid', '0151 8000081') = 'OK:1400', 'blocked by a failing hook';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    create or replace function public.reward_phone_verified(p_tenant_id uuid, p_customer_id uuid) returns boolean
    language sql stable set search_path = public, pg_temp as $f$ select false $f$;
    b1 := mf.account('82', 'b2@example.invalid');
    assert mf.quote_reason('Neu 20') = 'not_new_customer'
      and public.reward_eligibility_v1(pt.t('a'), b1) -> 'reasons' ? 'phone_unverified', 'unverified phone';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS MF-11 a failing signal never blocks registration or order; an unverified phone (verification hook) makes the account ineligible';
end $$;

-- MF-12 tenant isolation: the same phone in tenant B matches nothing of A, and A's signals stay A's.
do $$ declare b uuid; begin
  begin
    b := mf.account('91', 'iso@example.invalid', '0151 1000001', pt.t('b'));
    assert public.reward_eligibility_v1(pt.t('b'), b) ->> 'status' = 'eligible', 'U1''s phone in B';
    assert public.reward_eligibility_v1(pt.t('a'), null, '{"phone": "0151 1000001"}') -> 'reasons' ? 'phone_match', 'U1''s phone in A';
    assert not exists (select 1 from public.marketing_fraud_signals a join public.marketing_fraud_signals s on s.phone_hash = a.phone_hash
      where a.tenant_id = pt.t('a') and s.tenant_id = pt.t('b')), 'a hash shared across tenants';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS MF-12 tenants never share a match';
end $$;

-- MF-13 a shared connection (CGNAT, shared WLAN) after registration: C registers clean; a neighbour (own account, registered elsewhere) orders from the same
-- connection; C's quote is held (reward_review) and opens one Prüfliste entry (reward_hold), however often C asks; C
-- orders at the full price meanwhile, and that order is held; after "Freigeben" the held order is no earlier order, so
-- C's next order gets the new-customer benefit, once.
do $$ declare c uuid; v jsonb; v_c uuid; r public.marketing_fraud_reviews; v_held uuid; begin
  begin
    perform pt.promo(pt.t('a'), 'Neu 20', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    v_c := pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 500, '{"audience": "new_customers"}'); perform pt.code(v_c, 'WILLKOMMEN');
    perform mf.api('203.0.113.80');
    c := mf.account('a1', 'cgnat-c@example.invalid', '0151 9000001');
    assert mf.review(c) is null and mf.quote_reason('Neu 20') = 'applied', 'C registers clean and is new';
    perform mf.api('198.51.100.80');
    perform mf.account('a2', 'nachbar@example.invalid', '0151 9000002');
    perform mf.api('203.0.113.80');
    assert mf.deliver('nachbar@example.invalid', '0151 9000002', 'Nachbarweg 2', '10119') like 'OK:%', 'the neighbour''s order';
    perform pt.as_user(mf.u('a1'));
    assert mf.quote_reason('Neu 20') = 'reward_review', 'C is held by the connection';
    r := mf.review(c);
    assert r.reason = 'reward_hold' and r.status = 'open' and r.signals = '{connection_match}' and r.order_id is null, 'the held quote opens an entry ' || row_to_json(r)::text;
    assert mf.quote_reason('Willkommen', '{"couponCode":"WILLKOMMEN"}') = 'reward_review'
      and (select count(*) from public.marketing_fraud_reviews where customer_id = c) = 1, 'one entry per customer';
    assert mf.deliver('cgnat-c@example.invalid', '0151 9000001', 'Eigene Straße 3', '10119') = 'OK:1750', 'C orders at the full price';
    select id into v_held from public.orders where customer_id = c;
    assert (mf.review(c)).held_order_ids = array[v_held] and (select count(*) from public.marketing_fraud_reviews where customer_id = c) = 1, 'the order is held';
    assert mf.quote_reason('Neu 20') = 'reward_review'
      and mf.quote_reason('Willkommen', '{"couponCode":"WILLKOMMEN"}') = 'reward_review', 'while open the held order is no earlier order';
    perform pt.as_user(pt.u('91'));
    v := public.get_marketing_fraud_v1(pt.t('a'));
    assert exists (select 1 from jsonb_array_elements(v -> 'reviews') e where e ->> 'reason' = 'reward_hold' and e -> 'customer' ->> 'id' = c::text
      and e ->> 'id' = r.id::text), 'the Prüfliste shows it ' || v::text;
    perform public.decide_marketing_fraud_review_v1(pt.t('a'), r.id, 'approved', 'Mobilfunk, bekannt', 'admin_ui');
    perform pt.as_user(mf.u('a1'));
    assert mf.quote_reason('Neu 20') = 'applied', 'released: the held order is no earlier order';
    assert mf.deliver('cgnat-c@example.invalid', '0151 9000001', 'Eigene Straße 3', '10119', '{"couponCode":"WILLKOMMEN"}') = 'OK:1250', 'the next order gets the benefit';
    assert mf.quote_reason('Neu 20') = 'not_new_customer', 'only once';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-13 a held quote opens one Prüfliste entry; orders while it is open are held; after Freigeben the next order gets the new-customer benefit once';
end $$;

-- MF-14 referrals (C1): every claim is a referral_claim signal; a referral reward of an invitee that is not eligible is
-- held with fraud_ reasons (here a throwaway domain); a clean invitee's reward is granted, and the connection of
-- whoever completes the order (staff on the referrer's network) does not count.
do $$ declare v_c uuid; v_ref uuid; v_inv uuid; v_inv2 uuid; v_code text; v jsonb; g public.referral_reward_grants; begin
  begin
    v_c := pt.promo(pt.t('a'), 'Danke', 'coupon', 'amount_off', 500);
    insert into public.referral_settings(tenant_id, is_enabled, referrer_promotion_id) values (pt.t('a'), true, v_c);
    perform mf.api('203.0.113.91');
    v_ref := mf.account('a1', 'werber@example.invalid', '0151 9100001');
    select code into v_code from public.referral_codes where customer_id = v_ref;
    perform mf.api('198.51.100.92');
    v_inv := mf.account('a2', 'neu@mailinator.com');
    assert (public.claim_referral_v1(pt.t('a'), v_code, null) ->> 'claimed')::boolean, 'throwaway invitee claims';
    assert exists (select 1 from public.marketing_fraud_signals s join public.referrals r on r.id = s.reference_id
      where s.kind = 'referral_claim' and s.customer_id = v_inv and r.invitee_customer_id = v_inv and s.connection_hash is not null), 'claim signal';
    v := pt.place(pt.t('a'), pt.cart(), '{}', 'neu@mailinator.com', '0151 9100002');
    update public.orders set status = 'picked_up', payment_status = 'paid' where id = (v ->> 'orderId')::uuid;
    select * into g from public.referral_reward_grants where referral_id = (select id from public.referrals where invitee_customer_id = v_inv);
    assert g.status = 'held' and g.hold_reasons @> '{fraud_disposable_email}', 'throwaway invitee reward ' || row_to_json(g)::text;
    perform mf.api('198.51.100.93');
    v_inv2 := mf.account('a3', 'freund@example.invalid', '0151 9100003');
    assert (public.claim_referral_v1(pt.t('a'), v_code, null) ->> 'claimed')::boolean, 'clean invitee claims';
    v := pt.place(pt.t('a'), pt.cart(), '{}', 'freund@example.invalid', '0151 9100003');
    perform mf.api('203.0.113.91');
    update public.orders set status = 'picked_up', payment_status = 'paid' where id = (v ->> 'orderId')::uuid;
    select * into g from public.referral_reward_grants where referral_id = (select id from public.referrals where invitee_customer_id = v_inv2);
    assert g.status = 'active' and not exists (select 1 from unnest(g.hold_reasons) h where h like 'fraud_%'), 'clean invitee reward ' || row_to_json(g)::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform mf.no_api(); perform pt.as_user(null);
  raise notice 'PASS MF-14 referral claims are signals; a throwaway invitee''s reward is held (fraud_disposable_email); a clean one is granted, also when staff complete the order from the referrer''s network';
end $$;
