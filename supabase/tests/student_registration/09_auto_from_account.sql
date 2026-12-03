-- Age groups at every new account and the automatic raffle entry with lots from the account's creation (202611251851,
-- 202611251901, docs/KUNDENKONTO_ALTER.md, docs/GEWINNSPIEL.md): the four age answers, the legacy 16_plus (kept, never
-- declared anew), the backfill of accounts that already qualify (09_before.sql), the entry at commit of a paid online
-- Köfte-im-Brot order, who never gets one (14/15, 16/17, inactive, Pommes only, phone, cancelled, excluded, objected),
-- the counting from the account's creation, the window after the deadline, that a failing entry never blocks an order,
-- and the objection recorded before any entry. Runs after 09_before.sql and both
-- migrations. Each block raises on the first failed assertion and prints PASS otherwise. Synthetic data only. The
-- automatic entry is created at COMMIT, so orders are placed in one statement and checked in the next.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A shop account of A: the auth user with its sign-up metadata, then its customer row (the trigger takes the age group).
create function sr.au_account(p_actor text, p_n integer, p_meta jsonb, p_age interval default interval '0') returns uuid language plpgsql as $$
declare v_uid uuid := ('c5000000-0000-4000-8000-000000000b' || lpad(p_n::text, 2, '0'))::uuid; v uuid; begin
  insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at)
  values (v_uid, replace(p_actor, '_', '-') || '@example.invalid', now(), p_meta, now());
  insert into sr.actors values (p_actor, v_uid);
  insert into public.customers(tenant_id, auth_user_id, name, email, created_at)
  values ('c5000000-0000-4000-8000-00000000000a', v_uid, coalesce(p_meta->>'name', p_meta->>'full_name'), replace(p_actor, '_', '-') || '@example.invalid', now() - p_age)
  returning id into v;
  return v;
end $$;
create function sr.kib(p_quantity integer default 1) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product', 'c5000000-0000-4000-8000-000000000901', 'quantity', p_quantity))
$$;
create function sr.entry(p_actor text) returns public.student_raffle_entries language sql stable as $$
  select * from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000a' and customer_id = sr.customer(p_actor)
$$;
create function sr.age(p_actor text) returns text language sql stable as $$
  select coalesce(age_group, 'undeclared') from public.customer_age_checks where customer_id = sr.customer(p_actor)
$$;
grant all on all functions in schema sr to public;

-- AU-01 the age groups: 18_plus and 16_17 from the sign-up are stored and active; the legacy 16_plus of an older form,
-- unknown values and "under_14" stay undeclared; the age step accepts only the new groups; a declared 14/15 stays
-- locked; an existing 16_plus stays active and /schueler refines it. Only the group and its time, no birth date.
do $$ declare r jsonb; begin
  perform sr.au_account('au_adult', 1, '{"name":"Alma Achtzehn","age_group":"18_plus"}', interval '30 days');
  perform sr.au_account('au_teen', 2, '{"name":"Timo Sechzehn","age_group":"16_17"}', interval '30 days');
  perform sr.au_account('au_old_form', 3, '{"name":"Olaf Altform","age_group":"16_plus"}', interval '30 days');
  perform sr.au_account('au_kid', 4, '{"name":"Kira Klein","age_group":"under_14"}');
  perform sr.au_account('au_social', 5, '{"full_name":"Sam Social"}');
  perform sr.au_account('au_junior', 6, '{"name":"Jonas Jung","age_group":"14_15"}');
  perform sr.au_account('au_student', 7, '{"name":"Stella Schule","age_group":"16_plus"}');
  assert sr.age('au_adult') = '18_plus' and sr.account('au_adult')->>'ageCheck' = 'active' and sr.account('au_adult')->>'ageGroup' = '18_plus', '18_plus';
  assert sr.age('au_teen') = '16_17' and sr.account('au_teen')->>'ageCheck' = 'active', '16_17';
  assert sr.age('au_old_form') = 'undeclared' and sr.account('au_old_form')->>'ageCheck' = 'undeclared', 'legacy form ' || sr.age('au_old_form');
  assert sr.age('au_student') = 'undeclared', 'legacy form /schueler';
  assert sr.step('au_old_form', format('select public.declare_my_age_v1(%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', '16_plus')) = 'ERR:22023'
    and sr.age('au_old_form') = 'undeclared', 'declare 16_plus';
  -- Existing accounts that declared 16_plus before 202611251851.
  update public.customer_age_checks set age_group = '16_plus', declared_at = now() - interval '20 days'
  where customer_id in (sr.customer('au_old_form'), sr.customer('au_student'));
  assert sr.account('au_old_form')->>'ageCheck' = 'active', 'existing 16_plus active';
  assert sr.age('au_kid') = 'undeclared' and sr.account('au_kid')->>'ageCheck' = 'undeclared', 'under 14 is never a group';
  assert sr.age('au_social') = 'undeclared', 'social';
  assert sr.order('au_kid') like 'ERR:22023:account_inactive', 'undeclared orders';
  r := sr.declare('au_social', '18_plus');
  assert r->>'status' = 'declared' and r->>'ageGroup' = '18_plus' and r->>'ageCheck' = 'active', 'declare 18_plus ' || r::text;
  r := sr.declare('au_kid', '16_17');
  assert r->>'status' = 'declared' and r->>'ageGroup' = '16_17', 'declare 16_17 ' || r::text;
  assert sr.declare('au_junior', '18_plus')->>'status' = 'age_locked' and sr.declare('au_junior', '16_17')->>'status' = 'age_locked', '14/15 locked';
  assert sr.step('au_junior', format('select public.declare_my_age_v1(%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', 'under_14')) = 'ERR:22023', 'invalid group';
  r := sr.register('au_student', '18_plus', p_version => public.student_raffle_terms_version());
  assert r->>'status' = 'registered' and sr.age('au_student') = '18_plus', 'schueler refines 16_plus ' || r::text;
  assert not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'customer_age_checks'
    and column_name ~ 'birth|geburt'), 'no birth date';
  raise notice 'PASS AU-01 age groups: 18_plus and 16_17 stored and active, 16_plus from an older form undeclared and refused, under 14 never a group, 14/15 locked, an existing 16_plus active and refined by /schueler';
end $$;

-- AU-02 the backfill when the migration was applied: the accounts with a paid online Köfte im Brot got an entry (source
-- order, current terms, numbers in the order of their first such order, after every existing number); Pommes only,
-- phone, cancelled and an order dated before the account got none; existing entries kept number, source and terms.
do $$ declare a public.student_raffle_entries; b public.student_raffle_entries; v_max integer; begin
  select max(participant_number) into v_max from sr.bf_entries_before where tenant_id = 'c5000000-0000-4000-8000-00000000000a';
  a := sr.entry('bf_first'); b := sr.entry('bf_second');
  assert a.entry_source = 'order' and b.entry_source = 'order', 'backfilled source';
  assert a.participant_number > v_max and b.participant_number > a.participant_number, format('numbers %s %s after %s', a.participant_number, b.participant_number, v_max);
  assert a.terms_version = 'teilnahme-2026-11-25' and not a.under_18 and a.adult_confirmed_at is null, 'backfilled row';
  assert sr.entry('bf_pommes') is null and sr.entry('bf_phone') is null and sr.entry('bf_cancel') is null and sr.entry('bf_early') is null,
    'no entry without a qualifying order';
  assert not exists (select 1 from sr.bf_entries_before o join public.student_raffle_entries e on e.id = o.id
    where e.participant_number <> o.participant_number or e.entry_source is distinct from o.entry_source or e.terms_version <> o.terms_version), 'existing entries changed';
  assert (select count(*) from sr.bf_entries_before) = (select count(*) from public.student_raffle_entries e where e.id in (select id from sr.bf_entries_before)), 'existing entries gone';
  assert sr.raffle('bf_first')->>'status' = 'active' and sr.raffle('bf_first')->>'lots' = '3' and sr.raffle('bf_first')->>'source' = 'order', 'bf_first ' || sr.raffle('bf_first')::text;
  assert sr.raffle('bf_second')->>'lots' = '3', 'bf_second';
  -- Counting from the account's creation: bf_signed's order from before its sign-up counts now.
  assert sr.raffle('bf_signed')->>'stamps' = '1' and sr.raffle('bf_signed')->>'lots' = '2' and sr.raffle('bf_signed')->>'source' = 'online', 'from account creation ' || sr.raffle('bf_signed')::text;
  raise notice 'PASS AU-02 backfill: % and % (in order of the first order, after %), none for Pommes, phone, cancelled or before the account; existing entries unchanged; lots from the account''s creation',
    a.participant_number, b.participant_number, v_max;
end $$;

-- AU-03 orders after the migration: a paid online order with a Köfte im Brot makes the account a participant at commit
-- (18_plus, legacy 16_plus, an account from before the age rule); 16/17 and 14/15 never; Pommes only, phone, cancelled,
-- unpaid not; an unpaid one that is booked as paid later does (au_social declared 18_plus in its age step).
do $$ begin
  perform sr.au_account('au_legacy', 8, '{"name":"Ludwig Ohnealter"}', interval '30 days');
  delete from public.customer_age_checks where customer_id = sr.customer('au_legacy');
  perform sr.lk_order('au_adult', sr.kib(2), p_at => now() - interval '5 days');
  perform sr.lk_order('au_old_form', sr.kib(), p_at => now() - interval '5 days');
  perform sr.lk_order('au_legacy', sr.kib());
  perform sr.lk_order('au_teen', sr.kib(3));
  perform sr.lk_order('au_kid', sr.kib());
  perform sr.lk_order('au_social', jsonb_build_array(jsonb_build_object('product', 'c5000000-0000-4000-8000-000000000905', 'quantity', 1)));
  perform sr.lk_order('au_social', sr.kib(), p_channel => 'phone');
  perform sr.lk_order('au_social', sr.kib(), p_status => 'cancelled');
  perform sr.lk_order('au_social', sr.kib(), p_payment => 'pending');
  -- In the same transaction no entry yet: it is created at commit.
  assert sr.entry('au_adult') is null, 'entry before commit';
end $$;
do $$ declare v_number integer; begin
  assert (sr.entry('au_adult')).entry_source = 'order' and sr.raffle('au_adult')->>'status' = 'active', 'adult ' || coalesce(sr.raffle('au_adult')::text, 'none');
  assert sr.raffle('au_adult')->>'lots' = '3' and sr.raffle('au_adult')->>'stamps' = '2', 'adult lots';
  assert (sr.entry('au_old_form')).entry_source = 'order' and (sr.entry('au_legacy')).entry_source = 'order', 'legacy accounts';
  assert sr.entry('au_teen') is null and sr.entry('au_social') is null and sr.entry('au_kid') is null, 'no entry';
  assert sr.mine('au_teen')->'raffle' = 'null'::jsonb, 'teen box';
  select participant_number into v_number from public.student_raffle_entries where customer_id = sr.customer('au_adult');
  update public.orders set payment_status = 'paid' where customer_id = sr.customer('au_social') and payment_status = 'pending';
  assert sr.entry('au_social') is null, 'before commit';
  raise notice 'PASS AU-03a automatic entry at commit for 18_plus, legacy 16_plus and an account from before the age rule (number %); none for 16/17, Pommes, phone, cancelled, unpaid', v_number;
end $$;
do $$ begin
  assert (sr.entry('au_social')).entry_source = 'order' and sr.raffle('au_social')->>'status' = 'active', 'paid later ' || coalesce(sr.raffle('au_social')::text, 'none');
  -- A 14/15 account confirmed by the parents orders, too, but never takes part automatically.
  insert into public.customer_guardian_consents(customer_id, tenant_id, guardian_name, guardian_email, for_account, account_confirmed_at)
  values (sr.customer('au_junior'), 'c5000000-0000-4000-8000-00000000000a', 'Eva Eltern', 'eva@example.invalid', true, now());
  perform sr.lk_order('au_junior', sr.kib());
end $$;
do $$ begin
  assert sr.entry('au_junior') is null, '14/15 confirmed';
  assert sr.raffle_signup('au_teen')->>'status' = 'under_18' and sr.raffle_signup('au_junior')->>'status' = 'under_18', 'online sign-up 16/17 and 14/15';
  assert sr.entry('au_teen') is null, 'teen signed up';
  raise notice 'PASS AU-03b an order booked as paid later counts; 14/15 (even confirmed) and 16/17 never take part automatically nor sign up online';
end $$;

-- AU-04 the lots of an automatic entry come from its account's orders since the account's creation, also those before
-- the entry; a cancellation takes them back, and when no qualifying order is left the entry waits for the 18+
-- confirmation (the free sign-up), after which it counts with 1 lot. Signing up again keeps the number and source.
do $$ declare r jsonb; v_number integer; begin
  v_number := (sr.entry('au_old_form')).participant_number;
  update public.orders set status = 'cancelled' where customer_id = sr.customer('au_old_form');
  r := sr.raffle('au_old_form');
  assert r->>'status' = 'awaiting_adult' and r->>'stamps' = '0', 'cancelled ' || r::text;
  r := sr.confirm_adult('au_old_form');
  assert r->>'status' = 'confirmed' and r->'raffle'->>'status' = 'active' and r->'raffle'->>'lots' = '1', 'confirmed ' || r::text;
  r := sr.raffle_signup('au_adult');
  assert r->>'status' = 'registered' and (r->'raffle'->>'participantNumber')::integer = (sr.entry('au_adult')).participant_number
    and r->'raffle'->>'source' = 'order' and r->'raffle'->>'lots' = '3', 'sign-up of an automatic entry ' || r::text;
  assert (sr.entry('au_old_form')).participant_number = v_number, 'number kept';
  raise notice 'PASS AU-04 cancelled: the automatic entry waits for the 18+ confirmation, then counts with 1 lot; signing up keeps number and source';
end $$;

-- AU-05 an older /schueler entry waiting for "mind. 18" counts once its account has a qualifying order; an excluded
-- entry (opt-out by e-mail) stays excluded, its orders give nothing, and no new entry is created for it.
do $$ begin
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version, entry_source)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer('au_student'), public.raffle_next_participant_number('c5000000-0000-4000-8000-00000000000a'),
    false, 'teilnahme-2026-11-16', 'schueler');
  assert sr.raffle('au_student')->>'status' = 'awaiting_adult', 'waiting';
  perform sr.lk_order('au_student', sr.kib());
  assert sr.exclude('owner_a', sr.customer('au_legacy'), true) like '{%', 'exclude';
  perform sr.lk_order('au_legacy', sr.kib(4));
end $$;
do $$ declare j jsonb; e jsonb; begin
  assert sr.raffle('au_student')->>'status' = 'active' and sr.raffle('au_student')->>'source' = 'schueler', 'schueler entry counts ' || sr.raffle('au_student')::text;
  assert sr.raffle('au_legacy')->>'status' = 'excluded'
    and (select count(*) from public.student_raffle_entries where customer_id = sr.customer('au_legacy')) = 1, 'excluded stays';
  j := sr.draw('owner_a')::jsonb;
  select x into e from jsonb_array_elements(j->'entries') x where x->>'customerId' = sr.customer('au_legacy')::text;
  assert e->>'counts' = 'false', 'excluded counts';
  select x into e from jsonb_array_elements(j->'entries') x where x->>'customerId' = sr.customer('au_adult')::text;
  assert e->'source'->>'kind' = 'order' and e->>'counts' = 'true' and e->>'lots' = '3', 'draw list ' || coalesce(e::text, 'missing');
  raise notice 'PASS AU-05 an older /schueler entry counts with a qualifying order; an excluded entry stays excluded; the draw list shows source order';
end $$;

-- AU-06 the window: an order placed after the deadline gives no entry; one placed before it and booked as paid after it
-- still does for 7 hours, but not once the raffle data has been deleted after the draw.
do $$ begin
  perform sr.au_account('au_late_a', 11, '{"name":"Lena Spät","age_group":"18_plus"}', interval '30 days');
  perform sr.au_account('au_late_b', 12, '{"name":"Ben Spät","age_group":"18_plus"}', interval '30 days');
  perform sr.au_account('au_late_c', 13, '{"name":"Clara Spät","age_group":"18_plus"}', interval '30 days');
  -- 02_checks.sql deleted A's raffle data once already (audited); that is long before this deadline.
  update public.tenant_admin_audit_events set created_at = now() - interval '30 days'
  where action = 'student_raffle.deleted' and tenant_id = 'c5000000-0000-4000-8000-00000000000a';
  perform sr.lk_order('au_late_a', sr.kib(), p_payment => 'pending', p_at => now() - interval '10 hours');
  perform sr.lk_order('au_late_b', sr.kib(), p_payment => 'pending', p_at => now() - interval '10 hours');
  execute format('create or replace function public.student_raffle_closes_at() returns timestamptz
    language sql stable set search_path = public, pg_temp as $f$ select %L::timestamptz $f$', now() - interval '1 hour');
end $$;
do $$ begin
  perform sr.lk_order('au_late_c', sr.kib());                                                          -- after the deadline
  update public.orders set payment_status = 'paid' where customer_id = sr.customer('au_late_a');      -- placed before it
end $$;
do $$ begin
  assert sr.entry('au_late_c') is null, 'order after the deadline';
  assert (sr.entry('au_late_a')).entry_source = 'order' and sr.raffle('au_late_a')->>'lots' = '2', 'paid after the deadline';
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values ('c5000000-0000-4000-8000-00000000000a', sr.uid('owner_a'), 'owner', 'admin_ui', 'student_raffle.deleted', 'student_raffle', '{}', '{}');
  update public.orders set payment_status = 'paid' where customer_id = sr.customer('au_late_b');
end $$;
do $$ begin
  assert sr.entry('au_late_b') is null, 'after the deletion';
  execute format('create or replace function public.student_raffle_closes_at() returns timestamptz
    language sql stable set search_path = public, pg_temp as $f$ select %L::timestamptz $f$', now() - interval '8 hours');
  delete from public.tenant_admin_audit_events where action = 'student_raffle.deleted' and tenant_id = 'c5000000-0000-4000-8000-00000000000a'
    and created_at > now() - interval '1 day';
  update public.orders set payment_status = 'refunded' where customer_id = sr.customer('au_late_b');
end $$;
do $$ begin
  update public.orders set payment_status = 'paid' where customer_id = sr.customer('au_late_b');
end $$;
do $$ begin
  assert sr.entry('au_late_b') is null, 'more than 7 hours after the deadline';
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  raise notice 'PASS AU-06 window: no entry for an order after the deadline; one paid after it counts for 7 hours, not after the deletion';
end $$;

-- AU-07 a problem with the automatic entry never blocks the order or its payment (WARNING only), and the helpers are
-- closed to the shop.
do $$ begin
  perform sr.au_account('au_fail', 14, '{"name":"Fritz Fehler","age_group":"18_plus"}', interval '30 days');
  alter function public.raffle_ensure_auto_entry(uuid, uuid) rename to raffle_ensure_auto_entry_saved;
  create function public.raffle_ensure_auto_entry(p_tenant_id uuid, p_customer_id uuid) returns boolean
  language plpgsql as $f$ begin raise exception 'boom'; end $f$;
  perform sr.lk_order('au_fail', sr.kib());
end $$;
do $$ begin
  assert exists (select 1 from public.orders where customer_id = sr.customer('au_fail') and payment_status = 'paid'), 'order lost';
  assert sr.entry('au_fail') is null, 'entry despite the failure';
  drop function public.raffle_ensure_auto_entry(uuid, uuid);
  alter function public.raffle_ensure_auto_entry_saved(uuid, uuid) rename to raffle_ensure_auto_entry;
  assert not has_function_privilege('authenticated', 'public.raffle_ensure_auto_entry(uuid,uuid)', 'execute')
    and not has_function_privilege('anon', 'public.raffle_auto_qualifies(uuid,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.raffle_qualifying_lots(uuid,uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.raffle_auto_age_ok(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.raffle_auto_entry_open(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.customer_age_group_valid(text)', 'execute'), 'helpers open';
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-25' and sr.facts('anon')->>'termsVersion' = 'teilnahme-2026-11-25', 'terms';
  assert not has_table_privilege('authenticated', 'public.raffle_auto_entry_tenants', 'select')
    and not has_table_privilege('anon', 'public.raffle_auto_entry_tenants', 'select')
    and not has_table_privilege('service_role', 'public.raffle_auto_entry_tenants', 'select'), 'switch table open';
  assert sr.raffle_signup('au_late_c', p_version => 'teilnahme-2026-11-20b')->>'status' = 'outdated_terms', 'old terms';
  raise notice 'PASS AU-07 a failing automatic entry never blocks the order; helpers closed; terms teilnahme-2026-11-25';
end $$;

-- AU-08 only switched-on restaurants: a customer of restaurant B (its "Köfte im Brot" is on B's lot list) with a paid
-- online order gets no automatic entry.
do $$ declare v_customer uuid; v_order uuid; begin
  insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at)
  values ('c5000000-0000-4000-8000-000000000b20', 'au-b@example.invalid', now(), '{"name":"Bea Bistro","age_group":"18_plus"}', now());
  insert into public.customers(tenant_id, auth_user_id, name, email, created_at)
  values ('c5000000-0000-4000-8000-00000000000b', 'c5000000-0000-4000-8000-000000000b20', 'Bea Bistro', 'au-b@example.invalid', now() - interval '5 days')
  returning id into v_customer;
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents,channel)
  values ('c5000000-0000-4000-8000-00000000000b', v_customer, 'Test', 'test@example.invalid', '0151 0', 'cash', 'paid', 'pickup', 'confirmed', 750, 750, 'online')
  returning id into v_order;
  insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents, options, tax_rate)
  values ('c5000000-0000-4000-8000-00000000000b', v_order, 'c5000000-0000-4000-8000-000000000911', 'Köfte im Brot', 750, 1, 750, '[]', 7);
end $$;
do $$ begin
  assert not exists (select 1 from public.student_raffle_entries e join public.customers c on c.id = e.customer_id
    where c.auth_user_id = 'c5000000-0000-4000-8000-000000000b20'), 'entry in a restaurant that is not switched on';
  assert (select array_agg(tenant_id) from public.raffle_auto_entry_tenants) = array['c5000000-0000-4000-8000-00000000000a']::uuid[], 'switched on';
  raise notice 'PASS AU-08 only switched-on restaurants (Köfteman, staging): a customer of another restaurant gets no automatic entry';
end $$;

-- AU-09 an objection by e-mail before the account has an entry: an owner/admin records it with the exclusion
-- (set_raffle_excluded_v1, audited once per change, staff refused, only customer accounts of the restaurant); a later
-- paid online Köfte-im-Brot order creates no entry and the objection is no participant; taken back, the next
-- qualifying order creates the entry with every lot since the account's creation; deleted with the raffle data.
do $$ declare r jsonb; v uuid; begin
  v := sr.au_account('au_object', 15, '{"name":"Olga Widerspruch","age_group":"18_plus"}', interval '30 days');
  assert sr.exclude('staff_a', v, true) = 'ERR:42501', 'staff';
  assert sr.exclude('owner_a', (select id from public.customers where auth_user_id = 'c5000000-0000-4000-8000-000000000b20'), true) = 'ERR:P0002',
    'customer of B';
  r := sr.exclude('owner_a', v, true)::jsonb;
  assert r->>'objected' = 'true' and r->'raffle' = 'null'::jsonb and r->>'customerId' = v::text, 'objection ' || r::text;
  r := sr.exclude('admin_a', v, true)::jsonb;
  assert r->>'objected' = 'true', 'objection again';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.excluded' and target = v::text
    and actor_user_id = sr.uid('owner_a') and source = 'admin_ui' and previous = '{"excluded": false}' and next = '{"excluded": true}') = 1
    and (select count(*) from public.tenant_admin_audit_events where action like 'student_raffle.%cluded' and target = v::text) = 1, 'audited once';
  assert not has_table_privilege('authenticated', 'public.raffle_objections', 'select')
    and not has_table_privilege('anon', 'public.raffle_objections', 'select')
    and not has_table_privilege('service_role', 'public.raffle_objections', 'select'), 'objection table open';
  perform sr.lk_order('au_object', sr.kib(2));
end $$;
do $$ declare r jsonb; j jsonb; v uuid := sr.customer('au_object'); begin
  assert sr.entry('au_object') is null, 'entry despite the objection';
  assert sr.mine('au_object')->'raffle' = 'null'::jsonb, 'shop box';
  j := sr.draw('owner_a')::jsonb;
  assert not exists (select 1 from jsonb_array_elements(j->'entries') x where x->>'customerId' = v::text)
    and (j->'totals'->>'participants')::integer = jsonb_array_length(j->'entries') and j->>'objected' = 'false', 'draw list ' || (j->'totals')::text;
  j := sr.draw('owner_a', v)::jsonb;
  assert j->>'objected' = 'true' and jsonb_array_length(j->'entries') = 0 and j->'totals'->>'participants' = '0'
    and j->'totals'->>'lots' = '0', 'customer panel ' || j::text;
  r := sr.exclude('admin_a', v, false)::jsonb;
  assert r->>'objected' = 'false' and r->'raffle' = 'null'::jsonb, 'taken back ' || r::text;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.included' and target = v::text
    and actor_user_id = sr.uid('admin_a') and previous = '{"excluded": true}' and next = '{"excluded": false}') = 1, 'take-back audited';
  assert sr.entry('au_object') is null and (sr.draw('owner_a', v)::jsonb)->>'objected' = 'false', 'taking back creates no entry';
  perform sr.lk_order('au_object', sr.kib());
end $$;
do $$ declare v uuid := sr.customer('au_object'); begin
  assert (sr.entry('au_object')).entry_source = 'order' and sr.raffle('au_object')->>'status' = 'active'
    and sr.raffle('au_object')->>'lots' = '4', 'entry after taking back ' || coalesce(sr.raffle('au_object')::text, 'none');
  -- An objection recorded for another account goes with the raffle data after the draw (tried and rolled back).
  perform sr.au_account('au_object_b', 16, '{"name":"Otto Widerspruch","age_group":"18_plus"}', interval '30 days');
  assert (sr.exclude('owner_a', sr.customer('au_object_b'), true)::jsonb)->>'objected' = 'true', 'second objection';
  begin
    perform public.student_raffle_delete('c5000000-0000-4000-8000-00000000000a');
    assert not exists (select 1 from public.raffle_objections where tenant_id = 'c5000000-0000-4000-8000-00000000000a'), 'objection kept after deletion';
    raise exception 'roll back' using errcode = 'P0099';
  exception when sqlstate 'P0099' then null;
  end;
  assert exists (select 1 from public.raffle_objections where customer_id = sr.customer('au_object_b')), 'rolled back';
  raise notice 'PASS AU-09 objection before an entry: recorded by owner/admin (audited, staff refused), no entry and no participant with a later order; taken back, the next order creates the entry with all lots; deleted with the raffle data';
end $$;
