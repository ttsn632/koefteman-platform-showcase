-- Menu banner (docs/MENU_BANNER.md): a banner image per menu, designed elsewhere (e.g. Canva) and uploaded in the
-- admin menu editor, with one crop per preset. The shop shows the carousel crop (16:9) in a carousel at the top of its
-- menu section and in the menu dialog, the card crop (4:3) on the menu card. Offer banners are not part of this.
--
-- * product_bundles.banner: {"source", "carousel", "card", "crops": {"carousel": {x, y, w, h}, "card": {x, y, w, h}}}
--   or null. source is the uploaded image, carousel and card are the files drawn from it with the crops (fractions of
--   the source's width and height, so the admin can open the crop again). All three are objects of the restaurant in
--   the Storage bucket menu-banners. Written by set_menu_banner_v1 only.
-- * Bucket menu-banners is public: a banner is shop content like the menu's name and price, and the shop loads it as a
--   plain <img> (/storage/v1/object/public/menu-banners/<path>) for guests. Object names are unguessable
--   (<tenant_id>/<uuid>...). Listing, uploading and deleting are tenant-scoped like the logo and icon buckets
--   (202610201201, 202610221001):
--     every member of the restaurant lists its folder
--     owners and admins of an active restaurant upload new files (at most 60 in the folder) and delete files that no
--     menu of theirs uses
--     nobody overwrites a file (no update policy): a new crop is always a new file
--   Only JPEG, PNG and WebP up to 5 MB are stored.
-- * set_menu_banner_v1(tenant, menu, banner, source): sets or removes the banner of a menu; owners and admins of an
--   active restaurant, audited as bundle.banner_set / bundle.banner_removed.
-- * get_storefront_menus_v1 adds "banner": {"carousel", "card"} (object names) or null per menu.

alter table public.product_bundles
  add column banner jsonb,
  add column banner_updated_at timestamptz;
comment on column public.product_bundles.banner is
  'Banner of the menu: {"source","carousel","card","crops":{"carousel":{x,y,w,h},"card":{x,y,w,h}}}, objects in the Storage bucket menu-banners (docs/MENU_BANNER.md). Written by set_menu_banner_v1 only.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-banners', 'menu-banners', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant a banner object belongs to, or null for any other bucket or a name that is not
-- <tenant uuid>/<uuid>.<jpg|png|webp> (a source) or <tenant uuid>/<uuid>-<carousel|card>.<jpg|png|webp> (a crop).
-- Used by the Storage policies (as the caller) and the RPC.
create function public.menu_banner_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'menu-banners'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-carousel|-card)?\.(jpg|png|webp)$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.menu_banner_object_tenant(text, text) from public, anon;
grant execute on function public.menu_banner_object_tenant(text, text) to authenticated, service_role;

-- Upload gate: owner/admin of an active restaurant, and fewer than 60 files in its folder (the admin UI deletes unused
-- files older than an hour before every upload and after every change, and every unused file when an upload would
-- exceed the cap; the cap keeps a failing or misbehaving client from filling the bucket).
create function public.menu_banner_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'menu-banners' and o.name like p_tenant_id::text || '/%') < 60;
$$;
revoke all on function public.menu_banner_upload_allowed(uuid) from public, anon;
grant execute on function public.menu_banner_upload_allowed(uuid) to authenticated;

-- Whether p_name is a file of a menu's banner; those files cannot be deleted until the banner changes.
create function public.menu_banner_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.product_bundles b
    where b.banner is not null and p_name in (b.banner ->> 'source', b.banner ->> 'carousel', b.banner ->> 'card'));
$$;
revoke all on function public.menu_banner_in_use(text) from public, anon;
grant execute on function public.menu_banner_in_use(text) to authenticated;

create policy menu_banners_member_select on storage.objects for select to authenticated
  using (public.is_tenant_member(public.menu_banner_object_tenant(bucket_id, name)));
create policy menu_banners_manager_insert on storage.objects for insert to authenticated
  with check (public.menu_banner_upload_allowed(public.menu_banner_object_tenant(bucket_id, name)));
create policy menu_banners_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.menu_banner_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.menu_banner_in_use(name));

-- The check constraint below runs these helpers as whoever writes product_bundles: the definer RPCs (as their owner)
-- and service_role, so service_role may execute them too.
-- A crop: {x, y, w, h} as fractions of the source image, inside it and not empty.
create function public.menu_banner_crop_valid(p_crop jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_crop) = 'object'
    and (select count(*) from jsonb_object_keys(p_crop)) = 4
    and jsonb_typeof(p_crop -> 'x') = 'number' and jsonb_typeof(p_crop -> 'y') = 'number'
    and jsonb_typeof(p_crop -> 'w') = 'number' and jsonb_typeof(p_crop -> 'h') = 'number'
    and (p_crop ->> 'x')::numeric >= 0 and (p_crop ->> 'y')::numeric >= 0
    and (p_crop ->> 'w')::numeric > 0 and (p_crop ->> 'h')::numeric > 0
    and (p_crop ->> 'x')::numeric + (p_crop ->> 'w')::numeric <= 1.000001
    and (p_crop ->> 'y')::numeric + (p_crop ->> 'h')::numeric <= 1.000001, false);
$$;
revoke all on function public.menu_banner_crop_valid(jsonb) from public, anon, authenticated;
grant execute on function public.menu_banner_crop_valid(jsonb) to service_role;

-- The shape of a banner of the restaurant p_tenant_id: exactly source, carousel, card and crops; source a source object
-- and carousel/card crop objects of the restaurant, both crops valid.
create function public.menu_banner_valid(p_tenant_id uuid, p_banner jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_banner) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_banner) k) = array['card', 'carousel', 'crops', 'source']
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
revoke all on function public.menu_banner_valid(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.menu_banner_valid(uuid, jsonb) to service_role;

alter table public.product_bundles
  add constraint product_bundles_banner_check check (banner is null or public.menu_banner_valid(tenant_id, banner));

-- ---------------------------------------------------------------------------------------------
-- Set or remove the banner of a menu (menu editor, API, AI).
-- p_banner: {"source", "carousel", "card", "crops"} as product_bundles.banner, or null to remove the banner. The three
-- files must already be in the restaurant's folder of menu-banners (uploaded with the member's token). Owners and admins
-- of an active restaurant; p_product_id must be a menu of the restaurant. Audits a change and returns
-- {"productId", "banner", "updatedAt", "replaced": [files of the previous banner no longer used by any menu]}; the
-- caller may delete those from Storage (the database cannot delete Storage files itself).
-- ---------------------------------------------------------------------------------------------
create function public.set_menu_banner_v1(p_tenant_id uuid, p_product_id uuid, p_banner jsonb, p_source text default 'api')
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
-- The shop's menus (202610222341) with the banner's crops: "banner": {"carousel", "card"} (object names in the public
-- bucket menu-banners) or null. Everything else unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_storefront_menus_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('productId', m.id, 'config', m.config, 'offer', public.menu_offer(m.config),
      'leads', coalesce((select jsonb_agg(jsonb_build_object('itemId', i ->> 'id', 'productId', i ->> 'linkedProductId',
          'offer', public.menu_offer(m.config, i ->> 'id')) order by n)
        from jsonb_array_elements(m.config -> 'slots' -> 'items') with ordinality x(i, n)
        where i ->> 'groupId' = m.config -> 'slots' -> 'groups' -> 0 ->> 'id'), '[]'::jsonb),
      'banner', case when m.banner is not null
        then jsonb_build_object('carousel', m.banner ->> 'carousel', 'card', m.banner ->> 'card') end)
    order by m.sort_order, m.name, m.id), '[]'::jsonb)
  from (
    select p.id, p.sort_order, p.name, b.banner, public.product_menu_config(b.tenant_id, b.product_id) config
    from public.product_bundles b
    join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id and p.is_available and not p.is_sold_out
    join public.tenants t on t.id = b.tenant_id and t.is_active
    where b.tenant_id = p_tenant_id) m
  where m.config is not null
$$;
revoke all on function public.get_storefront_menus_v1(uuid) from public, anon;
grant execute on function public.get_storefront_menus_v1(uuid) to anon, authenticated;
