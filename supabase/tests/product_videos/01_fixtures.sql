-- Product video fixtures, on top of the menu fixtures (../product_bundles/01_fixtures.sql) and the photo fixtures
-- (../product_images/01_fixtures.sql: admin of A, bm.o(nn) object ids, bm.f photo names, bm.try, bm.put, bm.add).
-- Synthetic data only; run in a disposable database without internet access.
\set ON_ERROR_STOP on
-- bm.vf(tenant, nn, ext) is the video <tenant>/<bm.o(nn)>.<ext>, bm.vp(tenant, nn) its poster <tenant>/<bm.o(nn)>-poster.jpg.
create function bm.vf(p_tenant uuid, p_id text, p_ext text default 'mp4') returns text language sql immutable as $$
 select p_tenant || '/' || bm.o(p_id) || '.' || p_ext $$;
create function bm.vp(p_tenant uuid, p_id text) returns text language sql immutable as $$
 select p_tenant || '/' || bm.o(p_id) || '-poster.jpg' $$;
-- Uploads a file to product-videos as whoever is set (as the Storage API does it).
create function bm.vput(p_name text, p_mime text default null, p_size integer default 1000) returns text language sql as $$
 select bm.try(format('insert into storage.objects(bucket_id,name,metadata) values (%L,%L,%L)', 'product-videos', p_name,
  jsonb_build_object('mimetype', coalesce(p_mime, case when p_name like '%-poster.%' then 'image/jpeg' else 'video/mp4' end), 'size', p_size))) $$;
-- Deletes a file of product-videos as whoever is set; the number of files deleted.
create function bm.vdel(p_name text) returns text language plpgsql as $$
declare n integer; begin
 delete from storage.objects where bucket_id = 'product-videos' and name = p_name;
 get diagnostics n = row_count; return n::text;
exception when others then return sqlstate; end $$;
-- The RPCs as whoever is set; the answer, or "ERR <sqlstate>".
create function bm.vadd(p_path text, p_poster text, p_duration integer default 15000, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.add_product_video_v1(p_tenant, p_path, p_poster, 1080, 1920, p_duration, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
create function bm.vset(p_product uuid, p_media text, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.set_product_video_v1(p_tenant, p_product, p_media::uuid, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
create function bm.vfiles(p_tenant uuid) returns bigint language sql as $$
 select count(*) from storage.objects where bucket_id = 'product-videos' and name like p_tenant || '/%' $$;
grant execute on all functions in schema bm to anon, authenticated, service_role;
