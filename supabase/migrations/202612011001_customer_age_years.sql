-- The age in years instead of an age group (docs/KUNDENKONTO_ALTER.md, owner 01.12.2026: "bitte frage nach seinem alter
-- also von jedem kunden und nicht nach einer range"). Builds on 202611251851 and 202611251901 (needed first).
-- Prepared migration ONLY: apply to production only on the owner's word, together with the shop of the same pull request.
--
-- * Every sign-up form asks "Wie alt bist du?" as a number (10 to 110, whole years) instead of the four groups. The
--   account stores that number (customer_age_checks.age_years) with the time it was given (declared_at, as before). Still
--   no birth date.
-- * The group stays the value every rule reads (account active, guardian e-mail, raffle): it is derived from the age when
--   the age is given (customer_age_group_for_years): 14 or 15 -> '14_15', 16 or 17 -> '16_17', 18 and older ->
--   '18_plus'; 10 to 13 creates no account and stores nothing (as "Unter 14" before). The derived group never moves by
--   itself: someone who gave 17 is treated as 16-17 until they correct their age, so nobody is treated as older than
--   they said. Storing the birth year would not be more exact (it is off by up to a year either way) and the owner asked
--   for the age.
-- * Sign-up: the forms send "age_years" in the account's metadata; the database takes the age from there and derives the
--   group (trigger customer_age_check_on_insert). An age outside 14..110, a non-number, or no "age_years" (Google/Apple,
--   or a sign-up form from before this migration still open in a browser that only sends "age_group") leaves the account
--   undeclared, and Mein Konto asks for the age.
-- * Existing accounts keep their group (also the legacy '16_plus') and are not asked again. Under Mein Konto -> Daten an
--   account can add or correct its age (set_my_age_v1), which re-derives the group with the same rules: 14/15 waits for
--   the guardian's e-mail confirmation (unless a guardian already confirmed the account), and a declared 14/15 whose
--   guardian has not confirmed yet cannot become older ('age_locked'); 10 to 13 is refused and changes nothing. An account
--   from before the age rule (no age row) can add its age in a restaurant with the rule; the same rules then apply.
-- * The raffle follows the corrected age: an entry of an account corrected below 18 counts only with the parent's
--   consent at the food truck (under_18, as an entry made there), one corrected to 18 or older is no longer treated as
--   under 18 unless it was made at the food truck.
-- * /schueler sends the age in years (register_as_student_v2); register_as_student_v1 and declare_my_age_v1 stay for a
--   shop page that is still open from before.

alter table public.customer_age_checks add column age_years smallint;
alter table public.customer_age_checks add constraint customer_age_checks_age_years_check check (age_years is null or (
  age_years between 14 and 110
  and age_group = case when age_years < 16 then '14_15' when age_years < 18 then '16_17' else '18_plus' end));
comment on column public.customer_age_checks.age_years is
  'Age in years the customer gave (14..110) at declared_at; age_group is derived from it. Null: given as a group only (before 202612011001) or not declared yet. No birth date.';
comment on table public.customer_age_checks is
  'Age of a customer account created under the age rule: the age in years (since 202612011001) and the group derived from it (null: not declared yet). No birth date. No row: account from before the rule.';

-- Whether an age in years is one the forms accept: a whole number from 10 to 110.
create function public.customer_age_years_valid(p_age_years integer) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select p_age_years is not null and p_age_years between 10 and 110 $$;
revoke all on function public.customer_age_years_valid(integer) from public, anon, authenticated;

-- The group an age gives: '14_15', '16_17' or '18_plus'; null under 14 (no account) and for an invalid age.
create function public.customer_age_group_for_years(p_age_years integer) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when not public.customer_age_years_valid(p_age_years) or p_age_years < 14 then null
    when p_age_years < 16 then '14_15' when p_age_years < 18 then '16_17' else '18_plus' end
$$;
revoke all on function public.customer_age_group_for_years(integer) from public, anon, authenticated;

-- The age from the sign-up metadata ("age_years", a JSON number or a string of digits); null when missing or invalid.
create function public.customer_age_years_from_metadata(p_meta jsonb) returns integer
language sql immutable set search_path = public, pg_temp as $$
  -- Nested CASE: the cast runs only on 1 to 3 digits.
  select case when jsonb_typeof(p_meta->'age_years') in ('number', 'string') and btrim(p_meta->>'age_years') ~ '^[0-9]{1,3}$' then
    case when public.customer_age_years_valid(btrim(p_meta->>'age_years')::integer) then btrim(p_meta->>'age_years')::integer end end
$$;
revoke all on function public.customer_age_years_from_metadata(jsonb) from public, anon, authenticated;

-- Every customer account created under the rule gets its age check row with the age from the sign-up form and the
-- group derived from it; without a valid age of 14 or more it stays undeclared and Mein Konto asks.
create or replace function public.customer_age_check_on_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_years integer; v_band text; begin
  if new.auth_user_id is null or not exists (select 1 from public.customer_age_rules where tenant_id = new.tenant_id) then return new; end if;
  select public.customer_age_years_from_metadata(u.raw_user_meta_data) into v_years from auth.users u where u.id = new.auth_user_id;
  v_band := public.customer_age_group_for_years(v_years);
  if v_band is null then v_years := null; end if;
  insert into public.customer_age_checks(customer_id, tenant_id, age_group, age_years, declared_at)
  values (new.id, new.tenant_id, v_band, v_years, case when v_band is not null then now() end)
  on conflict (customer_id) do nothing;
  return new;
end $$;
revoke all on function public.customer_age_check_on_insert() from public, anon, authenticated;

-- The account's state for the shop: as in 202611131601, plus "ageYears" (null when given as a group only or not yet)
-- and "ageRule" (whether the restaurant has the age rule, so Mein Konto offers to add or correct the age).
create or replace function public.customer_account_json(p_customer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.customer_age_checks; g public.customer_guardian_consents; v_rule boolean := false; begin
  if p_customer_id is not null then
    select * into a from public.customer_age_checks where customer_id = p_customer_id;
    select * into g from public.customer_guardian_consents where customer_id = p_customer_id;
    v_rule := exists (select 1 from public.customers c join public.customer_age_rules r on r.tenant_id = c.tenant_id where c.id = p_customer_id);
  end if;
  return jsonb_build_object(
    'ageCheck', case when a.customer_id is null then 'not_needed' when a.age_group is null then 'undeclared'
      when public.customer_account_active(p_customer_id) then 'active' else 'awaiting_guardian' end,
    'ageGroup', a.age_group,
    'ageYears', a.age_years,
    'ageRule', v_rule,
    'guardian', case when g.customer_id is not null then jsonb_build_object('name', g.guardian_name, 'email', g.guardian_email,
      'forAccount', g.for_account, 'forRaffle', g.for_raffle, 'requestedAt', g.requested_at,
      'linkExpired', g.requested_at is not null and (g.token_expires_at is null or g.token_expires_at <= now()),
      'accountConfirmedAt', g.account_confirmed_at, 'raffleConfirmedAt', g.raffle_confirmed_at) end);
end $$;
revoke all on function public.customer_account_json(uuid) from public, anon, authenticated;

-- Stores an age (valid, 14 or older) for a customer account with an age row, re-derives the group and moves the raffle
-- entry to match: below 18 it counts only with the parent's consent at the food truck (under_18), from 18 it is no
-- longer under 18 unless it was made at the food truck. Internal; the callers check the rules first.
create function public.customer_age_years_store(p_customer_id uuid, p_age_years integer) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_band text := public.customer_age_group_for_years(p_age_years); begin
  if v_band is null then raise exception 'invalid age' using errcode = '22023'; end if;
  update public.customer_age_checks set age_group = v_band, age_years = p_age_years, declared_at = now() where customer_id = p_customer_id;
  if v_band = '18_plus' then
    update public.student_raffle_entries set under_18 = false
    where customer_id = p_customer_id and under_18 and entry_source is distinct from 'onsite';
  else
    update public.student_raffle_entries set under_18 = true, adult_confirmed_at = null
    where customer_id = p_customer_id and not under_18;
  end if;
end $$;
revoke all on function public.customer_age_years_store(uuid, integer) from public, anon, authenticated;

-- set_my_age_v1(tenant, age in years, guardian name, guardian e-mail): adds or corrects the signed-in customer's age, as
-- the age step of an account that is not active yet and under Mein Konto -> Daten. Answer {"status", ...customer_account_json}:
-- declared; not_needed (restaurant without the age rule); under_14 (10 to 13: nothing changed, no account under 14);
-- age_locked (a declared 14/15 still waiting for the guardian cannot become older); invalid_guardian ({"field"}: at 14/15
-- the guardian's name and e-mail are required unless a guardian already confirmed the account; with a guardian already
-- on file and none given, that one stays). Refusals: 'authentication required' (42501), 'invalid age' (22023: not a
-- whole number from 10 to 110).
create function public.set_my_age_v1(p_tenant_id uuid, p_age_years integer, p_guardian_name text default null,
  p_guardian_email text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; a public.customer_age_checks; g public.customer_guardian_consents;
  v_band text := public.customer_age_group_for_years(p_age_years); v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not public.customer_age_years_valid(p_age_years) then raise exception 'invalid age' using errcode = '22023'; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  if not exists (select 1 from public.customer_age_rules where tenant_id = p_tenant_id) then
    return jsonb_build_object('status', 'not_needed') || public.customer_account_json(v_customer.id);
  end if;
  if v_band is null then return jsonb_build_object('status', 'under_14') || public.customer_account_json(v_customer.id); end if;
  select * into a from public.customer_age_checks where customer_id = v_customer.id for update;
  select * into g from public.customer_guardian_consents where customer_id = v_customer.id for update;
  -- 14 or 15 once declared stays until the guardian confirmed: only the age within 14/15 and the guardian's details change.
  if a.age_group = '14_15' and v_band <> '14_15' and g.account_confirmed_at is null then
    return jsonb_build_object('status', 'age_locked') || public.customer_account_json(v_customer.id);
  end if;
  if v_band = '14_15' and g.account_confirmed_at is null then
    if v_name is null and v_guardian is null and g.customer_id is not null and g.for_account then
      null; -- the guardian on file stays
    else
      v_problem := public.guardian_details_problem(v_name, v_guardian, (select email from auth.users where id = auth.uid()));
      if v_problem is not null then return jsonb_build_object('status', 'invalid_guardian', 'field', v_problem); end if;
      perform public.guardian_consent_request(p_tenant_id, v_customer.id, v_name, v_guardian, true, false);
    end if;
  end if;
  -- An account from before the age rule gets its age row now.
  insert into public.customer_age_checks(customer_id, tenant_id) values (v_customer.id, p_tenant_id) on conflict (customer_id) do nothing;
  perform public.customer_age_years_store(v_customer.id, p_age_years);
  return jsonb_build_object('status', 'declared') || public.customer_account_json(v_customer.id);
end $$;
revoke all on function public.set_my_age_v1(uuid, integer, text, text) from public, anon;
grant execute on function public.set_my_age_v1(uuid, integer, text, text) to authenticated;

-- register_as_student_v2(tenant, age in years, guardian name, guardian e-mail, terms version): /schueler with the age
-- in years. The group derived from the age goes through register_as_student_v1 (same rules: an undeclared account takes
-- it, a legacy 16_plus is refined, a declared 14/15 registers as 14/15); once registered, an account whose group matches
-- the age stores the age. An account declared with another group keeps it (the age is corrected under Mein Konto).
-- Answer as register_as_student_v1, plus under_14 (10 to 13: nothing stored). Refusals: as v1, 'invalid age' (22023).
create function public.register_as_student_v2(p_tenant_id uuid, p_age_years integer, p_guardian_name text default null,
  p_guardian_email text default null, p_terms_version text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_band text := public.customer_age_group_for_years(p_age_years); v_result jsonb; v_customer uuid; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not public.customer_age_years_valid(p_age_years) then raise exception 'invalid age' using errcode = '22023'; end if;
  if v_band is null then return jsonb_build_object('status', 'under_14'); end if;
  v_result := public.register_as_student_v1(p_tenant_id, v_band, p_guardian_name, p_guardian_email, p_terms_version);
  if v_result->>'status' is distinct from 'registered' then return v_result; end if;
  select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  if exists (select 1 from public.customer_age_checks where customer_id = v_customer and age_group = v_band
      and age_years is distinct from p_age_years) then
    perform public.customer_age_years_store(v_customer, p_age_years);
    return jsonb_build_object('status', 'registered') || public.student_self_json(p_tenant_id, v_customer);
  end if;
  return v_result;
end $$;
revoke all on function public.register_as_student_v2(uuid, integer, text, text, text) from public, anon;
grant execute on function public.register_as_student_v2(uuid, integer, text, text, text) to authenticated;
