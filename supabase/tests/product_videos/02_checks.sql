-- Product video SQL checks (202611011401). Each block raises on failure and prints PASS on success. Storage files exist
-- only as rows of storage.objects; members write them under their own role with RLS, as the Storage API does.
-- Users: owner A …101, admin A …102, staff A …103, kitchen A …104, owner B …111. Products: Köfte Classic bm.p('01'),
-- Köfte Chili bm.p('02') of A, Wasser B bm.p('91') of B.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- V-01 the bucket is public and stores MP4, WebM, QuickTime (and JPEG/WebP posters) of at most 50 MB; the RPCs are for
-- members only; members read the video columns but never write them directly.
do $$ declare b record; f text; c text; begin
 select * into strict b from storage.buckets where id = 'product-videos';
 assert b.public and b.file_size_limit = 52428800
  and b.allowed_mime_types = array['video/mp4','video/webm','video/quicktime','image/jpeg','image/webp'], 'bucket ' || row_to_json(b)::text;
 foreach f in array array['public.add_product_video_v1(uuid,text,text,integer,integer,integer,text)', 'public.set_product_video_v1(uuid,uuid,uuid,text)',
   'public.delete_product_media_v1(uuid,uuid,text)', 'public.product_video_upload_allowed(uuid)', 'public.product_video_in_use(text)'] loop
  assert not has_function_privilege('anon', f, 'execute'), 'anon may execute ' || f;
  assert has_function_privilege('authenticated', f, 'execute'), 'members may not execute ' || f;
 end loop;
 foreach f in array array['public.product_video_require_file(text)', 'public.guard_product_video_columns()', 'public.check_product_media_kinds()'] loop
  assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'clients may execute ' || f;
 end loop;
 foreach c in array array['video_media_id', 'video_path', 'video_poster_path', 'video_updated_at'] loop
  assert has_column_privilege('anon', 'public.products', c, 'select') and has_column_privilege('authenticated', 'public.products', c, 'select'), 'cannot read ' || c;
 end loop;
 raise notice 'PASS V-01 public bucket (MP4/WebM/QuickTime, posters JPEG/WebP, 50 MB); RPCs for members; video columns readable';
end $$;

-- V-02 object names: <tenant>/<uuid>.<mp4|webm|mov> and <tenant>/<uuid>-poster.<jpg|webp>, in product-videos only.
do $$ declare t uuid := bm.t('a'); begin
 assert public.product_video_object_tenant('product-videos', bm.vf(t, '01')) = t;
 assert public.product_video_object_kind(t, bm.vf(t, '01')) = 'video';
 assert public.product_video_object_kind(t, bm.vf(t, '01', 'mov')) = 'video' and public.product_video_object_kind(t, bm.vf(t, '01', 'webm')) = 'video';
 assert public.product_video_object_kind(t, bm.vp(t, '01')) = 'poster';
 assert public.product_video_object_kind(t, replace(bm.vp(t, '01'), '.jpg', '.webp')) = 'poster';
 assert public.product_video_object_kind(bm.t('b'), bm.vf(t, '01')) is null, 'another restaurant';
 assert public.product_video_object_tenant('product-videos', bm.vf(t, '01', 'avi')) is null, 'avi';
 assert public.product_video_object_tenant('product-videos', replace(bm.vp(t, '01'), '.jpg', '.png')) is null, 'png poster';
 assert public.product_video_object_tenant('product-videos', bm.vf(t, '01', 'jpg')) is null, 'image without -poster';
 assert public.product_video_object_tenant('product-videos', t || '/koefte.mp4') is null, 'free name';
 assert public.product_video_object_tenant('product-images', bm.vf(t, '01')) is null, 'other bucket';
 assert public.product_image_object_tenant('product-images', bm.vf(t, '01')) is null, 'a video is no photo';
 raise notice 'PASS V-02 only <tenant>/<uuid>.mp4|webm|mov and <tenant>/<uuid>-poster.jpg|webp in product-videos belong to a restaurant';
end $$;

-- V-03 uploads: owners and admins into their own restaurant's folder, nobody else; every member lists the folder.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('admin video', bm.vput(bm.vf(bm.t('a'), '01'))), ('admin poster', bm.vput(bm.vp(bm.t('a'), '01'))),
 ('admin mov', bm.vput(bm.vf(bm.t('a'), '02', 'mov'), 'video/quicktime')), ('admin mov poster', bm.vput(bm.vp(bm.t('a'), '02'))),
 ('admin free name', bm.vput(bm.t('a') || '/koefte.mp4')), ('admin other folder', bm.vput(bm.vf(bm.t('b'), '03')));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.vput(bm.vf(bm.t('a'), '05'))), ('staff lists', (select count(*) from storage.objects where bucket_id = 'product-videos')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b into a', bm.vput(bm.vf(bm.t('a'), '05'))), ('owner b video', bm.vput(bm.vf(bm.t('b'), '91'))),
 ('owner b poster', bm.vput(bm.vp(bm.t('b'), '91')));
insert into bm.results values ('owner b lists', (select count(*) from storage.objects where bucket_id = 'product-videos')::text);
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'admin video' = 'ok' and r ->> 'admin poster' = 'ok' and r ->> 'admin mov' = 'ok' and r ->> 'admin mov poster' = 'ok', r::text;
 assert r ->> 'admin free name' = '42501' and r ->> 'admin other folder' = '42501', r::text;
 assert r ->> 'staff' = '42501' and r ->> 'owner b into a' = '42501', r::text;
 assert r ->> 'owner b video' = 'ok' and r ->> 'owner b poster' = 'ok', r::text;
 assert r ->> 'staff lists' = '4' and r ->> 'owner b lists' = '2', 'members list their own folder only: ' || r::text;
 raise notice 'PASS V-03 owners and admins upload videos into their own folder (no free names), staff and other restaurants not; members list only their own folder';
end $$;
truncate bm.results;

-- V-04 add_product_video_v1: owners and admins add their own uploaded video with its poster, 1 ms to 60 s long; every
-- other caller, name, missing file, wrong type or length is refused. Adding the same video again returns it unchanged.
begin;
insert into storage.objects(bucket_id, name, metadata) values
 ('product-videos', bm.vf(bm.t('a'), '11', 'webm'), '{"mimetype":"image/gif","size":1000}'),
 ('product-videos', bm.vp(bm.t('a'), '11'), '{"mimetype":"image/jpeg","size":1000}'),
 ('product-videos', bm.vf(bm.t('a'), '12'), '{"mimetype":"video/mp4","size":52428801}'),
 ('product-videos', bm.vp(bm.t('a'), '12'), '{"mimetype":"image/jpeg","size":1000}'),
 ('product-videos', bm.vf(bm.t('a'), '13'), '{"mimetype":"video/mp4","size":1000}'),
 ('product-videos', bm.vp(bm.t('a'), '13'), '{"mimetype":"image/png","size":1000}');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01')));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('poster of another video', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '02'))),
 ('no poster', bm.vadd(bm.vf(bm.t('a'), '01'), null)),
 ('poster as video', bm.vadd(bm.vp(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'))),
 ('photo name', bm.vadd(bm.f(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'))),
 ('video of b', bm.vadd(bm.vf(bm.t('b'), '91'), bm.vp(bm.t('b'), '91'))),
 ('missing file', bm.vadd(bm.vf(bm.t('a'), '08'), bm.vp(bm.t('a'), '08'))),
 ('gif', bm.vadd(bm.vf(bm.t('a'), '11', 'webm'), bm.vp(bm.t('a'), '11'))),
 ('too large', bm.vadd(bm.vf(bm.t('a'), '12'), bm.vp(bm.t('a'), '12'))),
 ('png poster', bm.vadd(bm.vf(bm.t('a'), '13'), bm.vp(bm.t('a'), '13'))),
 ('too long', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'), 60001)),
 ('no length', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'), 0)),
 ('added', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'), 60000)),
 ('again', bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01'), 60000));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; a jsonb := (r ->> 'added')::jsonb; e record; begin
 assert r ->> 'staff' = 'ERR 42501' and r ->> 'owner b' = 'ERR 42501', r::text;
 foreach k in array array['poster of another video', 'no poster', 'poster as video', 'photo name', 'video of b', 'missing file', 'gif', 'too large', 'png poster', 'too long', 'no length'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert a ->> 'id' = bm.o('01') and a ->> 'kind' = 'video' and a ->> 'path' = bm.vf(bm.t('a'), '01') and a ->> 'posterPath' = bm.vp(bm.t('a'), '01')
  and a -> 'thumbPath' = 'null' and (a ->> 'durationMs')::int = 60000 and (a ->> 'width')::int = 1080 and (a ->> 'height')::int = 1920, a::text;
 assert (r ->> 'again')::jsonb = a, 'adding again: ' || (r ->> 'again');
 select * into strict e from public.tenant_admin_audit_events where action = 'product_media.added' and target = bm.o('01');
 assert e.actor_role = 'admin' and e.source = 'admin_ui' and e.next = a, row_to_json(e)::text;
 raise notice 'PASS V-04 owners/admins add their own uploaded videos with poster (at most 60 s), audited once; every other caller, name, file, type or length refused';
end $$;
rollback;
truncate bm.results;

-- The library for the following checks: video 01 and photo 21 (with thumb) of A, video 91 of B.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
select bm.vadd(bm.vf(bm.t('a'), '01'), bm.vp(bm.t('a'), '01')) \g /dev/null
select bm.put(bm.f(bm.t('a'), '21')) \g /dev/null
select bm.put(bm.f(bm.t('a'), '21', '-thumb')) \g /dev/null
select bm.add(bm.f(bm.t('a'), '21'), bm.f(bm.t('a'), '21', '-thumb')) \g /dev/null
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
select bm.vadd(bm.vf(bm.t('b'), '91'), bm.vp(bm.t('b'), '91'), 15000, bm.t('b')) \g /dev/null
reset role;
do $$ begin
 assert (select count(*) from public.product_media where kind = 'video') = 2 and (select count(*) from public.product_media where kind = 'image' and tenant_id = bm.t('a')) = 1, 'library';
 assert (public.product_media_json(m) ->> 'kind') = 'image' and public.product_media_json(m) -> 'posterPath' = 'null'
  from public.product_media m where m.id = bm.o('21')::uuid;
end $$;

-- V-05 set_product_video_v1: a video of the restaurant's library on a product of the restaurant; staff, other
-- restaurants, photos and foreign videos are refused; a repeat is a no-op; the shop reads the video and its poster; a
-- member cannot write the video columns directly.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.vset(bm.p('01'), bm.o('01'))),
 ('staff direct', bm.try(format('update public.products set video_path = %L where id = %L', bm.vf(bm.t('a'), '01'), bm.p('01'))));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b', bm.vset(bm.p('01'), bm.o('01')));
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values
 ('photo as video', bm.vset(bm.p('01'), bm.o('21'))),
 ('video of b', bm.vset(bm.p('01'), bm.o('91'))),
 ('product of b', bm.vset(bm.p('91'), bm.o('01'))),
 ('owner direct', bm.try(format('update public.products set video_media_id = %L where id = %L', bm.o('01'), bm.p('01')))),
 ('set', bm.vset(bm.p('01'), bm.o('01'))),
 ('repeat', bm.vset(bm.p('01'), bm.o('01'))),
 ('chili shares', bm.vset(bm.p('02'), bm.o('01')));
select bm.as_anon() \g /dev/null
insert into bm.results values ('shop', (select jsonb_build_object('video', video_path, 'poster', video_poster_path) from public.products where id = bm.p('01'))::text);
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); s jsonb := (r ->> 'set')::jsonb; p record; begin
 assert r ->> 'staff' = 'ERR 42501' and r ->> 'owner b' = 'ERR 42501', r::text;
 assert r ->> 'staff direct' = '42501' and r ->> 'owner direct' = '42501', 'direct writes: ' || r::text;
 assert r ->> 'photo as video' = 'ERR 22023' and r ->> 'video of b' = 'ERR 22023' and r ->> 'product of b' = 'ERR P0002', r::text;
 assert s ->> 'productId' = bm.p('01')::text and s -> 'video' = jsonb_build_object('mediaId', bm.o('01'), 'path', bm.vf(bm.t('a'), '01'), 'posterPath', bm.vp(bm.t('a'), '01')), s::text;
 assert (r ->> 'repeat')::jsonb ->> 'updatedAt' = s ->> 'updatedAt', r ->> 'repeat';
 assert (r ->> 'shop')::jsonb = jsonb_build_object('video', bm.vf(bm.t('a'), '01'), 'poster', bm.vp(bm.t('a'), '01')), r ->> 'shop';
 select * into strict p from public.products where id = bm.p('01');
 assert p.video_media_id = bm.o('01')::uuid and p.video_updated_at is not null and p.image_media_id is null, row_to_json(p)::text;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product.video_set' and target = bm.p('01')::text) = 1, 'audited once';
 raise notice 'PASS V-05 video set and audited once (a repeat is a no-op), shared by a second product; the shop reads video and poster; every other caller, photo or foreign video refused';
end $$;
truncate bm.results;

-- V-06 the photo and the video stay apart: a video cannot become a product's photo, a library row keeps its kind's
-- files, and service_role cannot point a product's video at other files.
set role service_role;
do $$ begin
 assert bm.try(format('update public.products set image_media_id = %L, image_crops = %L, image_square_path = %L, image_wide_path = %L, image_small_path = %L where id = %L',
   bm.o('01'), bm.image(bm.t('a'), '01', '02') -> 'crops', bm.f(bm.t('a'), '02', '-square'), bm.f(bm.t('a'), '02', '-wide'), bm.f(bm.t('a'), '02', '-small'), bm.p('02'))) = '23514', 'video as photo';
 assert bm.try(format('update public.products set video_poster_path = %L where id = %L', replace(bm.vp(bm.t('a'), '01'), '.jpg', '.webp'), bm.p('01'))) = '23514', 'other poster';
 assert bm.try(format('update public.products set video_media_id = null where id = %L', bm.p('01'))) = '23514', 'half a video';
 assert bm.try(format('insert into public.product_media(id,tenant_id,kind,path,thumb_path,poster_path,duration_ms,width,height) values (%L,%L,%L,%L,%L,%L,1000,1,1)',
   bm.o('31'), bm.t('a'), 'video', bm.vf(bm.t('a'), '31'), bm.f(bm.t('a'), '31', '-thumb'), bm.vp(bm.t('a'), '31'))) = '23514', 'video with a photo thumb';
 assert bm.try(format('insert into public.product_media(id,tenant_id,kind,path,poster_path,width,height) values (%L,%L,%L,%L,%L,1,1)',
   bm.o('32'), bm.t('a'), 'video', bm.vf(bm.t('a'), '32'), bm.vp(bm.t('a'), '32'))) = '23514', 'video without length';
 assert bm.try(format('insert into public.product_media(id,tenant_id,kind,path,poster_path,duration_ms,width,height) values (%L,%L,%L,%L,%L,1000,1,1)',
   bm.o('33'), bm.t('a'), 'image', bm.f(bm.t('a'), '33'), bm.vp(bm.t('a'), '33'))) = '23514', 'photo with a poster';
 assert bm.try(format('insert into public.product_media(id,tenant_id,kind,path,width,height) values (%L,%L,%L,%L,1,1)',
   bm.o('34'), bm.t('a'), 'audio', bm.f(bm.t('a'), '34'))) = '23514', 'other kind';
 raise notice 'PASS V-06 a video is never a photo (and back), library rows keep their kind''s files, a product''s video is the library entry''s files';
end $$;
reset role;

-- V-07 a video leaves the library only once no product uses it, and then returns its files and bucket; used files cannot
-- be deleted from Storage, freed ones can.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('del used', bm.vdel(bm.vf(bm.t('a'), '01'))), ('drop used', bm.drop(bm.o('01'))),
 ('remove 01', bm.vset(bm.p('01'), null)), ('remove again', bm.vset(bm.p('01'), null)), ('drop still chili', bm.drop(bm.o('01'))),
 ('remove 02', bm.vset(bm.p('02'), null)), ('drop', bm.drop(bm.o('01')));
insert into bm.results values ('del video', bm.vdel(bm.vf(bm.t('a'), '01'))), ('del poster', bm.vdel(bm.vp(bm.t('a'), '01'))),
 ('drop photo', bm.drop(bm.o('21')));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); d jsonb := (r ->> 'drop')::jsonb; begin
 assert r ->> 'del used' = '0' and r ->> 'drop used' = 'ERR 23503' and r ->> 'drop still chili' = 'ERR 23503', r::text;
 assert (r ->> 'remove 01')::jsonb -> 'video' = 'null' and (r ->> 'remove again')::jsonb ->> 'updatedAt' = (r ->> 'remove 01')::jsonb ->> 'updatedAt', r::text;
 assert d = jsonb_build_object('id', bm.o('01'), 'kind', 'video', 'bucket', 'product-videos', 'deleted', jsonb_build_array(bm.vp(bm.t('a'), '01'), bm.vf(bm.t('a'), '01'))), d::text;
 assert (r ->> 'drop photo')::jsonb ->> 'bucket' = 'product-images' and (r ->> 'drop photo')::jsonb -> 'deleted' = jsonb_build_array(bm.f(bm.t('a'), '21', '-thumb'), bm.f(bm.t('a'), '21')), r ->> 'drop photo';
 assert r ->> 'del video' = '1' and r ->> 'del poster' = '1', r::text;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product.video_removed' and tenant_id = bm.t('a')) = 2, 'removals audited';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product_media.deleted' and target = bm.o('01')) = 1, 'deletion audited';
 raise notice 'PASS V-07 a used video stays (library and Storage); once unused it leaves the library with its files and bucket, which can then be deleted; all audited';
end $$;
truncate bm.results;

-- V-08 a suspended restaurant uploads, adds and sets no video; at most 200 video files per restaurant.
begin;
update public.tenants set is_active = false where id = bm.t('b');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('suspended upload', bm.vput(bm.vf(bm.t('b'), '92'))), ('suspended set', bm.vset(bm.p('91'), bm.o('91'), bm.t('b')));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'suspended upload' = '42501' and r ->> 'suspended set' = 'ERR 42501', r::text;
end $$;
rollback;
truncate bm.results;
begin;
insert into storage.objects(bucket_id, name, metadata)
 select 'product-videos', bm.t('a') || '/' || gen_random_uuid() || '.mp4', '{"mimetype":"video/mp4","size":1000}' from generate_series(1, 200 - bm.vfiles(bm.t('a'))::integer);
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
do $$ begin
 assert bm.vput(bm.vf(bm.t('a'), '41')) = '42501', 'uploaded a 201st file';
 raise notice 'PASS V-08 a suspended restaurant cannot upload or set a video; at most 200 video files per restaurant';
end $$;
reset role;
rollback;
