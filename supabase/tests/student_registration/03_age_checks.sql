-- Age rule for new customer accounts (202611131601, docs/KUNDENKONTO_ALTER.md): band from the sign-up form, the age
-- step of accounts without one, 14/15 waiting for the guardian's confirmation of the account, the order guard, and
-- accounts from before the rule or in restaurants without it left alone. Runs after 02_checks.sql. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- AG-01 who gets an age check: a new account in A (with its band from the sign-up form, or undeclared); not an account
-- from before the rule, not an account in B (no rule), not a customer row without login.
do $$ declare j jsonb; begin
  j := sr.account('legacy');
  assert j->>'ageCheck' = 'not_needed', 'legacy ' || j;
  assert sr.order('legacy') = 'ok', 'legacy orders';
  perform sr.step('teen', format('select public.ensure_customer_account(%L)::text', 'c5000000-0000-4000-8000-00000000000a'));
  assert sr.account('teen')->>'ageCheck' = 'active' and sr.account('teen')->>'ageGroup' = '16_plus', 'band from sign-up';
  perform sr.step('social', format('select public.ensure_customer_account(%L)::text', 'c5000000-0000-4000-8000-00000000000a'));
  assert sr.account('social')->>'ageCheck' = 'undeclared' and sr.account('social')->'ageGroup' = 'null'::jsonb, 'Google/Apple without band';
  perform sr.step('social', format('select public.ensure_customer_account(%L)::text', 'c5000000-0000-4000-8000-00000000000b'));
  assert not exists (select 1 from public.customer_age_checks a join public.customers c on c.id = a.customer_id
    where c.tenant_id = 'c5000000-0000-4000-8000-00000000000b'), 'B has no rule';
  assert not exists (select 1 from public.customer_age_checks where customer_id = 'c5000000-0000-4000-8000-000000000201'), 'row without login';
  assert sr.step('anon', format('select public.get_my_account_status_v1(%L)::text', 'c5000000-0000-4000-8000-00000000000a')) = 'ERR:42501', 'anon';
  raise notice 'PASS AG-01 new accounts of a restaurant with the rule get an age check; older accounts and other restaurants none';
end $$;

-- AG-02 not active = no order: an undeclared account and a 14/15 account without confirmation are refused (hint
-- account_inactive), whichever path inserts the order; 16+ orders.
do $$ begin
  assert sr.order('social') = 'ERR:22023:account_inactive', 'undeclared ' || sr.order('social');
  assert sr.order('teen') = 'ok', '16+';
  perform sr.step('junior', format('select public.ensure_customer_account(%L)::text', 'c5000000-0000-4000-8000-00000000000a'));
  assert sr.account('junior')->>'ageCheck' = 'awaiting_guardian' and sr.account('junior')->'guardian' = 'null'::jsonb, 'junior waits';
  assert sr.order('junior') = 'ERR:22023:account_inactive', '14/15 without confirmation';
  raise notice 'PASS AG-02 accounts that are not active place no order; 16+ and older accounts do';
end $$;

-- AG-03 the age step: 16+ activates; again is not needed; an unknown band is refused; 14/15 needs a guardian who is not
-- the account itself and cannot become 16+ afterwards.
do $$ declare r jsonb; begin
  assert sr.step('social', format('select public.declare_my_age_v1(%L,%L,null,null)::text', 'c5000000-0000-4000-8000-00000000000a', '12_13')) = 'ERR:22023', 'band';
  r := sr.declare('social', '16_plus');
  assert r->>'status' = 'declared' and r->>'ageCheck' = 'active', 'social 16+ ' || r;
  assert sr.order('social') = 'ok', 'social orders';
  assert sr.declare('social', '14_15', 'Eva', 'eva@example.invalid')->>'status' = 'not_needed', 'already active';
  assert sr.declare('legacy', '14_15', 'Eva', 'eva@example.invalid')->>'status' = 'not_needed', 'legacy';
  r := sr.declare('junior', '14_15');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'name', 'name ' || r;
  r := sr.declare('junior', '14_15', 'Paula Papa', 'JUNIOR@example.invalid');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'same_email', 'own address ' || r;
  r := sr.declare('junior', '14_15', 'Paula Papa', 'papa@example.invalid');
  assert r->>'status' = 'declared' and r->>'ageCheck' = 'awaiting_guardian' and r->'guardian'->>'forAccount' = 'true'
    and r->'guardian'->>'forRaffle' = 'false' and r->'guardian'->>'email' = 'papa@example.invalid', 'junior guardian ' || r;
  assert sr.declare('junior', '16_plus')->>'status' = 'age_locked', 'cannot become 16+';
  assert sr.order('junior') = 'ERR:22023:account_inactive', 'still waiting';
  raise notice 'PASS AG-03 age step: 16+ active at once, 14/15 with a guardian, no switch to 16+ afterwards';
end $$;

-- AG-04 the guardian confirms the account with the same mechanism: link for the account only, one click, then the
-- account orders.
do $$ declare r jsonb; begin
  r := sr.guardian_link('junior');
  assert r->>'status' = 'send' and r->'pending' = '{"account": true, "raffle": false}' and r->>'customerName' = 'Jan Junior'
    and r->>'guardianName' = 'Paula Papa', 'link ' || r;
  r := sr.confirm(r->>'token');
  assert r->>'status' = 'confirmed' and r->'confirmed' = '{"account": true, "raffle": false}', 'confirm ' || r;
  assert sr.account('junior')->>'ageCheck' = 'active' and sr.account('junior')->'guardian'->>'accountConfirmedAt' is not null, 'active';
  assert sr.order('junior') = 'ok', 'junior orders';
  assert sr.guardian_link('junior')->>'status' = 'already_confirmed', 'nothing left';
  raise notice 'PASS AG-04 guardian confirms the 14/15 account through the shared link; then it orders';
end $$;

-- AG-05 an account signed up as 14/15 registers on /schueler as 18+: it stays 14/15, the guardian is required and the
-- lot waits for the in-person consent; the guardian's e-mail is asked for the account only (202611162001).
do $$ declare r jsonb; begin
  r := sr.register('kid', '18_plus');
  assert r->>'status' = 'invalid_guardian' and r->>'field' = 'name', 'guardian required ' || r;
  r := sr.register('kid', '18_plus', 'Karla Kid', 'karla@example.invalid');
  assert r->>'status' = 'registered' and r->'raffle'->>'underEighteen' = 'true' and r->'raffle'->>'status' = 'awaiting_guardian', 'lot ' || r;
  assert r->'account'->>'ageGroup' = '14_15' and r->'account'->>'ageCheck' = 'awaiting_guardian'
    and r->'account'->'guardian'->>'forAccount' = 'true' and r->'account'->'guardian'->>'forRaffle' = 'false', 'account ' || r;
  raise notice 'PASS AG-05 a 14/15 account registering as 18+ stays under 18: guardian required, lot awaiting_guardian';
end $$;

-- AG-06 the link limit is a window: 10 links within 24 hours wait until 24 hours after the last one; an older last link
-- or new guardian details start the count again.
do $$ declare r jsonb; begin
  update public.customer_guardian_consents set request_count = 10, requested_at = now() - interval '1 hour' where customer_id = sr.customer('kid');
  r := sr.guardian_link('kid');
  assert r->>'status' = 'rate_limited' and (r->>'retryAfterSeconds')::int between 23 * 3600 - 60 and 23 * 3600, 'window ' || r;
  update public.customer_guardian_consents set requested_at = now() - interval '25 hours' where customer_id = sr.customer('kid');
  r := sr.guardian_link('kid');
  assert r->>'status' = 'send' and r->>'requestCount' = '1', 'after 24 hours ' || r;
  update public.customer_guardian_consents set request_count = 10, requested_at = now() - interval '3 minutes' where customer_id = sr.customer('kid');
  assert sr.guardian_link('kid')->>'status' = 'rate_limited', 'limit reached';
  r := sr.register('kid', '14_15', 'Karl Kid', 'karl@example.invalid');
  assert r->'account'->'guardian'->>'email' = 'karl@example.invalid', 'corrected ' || r;
  r := sr.guardian_link('kid');
  assert r->>'status' = 'send' and r->>'requestCount' = '1' and r->>'guardianEmail' = 'karl@example.invalid', 'new details ' || r;
  raise notice 'PASS AG-06 link limit: 10 per 24 hours, then the wait until 24 hours after the last link; new details reset it';
end $$;

-- AG-07 18+ without a declared 14/15: an account from before the rule (no age row) and an undeclared account
-- (Google/Apple) register as 18+ without a guardian and get an active lot; the undeclared one becomes 16+.
do $$ declare r jsonb; begin
  r := sr.register('legacy', '18_plus');
  assert r->>'status' = 'registered' and r->'raffle'->>'underEighteen' = 'false' and r->'raffle'->>'status' = 'active'
    and r->'account'->>'ageCheck' = 'not_needed' and r->'account'->'guardian' = 'null'::jsonb, 'legacy ' || r;
  r := sr.register('apple', '18_plus');
  assert r->>'status' = 'registered' and r->'raffle'->>'underEighteen' = 'false' and r->'raffle'->>'status' = 'active'
    and r->'account'->>'ageCheck' = 'active' and r->'account'->>'ageGroup' = '16_plus' and r->'account'->'guardian' = 'null'::jsonb, 'undeclared ' || r;
  raise notice 'PASS AG-07 accounts without a declared 14/15 register as 18+ without a guardian; the lot is active';
end $$;
