-- Menus / combos, admin (docs/MENUES.md "Menü-Editor"): Sortiment → Menüs / Combos creates and edits a menu with its
-- slots through one audited RPC; the admin, API and AI clients use the same one.
-- * save_product_bundle_v1(tenant, menu, source): the menu product (name, description, image, category, menu price,
--   "Im Shop") and its slots (option groups of kind bundle_slot: name, description, required, min/max, active, products
--   or a whole category as source, per product surcharge, "bis zu", preselected, active, order) in one transaction.
--   Owners and admins of an active tenant; audited as bundle.created / bundle.updated. "Ausverkauft" stays the
--   product switch staff may flip (guard_staff_catalog_update), the RPC leaves it alone.
-- * The menu's tax rate is the rate of its main dish (the first product of its first active slot). It is nominal: the
--   VAT of an order splits the menu price by its components (202610222101, decision A4); the rate only names the
--   HelloCash article (decision M1: the menu is its own HelloCash article, the receipt lists the components with
--   their shares under a 0,00 € menu line; the receipts step builds those lines).
-- * Deleting a menu product deletes its slots with it (before, its slot groups stayed behind without a product).
-- * HelloCash: hellocash_article_job_context_v1 and hellocash_catalog_state_v1 add isMenu, so a menu article is created
--   without stock tracking and the matching screen marks menus.
-- * Until the shop's menu dialog (A4) exists no menu is "Im Shop": save_product_bundle_v1 and a trigger on products
--   refuse is_available for a menu ("menus not in shop yet"); existing menus are taken out of the shop.
-- * A category source never offers a menu; save_option_group_v1 leaves menu slots to save_product_bundle_v1.

-- ---------------------------------------------------------------------------------------------
-- The audit state of a menu: its product fields and its slots (as option_group_snapshot, with the slot id) in order.
-- ---------------------------------------------------------------------------------------------
create function public.product_bundle_snapshot(p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'description', p.description, 'imageUrl', p.image_url,
    'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents), 'taxRate', p.tax_rate, 'categoryId', p.category_id,
    'isAvailable', p.is_available, 'pricingMode', b.pricing_mode,
    'slots', coalesce((select jsonb_agg((public.option_group_snapshot(g.id) - 'productIds') || jsonb_build_object('id', g.id)
        order by gp.sort_order, g.sort_order, g.name, g.id)
      from public.product_option_group_products gp
      join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot'
      where gp.tenant_id = p.tenant_id and gp.product_id = p.id), '[]'::jsonb))
  from public.products p join public.product_bundles b on b.tenant_id = p.tenant_id and b.product_id = p.id
  where p.id = p_product_id
$$;
revoke all on function public.product_bundle_snapshot(uuid) from public, anon, authenticated;

-- A free slug for a new product of the tenant: the name in lower case ASCII ("Köfte Menü" → "koefte-menue"), with
-- "-2", "-3", … when it is taken.
create function public.free_product_slug(p_tenant_id uuid, p_name text) returns text
language plpgsql stable set search_path = public, pg_temp as $$
declare v_base text; v_slug text; n integer := 1; begin
  v_base := lower(btrim(p_name));
  v_base := replace(replace(replace(replace(v_base, 'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss');
  v_base := regexp_replace(normalize(v_base, NFD), '[̀-ͯ]', '', 'g');
  v_base := left(btrim(regexp_replace(v_base, '[^a-z0-9]+', '-', 'g'), '-'), 60);
  if v_base = '' then v_base := 'menue'; end if;
  v_slug := v_base;
  while exists (select 1 from public.products where tenant_id = p_tenant_id and slug = v_slug) loop
    n := n + 1; v_slug := v_base || '-' || n;
  end loop;
  return v_slug;
end $$;
revoke all on function public.free_product_slug(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Save one menu with its slots (menu editor, API, AI).
-- p_menu: {"id" (the menu product, null = new), "name", "description", "imageUrl" (https://… or /…, null = none),
-- "priceCents" (the menu price, gross), "categoryId" (null = none), "isAvailable" ("Im Shop", false until A4), "slots": [{"id" (null =
-- new), "name", "description", "isRequired", "minSelections", "maxSelections" (null = no limit), "isActive",
-- "sourceCategoryId" (null = the products listed), "items": [{"productId", "priceOverrideCents" (the surcharge in the
-- menu, null = included in the menu price), "maxQuantity", "defaultSelected", "isActive"}, ...] in display order}, ...]
-- in display order}.
-- Slots follow the rules of save_option_group_v1 (docs/OPTION_RULES.md); their products are real products of the tenant
-- that are not menus themselves. With a source category a slot offers every product of that category (kept in sync)
-- and its items carry their settings. Slots of the menu missing from the list are removed. A slot always charges its
-- surcharges, has nothing "inklusive" on top of the menu price and shows its products' images.
-- Returns {"savedId", "menu": the audit state}.
-- ---------------------------------------------------------------------------------------------
create function public.save_product_bundle_v1(p_tenant_id uuid, p_menu jsonb, p_source text default 'api') returns jsonb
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
  if (p_menu ->> 'isAvailable')::boolean then
    raise exception 'menus not in shop yet' using errcode = '22023';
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

-- ---------------------------------------------------------------------------------------------
-- Deleting a menu product (Sortiment → Produkte) deletes its slots too; a slot linked to another product stays.
-- ---------------------------------------------------------------------------------------------
create function public.delete_bundle_slots_with_product() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.product_option_groups g using public.product_option_group_products gp
  where gp.group_id = g.id and gp.tenant_id = old.tenant_id and gp.product_id = old.id and g.kind = 'bundle_slot'
    and not exists (select 1 from public.product_option_group_products o where o.group_id = g.id and o.product_id <> old.id);
  return old;
end $$;
revoke all on function public.delete_bundle_slots_with_product() from public, anon, authenticated;
create trigger products_bundle_slots_cleanup before delete on public.products
  for each row execute function public.delete_bundle_slots_with_product();

-- ---------------------------------------------------------------------------------------------
-- HelloCash (docs/HELLOCASH.md "Menüs"): unchanged from 202610201801 except that the product carries isMenu. A menu
-- is its own article (decision M1); it is created without stock tracking (the stock is the components') and the
-- matching screen marks it.
-- ---------------------------------------------------------------------------------------------
create or replace function public.hellocash_article_job_context_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'product', (select jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id, 'sku', p.sku, 'ean', p.ean, 'unit', p.unit,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id))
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

create or replace function public.hellocash_catalog_state_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku, 'ean', p.ean,
      'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents), 'taxRate', p.tax_rate, 'categoryId', p.category_id,
      'isAvailable', p.is_available,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id))
      order by p.sort_order, p.name) from public.products p where p.tenant_id = p_tenant_id), '[]'::jsonb),
  'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'isActive', c.is_active) order by c.sort_order, c.name)
    from public.categories c where c.tenant_id = p_tenant_id), '[]'::jsonb),
  'productMappings', coalesce((select jsonb_agg(jsonb_build_object('productId', m.product_id, 'externalId', m.external_id,
      'externalCode', m.external_code, 'syncStatus', m.sync_status, 'lastSyncedAt', m.last_synced_at, 'lastError', m.last_error,
      'baseline', m.metadata -> 'baseline', 'deviation', m.metadata -> 'deviation', 'checkedAt', m.metadata ->> 'checkedAt'))
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'), '[]'::jsonb),
  'categoryMappings', coalesce((select jsonb_agg(jsonb_build_object('categoryId', m.category_id, 'externalId', m.external_id, 'externalName', m.external_name))
    from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'), '[]'::jsonb),
  'remote', coalesce((select jsonb_agg(jsonb_build_object('type', r.item_type, 'id', r.external_id, 'data', r.data) order by r.item_type, r.external_id)
    from public.integration_remote_items r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'), '[]'::jsonb),
  'importedAt', (select max(r.imported_at) from public.integration_remote_items r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'),
  'bulkJobs', coalesce((select jsonb_agg(jsonb_build_object('subjectId', j.subject_id, 'kind', j.kind, 'status', j.status, 'error', j.last_error) order by j.updated_at)
    from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = 'hellocash'
      and j.kind in ('article.create','article.link','category.create') and j.status in ('pending','running','held','failed')), '[]'::jsonb));
$$;
revoke all on function public.hellocash_catalog_state_v1(uuid) from public, anon, authenticated;
grant execute on function public.hellocash_catalog_state_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Menus are not options: a category source offers the category's products except menus (a menu that joins the
-- category, or becomes a menu while in it, leaves the slots and option groups that category feeds). Unchanged from
-- 202610221201 otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.sync_option_group_source(p_group_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare g public.product_option_groups%rowtype; begin
  select * into g from public.product_option_groups where id = p_group_id;
  if not found or g.source_category_id is null then return; end if;
  delete from public.product_option_group_items i using public.products p
  where i.group_id = g.id and i.tenant_id = g.tenant_id and p.id = i.linked_product_id and p.tenant_id = i.tenant_id
    and (p.category_id is distinct from g.source_category_id
      or exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id));
  insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, linked_product_id, sort_order)
  select g.tenant_id, g.id, p.name, 0, p.id,
    coalesce((select max(i.sort_order) from public.product_option_group_items i where i.group_id = g.id), -1)
      + row_number() over (order by p.sort_order, p.name, p.id)
  from public.products p
  where p.tenant_id = g.tenant_id and p.category_id = g.source_category_id
    and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)
    and not exists (select 1 from public.product_option_group_items i where i.group_id = g.id and i.linked_product_id = p.id);
end $$;
revoke all on function public.sync_option_group_source(uuid) from public, anon, authenticated;

create function public.sync_option_sources_on_bundle() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_group uuid; begin
  for v_group in select g.id from public.product_option_groups g join public.products p on p.tenant_id = g.tenant_id
      and p.category_id = g.source_category_id where p.tenant_id = new.tenant_id and p.id = new.product_id loop
    perform public.sync_option_group_source(v_group);
  end loop;
  return null;
end $$;
revoke all on function public.sync_option_sources_on_bundle() from public, anon, authenticated;
create trigger product_bundles_option_source_sync after insert on public.product_bundles
  for each row execute function public.sync_option_sources_on_bundle();

select public.sync_option_group_source(g.id) from public.product_option_groups g where g.source_category_id is not null;

-- ---------------------------------------------------------------------------------------------
-- Menus stay out of the shop until the shop's menu dialog (A4) can send the components' options: no menu is listed
-- ("Im Shop", is_available), whoever writes it (save_product_bundle_v1 refuses it too, with the same message).
-- "Ausverkauft" stays switchable. A4 drops this trigger and its function.
-- ---------------------------------------------------------------------------------------------
create function public.guard_menu_not_in_shop() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.is_available and exists (select 1 from public.product_bundles b where b.tenant_id = new.tenant_id and b.product_id = new.id) then
    raise exception 'menus not in shop yet' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.guard_menu_not_in_shop() from public, anon, authenticated;
create trigger products_menu_not_in_shop before insert or update of is_available on public.products
  for each row execute function public.guard_menu_not_in_shop();

update public.products p set is_available = false, updated_at = now()
where p.is_available and exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id);

-- ---------------------------------------------------------------------------------------------
-- save_option_group_v1 edits option groups only: a menu slot (kind bundle_slot) is "option group not found" there,
-- so its rules and its bundle.updated audit stay with save_product_bundle_v1. Unchanged from 202610221201 otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_option_group_v1(p_tenant_id uuid, p_group jsonb, p_source text default 'api') returns jsonb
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
