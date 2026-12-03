-- Menu banner generator (docs/MENU_BANNER.md, "Banner aus Produktfotos"): the admin composes a coupon banner from the
-- restaurant's own product photos (product-images, 202610311301) and draws it in the browser; the files and the RPC stay
-- those of 202610231701. New is the optional key "composition" of product_bundles.banner, so the editor can open the
-- banner again and the shop can hide it after its last day:
--
--   {"template": "red" (the one coupon layout), "color": "#rrggbb" (its palette), "title": 1-22 characters,
--    "badge": 0-18 characters, "showSaving": boolean, "validUntil": "YYYY-MM-DD" | null, "photos": [1-4 product ids],
--    "priceCents": cents >= 0, "singleCents": cents >= 0 | null}
--
-- priceCents is the price drawn into the banner and singleCents the "statt" sum drawn next to it (null when the banner
-- shows no saving), both the shop's offer when the banner was published.
-- * menu_banner_composition_valid(composition): the shape above; the palette is the same as BANNER_COLORS in
--   apps/admin/src/menuBannerCompose.ts.
-- * menu_banner_valid allows "composition" next to the existing keys (a banner with it never has "background"). Every
--   banner stored so far stays valid. The functions keep their signatures, grants and the check constraint
--   product_bundles_banner_check.
-- * set_menu_banner_v1 refuses a composition whose photos are not products of the restaurant with a photo
--   (products.image_media_id): only own product photos, no foreign or stock images (22023). The audit
--   bundle.banner_set carries the banner with its composition, so composition.template is recorded.
-- * get_storefront_menus_v1 returns "banner": null once validUntil has passed in the restaurant's time zone
--   (tenants.timezone, default Europe/Berlin), and while the menu's offer (menu_offer) differs from the prices drawn
--   into a composed banner (priceCents, and singleCents when one was drawn): the menu stays, only its banner disappears,
--   so a customer never sees a price other than the one charged. Uploaded banners carry no price and are unaffected.
-- * get_menu_offers_v1(tenant, source): for owners and admins, the shop's offer (menu_offer of product_menu_config, the
--   same computation as get_storefront_menus_v1) of every menu of the restaurant, also of a menu that is not in the shop
--   or sold out, so a banner always prints the price the customer will pay. "offer" is null when the menu cannot be put
--   together right now.

create or replace function public.menu_banner_composition_valid(p_composition jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_composition) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_composition) k)
      = array['badge', 'color', 'photos', 'priceCents', 'showSaving', 'singleCents', 'template', 'title', 'validUntil']
    and jsonb_typeof(p_composition -> 'template') = 'string' and jsonb_typeof(p_composition -> 'color') = 'string'
    and p_composition ->> 'template' = 'red'
    and p_composition ->> 'color' in ('#d92423', '#443284', '#121212', '#1e6b46')
    and jsonb_typeof(p_composition -> 'title') = 'string'
    and char_length(p_composition ->> 'title') between 1 and 22 and btrim(p_composition ->> 'title') <> ''
    and jsonb_typeof(p_composition -> 'badge') = 'string' and char_length(p_composition ->> 'badge') <= 18
    and jsonb_typeof(p_composition -> 'showSaving') = 'boolean'
    and (jsonb_typeof(p_composition -> 'validUntil') = 'null'
      or (jsonb_typeof(p_composition -> 'validUntil') = 'string' and p_composition ->> 'validUntil' ~ '^\d{4}-\d{2}-\d{2}$'
        and pg_input_is_valid(p_composition ->> 'validUntil', 'date')))
    and jsonb_typeof(p_composition -> 'priceCents') = 'number' and p_composition ->> 'priceCents' ~ '^\d{1,9}$'
    and (jsonb_typeof(p_composition -> 'singleCents') = 'null'
      or (jsonb_typeof(p_composition -> 'singleCents') = 'number' and p_composition ->> 'singleCents' ~ '^\d{1,9}$'))
    and jsonb_typeof(p_composition -> 'photos') = 'array'
    and jsonb_array_length(p_composition -> 'photos') between 1 and 4
    and (select bool_and(jsonb_typeof(e) = 'string' and e #>> '{}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
           and count(distinct e) = count(*)
         from jsonb_array_elements(p_composition -> 'photos') e), false);
$$;
revoke all on function public.menu_banner_composition_valid(jsonb) from public, anon, authenticated;
grant execute on function public.menu_banner_composition_valid(jsonb) to service_role;

create or replace function public.menu_banner_valid(p_tenant_id uuid, p_banner jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_banner) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_banner) k)
      in (array['card', 'carousel', 'crops', 'source'], array['background', 'card', 'carousel', 'crops', 'source'],
          array['card', 'carousel', 'composition', 'crops', 'source'])
    and (not p_banner ? 'background' or (jsonb_typeof(p_banner -> 'background') = 'string'
      and p_banner ->> 'background' ~ '^(blur|#[0-9a-f]{6})$'))
    and (not p_banner ? 'composition' or public.menu_banner_composition_valid(p_banner -> 'composition'))
    and public.menu_banner_object_tenant('menu-banners', p_banner ->> 'source') = p_tenant_id
    and p_banner ->> 'source' !~ '-(carousel|card)\.[a-z]+$'
    and public.menu_banner_object_tenant('menu-banners', p_banner ->> 'carousel') = p_tenant_id
    and p_banner ->> 'carousel' ~ '-carousel\.[a-z]+$'
    and public.menu_banner_object_tenant('menu-banners', p_banner ->> 'card') = p_tenant_id
    and p_banner ->> 'card' ~ '-card\.[a-z]+$'
    and jsonb_typeof(p_banner -> 'crops') = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_banner -> 'crops') k) = array['card', 'carousel']
    and public.menu_banner_crop_valid(p_banner -> 'crops' -> 'carousel')
    and public.menu_banner_crop_valid(p_banner -> 'crops' -> 'card'), false);
$$;

-- ---------------------------------------------------------------------------------------------
-- set_menu_banner_v1 (202610231701) with the photo check of a composition. Everything else unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.set_menu_banner_v1(p_tenant_id uuid, p_product_id uuid, p_banner jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_banner jsonb := case when jsonb_typeof(p_banner) = 'null' then null else p_banner end;
  v_prev jsonb; v_updated timestamptz; v_name text; v_meta jsonb; v_replaced jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select b.banner, b.banner_updated_at into v_prev, v_updated from public.product_bundles b
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id for update;
  if not found then raise exception 'menu not found' using errcode = 'P0002'; end if;
  if v_banner is not null then
    if not public.menu_banner_valid(p_tenant_id, v_banner) then
      raise exception 'invalid banner' using errcode = '22023';
    end if;
    -- Only own product photos: every photo of a composition is a product of the restaurant that has a photo.
    if v_banner ? 'composition' and exists (
      select 1 from jsonb_array_elements_text(v_banner -> 'composition' -> 'photos') ph(id)
      where not exists (select 1 from public.products p
        where p.tenant_id = p_tenant_id and p.id = ph.id::uuid and p.image_media_id is not null)) then
      raise exception 'A banner composition may only use photos of the restaurant''s own products' using errcode = '22023';
    end if;
    foreach v_name in array array[v_banner ->> 'source', v_banner ->> 'carousel', v_banner ->> 'card'] loop
      select o.metadata into v_meta from storage.objects o where o.bucket_id = 'menu-banners' and o.name = v_name;
      if not found then raise exception 'Upload the banner file % to Storage first', v_name using errcode = '22023'; end if;
      if coalesce(v_meta ->> 'mimetype', '') not in ('image/jpeg', 'image/png', 'image/webp')
         or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 5242880 then
        raise exception 'The banner files must be JPEG, PNG or WebP of at most 5 MB' using errcode = '22023';
      end if;
    end loop;
  end if;
  if v_prev is not distinct from v_banner then
    return jsonb_build_object('productId', p_product_id, 'banner', v_prev, 'updatedAt', v_updated, 'replaced', '[]'::jsonb);
  end if;
  update public.product_bundles set banner = v_banner, banner_updated_at = now()
    where tenant_id = p_tenant_id and product_id = p_product_id returning banner_updated_at into v_updated;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_banner is null then 'bundle.banner_removed' else 'bundle.banner_set' end, p_product_id::text,
    case when v_prev is not null then jsonb_build_object('banner', v_prev) end,
    case when v_banner is not null then jsonb_build_object('banner', v_banner) end);
  select coalesce(jsonb_agg(f), '[]'::jsonb) into v_replaced
  from (select distinct f from unnest(array[v_prev ->> 'source', v_prev ->> 'carousel', v_prev ->> 'card']) f
    where f is not null and not public.menu_banner_in_use(f) order by f) x;
  return jsonb_build_object('productId', p_product_id, 'banner', v_banner, 'updatedAt', v_updated, 'replaced', v_replaced);
end $$;
revoke all on function public.set_menu_banner_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_menu_banner_v1(uuid, uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's menus (202610231701) without a banner past its validUntil or with a price other than the offer. Everything
-- else unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_storefront_menus_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('productId', m.id, 'config', m.config, 'offer', m.offer,
      'leads', coalesce((select jsonb_agg(jsonb_build_object('itemId', i ->> 'id', 'productId', i ->> 'linkedProductId',
          'offer', public.menu_offer(m.config, i ->> 'id')) order by n)
        from jsonb_array_elements(m.config -> 'slots' -> 'items') with ordinality x(i, n)
        where i ->> 'groupId' = m.config -> 'slots' -> 'groups' -> 0 ->> 'id'), '[]'::jsonb),
      'banner', case when m.banner is not null
          and (not m.banner ? 'composition'
            or ((m.banner -> 'composition' ->> 'validUntil' is null or (m.banner -> 'composition' ->> 'validUntil')::date >= m.today)
              and m.offer -> 'priceCents' = m.banner -> 'composition' -> 'priceCents'
              and (jsonb_typeof(m.banner -> 'composition' -> 'singleCents') = 'null'
                or m.offer -> 'singleCents' = m.banner -> 'composition' -> 'singleCents')))
        then jsonb_build_object('carousel', m.banner ->> 'carousel', 'card', m.banner ->> 'card') end)
    order by m.sort_order, m.name, m.id), '[]'::jsonb)
  from (
    select c.*, public.menu_offer(c.config) offer
    from (
      select p.id, p.sort_order, p.name, b.banner, public.product_menu_config(b.tenant_id, b.product_id) config,
        (now() at time zone coalesce(nullif(t.timezone, ''), 'Europe/Berlin'))::date today
      from public.product_bundles b
      join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id and p.is_available and not p.is_sold_out
      join public.tenants t on t.id = b.tenant_id and t.is_active
      where b.tenant_id = p_tenant_id) c
    where c.config is not null) m
$$;
revoke all on function public.get_storefront_menus_v1(uuid) from public, anon;
grant execute on function public.get_storefront_menus_v1(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's offer of every menu for the banner editor, whether the menu is in the shop or not. Owners and admins only.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_menu_offers_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  return (select coalesce(jsonb_agg(jsonb_build_object('productId', m.product_id, 'offer', public.menu_offer(m.config)) order by m.product_id), '[]'::jsonb)
    from (select b.product_id, public.product_menu_config(b.tenant_id, b.product_id) config
          from public.product_bundles b where b.tenant_id = p_tenant_id) m
    where m.config is not null);
end $$;
revoke all on function public.get_menu_offers_v1(uuid, text) from public, anon;
grant execute on function public.get_menu_offers_v1(uuid, text) to authenticated;
