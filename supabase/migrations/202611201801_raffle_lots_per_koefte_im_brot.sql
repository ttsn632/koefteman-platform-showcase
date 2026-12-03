-- Raffle lots per Köfte im Brot, without a maximum (docs/GEWINNSPIEL.md, owner's decision of 20.11.2026: "der user kann
-- unendlich viele lose bekommen, es gibt lose für jedes Köfte im Brot. auch Köfte im brot im menü"). Builds on
-- 202611172001 and 202611172101. Prepared migration ONLY: apply to production only on the owner's word, at the same
-- time as the shop and admin of the same pull request (the shop sends the new terms version 'teilnahme-2026-11-20').
--
-- * Lots: 1 for signing up (participation without purchase, as before) + 1 per Köfte im Brot in a paid (payment_status
--   'paid'), not cancelled ONLINE order of the entry's own account, placed from the sign-up until the entry deadline
--   (16.12.2026 20:00). A Köfte im Brot chosen inside a menu (Köfte-Menü) counts too; the quantity counts (2 Köfte im
--   Brot = 2 lots, a line of 2 menus with one Köfte im Brot each = 2 lots). No maximum any more, and no minimum order
--   value (the 5 € rule of 202611172001 is gone). Theke and phone orders still give no lots.
-- * Which products are a "Köfte im Brot": raffle_lot_products, picked by owners/admins in Kunden -> Gewinnspiel
--   (set_raffle_lot_products_v1; a menu itself cannot be picked, its chosen products count). This migration starts it
--   with every product named "Köfte im Brot" (also "Köfte im Brot XL" etc.) that is not a menu.
-- * Counted on every read, so a cancellation or refund takes the lots back at once, and orders placed since the sign-up
--   count under the new rule as soon as this migration is applied.
-- * New terms version 'teilnahme-2026-11-20' (single prize Segway-Ninebot E3 D E-Scooter, the new lot rule). Entries and
--   their accepted versions stay as they are.
-- * JSON: "stamps" (shop and admin, name kept) is now the number of Köfte im Brot; "lots" = 1 + stamps. "maxStampLots"
--   and "minOrderCents" are gone; list_student_raffle_v1 adds "lotProducts": [{"id", "name"}].
-- * student_raffle_max_stamp_lots() and raffle_min_order_cents() are dropped (nothing uses them any more).

create or replace function public.student_raffle_terms_version() returns text
language sql stable set search_path = public, pg_temp as $$ select 'teilnahme-2026-11-20' $$;
revoke all on function public.student_raffle_terms_version() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The products that give a lot (no Data API access: everything goes through the functions below)
-- ---------------------------------------------------------------------------------------------
create table public.raffle_lot_products (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, product_id),
  constraint raffle_lot_products_product_same_tenant_fk foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete cascade
);
create index raffle_lot_products_product_idx on public.raffle_lot_products(product_id);
alter table public.raffle_lot_products enable row level security;
revoke all on table public.raffle_lot_products from anon, authenticated, service_role;
comment on table public.raffle_lot_products is
  'The products that give a raffle lot each ("Köfte im Brot"), also when chosen inside a menu. Set by owners/admins only (set_raffle_lot_products_v1).';

insert into public.raffle_lot_products(tenant_id, product_id)
select p.tenant_id, p.id from public.products p
where lower(btrim(p.name)) like 'köfte im brot%'
  and not exists (select 1 from public.product_bundles b where b.product_id = p.id)
on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
-- The Köfte im Brot of an order line: the line's own product, plus each menu component (an options entry with
-- included_cents, 202610222101) that is one; times the line's quantity.
create function public.raffle_line_lots(i public.order_items) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select i.quantity * (
    (case when i.product_id is not null and exists (select 1 from public.raffle_lot_products r
      where r.tenant_id = i.tenant_id and r.product_id = i.product_id) then 1 else 0 end)
    + (select count(*)::integer from jsonb_array_elements(case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end) x
       where x ? 'included_cents' and exists (select 1 from public.raffle_lot_products r
         where r.tenant_id = i.tenant_id and r.product_id::text = x ->> 'product_id')))
$$;
revoke all on function public.raffle_line_lots(public.order_items) from public, anon, authenticated;

-- The extra lots of an entry ("stamps" in the JSON, as before): the Köfte im Brot in paid, not cancelled online orders
-- of the entry's own account, placed from the sign-up until the entry deadline. Not capped.
create or replace function public.student_raffle_stamps(e public.student_raffle_entries) returns integer
language sql stable security definer set search_path = public, pg_temp as $$
  select case when e.id is null then 0 else (
    select coalesce(sum(public.raffle_line_lots(i)), 0)::integer
    from public.orders o join public.order_items i on i.order_id = o.id and i.tenant_id = o.tenant_id
    where o.tenant_id = e.tenant_id and o.customer_id = e.customer_id and o.channel = 'online'
      and o.status <> 'cancelled' and o.payment_status = 'paid'
      and o.created_at >= e.created_at and o.created_at < public.student_raffle_closes_at()) end
$$;
revoke all on function public.student_raffle_stamps(public.student_raffle_entries) from public, anon, authenticated;

-- The raffle part of an entry for the shop: as in 202611172001, with lots = 1 + stamps and without maxStampLots.
create or replace function public.student_raffle_json(e public.student_raffle_entries) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_stamps integer; v_on date; begin
  if e.id is null then return null; end if;
  v_stamps := public.student_raffle_stamps(e);
  select consented_on into v_on from public.student_raffle_guardian_onsite where entry_id = e.id;
  return jsonb_build_object('participantNumber', e.participant_number, 'underEighteen', e.under_18,
    'status', public.student_raffle_status(e), 'stamps', v_stamps, 'lots', 1 + v_stamps,
    'adultConfirmed', e.adult_confirmed_at is not null, 'source', public.student_raffle_source(e),
    'guardianOnsite', case when e.under_18 then jsonb_build_object('consentedOn', v_on) end);
end $$;
revoke all on function public.student_raffle_json(public.student_raffle_entries) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------------------------
-- set_raffle_lot_products_v1(tenant, product ids, source): replaces the restaurant's Köfte im Brot products. Every id
-- must be a product of this restaurant (else 'product not found', P0002) and not a menu (else 'menu not allowed',
-- 22023; the products chosen in a menu count); at most 50. Audited as student_raffle.lot_products_changed (old and new
-- ids) on change. Answer {"lotProducts": [{"id", "name"}]}. Refusals: 'invalid input' (22023), role 42501.
create function public.set_raffle_lot_products_v1(p_tenant_id uuid, p_product_ids uuid[], p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_ids uuid[]; v_old uuid[]; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_product_ids is null or array_position(p_product_ids, null) is not null then raise exception 'invalid input' using errcode = '22023'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(p_product_ids) x;
  if cardinality(v_ids) > 50 then raise exception 'invalid input' using errcode = '22023'; end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.products p where p.id = x and p.tenant_id = p_tenant_id)) then
    raise exception 'product not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = any(v_ids)) then
    raise exception 'menu not allowed' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('raffle_lot_products|' || p_tenant_id::text, 0));
  select coalesce(array_agg(product_id order by product_id), '{}') into v_old from public.raffle_lot_products where tenant_id = p_tenant_id;
  if v_old is distinct from v_ids then
    delete from public.raffle_lot_products where tenant_id = p_tenant_id and product_id <> all(v_ids);
    insert into public.raffle_lot_products(tenant_id, product_id) select p_tenant_id, x from unnest(v_ids) x on conflict do nothing;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'student_raffle.lot_products_changed', 'student_raffle',
      jsonb_build_object('productIds', to_jsonb(v_old)), jsonb_build_object('productIds', to_jsonb(v_ids)));
  end if;
  return jsonb_build_object('lotProducts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by lower(p.name), p.id)
    from public.raffle_lot_products r join public.products p on p.id = r.product_id and p.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.set_raffle_lot_products_v1(uuid, uuid[], text) from public, anon;
grant execute on function public.set_raffle_lot_products_v1(uuid, uuid[], text) to authenticated;

-- list_student_raffle_v1(tenant, source, customer): as in 202611172001, with lots = 1 + stamps (the Köfte im Brot) and
-- the header "lotProducts" instead of "maxStampLots" and "minOrderCents".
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
    'sources', v_sources, 'entries', v_entries);
end $$;
revoke all on function public.list_student_raffle_v1(uuid, text, uuid) from public, anon;
grant execute on function public.list_student_raffle_v1(uuid, text, uuid) to authenticated;

comment on table public.student_raffle_entries is
  'The raffle (koefteman.de/gewinnspiel): 1 lot per entry + 1 per Köfte im Brot in a paid online order (also in a menu), no maximum. From 18 online with the 18+ confirmation; 14-17 entered at the food truck with the in-person consent. Deleted after the draw.';

drop function public.student_raffle_max_stamp_lots();
drop function public.raffle_min_order_cents();
