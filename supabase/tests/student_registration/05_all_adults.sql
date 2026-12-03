-- The raffle for everyone from 18 (202611172001, docs/GEWINNSPIEL.md): existing entries, the sign-up on /gewinnspiel,
-- lots from paid online orders from 5 €, register_as_student_v1 without a lot, the entry at the food truck, exclusion,
-- the advertising source, the draw overview and the public facts. Runs after 05_before.sql and the migrations from
-- 202611172001 (the entry deadline is 30 days ahead, set in 02_checks.sql). Each block raises on the first failed
-- assertion and prints PASS otherwise. Synthetic data only; orders are inserted directly.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Fixtures: new shop accounts of A (ids …-0000000008xx).
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000801','aa-new@example.invalid',now(),'{"name":"Nora Neu","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000802','aa-social@example.invalid',now(),'{"full_name":"Sam Social"}',now()),
 ('c5000000-0000-4000-8000-000000000803','aa-junior@example.invalid',now(),'{"name":"Jule Jung","age_group":"14_15"}',now()),
 ('c5000000-0000-4000-8000-000000000804','aa-unconfirmed@example.invalid',null,'{"name":"Udo Offen","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000805','aa-teen@example.invalid',now(),'{"name":"Tina Wagen","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000806','aa-kid@example.invalid',now(),'{"name":"Kai Wartet","age_group":"14_15"}',now()),
 ('c5000000-0000-4000-8000-000000000807','aa-student@example.invalid',now(),'{"name":"Svea Schule","age_group":"16_plus"}',now());
insert into sr.actors values ('aa_new','c5000000-0000-4000-8000-000000000801'),('aa_social','c5000000-0000-4000-8000-000000000802'),
 ('aa_junior','c5000000-0000-4000-8000-000000000803'),('aa_unconfirmed','c5000000-0000-4000-8000-000000000804'),
 ('aa_teen','c5000000-0000-4000-8000-000000000805'),('aa_kid','c5000000-0000-4000-8000-000000000806'),
 ('aa_student','c5000000-0000-4000-8000-000000000807');
-- Accounts the owner enters at the food truck (created as the shop would: the trigger takes the band from the sign-up).
insert into public.customers(tenant_id, auth_user_id, name, email) values
 ('c5000000-0000-4000-8000-00000000000a', 'c5000000-0000-4000-8000-000000000805', 'Tina Wagen', 'aa-teen@example.invalid'),
 ('c5000000-0000-4000-8000-00000000000a', 'c5000000-0000-4000-8000-000000000806', 'Kai Wartet', 'aa-kid@example.invalid');

-- The terms version defaults to the current one, so later checks (06, 07) sign up under newer terms.
create function sr.raffle_signup(p_actor text, p_adult boolean default true, p_version text default public.student_raffle_terms_version(),
  p_source text default null, p_medium text default null, p_campaign text default null) returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.register_for_raffle_v1(%L,%L,%L,%L,%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', p_adult, p_version, p_source, p_medium, p_campaign))::jsonb
$$;
create function sr.confirm_adult(p_actor text, p_version text default public.student_raffle_terms_version()) returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.confirm_raffle_adult_v1(%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', p_version))::jsonb
$$;
create function sr.onsite_add(p_actor text, p_customer uuid, p_name text, p_on date default null, p_source text default 'admin_ui') returns text language sql as $$
  select sr.step(p_actor, format('select public.add_raffle_onsite_v1(%L,%L,%L,%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', p_customer, p_name, p_on, p_source))
$$;
create function sr.exclude(p_actor text, p_customer uuid, p_excluded boolean) returns text language sql as $$
  select sr.step(p_actor, format('select public.set_raffle_excluded_v1(%L,%L,%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', p_customer, p_excluded, 'admin_ui'))
$$;
create function sr.facts(p_actor text, p_tenant text default 'c5000000-0000-4000-8000-00000000000a') returns jsonb language sql as $$
  select sr.step(p_actor, format('select public.raffle_public_v1(%L)::text', p_tenant))::jsonb
$$;
-- An order of the actor's account in A, as the database owner: goods (subtotal, one line without a product), goods
-- discount (on that line), delivery fee, delivery discount and deposit in cents; orders.discount_cents holds both
-- discounts and the total is computed like the shop's.
create function sr.aa_order(p_actor text, p_subtotal integer, p_discount integer default 0, p_fee integer default 0, p_deposit integer default 0,
  p_channel text default 'online', p_payment text default 'paid', p_status text default 'confirmed', p_at timestamptz default now(),
  p_delivery_discount integer default 0) returns uuid language plpgsql as $$
declare v uuid; begin
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,
    subtotal_cents,discount_cents,delivery_fee_cents,deposit_cents,total_cents,channel,created_at)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer(p_actor), 'Test', 'test@example.invalid', '0151 0', 'cash',
    p_payment::public.payment_status, 'pickup', p_status::public.order_status,
    p_subtotal, p_discount + p_delivery_discount, p_fee, p_deposit,
    p_subtotal - p_discount - p_delivery_discount + p_fee + p_deposit, p_channel::public.order_channel, p_at) returning id into v;
  insert into public.order_items(tenant_id, order_id, product_name, unit_price_cents, quantity, line_total_cents, tax_rate, discount_cents)
  values ('c5000000-0000-4000-8000-00000000000a', v, 'Ware', p_subtotal, 1, p_subtotal, 7, p_discount);
  return v;
end $$;
grant all on all functions in schema sr to public;

-- AA-01 grants and rules: the sign-up and the confirmation for signed-in customers, the public facts for anyone, the
-- admin calls for members; the helpers closed; terms version 17.11., 5 € per extra lot.
do $$ declare f text; begin
  foreach f in array array['public.register_for_raffle_v1(uuid,boolean,text,text,text,text)','public.confirm_raffle_adult_v1(uuid,text)',
    'public.add_raffle_onsite_v1(uuid,uuid,text,date,text)','public.set_raffle_excluded_v1(uuid,uuid,boolean,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  assert has_function_privilege('anon','public.raffle_public_v1(uuid)','execute') and has_function_privilege('authenticated','public.raffle_public_v1(uuid)','execute'), 'public facts';
  foreach f in array array['public.raffle_min_order_cents()','public.raffle_utm_value(text)','public.student_raffle_source(public.student_raffle_entries)',
    'public.student_raffle_stamps(public.student_raffle_entries)','public.student_raffle_status(public.student_raffle_entries)',
    'public.student_raffle_json(public.student_raffle_entries)','public.student_raffle_terms_version()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  end loop;
  assert not has_table_privilege('authenticated','public.student_raffle_entries','select') and not has_table_privilege('anon','public.student_raffle_entries','select'), 'entries closed';
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-17' and public.raffle_min_order_cents() = 500, 'rules';
  raise notice 'PASS AA-01 grants: sign-up and confirmation for customers, public facts for anyone, admin calls for members, helpers and table closed; terms 17.11., 5 € per extra lot';
end $$;

-- AA-02 existing entries: nothing is changed or deleted; the adult's lots wait for "mind. 18" (awaiting_adult), the
-- minor's for the in-person consent; confirming counts the lots collected before; a minor cannot confirm.
do $$ declare r jsonb; begin
  assert (select count(*) from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000a') = 2, 'nothing deleted';
  assert not exists (select 1 from public.student_raffle_entries where adult_confirmed_at is not null or entry_source is not null
    or utm_source is not null or excluded_at is not null), 'no row changed';
  r := sr.mine('old_adult')->'raffle';
  assert r->>'status' = 'awaiting_adult' and r->>'adultConfirmed' = 'false' and r->>'source' = 'schueler' and r->>'stamps' = '1' and r->>'lots' = '2', 'adult waits ' || r::text;
  r := sr.mine('old_minor')->'raffle';
  assert r->>'status' = 'awaiting_guardian' and r->>'source' = 'schueler', 'minor waits ' || r::text;
  assert sr.confirm_adult('old_adult', 'teilnahme-2026-11-16')->>'status' = 'outdated_terms', 'old terms';
  assert sr.confirm_adult('old_minor')->>'status' = 'under_18', 'minor cannot confirm';
  assert sr.confirm_adult('aa_new')->>'status' = 'not_registered', 'not registered';
  assert sr.step('anon', format('select public.confirm_raffle_adult_v1(%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', 'teilnahme-2026-11-17')) = 'ERR:42501', 'anon';
  r := sr.confirm_adult('old_adult');
  assert r->>'status' = 'confirmed' and r->'raffle'->>'status' = 'active' and r->'raffle'->>'adultConfirmed' = 'true'
    and r->'raffle'->>'lots' = '2' and r->'raffle'->>'participantNumber' = '1', 'confirmed ' || r::text;
  assert (select terms_version from public.student_raffle_entries where customer_id = sr.customer('old_adult')) = 'teilnahme-2026-11-17', 'new terms stored';
  assert sr.confirm_adult('old_adult')->>'status' = 'confirmed', 'again';
  assert sr.mine('old_minor')->'raffle'->>'status' = 'awaiting_guardian', 'minor still waits';
  raise notice 'PASS AA-02 existing entries: nothing deleted or changed; adults count after confirming "mind. 18" (with the lots collected before), minors only with the in-person consent';
end $$;

-- AA-03 sign-up refusals: no session, without "mind. 18", old terms, unconfirmed e-mail, an account declared 14/15, an
-- existing entry under 18; nothing is stored for them.
do $$ declare r jsonb; begin
  assert sr.step('anon', format('select public.register_for_raffle_v1(%L,true,%L)::text', 'c5000000-0000-4000-8000-00000000000a', 'teilnahme-2026-11-17')) = 'ERR:42501', 'anon';
  assert sr.raffle_signup('aa_new', false)->>'status' = 'adult_required', 'without 18+';
  assert sr.raffle_signup('aa_new', null)->>'status' = 'adult_required', 'null';
  assert sr.raffle_signup('aa_new', p_version => 'teilnahme-2026-11-16')->>'status' = 'outdated_terms', 'terms of 16.11.';
  assert sr.raffle_signup('aa_unconfirmed')->>'status' = 'email_unconfirmed', 'unconfirmed';
  r := sr.raffle_signup('aa_junior');
  assert r->>'status' = 'under_18' and r->'raffle' = 'null'::jsonb, 'account 14/15 ' || r::text;
  r := sr.raffle_signup('old_minor');
  assert r->>'status' = 'under_18' and r->'raffle'->>'underEighteen' = 'true' and r->'raffle'->>'adultConfirmed' = 'false', 'entry under 18 ' || r::text;
  assert sr.step('aa_new', format('select public.register_for_raffle_v1(%L,true,%L)::text', 'c5000000-0000-4000-8000-000000000005', 'teilnahme-2026-11-17')) like 'ERR:%', 'suspended restaurant';
  assert (select count(*) from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000a') = 2, 'nothing stored';
  raise notice 'PASS AA-03 sign-up refusals: no session, without 18+, old terms, unconfirmed e-mail, 14/15 account, entry under 18, suspended restaurant';
end $$;

-- AA-04 sign-up: the next number, active at once, source online with the UTM values (invalid ones dropped); again
-- keeps number and source; an undeclared account becomes "16 or older"; no student mark needed or set.
do $$ declare r jsonb; e public.student_raffle_entries; begin
  r := sr.raffle_signup('aa_new', p_source => ' tiktok ', p_medium => 'cpc', p_campaign => 'gewinnspiel-dez_2026.v1');
  assert r->>'status' = 'registered' and r->'raffle'->>'participantNumber' = '3' and r->'raffle'->>'status' = 'active'
    and r->'raffle'->>'underEighteen' = 'false' and r->'raffle'->>'adultConfirmed' = 'true' and r->'raffle'->>'source' = 'online'
    and r->'raffle'->>'lots' = '1' and r->'raffle'->'guardianOnsite' = 'null'::jsonb and r->'student' = 'null'::jsonb, 'signed up ' || r::text;
  select * into e from public.student_raffle_entries where customer_id = sr.customer('aa_new');
  assert e.utm_source = 'tiktok' and e.utm_medium = 'cpc' and e.utm_campaign = 'gewinnspiel-dez_2026.v1' and e.entry_source = 'online'
    and e.terms_version = 'teilnahme-2026-11-17' and e.adult_confirmed_at is not null, 'stored';
  r := sr.raffle_signup('aa_new', p_source => 'instagram');
  assert r->>'status' = 'registered' and r->'raffle'->>'participantNumber' = '3', 'again ' || r::text;
  assert (select utm_source from public.student_raffle_entries where customer_id = sr.customer('aa_new')) = 'tiktok', 'first source kept';
  r := sr.raffle_signup('aa_social', p_source => 'tik tok', p_medium => repeat('x', 101), p_campaign => '<script>');
  assert r->>'status' = 'registered' and r->'raffle'->>'participantNumber' = '4', 'social ' || r::text;
  select * into e from public.student_raffle_entries where customer_id = sr.customer('aa_social');
  assert e.utm_source is null and e.utm_medium is null and e.utm_campaign is null, 'invalid UTM dropped';
  assert sr.account('aa_social')->>'ageCheck' = 'active' and sr.account('aa_social')->>'ageGroup' = '16_plus', 'undeclared becomes 16+';
  assert public.raffle_utm_value(repeat('a', 100)) = repeat('a', 100) and public.raffle_utm_value('a b') is null and public.raffle_utm_value('') is null, 'utm rule';
  raise notice 'PASS AA-04 sign-up: next number, active at once, online source with valid UTM values only, idempotent, undeclared account becomes 16+';
end $$;

-- AA-05 extra lots: 1 per paid, not cancelled online order with goods of at least 5 € after discounts (delivery fee and
-- deposit do not count) from the sign-up until the deadline; at most 10; cancelling or refunding takes it back.
do $$ declare r jsonb; v_cash uuid; v_cancel uuid; begin
  perform sr.raffle_signup('aa_student');
  perform sr.aa_order('aa_student', 800, p_at => now() - interval '1 minute');  -- before the sign-up
  perform sr.aa_order('aa_student', 499);                                      -- 4,99 €
  perform sr.aa_order('aa_student', 500);                                      -- 5,00 €: counts
  perform sr.aa_order('aa_student', 600, p_discount => 101);                   -- 4,99 € after the discount
  perform sr.aa_order('aa_student', 400, p_fee => 150, p_deposit => 100);      -- total 6,50 €, goods 4 €
  perform sr.aa_order('aa_student', 600, p_fee => 250, p_delivery_discount => 250); -- free delivery: goods 6 € count
  perform sr.aa_order('aa_student', 900, p_channel => 'counter');              -- Theke
  perform sr.aa_order('aa_student', 900, p_channel => 'phone');                -- phone
  v_cash := sr.aa_order('aa_student', 700, p_payment => 'pending');            -- cash, not paid yet
  v_cancel := sr.aa_order('aa_student', 700);
  update public.orders set status = 'cancelled' where id = v_cancel;
  perform sr.aa_order('aa_student', 700, p_payment => 'refunded');
  perform sr.aa_order('aa_student', 700, p_at => now() + interval '31 days');  -- after the deadline
  r := sr.mine('aa_student')->'raffle';
  assert r->>'stamps' = '2' and r->>'lots' = '3', 'counted ' || r::text;
  update public.orders set payment_status = 'paid' where id = v_cash;
  assert sr.mine('aa_student')->'raffle'->>'lots' = '4', 'cash paid at pickup counts';
  update public.orders set payment_status = 'refunded' where id = v_cash;
  assert sr.mine('aa_student')->'raffle'->>'lots' = '3', 'refund takes it back';
  perform sr.aa_order('aa_student', 500) from generate_series(1, 12);
  r := sr.mine('aa_student')->'raffle';
  assert r->>'stamps' = '14' and r->>'lots' = '11' and r->>'maxStampLots' = '10', 'capped ' || r::text;
  -- The lines above have no product at all: the products no longer matter (the stamp products of 04 do not either).
  raise notice 'PASS AA-05 extra lots: paid online orders from 5 € goods after the goods discount (a delivery discount does not count), from the sign-up to the deadline, at most 10; Theke, phone, unpaid, cancelled, refunded, under 5 € give none';
end $$;

-- AA-06 /schueler sets only the student mark now: no raffle entry, the terms version no longer matters.
do $$ declare r jsonb; begin
  r := sr.register('aa_teen', '16_17', p_version => 'irgendwas');
  assert r->>'status' = 'registered' and r->'student'->>'source' = 'self' and r->'raffle' = 'null'::jsonb, 'mark only ' || r::text;
  assert not exists (select 1 from public.student_raffle_entries where customer_id = sr.customer('aa_teen')), 'no entry';
  r := sr.register('aa_new', '18_plus');
  assert r->>'status' = 'registered' and r->'student' <> 'null'::jsonb and r->'raffle'->>'participantNumber' = '3', 'mark next to an entry ' || r::text;
  raise notice 'PASS AA-06 /schueler: register_as_student_v1 sets the student mark only, without a lot and without the terms version';
end $$;

-- AA-07 entry at the food truck: owners/admins only; an active account without an entry; name and date checked;
-- entry and in-person consent in one step (active at once), audited without the name.
do $$ declare r jsonb; v_teen uuid := sr.customer('aa_teen'); v_today date := (now() at time zone 'Europe/Berlin')::date; begin
  assert sr.onsite_add('staff_a', v_teen, 'Erika Eltern') = 'ERR:42501', 'staff';
  assert sr.onsite_add('owner_b', v_teen, 'Erika Eltern') = 'ERR:42501', 'other restaurant';
  assert sr.onsite_add('owner_a', v_teen, 'Erika Eltern', p_source => 'web') = 'ERR:22023', 'source';
  assert sr.onsite_add('owner_a', 'c5000000-0000-4000-8000-000000000211', 'Erika Eltern') = 'ERR:P0002', 'customer of B';
  assert sr.onsite_add('owner_a', 'c5000000-0000-4000-8000-000000000201', 'Erika Eltern') = 'ERR:22023', 'no login';
  assert sr.onsite_add('owner_a', sr.customer('aa_kid'), 'Erika Eltern') = 'ERR:22023', 'account not active (14/15 unconfirmed)';
  assert sr.onsite_add('owner_a', sr.customer('aa_new'), 'Erika Eltern') = 'ERR:22023', 'already registered';
  assert sr.onsite_add('owner_a', v_teen, '  ') = 'ERR:22023', 'name';
  assert sr.onsite_add('owner_a', v_teen, 'Erika Eltern', v_today + 1) = 'ERR:22023', 'future date';
  assert not exists (select 1 from public.student_raffle_entries where customer_id = v_teen), 'nothing stored';
  r := sr.onsite_add('admin_a', v_teen, ' Erika Eltern ', v_today - 1)::jsonb;
  assert r->'raffle'->>'status' = 'active' and r->'raffle'->>'underEighteen' = 'true' and r->'raffle'->>'source' = 'onsite'
    and r->'raffle'->>'participantNumber' = '6' and r->'guardianOnsite'->>'guardianName' = 'Erika Eltern'
    and r->'guardianOnsite'->>'consentedOn' = (v_today - 1)::text, 'entered ' || r::text;
  assert (select recorded_by from public.student_raffle_guardian_onsite g join public.student_raffle_entries e on e.id = g.entry_id where e.customer_id = v_teen) = sr.uid('admin_a'), 'recorder';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'student_raffle.onsite_added' and target = v_teen::text
    and next->>'participantNumber' = '6' and actor_user_id = sr.uid('admin_a')), 'audit';
  assert not exists (select 1 from public.tenant_admin_audit_events where (previous::text || next::text) like '%Erika%'), 'no name in the audit';
  assert sr.onsite_add('owner_a', v_teen, 'Erika Eltern') = 'ERR:22023', 'twice';
  perform sr.aa_order('aa_teen', 700);
  r := sr.mine('aa_teen')->'raffle';
  assert r->>'lots' = '2' and r->>'status' = 'active' and r->'guardianOnsite'->>'consentedOn' = (v_today - 1)::text, 'shop view ' || r::text;
  assert sr.raffle_signup('aa_teen')->>'status' = 'under_18', 'cannot turn adult online';
  -- The in-person consent of the existing minor (202611162001 call) makes its lots count.
  assert (sr.onsite('owner_a', sr.customer('old_minor'), true, 'Paul Eltern')::jsonb)->'raffle'->>'status' = 'active', 'existing minor';
  raise notice 'PASS AA-07 food truck: owners/admins enter an active account with the in-person consent in one step, audited without the name; no login, inactive account, duplicates refused';
end $$;

-- AA-08 exclusion: owners/admins only; excluded lots do not count, the entry stays; taking it back; audited on change.
do $$ declare r jsonb; v uuid := sr.customer('aa_social'); begin
  assert sr.exclude('staff_a', v, true) = 'ERR:42501', 'staff';
  assert sr.exclude('owner_a', 'c5000000-0000-4000-8000-000000000201', true) = 'ERR:P0002', 'no entry';
  assert sr.exclude('owner_a', v, null) = 'ERR:22023', 'invalid';
  r := sr.exclude('owner_a', v, true)::jsonb;
  assert r->'raffle'->>'status' = 'excluded' and r->'raffle'->>'participantNumber' = '4', 'excluded ' || r::text;
  assert sr.raffle_signup('aa_social')->>'status' = 'excluded', 'cannot sign up again';
  assert sr.confirm_adult('aa_social')->>'status' = 'excluded', 'cannot confirm';
  perform sr.exclude('admin_a', v, true);
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.excluded' and target = v::text) = 1, 'audited once';
  r := sr.exclude('admin_a', v, false)::jsonb;
  assert r->'raffle'->>'status' = 'active', 'back ' || r::text;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'student_raffle.included' and target = v::text), 'audit back';
  perform sr.exclude('owner_a', v, true);
  -- The student mark no longer matters for the raffle.
  perform sr.step('owner_a', format('select public.set_customer_student_v1(%L,%L,false,%L)::text', 'c5000000-0000-4000-8000-00000000000a', sr.customer('aa_new'), 'admin_ui'));
  assert sr.mine('aa_new')->'raffle'->>'status' = 'active', 'mark removed, lot still counts';
  raise notice 'PASS AA-08 exclusion: owners/admins exclude and take back (audited on change); the student mark no longer excludes';
end $$;

-- AA-09 draw overview and customer list: source, 18+ confirmation, exclusion and totals per source; the list counts the
-- raffle entries and shows awaiting_adult.
do $$ declare j jsonb; e jsonb; begin
  assert sr.draw('staff_a') = 'ERR:42501', 'staff';
  -- An existing adult entry that has not confirmed yet (as from /schueler before 202611172001).
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer('second'), 7, false, 'teilnahme-2026-11-16');
  j := sr.draw('owner_a')::jsonb;
  assert j->>'minOrderCents' = '500' and j->>'maxStampLots' = '10', 'header ' || j::text;
  select x into e from jsonb_array_elements(j->'entries') x where (x->>'participantNumber')::int = 3;
  assert e->'source' = '{"kind": "online", "utmMedium": "cpc", "utmSource": "tiktok", "utmCampaign": "gewinnspiel-dez_2026.v1"}'
    and e->>'adultConfirmed' = 'true' and e->>'counts' = 'true' and e->'excludedAt' = 'null'::jsonb, 'online ' || e::text;
  select x into e from jsonb_array_elements(j->'entries') x where (x->>'participantNumber')::int = 4;
  assert e->>'status' = 'excluded' and e->>'counts' = 'false' and e->>'excludedAt' is not null and e->'source'->>'kind' = 'online' and e->'source'->'utmSource' = 'null'::jsonb, 'excluded ' || e::text;
  select x into e from jsonb_array_elements(j->'entries') x where (x->>'participantNumber')::int = 6;
  assert e->'source'->>'kind' = 'onsite' and e->'guardianOnsite'->>'guardianName' = 'Erika Eltern', 'onsite ' || e::text;
  select x into e from jsonb_array_elements(j->'entries') x where (x->>'participantNumber')::int = 7;
  assert e->>'status' = 'awaiting_adult' and e->>'counts' = 'false' and e->'source'->>'kind' = 'schueler', 'awaiting adult ' || e::text;
  assert (j->'totals'->>'participants')::int = 7 and (j->'totals'->>'counting')::int = 5, 'totals ' || (j->'totals')::text;
  assert (select sum((s->>'participants')::int) from jsonb_array_elements(j->'sources') s) = 7, 'sources add up ' || (j->'sources')::text;
  assert exists (select 1 from jsonb_array_elements(j->'sources') s where s->>'kind' = 'online' and s->>'utmSource' = 'tiktok' and s->>'participants' = '1' and s->>'counting' = '1'), 'tiktok';
  assert exists (select 1 from jsonb_array_elements(j->'sources') s where s->>'kind' = 'schueler' and s->'utmSource' = 'null'::jsonb and s->>'participants' = '3' and s->>'counting' = '2'), 'schueler ' || (j->'sources')::text;
  assert (j->'sources'->0->>'participants')::int >= (j->'sources'->1->>'participants')::int, 'most first';
  j := sr.list('owner_a');
  assert (j->'counts'->>'raffle')::int = 7, 'list counts the entries ' || (j->'counts')::text;
  assert (select c->'raffle'->>'status' from jsonb_array_elements(j->'customers') c where c->>'customerId' = sr.customer('second')::text) = 'awaiting_adult', 'list status';
  raise notice 'PASS AA-09 draw overview: source with UTM values, 18+ confirmation, exclusion, totals per source; the customer list counts the entries';
end $$;

-- AA-10 public facts (anyone): deadline, open, terms version and whether the student offer is live (a student offer
-- product listed and not "Bald verfügbar"); a suspended restaurant is never open.
do $$ declare j jsonb; v_combo uuid; begin
  -- The stamp products of 04_stamps.sql are the student offer products now; start without any.
  delete from public.student_stamp_products where tenant_id = 'c5000000-0000-4000-8000-00000000000a';
  j := sr.facts('anon');
  assert j->>'open' = 'true' and j->>'termsVersion' = 'teilnahme-2026-11-17' and j->>'studentOfferLive' = 'false' and (j->>'closesAt')::timestamptz > now(), 'facts ' || j::text;
  insert into public.products(tenant_id,name,slug,price_cents,is_available,coming_soon) values
    ('c5000000-0000-4000-8000-00000000000a','Schüler-Combo AA','aa-combo',700,true,true) returning id into v_combo;
  insert into public.student_stamp_products(tenant_id, product_id) values ('c5000000-0000-4000-8000-00000000000a', v_combo);
  assert sr.facts('anon')->>'studentOfferLive' = 'false', 'coming soon';
  update public.products set coming_soon = false, is_available = false where id = v_combo;
  assert sr.facts('anon')->>'studentOfferLive' = 'false', 'hidden';
  update public.products set is_available = true where id = v_combo;
  assert sr.facts('anon')->>'studentOfferLive' = 'true' and sr.facts('aa_new')->>'studentOfferLive' = 'true', 'live';
  assert sr.facts('anon', 'c5000000-0000-4000-8000-00000000000b')->>'studentOfferLive' = 'false', 'other restaurant';
  assert sr.facts('anon', 'c5000000-0000-4000-8000-000000000005')->>'open' = 'false', 'suspended';
  raise notice 'PASS AA-10 public facts: deadline, open, terms and the student offer live only while its product is listed and not coming soon';
end $$;

-- AA-11 after the entry deadline: no sign-up, no 18+ confirmation, no entry at the food truck and no in-person consent; nothing stored.
do $$ declare v_before integer := (select count(*) from public.student_raffle_entries); begin
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() - interval '1 minute' $f$;
  assert sr.raffle_signup('race_a')->>'status' = 'closed', 'closed';
  assert sr.confirm_adult('second')->>'status' = 'closed', 'confirmation closed';
  assert (select adult_confirmed_at from public.student_raffle_entries where customer_id = sr.customer('second')) is null, 'not confirmed';
  assert sr.onsite_add('owner_a', sr.customer('teen'), 'Erika Eltern') = 'ERR:22023', 'food truck closed';
  -- An existing entry under 18 without the in-person consent cannot get it any more; withdrawing still works.
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer('kid'), 99, true, 'teilnahme-2026-11-16');
  assert sr.onsite('owner_a', sr.customer('kid'), true, 'Erika Eltern') = 'ERR:22023', 'consent closed';
  assert not exists (select 1 from public.student_raffle_guardian_onsite g join public.student_raffle_entries e on e.id = g.entry_id
    where e.customer_id = sr.customer('kid')), 'no consent stored';
  assert sr.onsite('owner_a', sr.customer('old_minor'), false) like '{%', 'withdrawing still works';
  delete from public.student_raffle_entries where customer_id = sr.customer('kid');
  assert sr.facts('anon')->>'open' = 'false', 'not open';
  assert (select count(*) from public.student_raffle_entries) = v_before, 'nothing stored';
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  raise notice 'PASS AA-11 entry deadline: no sign-up, no 18+ confirmation, no entry at the food truck and no in-person consent afterwards';
end $$;
