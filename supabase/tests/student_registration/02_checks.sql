-- Student registration checks (202611131601 with the raffle rules of 202611162001, docs/SCHUELERANGEBOT.md). Each block
-- raises on the first failed assertion and prints PASS otherwise. Synthetic data only. Since 202611162001 the guardian's
-- e-mail link confirms only the account of a 14/15-year-old; the raffle needs the in-person consent (04_stamps.sql).
-- Runs on the schema before 202611172001 (run.sh); 05_all_adults.sql checks the raffle rules that replace these.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- SR-01 grants: the shop calls for signed-in customers, the guardian link, confirmation and purge for the Worker only,
-- the admin calls for members; helpers and tables unreachable through the Data API.
do $$ declare f text; t text; begin
  foreach f in array array['public.register_as_student_v1(uuid,text,text,text,text)','public.get_my_student_status_v1(uuid)',
    'public.get_my_account_status_v1(uuid)','public.declare_my_age_v1(uuid,text,text,text)',
    'public.set_customer_student_v1(uuid,uuid,boolean,text)','public.delete_student_raffle_v1(uuid,text)',
    'public.list_customers_v1(uuid,text,text,text,text,integer,integer,text,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.request_guardian_confirmation_v1(uuid,uuid)','public.confirm_guardian_v1(text)',
    'public.purge_student_data_v1()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
    assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
  end loop;
  foreach f in array array['public.customer_student_active(uuid)','public.student_status_json(public.customer_student_status)',
    'public.student_raffle_status(public.student_raffle_entries)','public.student_self_json(uuid,uuid)',
    'public.student_status_valid_until()','public.student_raffle_closes_at()','public.student_raffle_terms_version()',
    'public.customer_account_active(uuid)','public.customer_account_json(uuid)','public.guardian_details_problem(text,text,text)',
    'public.guardian_consent_request(uuid,uuid,text,text,boolean,boolean)','public.guardian_pending(public.customer_guardian_consents)',
    'public.student_raffle_delete(uuid)','public.customer_age_check_on_insert()','public.orders_require_active_account()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  end loop;
  foreach t in array array['public.customer_student_status','public.student_raffle_entries','public.customer_age_rules',
    'public.customer_age_checks','public.customer_guardian_consents'] loop
    assert not has_table_privilege('anon',t,'select') and not has_table_privilege('authenticated',t,'select')
      and not has_table_privilege('service_role',t,'select') and not has_table_privilege('authenticated',t,'insert'), 'table reachable '||t;
  end loop;
  assert not exists (select 1 from pg_proc where proname = 'list_customers_v1' and pronargs = 8), 'old 8-argument list left behind';
  raise notice 'PASS SR-01 grants: shop, Worker and admin functions each for their caller; tables and helpers closed';
end $$;

-- SR-01b the dates set by the owner; afterwards the checks move the deadline 30 days ahead of the clock, so they do not
-- depend on the day they run.
do $$ begin
  assert public.student_status_valid_until() = date '2027-07-31', 'valid until';
  assert public.student_raffle_closes_at() = timestamptz '2026-12-16 19:00:00+00', 'entry deadline 20:00 Berlin';
  assert public.student_raffle_drawn_at() = timestamptz '2026-12-17 23:00:00+00', 'draw day';
  assert public.student_raffle_purge_at() = timestamptz '2027-01-30 23:00:00+00', 'purge';
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-16', 'terms version';
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  raise notice 'PASS SR-01b dates: mark until 31.07.2027, entry deadline 16.12.2026 20:00, draw 18.12.2026, purge 31.01.2027';
end $$;

-- SR-02 refusals: no session, unknown age band, outdated terms, unconfirmed e-mail, missing or own guardian details.
do $$ declare r jsonb; begin
  assert sr.step('anon', format('select public.register_as_student_v1(%L,%L,null,null,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', '18_plus', 'teilnahme-2026-11-16')) = 'ERR:42501', 'anon';
  assert sr.step('adult', format('select public.register_as_student_v1(%L,%L,null,null,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', '12_13', 'teilnahme-2026-11-16')) = 'ERR:22023', 'under 14';
  assert sr.register('adult', '18_plus', p_version => 'teilnahme-2020-01-01')->>'status' = 'outdated_terms', 'old terms';
  assert sr.register('adult', '18_plus', p_version => 'teilnahme-2026-11-13')->>'status' = 'outdated_terms', 'terms before 16.11.';
  assert sr.register('unconfirmed', '18_plus')->>'status' = 'email_unconfirmed', 'unconfirmed e-mail';
  -- Guardian details are checked only where the account of a 14/15-year-old still needs them.
  r := sr.register('minor', '14_15', null, 'eltern@example.invalid');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'name', 'guardian name ' || r;
  r := sr.register('minor', '14_15', 'Eva Eltern', 'keine-adresse');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'email', 'guardian e-mail ' || r;
  r := sr.register('minor', '14_15', 'Eva Eltern', ' MINOR@example.invalid ');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'same_email', 'own address ' || r;
  assert sr.step('adult', format('select public.register_as_student_v1(%L,%L,null,null,%L)::text',
    'c5000000-0000-4000-8000-000000000005', '18_plus', 'teilnahme-2026-11-16')) like 'ERR:%', 'suspended restaurant';
  assert not exists (select 1 from public.customer_student_status) and not exists (select 1 from public.student_raffle_entries), 'nothing stored';
  raise notice 'PASS SR-02 refusals: no session, under 14, old terms, unconfirmed e-mail, guardian details, suspended restaurant';
end $$;

-- SR-03 an adult registers: student at once (self, until 31.07.2027), lot 1 active, no guardian data; again is idempotent.
do $$ declare r jsonb; begin
  r := sr.register('adult', '18_plus', 'Ignoriert', 'ignoriert@example.invalid');
  assert r->>'status' = 'registered' and r->'student'->>'source' = 'self' and r->'student'->>'validUntil' = '2027-07-31', 'mark ' || r;
  assert r->'raffle'->>'participantNumber' = '1' and r->'raffle'->>'status' = 'active' and r->'raffle'->>'underEighteen' = 'false'
    and r->'account'->'guardian' = 'null'::jsonb and r->'account'->>'ageCheck' = 'active' and r->>'raffleOpen' = 'true'
    and r->>'removed' = 'false', 'lot ' || r;
  assert exists (select 1 from public.customers where id = sr.customer('adult') and name = 'Ada Adult' and email = 'adult@example.invalid'), 'account row';
  assert not exists (select 1 from public.customer_guardian_consents where customer_id = sr.customer('adult')), 'no guardian';
  r := sr.register('adult', '14_15', 'Eva', 'eva@example.invalid');
  assert r->'raffle'->>'participantNumber' = '1' and r->'raffle'->>'underEighteen' = 'false', 'again ' || r;
  assert (select count(*) from public.student_raffle_entries) = 1 and (select count(*) from public.customer_student_status) = 1, 'one row each';
  assert sr.mine('adult') = r - 'status', 'own view ' || sr.mine('adult');
  assert sr.mine('second')->'student' = 'null'::jsonb and sr.mine('second')->'raffle' = 'null'::jsonb, 'empty view';
  raise notice 'PASS SR-03 adult: student at once until 31.07.2027, lot 1 active without guardian, registering again changes nothing';
end $$;

-- SR-04 a minor of 16/17 registers: student at once, lot 2 is collected but waits for the in-person consent; the
-- guardian details sent along are ignored (no e-mail for the raffle).
do $$ declare r jsonb; begin
  r := sr.register('minor', '16_17', '  Eva Eltern ', ' Eltern@Example.invalid ');
  assert r->>'status' = 'registered' and r->'student'->>'source' = 'self', 'mark ' || r;
  assert r->'raffle'->>'participantNumber' = '2' and r->'raffle'->>'status' = 'awaiting_guardian' and r->'raffle'->>'underEighteen' = 'true'
    and r->'raffle'->>'stamps' = '0' and r->'raffle'->>'lots' = '1' and r->'raffle'->'guardianOnsite' = '{"consentedOn": null}', 'lot ' || r;
  assert r->'account'->'guardian' = 'null'::jsonb, 'no guardian stored ' || r;
  assert not exists (select 1 from public.customer_guardian_consents where customer_id = sr.customer('minor')), 'no guardian row';
  -- 16 or 17: the undeclared account takes "16 or older" and is active; only the lot waits.
  assert r->'account'->>'ageCheck' = 'active' and r->'account'->>'ageGroup' = '16_plus', 'account ' || r;
  raise notice 'PASS SR-04 minor 16/17: student at once, account active, lot waits for the in-person consent, no guardian e-mail';
end $$;

-- SR-05 guardian link for the account of a 14/15-year-old: sent with the restaurant's verified sender, asks for the
-- account only; a second link within 2 minutes is refused; corrected details before confirmation kill the old link
-- and a new one goes out at once; a later link replaces the previous one. The raffle, adults, strangers and unregistered
-- accounts get no link.
create table sr.tokens(name text primary key, token text);
do $$ declare r jsonb; begin
  assert sr.guardian_link('minor')->>'status' = 'not_requested', 'no link for the raffle';
  r := sr.register('second', '14_15', 'Falscher Name', 'falsch@example.invalid');
  assert r->'raffle'->>'participantNumber' = '3' and r->'raffle'->>'status' = 'awaiting_guardian', 'second ' || r;
  assert r->'account'->>'ageCheck' = 'awaiting_guardian' and r->'account'->>'ageGroup' = '14_15'
    and r->'account'->'guardian'->>'forAccount' = 'true' and r->'account'->'guardian'->>'forRaffle' = 'false'
    and r->'account'->'guardian'->'requestedAt' = 'null'::jsonb and r->'account'->'guardian'->>'linkExpired' = 'false', 'account ' || r;
  r := sr.guardian_link('second');
  assert r->>'status' = 'send' and r->>'token' ~ '^[0-9a-f]{64}$' and r->>'guardianEmail' = 'falsch@example.invalid'
    and r->>'guardianName' = 'Falscher Name' and r->>'customerName' = 'Sina Second' and r->>'requestCount' = '1'
    and r->'pending' = '{"account": true, "raffle": false}' and r->>'consentId' = sr.customer('second')::text
    and r->>'tenantName' = 'SR Restaurant A' and r->'sender'->>'email' = 'hallo@restaurant-a.example.invalid'
    and (r->>'expiresAt')::timestamptz between now() + interval '6 days 23 hours' and now() + interval '7 days 1 minute', 'send ' || r;
  assert (select token_hash = extensions.digest(r->>'token', 'sha256') from public.customer_guardian_consents where customer_id = sr.customer('second')), 'hash only';
  insert into sr.tokens values ('first', r->>'token');
  r := sr.guardian_link('second');
  assert r->>'status' = 'rate_limited' and (r->>'retryAfterSeconds')::int between 1 and 120, 'two minutes ' || r;
  r := sr.register('second', '14_15', 'Richtiger Name', 'richtig@example.invalid');
  assert r->'account'->'guardian'->>'email' = 'richtig@example.invalid' and r->'account'->'guardian'->'requestedAt' = 'null'::jsonb, 'corrected ' || r;
  assert sr.confirm((select token from sr.tokens where name = 'first'))->>'status' = 'invalid', 'old link dead';
  r := sr.guardian_link('second');
  assert r->>'status' = 'send' and r->>'guardianEmail' = 'richtig@example.invalid' and r->>'requestCount' = '1', 'new link at once ' || r;
  insert into sr.tokens values ('corrected', r->>'token');
  update public.customer_guardian_consents set requested_at = now() - interval '3 minutes' where customer_id = sr.customer('second');
  r := sr.guardian_link('second');
  assert r->>'status' = 'send' and r->>'requestCount' = '2' and r->>'token' <> (select token from sr.tokens where name = 'corrected'), 'replaced ' || r;
  insert into sr.tokens values ('second', r->>'token');
  assert sr.guardian_link('adult')->>'status' = 'not_requested', 'adult';
  assert sr.guardian_link('late')->>'status' = 'not_requested', 'unregistered';
  assert sr.step('service', format('select public.request_guardian_confirmation_v1(%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000b', sr.uid('second')))::jsonb->>'status' = 'not_requested', 'other restaurant';
  assert sr.mine('second')->'account'->'guardian'->>'requestedAt' is not null, 'requested shown';
  raise notice 'PASS SR-05 guardian link (14/15 account only): verified sender, 2-minute limit, corrected details and a new link replace the old; none for the raffle, adults or strangers';
end $$;

-- SR-06 confirmation: malformed, unknown and replaced links are invalid; an expired one says so; the current one
-- confirms the account once, a second click changes nothing; no new link afterwards. The e-mail confirmation does not
-- make the lot count (in-person consent only).
do $$ declare r jsonb; v_second text := (select token from sr.tokens where name = 'second'); begin
  assert sr.confirm('nicht-hex')->>'status' = 'invalid', 'malformed';
  assert sr.confirm(repeat('a', 64))->>'status' = 'invalid', 'unknown';
  assert sr.confirm((select token from sr.tokens where name = 'corrected'))->>'status' = 'invalid', 'replaced';
  update public.customer_guardian_consents set token_expires_at = now() - interval '1 second' where customer_id = sr.customer('second');
  r := sr.confirm(v_second);
  assert r->>'status' = 'expired' and r->>'tenantName' = 'SR Restaurant A', 'expired ' || r;
  assert sr.mine('second')->'account'->'guardian'->>'linkExpired' = 'true', 'expired shown';
  update public.customer_guardian_consents set token_expires_at = now() + interval '1 day' where customer_id = sr.customer('second');
  r := sr.confirm(v_second);
  assert r->>'status' = 'confirmed' and r->>'customerName' = 'Sina Second' and r->'confirmed' = '{"account": true, "raffle": false}', 'confirmed ' || r;
  assert sr.mine('second')->'account'->>'ageCheck' = 'active' and sr.mine('second')->'raffle'->>'status' = 'awaiting_guardian', 'account active, lot still waits';
  r := sr.confirm(v_second);
  assert r->>'status' = 'already_confirmed', 'second click ' || r;
  assert (select count(*) from public.customer_guardian_consents where account_confirmed_at is not null) = 1, 'once';
  assert sr.guardian_link('second')->>'status' = 'already_confirmed', 'no link after confirmation';
  -- Registering again after the confirmation keeps the confirmed guardian and asks for nothing.
  r := sr.register('second', '14_15', 'Jemand Anders', 'anders@example.invalid');
  assert r->>'status' = 'registered' and r->'account'->'guardian'->>'email' = 'richtig@example.invalid', 'kept ' || r;
  assert sr.register('second', '14_15')->>'status' = 'registered', 'no guardian needed any more';
  raise notice 'PASS SR-06 confirmation: invalid, replaced and expired links refused; confirms the account once; the lot still needs the in-person consent';
end $$;

-- SR-07 a raffle request stored by e-mail under 202611131601 asks for nothing: no link, and its token confirms no raffle.
do $$ declare r jsonb; v_token constant text := repeat('b', 64); begin
  perform public.guardian_consent_request('c5000000-0000-4000-8000-00000000000a', sr.customer('minor'), 'Alte Anfrage', 'alt@example.invalid', false, true);
  assert sr.guardian_link('minor')->>'status' = 'already_confirmed', 'no link for the raffle';
  update public.customer_guardian_consents set token_hash = extensions.digest(v_token, 'sha256'), token_expires_at = now() + interval '1 day'
  where customer_id = sr.customer('minor');
  r := sr.confirm(v_token);
  assert r->>'status' = 'raffle_onsite' and r->>'customerName' = 'Mia Minor' and r->'confirmed' = '{"account": false, "raffle": false}', 'no raffle confirmation ' || r;
  assert sr.confirm(v_token)->>'status' = 'raffle_onsite', 'again the same';
  assert (select raffle_confirmed_at is null from public.customer_guardian_consents where customer_id = sr.customer('minor')), 'nothing confirmed';
  assert sr.mine('minor')->'raffle'->>'status' = 'awaiting_guardian', 'lot still waits';
  -- A raffle the parent confirmed by e-mail under 202611131601, with the account part still open.
  update public.customer_guardian_consents set raffle_confirmed_at = now() - interval '1 day', for_account = true
  where customer_id = sr.customer('minor');
  r := sr.guardian_link('minor');
  assert r->>'status' = 'send' and r->'pending' = '{"account": true, "raffle": false}', 'link for the account only ' || r;
  r := sr.confirm(r->>'token');
  assert r->>'status' = 'confirmed' and r->'confirmed' = '{"account": true, "raffle": false}', 'account only ' || r;
  r := sr.confirm(v_token);
  assert r->>'status' = 'invalid', 'replaced link ' || r;
  assert (select raffle_confirmed_at < now() - interval '1 hour' and account_confirmed_at is not null
    from public.customer_guardian_consents where customer_id = sr.customer('minor')), 'stored raffle confirmation left as is';
  assert not (select public.guardian_raffle_closed(g) from public.customer_guardian_consents g where customer_id = sr.customer('minor')), 'never closed';
  assert sr.mine('minor')->'raffle'->>'status' = 'awaiting_guardian', 'old e-mail confirmation does not count';
  delete from public.customer_guardian_consents where customer_id = sr.customer('minor');
  raise notice 'PASS SR-07 an older raffle request or confirmation by e-mail: no raffle link, a raffle-only link answers raffle_onsite, the link confirms and reports only the account';
end $$;

-- SR-08 owner/admin switch: only owners and admins of the restaurant; removing excludes the lot and blocks
-- re-registration; setting again (source admin) and setting an unregistered account; audited only on change.
do $$ declare r jsonb; a constant text := 'c5000000-0000-4000-8000-00000000000a'; q constant text := 'select public.set_customer_student_v1(%L,%L,%s,%L)::text';
  v_adult text := sr.customer('adult')::text; begin
  assert sr.step('staff_a', format(q, a, v_adult, 'false', 'admin_ui')) = 'ERR:42501', 'staff';
  assert sr.step('owner_b', format(q, a, v_adult, 'false', 'admin_ui')) = 'ERR:42501', 'other restaurant';
  assert sr.step('owner_b', format(q, 'c5000000-0000-4000-8000-00000000000b', v_adult, 'false', 'admin_ui')) = 'ERR:P0002', 'foreign customer';
  assert sr.step('owner_s', format(q, 'c5000000-0000-4000-8000-000000000005', v_adult, 'false', 'admin_ui')) = 'ERR:42501', 'suspended';
  assert sr.step('owner_a', format(q, a, v_adult, 'false', 'web')) = 'ERR:22023', 'source';
  r := sr.step('owner_a', format(q, a, v_adult, 'false', 'admin_ui'))::jsonb;
  assert r->'student' = 'null'::jsonb, 'removed ' || r;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer.student_removed' and target = v_adult
    and actor_user_id = sr.uid('owner_a') and source = 'admin_ui' and previous->>'student' = 'true' and previous->>'source' = 'self'), 'audit removed';
  assert sr.mine('adult')->'raffle'->>'status' = 'excluded' and sr.mine('adult')->>'removed' = 'true', 'excluded';
  assert sr.register('adult', '18_plus')->>'status' = 'removed', 'cannot tick again';
  assert sr.step('admin_a', format(q, a, v_adult, 'false', 'api'))::jsonb->'student' = 'null'::jsonb, 'remove again';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'customer.student_removed') = 1, 'no audit without change';
  r := sr.step('admin_a', format(q, a, v_adult, 'true', 'ai'))::jsonb;
  assert r->'student'->>'source' = 'admin' and r->'student'->>'validUntil' = '2027-07-31', 'set again ' || r;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'customer.student_set' and target = v_adult and source = 'ai'), 'audit set';
  assert sr.mine('adult')->'raffle'->>'status' = 'active', 'lot back';
  r := sr.step('owner_a', format(q, a, 'c5000000-0000-4000-8000-000000000201', 'true', 'admin_ui'))::jsonb;
  assert r->'student'->>'source' = 'admin', 'unregistered account ' || r;
  assert (select set_by from public.customer_student_status where customer_id = 'c5000000-0000-4000-8000-000000000201') = sr.uid('owner_a'), 'set_by';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'customer.student_set') = 2, 'two sets';
  raise notice 'PASS SR-08 admin switch: owners/admins only, remove excludes the lot and blocks re-registration, set again, audited on change';
end $$;

-- SR-09 customer list: student filter, mark and lot per account, the number of students, the read log; positional
-- callers with 8 arguments still work.
do $$ declare j jsonb; names text; begin
  j := sr.list('owner_a', 'student');
  select string_agg(c->>'name', ',' order by c->>'name') into names from jsonb_array_elements(j->'customers') c;
  assert names = 'Ada Adult,Bert Ohneregistrierung,Mia Minor,Sina Second', 'students ' || names;
  assert (j->'counts'->>'students')::int = 4, 'count ' || j;
  assert (select c->'raffle' from jsonb_array_elements(j->'customers') c where c->>'name' = 'Mia Minor') = '{"status": "awaiting_guardian", "participantNumber": 2}', 'lot';
  assert (select c->'raffle' from jsonb_array_elements(j->'customers') c where c->>'name' = 'Bert Ohneregistrierung') = 'null'::jsonb, 'no lot';
  assert (select c->'student'->>'source' from jsonb_array_elements(j->'customers') c where c->>'name' = 'Sina Second') = 'self', 'mark';
  assert (select string_agg(c->>'name' || '=' || coalesce(c->>'ageCheck', '-'), ',' order by c->>'name') from jsonb_array_elements(j->'customers') c)
    = 'Ada Adult=active,Bert Ohneregistrierung=-,Mia Minor=active,Sina Second=active', 'age checks';
  j := sr.list('owner_a', 'not_student');
  assert not exists (select 1 from jsonb_array_elements(j->'customers') c where c->'student' <> 'null'::jsonb), 'not students ' || j;
  assert sr.step('owner_a', format('select public.list_customers_v1(p_tenant_id => %L, p_source => %L, p_student => %L)::text',
    'c5000000-0000-4000-8000-00000000000a', 'admin_ui', 'alle')) = 'ERR:22023', 'invalid filter';
  assert sr.step('staff_a', format('select public.list_customers_v1(p_tenant_id => %L, p_source => %L, p_student => %L)::text',
    'c5000000-0000-4000-8000-00000000000a', 'admin_ui', 'student')) = 'ERR:42501', 'staff';
  assert exists (select 1 from public.tenant_data_access_events where action = 'customers.listed' and details->>'student' = 'student'), 'read log';
  j := sr.step('owner_a', format('select public.list_customers_v1(%L,null,%L,%L,%L,50,0,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', 'account', 'all', 'name', 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') >= 4, 'positional ' || j;
  raise notice 'PASS SR-09 customer list: student filter, mark and lot per account, counts, read log, positional callers';
end $$;

-- SR-10 entry deadline: after 16.12.2026 20:00 a registration only sets the mark, without a lot and without a guardian.
do $$ declare r jsonb; begin
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() - interval '1 minute' $f$;
  r := sr.register('late', '16_17', 'Eltern Late', 'eltern-late@example.invalid');
  assert r->>'status' = 'registered' and r->'student'->>'source' = 'self' and r->'raffle' = 'null'::jsonb and r->>'raffleOpen' = 'false'
    and r->'account'->'guardian' = 'null'::jsonb, 'late ' || r;
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  raise notice 'PASS SR-10 entry deadline: later registrations only set the mark';
end $$;

-- SR-11 deletion: not before the draw; after it the owner deletes every entry of the restaurant (audited), the marks
-- stay. The cron deletes marks the day after valid_until and, from 31.01.2027, entries left over.
do $$ declare r jsonb; a constant text := 'c5000000-0000-4000-8000-00000000000a'; begin
  assert sr.step('owner_a', format('select public.delete_student_raffle_v1(%L,%L)::text', a, 'admin_ui')) = 'ERR:22023', 'before the draw';
  assert sr.step('staff_a', format('select public.delete_student_raffle_v1(%L,%L)::text', a, 'admin_ui')) = 'ERR:42501', 'staff';
  r := sr.step('service', 'select public.purge_student_data_v1()::text')::jsonb;
  assert r = '{"statuses": 0, "raffleEntries": 0}', 'nothing due ' || r;
  -- Restaurant B's entry must survive A's deletion.
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version)
  values ('c5000000-0000-4000-8000-00000000000b', 'c5000000-0000-4000-8000-000000000211', 1, false, 'teilnahme-2026-11-13');
  create or replace function public.student_raffle_drawn_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() - interval '1 minute' $f$;
  r := sr.step('owner_a', format('select public.delete_student_raffle_v1(%L,%L)::text', a, 'admin_ui'))::jsonb;
  assert r->>'deleted' = '3', 'deleted ' || r;
  assert not exists (select 1 from public.student_raffle_entries where tenant_id = a::uuid), 'A empty';
  assert exists (select 1 from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000b'), 'B kept';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'student_raffle.deleted' and previous->>'entries' = '3'), 'audit';
  assert not exists (select 1 from public.customer_guardian_consents where customer_id = sr.customer('minor')), 'raffle-only guardian deleted';
  assert (select not for_raffle and raffle_confirmed_at is null and account_confirmed_at is not null from public.customer_guardian_consents
    where customer_id = sr.customer('second')), 'account guardian kept without the raffle';
  assert (select count(*) from public.customer_student_status where tenant_id = a::uuid) = 5, 'marks stay';
  update public.customer_student_status set valid_until = current_date - 2 where customer_id = sr.customer('adult');
  create or replace function public.student_raffle_purge_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() - interval '1 minute' $f$;
  r := sr.step('service', 'select public.purge_student_data_v1()::text')::jsonb;
  assert r = '{"statuses": 1, "raffleEntries": 1}', 'purged ' || r;
  assert not exists (select 1 from public.customer_student_status where customer_id = sr.customer('adult')), 'mark gone';
  assert sr.mine('adult')->'student' = 'null'::jsonb, 'no mark';
  raise notice 'PASS SR-11 deletion: owner deletes after the draw (audited, own restaurant only); cron purges marks and leftovers';
end $$;
