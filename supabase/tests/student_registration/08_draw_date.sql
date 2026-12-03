-- Deadline and draw on 05.12.2026 (202611202101, docs/GEWINNSPIEL.md): the new dates, the new terms version, and after
-- the deadline no way in any more while the draw list (list_student_raffle_v1, the CSV "Teilnehmernummer;Lose" in the
-- admin) stays available with the lots as they were at the deadline. Runs after 07_lots_per_koefte.sql and
-- 202611202101. Each block raises on the first failed assertion and prints PASS otherwise. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- ND-01 the dates set by the owner: deadline 05.12.2026 17:00 Berlin (16:00 UTC), deletion after the draw from the
-- deadline on (the latest deletion, 31.01.2027, is not redefined; 02_checks.sql moved it for its own checks); terms of
-- 20.11. (b). Afterwards the checks move the deadline
-- relative to the clock, so they do not depend on the day they run.
do $$ begin
  assert public.student_raffle_closes_at() = timestamptz '2026-12-05 16:00:00+00', 'entry deadline 17:00 Berlin';
  assert public.student_raffle_drawn_at() = timestamptz '2026-12-05 16:00:00+00', 'deletion from the deadline on';
  assert public.student_raffle_drawn_at() >= public.student_raffle_closes_at(), 'deletion before the deadline';
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-20b', 'terms version';
  assert sr.facts('anon')->>'termsVersion' = 'teilnahme-2026-11-20b', 'facts terms';
  assert (sr.facts('anon')->>'closesAt')::timestamptz = timestamptz '2026-12-05 16:00:00+00', 'facts deadline';
  assert sr.raffle_signup('lk_buyer', p_version => 'teilnahme-2026-11-20')->>'status' = 'outdated_terms', 'old terms';
  assert not has_function_privilege('anon','public.student_raffle_closes_at()','execute')
    and not has_function_privilege('authenticated','public.student_raffle_drawn_at()','execute')
    and not has_function_privilege('authenticated','public.student_raffle_terms_version()','execute'), 'helpers open';
  raise notice 'PASS ND-01 dates: entry deadline 05.12.2026 17:00, deletion from then on, terms 20.11.(b)';
end $$;

-- ND-02 after the deadline: no sign-up, no 18+ confirmation, no entry at the food truck; an order placed afterwards
-- gives no lot; the draw list keeps every counting entry with its lots, and the shop says the raffle is closed.
do $$ declare j jsonb; e jsonb; v_lots integer; v_total integer; begin
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  j := sr.draw('owner_a')::jsonb;
  v_lots := (select (x->>'lots')::integer from jsonb_array_elements(j->'entries') x where x->>'customerId' = sr.customer('lk_buyer')::text);
  v_total := (j->'totals'->>'lots')::integer;
  assert v_lots > 1 and v_total >= v_lots, 'lots before the deadline ' || j::text;
  -- The deadline passes now: everything of 07 (earlier transactions) was before it, everything below is after it.
  execute format('create or replace function public.student_raffle_closes_at() returns timestamptz
    language sql stable set search_path = public, pg_temp as $f$ select %L::timestamptz $f$', now() - interval '1 microsecond');
  assert sr.raffle_signup('race_a')->>'status' = 'closed', 'sign-up closed';
  assert sr.confirm_adult('lk_buyer')->>'status' = 'closed', 'confirmation closed';
  assert sr.onsite_add('owner_a', sr.customer('lk_buyer'), 'Erika Eltern') = 'ERR:22023', 'food truck closed';
  assert sr.facts('anon')->>'open' = 'false', 'shop not open';
  assert sr.mine('lk_buyer')->>'raffleOpen' = 'false', 'account box not open';
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', 'c5000000-0000-4000-8000-000000000901', 'quantity', 3)));
  j := sr.draw('owner_a')::jsonb;
  assert j->>'raffleOpen' = 'false', 'draw list open';
  select x into e from jsonb_array_elements(j->'entries') x where x->>'customerId' = sr.customer('lk_buyer')::text;
  assert (e->>'lots')::integer = v_lots and e->>'counts' = 'true' and e->>'participantNumber' is not null, 'entry after the deadline ' || coalesce(e::text, 'missing');
  assert (j->'totals'->>'lots')::integer = v_total, 'totals after the deadline';
  create or replace function public.student_raffle_closes_at() returns timestamptz
  language sql stable set search_path = public, pg_temp as $f$ select now() + interval '30 days' $f$;
  raise notice 'PASS ND-02 after the deadline: no way in, later orders give no lot, the draw list keeps the lots (% for the buyer, % in all)', v_lots, v_total;
end $$;
