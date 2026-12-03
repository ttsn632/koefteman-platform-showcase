-- Vorführ-Modus (demo mode, docs/VORFUEHRMODUS.md): a per-restaurant switch, set by the owner only, that masks customer
-- data on every screen of the restaurant's staff while revenue, quantities, products, times and workflows stay visible.
-- The masking happens here, in one server-side layer, before any customer value leaves the database:
--   * customer_data_masked(tenant): the switch is on, or the caller is a seller (role from 202612021901, always masked).
--   * demo_mask_* : one shape per kind of value (name M***, phone +49 *** ** 12, e-mail ***@***, street hidden,
--     postcode coarse, order note hidden except a pickup time), demo_mask_order(row) applies them to an order.
--   * list_orders_v1: the orders as the admin boards read them (Theke, kitchen, delivery, Bestellungen, overview, new-order
--     alerts, search), masked when customer_data_masked. Same rows as orders_member_select, plus the seller.
--   * The customer views mask the same way while the switch is on: list_customers_v1, the newsletter subscribers
--     (newsletter_subscriber_json), the raffle (list_student_raffle_v1), the fraud review list (get_marketing_fraud_v1)
--     and the credit accounts (get_customer_credit_v1).
--     Their bodies below are the latest ones with the masking added; nothing else changes.
--   * get_customer_display_v1 and get_tenant_demo_mode_v1 tell the screens to show the "Vorführ-Modus" banner.
-- The stored orders are never changed: switching the mode off shows every value again at once. Mails, receipts of the
-- POS (HelloCash) and the shop of the customer itself are not masked (they are not staff screens).

-- ---------------------------------------------------------------------------------------------
-- The switch
-- ---------------------------------------------------------------------------------------------
create table public.tenant_demo_mode (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  is_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.tenant_demo_mode enable row level security;
-- Every member reads it (the banner on every screen); writes only through set_tenant_demo_mode_v1.
create policy tenant_demo_mode_member_select on public.tenant_demo_mode for select to authenticated
  using (public.is_tenant_member(tenant_id));
revoke all on table public.tenant_demo_mode from anon;
revoke all on table public.tenant_demo_mode from authenticated;
grant select on table public.tenant_demo_mode to authenticated;
grant select, insert, update, delete on table public.tenant_demo_mode to service_role;
comment on table public.tenant_demo_mode is
  'Vorführ-Modus per restaurant (docs/VORFUEHRMODUS.md): customer data masked on staff screens while on. Owner only, via set_tenant_demo_mode_v1.';

-- Every open board learns about the switch at once (insert and update only, like orders: 202610101801).
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  if (select puballtables from pg_publication where pubname = 'supabase_realtime') then return; end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
                 and tablename = 'tenant_demo_mode') then
    alter publication supabase_realtime add table public.tenant_demo_mode;
  end if;
end $$;

create or replace function public.tenant_demo_mode_on(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select d.is_enabled from public.tenant_demo_mode d where d.tenant_id = p_tenant_id), false);
$$;
revoke all on function public.tenant_demo_mode_on(uuid) from public, anon, authenticated;

-- Whether customer data is masked for the caller in this restaurant: the Vorführ-Modus is on, or the caller is a seller
-- (always masked, whatever the switch says).
create or replace function public.customer_data_masked(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.tenant_demo_mode_on(p_tenant_id) or coalesce(public.tenant_member_role(p_tenant_id) = 'seller', false);
$$;
revoke all on function public.customer_data_masked(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Masking, one shape per kind of value
-- ---------------------------------------------------------------------------------------------
-- A name keeps its first letter only ("Mehmet Yılmaz" -> "M***"). The Theke's own placeholders (no name typed) stay.
create or replace function public.demo_mask_name(p_name text) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_name is null or btrim(p_name) = '' then p_name
    when btrim(p_name) in ('Theke', 'Telefon', 'Kiosk') then btrim(p_name)
    else upper(left(btrim(p_name), 1)) || '***' end;
$$;

-- A phone number keeps its last two digits: "+49 *** ** 12" (a German number, also written 0176… or 0049…), else
-- "+** *** ** 12". Fewer than four digits: "***".
create or replace function public.demo_mask_phone(p_phone text) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_phone is null or btrim(p_phone) = '' then p_phone
    when length(regexp_replace(p_phone, '\D', '', 'g')) < 4 then '***'
    else case when btrim(p_phone) ~ '^(\+\s*49|0049|0[1-9])' or btrim(p_phone) ~ '^[1-9]' then '+49' else '+**' end
      || ' *** ** ' || right(regexp_replace(p_phone, '\D', '', 'g'), 2) end;
$$;

create or replace function public.demo_mask_email(p_email text) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_email is null or btrim(p_email) = '' then p_email else '***@***' end;
$$;

-- A delivery address keeps only the city and the first two digits of the postcode; the street, the house number,
-- address_line2 and every other key are dropped.
create or replace function public.demo_mask_address(p_address jsonb) returns jsonb
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_address is null or jsonb_typeof(p_address) <> 'object' then p_address
    else jsonb_strip_nulls(jsonb_build_object(
      'address_line1', 'Straße ausgeblendet',
      'postal_code', case when p_address->>'postal_code' ~ '^\s*\d{2}' then left(btrim(p_address->>'postal_code'), 2) || '***' end,
      'city', nullif(btrim(p_address->>'city'), ''),
      'country_code', p_address->>'country_code',
      'masked', true)) end;
$$;

-- An order note is free text and may name or reach the customer ("bei Müller klingeln"): it is hidden. A pickup time in it
-- stays, because the kitchen plans phone orders by it (orderDisplay.ts requestedPickupTime): "18:30", "18 Uhr", "in 20 Min.".
create or replace function public.demo_mask_note(p_note text) returns text
language sql immutable parallel safe set search_path = pg_catalog, pg_temp as $$
  select case when p_note is null or btrim(p_note) = '' then p_note
    else 'Hinweis ausgeblendet' || coalesce(' · ' || coalesce(
      (regexp_match(p_note, '(?:^|[^0-9])((?:[01]?[0-9]|2[0-3])[:.][0-5][0-9])(?![0-9])'))[1],
      (regexp_match(p_note, '(?:^|[^0-9])([01]?[0-9]|2[0-3])\s*uhr\M', 'i'))[1] || ' Uhr',
      'in ' || (regexp_match(p_note, '(?:^|[^0-9])([0-9]{1,3})\s*(?:min|minuten)\M', 'i'))[1] || ' Min.'), '') end;
$$;

-- One order with every customer value masked. Items, amounts, times, status and payment state are untouched.
-- A new column with customer data must be added here (supabase/tests/demo_mode checks the column list).
create or replace function public.demo_mask_order(o public.orders) returns public.orders
language plpgsql immutable set search_path = public, pg_temp as $$
begin
  o.customer_name := public.demo_mask_name(o.customer_name);
  o.customer_email := public.demo_mask_email(o.customer_email);
  o.customer_phone := public.demo_mask_phone(o.customer_phone);
  o.delivery_address := public.demo_mask_address(o.delivery_address);
  o.notes := public.demo_mask_note(o.notes);
  o.contact_email_key := null;
  o.contact_phone_key := null;
  return o;
end $$;

revoke all on function public.demo_mask_name(text) from public, anon, authenticated;
revoke all on function public.demo_mask_phone(text) from public, anon, authenticated;
revoke all on function public.demo_mask_email(text) from public, anon, authenticated;
revoke all on function public.demo_mask_address(jsonb) from public, anon, authenticated;
revoke all on function public.demo_mask_note(text) from public, anon, authenticated;
revoke all on function public.demo_mask_order(public.orders) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The orders as the boards read them
-- ---------------------------------------------------------------------------------------------
-- The latest orders of the restaurant (newest first), or the ones asked for by id, or those created in [p_since, p_until).
-- The rows are those of orders_member_select (owner, admin, staff, cashier and kitchen every order; driver deliveries
-- only) plus every order for a seller, who has no direct read of public.orders at all. Returned as orders rows, so a
-- client selects columns and filters as on the table; masked when customer_data_masked.
-- p_open_only (the new-order alarm): only orders still waiting for someone, new ones and ready deliveries nobody has
-- marked seen, oldest first, chosen before the limit so no older one drops out.
create or replace function public.list_orders_v1(p_tenant_id uuid, p_order_ids uuid[] default null,
  p_since timestamptz default null, p_until timestamptz default null, p_limit integer default 150, p_open_only boolean default false)
returns setof public.orders
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.tenant_member_role(p_tenant_id); v_masked boolean; r public.orders; begin
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver', 'seller') then
    raise exception 'not allowed for this tenant' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 5000 or (p_order_ids is not null and cardinality(p_order_ids) > 500) then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  v_masked := public.customer_data_masked(p_tenant_id);
  for r in
    select o.* from public.orders o
    where o.tenant_id = p_tenant_id
      and (v_role <> 'driver' or o.order_type = 'delivery')
      and (p_order_ids is null or o.id = any(p_order_ids))
      and (p_since is null or o.created_at >= p_since)
      and (p_until is null or o.created_at < p_until)
      and (not coalesce(p_open_only, false) or o.status = 'new'
        or (o.order_type = 'delivery' and o.status = 'ready' and o.delivery_seen_at is null))
    order by case when p_open_only then o.created_at end asc, case when p_open_only then o.id end asc,
      o.created_at desc, o.id desc
    limit p_limit
  loop
    if v_masked then r := public.demo_mask_order(r); end if;
    return next r;
  end loop;
end $$;
revoke all on function public.list_orders_v1(uuid, uuid[], timestamptz, timestamptz, integer, boolean) from public, anon;
grant execute on function public.list_orders_v1(uuid, uuid[], timestamptz, timestamptz, integer, boolean) to authenticated, service_role;
comment on function public.list_orders_v1(uuid, uuid[], timestamptz, timestamptz, integer, boolean) is
  'Orders as the admin boards read them: rows of orders_member_select plus the seller, customer data masked in the Vorführ-Modus and for sellers (docs/VORFUEHRMODUS.md).';

-- ---------------------------------------------------------------------------------------------
-- Read and set the switch (admin UI, API and AI clients alike)
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_tenant_demo_mode_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.tenant_member_role(p_tenant_id); d public.tenant_demo_mode%rowtype; begin
  if v_role is null then raise exception 'not allowed for this tenant' using errcode = '42501'; end if;
  select * into d from public.tenant_demo_mode where tenant_id = p_tenant_id;
  return jsonb_build_object('enabled', coalesce(d.is_enabled, false), 'updatedAt', d.updated_at,
    'masked', public.customer_data_masked(p_tenant_id),
    'canChange', v_role = 'owner' and exists (select 1 from public.tenants t where t.id = p_tenant_id and t.is_active));
end $$;
revoke all on function public.get_tenant_demo_mode_v1(uuid) from public, anon;
grant execute on function public.get_tenant_demo_mode_v1(uuid) to authenticated, service_role;

create or replace function public.set_tenant_demo_mode_v1(p_tenant_id uuid, p_enabled boolean, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev boolean; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  if p_enabled is null then raise exception 'enabled is required' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  v_role := public.tenant_member_role(p_tenant_id);
  if v_role is distinct from 'owner' then
    raise exception 'Only the owner may switch the Vorführ-Modus' using errcode = '42501', hint = 'owner_only';
  end if;
  perform public.assert_tenant_writable(p_tenant_id);
  select is_enabled into v_prev from public.tenant_demo_mode where tenant_id = p_tenant_id for update;
  if v_prev is distinct from p_enabled then
    insert into public.tenant_demo_mode(tenant_id, is_enabled, updated_at, updated_by)
    values (p_tenant_id, p_enabled, now(), auth.uid())
    on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, updated_at = excluded.updated_at,
      updated_by = excluded.updated_by;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'demo_mode.updated', 'demo_mode',
      jsonb_build_object('isEnabled', coalesce(v_prev, false)), jsonb_build_object('isEnabled', p_enabled));
  end if;
  return public.get_tenant_demo_mode_v1(p_tenant_id);
end $$;
revoke all on function public.set_tenant_demo_mode_v1(uuid, boolean, text) from public, anon;
grant execute on function public.set_tenant_demo_mode_v1(uuid, boolean, text) to authenticated, service_role;
comment on function public.set_tenant_demo_mode_v1(uuid, boolean, text) is
  'Vorführ-Modus on/off (docs/VORFUEHRMODUS.md): owner of an active restaurant only, audited as demo_mode.updated.';

-- ---------------------------------------------------------------------------------------------
-- Customer display (202611291431 body): it never shows customer data; demoMode only shows the banner.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_customer_display_v1(p_token text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_display public.customer_displays%rowtype; v_name text; v_state jsonb; v_updated timestamptz;
  v_settings public.customer_display_settings%rowtype; v_signup jsonb; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select d.* into v_display from public.customer_displays d
   where d.token_hash = extensions.digest(p_token, 'sha256') and d.revoked_at is null;
  if not found then return null; end if;
  select t.name into v_name from public.tenants t where t.id = v_display.tenant_id and t.is_active;
  if not found then return null; end if;
  if v_display.last_seen_at is null or v_display.last_seen_at < now() - interval '1 minute' then
    update public.customer_displays set last_seen_at = now() where id = v_display.id;
  end if;
  select s.state, s.updated_at into v_state, v_updated from public.customer_display_states s
   where s.tenant_id = v_display.tenant_id and s.counter_key = v_display.counter_key;
  if v_state is null or v_updated < now() - interval '30 minutes' then v_state := jsonb_build_object('phase', 'idle'); end if;
  select s.* into v_settings from public.customer_display_settings s where s.tenant_id = v_display.tenant_id;
  if v_settings.signup_url is not null and v_settings.signup_label is not null
     and (v_settings.signup_until is null or v_settings.signup_until > now()) then
    v_signup := jsonb_build_object('url', v_settings.signup_url, 'label', btrim(v_settings.signup_label));
  end if;
  return jsonb_build_object('tenantId', v_display.tenant_id, 'tenantName', v_name, 'hints', coalesce(v_settings.hints, '[]'::jsonb),
    'state', v_state, 'ageSeconds', coalesce(floor(extract(epoch from now() - v_updated))::integer, 0), 'signup', v_signup,
    'demoMode', public.tenant_demo_mode_on(v_display.tenant_id));
end $function$;

-- ---------------------------------------------------------------------------------------------
-- Kunden (202611172001 body): name, e-mail and phone masked in the Vorführ-Modus. The search still matches the real
-- values, so the presenter finds a customer, but the list only ever shows the masked ones.
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_customers_v1(p_tenant_id uuid, p_search text default null::text, p_kind text default 'all'::text,
  p_newsletter text default 'all'::text, p_sort text default 'last_order'::text, p_limit integer default 50, p_offset integer default 0,
  p_source text default 'api'::text, p_student text default 'all'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_search text := nullif(lower(btrim(coalesce(p_search, ''))), ''); v_counts jsonb; v_rows jsonb; v_has_more boolean;
  v_masked boolean; begin
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or p_kind is null or p_kind not in ('all', 'account', 'guest')
     or p_newsletter is null or p_newsletter not in ('all', 'confirmed', 'pending', 'unsubscribed', 'none')
     or p_student is null or p_student not in ('all', 'student', 'not_student')
     or p_sort is null or p_sort not in ('last_order', 'revenue', 'orders', 'name') or length(v_search) > 200 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  perform public.tenant_data_access(p_tenant_id, p_source, 'customers.listed', jsonb_build_object('search', v_search is not null,
    'kind', p_kind, 'newsletter', p_newsletter, 'student', p_student, 'sort', p_sort, 'limit', p_limit, 'offset', p_offset));
  v_masked := public.customer_data_masked(p_tenant_id);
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
      jsonb_build_object('kind', kind, 'customerId', customer_id,
        'name', case when v_masked then public.demo_mask_name(name) else name end,
        'email', case when v_masked then public.demo_mask_email(email) else email end,
        'phone', case when v_masked then public.demo_mask_phone(phone) else phone end,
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
end $function$;

-- ---------------------------------------------------------------------------------------------
-- Newsletter subscribers (202610281002 body): the address masked in the Vorführ-Modus (list and detail).
-- ---------------------------------------------------------------------------------------------
create or replace function public.newsletter_subscriber_json(s public.newsletter_subscribers)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select jsonb_build_object('id', s.id,
    'email', case when public.customer_data_masked(s.tenant_id) then public.demo_mask_email(s.email) else s.email end,
    'status', s.status, 'requestedAt', s.requested_at,
    'confirmedAt', s.confirmed_at, 'unsubscribedAt', s.unsubscribed_at,
    'expired', s.status = 'pending' and (s.token_expires_at is null or s.token_expires_at <= now()),
    'source', (select e.source from public.newsletter_consent_events e where e.subscriber_id = s.id and e.event = 'requested'
      order by e.created_at desc, e.id limit 1))
$function$;

-- ---------------------------------------------------------------------------------------------
-- Gewinnspiel (202611251901 body): participant and guardian names and the staff member who recorded a consent masked
-- in the Vorführ-Modus; participant numbers, lots, stamps and sources stay.
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_student_raffle_v1(p_tenant_id uuid, p_source text default 'api'::text, p_customer_id uuid default null::uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_entries jsonb; v_sources jsonb; v_masked boolean; begin
  perform public.tenant_data_access(p_tenant_id, p_source, 'student_raffle.listed', jsonb_build_object('customer', p_customer_id is not null));
  v_masked := public.customer_data_masked(p_tenant_id);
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
      'name', case when v_masked then public.demo_mask_name(customer_name) else customer_name end,
      'underEighteen', under_18, 'status', status, 'stamps', stamps,
      'lots', 1 + stamps, 'counts', status = 'active', 'registeredAt', created_at,
      'adultConfirmed', adult_confirmed_at is not null, 'excludedAt', excluded_at,
      'source', jsonb_build_object('kind', kind, 'utmSource', utm_source, 'utmMedium', utm_medium, 'utmCampaign', utm_campaign),
      'guardianOnsite', case when consented_on is not null then jsonb_build_object(
        'guardianName', case when v_masked then public.demo_mask_name(guardian_name) else guardian_name end,
        'consentedOn', consented_on, 'recordedAt', recorded_at,
        'recordedBy', case when v_masked then public.demo_mask_name(recorded_by_name) else recorded_by_name end) end)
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
end $function$;

-- ---------------------------------------------------------------------------------------------
-- Prüfliste (fraud review, 202610241501 bodies): the reviewed customer and the matching accounts and orders masked in
-- the Vorführ-Modus; reasons, signals, counts and order numbers stay.
-- ---------------------------------------------------------------------------------------------
create or replace function public.marketing_fraud_review_matches(p_review public.marketing_fraud_reviews)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  with mine as (
    select * from public.marketing_fraud_signals g where g.tenant_id = p_review.tenant_id and g.expires_at > now()
      and ((p_review.customer_id is not null and g.customer_id = p_review.customer_id) or (p_review.order_id is not null and g.order_id = p_review.order_id))),
  hits as (
    select o.customer_id, o.order_id, o.kind, o.account_deleted_at, o.created_at,
      array_remove(array[case when o.email_hash = m.email_hash then 'email' end, case when o.phone_hash = m.phone_hash then 'phone' end,
        case when o.address_hash = m.address_hash then 'address' end, case when o.payment_hash = m.payment_hash then 'payment' end,
        case when o.connection_hash = m.connection_hash then 'connection' end], null) kinds
    from public.marketing_fraud_signals o join mine m on o.tenant_id = m.tenant_id and o.id <> m.id
      and (o.email_hash = m.email_hash or o.phone_hash = m.phone_hash or o.address_hash = m.address_hash or o.payment_hash = m.payment_hash
        or o.connection_hash = m.connection_hash)
    where o.expires_at > now() and o.customer_id is distinct from p_review.customer_id
      and (p_review.order_id is null or o.order_id is distinct from p_review.order_id)),
  grouped as (
    select h.customer_id, h.group_order_id order_id, max(h.created_at) last_at, bool_or(h.customer_id is null and h.order_id is null) deleted_account,
      array_agg(distinct k order by k) kinds
    from (select hits.*, case when hits.customer_id is null then hits.order_id end group_order_id from hits) h, unnest(h.kinds) k
    group by h.customer_id, h.group_order_id),
  masked as (select public.customer_data_masked(p_review.tenant_id) on_)
  select coalesce(jsonb_agg(jsonb_build_object('customerId', g.customer_id,
      'customerName', case when (select on_ from masked) then public.demo_mask_name(c.name) else c.name end,
      'customerEmail', case when (select on_ from masked) then public.demo_mask_email(c.email) else c.email end,
      'orderId', g.order_id, 'orderNumber', o.order_number,
      'orderName', case when (select on_ from masked) then public.demo_mask_name(o.customer_name) else o.customer_name end,
      'deletedAccount', g.deleted_account,
      'kinds', to_jsonb(g.kinds), 'lastAt', g.last_at) order by g.last_at desc), '[]'::jsonb)
  from (select * from grouped order by last_at desc limit 10) g
  left join public.customers c on c.tenant_id = p_review.tenant_id and c.id = g.customer_id
  left join public.orders o on o.tenant_id = p_review.tenant_id and o.id = g.order_id
$function$;

create or replace function public.get_marketing_fraud_v1(p_tenant_id uuid, p_status text default 'open'::text, p_limit integer default 50, p_offset integer default 0)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_rows jsonb; v_more boolean; v_masked boolean; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('open', 'approved', 'rejected', 'all') or p_limit is null or p_limit not between 1 and 100
     or p_offset is null or p_offset < 0 then
    raise exception 'invalid filter' using errcode = '22023';
  end if;
  v_masked := public.customer_data_masked(p_tenant_id);
  select coalesce(jsonb_agg(x.j order by x.n) filter (where x.n <= p_limit), '[]'::jsonb), count(*) > p_limit into v_rows, v_more
  from (select a.j, row_number() over (order by a.created_at desc, a.id) n from (
    select r.id, r.created_at,
      jsonb_build_object('id', r.id, 'reason', r.reason, 'signals', to_jsonb(r.signals), 'details', r.details, 'status', r.status, 'note', r.note,
        'createdAt', r.created_at, 'decidedAt', r.decided_at, 'expiresAt', r.expires_at, 'accountDeleted', r.account_deleted_at is not null,
        'customer', case when c.id is not null then jsonb_build_object('id', c.id,
          'name', case when v_masked then public.demo_mask_name(c.name) else c.name end,
          'email', case when v_masked then public.demo_mask_email(c.email) else c.email end, 'createdAt', c.created_at) end,
        'order', case when o.id is not null then jsonb_build_object('id', o.id, 'number', o.order_number) end,
        'matches', public.marketing_fraud_review_matches(r)) j
    from public.marketing_fraud_reviews r
    left join public.customers c on c.tenant_id = r.tenant_id and c.id = r.customer_id
    left join public.orders o on o.tenant_id = r.tenant_id and o.id = r.order_id
    where r.tenant_id = p_tenant_id and (r.expires_at is null or r.expires_at > now()) and (p_status = 'all' or r.status = p_status)
    order by r.created_at desc, r.id offset p_offset limit p_limit + 1) a) x;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', public.marketing_fraud_settings_json(p_tenant_id),
    'counts', (select jsonb_build_object('open', count(*) filter (where status = 'open'), 'approved', count(*) filter (where status = 'approved'),
      'rejected', count(*) filter (where status = 'rejected')) from public.marketing_fraud_reviews
      where tenant_id = p_tenant_id and (expires_at is null or expires_at > now())),
    'reviews', v_rows, 'hasMore', v_more);
end $function$;

-- ---------------------------------------------------------------------------------------------
-- Guthaben (customer credit, 202610241701 body): the account holder's name masked in the Vorführ-Modus; balances stay.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_customer_credit_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_masked boolean;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  v_masked := public.customer_data_masked(p_tenant_id);
  return (with balances as (
      select c.id, c.name, public.customer_credit_balance(p_tenant_id, c.id) balance, count(e.id) entries, max(e.created_at) last_entry
      from public.customers c join public.customer_credit_entries e on e.tenant_id = c.tenant_id and e.customer_id = c.id
      where c.tenant_id = p_tenant_id group by c.id, c.name)
    select jsonb_build_object('totalCents', coalesce((select sum(balance) from balances where balance > 0), 0),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('customerId', b.id,
          'name', case when v_masked then public.demo_mask_name(b.name) else b.name end, 'balanceCents', b.balance,
          'entries', b.entries, 'lastEntryAt', b.last_entry) order by b.balance desc, b.last_entry desc, b.id)
        from (select * from balances where balance <> 0 order by balance desc, last_entry desc, id limit 200) b), '[]'::jsonb)));
end $$;
revoke all on function public.get_customer_credit_v1(uuid) from public, anon;
grant execute on function public.get_customer_credit_v1(uuid) to authenticated;
