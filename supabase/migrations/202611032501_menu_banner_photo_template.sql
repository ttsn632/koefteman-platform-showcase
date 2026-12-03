-- Menu banner layout "Coupon Foto" (docs/MENU_BANNER.md, "Banner aus Produktfotos"): a second template next to
-- "Coupon Rot" (202611011801). The composition keeps exactly its keys; new is only which template and colour it may name:
--
--   {"template": "red",   "color": "#d92423" | "#443284" | "#121212" | "#1e6b46", ...}   (Coupon Rot, unchanged)
--   {"template": "photo", "color": "#d92423" | "#443284" | "#fbf1dc", ...}               (Coupon Foto: red, purple, paper)
--
-- The palettes are the same as BANNER_PALETTES in apps/admin/src/menuBannerCompose.ts. Every banner stored so far stays
-- valid (all of them are "red" with its palette). Only menu_banner_composition_valid is replaced, with its signature and
-- grants; menu_banner_valid, set_menu_banner_v1 and the check constraint product_bundles_banner_check call it unchanged.

create or replace function public.menu_banner_composition_valid(p_composition jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_composition) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_composition) k)
      = array['badge', 'color', 'photos', 'priceCents', 'showSaving', 'singleCents', 'template', 'title', 'validUntil']
    and jsonb_typeof(p_composition -> 'template') = 'string' and jsonb_typeof(p_composition -> 'color') = 'string'
    and ((p_composition ->> 'template' = 'red' and p_composition ->> 'color' in ('#d92423', '#443284', '#121212', '#1e6b46'))
      or (p_composition ->> 'template' = 'photo' and p_composition ->> 'color' in ('#d92423', '#443284', '#fbf1dc')))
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
