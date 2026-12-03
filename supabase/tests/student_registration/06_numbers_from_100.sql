-- Participant numbers from 100 (202611172101, docs/GEWINNSPIEL.md): Köfteman's test entries 1 and 2 are gone with
-- everything kept only for the raffle while the accounts stay, every other entry (A's real number 3, B's number 1) is
-- unchanged, and NEW entries count up from 100 per restaurant in the sign-up, at the food truck, in the shop view and
-- in the draw overview. Runs after 06_test_entry.sql and the migrations from 202611172101. Each block raises on the
-- first failed assertion and prints PASS otherwise.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- N-02 the test entries 1 and 2 are removed with their in-person consent and raffle-only guardian row; everything else stays.
do $$ declare v_teen uuid := sr.customer('aa_teen'); begin
  assert (select string_agg(participant_number::text, ',' order by participant_number) from public.student_raffle_entries
    where tenant_id = 'c5000000-0000-4000-8000-00000000000a') = '3', 'A keeps only number 3';
  assert (select count(*) from public.student_raffle_entries) = (select count(*) from sr.kept_entries)
    and not exists (select * from sr.kept_entries except select * from public.student_raffle_entries), 'kept entries unchanged (A 3, B 1)';
  assert not exists (select 1 from public.student_raffle_guardian_onsite g where not exists
    (select 1 from public.student_raffle_entries e where e.id = g.entry_id)), 'no orphan consent';
  assert not exists (select 1 from public.student_raffle_guardian_onsite g join public.student_raffle_entries e on e.id = g.entry_id
    where e.customer_id = v_teen), 'in-person consent of 1 deleted';
  assert not exists (select 1 from public.customer_guardian_consents where customer_id = v_teen), 'raffle-only guardian row deleted';
  assert (select count(*) from public.customer_guardian_consents) = (select count(*) from sr.kept_guardians)
    and not exists (select * from sr.kept_guardians except select * from public.customer_guardian_consents), 'other guardian rows unchanged';
  assert not exists (select 1 from sr.kept_accounts k left join public.customers c on c.id = k.id
    where c.id is null or k.orders <> (select count(*) from public.orders o where o.customer_id = k.id)
      or k.age_group is distinct from (select age_group from public.customer_age_checks a where a.customer_id = k.id)), 'accounts, orders and age checks stay';
  assert sr.mine('aa_teen')->'raffle' = 'null'::jsonb and sr.mine('aa_new')->'raffle' = 'null'::jsonb, 'shop shows no entry for the test accounts';
  assert sr.mine('aa_social')->'raffle'->>'participantNumber' = '3', 'the real participant still sees number 3';
  raise notice 'PASS N-02 Köfteman''s test entries 1 and 2 are removed with their in-person consent and raffle-only guardian details; number 3, the other restaurant''s entries, accounts, orders and age checks stay';
end $$;

-- N-03 new entries count up from 100 per restaurant next to the kept number 3: sign-up, again, food truck, another
-- restaurant; the shop view, the audit and the draw overview show the numbers.
do $$ declare r jsonb; j jsonb; v_teen uuid := sr.customer('aa_teen'); begin
  r := sr.raffle_signup('aa_new', p_source => 'tiktok');
  assert r->>'status' = 'registered' and r->'raffle'->>'participantNumber' = '100', 'first new sign-up ' || r::text;
  assert sr.raffle_signup('aa_new')->'raffle'->>'participantNumber' = '100', 'again keeps its number';
  r := sr.onsite_add('owner_a', v_teen, 'Erika Eltern')::jsonb;
  assert r->'raffle'->>'participantNumber' = '101' and r->'raffle'->>'status' = 'active', 'food truck ' || r::text;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'student_raffle.onsite_added' and target = v_teen::text
    and next->>'participantNumber' = '101'), 'audit';
  assert sr.mine('aa_teen')->'raffle'->>'participantNumber' = '101', 'shop view ("Du bist dabei!")';
  assert sr.raffle_signup('aa_social')->'raffle'->>'participantNumber' = '3', 'the real participant signing up again keeps 3';
  r := sr.step('aa_student', format('select public.register_for_raffle_v1(%L,true,%L)::text', 'c5000000-0000-4000-8000-00000000000b', public.student_raffle_terms_version()))::jsonb;
  assert r->>'status' = 'registered' and r->'raffle'->>'participantNumber' = '100', 'other restaurant (has number 1) continues at 100 ' || r::text;
  j := sr.draw('owner_a')::jsonb;
  assert (select array_agg((x->>'participantNumber')::int) from jsonb_array_elements(j->'entries') x) = array[3, 100, 101], 'draw overview ' || (j->'entries')::text;
  raise notice 'PASS N-03 new numbers from 100 per restaurant: sign-up 100, food truck 101 (audit, shop view, draw overview) next to the kept 3; restaurant B continues at 100';
end $$;

-- N-04 the kept number 3 can still be excluded and included; a gap is not filled (the next is the highest + 1); a
-- restaurant without entries starts at 100.
do $$ begin
  assert sr.exclude('owner_a', sr.customer('aa_social'), true) not like 'ERR:%', 'exclude 3';
  assert sr.mine('aa_social')->'raffle'->>'status' = 'excluded' and sr.mine('aa_social')->'raffle'->>'participantNumber' = '3', 'still 3';
  assert sr.exclude('owner_a', sr.customer('aa_social'), false) not like 'ERR:%', 'include 3 again';
  delete from public.student_raffle_entries where customer_id = sr.customer('aa_new');
  assert sr.raffle_signup('race_a')->'raffle'->>'participantNumber' = '102', 'after a gap';
  delete from public.student_raffle_entries where customer_id = sr.customer('race_a');
  assert public.raffle_next_participant_number('c5000000-0000-4000-8000-000000000005') = 100, 'a restaurant without entries';
  raise notice 'PASS N-04 the kept number 3 can still be excluded and included; next is the highest + 1';
end $$;
