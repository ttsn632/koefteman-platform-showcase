-- Raffle of the student offer: stamps and lots counted online, guardian consent in person at the food truck
-- (docs/SCHUELERANGEBOT.md, owner's decisions of 16.11.2026). Builds on 202611131601.
-- Prepared migration ONLY. Apply to production only on the owner's word.
--
-- * Lots: 1 for registering + 1 per stamp, at most 10 from stamps. A stamp is one ONLINE order of the participant's
--   own customer account that is paid (payment_status 'paid'), not cancelled, placed from the registration until the
--   entry deadline (16.12.2026 20:00) and contains at least one stamp product. One stamp per order, however many
--   items. Stamps are never stored: they are counted from the orders on every read (like the loyalty stamp cards), so a
--   cancellation or refund takes the stamp back at once. No QR code, no Theke stamps, no paper card.
-- * Stamp products (student_stamp_products): the products an owner/admin picks (Schüler-Köftebrötchen, Schüler-Combo).
--   Picking a product changes nothing about its visibility; the student products stay hidden (stage 3 is separate).
-- * Guardian consent for the raffle (student_raffle_guardian_onsite): under 18 a parent or guardian consents IN PERSON
--   at the food truck; an owner/admin records it (date, the guardian's name, who recorded it). The e-mail confirmation
--   of 202611131601 no longer counts for the raffle and is no longer asked for it; for the account of a 14/15-year-old it
--   stays as it is. A minor's lots are collected without the note but count in the draw only with it. The note is
--   deleted with the raffle entry (after the draw, at the latest 31.01.2027) and with the customer account.
-- * Terms of participation: new version teilnahme-2026-11-16 (/teilnahme).
-- * Draw overview (list_student_raffle_v1, owners/admins, read-logged): participants with number, stamps, lots and
--   whether they count; the shop's own view (student_self_json) gains stamps, lots and the in-person consent.

-- ---------------------------------------------------------------------------------------------
-- Owner's rules (16.11.2026)
-- ---------------------------------------------------------------------------------------------
create or replace function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-16' $$;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;

-- At most 10 lots from stamps (plus the 1 lot for registering).
create function public.student_raffle_max_stamp_lots() returns integer
language sql immutable set search_path = public, pg_temp as $$ select 10 $$;
revoke all on function public.student_raffle_max_stamp_lots() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tables (no Data API access: everything goes through the functions below)
-- ---------------------------------------------------------------------------------------------
create table public.student_stamp_products (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (tenant_id, product_id)
);
create index student_stamp_products_product_idx on public.student_stamp_products(product_id);
alter table public.student_stamp_products enable row level security;
revoke all on table public.student_stamp_products from anon, authenticated, service_role;
comment on table public.student_stamp_products is
  'Products whose paid online order gives a student raffle participant one stamp (one per order). Set by owners/admins only.';

create table public.student_raffle_guardian_onsite (
  entry_id uuid primary key references public.student_raffle_entries(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  guardian_name text not null check (length(guardian_name) between 1 and 120),
  consented_on date not null,
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index student_raffle_guardian_onsite_tenant_idx on public.student_raffle_guardian_onsite(tenant_id);
alter table public.student_raffle_guardian_onsite enable row level security;
revoke all on table public.student_raffle_guardian_onsite from anon, authenticated, service_role;
comment on table public.student_raffle_guardian_onsite is
  'A parent/guardian consented in person at the food truck to the raffle lot of a participant under 18: name, date, who recorded it. Deleted with the raffle entry.';

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
-- The stamps of a raffle entry: paid, not cancelled online orders of the entry's own account with a stamp product,
-- placed from the registration until the entry deadline; one per order. Not capped (lots are).
create function public.student_raffle_stamps(e public.student_raffle_entries) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then 0 else (
    select count(*)::integer from public.orders o
    where o.tenant_id = e.tenant_id and o.customer_id = e.customer_id and o.channel = 'online'
      and o.status <> 'cancelled' and o.payment_status = 'paid'
      and o.created_at >= e.created_at and o.created_at < public.student_raffle_closes_at()
      and exists (select 1 from public.order_items i join public.student_stamp_products p
        on p.tenant_id = o.tenant_id and p.product_id = i.product_id where i.order_id = o.id)) end
$$;
revoke all on function public.student_raffle_stamps(public.student_raffle_entries) from public, anon, authenticated;

-- active: the lots count; awaiting_guardian: under 18 and no in-person consent recorded yet (the e-mail confirmation
-- does not count for the raffle); excluded: the student mark was removed or ran out. Replaces the 202611131601 rule.
create or replace function public.student_raffle_status(e public.student_raffle_entries) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then null
    when not public.customer_student_active(e.customer_id) then 'excluded'
    when e.under_18 and not exists (select 1 from public.student_raffle_guardian_onsite g where g.entry_id = e.id) then 'awaiting_guardian'
    else 'active' end
$$;
revoke all on function public.student_raffle_status(public.student_raffle_entries) from public, anon, authenticated;

-- The raffle part of an entry for the shop: number, under 18, status, stamps, lots and, under 18, the date of the
-- in-person consent (not the guardian's name).
create function public.student_raffle_json(e public.student_raffle_entries) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_stamps integer; v_on date; begin
  if e.id is null then return null; end if;
  v_stamps := public.student_raffle_stamps(e);
  select consented_on into v_on from public.student_raffle_guardian_onsite where entry_id = e.id;
  return jsonb_build_object('participantNumber', e.participant_number, 'underEighteen', e.under_18,
    'status', public.student_raffle_status(e), 'stamps', v_stamps,
    'lots', 1 + least(v_stamps, public.student_raffle_max_stamp_lots()), 'maxStampLots', public.student_raffle_max_stamp_lots(),
    'guardianOnsite', case when e.under_18 then jsonb_build_object('consentedOn', v_on) end);
end $$;
revoke all on function public.student_raffle_json(public.student_raffle_entries) from public, anon, authenticated;

-- The signed-in customer's student view (202611131601) with stamps and lots in "raffle".
create or replace function public.student_self_json(p_tenant_id uuid, p_customer_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.customer_student_status; e public.student_raffle_entries; begin
  if p_customer_id is not null then
    select * into s from public.customer_student_status where customer_id = p_customer_id and tenant_id = p_tenant_id;
    select * into e from public.student_raffle_entries where customer_id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  return jsonb_build_object('student', public.student_status_json(s), 'removed', s.removed_at is not null,
    'raffleOpen', now() < public.student_raffle_closes_at(), 'termsVersion', public.student_raffle_terms_version(),
    'raffle', public.student_raffle_json(e), 'account', public.customer_account_json(p_customer_id));
end $$;
revoke all on function public.student_self_json(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Registration (202611131601) without the guardian's e-mail for the raffle
-- ---------------------------------------------------------------------------------------------
-- register_as_student_v1: as before, except that the raffle never asks the guardian by e-mail any more (the consent is
-- given in person at the food truck). Guardian details are required, and asked by e-mail, only for the ACCOUNT of a
-- 14/15-year-old that is not active yet (docs/KUNDENKONTO_ALTER.md, unchanged); otherwise they are ignored and not
-- stored. Answers and refusals as in 202611131601.
create or replace function public.register_as_student_v1(p_tenant_id uuid, p_age_group text, p_guardian_name text default null,
  p_guardian_email text default null, p_terms_version text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_email text; v_under_18 boolean; v_name text := nullif(btrim(coalesce(p_guardian_name, '')), '');
  v_guardian text := nullif(lower(btrim(coalesce(p_guardian_email, ''))), ''); v_problem text; s public.customer_student_status;
  e public.student_raffle_entries; a public.customer_age_checks; v_number integer; v_open boolean := now() < public.student_raffle_closes_at();
  v_account_guardian boolean; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_age_group is null or p_age_group not in ('14_15', '16_17', '18_plus') then raise exception 'invalid age group' using errcode = '22023'; end if;
  if p_terms_version is distinct from public.student_raffle_terms_version() then return jsonb_build_object('status', 'outdated_terms'); end if;
  select lower(btrim(u.email)) into v_email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null;
  if nullif(v_email, '') is null then return jsonb_build_object('status', 'email_unconfirmed'); end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  select * into a from public.customer_age_checks where customer_id = v_customer.id for update;
  v_under_18 := a.age_group is not distinct from '14_15' or p_age_group <> '18_plus';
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
  if v_account_guardian then
    perform public.guardian_consent_request(p_tenant_id, v_customer.id, v_name, v_guardian, true, false);
  end if;
  return jsonb_build_object('status', 'registered') || public.student_self_json(p_tenant_id, v_customer.id);
end $$;
revoke all on function public.register_as_student_v1(uuid, text, text, text, text) from public, anon;
grant execute on function public.register_as_student_v1(uuid, text, text, text, text) to authenticated;

-- What the guardian's e-mail link still asks for: only the account of a 14/15-year-old. The raffle is never pending by
-- e-mail any more, also for guardian rows stored for the raffle under 202611131601, so the link neither asks for nor
-- confirms the raffle. Replaces the 202611131601 rule.
create or replace function public.guardian_pending(g public.customer_guardian_consents) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('account', g.for_account and g.account_confirmed_at is null, 'raffle', false)
$$;
revoke all on function public.guardian_pending(public.customer_guardian_consents) from public, anon, authenticated;

-- The raffle is never pending by e-mail, so its entry deadline never closes a guardian link. Replaces the 202611131601 rule.
create or replace function public.guardian_raffle_closed(g public.customer_guardian_consents) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$ select false $$;
revoke all on function public.guardian_raffle_closed(public.customer_guardian_consents) from public, anon, authenticated;

-- confirm_guardian_v1(token): as in 202611131601, but the click confirms only the account of a 14/15-year-old and the
-- answer never reports a raffle confirmation ("raffle" is always false; a stored raffle_confirmed_at no longer counts).
-- Answer {"status", "tenantName", "customerName", "confirmed": {"account", "raffle"}}: confirmed, already_confirmed,
-- expired, invalid, raffle_onsite (a link from before 202611162001 that asked only for the raffle: confirms nothing; the
-- consent is given in person at the food truck).
create or replace function public.confirm_guardian_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.customer_guardian_consents; v_tenant text; v_customer text; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status', 'invalid'); end if;
  select * into g from public.customer_guardian_consents where token_hash = extensions.digest(p_token, 'sha256') for update;
  if g.customer_id is null then return jsonb_build_object('status', 'invalid'); end if;
  select name into v_tenant from public.tenants where id = g.tenant_id and is_active;
  if v_tenant is null then return jsonb_build_object('status', 'invalid'); end if;
  select nullif(btrim(name), '') into v_customer from public.customers where id = g.customer_id;
  if not g.for_account then
    return jsonb_build_object('status', 'raffle_onsite', 'tenantName', v_tenant, 'customerName', v_customer,
      'confirmed', jsonb_build_object('account', false, 'raffle', false));
  end if;
  if not (public.guardian_pending(g)->>'account')::boolean then
    return jsonb_build_object('status', 'already_confirmed', 'tenantName', v_tenant, 'customerName', v_customer,
      'confirmed', jsonb_build_object('account', g.account_confirmed_at is not null, 'raffle', false));
  end if;
  if g.token_expires_at <= now() then return jsonb_build_object('status', 'expired', 'tenantName', v_tenant); end if;
  update public.customer_guardian_consents set account_confirmed_at = now(), token_expires_at = now()
  where customer_id = g.customer_id returning * into g;
  return jsonb_build_object('status', 'confirmed', 'tenantName', v_tenant, 'customerName', v_customer,
    'confirmed', jsonb_build_object('account', true, 'raffle', false));
end $$;
revoke all on function public.confirm_guardian_v1(text) from public, anon, authenticated;
grant execute on function public.confirm_guardian_v1(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin, API and AI (member JWT; owners and admins)
-- ---------------------------------------------------------------------------------------------
-- set_student_guardian_onsite_v1(tenant, customer, consent, guardian name, date, source): records (consent true) or
-- withdraws (false) that a parent/guardian consented in person at the food truck to the raffle lot of a participant
-- under 18. Name 1-120 characters; date default today in the restaurant's time zone, not in the future. The recorder
-- is the signed-in member. Recording again replaces name and date. Audited as student_raffle.guardian_onsite_set /
-- student_raffle.guardian_onsite_removed with the date only (never the guardian's name), and only on change.
-- Answer {"customerId", "raffle": student_raffle_json, "guardianOnsite": {"guardianName", "consentedOn", "recordedAt"} | null}.
-- Refusals: 'raffle entry not found' (P0002), 'consent not needed' (22023, 18 or older), 'invalid input' (22023), role 42501.
create function public.set_student_guardian_onsite_v1(p_tenant_id uuid, p_customer_id uuid, p_consent boolean,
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

-- set_student_stamp_products_v1(tenant, product ids, source): replaces the restaurant's stamp products. Every id must
-- be a product of this restaurant (else 'product not found', P0002); at most 50. Visibility of the products is not
-- touched. Audited as student_raffle.stamp_products_changed (old and new ids) on change.
-- Answer {"stampProducts": [{"id", "name"}]}. Refusals: 'invalid input' (22023), role 42501.
create function public.set_student_stamp_products_v1(p_tenant_id uuid, p_product_ids uuid[], p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_ids uuid[]; v_old uuid[]; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_product_ids is null or array_position(p_product_ids, null) is not null then raise exception 'invalid input' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(p_product_ids) x;
  if cardinality(v_ids) > 50 then raise exception 'invalid input' using errcode = '22023'; end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.products p where p.id = x and p.tenant_id = p_tenant_id)) then
    raise exception 'product not found' using errcode = 'P0002';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('student_stamp_products|' || p_tenant_id::text, 0));
  select coalesce(array_agg(product_id order by product_id), '{}') into v_old from public.student_stamp_products where tenant_id = p_tenant_id;
  if v_old is distinct from v_ids then
    delete from public.student_stamp_products where tenant_id = p_tenant_id and product_id <> all(v_ids);
    insert into public.student_stamp_products(tenant_id, product_id) select p_tenant_id, x from unnest(v_ids) x on conflict do nothing;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.stamp_products_changed', 'student_raffle',
      jsonb_build_object('productIds', to_jsonb(v_old)), jsonb_build_object('productIds', to_jsonb(v_ids)));
  end if;
  return jsonb_build_object('stampProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
    from public.student_stamp_products s join public.products p on p.id = s.product_id where s.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.set_student_stamp_products_v1(uuid, uuid[], text) from public, anon;
grant execute on function public.set_student_stamp_products_v1(uuid, uuid[], text) to authenticated;

-- list_student_raffle_v1(tenant, source, customer): the draw overview (read-logged as student_raffle.listed). Without
-- p_customer_id every entry, with it only that account's (the customer panel). Answer {"raffleOpen", "closesAt",
-- "maxStampLots", "stampProducts": [{"id", "name"}], "totals": {"participants", "counting", "lots"} (lots of the
-- counting entries), "entries": [{"customerId", "participantNumber", "name", "underEighteen", "status", "stamps",
-- "lots", "counts", "registeredAt", "guardianOnsite": {"guardianName", "consentedOn", "recordedAt", "recordedBy"} | null}]}
-- sorted by participant number. Refusals: role 42501 (owners and admins only), 'invalid source' (22023).
create function public.list_student_raffle_v1(p_tenant_id uuid, p_source text default 'api', p_customer_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_entries jsonb; begin
  perform public.tenant_data_access(p_tenant_id, p_source, 'student_raffle.listed', jsonb_build_object('customer', p_customer_id is not null));
  with rows as (
    select e.*, c.name customer_name, public.student_raffle_stamps(e) stamps, public.student_raffle_status(e) status,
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
      'guardianOnsite', case when consented_on is not null then jsonb_build_object('guardianName', guardian_name,
        'consentedOn', consented_on, 'recordedAt', recorded_at, 'recordedBy', recorded_by_name) end)
    order by participant_number), '[]'::jsonb)
  into v_entries from rows;
  return jsonb_build_object('raffleOpen', now() < public.student_raffle_closes_at(), 'closesAt', public.student_raffle_closes_at(),
    'maxStampLots', public.student_raffle_max_stamp_lots(),
    'stampProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
      from public.student_stamp_products s join public.products p on p.id = s.product_id where s.tenant_id = p_tenant_id), '[]'::jsonb),
    'totals', jsonb_build_object('participants', jsonb_array_length(v_entries),
      'counting', (select count(*) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean),
      'lots', coalesce((select sum((x->>'lots')::integer) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean), 0)),
    'entries', v_entries);
end $$;
revoke all on function public.list_student_raffle_v1(uuid, text, uuid) from public, anon;
grant execute on function public.list_student_raffle_v1(uuid, text, uuid) to authenticated;
