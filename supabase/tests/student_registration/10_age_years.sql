-- The age in years instead of an age group (202612011001, docs/KUNDENKONTO_ALTER.md): the derivation at its boundaries
-- (10, 13/14, 15/16, 17/18, 110, invalid input), the sign-up metadata, adding and correcting the age under Mein Konto
-- (set_my_age_v1) with the same rules (14/15 waits for the guardian, a waiting 14/15 cannot become older, under 14
-- changes nothing), an account from before the age rule adding its age, the raffle following a corrected age, /schueler
-- with the age (register_as_student_v2), existing groups kept, and grants. Runs after 09_auto_from_account.sql and every
-- migration. Each block raises on the first failed assertion and prints PASS otherwise. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create function sr.years(p_actor text) returns integer language sql stable as $$
  select age_years from public.customer_age_checks where customer_id = sr.customer(p_actor)
$$;
create function sr.set_age(p_actor text, p_years text, p_name text default null, p_email text default null) returns text language sql as $$
  select sr.step(p_actor, format('select public.set_my_age_v1(%L,%s,%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', p_years, p_name, p_email))
$$;
create function sr.student_years(p_actor text, p_years text, p_name text default null, p_email text default null) returns text language sql as $$
  select sr.step(p_actor, format('select public.register_as_student_v2(%L,%s,%L,%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a',
    p_years, p_name, p_email, public.student_raffle_terms_version()))
$$;
grant all on all functions in schema sr to public;

-- AY-01 the derivation: 10..13 no group (no account), 14/15 -> 14_15, 16/17 -> 16_17, 18..110 -> 18_plus, anything else invalid.
do $$ begin
  assert public.customer_age_group_for_years(10) is null and public.customer_age_group_for_years(13) is null, 'under 14';
  assert public.customer_age_group_for_years(14) = '14_15' and public.customer_age_group_for_years(15) = '14_15', '14/15';
  assert public.customer_age_group_for_years(16) = '16_17' and public.customer_age_group_for_years(17) = '16_17', '16/17';
  assert public.customer_age_group_for_years(18) = '18_plus' and public.customer_age_group_for_years(110) = '18_plus', '18+';
  assert public.customer_age_group_for_years(9) is null and public.customer_age_group_for_years(111) is null
    and public.customer_age_group_for_years(null) is null and public.customer_age_group_for_years(-5) is null, 'invalid';
  assert public.customer_age_years_valid(10) and public.customer_age_years_valid(110) and not public.customer_age_years_valid(9)
    and not public.customer_age_years_valid(111) and not public.customer_age_years_valid(null), 'valid range';
  raise notice 'PASS AY-01 derivation: 10-13 none, 14/15 14_15, 16/17 16_17, 18-110 18_plus, 9/111/null invalid';
end $$;

-- AY-02 sign-up: the age from the metadata ("age_years", number or digits) gives the group and is stored; under 14, out of
-- range, not a whole number, or only the old "age_group" leaves the account undeclared (Mein Konto asks).
do $$ begin
  perform sr.au_account('ay_13', 60, '{"name":"Dreizehn","age_years":13}');
  perform sr.au_account('ay_14', 61, '{"name":"Vierzehn","age_years":14}');
  perform sr.au_account('ay_17', 62, '{"name":"Siebzehn","age_years":"17"}');
  perform sr.au_account('ay_18', 63, '{"name":"Achtzehn","age_years":18}', interval '30 days');
  perform sr.au_account('ay_110', 64, '{"name":"Hundertzehn","age_years":110}');
  perform sr.au_account('ay_111', 65, '{"name":"Zuviel","age_years":111}');
  perform sr.au_account('ay_text', 66, '{"name":"Text","age_years":"siebzehn"}');
  perform sr.au_account('ay_frac', 67, '{"name":"Bruch","age_years":17.5}');
  perform sr.au_account('ay_group', 68, '{"name":"Altes Formular","age_group":"18_plus"}');
  perform sr.au_account('ay_10', 69, '{"name":"Zehn","age_years":10}');
  assert sr.age('ay_13') = 'undeclared' and sr.years('ay_13') is null, '13';
  assert sr.age('ay_10') = 'undeclared' and sr.years('ay_10') is null, '10';
  assert sr.age('ay_14') = '14_15' and sr.years('ay_14') = 14 and sr.account('ay_14')->>'ageCheck' = 'awaiting_guardian', '14';
  assert sr.age('ay_17') = '16_17' and sr.years('ay_17') = 17 and sr.account('ay_17')->>'ageCheck' = 'active', '17 as digits';
  assert sr.age('ay_18') = '18_plus' and sr.years('ay_18') = 18 and sr.account('ay_18')->>'ageCheck' = 'active', '18';
  assert sr.age('ay_110') = '18_plus' and sr.years('ay_110') = 110, '110';
  assert sr.age('ay_111') = 'undeclared' and sr.age('ay_text') = 'undeclared' and sr.age('ay_frac') = 'undeclared', 'invalid metadata';
  assert sr.age('ay_group') = 'undeclared' and sr.account('ay_group')->>'ageCheck' = 'undeclared', 'group without the age';
  assert sr.account('ay_17')->>'ageYears' = '17' and sr.account('ay_17')->>'ageRule' = 'true', 'account json ' || sr.account('ay_17')::text;
  assert (select declared_at is not null from public.customer_age_checks where customer_id = sr.customer('ay_18')), 'declared_at';
  raise notice 'PASS AY-02 sign-up: 14 -> 14_15 waiting, "17" -> 16_17, 18 and 110 -> 18_plus with the age stored; 10, 13, 111, text, 17.5 and the group alone stay undeclared';
end $$;

-- AY-03 set_my_age_v1: invalid input refused (22023), under 14 changes nothing, the age step activates from 16, 14/15
-- needs the guardian, a waiting 14/15 cannot become older but can change within 14/15 with the guardian on file.
do $$ declare r jsonb; begin
  assert sr.set_age('ay_13', '9') = 'ERR:22023' and sr.set_age('ay_13', '111') = 'ERR:22023' and sr.set_age('ay_13', 'null') = 'ERR:22023', 'invalid';
  assert sr.step('anon', format('select public.set_my_age_v1(%L,18)::text', 'c5000000-0000-4000-8000-00000000000a')) = 'ERR:42501', 'anon';
  r := sr.set_age('ay_13', '13')::jsonb;
  assert r->>'status' = 'under_14' and sr.age('ay_13') = 'undeclared' and sr.years('ay_13') is null, 'under 14 ' || r::text;
  r := sr.set_age('ay_10', '16')::jsonb;
  assert r->>'status' = 'declared' and r->>'ageCheck' = 'active' and r->>'ageGroup' = '16_17' and r->>'ageYears' = '16', '16 ' || r::text;
  r := sr.set_age('ay_text', '14')::jsonb;
  assert r->>'status' = 'invalid_guardian' and sr.age('ay_text') = 'undeclared', '14 without guardian ' || r::text;
  r := sr.set_age('ay_text', '14', 'Eva Eltern', 'eva-eltern@example.invalid')::jsonb;
  assert r->>'status' = 'declared' and r->>'ageCheck' = 'awaiting_guardian' and r->>'ageGroup' = '14_15'
    and r->'guardian'->>'email' = 'eva-eltern@example.invalid', '14 with guardian ' || r::text;
  r := sr.set_age('ay_text', '16')::jsonb;
  assert r->>'status' = 'age_locked' and sr.age('ay_text') = '14_15' and sr.years('ay_text') = 14, 'locked ' || r::text;
  r := sr.set_age('ay_text', '15')::jsonb;
  assert r->>'status' = 'declared' and sr.years('ay_text') = 15 and r->'guardian'->>'email' = 'eva-eltern@example.invalid', '15 keeps the guardian ' || r::text;
  assert sr.order('ay_text') like 'ERR:22023:account_inactive', 'waiting 14/15 cannot order';
  raise notice 'PASS AY-03 set_my_age_v1: 9/111/null refused, 13 changes nothing, 16 activates, 14 needs the guardian, a waiting 14/15 cannot become 16 but can say 15';
end $$;

-- AY-04 corrections of an active account: 18 -> 17 makes it 16_17 (no automatic raffle entry), 17 -> 18 makes it 18_plus;
-- an active 18+ that gives 15 waits for the guardian; legacy 16_plus is kept until the age is given.
do $$ declare r jsonb; begin
  r := sr.set_age('ay_110', '17')::jsonb;
  assert r->>'ageGroup' = '16_17' and r->>'ageYears' = '17' and r->>'ageCheck' = 'active', '110 -> 17 ' || r::text;
  assert not public.raffle_auto_age_ok(sr.customer('ay_110')), '17 not automatic';
  r := sr.set_age('ay_110', '18')::jsonb;
  assert r->>'ageGroup' = '18_plus' and public.raffle_auto_age_ok(sr.customer('ay_110')), '17 -> 18 ' || r::text;
  r := sr.set_age('ay_111', '19')::jsonb;
  r := sr.set_age('ay_111', '15', 'Paul Papa', 'paul-papa@example.invalid')::jsonb;
  assert r->>'ageGroup' = '14_15' and r->>'ageCheck' = 'awaiting_guardian', '19 -> 15 waits ' || r::text;
  perform sr.au_account('ay_legacy', 70, '{"name":"Lea Legacy"}');
  update public.customer_age_checks set age_group = '16_plus', declared_at = now() - interval '20 days' where customer_id = sr.customer('ay_legacy');
  assert sr.account('ay_legacy')->>'ageCheck' = 'active' and sr.account('ay_legacy')->'ageYears' = 'null'::jsonb, 'legacy kept';
  r := sr.set_age('ay_legacy', '18')::jsonb;
  assert r->>'ageGroup' = '18_plus' and r->>'ageYears' = '18', 'legacy adds the age ' || r::text;
  begin
    update public.customer_age_checks set age_group = '16_17' where customer_id = sr.customer('ay_legacy');
    assert false, 'group and age apart';
  exception when check_violation then null;
  end;
  raise notice 'PASS AY-04 corrections: 18 -> 17 -> 18 moves the group and the automatic raffle; 19 -> 15 waits for the guardian; 16_plus kept until the age is given; group and age cannot disagree';
end $$;

-- AY-05 an account from before the age rule (no age row) can add its age; then the same rules apply. A refused age
-- (14/15 without valid guardian details) leaves it without an age row, still able to order.
do $$ declare r jsonb; begin
  perform sr.au_account('ay_old', 71, '{"name":"Otto Alt"}', interval '400 days');
  delete from public.customer_age_checks where customer_id = sr.customer('ay_old');
  assert sr.account('ay_old')->>'ageCheck' = 'not_needed' and sr.account('ay_old')->>'ageRule' = 'true', 'old account';
  r := sr.set_age('ay_old', '15')::jsonb;
  assert r->>'status' = 'invalid_guardian' and sr.account('ay_old')->>'ageCheck' = 'not_needed'
    and not exists (select 1 from public.customer_age_checks where customer_id = sr.customer('ay_old')), '15 without guardian ' || r::text;
  r := sr.set_age('ay_old', '14', 'Otto Selbst', 'ay-old@example.invalid')::jsonb;
  assert r->>'status' = 'invalid_guardian' and sr.account('ay_old')->>'ageCheck' = 'not_needed'
    and not exists (select 1 from public.customer_age_checks where customer_id = sr.customer('ay_old')), '14 with own e-mail ' || r::text;
  r := sr.set_age('ay_old', '42')::jsonb;
  assert r->>'status' = 'declared' and r->>'ageGroup' = '18_plus' and r->>'ageYears' = '42' and r->>'ageCheck' = 'active', 'old adds ' || r::text;
  raise notice 'PASS AY-05 an account from before the age rule: a refused 14/15 leaves it as it was, 42 -> 18_plus, active';
end $$;

-- AY-06 the raffle follows a corrected age: an adult's automatic entry, corrected to 17, counts only with the parent's
-- consent at the food truck; corrected back to 18 it counts again.
do $$ begin perform sr.lk_order('ay_18', sr.kib()); end $$;
do $$ declare r jsonb; begin
  assert (sr.entry('ay_18')).entry_source = 'order' and sr.raffle('ay_18')->>'status' = 'active', 'automatic entry at 18';
  r := sr.set_age('ay_18', '17')::jsonb;
  assert (sr.entry('ay_18')).under_18 and sr.raffle('ay_18')->>'status' = 'awaiting_guardian', '17 waits ' || coalesce(sr.raffle('ay_18')::text, 'none');
  r := sr.set_age('ay_18', '18')::jsonb;
  assert not (sr.entry('ay_18')).under_18 and sr.raffle('ay_18')->>'status' = 'active', '18 again ' || coalesce(sr.raffle('ay_18')::text, 'none');
  r := sr.set_age('ay_18', '17')::jsonb;
  update public.student_raffle_entries set entry_source = null where customer_id = sr.customer('ay_18');
  r := sr.set_age('ay_18', '19')::jsonb;
  assert not (sr.entry('ay_18')).under_18 and sr.raffle('ay_18')->>'status' = 'active', 'entry without source at 19 ' || coalesce(sr.raffle('ay_18')::text, 'none');
  raise notice 'PASS AY-06 raffle: 18 automatic entry active, corrected to 17 waits for the parent at the food truck, back to 18 active, an entry without a source (before 202611172001) also active again from 18';
end $$;
do $$ begin perform sr.lk_order('ay_17', sr.kib()); end $$;
do $$ begin
  assert sr.entry('ay_17') is null, '17 gets no automatic entry';
  raise notice 'PASS AY-07 a 17-year-old''s paid Köfte im Brot creates no automatic entry';
end $$;

-- AY-08 /schueler with the age (register_as_student_v2): invalid refused, under 14 nothing, an undeclared account takes
-- the group and the age, a declared account with the same group stores the age.
do $$ declare r jsonb; begin
  perform sr.au_account('ay_school', 72, '{"name":"Sina Schule"}');
  perform sr.au_account('ay_school_b', 73, '{"name":"Ben Schule","age_years":16}');
  assert sr.student_years('ay_school', '9') = 'ERR:22023' and sr.student_years('ay_school', 'null') = 'ERR:22023', 'invalid';
  assert (sr.student_years('ay_school', '13')::jsonb)->>'status' = 'under_14' and sr.age('ay_school') = 'undeclared', 'under 14';
  r := sr.student_years('ay_school', '17')::jsonb;
  assert r->>'status' = 'registered' and r->'student' <> 'null'::jsonb and sr.age('ay_school') = '16_17' and sr.years('ay_school') = 17
    and r->'account'->>'ageYears' = '17', 'undeclared takes 17 ' || r::text;
  r := sr.student_years('ay_school_b', '17')::jsonb;
  assert r->>'status' = 'registered' and sr.years('ay_school_b') = 17 and r->'account'->>'ageYears' = '17', 'same group stores 17 ' || r::text;
  raise notice 'PASS AY-08 /schueler with the age: 9/null refused, 13 nothing, undeclared takes 17, 16 -> 17 stored';
end $$;

-- AY-09 grants: only signed-in customers call the RPCs; the helpers are internal.
do $$ begin
  assert has_function_privilege('authenticated', 'public.set_my_age_v1(uuid,integer,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.set_my_age_v1(uuid,integer,text,text)', 'execute'), 'set_my_age_v1';
  assert has_function_privilege('authenticated', 'public.register_as_student_v2(uuid,integer,text,text,text)', 'execute')
    and not has_function_privilege('anon', 'public.register_as_student_v2(uuid,integer,text,text,text)', 'execute'), 'register_as_student_v2';
  assert not has_function_privilege('authenticated', 'public.customer_age_years_store(uuid,integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.customer_age_group_for_years(integer)', 'execute'), 'helpers';
  raise notice 'PASS AY-09 grants: set_my_age_v1 and register_as_student_v2 for signed-in customers only, helpers internal';
end $$;
