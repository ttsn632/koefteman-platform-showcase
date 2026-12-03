-- Raffle for everyone from 18 on koefteman.de/gewinnspiel (docs/GEWINNSPIEL.md, owner's decisions of 16.11.2026).
-- Builds on 202611131601 and 202611162001 (both needed first). Prepared migration ONLY. Apply to production only on the
-- owner's word, ideally together with the other two.
--
-- * Who takes part: everyone from 18 (no student mark needed any more), addressed to Bad Nauheim, no proof of residence.
--   Online sign-up only with "Ich bin mindestens 18 Jahre alt" (register_for_raffle_v1); only the time of that
--   confirmation is stored, no birth date. The age 18 is the raffle's rule only: the customer account stays as in
--   202611131601 (from 14, at 14/15 confirmed by a parent by e-mail). An account declared 14/15 cannot sign up online.
-- * Under 18: no online sign-up. A 14-17-year-old comes to the food truck with a parent, who signs the consent form;
--   an owner/admin then enters the account in the admin (add_raffle_onsite_v1), which creates the entry and the
--   in-person consent in one step. The account must be active (customer_account_active). Nobody under 14 takes part.
-- * Lots for everyone: 1 for signing up + 1 per paid (payment_status 'paid'), not cancelled ONLINE order of the entry's
--   own account with a goods value of at least 5 € (subtotal_cents less the lines' discounts: after the goods discount,
--   without delivery fee, delivery discount and deposit), placed from the sign-up until the entry deadline (16.12.2026 20:00); at most 10 extra lots. Products
--   no longer matter: student_stamp_products only decides whether /schueler shows the student price (raffle_public_v1).
-- * Existing entries (from /schueler under 202611162001) are not changed or deleted. They count only once the person
--   confirmed "mind. 18" (confirm_raffle_adult_v1, account and /gewinnspiel) or, under 18, once the in-person consent is
--   recorded. Status order: excluded, active, awaiting_guardian, awaiting_adult (new).
-- * register_as_student_v1 (/schueler) sets only the student mark now; it creates no raffle entry and no longer checks
--   the raffle's terms version.
-- * Entry deadline 16.12.2026 20:00 for every way in: online sign-up, the 18+ confirmation, the entry at the food truck
--   and recording the in-person consent of an existing entry are refused afterwards ('closed' / 'raffle closed').
-- * Excluding: an owner/admin can exclude an entry from the raffle and take that back (set_raffle_excluded_v1, audited).
--   The student mark no longer excludes anything.
-- * Advertising source: utm_source, utm_medium and utm_campaign of the sign-up's address, stored on the entry (letters,
--   digits and ._- only, at most 100 characters each; anything else is dropped). No click id, no cookie. Deleted with
--   the entry (after the draw, at the latest 31.01.2027).
-- * Terms of participation: new version teilnahme-2026-11-17 (/teilnahme).
-- * Draw overview (list_student_raffle_v1) gains source, 18+ confirmation, exclusion and the totals per source;
--   list_customers_v1 counts the raffle entries ("raffle").

-- ---------------------------------------------------------------------------------------------
-- Owner's rules (16.11.2026)
-- ---------------------------------------------------------------------------------------------
create or replace function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-17' $$;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;

-- An online order gives an extra lot from this goods value (after discounts, without delivery fee and deposit): 5 €.
create function public.raffle_min_order_cents() returns integer
language sql immutable set search_path = public, pg_temp as $$ select 500 $$;
revoke all on function public.raffle_min_order_cents() from public, anon, authenticated;

-- A UTM value as stored: letters, digits and ._- only, 1-100 characters; anything else is dropped (null).
create function public.raffle_utm_value(p_value text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when btrim(coalesce(p_value, '')) ~ '^[A-Za-z0-9._-]{1,100}$' then btrim(p_value) end
$$;
revoke all on function public.raffle_utm_value(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Entries (existing rows stay as they are: the new columns are empty for them)
-- ---------------------------------------------------------------------------------------------
alter table public.student_raffle_entries
  add column adult_confirmed_at timestamptz,
  add column entry_source text check (entry_source in ('online', 'onsite', 'schueler')),
  add column utm_source text check (utm_source ~ '^[A-Za-z0-9._-]{1,100}$'),
  add column utm_medium text check (utm_medium ~ '^[A-Za-z0-9._-]{1,100}$'),
  add column utm_campaign text check (utm_campaign ~ '^[A-Za-z0-9._-]{1,100}$'),
  add column excluded_at timestamptz,
  add column excluded_by uuid references auth.users(id) on delete set null,
  add constraint student_raffle_entries_adult_check check (adult_confirmed_at is null or not under_18);
comment on table public.student_raffle_entries is
  'The raffle (koefteman.de/gewinnspiel): 1 lot per entry + 1 per paid online order from 5 €. From 18 online with the 18+ confirmation; 14-17 entered at the food truck with the in-person consent. Deleted after the draw.';
comment on column public.student_raffle_entries.adult_confirmed_at is 'When the participant confirmed "Ich bin mindestens 18 Jahre alt" (no birth date).';
comment on column public.student_raffle_entries.entry_source is 'online (/gewinnspiel), onsite (entered at the food truck), schueler (/schueler before 202611172001; also when empty).';

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
-- The extra lots' orders of an entry ("stamps" in the JSON, as before): paid, not cancelled online orders of the
-- entry's own account with a goods value of at least 5 € (subtotal_cents less order_items.discount_cents: after the goods
-- discount; orders.discount_cents also holds the delivery discount, which does not count; without deposit), placed
-- from the sign-up until the entry deadline. Counted on every read, so a cancellation or refund takes it back at once.
-- Not capped (lots are). Replaces the 202611162001 rule (stamp products).
create or replace function public.student_raffle_stamps(e public.student_raffle_entries) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then 0 else (
    select count(*)::integer from public.orders o
    where o.tenant_id = e.tenant_id and o.customer_id = e.customer_id and o.channel = 'online'
      and o.status <> 'cancelled' and o.payment_status = 'paid'
      and o.created_at >= e.created_at and o.created_at < public.student_raffle_closes_at()
      and o.subtotal_cents - coalesce((select sum(i.discount_cents) from public.order_items i where i.order_id = o.id), 0)
        >= public.raffle_min_order_cents()) end
$$;
revoke all on function public.student_raffle_stamps(public.student_raffle_entries) from public, anon, authenticated;

-- excluded: an owner/admin excluded the entry; active: 18+ confirmed, or the in-person consent is recorded;
-- awaiting_guardian: under 18 without the in-person consent; awaiting_adult: an entry from /schueler (18+ declared there)
-- whose "mind. 18" is not confirmed yet. The student mark no longer matters. Replaces the 202611162001 rule.
create or replace function public.student_raffle_status(e public.student_raffle_entries) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then null
    when e.excluded_at is not null then 'excluded'
    when not e.under_18 and e.adult_confirmed_at is not null then 'active'
    when e.under_18 and exists (select 1 from public.student_raffle_guardian_onsite g where g.entry_id = e.id) then 'active'
    when e.under_18 then 'awaiting_guardian'
    else 'awaiting_adult' end
$$;
revoke all on function public.student_raffle_status(public.student_raffle_entries) from public, anon, authenticated;

-- The source of an entry: online, onsite or schueler (also for entries from before this migration).
create function public.student_raffle_source(e public.student_raffle_entries) returns text
language sql immutable set search_path = public, pg_temp as $$ select coalesce(e.entry_source, 'schueler') $$;
revoke all on function public.student_raffle_source(public.student_raffle_entries) from public, anon, authenticated;

-- The raffle part of an entry for the shop: as in 202611162001, plus adultConfirmed and source.
create or replace function public.student_raffle_json(e public.student_raffle_entries) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_stamps integer; v_on date; begin
  if e.id is null then return null; end if;
  v_stamps := public.student_raffle_stamps(e);
  select consented_on into v_on from public.student_raffle_guardian_onsite where entry_id = e.id;
  return jsonb_build_object('participantNumber', e.participant_number, 'underEighteen', e.under_18,
    'status', public.student_raffle_status(e), 'stamps', v_stamps,
    'lots', 1 + least(v_stamps, public.student_raffle_max_stamp_lots()), 'maxStampLots', public.student_raffle_max_stamp_lots(),
    'adultConfirmed', e.adult_confirmed_at is not null, 'source', public.student_raffle_source(e),
    'guardianOnsite', case when e.under_18 then jsonb_build_object('consentedOn', v_on) end);
end $$;
revoke all on function public.student_raffle_json(public.student_raffle_entries) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop: public facts of the raffle (anyone)
-- ---------------------------------------------------------------------------------------------
-- raffle_public_v1(tenant): what /gewinnspiel and /schueler show before anyone signs in. Answer {"closesAt", "open",
-- "termsVersion", "studentOfferLive"}: studentOfferLive is true while a student offer product (student_stamp_products,
-- e.g. the Schüler-Combo) is listed in the shop (is_available) and not "Bald verfügbar". An unknown or suspended
-- restaurant is never open and has no live offer.
create function public.raffle_public_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('closesAt', public.student_raffle_closes_at(),
    'open', now() < public.student_raffle_closes_at() and exists (select 1 from public.tenants t where t.id = p_tenant_id and t.is_active),
    'termsVersion', public.student_raffle_terms_version(),
    'studentOfferLive', exists (select 1 from public.student_stamp_products s
      join public.products p on p.id = s.product_id and p.tenant_id = s.tenant_id
      join public.tenants t on t.id = s.tenant_id and t.is_active
      where s.tenant_id = p_tenant_id and p.is_available and not public.product_is_coming_soon(p.tenant_id, p.coming_soon, p.available_from)))
$$;
revoke all on function public.raffle_public_v1(uuid) from public;
grant execute on function public.raffle_public_v1(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop: sign-up (signed-in customer)
-- ---------------------------------------------------------------------------------------------
-- register_for_raffle_v1(tenant, adult, terms version, utm_source, utm_medium, utm_campaign): the signed-in customer
-- signs up on /gewinnspiel. Needs a confirmed e-mail address and "Ich bin mindestens 18 Jahre alt" (p_adult true).
-- An account that declared 14/15 is refused; an account that has not declared its age yet takes "16 or older". A new
-- entry gets the next participant number, the 18+ confirmation, source 'online' and the UTM values (invalid ones are
-- dropped). An existing entry that is not under 18 gets the 18+ confirmation and the new terms version (its number,
-- source and lots stay). Answer {"status", ...student_self_json}:
--   registered; adult_required (p_adult not true); outdated_terms; email_unconfirmed; closed (after the entry deadline,
--   nothing stored); under_18 (account declared 14/15, or an entry under 18: only at the food truck); excluded.
-- Refusals: 'authentication required' (42501), 'Restaurant is not available'.
create function public.register_for_raffle_v1(p_tenant_id uuid, p_adult boolean, p_terms_version text,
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
    -- Participant numbers count up per restaurant; the lock keeps two sign-ups from taking the same one.
    perform pg_advisory_xact_lock(hashtextextended('student_raffle_number|' || p_tenant_id::text, 0));
    select coalesce(max(participant_number), 0) + 1 into v_number from public.student_raffle_entries where tenant_id = p_tenant_id;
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

-- confirm_raffle_adult_v1(tenant, terms version): an existing entry (from /schueler) confirms "Ich bin mindestens 18
-- Jahre alt" and the current terms; its lots count from then on, also those collected before. Answer {"status",
-- ...student_self_json}: confirmed (also when it already was), not_registered, under_18 (an entry under 18 or an
-- account declared 14/15: only the in-person consent counts), excluded, outdated_terms, closed (after the entry deadline).
-- Refusals: 'authentication required' (42501).
create function public.confirm_raffle_adult_v1(p_tenant_id uuid, p_terms_version text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer uuid; e public.student_raffle_entries; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_terms_version is distinct from public.student_raffle_terms_version() then return jsonb_build_object('status', 'outdated_terms'); end if;
  if now() >= public.student_raffle_closes_at() then return jsonb_build_object('status', 'closed'); end if;
  select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = v_customer for update;
  if e.id is null then return jsonb_build_object('status', 'not_registered') || public.student_self_json(p_tenant_id, v_customer); end if;
  if e.under_18 or exists (select 1 from public.customer_age_checks where customer_id = v_customer and age_group = '14_15') then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer);
  end if;
  if e.excluded_at is not null then return jsonb_build_object('status', 'excluded') || public.student_self_json(p_tenant_id, v_customer); end if;
  update public.student_raffle_entries set adult_confirmed_at = coalesce(adult_confirmed_at, now()), terms_version = p_terms_version
  where id = e.id;
  return jsonb_build_object('status', 'confirmed') || public.student_self_json(p_tenant_id, v_customer);
end $$;
revoke all on function public.confirm_raffle_adult_v1(uuid, text) from public, anon;
grant execute on function public.confirm_raffle_adult_v1(uuid, text) to authenticated;

-- register_as_student_v1 (/schueler): as in 202611162001, but it sets only the student mark: no raffle entry (the raffle
-- is /gewinnspiel now) and no check of the raffle's terms version (p_terms_version is ignored). Guardian details are
-- required, and asked by e-mail, only for the ACCOUNT of a 14/15-year-old that is not active yet. Answer {"status",
-- ...student_self_json}: registered, email_unconfirmed, removed, invalid_guardian ({"field"}).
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
    and coalesce(a.age_group, case when p_age_group = '14_15' then '14_15' else '16_plus' end) = '14_15'
    and not public.customer_account_active(v_customer.id);
  if v_account_guardian then
    v_problem := public.guardian_details_problem(v_name, v_guardian, v_email);
    if v_problem is not null then return jsonb_build_object('status', 'invalid_guardian', 'field', v_problem); end if;
  end if;
  select * into s from public.customer_student_status where customer_id = v_customer.id for update;
  if s.removed_at is not null then
    return jsonb_build_object('status', 'removed') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  -- An account that has not declared its age yet takes the band from here.
  if a.customer_id is not null and a.age_group is null then
    update public.customer_age_checks set age_group = case when p_age_group = '14_15' then '14_15' else '16_plus' end, declared_at = now()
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

-- ---------------------------------------------------------------------------------------------
-- Admin, API and AI (member JWT; owners and admins)
-- ---------------------------------------------------------------------------------------------
-- add_raffle_onsite_v1(tenant, customer, guardian name, date, source): a 14-17-year-old came to the food truck with a
-- parent, who signed the consent form. Creates the entry (under 18, source 'onsite', current terms version, the next
-- participant number) and the in-person consent (name 1-120 characters, date default today in the restaurant's time
-- zone, not in the future; the recorder is the signed-in member) in one step. The customer must have an active
-- customer account (customer_account_active: from 14, at 14/15 confirmed by a parent). Audited as
-- student_raffle.onsite_added with the date only (never the guardian's name).
-- Answer {"customerId", "raffle": student_raffle_json, "guardianOnsite": {"guardianName", "consentedOn", "recordedAt"}}.
-- Refusals: 'customer not found' (P0002), 'no customer account' (22023, a customer without a login),
-- 'account not active' (22023), 'already registered' (22023), 'raffle closed' (22023), 'invalid input' (22023), role 42501.
create function public.add_raffle_onsite_v1(p_tenant_id uuid, p_customer_id uuid, p_guardian_name text,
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
  perform pg_advisory_xact_lock(hashtextextended('student_raffle_number|' || p_tenant_id::text, 0));
  select coalesce(max(participant_number), 0) + 1 into v_number from public.student_raffle_entries where tenant_id = p_tenant_id;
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

-- set_student_guardian_onsite_v1 (202611162001): unchanged, except that a consent can no longer be recorded after the
-- entry deadline (16.12.2026 20:00): 'raffle closed' (22023), nothing stored. Withdrawing a consent still works.
create or replace function public.set_student_guardian_onsite_v1(p_tenant_id uuid, p_customer_id uuid, p_consent boolean,
  p_guardian_name text default null, p_consented_on date default null, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; e public.student_raffle_entries; g public.student_raffle_guardian_onsite;
  v_name text := nullif(btrim(coalesce(p_guardian_name, '')), ''); v_today date; v_on date; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_consent is null or p_customer_id is null then raise exception 'invalid input' using errcode = '22023'; end if;
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = p_customer_id for update;
  if e.id is null then raise exception 'raffle entry not found' using errcode = 'P0002'; end if;
  select * into g from public.student_raffle_guardian_onsite where entry_id = e.id;
  if p_consent then
    if not e.under_18 then raise exception 'consent not needed' using errcode = '22023'; end if;
    if now() >= public.student_raffle_closes_at() then raise exception 'raffle closed' using errcode = '22023'; end if;
    v_today := (now() at time zone coalesce((select timezone from public.tenants where id = p_tenant_id), 'Europe/Berlin'))::date;
    v_on := coalesce(p_consented_on, v_today);
    if v_name is null or length(v_name) > 120 or v_on > v_today then raise exception 'invalid input' using errcode = '22023'; end if;
    insert into public.student_raffle_guardian_onsite(entry_id, tenant_id, guardian_name, consented_on, recorded_by)
    values (e.id, p_tenant_id, v_name, v_on, auth.uid())
    on conflict (entry_id) do update set guardian_name = excluded.guardian_name, consented_on = excluded.consented_on,
      recorded_by = excluded.recorded_by, recorded_at = now();
    if g.entry_id is null or g.consented_on is distinct from v_on or g.guardian_name is distinct from v_name then
      insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
      values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.guardian_onsite_set', p_customer_id::text,
        jsonb_build_object('consent', g.entry_id is not null, 'consentedOn', g.consented_on),
        jsonb_build_object('consent', true, 'consentedOn', v_on));
    end if;
  elsif g.entry_id is not null then
    delete from public.student_raffle_guardian_onsite where entry_id = e.id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.guardian_onsite_removed', p_customer_id::text,
      jsonb_build_object('consent', true, 'consentedOn', g.consented_on), jsonb_build_object('consent', false));
  end if;
  select * into g from public.student_raffle_guardian_onsite where entry_id = e.id;
  return jsonb_build_object('customerId', p_customer_id, 'raffle', public.student_raffle_json(e),
    'guardianOnsite', case when g.entry_id is not null then jsonb_build_object('guardianName', g.guardian_name,
      'consentedOn', g.consented_on, 'recordedAt', g.recorded_at) end);
end $$;
revoke all on function public.set_student_guardian_onsite_v1(uuid, uuid, boolean, text, date, text) from public, anon;
grant execute on function public.set_student_guardian_onsite_v1(uuid, uuid, boolean, text, date, text) to authenticated;

-- set_raffle_excluded_v1(tenant, customer, excluded, source): excludes an entry from the raffle (its lots no longer
-- count; the entry and its number stay) or takes that back. Audited as student_raffle.excluded /
-- student_raffle.included, only on change. Answer {"customerId", "raffle": student_raffle_json}.
-- Refusals: 'raffle entry not found' (P0002), 'invalid input' (22023), role 42501.
create function public.set_raffle_excluded_v1(p_tenant_id uuid, p_customer_id uuid, p_excluded boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; e public.student_raffle_entries; v_was boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_excluded is null or p_customer_id is null then raise exception 'invalid input' using errcode = '22023'; end if;
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = p_customer_id for update;
  if e.id is null then raise exception 'raffle entry not found' using errcode = 'P0002'; end if;
  v_was := e.excluded_at is not null;
  if p_excluded is distinct from v_was then
    update public.student_raffle_entries set excluded_at = case when p_excluded then now() end,
      excluded_by = case when p_excluded then auth.uid() end
    where id = e.id returning * into e;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, case when p_excluded then 'student_raffle.excluded' else 'student_raffle.included' end,
      p_customer_id::text, jsonb_build_object('excluded', v_was), jsonb_build_object('excluded', p_excluded));
  end if;
  return jsonb_build_object('customerId', p_customer_id, 'raffle', public.student_raffle_json(e));
end $$;
revoke all on function public.set_raffle_excluded_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_raffle_excluded_v1(uuid, uuid, boolean, text) to authenticated;

-- list_student_raffle_v1(tenant, source, customer): the draw overview as in 202611162001 (read-logged as
-- student_raffle.listed), plus per entry "source" {"kind": online | onsite | schueler, "utmSource", "utmMedium",
-- "utmCampaign"}, "adultConfirmed" and "excludedAt", the header "minOrderCents" and "sources": [{"kind", "utmSource",
-- "utmMedium", "utmCampaign", "participants", "counting"}] (most participants first). Status as student_raffle_status.
create or replace function public.list_student_raffle_v1(p_tenant_id uuid, p_source text default 'api', p_customer_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_entries jsonb; v_sources jsonb; begin
  perform public.tenant_data_access(p_tenant_id, p_source, 'student_raffle.listed', jsonb_build_object('customer', p_customer_id is not null));
  with rows as (
    select e.*, c.name customer_name, public.student_raffle_stamps(e) stamps, public.student_raffle_status(e) status,
      public.student_raffle_source(e) kind,
      g.guardian_name, g.consented_on, g.recorded_at, coalesce(nullif(btrim(m.raw_user_meta_data->>'name'), ''), m.email) recorded_by_name
    from public.student_raffle_entries e
    join public.customers c on c.id = e.customer_id
    left join public.student_raffle_guardian_onsite g on g.entry_id = e.id
    left join auth.users m on m.id = g.recorded_by
    where e.tenant_id = p_tenant_id and (p_customer_id is null or e.customer_id = p_customer_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('customerId', customer_id, 'participantNumber', participant_number,
      'name', customer_name, 'underEighteen', under_18, 'status', status, 'stamps', stamps,
      'lots', 1 + least(stamps, public.student_raffle_max_stamp_lots()), 'counts', status = 'active', 'registeredAt', created_at,
      'adultConfirmed', adult_confirmed_at is not null, 'excludedAt', excluded_at,
      'source', jsonb_build_object('kind', kind, 'utmSource', utm_source, 'utmMedium', utm_medium, 'utmCampaign', utm_campaign),
      'guardianOnsite', case when consented_on is not null then jsonb_build_object('guardianName', guardian_name,
        'consentedOn', consented_on, 'recordedAt', recorded_at, 'recordedBy', recorded_by_name) end)
    order by participant_number), '[]'::jsonb)
  into v_entries from rows;
  select coalesce(jsonb_agg(x order by (x->>'participants')::integer desc, x->>'kind', x->>'utmSource', x->>'utmMedium', x->>'utmCampaign'), '[]'::jsonb)
  into v_sources from (
    select jsonb_build_object('kind', s->>'kind', 'utmSource', s->>'utmSource', 'utmMedium', s->>'utmMedium', 'utmCampaign', s->>'utmCampaign',
      'participants', count(*), 'counting', count(*) filter (where (r->>'counts')::boolean)) x
    from jsonb_array_elements(v_entries) r cross join lateral (select r->'source' s) src
    group by s->>'kind', s->>'utmSource', s->>'utmMedium', s->>'utmCampaign'
  ) grouped;
  return jsonb_build_object('raffleOpen', now() < public.student_raffle_closes_at(), 'closesAt', public.student_raffle_closes_at(),
    'maxStampLots', public.student_raffle_max_stamp_lots(), 'minOrderCents', public.raffle_min_order_cents(),
    'stampProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
      from public.student_stamp_products s join public.products p on p.id = s.product_id where s.tenant_id = p_tenant_id), '[]'::jsonb),
    'totals', jsonb_build_object('participants', jsonb_array_length(v_entries),
      'counting', (select count(*) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean),
      'lots', coalesce((select sum((x->>'lots')::integer) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean), 0)),
    'sources', v_sources, 'entries', v_entries);
end $$;
revoke all on function public.list_student_raffle_v1(uuid, text, uuid) from public, anon;
grant execute on function public.list_student_raffle_v1(uuid, text, uuid) to authenticated;

-- list_customers_v1 (202611131601) unchanged, except that counts gain "raffle": the number of accounts with a raffle
-- entry (the admin shows Kunden -> Gewinnspiel once there is one). Each row's "raffle" status follows
-- student_raffle_status (now also awaiting_adult).
create or replace function public.list_customers_v1(p_tenant_id uuid, p_search text default null, p_kind text default 'all',
  p_newsletter text default 'all', p_sort text default 'last_order', p_limit integer default 50, p_offset integer default 0,
  p_source text default 'api', p_student text default 'all') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_search text := nullif(lower(btrim(coalesce(p_search, ''))), ''); v_counts jsonb; v_rows jsonb; v_has_more boolean; begin
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or p_kind is null or p_kind not in ('all', 'account', 'guest')
     or p_newsletter is null or p_newsletter not in ('all', 'confirmed', 'pending', 'unsubscribed', 'none')
     or p_student is null or p_student not in ('all', 'student', 'not_student')
     or p_sort is null or p_sort not in ('last_order', 'revenue', 'orders', 'name') or length(v_search) > 200 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  perform public.tenant_data_access(p_tenant_id, p_source, 'customers.listed', jsonb_build_object('search', v_search is not null,
    'kind', p_kind, 'newsletter', p_newsletter, 'student', p_student, 'sort', p_sort, 'limit', p_limit, 'offset', p_offset));
  with accounts as (
    select c.id, c.name, nullif(lower(btrim(c.email)), '') email, coalesce(c.verified_phone, nullif(btrim(c.phone), '')) phone, c.created_at
    from public.customers c where c.tenant_id = p_tenant_id
  ), counted as (
    select o.id, o.customer_id, nullif(lower(btrim(o.customer_email)), '') email, o.customer_name, nullif(btrim(o.customer_phone), '') phone,
      o.total_cents, o.created_at
    from public.orders o
    where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
      and (o.customer_id is not null or nullif(btrim(o.customer_email), '') is not null)
  ), by_email as (
    select distinct on (a.email) a.email, a.id from accounts a where a.email is not null order by a.email, a.created_at, a.id
  ), attributed as (
    select o.*, coalesce(o.customer_id, m.id) account_id
    from counted o left join by_email m on o.customer_id is null and m.email = o.email
  ), people as (
    select 'account' kind, a.id customer_id, a.name, a.email, a.phone, a.created_at registered_at,
      count(o.id) orders, coalesce(sum(o.total_cents), 0) revenue, min(o.created_at) first_at, max(o.created_at) last_at
    from accounts a left join attributed o on o.account_id = a.id
    group by a.id, a.name, a.email, a.phone, a.created_at
    union all
    select 'guest', null, (array_agg(o.customer_name order by o.created_at desc, o.id))[1], o.email,
      (array_agg(o.phone order by o.created_at desc, o.id) filter (where o.phone is not null))[1], null,
      count(*), sum(o.total_cents), min(o.created_at), max(o.created_at)
    from attributed o where o.account_id is null
    group by o.email
  ), listed as (
    select p.*, ns.status newsletter, public.student_status_json(ss) student,
      case when re.id is not null then jsonb_build_object('participantNumber', re.participant_number, 'status', public.student_raffle_status(re)) end raffle,
      case when ac.customer_id is not null then public.customer_account_json(p.customer_id)->>'ageCheck' end age_check
    from people p
    left join public.newsletter_subscribers ns on ns.tenant_id = p_tenant_id and ns.email = p.email
    left join public.customer_student_status ss on ss.customer_id = p.customer_id and ss.tenant_id = p_tenant_id
    left join public.student_raffle_entries re on re.customer_id = p.customer_id and re.tenant_id = p_tenant_id
    left join public.customer_age_checks ac on ac.customer_id = p.customer_id and ac.tenant_id = p_tenant_id
  ), counts as (
    select jsonb_build_object('customers', count(*), 'accounts', count(*) filter (where kind = 'account'),
      'guests', count(*) filter (where kind = 'guest'), 'subscribed', count(*) filter (where newsletter = 'confirmed'),
      'students', count(*) filter (where student is not null), 'raffle', count(*) filter (where raffle is not null)) c
    from listed
  ), page as (
    select row_number() over (order by case p_sort when 'revenue' then -revenue when 'orders' then -orders else 0 end,
        case when p_sort = 'name' then lower(coalesce(name, email, '')) end,
        last_at desc nulls last, lower(coalesce(name, email, '')), email, customer_id) n,
      jsonb_build_object('kind', kind, 'customerId', customer_id, 'name', name, 'email', email, 'phone', phone,
        'orders', orders, 'revenueCents', revenue, 'firstOrderAt', first_at, 'lastOrderAt', last_at, 'registeredAt', registered_at,
        'newsletter', newsletter, 'student', student, 'raffle', raffle, 'ageCheck', age_check) row
    from (
      select * from listed
      where (p_kind = 'all' or kind = p_kind)
        and (p_newsletter = 'all' or (p_newsletter = 'none' and newsletter is null) or newsletter = p_newsletter)
        and (p_student = 'all' or (p_student = 'student') = (student is not null))
        and (v_search is null or strpos(lower(concat_ws(' ', name, email, phone)), v_search) > 0)
      order by case p_sort when 'revenue' then -revenue when 'orders' then -orders else 0 end,
        case when p_sort = 'name' then lower(coalesce(name, email, '')) end,
        last_at desc nulls last, lower(coalesce(name, email, '')), email, customer_id
      limit p_limit + 1 offset p_offset
    ) ordered_page
  )
  select (select c from counts),
    coalesce((select jsonb_agg(row order by n) from page where n <= p_limit), '[]'::jsonb),
    coalesce((select count(*) > p_limit from page), false)
  into v_counts, v_rows, v_has_more;
  return jsonb_build_object('currency', (select currency from public.tenants where id = p_tenant_id), 'counts', v_counts,
    'customers', v_rows, 'hasMore', v_has_more);
end $$;
revoke all on function public.list_customers_v1(uuid, text, text, text, text, integer, integer, text, text) from public, anon;
grant execute on function public.list_customers_v1(uuid, text, text, text, text, integer, integer, text, text) to authenticated;
