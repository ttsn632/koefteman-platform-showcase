-- Tenant logo SQL checks (grants, the tenants columns, the RPCs' validation and audit, the backfill). Each block raises on
-- failure and prints PASS on success. Storage access through the real Storage API is checked in 03_http.mjs.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- T-01 the bucket is private and refuses other types and files over 512 KB; helpers are not callable by anon,
-- the snapshot and write helpers not by any client; members call the three RPCs.
do $$ declare b record; f text; begin
 select * into strict b from storage.buckets where id='tenant-logos';
 assert not b.public and b.file_size_limit=524288 and b.allowed_mime_types=array['image/png','image/jpeg','image/webp'],'bucket '||row_to_json(b)::text;
 foreach f in array array['public.tenant_logo_object_tenant(text,text)','public.tenant_logo_upload_allowed(uuid)','public.tenant_logo_in_use(text)',
  'public.get_tenant_logo_v1(uuid)','public.set_tenant_logo_v1(uuid,text,text)','public.set_tenant_logo_url_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 foreach f in array array['public.tenant_logo_snapshot(uuid)','public.tenant_logo_write(uuid,public.user_role,text,text,text,jsonb)'] loop
  assert not has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute'),'clients may execute helper '||f;
 end loop;
 foreach f in array array['logo_path','logo_url','logo_updated_at'] loop
  assert not has_column_privilege('authenticated','public.tenants',f,'update'),'members may write tenants.'||f||' directly';
 end loop;
 raise notice 'PASS T-01 private bucket (PNG/JPEG/WebP, 512 KB), helpers closed, logo columns only through the RPCs';
end $$;

-- T-02 object names: only <tenant uuid>/<uuid>.<png|jpg|webp> in tenant-logos belongs to a restaurant.
do $$ begin
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png')='7e100000-0000-4000-8000-000000000001';
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.jpg') is not null;
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.webp') is not null;
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.svg') is null,'svg';
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/logo.png') is null,'free name';
 assert public.tenant_logo_object_tenant('tenant-logos','7e100000-0000-4000-8000-000000000001/x/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png') is null,'subfolder';
 assert public.tenant_logo_object_tenant('other','7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png') is null,'other bucket';
 raise notice 'PASS T-02 only <tenant>/<uuid>.png|jpg|webp in tenant-logos belongs to a restaurant';
end $$;

-- T-03 members cannot write the logo columns themselves; logo_path only names files in the tenant's own folder,
-- logo_url only https addresses, and a logo has one source.
select public.logo_test_as('7e100000-0000-4000-8000-0000000000a1') \g /dev/null
select public.logo_test_fails($$update public.tenants set logo_path='7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png' where id='7e100000-0000-4000-8000-000000000001'$$,'42501') \g /dev/null
select public.logo_test_fails($$update public.tenants set logo_url='https://evil.example/x.png' where id='7e100000-0000-4000-8000-000000000001'$$,'42501') \g /dev/null
reset role;
do $$ begin
 perform public.logo_test_fails($q$update public.tenants set logo_path='7e100000-0000-4000-8000-000000000002/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png' where id='7e100000-0000-4000-8000-000000000001'$q$,'23514');
 perform public.logo_test_fails($q$update public.tenants set logo_url='http://shop.example/logo.svg' where id='7e100000-0000-4000-8000-000000000001'$q$,'23514');
 perform public.logo_test_fails($q$update public.tenants set logo_url='https://shop.example/logo.svg',logo_path='7e100000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01.png' where id='7e100000-0000-4000-8000-000000000001'$q$,'23514');
 raise notice 'PASS T-03 owners cannot write the logo columns directly; no other folder, no plain http, never two sources';
end $$;

-- T-04..T-08 run against files that exist only as rows (the Storage API is not involved), rolled back afterwards.
begin;
insert into storage.objects(bucket_id,name,metadata) values
 ('tenant-logos','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','{"mimetype":"image/png","size":1200}'),
 ('tenant-logos','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.webp','{"mimetype":"image/webp","size":900}'),
 ('tenant-logos','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003.png','{"mimetype":"image/svg+xml","size":900}'),
 ('tenant-logos','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000004.png','{"mimetype":"image/png","size":600000}'),
 ('tenant-logos','7e100000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000005.png','{"mimetype":"image/png","size":1200}');

-- T-04 only owners and admins of the active restaurant set the logo; every member reads it.
do $$ declare u uuid; begin
 foreach u in array array['7e100000-0000-4000-8000-0000000000a3','7e100000-0000-4000-8000-0000000000a4','7e100000-0000-4000-8000-0000000000a5','7e100000-0000-4000-8000-0000000000b1']::uuid[] loop
  perform public.logo_test_as(u);
  perform public.logo_test_fails($q$select public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','api')$q$,'42501');
  reset role;
 end loop;
 foreach u in array array['7e100000-0000-4000-8000-0000000000a1','7e100000-0000-4000-8000-0000000000a2','7e100000-0000-4000-8000-0000000000a3','7e100000-0000-4000-8000-0000000000a4','7e100000-0000-4000-8000-0000000000a5']::uuid[] loop
  perform public.logo_test_as(u);
  assert public.get_tenant_logo_v1('7e100000-0000-4000-8000-000000000001')->>'path' is null,'no logo yet';
  assert (public.get_tenant_logo_v1('7e100000-0000-4000-8000-000000000001')->>'canEdit')::boolean = (u in ('7e100000-0000-4000-8000-0000000000a1','7e100000-0000-4000-8000-0000000000a2')),'canEdit for '||u;
  reset role;
 end loop;
 perform public.logo_test_as('7e100000-0000-4000-8000-0000000000b1');
 perform public.logo_test_fails($q$select public.get_tenant_logo_v1('7e100000-0000-4000-8000-000000000001')$q$,'42501');
 reset role;
 raise notice 'PASS T-04 staff, kitchen, driver and other restaurants'' admins cannot set the logo; every member reads it, others not';
end $$;

-- T-05 the RPC accepts only an uploaded PNG/JPEG/WebP of at most 512 KB in the restaurant's own folder.
select public.logo_test_as('7e100000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare p text; begin
 foreach p in array array[
  '7e100000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000005.png',  -- other restaurant's folder
  '7e100000-0000-4000-8000-000000000001/logo.png',                                  -- free name
  '7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-0000000000ff.png',  -- not uploaded
  '7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003.png',  -- SVG content type
  '7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000004.png'   -- 600 KB
 ] loop
  perform public.logo_test_fails(format('select public.set_tenant_logo_v1(%L,%L,%L)','7e100000-0000-4000-8000-000000000001',p,'api'),'22023');
 end loop;
 perform public.logo_test_fails($q$select public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','browser')$q$,'22023');
 raise notice 'PASS T-05 other folders, free names, missing files, SVG, files over 512 KB and unknown sources are refused';
end $$;

-- T-06 set, replace and remove: tenants.logo_path follows, replacedPath names the file to delete, each change is
-- audited with actor, role and source; setting the same file again changes nothing.
do $$ declare v jsonb; a record; n int; begin
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','admin_ui');
 assert v->>'path'='7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png' and v->>'mimeType'='image/png'
  and (v->>'bytes')::int=1200 and v->>'updatedAt' is not null and v->'replacedPath'='null'::jsonb and (v->>'canEdit')::boolean,v::text;
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','admin_ui');
 assert v->'replacedPath'='null'::jsonb,'same file is not a replacement';
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001',' 7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.webp ','ai');
 assert v->>'path' like '%.webp' and v->>'replacedPath'='7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png',v::text;
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001',null,'api');
 assert v->'path'='null'::jsonb and v->>'replacedPath' like '%.webp',v::text;
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','  ','api');
 assert v->'replacedPath'='null'::jsonb,'removing twice';
 select count(*) into n from public.tenant_admin_audit_events where tenant_id='7e100000-0000-4000-8000-000000000001' and target='logo';
 assert n=3,'audit rows '||n;
 select * into strict a from public.tenant_admin_audit_events where tenant_id='7e100000-0000-4000-8000-000000000001' and action='branding.logo_set' and source='ai';
 assert a.actor_user_id='7e100000-0000-4000-8000-0000000000a1' and a.actor_role='owner'
  and a.previous->>'path' like '%.png' and a.next=jsonb_build_object('path','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.webp','mimeType','image/webp','bytes',900),row_to_json(a)::text;
 select * into strict a from public.tenant_admin_audit_events where tenant_id='7e100000-0000-4000-8000-000000000001' and action='branding.logo_removed';
 assert a.previous->>'path' like '%.webp' and a.next is null and a.source='api',row_to_json(a)::text;
 assert v->>'source' is null,'source after removal';
 raise notice 'PASS T-06 set, replace, remove: the column follows, replacedPath names the old file, three audited changes';
end $$;

-- T-07 an https address as the logo: an upload it replaces is freed for deletion; staff cannot set one;
-- plain http, script URLs and quotes are refused; setting an upload again clears the address.
do $$ declare v jsonb; a record; u text; begin
 perform public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png','api');
 v := public.set_tenant_logo_url_v1('7e100000-0000-4000-8000-000000000001',' https://shop.example/images/logo.svg ','admin_ui');
 assert v->>'source'='url' and v->>'url'='https://shop.example/images/logo.svg' and v->'path'='null'::jsonb and v->'mimeType'='null'::jsonb
  and v->>'replacedPath'='7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001.png',v::text;
 select * into strict a from public.tenant_admin_audit_events where tenant_id='7e100000-0000-4000-8000-000000000001' and action='branding.logo_set' and next ? 'url';
 assert a.previous->>'path' like '%.png' and a.next=jsonb_build_object('url','https://shop.example/images/logo.svg') and a.source='admin_ui',row_to_json(a)::text;
 foreach u in array array['http://shop.example/logo.svg','javascript:alert(1)','https://shop.example/a b.png','https://shop.example/"onerror=x','https://'||repeat('a',500)] loop
  perform public.logo_test_fails(format('select public.set_tenant_logo_url_v1(%L,%L,%L)','7e100000-0000-4000-8000-000000000001',u,'api'),'22023');
 end loop;
 v := public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001','7e100000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002.webp','api');
 assert v->>'source'='upload' and v->'url'='null'::jsonb and v->'replacedPath'='null'::jsonb,v::text;
 v := public.set_tenant_logo_url_v1('7e100000-0000-4000-8000-000000000001',null,'api');
 assert v->>'source' is null and v->>'replacedPath' like '%.webp',v::text;
 perform public.logo_test_as('7e100000-0000-4000-8000-0000000000a3');
 perform public.logo_test_fails($q$select public.set_tenant_logo_url_v1('7e100000-0000-4000-8000-000000000001','https://evil.example/x.png','api')$q$,'42501');
 raise notice 'PASS T-07 https logo address: replaces an upload, refuses http, script URLs and quotes, owners and admins only';
end $$;
reset role;

-- T-08 a suspended restaurant keeps showing its logo but cannot change it.
select public.logo_test_as('7e100000-0000-4000-8000-0000000000c1') \g /dev/null
do $$ begin
 assert (public.get_tenant_logo_v1('7e100000-0000-4000-8000-000000000003')->>'canEdit')::boolean = false,'suspended canEdit';
 perform public.logo_test_fails($q$select public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000003',null,'api')$q$,'42501');
 perform public.logo_test_fails($q$select public.set_tenant_logo_url_v1('7e100000-0000-4000-8000-000000000003','https://shop.example/logo.png','api')$q$,'42501');
 raise notice 'PASS T-08 suspended restaurant: logo readable, not changeable';
end $$;
reset role;
rollback;

-- T-09 anon has no access to the RPCs.
set role anon;
select public.logo_test_fails($$select public.get_tenant_logo_v1('7e100000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
select public.logo_test_fails($$select public.set_tenant_logo_v1('7e100000-0000-4000-8000-000000000001',null,'api')$$,'42501') \g /dev/null
select public.logo_test_fails($$select public.set_tenant_logo_url_v1('7e100000-0000-4000-8000-000000000001',null,'api')$$,'42501') \g /dev/null
reset role;
do $$ begin raise notice 'PASS T-09 anonymous callers cannot read or set a logo'; end $$;

-- T-10 Köfteman, existing before the migration, shows its shop's logo (https://<domain>/images/logo.svg) without an
-- upload; another existing restaurant with a shop domain, one without a domain and restaurants created later start
-- without a logo.
do $$ declare v record; begin
 select logo_url, logo_path, logo_updated_at into strict v from public.tenants where id='cafe0000-0000-4000-8000-00000000f00d';
 assert v.logo_url='https://bestellen.logo-legacy.example/images/logo.svg' and v.logo_path is null and v.logo_updated_at is not null,row_to_json(v)::text;
 assert (select logo_url is null and logo_path is null and logo_updated_at is null from public.tenants where id='7e100000-0000-4000-8000-0000000000e1'),'other tenant with a domain';
 assert (select logo_url is null from public.tenants where id='7e100000-0000-4000-8000-0000000000e2'),'tenant without a domain';
 assert (select logo_url is null and logo_path is null from public.tenants where id='7e100000-0000-4000-8000-000000000001'),'tenant created later';
 raise notice 'PASS T-10 Köfteman keeps its shop logo (https://<domain>/images/logo.svg), every other restaurant starts without';
end $$;
