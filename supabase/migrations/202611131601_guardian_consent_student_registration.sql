-- Age rule for new customer accounts, parent/guardian confirmation (double opt-in) and the student registration on
-- koefteman.de/schueler (docs/KUNDENKONTO_ALTER.md, docs/SCHUELERANGEBOT.md stage 2 of 3).
-- Prepared migration ONLY. Apply to production only on the owner's word.
--
-- * Age rule (customer_age_rules, customer_age_checks): in a restaurant with the rule switched on (this migration
--   switches it on for Köfteman and its staging test shop), every NEW customer account declares an age band: 16 or
--   older is active at once; 14 or 15 is active only after a parent or guardian confirmed by e-mail link; there are no
--   accounts under 14 (the shop does not offer it). No birth date, no ID: the band is all that is stored. Accounts that
--   exist before the rule (no age check row) are not touched. "Not active" means: the account cannot place an order
--   (a trigger on orders refuses it, for every path: e-mail/password, Google/Apple and checkout sign-up) and the
--   account page shows only the age step until it is done. A new account without a band (e.g. Google/Apple sign-in)
--   declares it on the account page (declare_my_age_v1); the shop's sign-up forms send the band as user metadata.
-- * Guardian confirmation (customer_guardian_consents): ONE mechanism for both purposes, one row per customer account:
--   the guardian's name and e-mail address, what the confirmation is for (the account of a 14/15-year-old, the raffle
--   lot of a student under 18, or both) and when each was confirmed. The ordering Worker mails a link (valid 7 days,
--   only its SHA-256 stored, a new link replaces the old one, one link per 2 minutes, 10 per 24 hours); the guardian's
--   click confirms everything that was pending. Nothing else about the guardian is stored.
-- * Student mark (customer_student_status): a customer account ticks "Ich bin Schüler/in" on /schueler and is a
--   student at once (self-declaration, no student ID). Owners and admins see it under Kunden -> Kunden and set or remove
--   it (set_customer_student_v1, audited). A removed mark stays as removed so the account cannot tick it again. Valid
--   until 31.07.2027, deleted by the cron the day after. Basis of the student offer (stage 3); no price reads it yet.
-- * Raffle entry (student_raffle_entries): registering is 1 lot without purchase until 16.12.2026 20:00
--   (Europe/Berlin), with a participant number for the paper stamp card. Only "under 18" is stored. Under 18 the lot is
--   active once the guardian confirmed the raffle.
-- * Deletion of raffle data: owners/admins after the draw (delete_student_raffle_v1, from 18.12.2026), otherwise the
--   cron on 31.01.2027: the entries and every guardian detail kept only for the raffle.
-- * Newsletter: unchanged; the voluntary box on /schueler (from 16) uses the existing double opt-in (source 'account').
-- * list_customers_v1 gains the student filter (p_student, last argument) and per account the mark, the lot and the
--   age check.

-- ---------------------------------------------------------------------------------------------
-- Dates set by Köfteman's owner (13.11.2026)
-- ---------------------------------------------------------------------------------------------
create function public.student_status_valid_until() returns date
language sql stable set search_path = public, pg_temp as $$ select date '2027-07-31' $$;
create function public.student_raffle_closes_at() returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select timestamptz '2026-12-16 20:00:00 Europe/Berlin' $$;
create function public.student_raffle_drawn_at() returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select timestamptz '2026-12-18 00:00:00 Europe/Berlin' $$;
create function public.student_raffle_purge_at() returns timestamptz
language sql stable set search_path = public, pg_temp as $$ select timestamptz '2027-01-31 00:00:00 Europe/Berlin' $$;
-- The version of the terms of participation (/teilnahme) next to the mandatory checkbox on /schueler. A changed text
-- gets a new version; a registration with another version is refused (the page reloads).
create function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-13' $$;
revoke all on function public.student_status_valid_until() from public, anon, authenticated;
revoke all on function public.student_raffle_closes_at() from public, anon, authenticated;
revoke all on function public.student_raffle_drawn_at() from public, anon, authenticated;
revoke all on function public.student_raffle_purge_at() from public, anon, authenticated;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tables (no Data API access: everything goes through the functions below)
-- ---------------------------------------------------------------------------------------------
create table public.customer_age_rules (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled_at timestamptz not null default now()
);
alter table public.customer_age_rules enable row level security;
revoke all on table public.customer_age_rules from anon, authenticated, service_role;
comment on table public.customer_age_rules is
  'Restaurants whose new customer accounts declare an age band (16+, or 14-15 with guardian confirmation). Accounts created before stay as they are.';

create table public.customer_age_checks (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  age_group text check (age_group in ('14_15', '16_plus')),
  declared_at timestamptz,
  created_at timestamptz not null default now(),
  check ((age_group is null) = (declared_at is null))
);
create index customer_age_checks_tenant_idx on public.customer_age_checks(tenant_id);
alter table public.customer_age_checks enable row level security;
revoke all on table public.customer_age_checks from anon, authenticated, service_role;
comment on table public.customer_age_checks is
  'Age band of a customer account created under the age rule (null: not declared yet). No birth date. No row: account from before the rule.';

create table public.customer_guardian_consents (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  guardian_name text not null,
  guardian_email text not null,
  for_account boolean not null default false,
  for_raffle boolean not null default false,
  token_hash bytea,
  token_expires_at timestamptz,
  requested_at timestamptz,
  request_count integer not null default 0,
  account_confirmed_at timestamptz,
  raffle_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  check (for_account or for_raffle),
  check (account_confirmed_at is null or for_account),
  check (raffle_confirmed_at is null or for_raffle)
);
create unique index customer_guardian_consents_token_idx on public.customer_guardian_consents(token_hash) where token_hash is not null;
alter table public.customer_guardian_consents enable row level security;
revoke all on table public.customer_guardian_consents from anon, authenticated, service_role;
comment on table public.customer_guardian_consents is
  'Parent/guardian confirmation of a minor''s account (14-15) and/or raffle lot (under 18): name, e-mail, confirmation times; the link only as SHA-256.';

create table public.customer_student_status (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null check (source in ('self', 'admin')),
  since timestamptz not null default now(),
  set_by uuid references auth.users(id) on delete set null,
  valid_until date not null,
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index customer_student_status_tenant_idx on public.customer_student_status(tenant_id);
alter table public.customer_student_status enable row level security;
revoke all on table public.customer_student_status from anon, authenticated, service_role;
comment on table public.customer_student_status is
  'Student mark of a customer account (self-declared on /schueler or set by an owner/admin). Removed marks stay as removed; every mark is deleted after valid_until.';

create table public.student_raffle_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  participant_number integer not null check (participant_number > 0),
  under_18 boolean not null,
  terms_version text not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, customer_id),
  unique (tenant_id, participant_number)
);
alter table public.student_raffle_entries enable row level security;
revoke all on table public.student_raffle_entries from anon, authenticated, service_role;
comment on table public.student_raffle_entries is
  'Raffle of the student offer: 1 lot per registration; under 18 active after the guardian''s confirmation. Deleted after the draw.';

-- The rule is on for Köfteman and its staging test shop (test-bestellen.koefteman.example).
insert into public.customer_age_rules(tenant_id) select id from public.tenants where slug in ('koefteman', 'staging-test')
on conflict (tenant_id) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Age check of new accounts
-- ---------------------------------------------------------------------------------------------
-- Every customer account created under the rule gets its age check row, with the band from the sign-up form
-- (auth user metadata "age_group": '14_15' or '16_plus'); without one (Google/Apple, older forms) it stays undeclared.
create function public.customer_age_check_on_insert() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_band text; begin
  if new.auth_user_id is null or not exists (select 1 from public.customer_age_rules where tenant_id = new.tenant_id) then return new; end if;
  select u.raw_user_meta_data->>'age_group' into v_band from auth.users u where u.id = new.auth_user_id;
  if v_band is null or v_band not in ('14_15', '16_plus') then v_band := null; end if;
  insert into public.customer_age_checks(customer_id, tenant_id, age_group, declared_at)
  values (new.id, new.tenant_id, v_band, case when v_band is not null then now() end)
  on conflict (customer_id) do nothing;
  return new;
end $$;
revoke all on function public.customer_age_check_on_insert() from public, anon, authenticated;
create trigger customers_age_check after insert on public.customers for each row execute function public.customer_age_check_on_insert();

-- Whether a customer account may be used: no age check (account from before the rule, or a restaurant without it),
-- 16 or older, or 14/15 with the guardian's confirmation of the account.
create function public.customer_account_active(p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select case a.age_group when '16_plus' then true
      when '14_15' then exists (select 1 from public.customer_guardian_consents g where g.customer_id = a.customer_id and g.account_confirmed_at is not null)
      else false end
    from public.customer_age_checks a where a.customer_id = p_customer_id), true)
$$;
revoke all on function public.customer_account_active(uuid) from public, anon, authenticated;

-- An account that is not active places no order, whichever path creates it (the shop shows the age step instead).
create function public.orders_require_active_account() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$ begin
  if new.customer_id is not null and not public.customer_account_active(new.customer_id) then
    raise exception 'Customer account is not active yet' using errcode = '22023', hint = 'account_inactive';
  end if;
  return new;
end $$;
revoke all on function public.orders_require_active_account() from public, anon, authenticated;
create trigger orders_require_active_account before insert on public.orders for each row execute function public.orders_require_active_account();

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- Whether a customer account is a student today (the mark exists, is not removed and has not run out). For stage 3.
create function public.customer_student_active(p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.customer_student_status s join public.tenants t on t.id = s.tenant_id
    where s.customer_id = p_customer_id and s.removed_at is null
      and s.valid_until >= (now() at time zone coalesce(t.timezone, 'Europe/Berlin'))::date)
$$;
revoke all on function public.customer_student_active(uuid) from public, anon, authenticated;

create function public.student_status_json(s public.customer_student_status) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when s.customer_id is not null and public.customer_student_active(s.customer_id)
    then jsonb_build_object('source', s.source, 'since', s.since, 'validUntil', s.valid_until) end
$$;
revoke all on function public.student_status_json(public.customer_student_status) from public, anon, authenticated;

-- active: the lot counts; awaiting_guardian: under 18 and the guardian has not confirmed the raffle yet; excluded: the
-- student mark was removed (only students take part).
create function public.student_raffle_status(e public.student_raffle_entries) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then null
    when not public.customer_student_active(e.customer_id) then 'excluded'
    when e.under_18 and not exists (select 1 from public.customer_guardian_consents g
      where g.customer_id = e.customer_id and g.raffle_confirmed_at is not null) then 'awaiting_guardian'
    else 'active' end
$$;
revoke all on function public.student_raffle_status(public.student_raffle_entries) from public, anon, authenticated;

-- The account's state for the shop: {"ageCheck": "not_needed" | "undeclared" | "awaiting_guardian" | "active",
-- "ageGroup", "guardian": {"name", "email", "forAccount", "forRaffle", "requestedAt", "linkExpired",
-- "accountConfirmedAt", "raffleConfirmedAt"} | null}.
create function public.customer_account_json(p_customer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a public.customer_age_checks; g public.customer_guardian_consents; begin
  if p_customer_id is not null then
    select * into a from public.customer_age_checks where customer_id = p_customer_id;
    select * into g from public.customer_guardian_consents where customer_id = p_customer_id;
  end if;
  return jsonb_build_object(
    'ageCheck', case when a.customer_id is null then 'not_needed' when a.age_group is null then 'undeclared'
      when public.customer_account_active(p_customer_id) then 'active' else 'awaiting_guardian' end,
    'ageGroup', a.age_group,
    'guardian', case when g.customer_id is not null then jsonb_build_object('name', g.guardian_name, 'email', g.guardian_email,
      'forAccount', g.for_account, 'forRaffle', g.for_raffle, 'requestedAt', g.requested_at,
      'linkExpired', g.requested_at is not null and (g.token_expires_at is null or g.token_expires_at <= now()),
      'accountConfirmedAt', g.account_confirmed_at, 'raffleConfirmedAt', g.raffle_confirmed_at) end);
end $$;
revoke all on function public.customer_account_json(uuid) from public, anon, authenticated;

-- The signed-in customer's student view: {"student": {...} | null, "removed", "raffleOpen", "termsVersion",
-- "raffle": {"participantNumber", "underEighteen", "status"} | null, "account": customer_account_json}.
create function public.student_self_json(p_tenant_id uuid, p_customer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.customer_student_status; e public.student_raffle_entries; begin
  if p_customer_id is not null then
    select * into s from public.customer_student_status where customer_id = p_customer_id and tenant_id = p_tenant_id;
    select * into e from public.student_raffle_entries where customer_id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  return jsonb_build_object('student', public.student_status_json(s), 'removed', s.removed_at is not null,
    'raffleOpen', now() < public.student_raffle_closes_at(), 'termsVersion', public.student_raffle_terms_version(),
    'raffle', case when e.id is not null then jsonb_build_object('participantNumber', e.participant_number,
      'underEighteen', e.under_18, 'status', public.student_raffle_status(e)) end,
    'account', public.customer_account_json(p_customer_id));
end $$;
revoke all on function public.student_self_json(uuid, uuid) from public, anon, authenticated;

-- Checks a guardian's details: null when fine, else the field ('name', 'email', 'same_email').
create function public.guardian_details_problem(p_name text, p_email text, p_own_email text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_name is null or length(p_name) > 120 then 'name'
    when p_email is null or length(p_email) > 254 or p_email !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then 'email'
    when p_email = lower(btrim(coalesce(p_own_email, ''))) then 'same_email' end
$$;
revoke all on function public.guardian_details_problem(text, text, text) from public, anon, authenticated;

-- Records what the guardian is asked to confirm. New details replace old ones only while nothing has been confirmed
-- yet (a typo in the address); the open link then stops working. After a confirmation the same guardian is asked again.
create function public.guardian_consent_request(p_tenant_id uuid, p_customer_id uuid, p_name text, p_email text,
  p_for_account boolean, p_for_raffle boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.customer_guardian_consents; begin
  select * into g from public.customer_guardian_consents where customer_id = p_customer_id for update;
  if g.customer_id is null then
    insert into public.customer_guardian_consents(customer_id, tenant_id, guardian_name, guardian_email, for_account, for_raffle)
    values (p_customer_id, p_tenant_id, p_name, p_email, p_for_account, p_for_raffle);
    return;
  end if;
  update public.customer_guardian_consents set for_account = for_account or p_for_account, for_raffle = for_raffle or p_for_raffle
  where customer_id = p_customer_id;
  if g.account_confirmed_at is null and g.raffle_confirmed_at is null
     and (g.guardian_name is distinct from p_name or g.guardian_email is distinct from p_email) then
    update public.customer_guardian_consents set guardian_name = p_name, guardian_email = p_email, token_hash = null,
      token_expires_at = null, requested_at = null, request_count = 0 where customer_id = p_customer_id;
  end if;
end $$;
revoke all on function public.guardian_consent_request(uuid, uuid, text, text, boolean, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop (signed-in customer)
-- ---------------------------------------------------------------------------------------------
-- get_my_account_status_v1(tenant): customer_account_json of the signed-in customer's account in this restaurant
-- ("not_needed" without one).
create function public.get_my_account_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  return public.customer_account_json(v_customer);
end $$;
revoke all on function public.get_my_account_status_v1(uuid) from public, anon;
grant execute on function public.get_my_account_status_v1(uuid) to authenticated;

-- declare_my_age_v1(tenant, band, guardian name, guardian e-mail): the age step of an account that is not active yet.
-- '16_plus' activates it; '14_15' stores the guardian (required) and waits for the confirmation (the page then asks
-- the Worker to mail the link, /api/guardian/mail). While still waiting, the guardian's details can be corrected; a
-- declared 14/15 cannot become 16+. Answer {"status", ...customer_account_json}: declared, not_needed (no age rule or
-- account already active), age_locked, invalid_guardian ({"field"}). Refusals: 'authentication required' (42501), 'invalid age group' (22023).
create function public.declare_my_age_v1(p_tenant_id uuid, p_age_group text, p_guardian_name text default null,
  p_guardian_email text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_age_group is null or p_age_group not in ('14_15', '16_plus') then raise exception 'invalid age group' using errcode = '22023'; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  if not exists (select 1 from public.customer_age_checks where customer_id = v_customer.id) or public.customer_account_active(v_customer.id) then
    return jsonb_build_object('status', 'not_needed') || public.customer_account_json(v_customer.id);
  end if;
  -- 14 or 15 once declared stays: only the guardian's details can be corrected.
  if p_age_group = '16_plus' and exists (select 1 from public.customer_age_checks where customer_id = v_customer.id and age_group = '14_15') then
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

-- get_my_student_status_v1(tenant): student_self_json of the signed-in customer's account in this restaurant.
create function public.get_my_student_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  return public.student_self_json(p_tenant_id, v_customer);
end $$;
revoke all on function public.get_my_student_status_v1(uuid) from public, anon;
grant execute on function public.get_my_student_status_v1(uuid) to authenticated;

-- register_as_student_v1(tenant, age band, guardian name, guardian e-mail, terms version): the signed-in customer
-- registers on /schueler. Needs a confirmed e-mail address. Band: '14_15', '16_17' or '18_plus' (no online
-- registration under 14); only "under 18" is stored with the lot, and an undeclared account age takes the band. An
-- account declared 14/15 registers as 14/15 whatever band is sent.
-- Answer {"status", ...student_self_json}:
--   registered: the mark is set (unless it already was) and, before the entry deadline, the raffle entry exists. Under
--     18 the guardian is asked to confirm the raffle (and, at 14/15 when the account is not active yet, the account);
--     the page then asks the Worker to mail the link. Registering again keeps mark and entry; the guardian can be
--     corrected while nothing is confirmed.
--   outdated_terms, email_unconfirmed, removed (an owner/admin removed the mark), invalid_guardian ({"field"}).
-- Refusals: 'authentication required' (42501), 'invalid age group' (22023), 'Restaurant is not available'.
create function public.register_as_student_v1(p_tenant_id uuid, p_age_group text, p_guardian_name text default null,
  p_guardian_email text default null, p_terms_version text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_email text; v_under_18 boolean; v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; s public.customer_student_status;
  e public.student_raffle_entries; a public.customer_age_checks; v_number integer; v_open boolean := now() < public.student_raffle_closes_at(); begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_age_group is null or p_age_group not in ('14_15', '16_17', '18_plus') then raise exception 'invalid age group' using errcode = '22023'; end if;
  if p_terms_version is distinct from public.student_raffle_terms_version() then return jsonb_build_object('status', 'outdated_terms'); end if;
  select lower(btrim(u.email)) into v_email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
  if nullif(v_email, '') is null then return jsonb_build_object('status', 'email_unconfirmed'); end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  select * into a from public.customer_age_checks where customer_id = v_customer.id for update;
  v_under_18 := a.age_group is not distinct from '14_15' or p_age_group <> '18_plus';
  if v_under_18 then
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
  if v_open then
    select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = v_customer.id;
    if e.id is null then
      -- Participant numbers count up per restaurant; the lock keeps two registrations from taking the same one.
      perform pg_advisory_xact_lock(hashtextextended('student_raffle_number|' || p_tenant_id::text, 0));
      select coalesce(max(participant_number), 0) + 1 into v_number from public.student_raffle_entries where tenant_id = p_tenant_id;
      insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version)
      values (p_tenant_id, v_customer.id, v_number, v_under_18, p_terms_version) returning * into e;
    end if;
  end if;
  if v_under_18 and (coalesce(e.under_18, false) or (a.age_group is not distinct from '14_15' and not public.customer_account_active(v_customer.id))) then
    perform public.guardian_consent_request(p_tenant_id, v_customer.id, v_name, v_guardian,
      a.age_group is not distinct from '14_15' and not public.customer_account_active(v_customer.id), coalesce(e.under_18, false));
  end if;
  return jsonb_build_object('status', 'registered') || public.student_self_json(p_tenant_id, v_customer.id);
end $$;
revoke all on function public.register_as_student_v1(uuid, text, text, text, text) from public, anon;
grant execute on function public.register_as_student_v1(uuid, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Guardian double opt-in (ordering Worker, service role)
-- ---------------------------------------------------------------------------------------------
-- What is still waiting for the guardian: the account (14/15, not confirmed) and/or the raffle (under 18, not
-- confirmed, before the entry deadline, still a student).
create function public.guardian_pending(g public.customer_guardian_consents) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('account', g.for_account and g.account_confirmed_at is null,
    'raffle', g.for_raffle and g.raffle_confirmed_at is null and now() < public.student_raffle_closes_at()
      and public.customer_student_active(g.customer_id))
$$;
revoke all on function public.guardian_pending(public.customer_guardian_consents) from public, anon, authenticated;

-- The raffle part was asked for, is not confirmed and the entry deadline has passed.
create function public.guardian_raffle_closed(g public.customer_guardian_consents) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select g.for_raffle and g.raffle_confirmed_at is null and now() >= public.student_raffle_closes_at()
$$;
revoke all on function public.guardian_raffle_closed(public.customer_guardian_consents) from public, anon, authenticated;

-- request_guardian_confirmation_v1(tenant, user): a new confirmation link for the guardian of the signed-in customer
-- (the Worker checked the session). Answer {"status", ...}:
--   send: {"consentId" (the customer id), "token", "guardianName", "guardianEmail", "customerName", "pending":
--     {"account", "raffle"}, "expiresAt", "requestCount", "tenantName", "timezone", "sender": {"name", "email" (only on
--     the restaurant's verified domain), "replyTo"}}. A new link replaces the previous one.
--   not_requested (no guardian on file), already_confirmed (nothing pending), closed (only the raffle was pending and
--   the entry deadline has passed), rate_limited ({"retryAfterSeconds"}:
--   one link per 2 minutes, 10 per 24 hours; new guardian details start the count again).
create function public.request_guardian_confirmation_v1(p_tenant_id uuid, p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_tenant public.tenants; g public.customer_guardian_consents; v_pending jsonb; v_token text; v_wait integer; begin
  select t.* into v_tenant from public.tenants t where t.id = p_tenant_id and t.is_active;
  select * into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = p_user_id;
  if v_tenant.id is null or v_customer.id is null then return jsonb_build_object('status', 'not_requested'); end if;
  select * into g from public.customer_guardian_consents where customer_id = v_customer.id for update;
  if g.customer_id is null then return jsonb_build_object('status', 'not_requested'); end if;
  v_pending := public.guardian_pending(g);
  if not (v_pending->>'account')::boolean and not (v_pending->>'raffle')::boolean then
    return jsonb_build_object('status', case when public.guardian_raffle_closed(g) then 'closed' else 'already_confirmed' end);
  end if;
  if g.request_count >= 10 and g.requested_at > now() - interval '24 hours' then
    return jsonb_build_object('status', 'rate_limited',
      'retryAfterSeconds', greatest(1, ceil(extract(epoch from (g.requested_at + interval '24 hours' - now())))::integer));
  end if;
  v_wait := ceil(extract(epoch from (g.requested_at + interval '2 minutes' - now())))::integer;
  if g.requested_at is not null and v_wait > 0 then return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.customer_guardian_consents set token_hash = extensions.digest(v_token, 'sha256'),
    token_expires_at = now() + interval '7 days', requested_at = now(),
    request_count = case when requested_at <= now() - interval '24 hours' then 1 else request_count + 1 end
  where customer_id = g.customer_id returning * into g;
  return jsonb_build_object('status', 'send', 'consentId', g.customer_id, 'token', v_token, 'guardianName', g.guardian_name,
    'guardianEmail', g.guardian_email, 'customerName', nullif(btrim(v_customer.name), ''), 'pending', v_pending,
    'expiresAt', g.token_expires_at, 'requestCount', g.request_count, 'tenantName', v_tenant.name, 'timezone', v_tenant.timezone,
    'sender', (select jsonb_build_object('name', coalesce(m.sender_name, m.brand_name, v_tenant.name),
        'email', case when m.domain_status = 'verified' and lower(split_part(m.sender_email, '@', 2)) = lower(m.email_domain) then m.sender_email end,
        'replyTo', coalesce(m.reply_to_email, v_tenant.email))
      from (select 1) one left join public.tenant_email_settings m on m.tenant_id = p_tenant_id));
end $$;
revoke all on function public.request_guardian_confirmation_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.request_guardian_confirmation_v1(uuid, uuid) to service_role;

-- confirm_guardian_v1(token): the guardian's click on /eltern/bestaetigen. Confirms everything pending (the raffle only
-- before the entry deadline). Answer {"status", "tenantName", "customerName", "confirmed": {"account", "raffle"}}:
-- confirmed, already_confirmed (nothing left to confirm; nothing changes), closed (only the raffle was pending and the
-- entry deadline has passed), expired, invalid (unknown or replaced link).
create function public.confirm_guardian_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.customer_guardian_consents; v_tenant text; v_customer text; v_pending jsonb; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status', 'invalid'); end if;
  select * into g from public.customer_guardian_consents where token_hash = extensions.digest(p_token, 'sha256') for update;
  if g.customer_id is null then return jsonb_build_object('status', 'invalid'); end if;
  select name into v_tenant from public.tenants where id = g.tenant_id and is_active;
  if v_tenant is null then return jsonb_build_object('status', 'invalid'); end if;
  select nullif(btrim(name), '') into v_customer from public.customers where id = g.customer_id;
  v_pending := public.guardian_pending(g);
  if not (v_pending->>'account')::boolean and not (v_pending->>'raffle')::boolean then
    return jsonb_build_object('status', case when public.guardian_raffle_closed(g) then 'closed' else 'already_confirmed' end, 'tenantName', v_tenant, 'customerName', v_customer,
      'confirmed', jsonb_build_object('account', g.account_confirmed_at is not null, 'raffle', g.raffle_confirmed_at is not null));
  end if;
  if g.token_expires_at <= now() then return jsonb_build_object('status', 'expired', 'tenantName', v_tenant); end if;
  update public.customer_guardian_consents set
    account_confirmed_at = case when (v_pending->>'account')::boolean then now() else account_confirmed_at end,
    raffle_confirmed_at = case when (v_pending->>'raffle')::boolean then now() else raffle_confirmed_at end,
    token_expires_at = now()
  where customer_id = g.customer_id returning * into g;
  return jsonb_build_object('status', 'confirmed', 'tenantName', v_tenant, 'customerName', v_customer,
    'confirmed', jsonb_build_object('account', g.account_confirmed_at is not null, 'raffle', g.raffle_confirmed_at is not null));
end $$;
revoke all on function public.confirm_guardian_v1(text) from public, anon, authenticated;
grant execute on function public.confirm_guardian_v1(text) to service_role;

-- Deletes the raffle's data of one restaurant (or all with null): the entries and the guardian details kept only for
-- the raffle (a guardian who also confirmed an account stays, without the raffle part). Returns the entries deleted.
create function public.student_raffle_delete(p_tenant_id uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_entries integer; begin
  delete from public.student_raffle_entries where p_tenant_id is null or tenant_id = p_tenant_id;
  get diagnostics v_entries = row_count;
  delete from public.customer_guardian_consents where (p_tenant_id is null or tenant_id = p_tenant_id) and not for_account;
  update public.customer_guardian_consents set for_raffle = false, raffle_confirmed_at = null
  where (p_tenant_id is null or tenant_id = p_tenant_id) and for_raffle;
  return v_entries;
end $$;
revoke all on function public.student_raffle_delete(uuid) from public, anon, authenticated;

-- Ordering Worker cron (every 5 minutes): deletes student marks the day after valid_until (in the restaurant's time
-- zone) and, from 31.01.2027, every raffle entry left with its guardian details. Answer {"statuses", "raffleEntries"}.
create function public.purge_student_data_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_statuses integer := 0; v_entries integer := 0; begin
  delete from public.customer_student_status s using public.tenants t
  where t.id = s.tenant_id and s.valid_until < (now() at time zone coalesce(t.timezone, 'Europe/Berlin'))::date;
  get diagnostics v_statuses = row_count;
  if now() >= public.student_raffle_purge_at() then v_entries := public.student_raffle_delete(null); end if;
  return jsonb_build_object('statuses', v_statuses, 'raffleEntries', v_entries);
end $$;
revoke all on function public.purge_student_data_v1() from public, anon, authenticated;
grant execute on function public.purge_student_data_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin, API and AI (member JWT; owners and admins)
-- ---------------------------------------------------------------------------------------------
-- set_customer_student_v1(tenant, customer, student, source): sets (source 'admin', valid until 31.07.2027) or removes
-- the mark of a customer account. Removing keeps a removed row, so the account cannot tick it again on /schueler; its
-- raffle lot no longer counts (excluded). Audited as customer.student_set / customer.student_removed when something
-- changed. Answer {"customerId", "student": {...} | null}. Refusals: 'customer not found' (P0002), 'invalid input'
-- (22023), role 42501 (also for a suspended restaurant).
create function public.set_customer_student_v1(p_tenant_id uuid, p_customer_id uuid, p_student boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; s public.customer_student_status; v_was boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_student is null or p_customer_id is null then raise exception 'invalid input' using errcode = '22023'; end if;
  if not exists (select 1 from public.customers where id = p_customer_id and tenant_id = p_tenant_id) then
    raise exception 'customer not found' using errcode = 'P0002';
  end if;
  select * into s from public.customer_student_status where customer_id = p_customer_id for update;
  v_was := s.customer_id is not null and public.customer_student_active(p_customer_id);
  if p_student and not v_was then
    insert into public.customer_student_status(customer_id, tenant_id, source, since, set_by, valid_until)
    values (p_customer_id, p_tenant_id, 'admin', now(), auth.uid(), public.student_status_valid_until())
    on conflict (customer_id) do update set source = 'admin', since = now(), set_by = auth.uid(),
      valid_until = public.student_status_valid_until(), removed_at = null, removed_by = null, updated_at = now();
  elsif not p_student and v_was then
    update public.customer_student_status set removed_at = now(), removed_by = auth.uid(), updated_at = now()
    where customer_id = p_customer_id;
  end if;
  if p_student is distinct from v_was then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, case when p_student then 'customer.student_set' else 'customer.student_removed' end,
      p_customer_id::text, jsonb_build_object('student', v_was, 'source', s.source), jsonb_build_object('student', p_student));
  end if;
  select * into s from public.customer_student_status where customer_id = p_customer_id;
  return jsonb_build_object('customerId', p_customer_id, 'student', public.student_status_json(s));
end $$;
revoke all on function public.set_customer_student_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_customer_student_v1(uuid, uuid, boolean, text) to authenticated;

-- delete_student_raffle_v1(tenant, source): after the draw (from 18.12.2026) and the handover of the prizes, deletes
-- the restaurant's raffle entries and the guardian details kept only for the raffle. The student marks stay (they
-- belong to the offer and run out on their own). Audited as student_raffle.deleted with the number of entries.
-- Answer {"deleted"}. Refusals: 'raffle not drawn yet' (22023), role 42501.
create function public.delete_student_raffle_v1(p_tenant_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_deleted integer; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if now() < public.student_raffle_drawn_at() then raise exception 'raffle not drawn yet' using errcode = '22023'; end if;
  v_deleted := public.student_raffle_delete(p_tenant_id);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.deleted', 'student_raffle',
    jsonb_build_object('entries', v_deleted), jsonb_build_object('entries', 0));
  return jsonb_build_object('deleted', v_deleted);
end $$;
revoke all on function public.delete_student_raffle_v1(uuid, text) from public, anon;
grant execute on function public.delete_student_raffle_v1(uuid, text) to authenticated;

-- list_customers_v1 (202610281201) with the student filter as last argument, so positional callers keep working:
--   student: all | student (active mark) | not_student
-- Each account row also carries "student": {"source", "since", "validUntil"} | null, "raffle": {"participantNumber",
-- "status" (active | awaiting_guardian | excluded)} | null and "ageCheck" (undeclared | awaiting_guardian | active; null
-- for accounts from before the age rule and for guests); counts gain "students".
drop function public.list_customers_v1(uuid, text, text, text, text, integer, integer, text);
create function public.list_customers_v1(p_tenant_id uuid, p_search text default null, p_kind text default 'all',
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
      'students', count(*) filter (where student is not null)) c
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
