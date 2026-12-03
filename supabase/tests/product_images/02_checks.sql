-- Product photo SQL checks (202610311301). Each block raises on failure and prints PASS on success. Storage files exist
-- only as rows of storage.objects; members write them under their own role with RLS, as the Storage API does.
-- Users: owner A …101, admin A …102, staff A …103, kitchen A …104, owner B …111. Products: Köfte Classic bm.p('01'),
-- Köfte Chili bm.p('02') and the Köfte Menü bm.p('51') of A, Wasser B bm.p('91') of B.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-01 the bucket is public and stores JPEG, PNG and WebP of at most 5 MB; guests reach no RPC; members read the
-- library and the image columns but write neither directly; the RPCs and the policy helpers are open to members only.
do $$ declare b record; f text; c text; begin
 select * into strict b from storage.buckets where id = 'product-images';
 assert b.public and b.file_size_limit = 5242880 and b.allowed_mime_types = array['image/jpeg','image/png','image/webp'], 'bucket ' || row_to_json(b)::text;
 foreach f in array array['public.add_product_media_v1(uuid,text,text,integer,integer,text)', 'public.delete_product_media_v1(uuid,uuid,text)',
   'public.set_product_image_v1(uuid,uuid,jsonb,text)', 'public.product_image_upload_allowed(uuid)', 'public.product_image_in_use(text)'] loop
  assert not has_function_privilege('anon', f, 'execute'), 'anon may execute ' || f;
  assert has_function_privilege('authenticated', f, 'execute'), 'members may not execute ' || f;
 end loop;
 foreach f in array array['public.product_image_require_file(text)', 'public.product_media_json(public.product_media)'] loop
  assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'clients may execute ' || f;
 end loop;
 assert has_table_privilege('authenticated', 'public.product_media', 'select'), 'members cannot read the library';
 assert not has_table_privilege('anon', 'public.product_media', 'select'), 'guests read the library';
 foreach c in array array['insert', 'update', 'delete'] loop
  assert not has_table_privilege('authenticated', 'public.product_media', c) and not has_table_privilege('anon', 'public.product_media', c), 'clients may ' || c || ' the library';
 end loop;
 foreach c in array array['image_media_id', 'image_crops', 'image_square_path', 'image_wide_path', 'image_small_path', 'image_updated_at'] loop
  assert has_column_privilege('anon', 'public.products', c, 'select') and has_column_privilege('authenticated', 'public.products', c, 'select'), 'cannot read ' || c;
 end loop;
 raise notice 'PASS P-01 public bucket (JPEG/PNG/WebP, 5 MB); library read-only for members, closed to guests; image columns readable; RPCs for members';
end $$;

-- P-02 object names: <tenant>/<uuid>.<ext> (a photo), -thumb, -square, -wide and -small of it, in product-images only.
do $$ declare t uuid := bm.t('a'); begin
 assert public.product_image_object_tenant('product-images', bm.f(t, '01')) = t;
 assert public.product_image_object_kind(t, bm.f(t, '01')) = 'photo';
 assert public.product_image_object_kind(t, bm.f(t, '01', '-thumb')) = 'thumb';
 assert public.product_image_object_kind(t, bm.f(t, '01', '-square')) = 'square';
 assert public.product_image_object_kind(t, replace(bm.f(t, '01', '-wide'), '.jpg', '.webp')) = 'wide';
 assert public.product_image_object_kind(t, bm.f(t, '01', '-small')) = 'small';
 assert public.product_image_object_kind(bm.t('b'), bm.f(t, '01')) is null, 'another restaurant';
 assert public.product_image_object_tenant('product-images', replace(bm.f(t, '01'), '.jpg', '.heic')) is null, 'heic';
 assert public.product_image_object_tenant('product-images', replace(bm.f(t, '01'), '.jpg', '.svg')) is null, 'svg';
 assert public.product_image_object_tenant('product-images', bm.f(t, '01', '-card')) is null, 'other crop';
 assert public.product_image_object_tenant('product-images', t || '/koefte.jpg') is null, 'free name';
 assert public.product_image_object_tenant('product-images', t || '/x/' || bm.o('01') || '.jpg') is null, 'subfolder';
 assert public.product_image_object_tenant('menu-banners', bm.f(t, '01')) is null, 'other bucket';
 raise notice 'PASS P-02 only <tenant>/<uuid>[-thumb|-square|-wide|-small].jpg|png|webp in product-images belongs to a restaurant';
end $$;

-- P-03 uploads: owners and admins into their own restaurant's folder, nobody else; every member lists the folder.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('admin photo', bm.put(bm.f(bm.t('a'), '01'))), ('admin thumb', bm.put(bm.f(bm.t('a'), '01', '-thumb'))),
 ('admin square', bm.put(bm.f(bm.t('a'), '02', '-square'))), ('admin wide', bm.put(bm.f(bm.t('a'), '02', '-wide'))),
 ('admin small', bm.put(bm.f(bm.t('a'), '02', '-small'))),
 ('admin free name', bm.put(bm.t('a') || '/koefte.jpg')), ('admin other folder', bm.put(bm.f(bm.t('b'), '03'))),
 ('admin heic', bm.put(replace(bm.f(bm.t('a'), '09'), '.jpg', '.heic'), 'image/heic'));
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('owner png', bm.put(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'), 'image/png'));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.put(bm.f(bm.t('a'), '05'))), ('staff lists', (select count(*) from storage.objects where bucket_id = 'product-images')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000104') \g /dev/null
insert into bm.results values ('kitchen', bm.put(bm.f(bm.t('a'), '05')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b into a', bm.put(bm.f(bm.t('a'), '05'))), ('owner b photo', bm.put(bm.f(bm.t('b'), '91'))),
 ('owner b square', bm.put(bm.f(bm.t('b'), '92', '-square'))), ('owner b wide', bm.put(bm.f(bm.t('b'), '92', '-wide'))),
 ('owner b small', bm.put(bm.f(bm.t('b'), '92', '-small')));
insert into bm.results values ('owner b lists', (select count(*) from storage.objects where bucket_id = 'product-images')::text);
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'admin photo' = 'ok' and r ->> 'admin thumb' = 'ok' and r ->> 'admin square' = 'ok' and r ->> 'admin wide' = 'ok' and r ->> 'admin small' = 'ok' and r ->> 'owner png' = 'ok', r::text;
 assert r ->> 'admin free name' = '42501' and r ->> 'admin other folder' = '42501' and r ->> 'admin heic' = '42501', r::text;
 assert r ->> 'staff' = '42501' and r ->> 'kitchen' = '42501' and r ->> 'owner b into a' = '42501', r::text;
 assert r ->> 'owner b photo' = 'ok' and r ->> 'owner b square' = 'ok' and r ->> 'owner b wide' = 'ok' and r ->> 'owner b small' = 'ok', r::text;
 assert r ->> 'staff lists' = '6' and r ->> 'owner b lists' = '4', 'members list their own folder only: ' || r::text;
 assert bm.files(bm.t('a')) = 6 and bm.files(bm.t('b')) = 4, 'files';
 raise notice 'PASS P-03 owners and admins upload into their own folder (no free names), staff, kitchen and other restaurants not; members list only their own folder';
end $$;
truncate bm.results;

-- P-04 add_product_media_v1: owners and admins add their own uploaded photos with a matching library copy; every other
-- caller, name, missing file or wrong type is refused. Adding the same photo again returns it unchanged.
begin;
insert into storage.objects(bucket_id, name, metadata) values
 ('product-images', bm.f(bm.t('a'), '11'), '{"mimetype":"image/gif","size":1000}'),
 ('product-images', bm.f(bm.t('a'), '12'), '{"mimetype":"image/jpeg","size":5242881}');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb'))),
 ('owner b own', bm.add(bm.f(bm.t('b'), '91'), null, 1200, 1600, bm.t('b')));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('crop as photo', bm.add(bm.f(bm.t('a'), '02', '-square'), null)),
 ('thumb of another photo', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '02', '-thumb'))),
 ('square as thumb', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-square'))),
 ('photo of b', bm.add(bm.f(bm.t('b'), '91'), null)),
 ('missing file', bm.add(bm.f(bm.t('a'), '08'), null)),
 ('missing thumb', bm.add(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'), bm.f(bm.t('a'), '04', '-thumb'))),
 ('gif', bm.add(bm.f(bm.t('a'), '11'), null)), ('too large', bm.add(bm.f(bm.t('a'), '12'), null)),
 ('no size', bm.add(bm.f(bm.t('a'), '01'), null, 0, 3000)),
 ('added', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb'))),
 ('again', bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb'))),
 ('without thumb', bm.add(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'), null, 1080, 1080));
insert into bm.results values ('admin lists', (select count(*) from public.product_media)::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000104') \g /dev/null
insert into bm.results values ('kitchen lists', (select count(*) from public.product_media)::text),
 ('kitchen inserts', bm.try(format('insert into public.product_media(id,tenant_id,path,width,height) values (%L,%L,%L,1,1)', bm.o('05'), bm.t('a'), bm.f(bm.t('a'), '05'))));
select bm.as_anon() \g /dev/null
reset role;
set role anon;
insert into bm.results values ('guest lists', bm.try('select 1 from public.product_media'));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; a jsonb := (r ->> 'added')::jsonb; e record; begin
 assert r ->> 'staff' = 'ERR 42501' and r ->> 'owner b' = 'ERR 42501', r::text;
 foreach k in array array['crop as photo', 'thumb of another photo', 'square as thumb', 'photo of b', 'missing file', 'missing thumb', 'gif', 'too large', 'no size'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert a ->> 'id' = bm.o('01') and a ->> 'path' = bm.f(bm.t('a'), '01') and a ->> 'thumbPath' = bm.f(bm.t('a'), '01', '-thumb')
  and (a ->> 'width')::int = 4000 and (a ->> 'height')::int = 3000 and a ->> 'createdBy' = 'b0a20000-0000-4000-8000-000000000102', a::text;
 assert (r ->> 'again')::jsonb = a, 'adding again: ' || (r ->> 'again');
 assert (r ->> 'without thumb')::jsonb -> 'thumbPath' = 'null', r ->> 'without thumb';
 assert (r ->> 'owner b own')::jsonb ->> 'id' = bm.o('91'), r ->> 'owner b own';
 assert r ->> 'admin lists' = '2' and r ->> 'kitchen lists' = '2', 'members list their own library only: ' || r::text;
 assert r ->> 'kitchen inserts' = '42501' and r ->> 'guest lists' = '42501', r::text;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product_media.added' and tenant_id = bm.t('a')) = 2, 'audited once per photo';
 select * into strict e from public.tenant_admin_audit_events where action = 'product_media.added' and target = bm.o('01');
 assert e.actor_role = 'admin' and e.source = 'admin_ui' and e.previous is null and e.next = a, row_to_json(e)::text;
 raise notice 'PASS P-04 owners/admins add their own uploaded photos (with or without library copy), audited once; every other caller, name, file or type refused';
end $$;
rollback;
truncate bm.results;

-- The library for the following checks: photo 01 (with thumb) of A, photo 91 of B.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
select bm.add(bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '01', '-thumb')) \g /dev/null
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
select bm.add(bm.f(bm.t('b'), '91'), null, 4000, 3000, bm.t('b')) \g /dev/null
select bm.as_anon() \g /dev/null
reset role;

-- P-05 set_product_image_v1 refuses other roles and restaurants, products of others, photos outside the library and
-- every malformed photo: crops outside the photo, of the wrong aspect ratio, swapped, missing or extra keys, missing files.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02')));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('product of b', bm.set(bm.p('91'), bm.image(bm.t('a'), '01', '02'))),
 ('photo of b', bm.set(bm.p('01'), bm.image(bm.t('a'), '91', '02'))),
 ('crops of b', bm.set(bm.p('01'), bm.image(bm.t('b'), '01', '92'))),
 ('not in library', bm.set(bm.p('01'), bm.image(bm.t('a'), '04', '02'))),
 ('missing crop file', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '07'))),
 ('missing small', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || jsonb_build_object('small', bm.f(bm.t('a'), '07', '-small')))),
 ('wide as small', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || jsonb_build_object('small', bm.f(bm.t('a'), '02', '-wide')))),
 ('without small', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') - 'small')),
 ('crop outside', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '02'), '{crops,square,x}', '0.5'))),
 ('square not square', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '02'), '{crops,square}', '{"x":0,"y":0,"w":1,"h":1}'))),
 ('wide not 4:3', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '02'), '{crops,wide}', '{"x":0,"y":0,"w":1,"h":0.5}'))),
 ('empty crop', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '02'), '{crops,wide,h}', '0'))),
 ('crop as text', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '02'), '{crops,wide,x}', '"0"'))),
 ('swapped files', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || jsonb_build_object('square', bm.f(bm.t('a'), '02', '-wide'), 'wide', bm.f(bm.t('a'), '02', '-square')))),
 ('photo as crop', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || jsonb_build_object('square', bm.f(bm.t('a'), '01')))),
 ('extra key', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || '{"background":"blur"}')),
 ('missing crop', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') #- '{crops,wide}')),
 ('media not uuid', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02') || '{"mediaId":"x"}')),
 ('not an object', bm.set(bm.p('01'), '"x"')),
 ('direct update', bm.try(format('update public.products set image_square_path = %L where id = %L', bm.f(bm.t('a'), '02', '-square'), bm.p('01')))),
 ('direct insert', bm.try(format('insert into public.products(tenant_id,name,slug,price_cents,image_media_id) values (%L,''X'',''x'',100,%L)', bm.t('a'), bm.o('01')))),
 ('name still editable', bm.try(format('update public.products set name = ''Köfte Classic'', image_url = ''https://example.invalid/k.jpg'' where id = %L', bm.p('01'))));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; begin
 assert r ->> 'staff' = 'ERR 42501' and r ->> 'owner b' = 'ERR 42501', r::text;
 assert r ->> 'product of b' = 'ERR P0002', r::text;
 foreach k in array array['photo of b', 'crops of b', 'not in library', 'missing crop file', 'missing small', 'wide as small', 'without small', 'crop outside', 'square not square', 'wide not 4:3',
   'empty crop', 'crop as text', 'swapped files', 'photo as crop', 'extra key', 'missing crop', 'media not uuid', 'not an object'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert r ->> 'direct update' = '42501' and r ->> 'direct insert' = '42501', 'members wrote the image columns directly: ' || r::text;
 assert r ->> 'name still editable' = 'ok', 'owners and admins can no longer edit products: ' || r::text;
 assert not exists (select 1 from public.products where image_media_id is not null), 'a photo was set';
 assert not exists (select 1 from public.tenant_admin_audit_events where action like 'product.image%'), 'audited a refusal';
 raise notice 'PASS P-05 only owners/admins set a photo of their own library on their own product, from their own uploaded crops; no direct writes; products stay editable';
end $$;
truncate bm.results;

-- P-06 the admin sets a photo: stored with its crops, audited once, a repeat changes nothing; guests read the two crops
-- of an available product from products (the image_url fallback stays), members too.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('set', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02'))),
 ('repeat', bm.set(bm.p('01'), bm.image(bm.t('a'), '01', '02')));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff reads', (select image_square_path from public.products where id = bm.p('01'))),
 ('staff toggles', bm.try(format('update public.products set is_sold_out = true where id = %L', bm.p('01'))));
select bm.as_anon() \g /dev/null
insert into bm.results values ('shop', (select jsonb_build_object('small', image_small_path, 'wide', image_wide_path, 'url', image_url)
  from public.products where id = bm.p('01'))::text);
reset role;
update public.products set is_sold_out = false where id = bm.p('01');
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); s jsonb := (r ->> 'set')::jsonb; a record; p record; begin
 assert s ->> 'productId' = bm.p('01')::text and s -> 'image' = bm.image(bm.t('a'), '01', '02') and s -> 'replaced' = '[]', s::text;
 assert (r ->> 'repeat')::jsonb -> 'replaced' = '[]' and (r ->> 'repeat')::jsonb ->> 'updatedAt' = s ->> 'updatedAt', r ->> 'repeat';
 select * into strict p from public.products where id = bm.p('01');
 assert p.image_media_id = bm.o('01')::uuid and p.image_crops = bm.image(bm.t('a'), '01', '02') -> 'crops'
  and p.image_square_path = bm.f(bm.t('a'), '02', '-square') and p.image_wide_path = bm.f(bm.t('a'), '02', '-wide')
  and p.image_small_path = bm.f(bm.t('a'), '02', '-small') and p.image_updated_at is not null, row_to_json(p)::text;
 select * into strict a from public.tenant_admin_audit_events where action like 'product.image%';
 assert a.action = 'product.image_set' and a.target = bm.p('01')::text and a.actor_role = 'admin' and a.source = 'admin_ui'
  and a.previous is null and a.next = jsonb_build_object('image', bm.image(bm.t('a'), '01', '02')), row_to_json(a)::text;
 assert r ->> 'staff reads' = bm.f(bm.t('a'), '02', '-square') and r ->> 'staff toggles' = 'ok', r::text;
 assert (r ->> 'shop')::jsonb = jsonb_build_object('small', bm.f(bm.t('a'), '02', '-small'), 'wide', bm.f(bm.t('a'), '02', '-wide'), 'url', 'https://example.invalid/k.jpg'), r ->> 'shop';
 raise notice 'PASS P-06 photo set and audited once (a repeat is a no-op); the shop reads its crops and keeps the image URL fallback; staff still toggle availability';
end $$;
truncate bm.results;

-- P-07 files in use cannot be deleted (the library photo, its copy, the crops a product shows); unused files can, by
-- owners and admins only. A photo a product uses cannot leave the library.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff unused', bm.del(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b unused', bm.del(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png')));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('photo', bm.del(bm.f(bm.t('a'), '01'))), ('thumb', bm.del(bm.f(bm.t('a'), '01', '-thumb'))),
 ('square', bm.del(bm.f(bm.t('a'), '02', '-square'))), ('wide', bm.del(bm.f(bm.t('a'), '02', '-wide'))), ('small', bm.del(bm.f(bm.t('a'), '02', '-small'))),
 ('admin unused', bm.del(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'))),
 ('drop used', bm.drop(bm.o('01'))), ('drop of b', bm.drop(bm.o('91'))), ('drop unknown', bm.drop(bm.o('06')));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff drop', bm.drop(bm.o('01')));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'staff unused' = '0' and r ->> 'owner b unused' = '0', 'staff or another restaurant deleted a file: ' || r::text;
 assert r ->> 'photo' = '0' and r ->> 'thumb' = '0' and r ->> 'square' = '0' and r ->> 'wide' = '0' and r ->> 'small' = '0', 'a file in use was deleted: ' || r::text;
 assert r ->> 'admin unused' = '1', r::text;
 assert r ->> 'drop used' = 'ERR 23503' and r ->> 'drop of b' = 'ERR P0002' and r ->> 'drop unknown' = 'ERR P0002' and r ->> 'staff drop' = 'ERR 42501', r::text;
 assert exists (select 1 from public.product_media where id = bm.o('01')::uuid), 'the used photo left the library';
 assert bm.files(bm.t('a')) = 5, 'files of A';
 raise notice 'PASS P-07 files in use stay; owners/admins delete unused files, staff and other restaurants not; a used photo stays in the library';
end $$;
truncate bm.results;

-- P-08 one photo, several products: a recrop returns the replaced crops only; a second product shares the photo; the
-- photo leaves the library only once no product uses it, and then returns its files, which can be deleted.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('square 2', bm.put(bm.f(bm.t('a'), '22', '-square'))), ('wide 2', bm.put(bm.f(bm.t('a'), '22', '-wide'))),
 ('small 2', bm.put(bm.f(bm.t('a'), '22', '-small'))), ('small 3', bm.put(bm.f(bm.t('a'), '23', '-small'))),
 ('square 3', bm.put(bm.f(bm.t('a'), '23', '-square'))), ('wide 3', bm.put(bm.f(bm.t('a'), '23', '-wide'))),
 ('recrop', bm.set(bm.p('01'), jsonb_set(bm.image(bm.t('a'), '01', '22'), '{crops,square}', '{"x":0,"y":0,"w":0.75,"h":1}'))),
 ('chili shares', bm.set(bm.p('02'), bm.image(bm.t('a'), '01', '23'))),
 ('menu photo', bm.set(bm.p('51'), bm.image(bm.t('a'), '01', '23')));
insert into bm.results values ('drop shared', bm.drop(bm.o('01'))),
 ('remove 01', bm.set(bm.p('01'), null)), ('remove 02', bm.set(bm.p('02'), 'null')), ('drop still menu', bm.drop(bm.o('01'))),
 ('remove 51', bm.set(bm.p('51'), null)), ('drop', bm.drop(bm.o('01')));
insert into bm.results values ('del photo', bm.del(bm.f(bm.t('a'), '01'))), ('del thumb', bm.del(bm.f(bm.t('a'), '01', '-thumb'))),
 ('del square 3', bm.del(bm.f(bm.t('a'), '23', '-square')));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); t uuid := bm.t('a'); begin
 assert r ->> 'square 2' = 'ok' and r ->> 'wide 3' = 'ok', r::text;
 assert (r ->> 'recrop')::jsonb -> 'replaced' = jsonb_build_array(bm.f(t, '02', '-small'), bm.f(t, '02', '-square'), bm.f(t, '02', '-wide')), r ->> 'recrop';
 assert (r ->> 'chili shares')::jsonb -> 'replaced' = '[]' and (r ->> 'menu photo')::jsonb -> 'replaced' = '[]', r::text;
 assert r ->> 'drop shared' = 'ERR 23503' and r ->> 'drop still menu' = 'ERR 23503', r::text;
 assert (r ->> 'remove 01')::jsonb -> 'replaced' = jsonb_build_array(bm.f(t, '22', '-small'), bm.f(t, '22', '-square'), bm.f(t, '22', '-wide'))
  and (r ->> 'remove 01')::jsonb -> 'image' = 'null', r ->> 'remove 01';
 assert (r ->> 'remove 02')::jsonb -> 'replaced' = '[]', 'crops still used by the menu: ' || (r ->> 'remove 02');
 assert (r ->> 'remove 51')::jsonb -> 'replaced' = jsonb_build_array(bm.f(t, '23', '-small'), bm.f(t, '23', '-square'), bm.f(t, '23', '-wide')), r ->> 'remove 51';
 assert (r ->> 'drop')::jsonb = jsonb_build_object('id', bm.o('01'), 'kind', 'image', 'bucket', 'product-images', 'deleted', jsonb_build_array(bm.f(t, '01', '-thumb'), bm.f(t, '01'))), r ->> 'drop';
 assert r ->> 'del photo' = '1' and r ->> 'del thumb' = '1' and r ->> 'del square 3' = '1', r::text;
 assert not exists (select 1 from public.products where image_media_id is not null) and not exists (select 1 from public.product_media where tenant_id = t), 'left over';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product.image_removed' and next is null and previous ? 'image') = 3, 'removal audit';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'product_media.deleted' and next is null and previous ->> 'id' = bm.o('01')) = 1, 'library audit';
 raise notice 'PASS P-08 a recrop returns the replaced crops only, shared crops and photos stay until unused, the library returns its freed files; all audited';
end $$;
truncate bm.results;

-- P-09 a suspended restaurant uploads, adds and sets nothing.
begin;
update public.tenants set is_active = false where id = bm.t('a');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('suspended upload', bm.put(bm.f(bm.t('a'), '32'))),
 ('suspended add', bm.add(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'), null)),
 ('suspended set', bm.set(bm.p('01'), null));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'suspended upload' = '42501' and r ->> 'suspended add' = 'ERR 42501' and r ->> 'suspended set' = 'ERR 42501', r::text;
 raise notice 'PASS P-09 a suspended restaurant cannot upload, add or set a photo';
end $$;
rollback;

-- P-10 at most 1000 files per restaurant.
begin;
insert into storage.objects(bucket_id, name, metadata)
 select 'product-images', bm.t('a') || '/' || gen_random_uuid() || '.jpg', '{"mimetype":"image/jpeg","size":1000}' from generate_series(1, 1000 - bm.files(bm.t('a'))::integer);
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
do $$ begin
 assert bm.put(bm.f(bm.t('a'), '31')) = '42501', 'uploaded a 1001st file';
 raise notice 'PASS P-10 at most 1000 product photo files per restaurant';
end $$;
reset role;
rollback;

-- P-11 service_role writes products directly (e.g. maintenance): the check constraint and the foreign key still refuse
-- an invalid photo or a photo of another restaurant.
set role service_role;
do $$ begin
 assert bm.try($q$update public.products set image_media_id = image_media_id where tenant_id = 'b0a20000-0000-4000-8000-00000000000a'$q$) = 'ok', 'service_role cannot update products';
 assert bm.try($q$update public.products set image_media_id = 'b0a2c000-0000-4000-8000-000000000091' where id = 'b0a20000-0000-4000-8001-000000000001'$q$) = '23514', 'photo without crops stored';
 assert bm.try(format('update public.products set image_media_id = %L, image_crops = %L, image_square_path = %L, image_wide_path = %L, image_small_path = %L where id = %L',
   bm.o('91'), bm.image(bm.t('a'), '91', '02') -> 'crops', bm.f(bm.t('a'), '02', '-square'), bm.f(bm.t('a'), '02', '-wide'), bm.f(bm.t('a'), '02', '-small'), bm.p('01'))) = '23503', 'photo of B on a product of A';
 raise notice 'PASS P-11 service_role updates products; the constraint and the foreign key refuse an invalid photo or one of another restaurant';
end $$;
reset role;
