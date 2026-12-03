-- Product photos and the media library (docs/PRODUKTFOTOS.md). The restaurant photographs its products itself (phone
-- camera in the admin, or a file) and keeps the photos in a media library ("Mediathek"); one photo can be used by several
-- products. Each product that uses a photo has its own crops drawn from it: wide (4:3, the shop's product dialog and the
-- future product card) with a small copy for the shop's product rows, and square (1:1, square tiles such as the Theke).
-- products.image_url stays as the fallback for products without a photo.
--
-- * public.product_media: the library, one row per photo: tenant_id, kind ('image'), path (the photo, an object of the
--   Storage bucket product-images), thumb_path (a small copy for the library, optional), width and height in pixels,
--   created_at, created_by. Members read it; written only by add_product_media_v1 and delete_product_media_v1.
-- * products.image_media_id (the library photo), image_crops ({"square": {x, y, w, h}, "wide": {x, y, w, h}}, fractions
--   of the photo's width and height so the admin can open the crop again), image_square_path, image_wide_path and
--   image_small_path (the drawn crops; small is the wide crop at product-row size), image_updated_at. All null (no
--   photo) or all set; written by set_product_image_v1 only.
--   A photo a product uses cannot be deleted (foreign key).
-- * Bucket product-images is public: a product photo is shop content like the product's name and price, and the shop
--   loads it as a plain <img> (/storage/v1/object/public/product-images/<path>) for guests. Object names are unguessable:
--   <tenant_id>/<uuid>.<ext> (a photo), <tenant_id>/<uuid>-thumb.<ext> (its library copy, same uuid),
--   <tenant_id>/<uuid>-square.<ext>, -wide.<ext> and -small.<ext> (the crops of one product). Listing, uploading and
--   deleting are tenant-scoped like the menu banners (202610231701):
--     every member of the restaurant lists its folder
--     owners and admins of an active restaurant upload new files (at most 1000 in the folder) and delete files that
--     neither the library nor a product uses
--     nobody overwrites a file (no update policy): a new crop is always a new file
--   Only JPEG, PNG and WebP up to 5 MB are stored.
-- * Every change is audited in tenant_admin_audit_events (product_media.added, product_media.deleted, product.image_set,
--   product.image_removed).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant a product-images object belongs to, or null for any other bucket or a name that is not
-- <tenant uuid>/<uuid>[-thumb|-square|-wide|-small].<jpg|png|webp>. Used by the Storage policies (as the caller) and the RPCs.
create function public.product_image_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'product-images'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-thumb|-square|-wide|-small)?\.(jpg|png|webp)$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.product_image_object_tenant(text, text) from public, anon;
grant execute on function public.product_image_object_tenant(text, text) to authenticated, service_role;

-- What an object of the restaurant is: 'photo', 'thumb', 'square', 'wide' or 'small'; null when it is not one of p_tenant_id.
create function public.product_image_object_kind(p_tenant_id uuid, p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_tenant_id is not null and public.product_image_object_tenant('product-images', p_name) = p_tenant_id
    then coalesce(substring(p_name from '-(thumb|square|wide|small)\.[a-z]+$'), 'photo') end;
$$;
-- The check constraints below run it (and the two helpers after it) as whoever writes products, and owners and admins
-- update products directly, so members may execute these pure functions (guests never pass the RLS of products).
revoke all on function public.product_image_object_kind(uuid, text) from public, anon;
grant execute on function public.product_image_object_kind(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The media library
-- ---------------------------------------------------------------------------------------------
create table public.product_media (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null default 'image' check (kind = 'image'),
  path text not null unique,
  thumb_path text unique,
  width integer not null check (width between 1 and 20000),
  height integer not null check (height between 1 and 20000),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  unique (tenant_id, id),
  -- The photo is <tenant>/<id>.<ext>, its library copy <tenant>/<id>-thumb.<ext>.
  constraint product_media_path_check check (
    public.product_image_object_kind(tenant_id, path) = 'photo' and split_part(split_part(path, '/', 2), '.', 1) = id::text
    and (thumb_path is null or (public.product_image_object_kind(tenant_id, thumb_path) = 'thumb'
      and split_part(thumb_path, '/', 2) like id::text || '-thumb.%')))
);
comment on table public.product_media is
  'Media library of product photos (docs/PRODUKTFOTOS.md): objects of the Storage bucket product-images. Written by add_product_media_v1 and delete_product_media_v1 only.';
alter table public.product_media enable row level security;
revoke all on public.product_media from public, anon, authenticated;
grant select on public.product_media to authenticated;
grant select, insert, update, delete on public.product_media to service_role;
create policy product_media_member_select on public.product_media for select to authenticated
  using (public.is_tenant_member(tenant_id));
create index idx_product_media_tenant_created on public.product_media(tenant_id, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- The photo of a product
-- ---------------------------------------------------------------------------------------------
-- A crop: {x, y, w, h} as fractions of the photo, inside it and not empty (no zooming out past the photo).
create function public.product_image_crop_valid(p_crop jsonb) returns boolean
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
revoke all on function public.product_image_crop_valid(jsonb) from public, anon;
grant execute on function public.product_image_crop_valid(jsonb) to authenticated, service_role;

-- The image columns of a product of p_tenant_id: all null, or a photo with exactly the crops square and wide (both
-- valid) and the three drawn crops as objects of the restaurant.
create function public.product_image_valid(p_tenant_id uuid, p_media_id uuid, p_crops jsonb, p_square text, p_wide text, p_small text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select case when p_media_id is null and p_crops is null and p_square is null and p_wide is null and p_small is null then true
    else coalesce(p_media_id is not null
      and public.product_image_object_kind(p_tenant_id, p_square) = 'square'
      and public.product_image_object_kind(p_tenant_id, p_wide) = 'wide'
      and public.product_image_object_kind(p_tenant_id, p_small) = 'small'
      and jsonb_typeof(p_crops) = 'object'
      and (select array_agg(k order by k) from jsonb_object_keys(p_crops) k) = array['square', 'wide']
      and public.product_image_crop_valid(p_crops -> 'square')
      and public.product_image_crop_valid(p_crops -> 'wide'), false) end;
$$;
revoke all on function public.product_image_valid(uuid, uuid, jsonb, text, text, text) from public, anon;
grant execute on function public.product_image_valid(uuid, uuid, jsonb, text, text, text) to authenticated, service_role;

alter table public.products
  add column image_media_id uuid,
  add column image_crops jsonb,
  add column image_square_path text,
  add column image_wide_path text,
  add column image_small_path text,
  add column image_updated_at timestamptz,
  add constraint products_image_media_fkey foreign key (tenant_id, image_media_id) references public.product_media(tenant_id, id),
  add constraint products_image_check check (public.product_image_valid(tenant_id, image_media_id, image_crops, image_square_path, image_wide_path, image_small_path));
create index idx_products_image_media on public.products(tenant_id, image_media_id) where image_media_id is not null;
comment on column public.products.image_media_id is 'Photo of the product from the media library (product_media); written by set_product_image_v1 only.';
comment on column public.products.image_crops is 'Crops of the photo: {"square":{x,y,w,h},"wide":{x,y,w,h}} as fractions of its width and height.';
comment on column public.products.image_square_path is 'Square crop (1:1) in the Storage bucket product-images: square tiles (Theke, admin product list).';
comment on column public.products.image_wide_path is 'Wide crop (4:3) in the Storage bucket product-images: the product dialog and card in the shop.';
comment on column public.products.image_small_path is 'The wide crop at product-row size (480 x 360) in the Storage bucket product-images: the product rows of the shop.';
comment on column public.products.image_url is 'Image address of the product; the fallback when it has no photo (image_media_id).';

-- The shop and the admin read the photo through the products column grants (202610221202).
grant select (image_media_id, image_crops, image_square_path, image_wide_path, image_small_path, image_updated_at) on public.products to anon, authenticated;

-- Members (anon/authenticated) never write the image columns directly; set_product_image_v1 runs as its owner.
create function public.guard_product_image_columns() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.image_media_id is not null or new.image_crops is not null or new.image_square_path is not null
                              or new.image_wide_path is not null or new.image_small_path is not null or new.image_updated_at is not null))
    or (tg_op = 'UPDATE' and (new.image_media_id is distinct from old.image_media_id or new.image_crops is distinct from old.image_crops
                              or new.image_square_path is distinct from old.image_square_path
                              or new.image_wide_path is distinct from old.image_wide_path
                              or new.image_small_path is distinct from old.image_small_path
                              or new.image_updated_at is distinct from old.image_updated_at))) then
    raise exception 'product photos are set with set_product_image_v1' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_product_image_columns() from public, anon, authenticated;
create trigger products_image_columns_guard before insert or update on public.products
  for each row execute function public.guard_product_image_columns();

-- ---------------------------------------------------------------------------------------------
-- Storage policies
-- ---------------------------------------------------------------------------------------------
-- Upload gate: owner/admin of an active restaurant, and fewer than 1000 files in its folder (the admin deletes unused
-- files older than an hour before every upload; the cap keeps a failing client from filling the bucket).
create function public.product_image_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'product-images' and o.name like p_tenant_id::text || '/%') < 1000;
$$;
revoke all on function public.product_image_upload_allowed(uuid) from public, anon;
grant execute on function public.product_image_upload_allowed(uuid) to authenticated;

-- Whether p_name is a photo or library copy of the media library or a crop a product shows; those files cannot be deleted.
create function public.product_image_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.product_media m where p_name in (m.path, m.thumb_path))
    or exists (select 1 from public.products p where p.image_media_id is not null and p_name in (p.image_square_path, p.image_wide_path, p.image_small_path));
$$;
revoke all on function public.product_image_in_use(text) from public, anon;
grant execute on function public.product_image_in_use(text) to authenticated;

create policy product_images_member_select on storage.objects for select to authenticated
  using (public.is_tenant_member(public.product_image_object_tenant(bucket_id, name)));
create policy product_images_manager_insert on storage.objects for insert to authenticated
  with check (public.product_image_upload_allowed(public.product_image_object_tenant(bucket_id, name)));
create policy product_images_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.product_image_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.product_image_in_use(name));

-- Raises 22023 unless p_name is an uploaded JPEG, PNG or WebP of at most 5 MB in product-images.
create function public.product_image_require_file(p_name text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_meta jsonb; begin
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'product-images' and o.name = p_name;
  if not found then raise exception 'Upload the file % to Storage first', p_name using errcode = '22023'; end if;
  if coalesce(v_meta ->> 'mimetype', '') not in ('image/jpeg', 'image/png', 'image/webp')
     or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 5242880 then
    raise exception 'Product photos must be JPEG, PNG or WebP of at most 5 MB' using errcode = '22023';
  end if;
end $$;
revoke all on function public.product_image_require_file(text) from public, anon, authenticated;

create function public.product_media_json(m public.product_media) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.id, 'path', m.path, 'thumbPath', m.thumb_path, 'width', m.width, 'height', m.height,
    'createdAt', m.created_at, 'createdBy', m.created_by);
$$;
revoke all on function public.product_media_json(public.product_media) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- add_product_media_v1(tenant, path, thumb_path, width, height, source): adds an uploaded photo to the library.
-- p_path <tenant>/<uuid>.<ext> and p_thumb_path <tenant>/<uuid>-thumb.<ext> (same uuid, or null) must already be in
-- the restaurant's folder of product-images (uploaded with the member's token); width and height are the photo's pixels.
-- Owners and admins of an active restaurant. The uuid becomes the photo's id. Adding the same photo again returns it.
-- Returns {"id", "path", "thumbPath", "width", "height", "createdAt", "createdBy"}.
-- ---------------------------------------------------------------------------------------------
create function public.add_product_media_v1(p_tenant_id uuid, p_path text, p_thumb_path text, p_width integer, p_height integer, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_media public.product_media; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if public.product_image_object_kind(p_tenant_id, p_path) is distinct from 'photo'
     or (p_thumb_path is not null and (public.product_image_object_kind(p_tenant_id, p_thumb_path) is distinct from 'thumb'
       or split_part(p_thumb_path, '/', 2) not like split_part(split_part(p_path, '/', 2), '.', 1) || '-thumb.%')) then
    raise exception 'invalid photo name' using errcode = '22023';
  end if;
  if p_width is null or p_height is null or p_width not between 1 and 20000 or p_height not between 1 and 20000 then
    raise exception 'invalid photo size' using errcode = '22023';
  end if;
  v_id := split_part(split_part(p_path, '/', 2), '.', 1)::uuid;
  select * into v_media from public.product_media m where m.id = v_id;
  if found then
    if v_media.tenant_id <> p_tenant_id or v_media.path <> p_path then raise exception 'invalid photo name' using errcode = '22023'; end if;
    return public.product_media_json(v_media);
  end if;
  perform public.product_image_require_file(p_path);
  if p_thumb_path is not null then perform public.product_image_require_file(p_thumb_path); end if;
  insert into public.product_media(id, tenant_id, path, thumb_path, width, height, created_by)
  values (v_id, p_tenant_id, p_path, p_thumb_path, p_width, p_height, auth.uid()) returning * into v_media;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'product_media.added', v_id::text, null, public.product_media_json(v_media));
  return public.product_media_json(v_media);
end $$;
revoke all on function public.add_product_media_v1(uuid, text, text, integer, integer, text) from public, anon;
grant execute on function public.add_product_media_v1(uuid, text, text, integer, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- delete_product_media_v1(tenant, media, source): removes a photo from the library, only while no product uses it
-- (23503 otherwise). Owners and admins of an active restaurant. Returns {"id", "deleted": [the photo's files]}; the
-- caller deletes those from Storage (the database cannot delete Storage files itself).
-- ---------------------------------------------------------------------------------------------
create function public.delete_product_media_v1(p_tenant_id uuid, p_media_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_media public.product_media; v_used integer; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_media from public.product_media m where m.tenant_id = p_tenant_id and m.id = p_media_id for update;
  if not found then raise exception 'photo not found' using errcode = 'P0002'; end if;
  select count(*) into v_used from public.products p where p.tenant_id = p_tenant_id and p.image_media_id = p_media_id;
  if v_used > 0 then
    raise exception 'The photo is used by % product(s)', v_used using errcode = '23503';
  end if;
  delete from public.product_media where id = p_media_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'product_media.deleted', p_media_id::text, public.product_media_json(v_media), null);
  return jsonb_build_object('id', p_media_id, 'deleted',
    (select coalesce(jsonb_agg(f order by f), '[]'::jsonb) from unnest(array[v_media.path, v_media.thumb_path]) f where f is not null));
end $$;
revoke all on function public.delete_product_media_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_product_media_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- set_product_image_v1(tenant, product, image, source): sets or removes the photo of a product (product editor,
-- media library, API, AI).
-- p_image: {"mediaId", "square", "wide", "small", "crops": {"square": {x, y, w, h}, "wide": {x, y, w, h}}} or null to
-- remove the photo. mediaId is a photo of the restaurant's library; square, wide and small (the wide crop at row size)
-- are the crops drawn from it, already uploaded to the restaurant's folder of product-images; the crops (fractions of the photo) lie inside it and are square and 4:3 in
-- the photo's pixels. Owners and admins of an active restaurant; p_product_id must be a product of the restaurant.
-- Audits a change and returns {"productId", "image", "updatedAt", "replaced": [crops of the previous photo no longer
-- used]}; the caller may delete those from Storage.
-- ---------------------------------------------------------------------------------------------
create function public.set_product_image_v1(p_tenant_id uuid, p_product_id uuid, p_image jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_image jsonb := case when jsonb_typeof(p_image) = 'null' then null else p_image end;
  v_prev jsonb; v_updated timestamptz; v_media public.product_media; v_media_id uuid; v_crop jsonb; v_ratio numeric;
  v_replaced jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select case when p.image_media_id is not null then jsonb_build_object('mediaId', p.image_media_id, 'square', p.image_square_path,
      'wide', p.image_wide_path, 'small', p.image_small_path, 'crops', p.image_crops) end, p.image_updated_at
    into v_prev, v_updated from public.products p
    where p.tenant_id = p_tenant_id and p.id = p_product_id for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  if v_image is not null then
    if jsonb_typeof(v_image) <> 'object'
       or (select array_agg(k order by k) from jsonb_object_keys(v_image) k) <> array['crops', 'mediaId', 'small', 'square', 'wide']
       or jsonb_typeof(v_image -> 'mediaId') <> 'string' or v_image ->> 'mediaId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or jsonb_typeof(v_image -> 'square') <> 'string' or jsonb_typeof(v_image -> 'wide') <> 'string'
       or jsonb_typeof(v_image -> 'small') <> 'string' then
      raise exception 'invalid photo' using errcode = '22023';
    end if;
    v_media_id := (v_image ->> 'mediaId')::uuid;
    select * into v_media from public.product_media m where m.tenant_id = p_tenant_id and m.id = v_media_id;
    if not found then raise exception 'The photo is not in the media library of the restaurant' using errcode = '22023'; end if;
    if not public.product_image_valid(p_tenant_id, v_media_id, v_image -> 'crops', v_image ->> 'square', v_image ->> 'wide', v_image ->> 'small') then
      raise exception 'invalid photo' using errcode = '22023';
    end if;
    -- Each crop has its aspect ratio in the photo's pixels (1:1 and 4:3), give or take rounding.
    foreach v_ratio in array array[1, 4.0 / 3] loop
      v_crop := v_image -> 'crops' -> case when v_ratio = 1 then 'square' else 'wide' end;
      if abs(((v_crop ->> 'w')::numeric * v_media.width) / ((v_crop ->> 'h')::numeric * v_media.height) / v_ratio - 1) > 0.02 then
        raise exception 'The crops must be square and 4:3' using errcode = '22023';
      end if;
    end loop;
    perform public.product_image_require_file(v_image ->> 'square');
    perform public.product_image_require_file(v_image ->> 'wide');
    perform public.product_image_require_file(v_image ->> 'small');
  end if;
  if v_prev is not distinct from v_image then
    return jsonb_build_object('productId', p_product_id, 'image', v_prev, 'updatedAt', v_updated, 'replaced', '[]'::jsonb);
  end if;
  update public.products set image_media_id = v_media_id, image_crops = v_image -> 'crops',
      image_square_path = v_image ->> 'square', image_wide_path = v_image ->> 'wide', image_small_path = v_image ->> 'small',
      image_updated_at = now()
    where tenant_id = p_tenant_id and id = p_product_id returning image_updated_at into v_updated;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_image is null then 'product.image_removed' else 'product.image_set' end, p_product_id::text,
    case when v_prev is not null then jsonb_build_object('image', v_prev) end,
    case when v_image is not null then jsonb_build_object('image', v_image) end);
  select coalesce(jsonb_agg(f order by f), '[]'::jsonb) into v_replaced
  from (select distinct f from unnest(array[v_prev ->> 'square', v_prev ->> 'wide', v_prev ->> 'small']) f
    where f is not null and not public.product_image_in_use(f)) x;
  return jsonb_build_object('productId', p_product_id, 'image', v_image, 'updatedAt', v_updated, 'replaced', v_replaced);
end $$;
revoke all on function public.set_product_image_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_product_image_v1(uuid, uuid, jsonb, text) to authenticated;
