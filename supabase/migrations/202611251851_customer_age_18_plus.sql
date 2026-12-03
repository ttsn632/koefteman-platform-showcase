-- Every new customer account states its age group (docs/KUNDENKONTO_ALTER.md, owner's decision of 25.11.2026: "mach ab
-- heute so, dass die user die ein account erstellen alter angeben müssen"). Builds on 202611131601 and 202611172001.
-- Prepared migration ONLY: apply to production only on the owner's word, together with 202611251901 and the shop of the
-- same pull request.
--
-- * Age groups: '14_15', '16_17' and '18_plus' (the sign-up forms ask "Unter 14" / "14–15" / "16–17" / "18 oder
--   älter"; under 14 no account is created). Still no birth date: only the group and the time it was declared.
-- * '16_plus' stays valid for every account that has it (declared before this migration); nothing is changed or asked
--   again for existing accounts. A new declaration only takes '14_15', '16_17' or '18_plus': anything else (also
--   '16_plus' from an older form still open in a browser) leaves a new account undeclared and Mein Konto asks. Accounts
--   from before the age rule keep having no age row.
-- * The account is active from 16 ('16_17', '18_plus', '16_plus'); 14/15 still needs the guardian's e-mail confirmation.
-- * The /schueler registration stores the band it is given ('16_17' or '18_plus'; before: '16_plus') for an undeclared
--   account, and refines a legacy '16_plus' to it. A declared 14/15 still cannot become older.

alter table public.customer_age_checks drop constraint if exists customer_age_checks_age_group_check;
alter table public.customer_age_checks add constraint customer_age_checks_age_group_check
  check (age_group in ('14_15', '16_17', '18_plus', '16_plus'));
comment on column public.customer_age_checks.age_group is
  '14_15 (guardian confirms by e-mail), 16_17, 18_plus; 16_plus: declared before 202611251851 (16 or older, not split). Null: not declared yet. No birth date.';
comment on table public.customer_age_checks is
  'Age group of a customer account created under the age rule (null: not declared yet). No birth date. No row: account from before the rule.';

-- The age group an account may declare now (not the legacy '16_plus').
create function public.customer_age_group_valid(p_age_group text) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select p_age_group in ('14_15', '16_17', '18_plus') $$;
revoke all on function public.customer_age_group_valid(text) from public, anon, authenticated;

-- Every customer account created under the rule gets its age check row, with the group from the sign-up form (auth
-- user metadata "age_group"); without one (Google/Apple, an unknown value) it stays undeclared and Mein Konto asks.
create or replace function public.customer_age_check_on_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_band text; begin
  if new.auth_user_id is null or not exists (select 1 from public.customer_age_rules where tenant_id = new.tenant_id) then return new; end if;
  select u.raw_user_meta_data->>'age_group' into v_band from auth.users u where u.id = new.auth_user_id;
  if not coalesce(public.customer_age_group_valid(v_band), false) then v_band := null; end if;
  insert into public.customer_age_checks(customer_id, tenant_id, age_group, declared_at)
  values (new.id, new.tenant_id, v_band, case when v_band is not null then now() end)
  on conflict (customer_id) do nothing;
  return new;
end $$;
revoke all on function public.customer_age_check_on_insert() from public, anon, authenticated;

-- Whether a customer account may be used: no age check (account from before the rule, or a restaurant without it),
-- 16 or older, or 14/15 with the guardian's confirmation of the account.
create or replace function public.customer_account_active(p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select case when a.age_group in ('16_17', '18_plus', '16_plus') then true
      when a.age_group = '14_15' then exists (select 1 from public.customer_guardian_consents g where g.customer_id = a.customer_id and g.account_confirmed_at is not null)
      else false end
    from public.customer_age_checks a where a.customer_id = p_customer_id), true)
$$;
revoke all on function public.customer_account_active(uuid) from public, anon, authenticated;

-- declare_my_age_v1(tenant, group, guardian name, guardian e-mail): the age step of an account that is not active yet
-- (as in 202611131601). '16_17' and '18_plus' activate it; '14_15' stores the guardian (required) and waits for the
-- confirmation; anything else (also '16_plus') is refused ('invalid age group'). A declared 14/15 cannot become older ('age_locked').
create or replace function public.declare_my_age_v1(p_tenant_id uuid, p_age_group text, p_guardian_name text default null,
  p_guardian_email text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not coalesce(public.customer_age_group_valid(p_age_group), false) then raise exception 'invalid age group' using errcode = '22023'; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  if not exists (select 1 from public.customer_age_checks where customer_id = v_customer.id) or public.customer_account_active(v_customer.id) then
    return jsonb_build_object('status', 'not_needed') || public.customer_account_json(v_customer.id);
  end if;
  -- 14 or 15 once declared stays: only the guardian's details can be corrected.
  if p_age_group <> '14_15' and exists (select 1 from public.customer_age_checks where customer_id = v_customer.id and age_group = '14_15') then
    return jsonb_build_object('status', 'age_locked') || public.customer_account_json(v_customer.id);
  end if;
  if p_age_group = '14_15' then
    v_problem := public.guardian_details_problem(v_name, v_guardian, (select email from auth.users where id = auth.uid()));
    if v_problem is not null then return jsonb_build_object('status', 'invalid_guardian', 'field', v_problem); end if;
    perform public.guardian_consent_request(p_tenant_id, v_customer.id, v_name, v_guardian, true, false);
  end if;
  update public.customer_age_checks set age_group = p_age_group, declared_at = now() where customer_id = v_customer.id;
  return jsonb_build_object('status', 'declared') || public.customer_account_json(v_customer.id);
end $$;
revoke all on function public.declare_my_age_v1(uuid, text, text, text) from public, anon;
grant execute on function public.declare_my_age_v1(uuid, text, text, text) to authenticated;

-- register_as_student_v1 (/schueler): as in 202611172001, except that an undeclared account takes the exact band
-- ('14_15', '16_17' or '18_plus') and a legacy '16_plus' is refined to '16_17' or '18_plus'.
create or replace function public.register_as_student_v1(p_tenant_id uuid, p_age_group text, p_guardian_name text default null,
  p_guardian_email text default null, p_terms_version text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_email text; v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; s public.customer_student_status;
  a public.customer_age_checks; v_account_guardian boolean; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_age_group is null or p_age_group not in ('14_15', '16_17', '18_plus') then raise exception 'invalid age group' using errcode = '22023'; end if;
  select lower(btrim(u.email)) into v_email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
  if nullif(v_email, '') is null then return jsonb_build_object('status', 'email_unconfirmed'); end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  select * into a from public.customer_age_checks where customer_id = v_customer.id for update;
  -- The account of a 14/15-year-old (declared, or undeclared and registering as 14/15) still needs the guardian.
  v_account_guardian := a.customer_id is not null
    and coalesce(a.age_group, p_age_group) = '14_15'
    and not public.customer_account_active(v_customer.id);
  if v_account_guardian then
    v_problem := public.guardian_details_problem(v_name, v_guardian, v_email);
    if v_problem is not null then return jsonb_build_object('status', 'invalid_guardian', 'field', v_problem); end if;
  end if;
  select * into s from public.customer_student_status where customer_id = v_customer.id for update;
  if s.removed_at is not null then
    return jsonb_build_object('status', 'removed') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  -- An account that has not declared its age yet takes the band from here; a legacy "16 or older" gets the exact one.
  if a.customer_id is not null and (a.age_group is null or (a.age_group = '16_plus' and p_age_group in ('16_17', '18_plus'))) then
    update public.customer_age_checks set age_group = p_age_group, declared_at = now()
    where customer_id = v_customer.id returning * into a;
  end if;
  if s.customer_id is null then
    insert into public.customer_student_status(customer_id, tenant_id, source, valid_until)
    values (v_customer.id, p_tenant_id, 'self', public.student_status_valid_until())
    on conflict (customer_id) do nothing;
  elsif not public.customer_student_active(v_customer.id) then
    -- A mark that ran out but was not purged yet starts again.
    update public.customer_student_status set source = 'self', since = now(), set_by = null,
      valid_until = public.student_status_valid_until(), updated_at = now() where customer_id = v_customer.id;
  end if;
  if v_account_guardian then
    perform public.guardian_consent_request(p_tenant_id, v_customer.id, v_name, v_guardian, true, false);
  end if;
  return jsonb_build_object('status', 'registered') || public.student_self_json(p_tenant_id, v_customer.id);
end $$;
revoke all on function public.register_as_student_v1(uuid, text, text, text, text) from public, anon;
grant execute on function public.register_as_student_v1(uuid, text, text, text, text) to authenticated;
