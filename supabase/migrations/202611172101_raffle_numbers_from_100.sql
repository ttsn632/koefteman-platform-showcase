-- Raffle participant numbers from 100 (docs/GEWINNSPIEL.md, owner's decisions of 17.11.2026 and 18.11.2026). Builds on
-- 202611172001 (needed first). Prepared migration ONLY. Apply to production only on the owner's word.
--
-- * Entries number 1 and 2 of Köfteman (tenant slug 'koefteman') are the owner's own test sign-ups. They are removed
--   with everything kept only for the raffle, the same way as the deletion after the draw (student_raffle_delete): the
--   entries with their UTM values and source, their in-person consent (student_raffle_guardian_onsite, by cascade) and
--   guardian details kept only for the raffle (customer_guardian_consents of those two accounts: rows not for the
--   account are deleted, for_raffle is cleared on the others). Lots are never stored (counted from the orders on every
--   read). The customer accounts, their orders, age checks and student marks and the audit log stay.
-- * Every other entry stays as it is, with its number: number 3 of Köfteman is a real participant and keeps "3", and so
--   does anyone else who signed up before the migration runs.
-- * Guard: matched by restaurant and participant number, never by customer. The migration refuses ('raffle numbers from
--   100: ...') unless Köfteman has both entries number 1 and 2, signed up before 18.11.2026 00:00 (Berlin), so nothing
--   but those two test entries is ever deleted. On a database without the Köfteman restaurant (staging) or without any
--   raffle entry (a fresh one) nothing is deleted and only the new numbering is installed. It is checked first, before anything changes, and again under the
--   table lock right before the deletion, which must remove exactly two entries. Applied as the release runbook
--   prescribes (psql --single-transaction), a refusal at either check rolls back the whole file: nothing changes and the
--   old numbering stays. Only when the file is applied statement by statement does a refusal at the second check leave
--   the new numbering (from 100) active. Either way the migration can run again once that is sorted out.
-- * From then on NEW numbers of each restaurant start at 100: the next entry gets 100 (or the highest number + 1 once
--   that is 100 or more), then 101, and so on (raffle_next_participant_number, used by the sign-up on /gewinnspiel and
--   by the entry at the food truck, which never returns less than 100); existing entries below 100 keep their number.
--   The draw file (Teilnehmernummer;Lose), the admin list and "Du bist dabei!" show the numbers as before.

-- ---------------------------------------------------------------------------------------------
-- Guard first: refuse before anything changes
-- ---------------------------------------------------------------------------------------------
-- The owner's two test entries (ids, for this migration's session only), or none on a database without the Köfteman
-- restaurant or without any entry.
create function pg_temp.raffle_owner_test_entries(p_outcome text) returns uuid[]
language plpgsql as $$
declare v_tenant uuid; v_ids uuid[]; begin
  select id into v_tenant from public.tenants where slug = 'koefteman';
  if v_tenant is null or not exists (select 1 from public.student_raffle_entries) then return '{}'; end if;
  select coalesce(array_agg(id order by participant_number), '{}') into v_ids from public.student_raffle_entries
  where tenant_id = v_tenant and participant_number in (1, 2) and created_at < timestamptz '2026-11-18 00:00 Europe/Berlin';
  if cardinality(v_ids) <> 2 then
    raise exception 'raffle numbers from 100: expected the owner''s test entries number 1 and 2 of koefteman (signed up before 18.11.2026), found %; nothing %',
      cardinality(v_ids), p_outcome using errcode = '55000';
  end if;
  return v_ids;
end $$;
select pg_temp.raffle_owner_test_entries('changed');

-- ---------------------------------------------------------------------------------------------
-- Next participant number
-- ---------------------------------------------------------------------------------------------
-- The first participant number of a restaurant.
create or replace function public.raffle_first_participant_number() returns integer
language sql immutable set search_path = public, pg_temp as $$ select 100 $$;
revoke all on function public.raffle_first_participant_number() from public, anon, authenticated;

-- The next participant number of a restaurant: 100 for its first entry, then one more than the highest so far. Takes
-- the restaurant's lock first (held until the caller's transaction ends), so two entries at the same time never get the
-- same number.
create or replace function public.raffle_next_participant_number(p_tenant_id uuid) returns integer
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_number integer; begin
  perform pg_advisory_xact_lock(hashtextextended('student_raffle_number|' || p_tenant_id::text, 0));
  select greatest(coalesce(max(participant_number) + 1, 0), public.raffle_first_participant_number()) into v_number
  from public.student_raffle_entries where tenant_id = p_tenant_id;
  return v_number;
end $$;
revoke all on function public.raffle_next_participant_number(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The two ways in take their number from raffle_next_participant_number (otherwise as in 202611172001)
-- ---------------------------------------------------------------------------------------------
-- register_for_raffle_v1: the sign-up on /gewinnspiel, see 202611172001.
create or replace function public.register_for_raffle_v1(p_tenant_id uuid, p_adult boolean, p_terms_version text,
  p_utm_source text default null, p_utm_medium text default null, p_utm_campaign text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_email text; a public.customer_age_checks; e public.student_raffle_entries; v_number integer; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_adult is not true then return jsonb_build_object('status', 'adult_required'); end if;
  if p_terms_version is distinct from public.student_raffle_terms_version() then return jsonb_build_object('status', 'outdated_terms'); end if;
  if now() >= public.student_raffle_closes_at() then return jsonb_build_object('status', 'closed'); end if;
  select lower(btrim(u.email)) into v_email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
  if nullif(v_email, '') is null then return jsonb_build_object('status', 'email_unconfirmed'); end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  select * into a from public.customer_age_checks where customer_id = v_customer.id for update;
  if a.age_group is not distinct from '14_15' then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = v_customer.id for update;
  if e.id is not null and e.under_18 then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  if e.excluded_at is not null then
    return jsonb_build_object('status', 'excluded') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  -- 18 or older is also "16 or older" for an account that has not declared its age yet.
  if a.customer_id is not null and a.age_group is null then
    update public.customer_age_checks set age_group = '16_plus', declared_at = now() where customer_id = v_customer.id;
  end if;
  if e.id is null then
    -- The next participant number (from 100); its lock keeps two sign-ups from taking the same one.
    v_number := public.raffle_next_participant_number(p_tenant_id);
    insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version,
      adult_confirmed_at, entry_source, utm_source, utm_medium, utm_campaign)
    values (p_tenant_id, v_customer.id, v_number, false, p_terms_version, now(), 'online',
      public.raffle_utm_value(p_utm_source), public.raffle_utm_value(p_utm_medium), public.raffle_utm_value(p_utm_campaign));
  else
    update public.student_raffle_entries set adult_confirmed_at = coalesce(adult_confirmed_at, now()), terms_version = p_terms_version
    where id = e.id;
  end if;
  return jsonb_build_object('status', 'registered') || public.student_self_json(p_tenant_id, v_customer.id);
end $$;
revoke all on function public.register_for_raffle_v1(uuid, boolean, text, text, text, text) from public, anon;
grant execute on function public.register_for_raffle_v1(uuid, boolean, text, text, text, text) to authenticated;

-- add_raffle_onsite_v1: the entry of a 14-17-year-old at the food truck, see 202611172001.
create or replace function public.add_raffle_onsite_v1(p_tenant_id uuid, p_customer_id uuid, p_guardian_name text,
  p_consented_on date default null, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; c public.customers; e public.student_raffle_entries; g public.student_raffle_guardian_onsite;
  v_name text := nullif(btrim(coalesce(p_guardian_name, '')), ''); v_today date; v_on date; v_number integer; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_customer_id is null then raise exception 'invalid input' using errcode = '22023'; end if;
  v_today := (now() at time zone coalesce((select timezone from public.tenants where id = p_tenant_id), 'Europe/Berlin'))::date;
  v_on := coalesce(p_consented_on, v_today);
  if v_name is null or length(v_name) > 120 or v_on > v_today then raise exception 'invalid input' using errcode = '22023'; end if;
  select * into c from public.customers where id = p_customer_id and tenant_id = p_tenant_id for update;
  if c.id is null then raise exception 'customer not found' using errcode = 'P0002'; end if;
  if c.auth_user_id is null then raise exception 'no customer account' using errcode = '22023'; end if;
  if not public.customer_account_active(c.id) then raise exception 'account not active' using errcode = '22023'; end if;
  if now() >= public.student_raffle_closes_at() then raise exception 'raffle closed' using errcode = '22023'; end if;
  if exists (select 1 from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = c.id) then
    raise exception 'already registered' using errcode = '22023';
  end if;
  v_number := public.raffle_next_participant_number(p_tenant_id);
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version, entry_source)
  values (p_tenant_id, c.id, v_number, true, public.student_raffle_terms_version(), 'onsite') returning * into e;
  insert into public.student_raffle_guardian_onsite(entry_id, tenant_id, guardian_name, consented_on, recorded_by)
  values (e.id, p_tenant_id, v_name, v_on, auth.uid()) returning * into g;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.onsite_added', c.id::text,
    jsonb_build_object('entry', false), jsonb_build_object('entry', true, 'participantNumber', v_number, 'consentedOn', v_on));
  return jsonb_build_object('customerId', c.id, 'raffle', public.student_raffle_json(e),
    'guardianOnsite', jsonb_build_object('guardianName', g.guardian_name, 'consentedOn', g.consented_on, 'recordedAt', g.recorded_at));
end $$;
revoke all on function public.add_raffle_onsite_v1(uuid, uuid, text, date, text) from public, anon;
grant execute on function public.add_raffle_onsite_v1(uuid, uuid, text, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Remove the owner's test entries (numbers 1 and 2)
-- ---------------------------------------------------------------------------------------------
-- Last, once both ways in number from 100. One statement, so the guard (again, under the table lock) and the deletion
-- happen together or not at all.
do $$
declare v_ids uuid[]; v_customers uuid[]; v_deleted integer; begin
  lock table public.student_raffle_entries in exclusive mode;
  v_ids := pg_temp.raffle_owner_test_entries('deleted');
  select coalesce(array_agg(customer_id), '{}') into v_customers from public.student_raffle_entries where id = any(v_ids);
  delete from public.student_raffle_entries where id = any(v_ids);
  get diagnostics v_deleted = row_count;
  if v_deleted <> cardinality(v_ids) then
    raise exception 'raffle numbers from 100: deleted % entries instead of %; nothing deleted', v_deleted, cardinality(v_ids) using errcode = '55000';
  end if;
  delete from public.customer_guardian_consents where customer_id = any(v_customers) and not for_account;
  update public.customer_guardian_consents set for_raffle = false, raffle_confirmed_at = null
  where customer_id = any(v_customers) and for_raffle;
end $$;
drop function pg_temp.raffle_owner_test_entries(text);
