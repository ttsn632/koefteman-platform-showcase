-- Product videos (docs/PRODUKTVIDEOS.md), part of the product media series after the photos (202610311301,
-- docs/PRODUKTFOTOS.md). Every product can have one short video: the restaurant records it with the phone camera in the
-- admin or uploads a file. The video is kept in the media library ("Mediathek") next to the photos, can be assigned to
-- several products, and the shop shows it on the product with a play button (muted, inline, only on tap).
-- The admin checks length (at most 60 s) and size before the upload and captures a still frame of the video as its
-- poster image (the shop shows the poster until the guest taps play). No transcoding: the file is stored as recorded.
--
-- * public.product_media gets kind 'video' next to 'image': path is then the video (an object of the Storage bucket
--   product-videos), poster_path its poster image (same bucket), duration_ms its length; thumb_path stays empty.
--   Photos keep poster_path and duration_ms empty. Written only by add_product_video_v1 and delete_product_media_v1.
-- * products.video_media_id (the library video), video_path and video_poster_path (copies of the library entry's files,
--   so the shop reads them like the photo crops without access to the library), video_updated_at. All null (no video)
--   or all set; written by set_product_video_v1 only. A video a product uses cannot be deleted (foreign key).
--   image_media_id may only point at a photo and video_media_id only at a video (trigger).
-- * Bucket product-videos is public like product-images: a product video is shop content. Object names are unguessable:
--   <tenant_id>/<uuid>.<mp4|webm|mov> (a video) and <tenant_id>/<uuid>-poster.<jpg|webp> (its poster, same uuid).
--   Listing, uploading and deleting are tenant-scoped like the photos:
--     every member of the restaurant lists its folder
--     owners and admins of an active restaurant upload new files (at most 200 in the folder) and delete files that
--     neither the library nor a product uses
--     nobody overwrites a file (no update policy)
--   Videos are MP4, WebM or QuickTime (iPhone) of at most 50 MB, posters JPEG or WebP of at most 5 MB.
-- * Every change is audited in tenant_admin_audit_events (product_media.added, product_media.deleted, product.video_set,
--   product.video_removed).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-videos', 'product-videos', true, 52428800, array['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant a product-videos object belongs to, or null for any other bucket or a name that is not
-- <tenant uuid>/<uuid>.<mp4|webm|mov> or <tenant uuid>/<uuid>-poster.<jpg|webp>. Used by the Storage policies (as the
-- caller), the check constraints and the RPCs.
create function public.product_video_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'product-videos'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.(mp4|webm|mov)|-poster\.(jpg|webp))$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.product_video_object_tenant(text, text) from public, anon;
grant execute on function public.product_video_object_tenant(text, text) to authenticated, service_role;

-- What an object of the restaurant is: 'video' or 'poster'; null when it is not one of p_tenant_id.
create function public.product_video_object_kind(p_tenant_id uuid, p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_tenant_id is not null and public.product_video_object_tenant('product-videos', p_name) = p_tenant_id
    then case when p_name like '%-poster.%' then 'poster' else 'video' end end;
$$;
revoke all on function public.product_video_object_kind(uuid, text) from public, anon;
grant execute on function public.product_video_object_kind(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The media library: videos next to the photos
-- ---------------------------------------------------------------------------------------------
alter table public.product_media
  drop constraint product_media_kind_check,
  drop constraint product_media_path_check,
  add column poster_path text unique,
  add column duration_ms integer,
  add constraint product_media_kind_check check (kind in ('image', 'video')),
  -- A photo: <tenant>/<id>.<ext> with its library copy <tenant>/<id>-thumb.<ext> in product-images. A video:
  -- <tenant>/<id>.<ext> with its poster <tenant>/<id>-poster.<ext> in product-videos, 1 ms to 60 s long.
  add constraint product_media_path_check check (coalesce(case kind
    when 'image' then public.product_image_object_kind(tenant_id, path) = 'photo' and split_part(split_part(path, '/', 2), '.', 1) = id::text
      and (thumb_path is null or (public.product_image_object_kind(tenant_id, thumb_path) = 'thumb'
        and split_part(thumb_path, '/', 2) like id::text || '-thumb.%'))
      and poster_path is null and duration_ms is null
    when 'video' then public.product_video_object_kind(tenant_id, path) = 'video' and split_part(split_part(path, '/', 2), '.', 1) = id::text
      and thumb_path is null
      and public.product_video_object_kind(tenant_id, poster_path) = 'poster' and split_part(poster_path, '/', 2) like id::text || '-poster.%'
      and duration_ms between 1 and 60000
    end, false));
comment on table public.product_media is
  'Media library of product photos and videos (docs/PRODUKTFOTOS.md, docs/PRODUKTVIDEOS.md): objects of the Storage buckets product-images (kind image) and product-videos (kind video). Written by add_product_media_v1, add_product_video_v1 and delete_product_media_v1 only.';
comment on column public.product_media.poster_path is 'Videos: the poster image (a still frame) in the Storage bucket product-videos.';
comment on column public.product_media.duration_ms is 'Videos: the length in milliseconds (at most 60 s), as the admin measured it.';

-- ---------------------------------------------------------------------------------------------
-- The video of a product
-- ---------------------------------------------------------------------------------------------
alter table public.products
  add column video_media_id uuid,
  add column video_path text,
  add column video_poster_path text,
  add column video_updated_at timestamptz,
  add constraint products_video_media_fkey foreign key (tenant_id, video_media_id) references public.product_media(tenant_id, id),
  add constraint products_video_check check (
    (video_media_id is null and video_path is null and video_poster_path is null)
    or (video_media_id is not null and coalesce(public.product_video_object_kind(tenant_id, video_path) = 'video'
      and public.product_video_object_kind(tenant_id, video_poster_path) = 'poster', false)));
create index idx_products_video_media on public.products(tenant_id, video_media_id) where video_media_id is not null;
comment on column public.products.video_media_id is 'Video of the product from the media library (product_media, kind video); written by set_product_video_v1 only.';
comment on column public.products.video_path is 'The video (MP4, WebM or QuickTime, at most 60 s) in the Storage bucket product-videos: the product window in the shop.';
comment on column public.products.video_poster_path is 'The poster image of the video in the Storage bucket product-videos: shown until the guest taps play.';

-- The shop and the admin read the video through the products column grants (202610221202).
grant select (video_media_id, video_path, video_poster_path, video_updated_at) on public.products to anon, authenticated;

-- Members (anon/authenticated) never write the video columns directly; set_product_video_v1 runs as its owner.
create function public.guard_product_video_columns() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.video_media_id is not null or new.video_path is not null or new.video_poster_path is not null
                              or new.video_updated_at is not null))
    or (tg_op = 'UPDATE' and (new.video_media_id is distinct from old.video_media_id or new.video_path is distinct from old.video_path
                              or new.video_poster_path is distinct from old.video_poster_path
                              or new.video_updated_at is distinct from old.video_updated_at))) then
    raise exception 'product videos are set with set_product_video_v1' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_product_video_columns() from public, anon, authenticated;
-- Triggers fire in name order: this guard runs before products_media_kinds_check, so a member's direct write is a 42501.
create trigger products_guard_video_columns before insert or update on public.products
  for each row execute function public.guard_product_video_columns();

-- A product's photo is a photo of the library and its video a video, with the video's own files (whoever writes). A
-- media id that is not in the library (or of another restaurant) is left to the foreign keys.
create function public.check_product_media_kinds() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.image_media_id is not null and (tg_op = 'INSERT' or new.image_media_id is distinct from old.image_media_id)
     and exists (select 1 from public.product_media m where m.id = new.image_media_id and m.kind <> 'image') then
    raise exception 'The photo of a product must be a photo of the media library' using errcode = '23514';
  end if;
  if new.video_media_id is not null and (tg_op = 'INSERT' or new.video_media_id is distinct from old.video_media_id
       or new.video_path is distinct from old.video_path or new.video_poster_path is distinct from old.video_poster_path)
     and exists (select 1 from public.product_media m where m.id = new.video_media_id
       and (m.kind <> 'video' or m.path is distinct from new.video_path or m.poster_path is distinct from new.video_poster_path)) then
    raise exception 'The video of a product must be a video of the media library' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.check_product_media_kinds() from public, anon, authenticated;
create trigger products_media_kinds_check before insert or update of image_media_id, video_media_id, video_path, video_poster_path on public.products
  for each row execute function public.check_product_media_kinds();

-- ---------------------------------------------------------------------------------------------
-- Storage policies
-- ---------------------------------------------------------------------------------------------
-- Upload gate: owner/admin of an active restaurant, and fewer than 200 files in its folder (the admin deletes unused
-- files older than an hour before every upload; the cap keeps a failing client from filling the bucket).
create function public.product_video_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'product-videos' and o.name like p_tenant_id::text || '/%') < 200;
$$;
revoke all on function public.product_video_upload_allowed(uuid) from public, anon;
grant execute on function public.product_video_upload_allowed(uuid) to authenticated;

-- Whether p_name is a video or poster of the media library or of a product; those files cannot be deleted.
create function public.product_video_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.product_media m where m.kind = 'video' and p_name in (m.path, m.poster_path))
    or exists (select 1 from public.products p where p.video_media_id is not null and p_name in (p.video_path, p.video_poster_path));
$$;
revoke all on function public.product_video_in_use(text) from public, anon;
grant execute on function public.product_video_in_use(text) to authenticated;

create policy product_videos_member_select on storage.objects for select to authenticated
  using (public.is_tenant_member(public.product_video_object_tenant(bucket_id, name)));
create policy product_videos_manager_insert on storage.objects for insert to authenticated
  with check (public.product_video_upload_allowed(public.product_video_object_tenant(bucket_id, name)));
create policy product_videos_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.product_video_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.product_video_in_use(name));

-- Raises 22023 unless p_name is an uploaded file of product-videos: a video (MP4, WebM, QuickTime) of at most 50 MB, or
-- a poster (JPEG, WebP) of at most 5 MB.
create function public.product_video_require_file(p_name text) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_meta jsonb; v_poster boolean := p_name like '%-poster.%'; begin
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'product-videos' and o.name = p_name;
  if not found then raise exception 'Upload the file % to Storage first', p_name using errcode = '22023'; end if;
  if v_poster and (coalesce(v_meta ->> 'mimetype', '') not in ('image/jpeg', 'image/webp')
       or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 5242880) then
    raise exception 'Video posters must be JPEG or WebP of at most 5 MB' using errcode = '22023';
  end if;
  if not v_poster and (coalesce(v_meta ->> 'mimetype', '') not in ('video/mp4', 'video/webm', 'video/quicktime')
       or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 52428800) then
    raise exception 'Product videos must be MP4, WebM or QuickTime of at most 50 MB' using errcode = '22023';
  end if;
end $$;
revoke all on function public.product_video_require_file(text) from public, anon, authenticated;

-- A library entry as the RPCs answer it: photos as before, plus kind and, for videos, posterPath and durationMs.
create or replace function public.product_media_json(m public.product_media) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', m.id, 'kind', m.kind, 'path', m.path, 'thumbPath', m.thumb_path, 'posterPath', m.poster_path,
    'durationMs', m.duration_ms, 'width', m.width, 'height', m.height, 'createdAt', m.created_at, 'createdBy', m.created_by);
$$;
revoke all on function public.product_media_json(public.product_media) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- add_product_video_v1(tenant, path, poster_path, width, height, duration_ms, source): adds an uploaded video to the
-- library. p_path <tenant>/<uuid>.<mp4|webm|mov> and p_poster_path <tenant>/<uuid>-poster.<jpg|webp> (same uuid) must
-- already be in the restaurant's folder of product-videos (uploaded with the member's token); width and height are the
-- video's pixels, p_duration_ms its length (1 ms to 60 s). Owners and admins of an active restaurant. The uuid becomes
-- the video's id. Adding the same video again returns it.
-- Returns {"id", "kind": "video", "path", "thumbPath": null, "posterPath", "durationMs", "width", "height", "createdAt", "createdBy"}.
-- ---------------------------------------------------------------------------------------------
create function public.add_product_video_v1(p_tenant_id uuid, p_path text, p_poster_path text, p_width integer, p_height integer,
  p_duration_ms integer, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_media public.product_media; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if public.product_video_object_kind(p_tenant_id, p_path) is distinct from 'video'
     or public.product_video_object_kind(p_tenant_id, p_poster_path) is distinct from 'poster'
     or split_part(p_poster_path, '/', 2) not like split_part(split_part(p_path, '/', 2), '.', 1) || '-poster.%' then
    raise exception 'invalid video name' using errcode = '22023';
  end if;
  if p_width is null or p_height is null or p_width not between 1 and 20000 or p_height not between 1 and 20000 then
    raise exception 'invalid video size' using errcode = '22023';
  end if;
  if p_duration_ms is null or p_duration_ms not between 1 and 60000 then
    raise exception 'Product videos are at most 60 seconds long' using errcode = '22023';
  end if;
  v_id := split_part(split_part(p_path, '/', 2), '.', 1)::uuid;
  select * into v_media from public.product_media m where m.id = v_id;
  if found then
    if v_media.tenant_id <> p_tenant_id or v_media.path <> p_path then raise exception 'invalid video name' using errcode = '22023'; end if;
    return public.product_media_json(v_media);
  end if;
  perform public.product_video_require_file(p_path);
  perform public.product_video_require_file(p_poster_path);
  insert into public.product_media(id, tenant_id, kind, path, poster_path, duration_ms, width, height, created_by)
  values (v_id, p_tenant_id, 'video', p_path, p_poster_path, p_duration_ms, p_width, p_height, auth.uid()) returning * into v_media;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'product_media.added', v_id::text, null, public.product_media_json(v_media));
  return public.product_media_json(v_media);
end $$;
revoke all on function public.add_product_video_v1(uuid, text, text, integer, integer, integer, text) from public, anon;
grant execute on function public.add_product_video_v1(uuid, text, text, integer, integer, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- delete_product_media_v1(tenant, media, source): removes a photo or video from the library, only while no product uses
-- it (23503 otherwise). Owners and admins of an active restaurant. Returns {"id", "kind", "bucket", "deleted": [its
-- files]}; the caller deletes those from that Storage bucket (the database cannot delete Storage files itself).
-- ---------------------------------------------------------------------------------------------
create or replace function public.delete_product_media_v1(p_tenant_id uuid, p_media_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_media public.product_media; v_used integer; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_media from public.product_media m where m.tenant_id = p_tenant_id and m.id = p_media_id for update;
  if not found then raise exception 'photo not found' using errcode = 'P0002'; end if;
  select count(*) into v_used from public.products p
    where p.tenant_id = p_tenant_id and (p.image_media_id = p_media_id or p.video_media_id = p_media_id);
  if v_used > 0 then
    raise exception 'The % is used by % product(s)', case when v_media.kind = 'video' then 'video' else 'photo' end, v_used using errcode = '23503';
  end if;
  delete from public.product_media where id = p_media_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'product_media.deleted', p_media_id::text, public.product_media_json(v_media), null);
  return jsonb_build_object('id', p_media_id, 'kind', v_media.kind,
    'bucket', case when v_media.kind = 'video' then 'product-videos' else 'product-images' end, 'deleted',
    (select coalesce(jsonb_agg(f order by f), '[]'::jsonb) from unnest(array[v_media.path, v_media.thumb_path, v_media.poster_path]) f where f is not null));
end $$;
revoke all on function public.delete_product_media_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_product_media_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- set_product_video_v1(tenant, product, media, source): sets the video of a product to a video of the restaurant's
-- library, or removes it (p_media_id null). Owners and admins of an active restaurant; p_product_id must be a product of
-- the restaurant. Audits a change and returns {"productId", "video": {"mediaId", "path", "posterPath"} or null, "updatedAt"}.
-- The video's files belong to the library entry, so nothing is freed here.
-- ---------------------------------------------------------------------------------------------
create function public.set_product_video_v1(p_tenant_id uuid, p_product_id uuid, p_media_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev jsonb; v_next jsonb; v_updated timestamptz; v_media public.product_media; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select case when p.video_media_id is not null then jsonb_build_object('mediaId', p.video_media_id, 'path', p.video_path,
      'posterPath', p.video_poster_path) end, p.video_updated_at
    into v_prev, v_updated from public.products p
    where p.tenant_id = p_tenant_id and p.id = p_product_id for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  if p_media_id is not null then
    select * into v_media from public.product_media m where m.tenant_id = p_tenant_id and m.id = p_media_id and m.kind = 'video';
    if not found then raise exception 'The video is not in the media library of the restaurant' using errcode = '22023'; end if;
    v_next := jsonb_build_object('mediaId', v_media.id, 'path', v_media.path, 'posterPath', v_media.poster_path);
  end if;
  if v_prev is not distinct from v_next then
    return jsonb_build_object('productId', p_product_id, 'video', v_prev, 'updatedAt', v_updated);
  end if;
  update public.products set video_media_id = v_media.id, video_path = v_media.path, video_poster_path = v_media.poster_path,
      video_updated_at = now()
    where tenant_id = p_tenant_id and id = p_product_id returning video_updated_at into v_updated;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_next is null then 'product.video_removed' else 'product.video_set' end, p_product_id::text,
    case when v_prev is not null then jsonb_build_object('video', v_prev) end,
    case when v_next is not null then jsonb_build_object('video', v_next) end);
  return jsonb_build_object('productId', p_product_id, 'video', v_next, 'updatedAt', v_updated);
end $$;
revoke all on function public.set_product_video_v1(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.set_product_video_v1(uuid, uuid, uuid, text) to authenticated;
