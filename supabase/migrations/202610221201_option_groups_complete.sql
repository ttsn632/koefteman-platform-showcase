-- Option groups complete (docs/OPTION_RULES.md): the option groups are the one selection engine of the catalog
-- ("Sauce wählen", "Getränk dazu", "Extras", "Größe"). Every option is a real product where possible, so stock,
-- product data, images, VAT and the HelloCash mapping stay with the product.
-- * Groups: show_images / show_descriptions (the shop dialog shows the linked products' images / descriptions) and
--   source_category_id (every product of that category is an option of the group, kept in sync by triggers).
-- * Items: price_override_cents (the surcharge in this group instead of the linked product's price) and
--   max_quantity (how often the same option may be chosen in one line; 1 = once, the default).
-- * option_selection(config, selection): the one check and price of a selection, pure. The shop runs the same rule
--   (packages/orders/src/options.ts); both run the cases in supabase/tests/option_groups/cases.json.
-- * product_option_config(tenant, product): a product's active groups and options as that config. The order RPC
--   prices with it; get_product_options_v1 gives the shop exactly the same config.
-- * Order RPC: options are checked and priced by option_selection. The same option more often than its
--   max_quantity is refused (P-2: three times the same sauce passed "max. 2"); the units of a group, repeats
--   included, count against its min/max. "N inklusive" stays: the first N chosen units of a group, in the order of
--   the line's option_ids, are free (captain decision A1; all sauces of a group cost the same in practice).
-- * save_option_group_v1: the one audited write of a group with its options and products (admin, API, AI).

alter table public.product_option_groups
  add column show_images boolean not null default false,
  add column show_descriptions boolean not null default false,
  add column source_category_id uuid,
  add constraint option_groups_source_category_same_tenant_fk foreign key (tenant_id, source_category_id)
    references public.categories(tenant_id, id) on delete set null (source_category_id);
create index idx_option_groups_source_category on public.product_option_groups(tenant_id, source_category_id)
  where source_category_id is not null;

alter table public.product_option_group_items
  add column price_override_cents integer
    constraint product_option_group_items_price_override_check check (price_override_cents between 0 and 100000),
  add column max_quantity integer not null default 1
    constraint product_option_group_items_max_quantity_check check (max_quantity between 1 and 20);

comment on column public.product_option_groups.show_images is
  'The shop shows the image of each option''s linked product.';
comment on column public.product_option_groups.show_descriptions is
  'The shop shows the description of each option''s linked product.';
comment on column public.product_option_groups.source_category_id is
  'When set, every product of this category is an option of the group (kept in sync); items then only carry settings.';
comment on column public.product_option_group_items.price_override_cents is
  'Surcharge of this option in its group instead of the linked product''s price; null = the product''s price.';
comment on column public.product_option_group_items.max_quantity is
  'How often this option may be chosen in one order line (1 = once). Every unit counts against the group''s max.';
comment on column public.product_option_groups.free_selection_count is
  'The first N chosen units of the group (in the order the customer chose them) are free.';

-- ---------------------------------------------------------------------------------------------
-- The check and price of one selection, pure.
-- p_config: {"groups": [{"id", "minSelections", "maxSelections" (null = no limit), "isRequired",
--   "freeSelectionCount"}, ...] in display order, "items": [{"id", "groupId", "name", "chargeCents", "taxRate",
--   "maxQuantity"}, ...]}; other keys are ignored. p_selection: the chosen option ids in the order they were chosen,
-- an id once per unit.
-- 1. Every id is an option of a group of the config, else {"ok": false, "error": "unknown_option", "itemId"}.
-- 2. No option more often than its maxQuantity, else "option_quantity" with "itemId".
-- 3. Per group, the units (repeats included) are at least minSelections (at least 1 when isRequired) and at most
--    maxSelections, else "too_few" / "too_many" with "groupId" (groups in config order).
-- 4. The first freeSelectionCount units of each group in selection order cost 0, every further unit its option's
--    chargeCents.
-- Returns {"ok": true, "chargeCents": sum, "options": [{"id", "name", "groupId", "chargeCents", "taxRate"}]}, one
-- entry per unit, by group (config order), then selection order.
-- ---------------------------------------------------------------------------------------------
create function public.option_selection(p_config jsonb, p_selection jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with grp as (
    select g ->> 'id' id, n pos, coalesce((g ->> 'freeSelectionCount')::integer, 0) free_units, (g ->> 'maxSelections')::integer max_units,
      case when coalesce((g ->> 'isRequired')::boolean, false) then greatest(1, coalesce((g ->> 'minSelections')::integer, 0))
        else coalesce((g ->> 'minSelections')::integer, 0) end min_units
    from jsonb_array_elements(coalesce(p_config -> 'groups', '[]'::jsonb)) with ordinality x(g, n)),
  itm as (
    select i ->> 'id' id, i ->> 'groupId' group_id, i item, coalesce((i ->> 'maxQuantity')::integer, 1) max_quantity
    from jsonb_array_elements(coalesce(p_config -> 'items', '[]'::jsonb)) i
    where exists (select 1 from jsonb_array_elements(coalesce(p_config -> 'groups', '[]'::jsonb)) g where g ->> 'id' = i ->> 'groupId')),
  units as (
    select case when jsonb_typeof(s) = 'string' then s #>> '{}' end id, n pos
    from jsonb_array_elements(case when jsonb_typeof(p_selection) = 'array' then p_selection else '[null]'::jsonb end) with ordinality x(s, n)),
  unknown as (
    select jsonb_build_object('ok', false, 'error', 'unknown_option', 'itemId', u.id) e
    from units u where not exists (select 1 from itm i where i.id = u.id) order by u.pos limit 1),
  repeated as (
    select jsonb_build_object('ok', false, 'error', 'option_quantity', 'itemId', i.id) e
    from itm i join units u on u.id = i.id
    group by i.id, i.max_quantity having count(*) > i.max_quantity order by min(u.pos) limit 1),
  bounds as (
    select jsonb_build_object('ok', false, 'error', case when c.units < g.min_units then 'too_few' else 'too_many' end, 'groupId', g.id) e
    from grp g cross join lateral (select count(*)::integer units from units u join itm i on i.id = u.id where i.group_id = g.id) c
    where c.units < g.min_units or (g.max_units is not null and c.units > g.max_units) order by g.pos limit 1),
  ranked as (
    select u.pos, g.pos group_pos, i.item, g.free_units, row_number() over (partition by g.id order by u.pos) unit_in_group
    from units u join itm i on i.id = u.id join grp g on g.id = i.group_id),
  priced as (
    select pos, group_pos, item, case when unit_in_group <= free_units then 0 else coalesce((item ->> 'chargeCents')::integer, 0) end charge
    from ranked)
  select coalesce((select e from unknown), (select e from repeated), (select e from bounds),
    (select jsonb_build_object('ok', true, 'chargeCents', coalesce(sum(charge), 0),
      'options', coalesce(jsonb_agg(jsonb_build_object('id', item -> 'id', 'name', item -> 'name', 'groupId', item -> 'groupId',
        'chargeCents', charge, 'taxRate', coalesce(item -> 'taxRate', 'null'::jsonb)) order by group_pos, pos), '[]'::jsonb))
     from priced))
$$;
revoke all on function public.option_selection(jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A product's option config (the input of option_selection plus what the shop shows), null when the product does
-- not belong to the tenant. Active groups attached to the product in their order on the product, active options in
-- their order. An option that is a product shows that product's current name, description, image and VAT rate;
-- its price in the group is price_override_cents, else the product's gross price. An option without a product
-- costs price_delta_cents and takes the line's rate. A group whose further selections are free
-- (charge_additional_from_product = false) charges nothing.
-- ---------------------------------------------------------------------------------------------
create function public.product_option_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with product as (select p.tax_rate from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id),
  groups as (
    select g.*, row_number() over (order by gp.sort_order, g.sort_order, g.name, g.id) pos
    from public.product_option_group_products gp
    join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.is_active
    where gp.tenant_id = p_tenant_id and gp.product_id = p_product_id),
  items as (
    select i.*, g.pos group_pos, g.charge_additional_from_product, lp.name product_name, lp.description product_description,
      nullif(btrim(coalesce(lp.image_url, '')), '') product_image, lp.tax_rate product_tax_rate,
      coalesce(lp.selling_price_gross_cents, lp.price_cents) product_price
    from public.product_option_group_items i
    join groups g on g.id = i.group_id
    left join public.products lp on lp.id = i.linked_product_id and lp.tenant_id = i.tenant_id
    where i.tenant_id = p_tenant_id and i.is_active)
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description,
        'minSelections', g.min_selections, 'maxSelections', g.max_selections, 'isRequired', g.is_required,
        'freeSelectionCount', g.free_selection_count, 'showImages', g.show_images, 'showDescriptions', g.show_descriptions)
      order by g.pos) from groups g), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'groupId', i.group_id,
        'name', coalesce(i.product_name, i.name), 'description', i.product_description, 'imageUrl', i.product_image,
        'linkedProductId', i.linked_product_id,
        'chargeCents', case when not i.charge_additional_from_product then 0
          else coalesce(i.price_override_cents, case when i.linked_product_id is null then i.price_delta_cents
            else coalesce(i.product_price, i.price_delta_cents) end) end,
        'taxRate', coalesce(i.product_tax_rate, (select tax_rate from product)),
        'maxQuantity', i.max_quantity, 'defaultSelected', i.default_selected)
      order by i.group_pos, i.sort_order, coalesce(i.product_name, i.name), i.id) from items i), '[]'::jsonb))
  where exists (select 1 from product)
$$;
revoke all on function public.product_option_config(uuid, uuid) from public, anon, authenticated;

-- The shop's product dialog: the config the order will be priced with, for an available product of an active tenant
-- (null otherwise). Options linked to a product that is not on the menu itself (e.g. a sauce sold only as an
-- option) are included with name, description, image and price, as the order uses them.
create function public.get_product_options_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.product_option_config(p_tenant_id, p_product_id)
  where exists (select 1 from public.products p join public.tenants t on t.id = p.tenant_id and t.is_active
    where p.id = p_product_id and p.tenant_id = p_tenant_id and p.is_available)
$$;
revoke all on function public.get_product_options_v1(uuid, uuid) from public, anon;
grant execute on function public.get_product_options_v1(uuid, uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Category as option source: a group with source_category_id has one option per product of that category. A product
-- that joins the category becomes an option (at the end), one that leaves it or is deleted stops being one. Options
-- without a product are left alone. The settings of an option (surcharge, repeats, preselection, active) stay
-- while its product stays in the category.
-- ---------------------------------------------------------------------------------------------
create function public.sync_option_group_source(p_group_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.product_option_groups%rowtype; begin
  select * into g from public.product_option_groups where id = p_group_id;
  if not found or g.source_category_id is null then return; end if;
  delete from public.product_option_group_items i using public.products p
  where i.group_id = g.id and i.tenant_id = g.tenant_id and p.id = i.linked_product_id and p.tenant_id = i.tenant_id
    and p.category_id is distinct from g.source_category_id;
  insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, linked_product_id, sort_order)
  select g.tenant_id, g.id, p.name, 0, p.id,
    coalesce((select max(i.sort_order) from public.product_option_group_items i where i.group_id = g.id), -1)
      + row_number() over (order by p.sort_order, p.name, p.id)
  from public.products p
  where p.tenant_id = g.tenant_id and p.category_id = g.source_category_id
    and not exists (select 1 from public.product_option_group_items i where i.group_id = g.id and i.linked_product_id = p.id);
end $$;
revoke all on function public.sync_option_group_source(uuid) from public, anon, authenticated;

create function public.sync_option_sources_on_group() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.sync_option_group_source(new.id);
  return null;
end $$;
revoke all on function public.sync_option_sources_on_group() from public, anon, authenticated;
create trigger product_option_groups_source_sync after insert or update of source_category_id on public.product_option_groups
  for each row when (new.source_category_id is not null) execute function public.sync_option_sources_on_group();

create function public.sync_option_sources_on_product() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_group uuid; begin
  if tg_op = 'DELETE' then
    -- The options a category source made for this product go with it (an option the owner linked by hand still
    -- keeps the product from being deleted, as before).
    delete from public.product_option_group_items i using public.product_option_groups g
    where g.id = i.group_id and g.tenant_id = old.tenant_id and g.source_category_id is not null and i.linked_product_id = old.id;
    return old;
  end if;
  for v_group in select g.id from public.product_option_groups g where g.tenant_id = new.tenant_id
      and (g.source_category_id = new.category_id or (tg_op = 'UPDATE' and g.source_category_id = old.category_id)) loop
    perform public.sync_option_group_source(v_group);
  end loop;
  return null;
end $$;
revoke all on function public.sync_option_sources_on_product() from public, anon, authenticated;
create trigger products_option_source_sync after insert or update of category_id on public.products
  for each row execute function public.sync_option_sources_on_product();
create trigger products_option_source_cleanup before delete on public.products
  for each row execute function public.sync_option_sources_on_product();

-- ---------------------------------------------------------------------------------------------
-- Save one option group with its options and the products it is offered with (admin editor, API, AI).
-- p_group: {"id" (null = new), "name", "description", "isRequired", "minSelections", "maxSelections" (null = no
-- limit), "freeSelectionCount", "chargeAdditional", "showImages", "showDescriptions", "isActive",
-- "sourceCategoryId" (null = the options listed), "items": [{"productId", "priceOverrideCents" (null = product
-- price), "maxQuantity", "defaultSelected", "isActive"}, ...] in display order, optional "productIds" (the products
-- the group is offered with; absent = unchanged)}.
-- Without a source category the group's product options are exactly the items listed; with one they are the
-- category's products and the items carry their settings. Options without a product are kept as they are.
-- Owners and admins of an active tenant; audited as option_group.created / option_group.updated.
-- ---------------------------------------------------------------------------------------------
create function public.option_group_snapshot(p_group_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', g.name, 'description', g.description, 'isRequired', g.is_required,
    'minSelections', g.min_selections, 'maxSelections', g.max_selections, 'freeSelectionCount', g.free_selection_count,
    'chargeAdditional', g.charge_additional_from_product, 'showImages', g.show_images, 'showDescriptions', g.show_descriptions,
    'isActive', g.is_active, 'sourceCategoryId', g.source_category_id,
    'items', coalesce((select jsonb_agg(jsonb_build_object('productId', i.linked_product_id, 'name', i.name,
        'priceOverrideCents', i.price_override_cents, 'maxQuantity', i.max_quantity, 'defaultSelected', i.default_selected,
        'isActive', i.is_active) order by i.sort_order, i.name, i.id)
      from public.product_option_group_items i where i.group_id = g.id), '[]'::jsonb),
    'productIds', coalesce((select jsonb_agg(gp.product_id order by gp.product_id)
      from public.product_option_group_products gp where gp.group_id = g.id), '[]'::jsonb))
  from public.product_option_groups g where g.id = p_group_id
$$;
revoke all on function public.option_group_snapshot(uuid) from public, anon, authenticated;

create function public.save_option_group_v1(p_tenant_id uuid, p_group jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_description text; v_required boolean; v_min integer; v_max integer;
  v_free integer; v_category uuid; v_items jsonb; v_products uuid[]; v_item_products uuid[]; v_before jsonb; v_after jsonb;
  v_count integer;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_group is null or jsonb_typeof(p_group) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_group) k where k not in ('id','name','description','isRequired','minSelections',
       'maxSelections','freeSelectionCount','chargeAdditional','showImages','showDescriptions','isActive','sourceCategoryId','items','productIds'))
     or not (p_group ?& array['name','isRequired','minSelections','maxSelections','freeSelectionCount','chargeAdditional',
       'showImages','showDescriptions','isActive','sourceCategoryId','items'])
     or coalesce(jsonb_typeof(p_group -> 'id'), 'null') not in ('null','string')
     or jsonb_typeof(p_group -> 'name') <> 'string'
     or coalesce(jsonb_typeof(p_group -> 'description'), 'null') not in ('null','string')
     or jsonb_typeof(p_group -> 'minSelections') <> 'number' or (p_group ->> 'minSelections') !~ '^\d{1,2}$'
     or jsonb_typeof(p_group -> 'maxSelections') not in ('null','number')
     or (jsonb_typeof(p_group -> 'maxSelections') = 'number' and (p_group ->> 'maxSelections') !~ '^\d{1,2}$')
     or jsonb_typeof(p_group -> 'freeSelectionCount') <> 'number' or (p_group ->> 'freeSelectionCount') !~ '^\d{1,2}$'
     or exists (select 1 from unnest(array['isRequired','chargeAdditional','showImages','showDescriptions','isActive']) k
       where jsonb_typeof(p_group -> k) <> 'boolean')
     or jsonb_typeof(p_group -> 'sourceCategoryId') not in ('null','string')
     or jsonb_typeof(p_group -> 'items') <> 'array'
     or coalesce(jsonb_typeof(p_group -> 'productIds'), 'array') <> 'array'
     or exists (select 1 from jsonb_array_elements(coalesce(p_group -> 'productIds', '[]'::jsonb)) x where jsonb_typeof(x) <> 'string')
     or exists (select 1 from jsonb_array_elements(p_group -> 'items') x
       where jsonb_typeof(x) <> 'object'
         or exists (select 1 from jsonb_object_keys(x) k where k not in ('productId','priceOverrideCents','maxQuantity','defaultSelected','isActive'))
         or not (x ?& array['productId','priceOverrideCents','maxQuantity','defaultSelected','isActive'])
         or jsonb_typeof(x -> 'productId') <> 'string'
         or jsonb_typeof(x -> 'priceOverrideCents') not in ('null','number')
         or (jsonb_typeof(x -> 'priceOverrideCents') = 'number' and (x ->> 'priceOverrideCents') !~ '^\d{1,6}$')
         or jsonb_typeof(x -> 'maxQuantity') <> 'number' or (x ->> 'maxQuantity') !~ '^\d{1,2}$'
         or jsonb_typeof(x -> 'defaultSelected') <> 'boolean' or jsonb_typeof(x -> 'isActive') <> 'boolean') then
    raise exception 'invalid option group' using errcode = '22023';
  end if;
  begin
    v_id := (p_group ->> 'id')::uuid;
    v_category := (p_group ->> 'sourceCategoryId')::uuid;
    select coalesce(array_agg((x ->> 'productId')::uuid order by n), '{}') into v_item_products
    from jsonb_array_elements(p_group -> 'items') with ordinality e(x, n);
    select array_agg(distinct x::uuid) into v_products from jsonb_array_elements_text(p_group -> 'productIds') x;
  exception when invalid_text_representation then
    raise exception 'invalid option group' using errcode = '22023';
  end;
  v_name := btrim(p_group ->> 'name');
  v_description := nullif(btrim(coalesce(p_group ->> 'description', '')), '');
  v_required := (p_group ->> 'isRequired')::boolean;
  v_min := (p_group ->> 'minSelections')::integer;
  v_max := (p_group ->> 'maxSelections')::integer;
  v_free := (p_group ->> 'freeSelectionCount')::integer;
  if v_required then v_min := greatest(1, v_min); end if;
  v_items := p_group -> 'items';
  if length(v_name) not between 1 and 80 or length(coalesce(v_description, '')) > 300
     or v_min > 20 or v_free > 20 or (v_max is not null and (v_max not between 1 and 20 or v_max < v_min or v_free > v_max))
     or cardinality(v_item_products) > 200 or cardinality(v_item_products) <> (select count(distinct x) from unnest(v_item_products) x)
     or exists (select 1 from jsonb_array_elements(v_items) x where (x ->> 'maxQuantity')::integer not between 1 and 20
       or (v_max is not null and (x ->> 'maxQuantity')::integer > v_max) or (x ->> 'priceOverrideCents')::integer > 100000)
     or (v_max is not null and (select count(*) from jsonb_array_elements(v_items) x
       where (x ->> 'defaultSelected')::boolean and (x ->> 'isActive')::boolean) > v_max)
     or cardinality(coalesce(v_products, '{}')) > 500 then
    raise exception 'invalid option group' using errcode = '22023';
  end if;
  if v_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_category) then
    raise exception 'unknown category' using errcode = '22023';
  end if;
  if (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_item_products)) <> cardinality(v_item_products)
     or (select count(*) from public.products where tenant_id = p_tenant_id and id = any(coalesce(v_products, '{}'))) <> cardinality(coalesce(v_products, '{}')) then
    raise exception 'unknown product' using errcode = '22023';
  end if;
  if v_category is not null and exists (select 1 from public.products where tenant_id = p_tenant_id and id = any(v_item_products)
       and category_id is distinct from v_category) then
    raise exception 'product not in source category' using errcode = '22023';
  end if;

  if v_id is not null then
    perform 1 from public.product_option_groups where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'option group not found' using errcode = 'P0002'; end if;
    v_before := public.option_group_snapshot(v_id);
    update public.product_option_groups set name = v_name, description = v_description, is_required = v_required,
      min_selections = v_min, max_selections = v_max, free_selection_count = v_free,
      charge_additional_from_product = (p_group ->> 'chargeAdditional')::boolean, show_images = (p_group ->> 'showImages')::boolean,
      show_descriptions = (p_group ->> 'showDescriptions')::boolean, is_active = (p_group ->> 'isActive')::boolean,
      source_category_id = v_category, updated_at = now()
    where id = v_id;
  else
    insert into public.product_option_groups(tenant_id, name, description, is_required, min_selections, max_selections,
      free_selection_count, charge_additional_from_product, show_images, show_descriptions, is_active, source_category_id, sort_order)
    values (p_tenant_id, v_name, v_description, v_required, v_min, v_max, v_free, (p_group ->> 'chargeAdditional')::boolean,
      (p_group ->> 'showImages')::boolean, (p_group ->> 'showDescriptions')::boolean, (p_group ->> 'isActive')::boolean, v_category,
      coalesce((select max(sort_order) + 1 from public.product_option_groups where tenant_id = p_tenant_id), 0))
    returning id into v_id;
  end if;
  -- With a source category the trigger on source_category_id has synced the category's products; a fixed list keeps
  -- only the products listed.
  if v_category is null then
    delete from public.product_option_group_items
    where group_id = v_id and linked_product_id is not null and linked_product_id <> all(v_item_products);
  end if;
  insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, linked_product_id)
  select p_tenant_id, v_id, p.name, 0, p.id from public.products p
  where p.tenant_id = p_tenant_id and p.id = any(v_item_products)
    and not exists (select 1 from public.product_option_group_items i where i.group_id = v_id and i.linked_product_id = p.id);
  -- Settings and order: the listed products first (in the order given), then the category's other products, then
  -- the options without a product.
  update public.product_option_group_items i set price_override_cents = (x ->> 'priceOverrideCents')::integer,
    max_quantity = (x ->> 'maxQuantity')::integer, default_selected = (x ->> 'defaultSelected')::boolean,
    is_active = (x ->> 'isActive')::boolean
  from jsonb_array_elements(v_items) x
  where i.group_id = v_id and i.linked_product_id = (x ->> 'productId')::uuid;
  update public.product_option_group_items i set name = p.name from public.products p
  where i.group_id = v_id and p.id = i.linked_product_id and p.tenant_id = i.tenant_id and i.name is distinct from p.name;
  update public.product_option_group_items i set sort_order = o.pos - 1
  from (select i2.id, row_number() over (order by coalesce(array_position(v_item_products, i2.linked_product_id), 1000000),
      i2.linked_product_id is null, i2.sort_order, i2.name, i2.id) pos
    from public.product_option_group_items i2 where i2.group_id = v_id) o
  where i.id = o.id and i.sort_order is distinct from o.pos - 1;

  select coalesce(sum(max_quantity), 0) into v_count from public.product_option_group_items where group_id = v_id and is_active;
  if v_count = 0 then raise exception 'option group has no options' using errcode = '22023'; end if;
  if v_min > v_count then raise exception 'option group minimum not reachable' using errcode = '22023'; end if;

  if p_group ? 'productIds' then
    delete from public.product_option_group_products where group_id = v_id and product_id <> all(coalesce(v_products, '{}'));
    insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order)
    select p_tenant_id, x, v_id,
      coalesce((select max(gp.sort_order) + 1 from public.product_option_group_products gp where gp.product_id = x and gp.tenant_id = p_tenant_id), 0)
    from unnest(coalesce(v_products, '{}')) x
    on conflict (product_id, group_id) do nothing;
  end if;

  v_after := public.option_group_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'option_group.created' else 'option_group.updated' end, v_id::text, v_before, v_after);
  end if;
  return jsonb_build_object('savedId', v_id, 'group', v_after);
end $$;
revoke all on function public.save_option_group_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_option_group_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC: unchanged from 202610201501 (VAT display) except that each line's options are checked and priced by
-- option_selection on the product's option config. Snapshot keys stay (id, name, group_id, price_delta_cents,
-- tax_rate); an option chosen twice is two entries. The grants revoked by 202610100199 are kept by CREATE OR REPLACE.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_priced jsonb; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
 v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[]:='{}'; v_item_id uuid;
begin
 if not exists(select 1 from tenants where id=p_tenant_id and is_active=true) then raise exception 'Restaurant is not available'; end if;
 if not public.tenant_is_open(p_tenant_id,now()) then raise exception 'Restaurant is currently closed'; end if;
 if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
 if p_order_type not in('pickup','delivery') then raise exception 'Invalid order type'; end if;
 if p_order_type='delivery' and (p_delivery_address is null or coalesce(p_delivery_address->>'address_line1','')='' or coalesce(p_delivery_address->>'postal_code','')='' or coalesce(p_delivery_address->>'city','')='') then raise exception 'Delivery address is required'; end if;
 if p_order_type='delivery' and p_payment_method='cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Cart is empty'; end if;
 if v_auth_user is not null then insert into customers(tenant_id,auth_user_id,name,email,phone,referral_code) values(p_tenant_id,v_auth_user,v_customer_name,v_customer_email,v_customer_phone,upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))) on conflict(tenant_id,auth_user_id) where auth_user_id is not null do update set name=excluded.name,email=excluded.email,phone=excluded.phone,updated_at=now() returning id into v_customer_id; end if;
 insert into orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,delivery_address,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,notes) values(p_tenant_id,v_customer_id,v_customer_name,v_customer_email,v_customer_phone,case when p_order_type='delivery' then p_delivery_address else null end,p_order_type,'new',p_payment_method,'pending',0,0,0,0,nullif(trim(coalesce(p_notes,'')),'')) returning id into v_order_id;
 for v_line in select value from jsonb_array_elements(p_items) loop
  v_quantity:=greatest(1,least(99,coalesce((v_line->>'quantity')::integer,1)));
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price,p.tax_rate into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true; if not found then raise exception 'A product is no longer available'; end if;
  v_card_id:=nullif(v_line->>'stamp_card_id','')::uuid;
  if v_card_id is not null then
   if v_customer_id is null then raise exception 'Loyalty rewards require a customer account' using errcode='22023',hint='loyalty_account_required'; end if;
   select c.* into v_card from loyalty_stamp_cards c where c.id=v_card_id and c.tenant_id=p_tenant_id and c.is_active and c.reward_product_id=v_product.id;
   if not found or coalesce((v_line->>'quantity')::integer,1)<>1 or v_card_id=any(v_redeemed) then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   -- Every redemption of this account waits here until the other order commits, then counts again.
   perform 1 from customers where id=v_customer_id for update;
   if public.loyalty_card_stamps(v_card,v_customer_id)<v_card.stamps_required then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   v_redeemed:=v_redeemed||v_card_id; v_product.unit_price:=0;
  end if;
  select coalesce(array_agg(value::uuid),array[]::uuid[]) into v_option_ids from jsonb_array_elements_text(coalesce(v_line->'option_ids','[]'::jsonb));
  v_priced:=public.option_selection(public.product_option_config(p_tenant_id,v_product.id),to_jsonb(v_option_ids));
  if v_priced->>'error'='unknown_option' then raise exception 'Invalid product option' using hint='option_unknown'; end if;
  if not (v_priced->>'ok')::boolean then raise exception 'Product option requirements are not satisfied' using hint='option_'||(v_priced->>'error'); end if;
  v_option_total:=(v_priced->>'chargeCents')::integer;
  select coalesce(jsonb_agg(jsonb_build_object('id',x->'id','name',x->'name','group_id',x->'groupId','price_delta_cents',x->'chargeCents','tax_rate',x->'taxRate') order by n),'[]'::jsonb) into v_options_snapshot from jsonb_array_elements(v_priced->'options') with ordinality o(x,n);
  v_unit_total:=v_product.unit_price+v_option_total; v_subtotal:=v_subtotal+(v_unit_total*v_quantity);
  insert into order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,preparation_note,tax_rate) values(p_tenant_id,v_order_id,v_product.id,v_product.name,v_unit_total,v_quantity,v_options_snapshot,v_unit_total*v_quantity,nullif(trim(coalesce(v_line->>'preparation_note','')),''),v_product.tax_rate) returning id into v_item_id;
  if v_card_id is not null then
   insert into loyalty_stamp_redemptions(tenant_id,card_id,customer_id,order_id,order_item_id,card_name,stamps_used) values(p_tenant_id,v_card.id,v_customer_id,v_order_id,v_item_id,v_card.name,v_card.stamps_required);
  end if;
 end loop;
 if p_order_type='delivery' then
  select * into v_delivery_settings from tenant_delivery_settings where tenant_id=p_tenant_id;
  if not found or not v_delivery_settings.is_enabled then raise exception 'Delivery is currently unavailable'; end if;
  v_postal_code:=public.normalize_postal_code(p_delivery_address->>'postal_code');
  select z.* into v_delivery_zone from tenant_delivery_zones z join tenant_delivery_zone_postal_codes zp on zp.zone_id=z.id and zp.tenant_id=z.tenant_id where z.tenant_id=p_tenant_id and z.is_active=true and public.normalize_postal_code(zp.postal_code)=v_postal_code limit 1;
  if not found then raise exception 'Delivery address is outside the delivery area'; end if;
  if v_subtotal<v_delivery_zone.minimum_order_cents then raise exception 'Minimum order value for delivery is not reached'; end if;
  v_delivery_fee:=v_delivery_zone.delivery_fee_cents;
 end if;
 if p_payment_method in ('stripe','paypal') and v_subtotal+v_delivery_fee<=0 then raise exception 'Online payment needs an order total above zero' using errcode='22023',hint='zero_total_online_payment'; end if;
 update orders set subtotal_cents=v_subtotal,delivery_fee_cents=v_delivery_fee,total_cents=v_subtotal+v_delivery_fee,updated_at=now() where id=v_order_id;
 return v_order_id;
end;$function$;
