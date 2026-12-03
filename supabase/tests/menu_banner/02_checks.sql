-- Menu banner SQL checks (202610231701, 202610241201, 202611011801, 202611032501). Each block raises on failure and prints PASS on success. Storage files exist
-- only as rows of storage.objects; members write them under their own role with RLS, as the Storage API does.
-- Users: owner A …101, admin A …102, staff A …103, kitchen A …104, owner B …111. Menus: Köfte Menü bm.p('51') and
-- Mini Menü bm.p('52') of A, Menü B bm.p('92') of B; bm.p('01') (Köfte Classic) is not a menu.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- bm.o(nn) is the object id b0a2b000-…-0000000000nn; bm.f(tenant, nn, suffix) the object name <tenant>/<id><suffix>.jpg.
create function bm.o(text) returns text language sql immutable as $$ select 'b0a2b000-0000-4000-8000-0000000000' || $1 $$;
create function bm.f(p_tenant uuid, p_id text, p_suffix text default '') returns text language sql immutable as $$
 select p_tenant || '/' || bm.o(p_id) || p_suffix || '.jpg' $$;
-- Runs p_sql as whoever is set and returns 'ok' or the SQLSTATE.
create function bm.try(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return 'ok';
exception when others then return sqlstate; end $$;
-- Uploads a JPEG as whoever is set (an insert into storage.objects, as the Storage API does it).
create function bm.put(p_name text, p_mime text default 'image/jpeg', p_size integer default 1000) returns text language sql as $$
 select bm.try(format('insert into storage.objects(bucket_id,name,metadata) values (%L,%L,%L)', 'menu-banners', p_name,
  jsonb_build_object('mimetype', p_mime, 'size', p_size))) $$;
-- set_menu_banner_v1 as whoever is set; the answer, or "ERR <sqlstate>".
create function bm.set(p_menu uuid, p_banner jsonb, p_tenant uuid default 'b0a20000-0000-4000-8000-00000000000a') returns text language plpgsql as $$
begin return public.set_menu_banner_v1(p_tenant, p_menu, p_banner, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
create function bm.banner_files(p_tenant uuid) returns bigint language sql as $$
 select count(*) from storage.objects where bucket_id = 'menu-banners' and name like p_tenant || '/%' $$;
-- Answers of calls made as a member land in bm.results (../product_bundles/01_fixtures.sql); checks read them back.
grant execute on all functions in schema bm to anon, authenticated, service_role;
grant usage on schema bm to service_role;

-- B-01 the bucket is public and stores JPEG, PNG and WebP of at most 5 MB; guests reach only the shop's menus, members
-- the RPC and the policy helpers, nobody but service_role the check helpers; the banner column only through the RPC.
do $$ declare b record; f text; begin
 select * into strict b from storage.buckets where id = 'menu-banners';
 assert b.public and b.file_size_limit = 5242880 and b.allowed_mime_types = array['image/jpeg','image/png','image/webp'], 'bucket ' || row_to_json(b)::text;
 foreach f in array array['public.set_menu_banner_v1(uuid,uuid,jsonb,text)', 'public.menu_banner_object_tenant(text,text)',
   'public.menu_banner_upload_allowed(uuid)', 'public.menu_banner_in_use(text)'] loop
  assert not has_function_privilege('anon', f, 'execute'), 'anon may execute ' || f;
  assert has_function_privilege('authenticated', f, 'execute'), 'members may not execute ' || f;
 end loop;
 foreach f in array array['public.menu_banner_crop_valid(jsonb)', 'public.menu_banner_valid(uuid,jsonb)', 'public.menu_banner_composition_valid(jsonb)'] loop
  assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'clients may execute ' || f;
  assert has_function_privilege('service_role', f, 'execute'), 'service_role may not execute ' || f;
 end loop;
 assert has_function_privilege('anon', 'public.get_storefront_menus_v1(uuid)', 'execute'), 'guests cannot load the menus';
 assert not has_column_privilege('authenticated', 'public.product_bundles', 'banner', 'update'), 'members may write the banner directly';
 assert not has_column_privilege('anon', 'public.product_bundles', 'banner', 'update'), 'guests may write the banner directly';
 raise notice 'PASS B-01 public bucket (JPEG/PNG/WebP, 5 MB), helpers closed, banner only through set_menu_banner_v1';
end $$;

-- B-02 object names: <tenant>/<uuid>.<ext> (a source) and <tenant>/<uuid>-carousel|card.<ext> (a crop) in menu-banners only.
do $$ declare t uuid := bm.t('a'); begin
 assert public.menu_banner_object_tenant('menu-banners', bm.f(t, '01')) = t;
 assert public.menu_banner_object_tenant('menu-banners', bm.f(t, '01', '-carousel')) = t;
 assert public.menu_banner_object_tenant('menu-banners', bm.f(t, '01', '-card')) = t;
 assert public.menu_banner_object_tenant('menu-banners', replace(bm.f(t, '01'), '.jpg', '.webp')) = t;
 assert public.menu_banner_object_tenant('menu-banners', replace(bm.f(t, '01'), '.jpg', '.svg')) is null, 'svg';
 assert public.menu_banner_object_tenant('menu-banners', replace(bm.f(t, '01'), '.jpg', '.gif')) is null, 'gif';
 assert public.menu_banner_object_tenant('menu-banners', bm.f(t, '01', '-hero')) is null, 'other preset';
 assert public.menu_banner_object_tenant('menu-banners', t || '/banner.jpg') is null, 'free name';
 assert public.menu_banner_object_tenant('menu-banners', t || '/x/' || bm.o('01') || '.jpg') is null, 'subfolder';
 assert public.menu_banner_object_tenant('tenant-logos', bm.f(t, '01')) is null, 'other bucket';
 raise notice 'PASS B-02 only <tenant>/<uuid>[-carousel|-card].jpg|png|webp in menu-banners belongs to a restaurant';
end $$;

-- B-03 uploads: owners and admins into their own restaurant's folder, nobody else; every member lists the folder.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('admin source', bm.put(bm.f(bm.t('a'), '01'))), ('admin carousel', bm.put(bm.f(bm.t('a'), '02', '-carousel'))),
 ('admin card', bm.put(bm.f(bm.t('a'), '02', '-card'))), ('admin free name', bm.put(bm.t('a') || '/banner.jpg')),
 ('admin other folder', bm.put(bm.f(bm.t('b'), '03')));
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('owner png', bm.put(replace(bm.f(bm.t('a'), '04'), '.jpg', '.png'), 'image/png'));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.put(bm.f(bm.t('a'), '05'))), ('staff lists', (select count(*) from storage.objects where bucket_id = 'menu-banners')::text);
select bm.as_user('b0a20000-0000-4000-8000-000000000104') \g /dev/null
insert into bm.results values ('kitchen', bm.put(bm.f(bm.t('a'), '05')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b into a', bm.put(bm.f(bm.t('a'), '05'))), ('owner b source', bm.put(bm.f(bm.t('b'), '91'))),
 ('owner b carousel', bm.put(bm.f(bm.t('b'), '92', '-carousel'))), ('owner b card', bm.put(bm.f(bm.t('b'), '92', '-card')));
insert into bm.results values ('owner b lists', (select count(*) from storage.objects where bucket_id = 'menu-banners')::text);
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'admin source' = 'ok' and r ->> 'admin carousel' = 'ok' and r ->> 'admin card' = 'ok' and r ->> 'owner png' = 'ok', r::text;
 assert r ->> 'admin free name' = '42501' and r ->> 'admin other folder' = '42501', r::text;
 assert r ->> 'staff' = '42501' and r ->> 'kitchen' = '42501' and r ->> 'owner b into a' = '42501', r::text;
 assert r ->> 'owner b source' = 'ok' and r ->> 'owner b carousel' = 'ok' and r ->> 'owner b card' = 'ok', r::text;
 assert r ->> 'staff lists' = '4' and r ->> 'owner b lists' = '3', 'members list their own folder only: ' || r::text;
 assert bm.banner_files(bm.t('a')) = 4 and bm.banner_files(bm.t('b')) = 3, 'files';
 raise notice 'PASS B-03 owners and admins upload into their own folder (no free names), staff, kitchen and other restaurants not; members list only their own folder';
end $$;
truncate bm.results;

-- B-04 set_menu_banner_v1 refuses other roles and restaurants, menus of others, plain products and every malformed banner.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02'))));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('owner b', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02'))));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('files of b', bm.set(bm.p('51'), bm.banner(bm.t('b'), bm.o('91'), bm.o('92')))),
 ('missing file', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('09'), bm.o('02')))),
 ('menu of b', bm.set(bm.p('92'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')))),
 ('plain product', bm.set(bm.p('01'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')))),
 ('crop outside', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('02')), '{crops,card,x}', '0.5'))),
 ('empty crop', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('02')), '{crops,carousel,h}', '0'))),
 ('crop as text', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('02')), '{crops,carousel,x}', '"0"'))),
 ('swapped crops', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')) || jsonb_build_object('carousel', bm.f(bm.t('a'), '02', '-card'), 'card', bm.f(bm.t('a'), '02', '-carousel')))),
 ('crop as source', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')) || jsonb_build_object('source', bm.f(bm.t('a'), '02', '-card')))),
 ('extra key', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')) || '{"hero":null}')),
 ('missing crop', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')) #- '{crops,card}')),
 ('not an object', bm.set(bm.p('51'), '"x"'));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; begin
 assert r ->> 'staff' = 'ERR 42501' and r ->> 'owner b' = 'ERR 42501', r::text;
 assert r ->> 'menu of b' = 'ERR P0002' and r ->> 'plain product' = 'ERR P0002', r::text;
 foreach k in array array['files of b', 'missing file', 'crop outside', 'empty crop', 'crop as text', 'swapped crops', 'crop as source', 'extra key', 'missing crop', 'not an object'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert not exists (select 1 from public.product_bundles where banner is not null), 'a banner was set';
 assert not exists (select 1 from public.tenant_admin_audit_events where action like 'bundle.banner%'), 'audited a refusal';
 raise notice 'PASS B-04 only owners/admins of the restaurant set a banner of its own menu, from its own uploaded files, with valid crops';
end $$;
truncate bm.results;

-- B-05 a banner of uploaded JPEG/PNG/WebP files up to 5 MB only: the bucket's limits apply to the RPC too.
begin;
insert into storage.objects(bucket_id, name, metadata) values
 ('menu-banners', bm.f(bm.t('a'), '11'), '{"mimetype":"image/gif","size":1000}'),
 ('menu-banners', bm.f(bm.t('a'), '12'), '{"mimetype":"image/jpeg","size":5242881}');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('gif', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('11'), bm.o('02')))),
 ('too large', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('12'), bm.o('02'))));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'gif' = 'ERR 22023' and r ->> 'too large' = 'ERR 22023', r::text;
 raise notice 'PASS B-05 the RPC refuses files of another type or over 5 MB';
end $$;
rollback;

-- B-06 the admin sets a banner: stored with its crops, audited once, a repeat changes nothing; the shop's menus carry
-- the two crops (no source, no crop fractions), menus without a banner null.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('set', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02')))),
 ('repeat', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02'))));
select bm.as_anon() \g /dev/null
insert into bm.results values ('shop', public.get_storefront_menus_v1(bm.t('a'))::text), ('shop b', public.get_storefront_menus_v1(bm.t('b'))::text);
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); s jsonb := (r ->> 'set')::jsonb; shop jsonb := (r ->> 'shop')::jsonb;
  a record; begin
 assert s ->> 'productId' = bm.p('51')::text and s -> 'banner' = bm.banner(bm.t('a'), bm.o('01'), bm.o('02')) and s -> 'replaced' = '[]', s::text;
 assert (r ->> 'repeat')::jsonb -> 'replaced' = '[]' and (r ->> 'repeat')::jsonb ->> 'updatedAt' = s ->> 'updatedAt', r ->> 'repeat';
 assert (select banner from public.product_bundles where product_id = bm.p('51')) = bm.banner(bm.t('a'), bm.o('01'), bm.o('02')), 'stored';
 select * into strict a from public.tenant_admin_audit_events where action like 'bundle.banner%';
 assert a.action = 'bundle.banner_set' and a.target = bm.p('51')::text and a.actor_role = 'admin' and a.source = 'admin_ui'
  and a.previous is null and a.next = jsonb_build_object('banner', bm.banner(bm.t('a'), bm.o('01'), bm.o('02'))), row_to_json(a)::text;
 assert (select x -> 'banner' from jsonb_array_elements(shop) x where x ->> 'productId' = bm.p('51')::text)
  = jsonb_build_object('carousel', bm.f(bm.t('a'), '02', '-carousel'), 'card', bm.f(bm.t('a'), '02', '-card')), shop::text;
 assert (select x -> 'banner' from jsonb_array_elements(shop) x where x ->> 'productId' = bm.p('52')::text) = 'null', 'Mini Menü without banner';
 assert (select x -> 'offer' from jsonb_array_elements(shop) x where x ->> 'productId' = bm.p('51')::text) is not null, 'offer kept';
 assert (select bool_and(x -> 'banner' = 'null') from jsonb_array_elements((r ->> 'shop b')::jsonb) x), 'tenant B unaffected';
 raise notice 'PASS B-06 banner set and audited once (a repeat is a no-op); the shop gets the carousel and card crops, null without a banner';
end $$;
truncate bm.results;

-- B-07 files of a menu's banner cannot be deleted; unused files can, by owners and admins only.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
delete from storage.objects where bucket_id = 'menu-banners' and name = replace(bm.f(bm.t('a'), '04'), '.jpg', '.png');
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
delete from storage.objects where bucket_id = 'menu-banners' and name = replace(bm.f(bm.t('a'), '04'), '.jpg', '.png');
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
delete from storage.objects where bucket_id = 'menu-banners' and name in (bm.f(bm.t('a'), '01'), bm.f(bm.t('a'), '02', '-card'));
insert into bm.results values ('after in use', bm.banner_files(bm.t('a'))::text);
delete from storage.objects where bucket_id = 'menu-banners' and name = replace(bm.f(bm.t('a'), '04'), '.jpg', '.png');
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'after in use' = '4', 'staff, another owner or the admin deleted a file: ' || r::text;
 assert bm.banner_files(bm.t('a')) = 3, 'the admin could not delete the unused file';
 raise notice 'PASS B-07 a banner''s files cannot be deleted; owners/admins delete unused files, staff and other restaurants not';
end $$;
truncate bm.results;

-- B-08 a new crop replaces the old crop files (returned for deletion, the kept source not); a file another menu still
-- uses is never returned; removing a banner returns its files and is audited.
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('carousel 2', bm.put(bm.f(bm.t('a'), '22', '-carousel'))), ('card 2', bm.put(bm.f(bm.t('a'), '22', '-card'))),
 ('recrop', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('22')), '{crops,card}', '{"x":0,"y":0,"w":0.75,"h":1}'))),
 ('mini shares', bm.set(bm.p('52'), bm.banner(bm.t('a'), bm.o('01'), bm.o('22'))));
insert into bm.results values ('remove 51', bm.set(bm.p('51'), null)), ('remove 52', bm.set(bm.p('52'), 'null'));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); t uuid := bm.t('a'); begin
 assert r ->> 'carousel 2' = 'ok' and r ->> 'card 2' = 'ok', r::text;
 assert (r ->> 'recrop')::jsonb -> 'replaced' = jsonb_build_array(bm.f(t, '02', '-card'), bm.f(t, '02', '-carousel')), r ->> 'recrop';
 assert (r ->> 'mini shares')::jsonb -> 'replaced' = '[]', r ->> 'mini shares';
 assert (r ->> 'remove 51')::jsonb -> 'replaced' = '[]' and (r ->> 'remove 51')::jsonb -> 'banner' = 'null', 'files still used by the Mini Menü: ' || (r ->> 'remove 51');
 assert (r ->> 'remove 52')::jsonb -> 'replaced' = jsonb_build_array(bm.f(t, '01'), bm.f(t, '22', '-card'), bm.f(t, '22', '-carousel')), r ->> 'remove 52';
 assert not exists (select 1 from public.product_bundles where banner is not null), 'banners left';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'bundle.banner_removed' and next is null and previous ? 'banner') = 2, 'removal audit';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'bundle.banner_set' and actor_role = 'owner') = 2, 'owner audit';
 raise notice 'PASS B-08 a recrop returns the replaced crop files only, shared files stay, removing returns the unused files; all audited';
end $$;
truncate bm.results;

-- B-09 a suspended restaurant uploads and sets nothing.
begin;
update public.tenants set is_active = false where id = bm.t('a');
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('suspended upload', bm.put(bm.f(bm.t('a'), '32'))),
 ('suspended set', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('22'))));
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); begin
 assert r ->> 'suspended upload' = '42501' and r ->> 'suspended set' = 'ERR 42501', r::text;
 raise notice 'PASS B-09 a suspended restaurant cannot upload or set a banner';
end $$;
rollback;

-- B-10 at most 60 files per restaurant.
begin;
insert into storage.objects(bucket_id, name, metadata)
 select 'menu-banners', bm.t('a') || '/' || gen_random_uuid() || '.jpg', '{"mimetype":"image/jpeg","size":1000}' from generate_series(1, 60 - bm.banner_files(bm.t('a'))::integer);
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
do $$ begin
 assert bm.put(bm.f(bm.t('a'), '31')) = '42501', 'uploaded a 61st file';
 raise notice 'PASS B-10 at most 60 banner files per restaurant';
end $$;
reset role;
rollback;

-- B-11 service_role writes product_bundles directly (e.g. maintenance): the check constraint runs for it and still
-- refuses an invalid banner.
set role service_role;
do $$ begin
 assert bm.try($q$update public.product_bundles set banner = banner where tenant_id = 'b0a20000-0000-4000-8000-00000000000a'$q$) = 'ok', 'service_role cannot update menus';
 assert bm.try($q$update public.product_bundles set banner = '{"source":"x"}' where product_id = 'b0a20000-0000-4000-8001-000000000051'$q$) = '23514', 'invalid banner stored';
 raise notice 'PASS B-11 service_role updates menus; the constraint refuses an invalid banner for it too';
end $$;
reset role;

-- B-12 (202610241201) a crop zoomed out down to the whole image (a 16:9 banner on the 4:3 card) with the background of
-- the uncovered area (blur or #rrggbb); never zoomed out further, never cutting the image where the crop is larger.
begin;
truncate bm.results;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values
 ('contain blur', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('22')), '{crops,card}', '{"x":0,"y":-0.1666667,"w":1,"h":1.3333333}') || '{"background":"blur"}')),
 ('contain colour', bm.set(bm.p('52'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('22')), '{crops,card}', '{"x":-0.2,"y":0,"w":1.4,"h":1}') || '{"background":"#1a2b3c"}')),
 ('beyond contain', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('22')), '{crops,card}', '{"x":-0.1,"y":-0.1,"w":1.2,"h":1.2}'))),
 ('cut image', bm.set(bm.p('51'), jsonb_set(bm.banner(bm.t('a'), bm.o('01'), bm.o('22')), '{crops,card}', '{"x":0.1,"y":-0.1,"w":1,"h":1.2}'))),
 ('bad colour', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('22')) || '{"background":"red"}')),
 ('colour as number', bm.set(bm.p('51'), bm.banner(bm.t('a'), bm.o('01'), bm.o('22')) || '{"background":1}'));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; begin
 assert (r ->> 'contain blur')::jsonb -> 'banner' ->> 'background' = 'blur', r ->> 'contain blur';
 assert (select banner -> 'crops' -> 'card' ->> 'y' from public.product_bundles where product_id = bm.p('51')) = '-0.1666667', 'contained crop stored';
 assert (select banner ->> 'background' from public.product_bundles where product_id = bm.p('52')) = '#1a2b3c', r ->> 'contain colour';
 foreach k in array array['beyond contain', 'cut image', 'bad colour', 'colour as number'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 raise notice 'PASS B-12 crops zoomed out down to the whole image with a blur or colour background; further out or cutting the image refused';
end $$;
rollback;

-- B-13 (202611011801) a banner composed from product photos: the composition is stored with the banner and audited
-- (composition.template); its photos must be products of the restaurant with a photo (no product without one, no product
-- of another restaurant, no free id); the one layout ("red", no other template), its palette, title, badge, date and the
-- number of photos are checked; a composed banner has no background.
begin;
truncate bm.results;
-- Köfte Classic and Pommes of A and Wasser B of B get a photo of their restaurant's media library; Köfte Chili has none.
insert into public.product_media(id, tenant_id, path, width, height) values
 ('b0a2c000-0000-4000-8000-000000000001', bm.t('a'), bm.t('a') || '/b0a2c000-0000-4000-8000-000000000001.jpg', 800, 800),
 ('b0a2c000-0000-4000-8000-000000000002', bm.t('b'), bm.t('b') || '/b0a2c000-0000-4000-8000-000000000002.jpg', 800, 800);
update public.products p set image_media_id = m.id,
  image_crops = '{"square":{"x":0,"y":0,"w":1,"h":1},"wide":{"x":0,"y":0.125,"w":1,"h":0.75}}',
  image_square_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-square.webp',
  image_wide_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-wide.webp',
  image_small_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-small.webp'
 from public.product_media m where m.tenant_id = p.tenant_id and p.id in (bm.p('01'), bm.p('11'), bm.p('91'));
create function bm.composed(p_photos jsonb, p_extra jsonb default '{}') returns jsonb language sql immutable as $$
 select (bm.banner('b0a20000-0000-4000-8000-00000000000a', bm.o('41'), bm.o('42')) - 'crops')
  || jsonb_build_object('crops', '{"carousel":{"x":0,"y":0,"w":1,"h":1},"card":{"x":0,"y":-0.1666667,"w":1,"h":1.3333333}}'::jsonb,
   'composition', jsonb_build_object('template', 'red', 'color', '#d92423', 'title', 'Köfte-Duo', 'badge', 'Für zwei', 'showSaving', true,
    'validUntil', '2026-12-31', 'photos', p_photos, 'priceCents', 1150, 'singleCents', null) || p_extra) $$;
grant execute on function bm.composed(jsonb, jsonb) to authenticated;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('src', bm.put(bm.f(bm.t('a'), '41'))), ('car', bm.put(bm.f(bm.t('a'), '42', '-carousel'))), ('crd', bm.put(bm.f(bm.t('a'), '42', '-card')));
insert into bm.results values
 ('composed', bm.set(bm.p('51'), bm.composed(jsonb_build_array(bm.p('01'), bm.p('11'))))),
 ('no photo', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('02'))))),
 ('foreign product', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('91'))))),
 ('unknown id', bm.set(bm.p('52'), bm.composed(jsonb_build_array('b0a20000-0000-4000-8001-000000000099')))),
 ('address', bm.set(bm.p('52'), bm.composed('["https://stock.example/koefte.jpg"]'))),
 ('no photos', bm.set(bm.p('52'), bm.composed('[]'))),
 ('five photos', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01'), bm.p('11'), bm.p('02'), bm.p('03'), bm.p('12'))))),
 ('twice', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01'), bm.p('01'))))),
 ('template', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"template":"gold"}'))),
 ('palette', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"color":"#fbf1dc"}'))),
 ('free colour', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"color":"#123456"}'))),
 ('long title', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"title":"Das große Köfte-Familienmenü"}'))),
 ('blank title', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"title":"  "}'))),
 ('long badge', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"badge":"Für die ganze Familie"}'))),
 ('no such day', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"validUntil":"2026-02-30"}'))),
 ('date format', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"validUntil":"31.12.2026"}'))),
 ('negative price', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"priceCents":-1}'))),
 ('fractional price', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"priceCents":11.5}'))),
 ('price as text', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"priceCents":"1150"}'))),
 ('no price', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"priceCents":null}'))),
 ('negative saving', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"singleCents":-5}'))),
 ('extra key', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"prompt":"make it pop"}'))),
 ('with background', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01'))) || '{"background":"blur"}')),
 ('paper', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"template":"paper","color":"#fbf1dc"}'))),
 ('ink', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('01')), '{"template":"ink","color":"#121212"}'))),
 ('green', bm.set(bm.p('52'), bm.composed(jsonb_build_array(bm.p('11')), '{"color":"#1e6b46","validUntil":null,"badge":"","showSaving":false,"singleCents":1250}')));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); a record; k text; begin
 assert r ->> 'src' = 'ok' and r ->> 'car' = 'ok' and r ->> 'crd' = 'ok', r::text;
 assert (r ->> 'composed')::jsonb -> 'banner' -> 'composition' ->> 'template' = 'red', r ->> 'composed';
 assert (select banner -> 'composition' -> 'photos' from public.product_bundles where product_id = bm.p('51')) = jsonb_build_array(bm.p('01'), bm.p('11')), 'stored';
 select * into strict a from public.tenant_admin_audit_events where action = 'bundle.banner_set' and target = bm.p('51')::text and next -> 'banner' ? 'composition';
 assert a.next -> 'banner' -> 'composition' ->> 'template' = 'red' and a.source = 'admin_ui' and a.actor_role = 'admin', row_to_json(a)::text;
 foreach k in array array['no photo', 'foreign product', 'unknown id', 'address', 'no photos', 'five photos', 'twice', 'template', 'palette',
   'free colour', 'long title', 'blank title', 'long badge', 'no such day', 'date format', 'negative price', 'fractional price', 'price as text',
   'no price', 'negative saving', 'extra key', 'with background', 'paper', 'ink'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert (r ->> 'green')::jsonb -> 'banner' -> 'composition' ->> 'color' = '#1e6b46', r ->> 'green';
 assert (r ->> 'green')::jsonb -> 'banner' -> 'composition' -> 'singleCents' = '1250', 'the drawn prices are stored: ' || (r ->> 'green');
 assert public.menu_banner_valid(bm.t('a'), bm.banner(bm.t('a'), bm.o('01'), bm.o('02'))), 'an uploaded banner stays valid';
 raise notice 'PASS B-13 composed banner stored and audited with composition.template; only own product photos, palette and texts checked';
end $$;

-- B-14 the shop hides a composed banner after its last day (the restaurant's local date) and keeps the menu; without an
-- end date it stays. Both banners carry the menu's current price, as when published.
update public.product_bundles b set banner = jsonb_set(jsonb_set(banner, '{composition,singleCents}', 'null'), '{composition,priceCents}',
  coalesce(public.menu_offer(public.product_menu_config(b.tenant_id, b.product_id)) -> 'priceCents', '-1'))
 where product_id in (bm.p('51'), bm.p('52'));
set role anon;
insert into bm.results values ('shop valid', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
update public.product_bundles set banner = jsonb_set(banner, '{composition,validUntil}', to_jsonb(((now() at time zone 'Europe/Berlin')::date - 1)::text))
 where product_id = bm.p('51');
update public.product_bundles set banner = jsonb_set(banner, '{composition,validUntil}', to_jsonb(((now() at time zone 'Europe/Berlin')::date)::text))
 where product_id = bm.p('52');
set role anon;
insert into bm.results values ('shop expired', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
-- The earliest calendar day on earth (UTC-11) is always before the latest (UTC+14): the restaurant's zone decides.
update public.product_bundles set banner = jsonb_set(banner, '{composition,validUntil}', to_jsonb(((now() at time zone 'Pacific/Pago_Pago')::date)::text))
 where product_id = bm.p('52');
update public.tenants set timezone = 'Pacific/Kiritimati' where id = bm.t('a');
set role anon;
insert into bm.results values ('shop zone late', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
update public.tenants set timezone = 'Pacific/Pago_Pago' where id = bm.t('a');
set role anon;
insert into bm.results values ('shop zone early', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results);
  menu text := bm.p('51')::text; mini text := bm.p('52')::text;
  b51 jsonb; b52 jsonb; begin
 select x -> 'banner' into b51 from jsonb_array_elements((r ->> 'shop valid')::jsonb) x where x ->> 'productId' = menu;
 select x -> 'banner' into b52 from jsonb_array_elements((r ->> 'shop valid')::jsonb) x where x ->> 'productId' = mini;
 assert b51 = jsonb_build_object('carousel', bm.f(bm.t('a'), '42', '-carousel'), 'card', bm.f(bm.t('a'), '42', '-card')), b51::text;
 assert b52 = jsonb_build_object('carousel', bm.f(bm.t('a'), '42', '-carousel'), 'card', bm.f(bm.t('a'), '42', '-card')), 'no end date: ' || b52::text;
 select x -> 'banner' into b51 from jsonb_array_elements((r ->> 'shop expired')::jsonb) x where x ->> 'productId' = menu;
 select x -> 'banner' into b52 from jsonb_array_elements((r ->> 'shop expired')::jsonb) x where x ->> 'productId' = mini;
 assert b51 = 'null', 'expired yesterday: ' || b51::text;
 assert b52 ->> 'carousel' is not null, 'shown on its last day: ' || coalesce(b52::text, 'missing');
 assert (select count(*) from jsonb_array_elements((r ->> 'shop expired')::jsonb) x where x ->> 'productId' = menu) = 1, 'the menu stays';
 select x -> 'banner' into b52 from jsonb_array_elements((r ->> 'shop zone late')::jsonb) x where x ->> 'productId' = mini;
 assert b52 = 'null', 'past its day in the restaurant''s time zone: ' || b52::text;
 select x -> 'banner' into b52 from jsonb_array_elements((r ->> 'shop zone early')::jsonb) x where x ->> 'productId' = mini;
 assert b52 ->> 'carousel' is not null, 'still its day in the restaurant''s time zone: ' || coalesce(b52::text, 'missing');
 raise notice 'PASS B-14 the shop hides a banner after validUntil in the restaurant''s time zone, the menu stays';
end $$;

-- B-16 the shop shows a composed banner only while the menu's offer has the prices drawn into it: the same price is
-- shown, a changed menu price or a different "statt" sum hides the banner (the menu stays); no "statt" sum drawn, only
-- the price counts.
truncate bm.results;
update public.product_bundles b set banner = jsonb_set(jsonb_set(jsonb_set(banner, '{composition,validUntil}', 'null'),
  '{composition,priceCents}', public.menu_offer(public.product_menu_config(b.tenant_id, b.product_id)) -> 'priceCents'),
  '{composition,singleCents}', public.menu_offer(public.product_menu_config(b.tenant_id, b.product_id)) -> 'singleCents')
 where product_id = bm.p('51');
set role anon;
insert into bm.results values ('same price', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
update public.products set price_cents = price_cents + 100 where id = bm.p('51');
set role anon;
insert into bm.results values ('menu price changed', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
update public.products set price_cents = price_cents - 100 where id = bm.p('51');
update public.product_bundles set banner = jsonb_set(banner, '{composition,singleCents}', to_jsonb((banner -> 'composition' ->> 'singleCents')::integer + 1))
 where product_id = bm.p('51');
set role anon;
insert into bm.results values ('statt differs', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
update public.product_bundles set banner = jsonb_set(banner, '{composition,singleCents}', 'null') where product_id = bm.p('51');
set role anon;
insert into bm.results values ('no statt drawn', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); menu text := bm.p('51')::text; m jsonb; stored jsonb; begin
 stored := (select banner -> 'composition' from public.product_bundles where product_id = bm.p('51'));
 select x into m from jsonb_array_elements((r ->> 'same price')::jsonb) x where x ->> 'productId' = menu;
 assert m -> 'banner' ->> 'carousel' is not null and m -> 'offer' -> 'priceCents' = stored -> 'priceCents', 'same price: ' || coalesce(m::text, 'missing');
 select x into m from jsonb_array_elements((r ->> 'menu price changed')::jsonb) x where x ->> 'productId' = menu;
 assert m is not null, 'the menu stays';
 assert m -> 'offer' -> 'priceCents' <> stored -> 'priceCents', 'the offer changed: ' || m::text;
 assert m -> 'banner' = 'null', 'menu price changed: ' || (m -> 'banner')::text;
 select x into m from jsonb_array_elements((r ->> 'statt differs')::jsonb) x where x ->> 'productId' = menu;
 assert m -> 'banner' = 'null', 'statt differs: ' || (m -> 'banner')::text;
 select x into m from jsonb_array_elements((r ->> 'no statt drawn')::jsonb) x where x ->> 'productId' = menu;
 assert m -> 'banner' ->> 'carousel' is not null, 'no statt drawn: ' || coalesce((m -> 'banner')::text, 'missing');
 raise notice 'PASS B-16 the shop shows a composed banner only while the offer has its drawn prices; the menu stays';
end $$;
rollback;

-- B-15 get_menu_offers_v1: owners and admins get the shop's offer of a menu that is not in the shop (the price a banner
-- prints); staff, other restaurants and guests are refused; once the menu is in the shop the shop shows the same offer.
begin;
truncate bm.results;
update public.products set is_available = false where id = bm.p('51');
create function bm.offers(p_tenant uuid) returns text language plpgsql as $$
begin return public.get_menu_offers_v1(p_tenant, 'admin_ui')::text;
exception when others then return 'ERR ' || sqlstate; end $$;
grant execute on function bm.offers(uuid) to anon, authenticated;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000101') \g /dev/null
insert into bm.results values ('owner', bm.offers(bm.t('a')));
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('admin', bm.offers(bm.t('a')));
select bm.as_user('b0a20000-0000-4000-8000-000000000103') \g /dev/null
insert into bm.results values ('staff', bm.offers(bm.t('a')));
select bm.as_user('b0a20000-0000-4000-8000-000000000111') \g /dev/null
insert into bm.results values ('other restaurant', bm.offers(bm.t('a')));
select bm.as_anon() \g /dev/null
reset role;
set role anon;
insert into bm.results values ('guest', bm.offers(bm.t('a')));
reset role;
update public.products set is_available = true where id = bm.p('51');
set role anon;
insert into bm.results values ('shop', public.get_storefront_menus_v1(bm.t('a'))::text);
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); k text; offline jsonb; live jsonb; begin
 select x -> 'offer' into offline from jsonb_array_elements((r ->> 'owner')::jsonb) x where x ->> 'productId' = bm.p('51')::text;
 assert offline ? 'priceCents' and offline ? 'singleCents', 'offer of a menu not in the shop: ' || coalesce(offline::text, 'missing');
 assert (r ->> 'admin')::jsonb = (r ->> 'owner')::jsonb, r ->> 'admin';
 assert not exists (select 1 from jsonb_array_elements((r ->> 'owner')::jsonb) x where x ->> 'productId' = bm.p('92')::text), 'only menus of the restaurant';
 foreach k in array array['staff', 'other restaurant', 'guest'] loop
  assert r ->> k = 'ERR 42501', k || ': ' || (r ->> k);
 end loop;
 select x -> 'offer' into live from jsonb_array_elements((r ->> 'shop')::jsonb) x where x ->> 'productId' = bm.p('51')::text;
 assert live = offline, 'the shop shows the same offer: ' || coalesce(live::text, 'missing') || ' vs ' || offline::text;
 assert (select count(*) from jsonb_array_elements((r ->> 'shop')::jsonb) s join jsonb_array_elements((r ->> 'owner')::jsonb) o
   on o ->> 'productId' = s ->> 'productId' where o -> 'offer' is distinct from s -> 'offer') = 0, 'every live menu the same';
 raise notice 'PASS B-15 owners and admins get the shop''s offer of a menu not in the shop; staff, other restaurants and guests refused';
end $$;
rollback;

-- B-17 (202611032501) the layout "Coupon Foto" (template "photo") with its own palette red, purple and paper is stored
-- and audited; the colours of Coupon Rot (ink, green) are not part of it and paper is still no colour of Coupon Rot; a
-- stored Coupon Rot banner stays valid; every other rule of the composition holds for both layouts.
begin;
truncate bm.results;
insert into public.product_media(id, tenant_id, path, width, height) values
 ('b0a2c000-0000-4000-8000-000000000001', bm.t('a'), bm.t('a') || '/b0a2c000-0000-4000-8000-000000000001.jpg', 800, 800);
update public.products p set image_media_id = m.id,
  image_crops = '{"square":{"x":0,"y":0,"w":1,"h":1},"wide":{"x":0,"y":0.125,"w":1,"h":0.75}}',
  image_square_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-square.webp',
  image_wide_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-wide.webp',
  image_small_path = p.tenant_id || '/' || substr(p.id::text, 1, 24) || 'aaaaaaaaaaaa-small.webp'
 from public.product_media m where m.tenant_id = p.tenant_id and p.id in (bm.p('01'), bm.p('11'));
create function bm.photo(p_extra jsonb default '{}') returns jsonb language sql immutable as $$
 select (bm.banner('b0a20000-0000-4000-8000-00000000000a', bm.o('41'), bm.o('42')) - 'crops')
  || jsonb_build_object('crops', '{"carousel":{"x":0,"y":0,"w":1,"h":1},"card":{"x":0,"y":-0.1666667,"w":1,"h":1.3333333}}'::jsonb,
   'composition', jsonb_build_object('template', 'photo', 'color', '#fbf1dc', 'title', 'Köfte Menü Ärger', 'badge', '', 'showSaving', true,
    'validUntil', null, 'photos', jsonb_build_array(bm.p('01'), bm.p('11')), 'priceCents', 1150, 'singleCents', null) || p_extra) $$;
grant execute on function bm.photo(jsonb) to authenticated;
set role authenticated;
select bm.as_user('b0a20000-0000-4000-8000-000000000102') \g /dev/null
insert into bm.results values ('src', bm.put(bm.f(bm.t('a'), '41'))), ('car', bm.put(bm.f(bm.t('a'), '42', '-carousel'))), ('crd', bm.put(bm.f(bm.t('a'), '42', '-card')));
insert into bm.results values
 ('paper', bm.set(bm.p('51'), bm.photo())),
 ('red', bm.set(bm.p('52'), bm.photo('{"color":"#d92423"}'))),
 ('purple', bm.set(bm.p('52'), bm.photo('{"color":"#443284"}'))),
 ('ink', bm.set(bm.p('52'), bm.photo('{"color":"#121212"}'))),
 ('green', bm.set(bm.p('52'), bm.photo('{"color":"#1e6b46"}'))),
 ('free colour', bm.set(bm.p('52'), bm.photo('{"color":"#123456"}'))),
 ('red layout on paper', bm.set(bm.p('52'), bm.photo('{"template":"red"}'))),
 ('template as number', bm.set(bm.p('52'), bm.photo('{"template":1}'))),
 ('long title', bm.set(bm.p('52'), bm.photo('{"title":"Das große Köfte-Familienmenü"}'))),
 ('foreign key', bm.set(bm.p('52'), bm.photo('{"cutout":"x.png"}'))),
 ('no photos', bm.set(bm.p('52'), bm.photo('{"photos":[]}'))),
 ('coupon rot', bm.set(bm.p('52'), bm.photo('{"template":"red","color":"#1e6b46","badge":"Für zwei"}')));
select bm.as_anon() \g /dev/null
reset role;
do $$ declare r jsonb := (select jsonb_object_agg(name, value) from bm.results); a record; k text; begin
 assert r ->> 'src' = 'ok' and r ->> 'car' = 'ok' and r ->> 'crd' = 'ok', r::text;
 assert (r ->> 'paper')::jsonb -> 'banner' -> 'composition' ->> 'template' = 'photo', r ->> 'paper';
 assert (select banner -> 'composition' ->> 'color' from public.product_bundles where product_id = bm.p('51')) = '#fbf1dc', 'stored';
 select * into strict a from public.tenant_admin_audit_events where action = 'bundle.banner_set' and target = bm.p('51')::text and next -> 'banner' ? 'composition';
 assert a.next -> 'banner' -> 'composition' ->> 'template' = 'photo' and a.source = 'admin_ui', row_to_json(a)::text;
 foreach k in array array['red', 'purple', 'coupon rot'] loop
  assert left(r ->> k, 1) = '{', k || ': ' || (r ->> k);
 end loop;
 foreach k in array array['ink', 'green', 'free colour', 'red layout on paper', 'template as number', 'long title', 'foreign key', 'no photos'] loop
  assert r ->> k = 'ERR 22023', k || ': ' || (r ->> k);
 end loop;
 assert public.menu_banner_composition_valid((bm.photo('{"template":"red","color":"#d92423","badge":"Für vier"}')) -> 'composition'), 'Coupon Rot stays valid';
 raise notice 'PASS B-17 Coupon Foto stored and audited with its palette red, purple, paper; Coupon Rot and its palette stay valid';
end $$;
rollback;
