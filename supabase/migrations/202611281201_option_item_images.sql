-- Option item images (docs/OPTION_RULES.md, "Bilder der Optionen"): every option (an ingredient or a sauce such as
-- "Sumak-Zwiebel" or "Knoblauchsoße") is a product (product_option_group_items.linked_product_id), so its image is the
-- photo of that product (docs/PRODUKTFOTOS.md: products.image_media_id with the drawn crops, set with
-- set_product_image_v1). No new column and no new write path: the admin uploads and removes the image of an option under
-- Sortiment → Extras & Optionen through the existing media library and set_product_image_v1 (owners and admins of an
-- active restaurant, audited as product.image_set / product.image_removed).
--
-- What changes: a product's option config (202611032001, otherwise unchanged) carries "imagePath" for each option, the
-- square crop (1:1) of its linked product's photo (image_square_path, an object of the public bucket product-images), or
-- null without a photo. Options are usually products that are not in the shop on their own ("Nur als Option"), which
-- guests cannot read from products, so the shop, the Theke and the kitchen counter take the option's image from the
-- config they already load with get_product_options_v1 (and the menu config that embeds it). Pricing and checks
-- (option_selection, price_cart, the order RPC) ignore the key.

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
      case when lp.image_media_id is not null then lp.image_square_path end product_square_image,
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
        'linkedProductId', i.linked_product_id, 'imagePath', i.product_square_image,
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
