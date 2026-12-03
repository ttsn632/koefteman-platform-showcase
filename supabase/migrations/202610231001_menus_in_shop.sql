-- Menus may be "Im Shop" (docs/MENUES.md): the shop's menu dialog (202610222341_storefront_menus.sql, PR A4) sends the
-- options of the chosen products, so the block of the menu editor (202610222301_product_bundle_admin.sql) is lifted:
-- * save_product_bundle_v1: unchanged from 202610222301 except that "isAvailable": true is no longer refused.
-- * The trigger products_menu_not_in_shop and its function guard_menu_not_in_shop are dropped, so "Im Shop" of a menu
--   is switched like that of any product. Menus stay out of the shop until someone switches them on.
-- * get_food_info_v1: unchanged from 202610151431 except that menus (product_bundles) are not listed among the products,
--   so a listed menu is never missing allergen data (it needs no declaration of its own); its slot options and the
--   chosen products count as before.

create or replace function public.save_product_bundle_v1(p_tenant_id uuid, p_menu jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_description text; v_image text; v_price integer; v_category uuid;
  v_before jsonb; v_after jsonb; v_slot jsonb; v_pos integer; v_slot_id uuid; v_slot_ids uuid[] := '{}'; v_slot_name text;
  v_required boolean; v_min integer; v_max integer; v_source uuid; v_items uuid[]; v_count integer; v_rate numeric; v_gone uuid;
  v_parsed uuid[];
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_menu is null or jsonb_typeof(p_menu) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_menu) k where k not in ('id','name','description','imageUrl','priceCents','categoryId','isAvailable','slots'))
     or not (p_menu ?& array['name','priceCents','categoryId','isAvailable','slots'])
     or coalesce(jsonb_typeof(p_menu -> 'id'), 'null') not in ('null','string')
     or jsonb_typeof(p_menu -> 'name') <> 'string'
     or coalesce(jsonb_typeof(p_menu -> 'description'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_menu -> 'imageUrl'), 'null') not in ('null','string')
     or jsonb_typeof(p_menu -> 'priceCents') <> 'number' or (p_menu ->> 'priceCents') !~ '^\d{1,6}$'
     or jsonb_typeof(p_menu -> 'categoryId') not in ('null','string')
     or jsonb_typeof(p_menu -> 'isAvailable') <> 'boolean'
     or jsonb_typeof(p_menu -> 'slots') <> 'array'
     or exists (select 1 from jsonb_array_elements(p_menu -> 'slots') s
       where jsonb_typeof(s) <> 'object'
         or exists (select 1 from jsonb_object_keys(s) k where k not in ('id','name','description','isRequired','minSelections','maxSelections',
           'isActive','sourceCategoryId','items'))
         or not (s ?& array['name','isRequired','minSelections','maxSelections','isActive','sourceCategoryId','items'])
         or coalesce(jsonb_typeof(s -> 'id'), 'null') not in ('null','string')
         or jsonb_typeof(s -> 'name') <> 'string'
         or coalesce(jsonb_typeof(s -> 'description'), 'null') not in ('null','string')
         or jsonb_typeof(s -> 'isRequired') <> 'boolean' or jsonb_typeof(s -> 'isActive') <> 'boolean'
         or jsonb_typeof(s -> 'minSelections') <> 'number' or (s ->> 'minSelections') !~ '^\d{1,2}$'
         or jsonb_typeof(s -> 'maxSelections') not in ('null','number')
         or (jsonb_typeof(s -> 'maxSelections') = 'number' and (s ->> 'maxSelections') !~ '^\d{1,2}$')
         or jsonb_typeof(s -> 'sourceCategoryId') not in ('null','string')
         or jsonb_typeof(s -> 'items') <> 'array'
         or exists (select 1 from jsonb_array_elements(s -> 'items') x
           where jsonb_typeof(x) <> 'object'
             or exists (select 1 from jsonb_object_keys(x) k where k not in ('productId','priceOverrideCents','maxQuantity','defaultSelected','isActive'))
             or not (x ?& array['productId','priceOverrideCents','maxQuantity','defaultSelected','isActive'])
             or jsonb_typeof(x -> 'productId') <> 'string'
             or jsonb_typeof(x -> 'priceOverrideCents') not in ('null','number')
             or (jsonb_typeof(x -> 'priceOverrideCents') = 'number' and (x ->> 'priceOverrideCents') !~ '^\d{1,6}$')
             or jsonb_typeof(x -> 'maxQuantity') <> 'number' or (x ->> 'maxQuantity') !~ '^\d{1,2}$'
             or jsonb_typeof(x -> 'defaultSelected') <> 'boolean' or jsonb_typeof(x -> 'isActive') <> 'boolean')) then
    raise exception 'invalid menu' using errcode = '22023';
  end if;
  begin
    v_id := (p_menu ->> 'id')::uuid;
    v_category := (p_menu ->> 'categoryId')::uuid;
    select coalesce(array_agg((s ->> 'id')::uuid) filter (where s ->> 'id' is not null), '{}'), array_agg((s ->> 'sourceCategoryId')::uuid)
    into v_slot_ids, v_parsed from jsonb_array_elements(p_menu -> 'slots') s;
    select array_agg((x ->> 'productId')::uuid) into v_parsed
    from jsonb_array_elements(p_menu -> 'slots') s, jsonb_array_elements(s -> 'items') x;
  exception when invalid_text_representation then
    raise exception 'invalid menu' using errcode = '22023';
  end;
  v_name := btrim(p_menu ->> 'name');
  v_description := nullif(btrim(coalesce(p_menu ->> 'description', '')), '');
  v_image := nullif(btrim(coalesce(p_menu ->> 'imageUrl', '')), '');
  v_price := (p_menu ->> 'priceCents')::integer;
  if length(v_name) not between 1 and 80 or length(coalesce(v_description, '')) > 500
     or (v_image is not null and (length(v_image) > 2000 or v_image !~ '^(https?://|/)\S+$'))
     or v_price > 100000 or jsonb_array_length(p_menu -> 'slots') not between 1 and 10
     or cardinality(v_slot_ids) <> (select count(distinct x) from unnest(v_slot_ids) x)
     or (v_id is null and cardinality(v_slot_ids) > 0) then
    raise exception 'invalid menu' using errcode = '22023';
  end if;
  if v_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_category) then
    raise exception 'unknown category' using errcode = '22023';
  end if;

  if v_id is not null then
    perform 1 from public.products p where p.id = v_id and p.tenant_id = p_tenant_id
      and exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id) for update of p;
    if not found then raise exception 'menu not found' using errcode = 'P0002'; end if;
    if exists (select 1 from unnest(v_slot_ids) x where not exists (select 1 from public.product_option_group_products gp
        join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot'
        where gp.tenant_id = p_tenant_id and gp.product_id = v_id and gp.group_id = x)) then
      raise exception 'slot not found' using errcode = 'P0002';
    end if;
    v_before := public.product_bundle_snapshot(v_id);
    update public.products set name = v_name, description = v_description, image_url = v_image, image_alt = v_name, category_id = v_category,
      price_cents = v_price, selling_price_gross_cents = v_price, is_available = (p_menu ->> 'isAvailable')::boolean, updated_at = now()
    where id = v_id;
  else
    insert into public.products(tenant_id, category_id, name, slug, description, price_cents, selling_price_gross_cents, tax_rate,
      image_url, image_alt, is_available, sort_order)
    values (p_tenant_id, v_category, v_name, public.free_product_slug(p_tenant_id, v_name), v_description, v_price, v_price, 7,
      v_image, v_name, (p_menu ->> 'isAvailable')::boolean,
      coalesce((select max(sort_order) + 1 from public.products where tenant_id = p_tenant_id and category_id is not distinct from v_category), 0))
    returning id into v_id;
    insert into public.product_bundles(tenant_id, product_id) values (p_tenant_id, v_id);
  end if;

  -- Slots: the listed ones in their order; the others of this menu go (a slot linked to another product too is only
  -- unlinked from this menu).
  for v_gone in select gp.group_id from public.product_option_group_products gp
      join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot'
      where gp.tenant_id = p_tenant_id and gp.product_id = v_id and gp.group_id <> all(v_slot_ids) loop
    delete from public.product_option_group_products where tenant_id = p_tenant_id and product_id = v_id and group_id = v_gone;
    delete from public.product_option_groups g where g.id = v_gone
      and not exists (select 1 from public.product_option_group_products gp where gp.group_id = v_gone);
  end loop;

  for v_slot, v_pos in select s, n from jsonb_array_elements(p_menu -> 'slots') with ordinality e(s, n) loop
    v_slot_id := (v_slot ->> 'id')::uuid;
    v_slot_name := btrim(v_slot ->> 'name');
    v_required := (v_slot ->> 'isRequired')::boolean;
    v_min := (v_slot ->> 'minSelections')::integer;
    v_max := (v_slot ->> 'maxSelections')::integer;
    v_source := (v_slot ->> 'sourceCategoryId')::uuid;
    if v_required then v_min := greatest(1, v_min); end if;
    select coalesce(array_agg((x ->> 'productId')::uuid order by n), '{}') into v_items
    from jsonb_array_elements(v_slot -> 'items') with ordinality e(x, n);
    if length(v_slot_name) not between 1 and 80 or length(coalesce(btrim(v_slot ->> 'description'), '')) > 300
       or v_min > 20 or (v_max is not null and (v_max not between 1 and 20 or v_max < v_min))
       or cardinality(v_items) > 200 or cardinality(v_items) <> (select count(distinct x) from unnest(v_items) x)
       or exists (select 1 from jsonb_array_elements(v_slot -> 'items') x where (x ->> 'maxQuantity')::integer not between 1 and 20
         or (v_max is not null and (x ->> 'maxQuantity')::integer > v_max) or (x ->> 'priceOverrideCents')::integer > 100000)
       or (v_max is not null and (select count(*) from jsonb_array_elements(v_slot -> 'items') x
         where (x ->> 'defaultSelected')::boolean and (x ->> 'isActive')::boolean) > v_max) then
      raise exception 'invalid menu' using errcode = '22023';
    end if;
    if v_source is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_source) then
      raise exception 'unknown category' using errcode = '22023';
    end if;
    if (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_items)) <> cardinality(v_items) then
      raise exception 'unknown product' using errcode = '22023';
    end if;
    if exists (select 1 from public.product_bundles where tenant_id = p_tenant_id and product_id = any(v_items)) then
      raise exception 'menu in menu' using errcode = '22023';
    end if;
    if v_source is not null and exists (select 1 from public.products where tenant_id = p_tenant_id and id = any(v_items)
         and category_id is distinct from v_source) then
      raise exception 'product not in source category' using errcode = '22023';
    end if;

    if v_slot_id is null then
      insert into public.product_option_groups(tenant_id, name, description, kind, is_required, min_selections, max_selections,
        free_selection_count, charge_additional_from_product, show_images, show_descriptions, is_active, source_category_id, sort_order)
      values (p_tenant_id, v_slot_name, nullif(btrim(coalesce(v_slot ->> 'description', '')), ''), 'bundle_slot', v_required, v_min, v_max,
        0, true, true, false, (v_slot ->> 'isActive')::boolean, v_source,
        coalesce((select max(sort_order) + 1 from public.product_option_groups where tenant_id = p_tenant_id), 0))
      returning id into v_slot_id;
      insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order) values (p_tenant_id, v_id, v_slot_id, v_pos - 1);
    else
      update public.product_option_groups set name = v_slot_name, description = nullif(btrim(coalesce(v_slot ->> 'description', '')), ''),
        is_required = v_required, min_selections = v_min, max_selections = v_max, free_selection_count = 0, charge_additional_from_product = true,
        is_active = (v_slot ->> 'isActive')::boolean, source_category_id = v_source, updated_at = now()
      where id = v_slot_id;
      update public.product_option_group_products set sort_order = v_pos - 1
      where tenant_id = p_tenant_id and product_id = v_id and group_id = v_slot_id and sort_order is distinct from v_pos - 1;
    end if;

    -- The slot's products, as save_option_group_v1: with a source category the trigger on source_category_id has
    -- synced the category; a list keeps only the products listed. Settings and order follow the list.
    if v_source is null then
      delete from public.product_option_group_items
      where group_id = v_slot_id and linked_product_id is not null and linked_product_id <> all(v_items);
    end if;
    insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, linked_product_id)
    select p_tenant_id, v_slot_id, p.name, 0, p.id from public.products p
    where p.tenant_id = p_tenant_id and p.id = any(v_items)
      and not exists (select 1 from public.product_option_group_items i where i.group_id = v_slot_id and i.linked_product_id = p.id);
    update public.product_option_group_items i set price_override_cents = (x ->> 'priceOverrideCents')::integer,
      max_quantity = (x ->> 'maxQuantity')::integer, default_selected = (x ->> 'defaultSelected')::boolean, is_active = (x ->> 'isActive')::boolean
    from jsonb_array_elements(v_slot -> 'items') x
    where i.group_id = v_slot_id and i.linked_product_id = (x ->> 'productId')::uuid;
    update public.product_option_group_items i set name = p.name from public.products p
    where i.group_id = v_slot_id and p.id = i.linked_product_id and p.tenant_id = i.tenant_id and i.name is distinct from p.name;
    update public.product_option_group_items i set sort_order = o.pos - 1
    from (select i2.id, row_number() over (order by coalesce(array_position(v_items, i2.linked_product_id), 1000000),
        i2.linked_product_id is null, i2.sort_order, i2.name, i2.id) pos
      from public.product_option_group_items i2 where i2.group_id = v_slot_id) o
    where i.id = o.id and i.sort_order is distinct from o.pos - 1;

    -- What the slot can offer: active products that are not menus (sold out counts, it is temporary).
    select coalesce(sum(i.max_quantity), 0) into v_count from public.product_option_group_items i
    join public.products p on p.id = i.linked_product_id and p.tenant_id = i.tenant_id
    where i.group_id = v_slot_id and i.is_active
      and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id);
    if v_count = 0 then raise exception 'slot has no products' using errcode = '22023'; end if;
    if v_min > v_count then raise exception 'slot minimum not reachable' using errcode = '22023'; end if;
  end loop;
  if not exists (select 1 from jsonb_array_elements(p_menu -> 'slots') s where (s ->> 'isActive')::boolean) then
    raise exception 'menu has no active slot' using errcode = '22023';
  end if;

  -- The nominal rate: the main dish's (the first product of the first active slot); the net price follows it.
  select p.tax_rate into v_rate
  from public.product_option_group_products gp
  join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot' and g.is_active
  join public.product_option_group_items i on i.group_id = g.id and i.is_active
  join public.products p on p.id = i.linked_product_id and p.tenant_id = i.tenant_id
  where gp.tenant_id = p_tenant_id and gp.product_id = v_id
    and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)
  order by gp.sort_order, g.sort_order, g.id, i.sort_order, i.id limit 1;
  update public.products p set tax_rate = coalesce(v_rate, p.tax_rate),
    selling_price_net_cents = round(v_price / (1 + coalesce(v_rate, p.tax_rate) / 100))::integer
  where p.id = v_id and (p.tax_rate is distinct from coalesce(v_rate, p.tax_rate)
    or p.selling_price_net_cents is distinct from round(v_price / (1 + coalesce(v_rate, p.tax_rate) / 100))::integer);

  v_after := public.product_bundle_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'bundle.created' else 'bundle.updated' end, v_id::text, v_before, v_after);
  end if;
  return jsonb_build_object('savedId', v_id, 'menu', v_after);
end $$;
revoke all on function public.save_product_bundle_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_product_bundle_v1(uuid, jsonb, text) to authenticated;

drop trigger products_menu_not_in_shop on public.products;
drop function public.guard_menu_not_in_shop();

create or replace function public.get_food_info_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.tenant_member_role(p_tenant_id) is null then
    raise exception 'not allowed for this tenant' using errcode = '42501';
  end if;
  return (
    with product_rows as (
      select p.id, p.name, p.is_available, p.sort_order, public.food_declaration_json(d.id) as declaration
      from public.products p left join public.food_declarations d on d.product_id = p.id
      where p.tenant_id = p_tenant_id
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)),
    item_rows as (
      select i.id, i.group_id, g.name as group_name, coalesce(lp.name, i.name) as name, i.is_active and g.is_active as is_active,
        i.linked_product_id, g.sort_order as group_sort, i.sort_order,
        public.food_declaration_json(public.food_option_item_declaration_id(i.id)) as declaration
      from public.product_option_group_items i
      join public.product_option_groups g on g.id = i.group_id
      left join public.products lp on lp.id = i.linked_product_id
      where i.tenant_id = p_tenant_id)
    select jsonb_build_object(
      'allergens', public.food_allergen_legend(),
      'additives', public.food_tenant_additives_json(p_tenant_id),
      'products', (select coalesce(jsonb_agg(jsonb_build_object('productId', id, 'name', name, 'isAvailable', is_available,
        'declaration', declaration) order by sort_order, name), '[]'::jsonb) from product_rows),
      'optionItems', (select coalesce(jsonb_agg(jsonb_build_object('itemId', id, 'groupId', group_id, 'groupName', group_name,
        'name', name, 'isActive', is_active, 'linkedProductId', linked_product_id, 'declaration', declaration)
        order by group_sort, group_name, sort_order, name), '[]'::jsonb) from item_rows),
      'missing', jsonb_build_object(
        'products', (select count(*) from product_rows where is_available and declaration is null),
        'optionItems', (select count(*) from item_rows where is_active and declaration is null)),
      'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}')));
end $$;
revoke all on function public.get_food_info_v1(uuid) from public, anon;
grant execute on function public.get_food_info_v1(uuid) to authenticated;
