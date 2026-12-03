-- Automatic raffle participation with a Köfte-im-Brot order, lots counted from the account's creation
-- (docs/GEWINNSPIEL.md, owner's decisions of 25.11.2026: "ab kontoeröffnung er soll aktiv nichts tun", "automatische
-- teilnahme keine knöpfe", "nichts neues für die kasse"). Builds on 202611201801, 202611202101 and 202611251851 (needed
-- first). Prepared migration ONLY: apply to production only on the owner's word, at the same time as 202611251851 and
-- the shop and admin of the same pull request (the shop sends the new terms version 'teilnahme-2026-11-25').
--
-- * Only for the restaurants switched on in raffle_auto_entry_tenants: Köfteman (slug 'koefteman') and its staging test
--   shop ('staging-test'), whose domains carry /gewinnspiel. Other restaurants get no automatic entries.
-- * Automatic entry: every active customer account with a login whose age group is not 14/15 or 16/17 (so: 18_plus,
--   the legacy 16_plus, or an account from before the age rule; the age is proven by ID at the prize handover), with at
--   least one qualifying order, is a participant and gets a participant number (the next free one,
--   raffle_next_participant_number), source 'order'. No click, nothing new in the checkout. Existing entries keep their
--   number and source. A qualifying order: online, paid (payment_status 'paid'), not cancelled, with at least one Köfte
--   im Brot (raffle_line_lots, also inside a menu), placed from the account's creation until the entry deadline
--   (05.12.2026 17:00).
-- * When: a deferred trigger on orders (at commit, so the order's lines are there) when an online order is or becomes
--   paid, and a backfill when this migration is applied. An order placed before the deadline that is booked as paid
--   later (cash at pickup) still makes its account a participant until the end of 05.12.2026 or until the raffle data
--   is deleted after the draw, whichever comes first. The trigger never blocks an order or a payment: any problem only
--   skips the entry (WARNING).
-- * Counting: an entry counts (status 'active') when it is not under 18 and either confirmed "mind. 18" (sign-up on
--   /gewinnspiel) or its account qualifies as above. So an older /schueler entry waiting for the 18+ confirmation counts
--   once its account has a qualifying order, and an automatic entry whose only order is cancelled waits for the 18+
--   confirmation (the free sign-up) again. Under 18 still counts only with the parent's consent at the food truck.
-- * Lots: still 1 + 1 per Köfte im Brot (student_raffle_stamps); only the start moves from the sign-up to the account's
--   creation, for every entry including existing ones. Counted on every read, nothing stored.
-- * Online sign-up (register_for_raffle_v1) and the 18+ confirmation (confirm_raffle_adult_v1) also refuse an account
--   declared 16/17 ('under_18'); an undeclared account signing up with "Ich bin mindestens 18 Jahre alt" becomes 18_plus.
-- * Opt-out (objection by e-mail to info@koefteman.de): the owner excludes the account (set_raffle_excluded_v1,
--   audited). With an entry, the entry is excluded and stays so; without one, the objection is recorded
--   (raffle_objections) and no automatic entry is ever created for the account until it is taken back. A recorded
--   objection is no participant and gives no lots.
-- * New terms version 'teilnahme-2026-11-25'. Accepted versions on existing rows stay as they are; nothing is deleted.

-- ---------------------------------------------------------------------------------------------
-- Terms and entry source
-- ---------------------------------------------------------------------------------------------
create or replace function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-25' $$;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;

alter table public.student_raffle_entries drop constraint if exists student_raffle_entries_entry_source_check;
alter table public.student_raffle_entries add constraint student_raffle_entries_entry_source_check
  check (entry_source in ('online', 'onsite', 'schueler', 'order'));
comment on column public.student_raffle_entries.entry_source is
  'online (/gewinnspiel), onsite (entered at the food truck), schueler (/schueler before 202611172001; also when empty), order (automatic with a paid online Köfte-im-Brot order, 202611251901).';
comment on table public.student_raffle_entries is
  'The raffle (koefteman.de/gewinnspiel): 1 lot per entry + 1 per Köfte im Brot in a paid online order (also in a menu) since the account was created, no maximum. Automatic with such an order (source order), free sign-up from 18 on /gewinnspiel (online), 14-17 at the food truck with the parent''s consent (onsite). Deleted after the draw.';

-- ---------------------------------------------------------------------------------------------
-- Which restaurants (no Data API access)
-- ---------------------------------------------------------------------------------------------
create table public.raffle_auto_entry_tenants (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled_at timestamptz not null default now()
);
alter table public.raffle_auto_entry_tenants enable row level security;
revoke all on table public.raffle_auto_entry_tenants from anon, authenticated, service_role;
comment on table public.raffle_auto_entry_tenants is
  'Restaurants whose customers take part in the raffle automatically with a paid online Köfte-im-Brot order (202611251901). For another one: insert its tenant_id.';
insert into public.raffle_auto_entry_tenants(tenant_id) select id from public.tenants where slug in ('koefteman', 'staging-test')
on conflict (tenant_id) do nothing;

-- Objections of accounts without an entry (no Data API access): such an account never takes part automatically.
create table public.raffle_objections (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  recorded_at timestamptz not null default now(),
  recorded_by uuid
);
alter table public.raffle_objections enable row level security;
revoke all on table public.raffle_objections from anon, authenticated, service_role;
comment on table public.raffle_objections is
  'Raffle objections (by e-mail) of customer accounts without an entry, recorded by an owner/admin (set_raffle_excluded_v1): no automatic entry is created for them. Deleted with the raffle data after the draw.';

-- ---------------------------------------------------------------------------------------------
-- Who qualifies
-- ---------------------------------------------------------------------------------------------
-- Whether a customer's age allows the automatic entry: an active account with a login that did not declare 14/15 or
-- 16/17 (18_plus, the legacy 16_plus, or no age row: an account from before the age rule).
create function public.raffle_auto_age_ok(p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.customers c
    where c.id = p_customer_id and c.auth_user_id is not null and public.customer_account_active(c.id)
      and not exists (select 1 from public.customer_age_checks a where a.customer_id = c.id and a.age_group in ('14_15', '16_17')))
$$;
revoke all on function public.raffle_auto_age_ok(uuid) from public, anon, authenticated;

-- The customer's qualifying orders: online, paid, not cancelled, placed from the account's creation until the entry
-- deadline. raffle_qualifying_lots sums their Köfte im Brot (the extra lots).
create function public.raffle_qualifying_lots(p_tenant_id uuid, p_customer_id uuid) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(public.raffle_line_lots(i)), 0)::integer
  from public.customers c
  join public.orders o on o.tenant_id = c.tenant_id and o.customer_id = c.id
  join public.order_items i on i.order_id = o.id and i.tenant_id = o.tenant_id
  where c.id = p_customer_id and c.tenant_id = p_tenant_id and o.channel = 'online'
    and o.status <> 'cancelled' and o.payment_status = 'paid'
    and o.created_at >= c.created_at and o.created_at < public.student_raffle_closes_at()
$$;
revoke all on function public.raffle_qualifying_lots(uuid, uuid) from public, anon, authenticated;

-- Whether the account takes part automatically: a switched-on restaurant, no recorded objection, age as above and at
-- least one Köfte im Brot in a qualifying order.
create function public.raffle_auto_qualifies(p_tenant_id uuid, p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.raffle_auto_entry_tenants t where t.tenant_id = p_tenant_id)
    and not exists (select 1 from public.raffle_objections o where o.customer_id = p_customer_id)
    and public.raffle_auto_age_ok(p_customer_id) and public.raffle_qualifying_lots(p_tenant_id, p_customer_id) > 0
$$;
revoke all on function public.raffle_auto_qualifies(uuid, uuid) from public, anon, authenticated;

-- Until when an automatic entry may still be created: before the deadline; after it (an order placed before 17:00 and
-- booked as paid later) for 7 more hours, so until the end of 05.12.2026, unless the raffle data has been deleted after
-- the draw.
create function public.raffle_auto_entry_open(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select now() < public.student_raffle_closes_at()
    or (now() < public.student_raffle_closes_at() + interval '7 hours'
      and not exists (select 1 from public.tenant_admin_audit_events v where v.tenant_id = p_tenant_id
        and v.action = 'student_raffle.deleted' and v.created_at >= public.student_raffle_closes_at()))
$$;
revoke all on function public.raffle_auto_entry_open(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
-- The extra lots of an entry ("stamps" in the JSON): the Köfte im Brot in the qualifying orders of its account, from
-- the account's creation (before: from the sign-up) until the entry deadline. Not capped.
create or replace function public.student_raffle_stamps(e public.student_raffle_entries) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then 0 else public.raffle_qualifying_lots(e.tenant_id, e.customer_id) end
$$;
revoke all on function public.student_raffle_stamps(public.student_raffle_entries) from public, anon, authenticated;

-- excluded: an owner/admin excluded the entry; active: 18+ confirmed, or the account takes part automatically
-- (raffle_auto_qualifies), or under 18 with the in-person consent; awaiting_guardian: under 18 without it;
-- awaiting_adult: not under 18, neither confirmed nor qualifying (an older /schueler entry, or an automatic entry whose
-- order was cancelled). Replaces the 202611172001 rule.
create or replace function public.student_raffle_status(e public.student_raffle_entries) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then null
    when e.excluded_at is not null then 'excluded'
    when not e.under_18 and (e.adult_confirmed_at is not null or public.raffle_auto_qualifies(e.tenant_id, e.customer_id)) then 'active'
    when e.under_18 and exists (select 1 from public.student_raffle_guardian_onsite g where g.entry_id = e.id) then 'active'
    when e.under_18 then 'awaiting_guardian'
    else 'awaiting_adult' end
$$;
revoke all on function public.student_raffle_status(public.student_raffle_entries) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Automatic entry
-- ---------------------------------------------------------------------------------------------
-- Creates the customer's automatic entry when the account qualifies (so also has no recorded objection), has no entry
-- yet (also none excluded) and the window is open. Idempotent. Returns whether an entry was created.
create function public.raffle_ensure_auto_entry(p_tenant_id uuid, p_customer_id uuid) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_number integer; v_inserted integer; begin
  if p_tenant_id is null or p_customer_id is null or not public.raffle_auto_entry_open(p_tenant_id) then return false; end if;
  if exists (select 1 from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = p_customer_id) then return false; end if;
  if not public.raffle_auto_qualifies(p_tenant_id, p_customer_id) then return false; end if;
  -- The number's lock also serialises two orders of the same customer; check again under it.
  v_number := public.raffle_next_participant_number(p_tenant_id);
  if exists (select 1 from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = p_customer_id) then return false; end if;
  insert into public.student_raffle_entries(tenant_id, customer_id, participant_number, under_18, terms_version, entry_source)
  values (p_tenant_id, p_customer_id, v_number, false, public.student_raffle_terms_version(), 'order')
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted > 0;
end $$;
revoke all on function public.raffle_ensure_auto_entry(uuid, uuid) from public, anon, authenticated;

-- At commit of an online order that is or became paid (its lines are there by then). Never fails the order.
create function public.raffle_order_auto_entry() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    perform public.raffle_ensure_auto_entry(new.tenant_id, new.customer_id);
  exception when others then
    raise warning 'raffle auto entry skipped for order %: % (%)', new.id, sqlerrm, sqlstate;
  end;
  return null;
end $$;
revoke all on function public.raffle_order_auto_entry() from public, anon, authenticated;
create constraint trigger orders_raffle_auto_entry after insert or update of payment_status on public.orders
  deferrable initially deferred for each row
  when (new.customer_id is not null and new.channel = 'online' and new.payment_status = 'paid' and new.status <> 'cancelled')
  execute function public.raffle_order_auto_entry();

-- Backfill: every account that already qualifies and has no entry yet gets one now, in the order of its first
-- qualifying order. Existing entries are left alone.
do $$
declare r record; begin
  for r in
    select c.tenant_id, c.id customer_id, min(o.created_at) first_order_at
    from public.customers c
    join public.orders o on o.tenant_id = c.tenant_id and o.customer_id = c.id
    where c.auth_user_id is not null and o.channel = 'online' and o.status <> 'cancelled' and o.payment_status = 'paid'
      and o.created_at >= c.created_at and o.created_at < public.student_raffle_closes_at()
      and not exists (select 1 from public.student_raffle_entries e where e.tenant_id = c.tenant_id and e.customer_id = c.id)
      and exists (select 1 from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id and public.raffle_line_lots(i) > 0)
    group by c.tenant_id, c.id
    order by c.tenant_id, min(o.created_at), c.id
  loop
    perform public.raffle_ensure_auto_entry(r.tenant_id, r.customer_id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Online sign-up and 18+ confirmation: 16/17 refused too
-- ---------------------------------------------------------------------------------------------
-- register_for_raffle_v1: as in 202611172101, except that an account declared 16/17 is refused like 14/15 ('under_18')
-- and an undeclared account confirming "Ich bin mindestens 18 Jahre alt" becomes 18_plus (was 16_plus). An existing
-- automatic entry gets the 18+ confirmation and the current terms (its number and source stay).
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
  if a.age_group in ('14_15', '16_17') then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = v_customer.id for update;
  if e.id is not null and e.under_18 then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  if e.excluded_at is not null then
    return jsonb_build_object('status', 'excluded') || public.student_self_json(p_tenant_id, v_customer.id);
  end if;
  if a.customer_id is not null and a.age_group is null then
    update public.customer_age_checks set age_group = '18_plus', declared_at = now() where customer_id = v_customer.id;
  end if;
  if e.id is null then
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

-- confirm_raffle_adult_v1: as in 202611172001, except that an account declared 16/17 is refused too ('under_18').
create or replace function public.confirm_raffle_adult_v1(p_tenant_id uuid, p_terms_version text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer uuid; e public.student_raffle_entries; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_terms_version is distinct from public.student_raffle_terms_version() then return jsonb_build_object('status', 'outdated_terms'); end if;
  if now() >= public.student_raffle_closes_at() then return jsonb_build_object('status', 'closed'); end if;
  select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = v_customer for update;
  if e.id is null then return jsonb_build_object('status', 'not_registered') || public.student_self_json(p_tenant_id, v_customer); end if;
  if e.under_18 or exists (select 1 from public.customer_age_checks where customer_id = v_customer and age_group in ('14_15', '16_17')) then
    return jsonb_build_object('status', 'under_18') || public.student_self_json(p_tenant_id, v_customer);
  end if;
  if e.excluded_at is not null then return jsonb_build_object('status', 'excluded') || public.student_self_json(p_tenant_id, v_customer); end if;
  update public.student_raffle_entries set adult_confirmed_at = coalesce(adult_confirmed_at, now()), terms_version = p_terms_version
  where id = e.id;
  return jsonb_build_object('status', 'confirmed') || public.student_self_json(p_tenant_id, v_customer);
end $$;
revoke all on function public.confirm_raffle_adult_v1(uuid, text) from public, anon;
grant execute on function public.confirm_raffle_adult_v1(uuid, text) to authenticated;


-- ---------------------------------------------------------------------------------------------
-- Opt-out before an entry
-- ---------------------------------------------------------------------------------------------
-- set_raffle_excluded_v1(tenant, customer, excluded, source): as in 202611172001 for an account with an entry (taking
-- the exclusion back also drops a recorded objection). For a customer account of the restaurant without an entry it
-- records the objection (raffle_objections) or takes it back. Audited as student_raffle.excluded /
-- student_raffle.included, only on change. Answer {"customerId", "raffle": student_raffle_json | null, "objected"}.
-- Refusals: 'customer not found' (P0002), 'invalid input' (22023), role 42501.
create or replace function public.set_raffle_excluded_v1(p_tenant_id uuid, p_customer_id uuid, p_excluded boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; e public.student_raffle_entries; v_was boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_excluded is null or p_customer_id is null then raise exception 'invalid input' using errcode = '22023'; end if;
  select * into e from public.student_raffle_entries where tenant_id = p_tenant_id and customer_id = p_customer_id for update;
  if e.id is null then
    if not exists (select 1 from public.customers where id = p_customer_id and tenant_id = p_tenant_id and auth_user_id is not null) then
      raise exception 'customer not found' using errcode = 'P0002';
    end if;
    v_was := exists (select 1 from public.raffle_objections where customer_id = p_customer_id);
    if p_excluded and not v_was then
      insert into public.raffle_objections(customer_id, tenant_id, recorded_by) values (p_customer_id, p_tenant_id, auth.uid());
    elsif not p_excluded and v_was then
      delete from public.raffle_objections where customer_id = p_customer_id;
    end if;
  else
    v_was := e.excluded_at is not null;
    if p_excluded is distinct from v_was then
      update public.student_raffle_entries set excluded_at = case when p_excluded then now() end,
        excluded_by = case when p_excluded then auth.uid() end
      where id = e.id returning * into e;
    end if;
    if not p_excluded then delete from public.raffle_objections where customer_id = p_customer_id; end if;
  end if;
  if p_excluded is distinct from v_was then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, case when p_excluded then 'student_raffle.excluded' else 'student_raffle.included' end,
      p_customer_id::text, jsonb_build_object('excluded', v_was), jsonb_build_object('excluded', p_excluded));
  end if;
  return jsonb_build_object('customerId', p_customer_id, 'raffle', case when e.id is not null then public.student_raffle_json(e) end,
    'objected', e.id is null and p_excluded);
end $$;
revoke all on function public.set_raffle_excluded_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_raffle_excluded_v1(uuid, uuid, boolean, text) to authenticated;

-- list_student_raffle_v1(tenant, source, customer): as in 202611201801, plus the header "objected": for one customer
-- (p_customer_id) whether an objection without an entry is recorded (false for the whole overview). Recorded objections
-- are no participants.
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
      'lots', 1 + stamps, 'counts', status = 'active', 'registeredAt', created_at,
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
    'lotProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
      from public.raffle_lot_products r join public.products p on p.id = r.product_id and p.tenant_id = r.tenant_id
      where r.tenant_id = p_tenant_id), '[]'::jsonb),
    'stampProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
      from public.student_stamp_products s join public.products p on p.id = s.product_id where s.tenant_id = p_tenant_id), '[]'::jsonb),
    'totals', jsonb_build_object('participants', jsonb_array_length(v_entries),
      'counting', (select count(*) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean),
      'lots', coalesce((select sum((x->>'lots')::integer) from jsonb_array_elements(v_entries) x where (x->>'counts')::boolean), 0)),
    'sources', v_sources, 'entries', v_entries,
    'objected', p_customer_id is not null and exists (select 1 from public.raffle_objections o
      where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id));
end $$;
revoke all on function public.list_student_raffle_v1(uuid, text, uuid) from public, anon;
grant execute on function public.list_student_raffle_v1(uuid, text, uuid) to authenticated;

-- student_raffle_delete: as in 202611131601, and the recorded objections go with the raffle data.
create or replace function public.student_raffle_delete(p_tenant_id uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_entries integer; begin
  delete from public.student_raffle_entries where p_tenant_id is null or tenant_id = p_tenant_id;
  get diagnostics v_entries = row_count;
  delete from public.raffle_objections where p_tenant_id is null or tenant_id = p_tenant_id;
  delete from public.customer_guardian_consents where (p_tenant_id is null or tenant_id = p_tenant_id) and not for_account;
  update public.customer_guardian_consents set for_raffle = false, raffle_confirmed_at = null
  where (p_tenant_id is null or tenant_id = p_tenant_id) and for_raffle;
  return v_entries;
end $$;
revoke all on function public.student_raffle_delete(uuid) from public, anon, authenticated;
