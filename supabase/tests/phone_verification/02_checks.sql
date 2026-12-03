-- Phone verification checks (202610241801, docs/HANDYNUMMER_BESTAETIGUNG.md). Each block checks and rolls back
-- (sqlstate PV000), so every block starts from the fixtures; it raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- PV-01 tables and grants: RLS on, no Data API role reaches the tables; sending is for the service role (the Worker),
-- checking a code for signed-in customers, the status for everyone; the checks for other features are not public.
do $$ declare t text; r text; begin
  foreach t in array array['phone_verification_config','phone_verification_codes'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), 'RLS off: ' || t;
    foreach r in array array['anon','authenticated','service_role'] loop
      assert not has_table_privilege(r, 'public.' || t, 'select') and not has_table_privilege(r, 'public.' || t, 'insert')
        and not has_table_privilege(r, 'public.' || t, 'update') and not has_table_privilege(r, 'public.' || t, 'delete'), r || ' reaches ' || t;
    end loop;
  end loop;
  assert has_function_privilege('service_role', 'public.start_phone_verification_v1(uuid,uuid,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.start_phone_verification_v1(uuid,uuid,text,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.start_phone_verification_v1(uuid,uuid,text,text)', 'execute'), 'start: service role only';
  assert has_function_privilege('service_role', 'public.purge_phone_verification_codes_v1()', 'execute')
    and not has_function_privilege('anon', 'public.purge_phone_verification_codes_v1()', 'execute')
    and not has_function_privilege('authenticated', 'public.purge_phone_verification_codes_v1()', 'execute'), 'purge: service role only';
  assert has_function_privilege('authenticated', 'public.verify_phone_code_v1(uuid,text)', 'execute')
    and not has_function_privilege('anon', 'public.verify_phone_code_v1(uuid,text)', 'execute'), 'verify: signed-in customers only';
  assert has_function_privilege('anon', 'public.get_phone_verification_v1(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.get_phone_verification_v1(uuid)', 'execute'), 'status: public';
  foreach t in array array['public.customer_phone_verified(uuid,uuid)', 'public.customer_reward_phone_ok(uuid,uuid)',
      'public.normalize_mobile_e164(text)', 'public.phone_verification_required()',
      'public.phone_code_hash(uuid,text)', 'public.guard_customer_verified_phone()'] loop
    assert not has_function_privilege('anon', t, 'execute') and not has_function_privilege('authenticated', t, 'execute'), 'callable by a client: ' || t;
  end loop;
  assert has_function_privilege('service_role', 'public.customer_reward_phone_ok(uuid,uuid)', 'execute'), 'reward check for the service role';
  assert not (select required from public.phone_verification_config), 'the switch starts off';
  raise notice 'PASS PV-01 tables have RLS and no Data API access; send for the Worker, verify for customers, status public, feature checks internal; the switch starts off';
end $$;

-- PV-02 numbers: German mobile numbers in every usual spelling become E.164; landlines, foreign, short and odd input
-- become null.
do $$ declare v_case text[]; begin
  foreach v_case slice 1 in array array[
      array['0151 23456789', '+4915123456789'], array['+49 151 23456789', '+4915123456789'], array['0049-151-2345678', '+491512345678'],
      array['+49 (0) 170 1234567', '+491701234567'], array['0176/123.456.78', '+4917612345678'], array['01512 3456789', '+4915123456789']] loop
    assert public.normalize_mobile_e164(v_case[1]) = v_case[2], v_case[1] || ' -> ' || coalesce(public.normalize_mobile_e164(v_case[1]), 'null');
  end loop;
  foreach v_case slice 1 in array array[array['030 1234567'], array['+43 664 1234567'], array['0151 123'], array['0151 234567890123'],
      array['0151 2345abc'], array['+4915123456789 0'], array[''], array[null], array['151 23456789'], array[repeat('0151 ', 20)]] loop
    assert public.normalize_mobile_e164(v_case[1]) is null, coalesce(v_case[1], 'null') || ' accepted';
  end loop;
  raise notice 'PASS PV-02 German mobile numbers in any spelling become E.164; landline, foreign, short, long and odd input is refused';
end $$;

-- PV-03 send: invalid number, guest, a customer of another tenant; a code of 6 digits stored only as an HMAC; a new
-- send replaces the open code and resets its tries.
do $$ declare v jsonb; v2 jsonb; v_row public.phone_verification_codes; begin
  begin
    assert pv.send(pt.t('a'), pt.u('01'), '030 1234567') ->> 'status' = 'invalid_phone', 'landline';
    assert pv.send(pt.t('a'), null, '0151 23456789') ->> 'status' = 'no_customer', 'guest';
    assert pv.send(pt.t('a'), pt.u('05'), '0151 23456789') ->> 'status' = 'no_customer', 'customer of B at A';
    assert pv.send(pt.t('a'), pt.u('91'), '0151 23456789') ->> 'status' = 'no_customer', 'member without customer row';
    v := pv.send(pt.t('a'), pt.u('01'), '0151 23456789');
    assert v ->> 'status' = 'ok' and v ->> 'code' ~ '^[0-9]{6}$' and v ->> 'phone' = '+4915123456789' and v ->> 'tenantName' = 'Promo A'
      and (v ->> 'expiresInSeconds')::int = 600, 'ok ' || v::text;
    select * into v_row from public.phone_verification_codes where customer_id = pt.cu('01');
    assert v_row.phone = '+4915123456789' and v_row.attempts = 0 and v_row.expires_at between now() + interval '9 minutes' and now() + interval '11 minutes'
      and position(convert_to(v ->> 'code', 'UTF8') in v_row.code_hash) = 0 and length(v_row.code_hash) = 32, 'stored as HMAC';
    update public.phone_verification_codes set attempts = 3 where customer_id = pt.cu('01');
    v2 := pv.send(pt.t('a'), pt.u('01'), '0170 1234567');
    select * into v_row from public.phone_verification_codes where customer_id = pt.cu('01');
    assert v_row.phone = '+491701234567' and v_row.attempts = 0 and (select count(*) from public.phone_verification_codes) = 1, 'replaced';
    assert pv.verify(pt.t('a'), pt.u('01'), v ->> 'code') ->> 'status' in ('wrong_code', 'verified') and (v ->> 'code' = v2 ->> 'code'
      or (select verified_phone from public.customers where id = pt.cu('01')) is null), 'the first code is void';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-03 no code for invalid numbers, guests, other tenants'' customers or members; a 6-digit code, stored as HMAC for 10 minutes; a new send replaces it';
end $$;

-- PV-04 verify: a malformed code is not counted, a wrong one is; the right one stores the number (also as contact phone)
-- and removes the code; asking again answers verified; no new code for a confirmed account.
do $$ declare v jsonb; r jsonb; begin
  begin
    v := pv.send(pt.t('a'), pt.u('02'), '0151 23456789');
    assert pv.verify(pt.t('a'), pt.u('02'), '12345') ->> 'status' = 'invalid_code', 'five digits';
    assert pv.verify(pt.t('a'), pt.u('02'), 'abcdef') ->> 'status' = 'invalid_code', 'letters';
    assert (select attempts from public.phone_verification_codes where customer_id = pt.cu('02')) = 0, 'malformed not counted';
    r := pv.verify(pt.t('a'), pt.u('02'), pv.other(v ->> 'code'));
    assert r ->> 'status' = 'wrong_code' and (r ->> 'attemptsLeft')::int = 4, 'wrong ' || r::text;
    assert pv.verify(pt.t('a'), pt.u('01'), v ->> 'code') ->> 'status' = 'no_code', 'U1 cannot use U2''s code';
    r := pv.verify(pt.t('a'), pt.u('02'), ' ' || (v ->> 'code') || ' ');
    assert r ->> 'status' = 'verified' and r ->> 'phone' = '+4915123456789', 'right ' || r::text;
    assert (select verified_phone = '+4915123456789' and phone = '+4915123456789' and phone_verified_at is not null from public.customers where id = pt.cu('02')), 'stored';
    assert not exists (select 1 from public.phone_verification_codes where customer_id = pt.cu('02')), 'code removed';
    assert pv.verify(pt.t('a'), pt.u('02'), '000000') ->> 'status' = 'verified', 'again';
    r := pv.send(pt.t('a'), pt.u('02'), '0170 1234567');
    assert r ->> 'status' = 'already_verified' and r ->> 'phone' = '+4915123456789', 'no second number ' || r::text;
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-04 malformed codes are not counted, wrong ones are; the right code stores the number and removes the code; a confirmed account gets no new code';
end $$;

-- PV-05 the fifth wrong try ends the code; an expired code is gone; the guest cannot verify.
do $$ declare v jsonb; i integer; r jsonb; begin
  begin
    v := pv.send(pt.t('a'), pt.u('03'), '0151 23456789');
    for i in 1..4 loop r := pv.verify(pt.t('a'), pt.u('03'), pv.other(v ->> 'code')); assert (r ->> 'attemptsLeft')::int = 5 - i, 'try ' || i || ' ' || r::text; end loop;
    assert pv.verify(pt.t('a'), pt.u('03'), pv.other(v ->> 'code')) ->> 'status' = 'too_many_attempts', 'fifth';
    assert pv.verify(pt.t('a'), pt.u('03'), v ->> 'code') ->> 'status' = 'no_code', 'the right code after the fifth try';
    v := pv.send(pt.t('a'), pt.u('03'), '0151 23456789', '198.51.100.11');
    update public.phone_verification_codes set expires_at = now() - interval '1 second' where customer_id = pt.cu('03');
    assert pv.verify(pt.t('a'), pt.u('03'), v ->> 'code') ->> 'status' = 'no_code', 'expired';
    perform pt.as_user(null);
    begin perform public.verify_phone_code_v1(pt.t('a'), '123456'); assert false, 'guest verified';
    exception when sqlstate '42501' then null; end;
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-05 five wrong tries end the code, an expired code does not count, a guest cannot verify';
end $$;

-- PV-06 one number, one account per restaurant: refused at the send once confirmed elsewhere, refused at the check when
-- another account confirmed it meanwhile, refused by the index for any other writer; the same number in another
-- restaurant is fine.
do $$ declare v jsonb; begin
  begin
    v := pv.send(pt.t('a'), pt.u('02'), '0151 23456789', '198.51.100.20');
    assert pv.confirm(pt.t('a'), pt.u('01'), '+49 151 23456789', '198.51.100.21') ->> 'status' = 'verified', 'U1 confirms';
    assert pv.send(pt.t('a'), pt.u('03'), '0151-23456789', '198.51.100.22') ->> 'status' = 'phone_taken', 'U3 send';
    assert pv.verify(pt.t('a'), pt.u('02'), v ->> 'code') ->> 'status' = 'phone_taken', 'U2 had a code before U1 confirmed';
    assert (select verified_phone from public.customers where id = pt.cu('02')) is null, 'U2 unconfirmed';
    begin
      update public.customers set verified_phone = '+4915123456789', phone_verified_at = now() where id = pt.cu('04');
      assert false, 'index allowed a second account';
    exception when unique_violation then null; end;
    -- The number rule is platform-wide and already holds three sends of this number.
    delete from public.rate_limit_counters;
    assert pv.confirm(pt.t('b'), pt.u('05'), '0151 23456789', '198.51.100.23') ->> 'status' = 'verified', 'same number at B';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-06 a confirmed number is refused for every other account of the restaurant (send, check, index) and allowed in another restaurant';
end $$;

-- PV-07 rate limits: per account, per number, per client network and platform-wide; a refused send stores no code; a
-- send without client address skips only the network rule.
do $$ declare v jsonb; i integer; begin
  begin
    for i in 1..3 loop assert pv.send(pt.t('a'), pt.u('01'), '0151 2345678' || i, '198.51.100.' || (30 + i)) ->> 'status' = 'ok', 'account ' || i; end loop;
    v := pv.send(pt.t('a'), pt.u('01'), '0151 23456784', '198.51.100.34');
    assert v ->> 'status' = 'rate_limited' and (v ->> 'retryAfterSeconds')::int between 1 and 900, 'account rule ' || v::text;
    assert (select phone from public.phone_verification_codes where customer_id = pt.cu('01')) = '+4915123456783', 'refused send stored nothing';
    for i in 1..3 loop
      assert pv.send(pt.t('a'), (array[pt.u('02'), pt.u('03'), pt.u('04')])[i], '0170 7654321', '198.51.100.' || (40 + i)) ->> 'status' = 'ok', 'number ' || i;
    end loop;
    assert pv.send(pt.t('b'), pt.u('05'), '0170 7654321', '198.51.100.44') ->> 'status' = 'rate_limited', 'number rule across restaurants';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  begin
    for i in 1..6 loop
      assert pv.send(pt.t('a'), (array[pt.u('01'), pt.u('02'), pt.u('03'), pt.u('04'), pt.u('01'), pt.u('02')])[i], '0160 100000' || i, '2001:db8:1:2::' || i) ->> 'status' = 'ok', 'network ' || i;
    end loop;
    assert pv.send(pt.t('a'), pt.u('03'), '0160 1000007', '2001:db8:1:2:ffff::1') ->> 'status' = 'rate_limited', 'network rule (same /64)';
    assert pv.send(pt.t('a'), pt.u('03'), '0160 1000007', null) ->> 'status' = 'ok', 'no address: only the network rule is skipped';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  begin
    update public.rate_limit_rules set max_hits = 2 where tenant_id is null and action = 'phone_code_send' and subject = 'platform';
    assert pv.send(pt.t('a'), pt.u('01'), '0151 11111111', '198.51.100.51') ->> 'status' = 'ok', 'platform 1';
    assert pv.send(pt.t('b'), pt.u('05'), '0151 22222222', '198.51.100.52') ->> 'status' = 'ok', 'platform 2';
    assert pv.send(pt.t('a'), pt.u('02'), '0151 33333333', '198.51.100.53') ->> 'status' = 'rate_limited', 'platform rule';
    assert exists (select 1 from public.rate_limit_denials where action = 'phone_code_send' and subject = 'platform' and tenant_id is null), 'denial counted';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  begin
    update public.rate_limit_rules set max_hits = 4 where tenant_id is null and action = 'phone_code_send' and subject = 'platform';
    for i in 1..3 loop assert pv.send(pt.t('a'), pt.u('01'), '0151 2345678' || i, '198.51.100.' || (70 + i)) ->> 'status' = 'ok', 'sent ' || i; end loop;
    for i in 1..5 loop
      assert pv.send(pt.t('a'), pt.u('01'), '0151 2345678' || i, '198.51.100.' || (80 + i)) ->> 'status' = 'rate_limited', 'account refused ' || i;
    end loop;
    assert pv.send(pt.t('a'), pt.u('02'), '0151 33333333', '198.51.100.91') ->> 'status' = 'ok', 'refused sends left the platform budget';
    assert pv.send(pt.t('a'), pt.u('03'), '0151 44444444', '198.51.100.92') ->> 'status' = 'rate_limited', 'platform rule after four sends';
    assert not exists (select 1 from public.rate_limit_counters c, public.phone_verification_codes p
      where position(convert_to(p.phone, 'UTF8') in c.bucket) > 0), 'no number in the counters';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-07 sends are limited per account, number (across restaurants), network (/64) and platform-wide; refused sends store nothing and do not count platform-wide; no number in the counters';
end $$;

-- PV-08 nobody but the verification writes the confirmed number: not the customer (own row), not a member, not on insert.
do $$ declare v_state text; begin
  begin
    perform pv.confirm(pt.t('a'), pt.u('01'), '0151 23456789');
    perform pt.as_user(pt.u('02'));
    set local role authenticated;
    update public.customers set name = 'Neu Zwei', phone = '0170 1' where id = pt.cu('02');
    begin update public.customers set verified_phone = '+4917012345678', phone_verified_at = now() where id = pt.cu('02'); assert false, 'customer set it';
    exception when sqlstate '42501' then null; end;
    reset role;
    perform pt.as_user(pt.u('01'));
    set local role authenticated;
    begin update public.customers set verified_phone = null, phone_verified_at = null where id = pt.cu('01'); assert false, 'customer cleared it';
    exception when sqlstate '42501' then null; end;
    update public.customers set phone = '0170 2' where id = pt.cu('01');
    reset role;
    assert (select verified_phone = '+4915123456789' and phone = '0170 2' from public.customers where id = pt.cu('01')), 'contact phone editable, confirmed number kept';
    perform pt.as_user(pt.u('91'));
    set local role authenticated;
    begin update public.customers set verified_phone = null, phone_verified_at = null where id = pt.cu('01'); assert false, 'owner cleared it';
    exception when sqlstate '42501' then null; end;
    begin insert into public.customers(tenant_id, name, verified_phone, phone_verified_at) values (pt.t('a'), 'X', '+4917099999999', now()); assert false, 'owner inserted it';
    exception when sqlstate '42501' then assert sqlerrm like '%confirmed mobile number%', 'refused by the guard, not by RLS: ' || sqlerrm; end;
    insert into public.customers(tenant_id, name) values (pt.t('a'), 'Ohne Nummer');
    reset role;
    assert (select name from public.customers where id = pt.cu('02')) = 'Neu Zwei', 'profile edit works';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then reset role;
  end;
  raise notice 'PASS PV-08 the confirmed number cannot be set, changed or cleared by the customer or a member; name and contact phone stay editable';
end $$;

-- PV-09 status for the shop and the checks for other features.
do $$ declare v jsonb; begin
  begin
    perform pt.as_user(null);
    v := public.get_phone_verification_v1(pt.t('a'));
    assert v = jsonb_build_object('required', false, 'verified', false, 'phone', null, 'pendingPhone', null, 'pendingExpiresAt', null), 'guest ' || v::text;
    perform pv.send(pt.t('a'), pt.u('01'), '0151 23456789');
    perform pt.as_user(pt.u('01'));
    v := public.get_phone_verification_v1(pt.t('a'));
    assert v ->> 'pendingPhone' = '+4915123456789' and v ->> 'pendingExpiresAt' is not null and not (v ->> 'verified')::boolean, 'pending ' || v::text;
    perform pt.as_user(pt.u('05'));
    assert public.get_phone_verification_v1(pt.t('a')) ->> 'pendingPhone' is null, 'U5 sees nothing of A';
    assert not public.customer_phone_verified(pt.t('a'), pt.cu('01')) and public.customer_reward_phone_ok(pt.t('a'), pt.cu('01')), 'switch off: reward ok';
    update public.phone_verification_config set required = true;
    assert not public.customer_reward_phone_ok(pt.t('a'), pt.cu('01')), 'switch on: reward needs the number';
    perform pv.verify(pt.t('a'), pt.u('01'), (pv.send(pt.t('a'), pt.u('01'), '0151 23456789', '198.51.100.61') ->> 'code'));
    perform pt.as_user(pt.u('01'));
    v := public.get_phone_verification_v1(pt.t('a'));
    assert v = jsonb_build_object('required', true, 'verified', true, 'phone', '+4915123456789', 'pendingPhone', null, 'pendingExpiresAt', null), 'verified ' || v::text;
    assert public.customer_phone_verified(pt.t('a'), pt.cu('01')) and public.customer_reward_phone_ok(pt.t('a'), pt.cu('01')), 'confirmed: reward ok';
    assert not public.customer_phone_verified(pt.t('b'), pt.cu('01')), 'tenant checked';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-09 the shop sees the switch, its own pending code and confirmed number; customer_phone_verified and customer_reward_phone_ok follow the switch and the tenant';
end $$;

-- PV-10 new-customer promotions: unchanged while the switch is off; with it on, an account without confirmed number gets
-- needs_verified_phone (quote and order, also for a coupon); once confirmed it gets the promotion, unless the confirmed
-- number placed an earlier order (also as a guest); offers for everyone are unaffected.
do $$ declare v jsonb; v_c uuid; begin
  begin
    perform pt.promo(pt.t('a'), 'Neukunden 20 %', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    perform pt.promo(pt.t('a'), 'Alle 1 €', 'automatic', 'amount_off', 100, '{"is_combinable": true}');
    v_c := pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 500, '{"audience": "new_customers"}'); perform pt.code(v_c, 'WILLKOMMEN');
    perform pt.as_user(pt.u('02'));
    assert pt.applied(pt.quote(pt.t('a'), '{}', pt.cart())) = '{Neukunden 20 %}', 'switch off: U2 gets it';
    update public.phone_verification_config set required = true;
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert pt.reason(v, 'Neukunden 20 %') = 'needs_verified_phone' and v -> 'coupon' ->> 'reason' = 'needs_verified_phone'
      and pt.applied(v) = '{Alle 1 €}', 'switch on, unconfirmed ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u2@example.invalid', '0151 1000002') = 'ERR:coupon_needs_verified_phone', 'order with the code';
    perform pt.as_user(null);
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Neukunden 20 %') = 'needs_account', 'guest still needs an account first';
    perform pv.confirm(pt.t('a'), pt.u('02'), '0151 23456789');
    perform pt.as_user(pt.u('02'));
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert v -> 'coupon' ->> 'applied' = 'true' and pt.reason(v, 'Neukunden 20 %') = 'not_combinable', 'confirmed: the coupon wins ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u2@example.invalid', '0151 1000002') like 'OK:%', 'order';
    -- U4 confirms the number of the picked-up guest order 3 (0151 9999993): not new, in the quote too.
    assert pv.confirm(pt.t('a'), pt.u('04'), '0151 9999993') ->> 'status' = 'verified', 'U4 confirms';
    perform pt.as_user(pt.u('04'));
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Neukunden 20 %') = 'not_new_customer', 'the confirmed number ordered before';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u4-neu@example.invalid', '0170 5555555') = 'ERR:coupon_not_available', 'order with other contact data';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-10 new-customer promotions need a confirmed number while the switch is on (quote, order, coupon); the confirmed number finds earlier orders; other offers unaffected';
end $$;

-- PV-11 the Worker's cron removes expired codes with their numbers and keeps valid ones; the send removes them too.
do $$ declare v jsonb; begin
  begin
    perform pv.send(pt.t('a'), pt.u('01'), '0151 23456789', '198.51.100.101');
    perform pv.send(pt.t('a'), pt.u('02'), '0151 23456780', '198.51.100.102');
    update public.phone_verification_codes set expires_at = now() - interval '1 second' where customer_id = pt.cu('01');
    v := public.purge_phone_verification_codes_v1();
    assert v = jsonb_build_object('deleted', 1), 'purge ' || v::text;
    assert not exists (select 1 from public.phone_verification_codes where customer_id = pt.cu('01')), 'expired code gone';
    assert exists (select 1 from public.phone_verification_codes where customer_id = pt.cu('02')), 'valid code kept';
    assert public.purge_phone_verification_codes_v1() = jsonb_build_object('deleted', 0), 'nothing left to purge';
    update public.phone_verification_codes set expires_at = now() - interval '1 second' where customer_id = pt.cu('02');
    perform pv.send(pt.t('a'), pt.u('03'), '0151 23456781', '198.51.100.103');
    assert not exists (select 1 from public.phone_verification_codes where customer_id = pt.cu('02')), 'a send removes expired codes';
    raise exception using errcode = 'PV000';
  exception when sqlstate 'PV000' then null;
  end;
  raise notice 'PASS PV-11 expired codes and their numbers are purged by the cron RPC and by the next send; valid codes stay';
end $$;
