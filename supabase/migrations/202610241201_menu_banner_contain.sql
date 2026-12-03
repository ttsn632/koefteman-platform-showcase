-- Menu banner: zoom out down to "contain" (docs/MENU_BANNER.md). A 16:9 banner designed in Canva no longer fits a 4:3
-- card crop only by cutting off its left and right edge: the admin may zoom a crop out until the whole image fits, and
-- the uncovered area of the drawn crop is filled with a blurred copy of the image or a solid colour.
--
-- * A crop {x, y, w, h} (fractions of the source's width and height) may now be larger than the image along one axis:
--   per axis either the crop lies inside the image (as before) or the image lies inside the crop (x <= 0 and
--   x + w >= 1). At least one axis stays inside (least(w, h) <= 1), so a crop is never zoomed out beyond "contain".
--   Every crop stored so far is inside the image along both axes and stays valid.
-- * product_bundles.banner may carry "background": "blur" or "#rrggbb", the fill of the uncovered area, so the admin
--   can open the crop again with it. Banners without it stay valid.
-- The functions keep their signatures, grants and the check constraint product_bundles_banner_check that uses them.

create or replace function public.menu_banner_crop_valid(p_crop jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_crop) = 'object'
    and (select count(*) from jsonb_object_keys(p_crop)) = 4
    and jsonb_typeof(p_crop -> 'x') = 'number' and jsonb_typeof(p_crop -> 'y') = 'number'
    and jsonb_typeof(p_crop -> 'w') = 'number' and jsonb_typeof(p_crop -> 'h') = 'number'
    and (p_crop ->> 'w')::numeric > 0 and (p_crop ->> 'h')::numeric > 0
    and least((p_crop ->> 'w')::numeric, (p_crop ->> 'h')::numeric) <= 1.000001
    and (((p_crop ->> 'x')::numeric >= 0 and (p_crop ->> 'x')::numeric + (p_crop ->> 'w')::numeric <= 1.000001)
      or ((p_crop ->> 'x')::numeric <= 0.000001 and (p_crop ->> 'x')::numeric + (p_crop ->> 'w')::numeric >= 0.999999))
    and (((p_crop ->> 'y')::numeric >= 0 and (p_crop ->> 'y')::numeric + (p_crop ->> 'h')::numeric <= 1.000001)
      or ((p_crop ->> 'y')::numeric <= 0.000001 and (p_crop ->> 'y')::numeric + (p_crop ->> 'h')::numeric >= 0.999999)), false);
$$;

create or replace function public.menu_banner_valid(p_tenant_id uuid, p_banner jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_banner) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_banner) k)
      in (array['card', 'carousel', 'crops', 'source'], array['background', 'card', 'carousel', 'crops', 'source'])
    and (not p_banner ? 'background' or (jsonb_typeof(p_banner -> 'background') = 'string'
      and p_banner ->> 'background' ~ '^(blur|#[0-9a-f]{6})$'))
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
