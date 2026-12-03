-- "Bald verfügbar" (owner's word of 04.11.2026: "Spießbraten ausgrauen bzw. inaktiv setzen aber dennoch anzeigen und
-- verfügbar ab 01.12.2026"; docs/OPTION_RULES.md "Bald verfügbar"). A product the restaurant introduces later stays in the
-- shop, greyed out with "Bald verfügbar" or "Ab 01.12.", and is orderable nowhere until its day; from that day on it is
-- orderable as usual without anyone switching it (no cron: every check compares with today at request time).
-- * products.coming_soon (switch "Bald verfügbar") and products.available_from (optional first orderable day; only with
--   the switch on). public.product_is_coming_soon(tenant, coming_soon, available_from): on and either without a day or
--   before that day in the restaurant's time zone (tenants.timezone, default Europe/Berlin). The shop computes the same
--   (packages/orders/src/coming-soon.ts). Both columns are readable through the API (shop and admin); owners and admins
--   write them as the other product fields (staff keep only the switches of 202610221202).
-- * is_available keeps meaning "listed in the shop": a coming-soon product must be listed to be shown, so the storefront
--   policy products_public_storefront is unchanged and a product that is not listed stays hidden as before.
-- * Orders: a trigger on order_items refuses a line whose product is coming soon ('A product is no longer available',
--   hint product_coming_soon). It covers every path that creates an order (shop checkout create_public_order_v2 and
--   its predecessors, the counter create_counter_order_v1, any later import) without touching those functions. An
--   option or menu slot whose product is coming soon is left out of product_option_config, as a sold-out one, so the
--   shop does not offer it and the order RPC refuses it as an unknown option.
-- * HelloCash (docs/HELLOCASH.md): the runner context and the reconcile state carry comingSoon; the runner pushes such
--   an article as inactive (packages/integrations/src/hellocashCatalog.ts), so the till does not sell it before the day,
--   and a change of the switch or the day queues a push. record_hellocash_article_sync_v1 (202611030101 plus
--   p_coming_soon_inactive) keeps the marker metadata.comingSoonInactive {baseline, remoteUpdatedAt} of the push that
--   set the article inactive because the product is coming soon (also when the runner creates it inactive); a later
--   recorded push without the flag or a deviation removes it, the periodic check leaves it. Once the day has come (or
--   the switch is off), the runner sets the article active again without a click only while the marker is set and
--   HelloCash still holds exactly that state (same updated_at, same values). Every other article inactive in HelloCash,
--   also one changed at the till after that push, keeps the reactivation guard of 202611030101 and waits for the
--   owner's or admin's "Unseren Stand übertragen".
-- * Audit: product.coming_soon_changed (previous {name, coming_soon, available_from}, next {coming_soon,
--   available_from}), as product.availability_changed (202611030102) with the same source rules.
-- * Usta in Sortiment: the proposal kind product.coming_soon {productId, comingSoon, availableFrom} ("Bald verfügbar ab
--   01.12." / "wieder normal bestellbar"), accepted only with "Annehmen". agent_proposal_checked and
--   accept_agent_proposal_v1 of 202611031901 stay as they are under their own names (agent_proposal_choice_checked,
--   agent_accept_proposal_choice); the functions here handle the new kind and hand every other kind on unchanged, so
--   the accept guard (koefteman.agent_accept), the role matrix, the owner-only delete and every earlier kind keep
--   working. usta_sortiment_read_v1 carries comingSoon and availableFrom per product.
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Columns and the rule
-- ---------------------------------------------------------------------------------------------
alter table public.products
  add column coming_soon boolean not null default false,
  add column available_from date,
  add constraint products_available_from_needs_coming_soon check (available_from is null or coming_soon);
comment on column public.products.coming_soon is
  'Bald verfügbar: shown in the shop greyed out, orderable nowhere until available_from (or until switched off).';
comment on column public.products.available_from is
  'First orderable day of a coming-soon product (restaurant time zone); null: coming soon until switched off.';
grant select (coming_soon, available_from) on public.products to anon, authenticated;

create function public.product_is_coming_soon(p_tenant_id uuid, p_coming_soon boolean, p_available_from date) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce(p_coming_soon, false) and (p_available_from is null or p_available_from > (now() at time zone
    coalesce((select nullif(t.timezone, '') from public.tenants t where t.id = p_tenant_id), 'Europe/Berlin'))::date) $$;
revoke all on function public.product_is_coming_soon(uuid, boolean, date) from public, anon, authenticated;
comment on function public.product_is_coming_soon(uuid, boolean, date) is
  'Coming soon today: switched on and without a first day or before it (tenants.timezone, default Europe/Berlin).';

-- ---------------------------------------------------------------------------------------------
-- Orders: no line of a coming-soon product, whatever creates the order
-- ---------------------------------------------------------------------------------------------
create function public.guard_order_item_coming_soon() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.product_id is not null and exists (select 1 from public.products p
      where p.id = new.product_id and p.tenant_id = new.tenant_id and public.product_is_coming_soon(p.tenant_id, p.coming_soon, p.available_from)) then
    raise exception 'A product is no longer available' using hint = 'product_coming_soon';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_item_coming_soon() from public, anon, authenticated;
create trigger order_items_coming_soon_guard before insert on public.order_items
  for each row execute function public.guard_order_item_coming_soon();

-- A product's option config (202610240901) unchanged except that an option or menu slot whose product is coming soon is
-- left out like a sold-out one: the shop does not offer it, and price_cart / the order RPC refuse it (option_unknown).
create or replace function public.product_option_config(p_tenant_id uuid, p_product_id uuid, p_in_menu boolean) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with product as (
    select p.tax_rate, case when exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)
      then 'bundle_slot' else 'options' end group_kind
    from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id),
  groups as (
    select g.*, row_number() over (order by gp.sort_order, g.sort_order, g.name, g.id) pos
    from public.product_option_group_products gp
    join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.is_active
    where gp.tenant_id = p_tenant_id and gp.product_id = p_product_id and g.kind = (select group_kind from product)
      and (not p_in_menu or gp.show_in_menus)),
  items as (
    select i.*, g.pos group_pos, g.kind group_kind, g.charge_additional_from_product, lp.name product_name, lp.description product_description,
      nullif(btrim(coalesce(lp.image_url, '')), '') product_image, lp.tax_rate product_tax_rate,
      coalesce(lp.selling_price_gross_cents, lp.price_cents) product_price
    from public.product_option_group_items i
    join groups g on g.id = i.group_id
    left join public.products lp on lp.id = i.linked_product_id and lp.tenant_id = i.tenant_id
    where i.tenant_id = p_tenant_id and i.is_active and not coalesce(lp.is_sold_out, false)
      and not public.product_is_coming_soon(lp.tenant_id, lp.coming_soon, lp.available_from)
      and (g.kind = 'options' or (lp.id is not null
        and not exists (select 1 from public.product_bundles b where b.tenant_id = lp.tenant_id and b.product_id = lp.id))))
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'kind', g.kind,
        'minSelections', g.min_selections, 'maxSelections', g.max_selections, 'isRequired', g.is_required,
        'freeSelectionCount', g.free_selection_count, 'showImages', g.show_images, 'showDescriptions', g.show_descriptions)
      order by g.pos) from groups g), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'groupId', i.group_id,
        'name', coalesce(i.product_name, i.name), 'description', i.product_description, 'imageUrl', i.product_image,
        'linkedProductId', i.linked_product_id,
        'chargeCents', case when not i.charge_additional_from_product then 0
          when i.group_kind = 'bundle_slot' then coalesce(i.price_override_cents, 0)
          else coalesce(i.price_override_cents, case when i.linked_product_id is null then i.price_delta_cents
            else coalesce(i.product_price, i.price_delta_cents) end) end,
        'taxRate', coalesce(i.product_tax_rate, (select tax_rate from product)),
        'maxQuantity', i.max_quantity, 'defaultSelected', i.default_selected)
      order by i.group_pos, i.sort_order, coalesce(i.product_name, i.name), i.id) from items i), '[]'::jsonb))
  where exists (select 1 from product)
$$;
revoke all on function public.product_option_config(uuid, uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------------------------
create function public.audit_product_coming_soon() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid := auth.uid(); v_source text := public.catalog_audit_source(); v_count integer; begin
  select count(*) into v_count from new_rows n join old_rows o on o.id = n.id
  where o.coming_soon is distinct from n.coming_soon or o.available_from is distinct from n.available_from;
  if v_count = 0 then return null; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  select n.tenant_id, v_actor,
    (select tu.role from public.tenant_users tu where tu.tenant_id = n.tenant_id and tu.user_id = v_actor),
    v_source, 'product.coming_soon_changed', n.id::text,
    jsonb_build_object('name', o.name, 'coming_soon', o.coming_soon, 'available_from', o.available_from),
    jsonb_build_object('coming_soon', n.coming_soon, 'available_from', n.available_from)
      || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
  from new_rows n join old_rows o on o.id = n.id
  where (o.coming_soon is distinct from n.coming_soon or o.available_from is distinct from n.available_from)
    and exists (select 1 from public.tenants t where t.id = n.tenant_id);
  return null;
end $$;
revoke all on function public.audit_product_coming_soon() from public, anon, authenticated, service_role;
create trigger products_audit_coming_soon after update on public.products
  referencing old table as old_rows new table as new_rows
  for each statement execute function public.audit_product_coming_soon();

-- ---------------------------------------------------------------------------------------------
-- HelloCash: the till does not sell a coming-soon product
-- ---------------------------------------------------------------------------------------------
-- A change of the switch or the day queues a push for every provider the product is linked with (202610201402).
create trigger products_integration_sync_coming_soon after update of coming_soon, available_from on public.products
  for each row when (old.coming_soon is distinct from new.coming_soon or old.available_from is distinct from new.available_from)
  execute function public.queue_product_integration_sync();

-- The runner context (202611030401) plus comingSoon (today).
create or replace function public.hellocash_article_job_context_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'product', (select jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id, 'sku', p.sku, 'ean', p.ean, 'unit', p.unit,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id),
      'isArchived', p.archived_at is not null,
      'comingSoon', public.product_is_coming_soon(p.tenant_id, p.coming_soon, p.available_from))
    from public.products p where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'category', (select jsonb_build_object('id', c.id, 'name', c.name) from public.products p join public.categories c on c.id = p.category_id
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'categoryExternalId', (select cm.external_id from public.products p join public.category_external_mappings cm
    on cm.tenant_id = p.tenant_id and cm.category_id = p.category_id and cm.provider = 'hellocash' where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'mapping', (select jsonb_build_object('externalId', m.external_id, 'syncStatus', m.sync_status, 'metadata', m.metadata)
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p_product_id and m.provider = 'hellocash'),
  'categoryJobOpen', exists (select 1 from public.products p join public.integration_jobs j on j.tenant_id = p.tenant_id and j.provider = 'hellocash'
    and j.kind = 'category.create' and j.subject_id = p.category_id and j.status in ('pending','running')
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'linkedExternalIds', coalesce((select jsonb_agg(m.external_id) from public.product_external_mappings m
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.product_id <> p_product_id and m.external_id is not null), '[]'::jsonb));
$$;
revoke all on function public.hellocash_article_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_article_job_context_v1(uuid, uuid) to service_role;

-- The reconcile state (202610201801) plus comingSoon, so the day passing (or the switch) shows as drift and gets its push.
create or replace function public.hellocash_reconcile_state_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select coalesce(jsonb_agg(jsonb_build_object(
    'productId', m.product_id, 'externalId', m.external_id, 'syncStatus', m.sync_status,
    'baseline', m.metadata -> 'baseline', 'remoteUpdatedAt', m.metadata ->> 'remoteUpdatedAt',
    'product', jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id,
      'comingSoon', public.product_is_coming_soon(p.tenant_id, p.coming_soon, p.available_from)),
    'categoryExternalId', cm.external_id,
    'pushOpen', exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
      and j.subject_id = m.product_id and j.status in ('pending','running','held')),
    'pushStopped', exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
      and j.kind = 'article.push' and j.subject_id = m.product_id
      and (j.status = 'failed' or (j.status = 'cancelled' and j.last_error_code = 'cancelled_by_user' and j.completed_at >= p.updated_at))))
  order by m.created_at), '[]'::jsonb)
from public.product_external_mappings m
join public.products p on p.id = m.product_id and p.tenant_id = m.tenant_id
left join public.category_external_mappings cm on cm.tenant_id = m.tenant_id and cm.category_id = p.category_id and cm.provider = 'hellocash'
where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.external_id is not null;
$$;
revoke all on function public.hellocash_reconcile_state_v1(uuid) from public, anon, authenticated;
grant execute on function public.hellocash_reconcile_state_v1(uuid) to service_role;

-- The runner's record (202611030101) plus p_coming_soon_inactive: a recorded push ('synced') replaces the marker
-- comingSoonInactive with the state it recorded when the flag is set and removes it otherwise; a deviation removes it.
drop function public.record_hellocash_article_sync_v1(uuid, uuid, text, text, jsonb, timestamptz, jsonb, text, jsonb);
create function public.record_hellocash_article_sync_v1(
  p_tenant_id uuid, p_product_id uuid, p_external_id text, p_state text, p_baseline jsonb default null,
  p_remote_updated_at timestamptz default null, p_deviation jsonb default null, p_error text default null, p_expected jsonb default null,
  p_coming_soon_inactive boolean default false
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_map public.product_external_mappings%rowtype; begin
  if p_state is null or p_state not in ('synced','checked','deviation','error') then raise exception 'Invalid state' using errcode = '22023'; end if;
  if coalesce(p_coming_soon_inactive, false) and (p_state <> 'synced' or jsonb_typeof(p_baseline) is distinct from 'object'
      or p_baseline ->> 'status' is distinct from 'inactive') then
    raise exception 'Invalid coming-soon marker' using errcode = '22023';
  end if;
  select * into v_map from public.product_external_mappings
  where tenant_id = p_tenant_id and product_id = p_product_id and provider = 'hellocash' and external_id = p_external_id for update;
  if v_map.id is null then return false; end if;
  if p_expected is not null and (v_map.sync_status <> 'synced'
      or (v_map.metadata -> 'baseline') is distinct from (p_expected -> 'baseline')
      or (v_map.metadata ->> 'remoteUpdatedAt') is distinct from (p_expected ->> 'remoteUpdatedAt')
      or exists (select 1 from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = 'hellocash'
        and j.kind = 'article.push' and j.subject_id = p_product_id and j.status in ('pending','running'))) then
    return false;
  end if;
  if p_state in ('synced','checked') then
    update public.product_external_mappings set
      sync_status = case when p_state = 'synced' then 'synced' when sync_status = 'deviation' then sync_status else 'synced' end,
      last_error = null,
      last_synced_at = case when p_state = 'synced' then now() else last_synced_at end,
      metadata = (case when p_state = 'synced' then metadata - 'deviation' - 'reactivate' - 'comingSoonInactive' else metadata end)
        || jsonb_build_object('checkedAt', now())
        || case when p_baseline is not null then jsonb_build_object('baseline', p_baseline) else '{}'::jsonb end
        || case when p_remote_updated_at is not null then jsonb_build_object('remoteUpdatedAt', p_remote_updated_at) else '{}'::jsonb end
        || case when coalesce(p_coming_soon_inactive, false)
             then jsonb_build_object('comingSoonInactive', jsonb_build_object('baseline', p_baseline, 'remoteUpdatedAt', p_remote_updated_at))
             else '{}'::jsonb end
    where id = v_map.id;
  elsif p_state = 'deviation' then
    if jsonb_typeof(p_deviation) <> 'object' then raise exception 'Deviation details are required' using errcode = '22023'; end if;
    update public.product_external_mappings set sync_status = 'deviation', last_error = null,
      metadata = (metadata - 'reactivate' - 'comingSoonInactive') || jsonb_build_object('deviation', p_deviation, 'checkedAt', now())
    where id = v_map.id;
    update public.integration_jobs set status = 'held', last_error_code = 'deviation',
      last_error = 'In HelloCash geändert. Bitte im Admin entscheiden, welcher Stand gilt.', updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status = 'pending'
      and not exists (select 1 from public.integration_jobs h where h.tenant_id = p_tenant_id and h.provider = 'hellocash'
        and h.kind = 'article.push' and h.subject_id = p_product_id and h.status = 'held');
    if v_map.sync_status <> 'deviation' or (v_map.metadata -> 'deviation' ->> 'remoteUpdatedAt') is distinct from (p_deviation ->> 'remoteUpdatedAt') then
      perform public.log_integration_event(p_tenant_id, 'hellocash', 'deviation.detected', 'held', 'product', p_product_id, 'deviation',
        'In HelloCash geändert. Bitte im Admin entscheiden, welcher Stand gilt.',
        jsonb_build_object('externalId', p_external_id, 'fields', p_deviation -> 'fields'));
    end if;
  else
    update public.product_external_mappings set sync_status = 'error', last_error = left(p_error, 300),
      metadata = metadata || jsonb_build_object('checkedAt', now())
    where id = v_map.id;
  end if;
  return true;
end $$;
revoke all on function public.record_hellocash_article_sync_v1(uuid, uuid, text, text, jsonb, timestamptz, jsonb, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.record_hellocash_article_sync_v1(uuid, uuid, text, text, jsonb, timestamptz, jsonb, text, jsonb, boolean) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Usta in Sortiment: proposal kind product.coming_soon
-- ---------------------------------------------------------------------------------------------
alter table public.agent_proposals drop constraint agent_proposals_kind_check;
alter table public.agent_proposals add constraint agent_proposals_kind_check
  check (kind in ('category.create','product.create','product.update','product.listing','option_group.create','product.archive',
    'category.rename','category.reorder','category.archive','category.delete','product.allergens','product.coming_soon'));

-- The read model (202611030401) plus comingSoon and availableFrom per product. Unchanged otherwise.
create or replace function public.usta_sortiment_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); begin
  return jsonb_build_object(
    'role', v_role,
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'isActive', c.is_active) order by c.sort_order, c.name)
      from public.categories c where c.tenant_id = p_tenant_id), '[]'::jsonb),
    'productCount', (select count(*) from public.products x where x.tenant_id = p_tenant_id),
    'products', coalesce((select jsonb_agg(j order by a, s, n) from (
      select x.archived_at is not null a, x.sort_order s, x.name n, jsonb_build_object('id', x.id, 'name', x.name, 'slug', x.slug, 'categoryId', x.category_id,
        'priceCents', coalesce(x.selling_price_gross_cents, x.price_cents), 'taxRate', x.tax_rate, 'description', x.description,
        'isAvailable', x.is_available, 'isSoldOut', x.is_sold_out, 'isArchived', x.archived_at is not null,
        'comingSoon', public.product_is_coming_soon(x.tenant_id, x.coming_soon, x.available_from), 'availableFrom', x.available_from,
        'isOption', exists (select 1 from public.product_option_group_items i join public.product_option_groups g on g.id = i.group_id
          where i.tenant_id = x.tenant_id and i.linked_product_id = x.id and i.is_active and g.is_active and g.kind = 'options'),
        'isMenu', exists (select 1 from public.product_bundles pb where pb.tenant_id = x.tenant_id and pb.product_id = x.id),
        'foodInfo', exists (select 1 from public.food_declarations f where f.tenant_id = x.tenant_id and f.product_id = x.id)) j
      from public.products x where x.tenant_id = p_tenant_id order by x.archived_at is not null, x.sort_order, x.name limit 300) q), '[]'::jsonb),
    'optionGroups', coalesce((select jsonb_agg(g.name order by g.sort_order, g.name) from (select g.name, g.sort_order from public.product_option_groups g
      where g.tenant_id = p_tenant_id and g.kind = 'options' order by g.sort_order, g.name limit 100) g), '[]'::jsonb),
    'openProposals', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'targetId', a.target_id, 'payload', a.payload)
      order by a.created_at desc) from (select * from public.agent_proposals a where a.tenant_id = p_tenant_id and a.status = 'proposed'
        and a.expires_at > now() order by a.created_at desc limit 40) a), '[]'::jsonb));
end $$;
revoke all on function public.usta_sortiment_read_v1(uuid) from public, anon;
grant execute on function public.usta_sortiment_read_v1(uuid) to authenticated;

alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_choice_checked;
revoke all on function public.agent_proposal_choice_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- One proposal checked (202611031901), plus product.coming_soon: {productId, comingSoon (boolean), availableFrom
-- ("YYYY-MM-DD" after today, only with comingSoon; absent or null: no day)}. Refusals (22023): unknown_product,
-- product_archived (archived, or archived by the same batch), invalid_proposal, invalid_date (malformed, not after
-- today), no_change. Every other kind goes to the check of 202611031901 unchanged.
create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); prod public.products;
  v_on boolean; v_from date; v_today date; begin
  if k is distinct from 'product.coming_soon' then
    return public.agent_proposal_choice_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
  end if;
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'comingSoon') is distinct from 'boolean'
     or exists (select 1 from jsonb_object_keys(p) x where x not in ('productId', 'comingSoon', 'availableFrom'))
     or coalesce(jsonb_typeof(p->'availableFrom'), 'null') not in ('null', 'string') then
    raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal';
  end if;
  select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
  if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
  if prod.archived_at is not null or prod.id = any(coalesce(p_leaving, '{}')) then
    raise exception 'Product archived' using errcode = '22023', hint = 'product_archived';
  end if;
  v_on := (p->>'comingSoon')::boolean;
  if p->>'availableFrom' is not null then
    if not v_on or (p->>'availableFrom') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Invalid date' using errcode = '22023', hint = 'invalid_date';
    end if;
    begin
      v_from := (p->>'availableFrom')::date;
    exception when others then
      raise exception 'Invalid date' using errcode = '22023', hint = 'invalid_date';
    end;
    if to_char(v_from, 'YYYY-MM-DD') <> p->>'availableFrom' then
      raise exception 'Invalid date' using errcode = '22023', hint = 'invalid_date';
    end if;
    v_today := (now() at time zone coalesce((select nullif(t.timezone, '') from public.tenants t where t.id = p_tenant_id), 'Europe/Berlin'))::date;
    if v_from <= v_today then raise exception 'Invalid date' using errcode = '22023', hint = 'invalid_date'; end if;
  end if;
  if prod.coming_soon = v_on and prod.available_from is not distinct from v_from then
    raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change';
  end if;
  return jsonb_build_object('kind', k, 'target', prod.id,
    'before', jsonb_build_object('name', prod.name, 'comingSoon', prod.coming_soon, 'availableFrom', prod.available_from),
    'payload', jsonb_build_object('productId', prod.id, 'comingSoon', v_on, 'availableFrom', v_from));
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

alter function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) rename to agent_accept_proposal_choice;
revoke all on function public.agent_accept_proposal_choice(uuid, uuid, numeric, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.agent_accept_proposal_choice(uuid, uuid, numeric, jsonb, jsonb, boolean) to authenticated;
comment on function public.agent_accept_proposal_choice(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'The accept of 202611031901, run by accept_agent_proposal_v1 (which adds product.coming_soon of 202611032001).';

-- "Annehmen": as 202611031901 for every kind it knows (handed on with all its arguments), plus product.coming_soon:
-- opened through agent_proposal_open (koefteman.agent_accept, role matrix, expiry), stale when the product is gone,
-- archived or its switch or day changed since the proposal, otherwise the switch and the day are written as the caller
-- (same policies and triggers as by hand: audit product.coming_soon_changed with source ai, HelloCash push) and the
-- proposal is settled and audited. SECURITY INVOKER as before.
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null, p_allergen_choice jsonb default null, p_short_description boolean default false) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_kind text; o jsonb; p jsonb; b jsonb; cur record; v_from date; begin
  select a.kind into v_kind from public.agent_proposals a where a.id = p_proposal_id and a.tenant_id = p_tenant_id;
  if v_kind is distinct from 'product.coming_soon' then
    return public.agent_accept_proposal_choice(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice, p_allergen_choice, p_short_description);
  end if;
  perform set_config('koefteman.agent_accept', p_proposal_id::text, true);
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  -- The product audit triggers record the catalog write of this accept with source ai.
  perform set_config('koefteman.audit_source', 'ai', true);
  p := o->'payload'; b := o->'before';
  v_from := (p->>'availableFrom')::date;
  select x.id, x.name, x.coming_soon, x.available_from, x.archived_at is not null as archived into cur from public.products x
    where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
  if cur.id is null or cur.archived or cur.coming_soon is distinct from (b->>'comingSoon')::boolean
     or cur.available_from is distinct from (b->>'availableFrom')::date then
    return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', coalesce(o->>'targetId', ''), null, null,
      jsonb_build_object('reason', case when cur.id is null then 'product_missing' when cur.archived then 'product_archived' else 'changed_since' end));
  end if;
  update public.products set coming_soon = (p->>'comingSoon')::boolean, available_from = v_from
    where tenant_id = p_tenant_id and id = cur.id;
  return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
    jsonb_build_object('name', cur.name, 'comingSoon', cur.coming_soon, 'availableFrom', cur.available_from),
    jsonb_build_object('name', cur.name, 'comingSoon', (p->>'comingSoon')::boolean, 'availableFrom', v_from, 'kind', 'product.coming_soon'),
    jsonb_build_object('comingSoon', (p->>'comingSoon')::boolean, 'availableFrom', v_from));
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; p_allergen_choice: {"include": [letters]} the uncertain allergens of a list line that count; p_short_description: take the description without the part that seems to carry allergen information (payload.allergenHint.short); product.coming_soon: the switch "Bald verfügbar" and its day.';
