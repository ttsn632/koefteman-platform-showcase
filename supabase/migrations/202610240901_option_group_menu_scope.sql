-- Option groups in menus (docs/OPTION_RULES.md "Angeboten bei", docs/MENUES.md): an option group offered with a product
-- ("Angeboten bei") shows with that product inside a menu / combo only when its assignment says so. Example: "Getränk
-- dazu" at the Toasts is not wanted again when a Toast is chosen in a menu that has its own drinks slot.
-- * product_option_group_products.show_in_menus: "auch bei Combos und Menüs anzeigen". Existing assignments keep showing
--   in menus (default true), so nothing changes on live menus until the owner unticks it; new ones start ticked.
-- * product_option_config(tenant, product, in_menu): the config of 202610222101; with in_menu only the groups whose
--   assignment shows in menus. The two-argument form (product dialog, single lines) is unchanged.
-- * product_menu_config: each chosen product's options are its in-menu config. menu_selection, price_cart
--   (quote_cart_v1, the order RPC, upselling) and get_storefront_menus_v1 read that config, so an option of a group not
--   shown in menus is refused there as "Invalid product option" (option_unknown), also via a direct API call, and a
--   required group not shown in menus is not required in the menu.
-- * save_option_group_v1 takes optional "menuProductIds" (the products of "productIds" whose assignment shows in menus;
--   absent = existing assignments unchanged, new ones shown). option_group_snapshot carries it, so the audit
--   option_group.updated records the change; product_bundle_snapshot leaves it out of a menu's slots like productIds.

alter table public.product_option_group_products
  add column show_in_menus boolean not null default true;
comment on column public.product_option_group_products.show_in_menus is
  'The group also shows with this product when the product is chosen inside a menu / combo (product_menu_config).';

-- ---------------------------------------------------------------------------------------------
-- A product's option config (202610222101), with p_in_menu only the groups whose assignment shows in menus.
-- ---------------------------------------------------------------------------------------------
create function public.product_option_config(p_tenant_id uuid, p_product_id uuid, p_in_menu boolean) returns jsonb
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

create or replace function public.product_option_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select public.product_option_config(p_tenant_id, p_product_id, false)
$$;
revoke all on function public.product_option_config(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A menu's config: unchanged from 202610222101 except that each offered product's options are its in-menu config.
-- ---------------------------------------------------------------------------------------------
create or replace function public.product_menu_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with menu as (
    select b.pricing_mode, coalesce(p.selling_price_gross_cents, p.price_cents) price, p.tax_rate,
      public.product_option_config(p_tenant_id, p_product_id) slots
    from public.product_bundles b join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id)
  select jsonb_build_object('pricingMode', m.pricing_mode, 'priceCents', m.price, 'taxRate', m.tax_rate, 'slots', m.slots,
    'products', coalesce((select jsonb_object_agg(cp.id, jsonb_build_object('priceCents', coalesce(cp.selling_price_gross_cents, cp.price_cents),
        'taxRate', cp.tax_rate, 'options', public.product_option_config(p_tenant_id, cp.id, true)))
      from public.products cp
      where cp.tenant_id = p_tenant_id
        and cp.id in (select (i ->> 'linkedProductId')::uuid from jsonb_array_elements(m.slots -> 'items') i)), '{}'::jsonb))
  from menu m
$$;
revoke all on function public.product_menu_config(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The audit state of a group (202610221201) with menuProductIds: the products whose assignment shows in menus.
-- ---------------------------------------------------------------------------------------------
create or replace function public.option_group_snapshot(p_group_id uuid) returns jsonb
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
      from public.product_option_group_products gp where gp.group_id = g.id), '[]'::jsonb),
    'menuProductIds', coalesce((select jsonb_agg(gp.product_id order by gp.product_id)
      from public.product_option_group_products gp where gp.group_id = g.id and gp.show_in_menus), '[]'::jsonb))
  from public.product_option_groups g where g.id = p_group_id
$$;
revoke all on function public.option_group_snapshot(uuid) from public, anon, authenticated;

-- The audit state of a menu (202610222301): its slots without productIds and menuProductIds (the menu itself).
create or replace function public.product_bundle_snapshot(p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'description', p.description, 'imageUrl', p.image_url,
    'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents), 'taxRate', p.tax_rate, 'categoryId', p.category_id,
    'isAvailable', p.is_available, 'pricingMode', b.pricing_mode,
    'slots', coalesce((select jsonb_agg((public.option_group_snapshot(g.id) - 'productIds' - 'menuProductIds') || jsonb_build_object('id', g.id)
        order by gp.sort_order, g.sort_order, g.name, g.id)
      from public.product_option_group_products gp
      join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot'
      where gp.tenant_id = p.tenant_id and gp.product_id = p.id), '[]'::jsonb))
  from public.products p join public.product_bundles b on b.tenant_id = p.tenant_id and b.product_id = p.id
  where p.id = p_product_id
$$;
revoke all on function public.product_bundle_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- save_option_group_v1: unchanged from 202610222301 except optional "menuProductIds" (only together with
-- "productIds", each one of them): the assignments that show in menus, every other assignment does not. Without it the
-- existing assignments keep their setting and new ones show in menus.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_option_group_v1(p_tenant_id uuid, p_group jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_description text; v_required boolean; v_min integer; v_max integer;
  v_free integer; v_category uuid; v_items jsonb; v_products uuid[]; v_item_products uuid[]; v_before jsonb; v_after jsonb;
  v_count integer; v_menu_products uuid[];
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_group is null or jsonb_typeof(p_group) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_group) k where k not in ('id','name','description','isRequired','minSelections',
       'maxSelections','freeSelectionCount','chargeAdditional','showImages','showDescriptions','isActive','sourceCategoryId','items','productIds',
       'menuProductIds'))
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
     or (p_group ? 'menuProductIds' and not p_group ? 'productIds')
     or coalesce(jsonb_typeof(p_group -> 'menuProductIds'), 'array') <> 'array'
     or exists (select 1 from jsonb_array_elements(coalesce(p_group -> 'menuProductIds', '[]'::jsonb)) x where jsonb_typeof(x) <> 'string')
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
    select array_agg(distinct x::uuid) into v_menu_products from jsonb_array_elements_text(p_group -> 'menuProductIds') x;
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
     or cardinality(coalesce(v_products, '{}')) > 500
     or not coalesce(v_menu_products, '{}') <@ coalesce(v_products, '{}') then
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
    perform 1 from public.product_option_groups where id = v_id and tenant_id = p_tenant_id and kind = 'options' for update;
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
    if p_group ? 'menuProductIds' then
      update public.product_option_group_products set show_in_menus = (product_id = any(coalesce(v_menu_products, '{}')))
      where tenant_id = p_tenant_id and group_id = v_id and show_in_menus is distinct from (product_id = any(coalesce(v_menu_products, '{}')));
    end if;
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
