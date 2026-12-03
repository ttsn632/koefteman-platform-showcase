-- Tenant icon SQL checks (grants, the tenants column, the RPCs' validation and audit). Each block raises on failure and
-- prints PASS on success. Storage access through the real Storage API is checked in 03_http.mjs.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- T-01 the bucket is private and holds only PNGs up to 1 MB; helpers are not callable by anon, the snapshot not by any
-- client; members call the two RPCs; nobody writes tenants.icon_path directly.
do $$ declare b record; f text; begin
 select * into strict b from storage.buckets where id='tenant-icons';
 assert not b.public and b.file_size_limit=1048576 and b.allowed_mime_types=array['image/png'],'bucket '||row_to_json(b)::text;
 foreach f in array array['public.tenant_icon_object_tenant(text,text)','public.tenant_icon_upload_allowed(uuid)','public.tenant_icon_in_use(text)',
  'public.get_tenant_icon_v1(uuid)','public.set_tenant_icon_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 assert not has_function_privilege('authenticated','public.tenant_icon_snapshot(uuid)','execute')
  and not has_function_privilege('anon','public.tenant_icon_snapshot(uuid)','execute'),'clients may execute the snapshot helper';
 foreach f in array array['icon_path','icon_updated_at'] loop
  assert not has_column_privilege('authenticated','public.tenants',f,'update'),'members may write tenants.'||f||' directly';
 end loop;
 raise notice 'PASS T-01 private bucket (PNG, 1 MB), helpers closed, icon column only through the RPC';
end $$;

-- T-02 object names: only <tenant uuid>/<set uuid>-<32|180|192|512>.png in tenant-icons belongs to a restaurant.
do $$ declare t text := '7e200000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01'; s text; begin
 foreach s in array array['32','180','192','512'] loop
  assert public.tenant_icon_object_tenant('tenant-icons',t||'-'||s||'.png')='7e200000-0000-4000-8000-000000000001',s;
 end loop;
 assert public.tenant_icon_object_tenant('tenant-icons',t||'-64.png') is null,'other size';
 assert public.tenant_icon_object_tenant('tenant-icons',t||'-512.webp') is null,'webp';
 assert public.tenant_icon_object_tenant('tenant-icons',t||'-512.svg') is null,'svg';
 assert public.tenant_icon_object_tenant('tenant-icons',t||'.png') is null,'no size';
 assert public.tenant_icon_object_tenant('tenant-icons','7e200000-0000-4000-8000-000000000001/icon-512.png') is null,'free name';
 assert public.tenant_icon_object_tenant('tenant-logos',t||'-512.png') is null,'other bucket';
 raise notice 'PASS T-02 only <tenant>/<uuid>-<32|180|192|512>.png in tenant-icons belongs to a restaurant';
end $$;

-- T-03 members cannot write the icon column; it only names sets in the tenant's own folder.
select public.icon_test_as('7e200000-0000-4000-8000-0000000000a1') \g /dev/null
select public.icon_test_fails($$update public.tenants set icon_path='7e200000-0000-4000-8000-000000000001/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01' where id='7e200000-0000-4000-8000-000000000001'$$,'42501') \g /dev/null
reset role;
do $$ begin
 perform public.icon_test_fails($q$update public.tenants set icon_path='7e200000-0000-4000-8000-000000000002/0b6f1f3c-1d1e-4b8e-9a43-3c1f2a7d9e01' where id='7e200000-0000-4000-8000-000000000001'$q$,'23514');
 perform public.icon_test_fails($q$update public.tenants set icon_path='7e200000-0000-4000-8000-000000000001/icon' where id='7e200000-0000-4000-8000-000000000001'$q$,'23514');
 raise notice 'PASS T-03 owners cannot write the icon column directly; it never names another folder or a free name';
end $$;

-- T-04..T-08 run against files that exist only as rows (the Storage API is not involved), rolled back afterwards.
begin;
insert into storage.objects(bucket_id,name,metadata) values
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-32.png','{"mimetype":"image/png","size":800}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-180.png','{"mimetype":"image/png","size":5000}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-192.png','{"mimetype":"image/png","size":6000}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-512.png','{"mimetype":"image/png","size":28000}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002-512.png','{"mimetype":"image/png","size":9000}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003-512.png','{"mimetype":"image/webp","size":900}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000004-512.png','{"mimetype":"image/png","size":1048577}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000006-32.png','{"mimetype":"image/png","size":800}'),
 ('tenant-icons','7e200000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000005-512.png','{"mimetype":"image/png","size":1200}');

-- T-04 only owners and admins of the active restaurant set the icon; every member reads it, other restaurants not.
do $$ declare u uuid; begin
 foreach u in array array['7e200000-0000-4000-8000-0000000000a3','7e200000-0000-4000-8000-0000000000a4','7e200000-0000-4000-8000-0000000000a5','7e200000-0000-4000-8000-0000000000b1']::uuid[] loop
  perform public.icon_test_as(u);
  perform public.icon_test_fails($q$select public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001','api')$q$,'42501');
  reset role;
 end loop;
 foreach u in array array['7e200000-0000-4000-8000-0000000000a1','7e200000-0000-4000-8000-0000000000a2','7e200000-0000-4000-8000-0000000000a3','7e200000-0000-4000-8000-0000000000a4','7e200000-0000-4000-8000-0000000000a5']::uuid[] loop
  perform public.icon_test_as(u);
  assert public.get_tenant_icon_v1('7e200000-0000-4000-8000-000000000001')->>'path' is null,'no icon yet';
  assert (public.get_tenant_icon_v1('7e200000-0000-4000-8000-000000000001')->>'canEdit')::boolean = (u in ('7e200000-0000-4000-8000-0000000000a1','7e200000-0000-4000-8000-0000000000a2')),'canEdit for '||u;
  reset role;
 end loop;
 perform public.icon_test_as('7e200000-0000-4000-8000-0000000000b1');
 perform public.icon_test_fails($q$select public.get_tenant_icon_v1('7e200000-0000-4000-8000-000000000001')$q$,'42501');
 reset role;
 raise notice 'PASS T-04 staff, kitchen, driver and other restaurants'' admins cannot set the icon; every member reads it, others not';
end $$;

-- T-05 the RPC accepts only a set in the restaurant's own folder whose 512 file is an uploaded PNG of at most 1 MB.
select public.icon_test_as('7e200000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare p text; begin
 foreach p in array array[
  '7e200000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000005',  -- other restaurant's folder
  '7e200000-0000-4000-8000-000000000001/icon',                                  -- free name
  '7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-0000000000ff',  -- not uploaded
  '7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000006',  -- 32 file only, no 512
  '7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000003',  -- not a PNG
  '7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000004',  -- 1 MB + 1 byte
  '7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-512.png' -- a file, not a set
 ] loop
  perform public.icon_test_fails(format('select public.set_tenant_icon_v1(%L,%L,%L)','7e200000-0000-4000-8000-000000000001',p,'api'),'22023');
 end loop;
 perform public.icon_test_fails($q$select public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001','browser')$q$,'22023');
 raise notice 'PASS T-05 other folders, free names, sets without a 512 PNG of at most 1 MB and unknown sources are refused';
end $$;

-- T-06 set, replace and remove: tenants.icon_path follows, replacedPath names the set to delete, each change is
-- audited with actor, role and source; setting the same set again changes nothing. A set of only the 512 file is valid.
do $$ declare v jsonb; a record; n int; begin
 v := public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001','admin_ui');
 assert v->>'path'='7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001' and v->'sizes'='[32,180,192,512]'::jsonb
  and (v->>'bytes')::int=28000 and v->>'updatedAt' is not null and v->'replacedPath'='null'::jsonb and (v->>'canEdit')::boolean,v::text;
 v := public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001','admin_ui');
 assert v->'replacedPath'='null'::jsonb,'same set is not a replacement';
 v := public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001',' 7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002 ','ai');
 assert v->'sizes'='[512]'::jsonb and v->>'replacedPath'='7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001',v::text;
 assert public.tenant_icon_in_use('7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002-512.png');
 assert not public.tenant_icon_in_use('7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000001-512.png');
 v := public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001',null,'api');
 assert v->'path'='null'::jsonb and v->'sizes'='[]'::jsonb and v->>'replacedPath' like '%-000000000002',v::text;
 v := public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001','  ','api');
 assert v->'replacedPath'='null'::jsonb,'removing twice';
 select count(*) into n from public.tenant_admin_audit_events where tenant_id='7e200000-0000-4000-8000-000000000001' and target='icon';
 assert n=3,'audit rows '||n;
 select * into strict a from public.tenant_admin_audit_events where tenant_id='7e200000-0000-4000-8000-000000000001' and action='branding.icon_set' and source='ai';
 assert a.actor_user_id='7e200000-0000-4000-8000-0000000000a1' and a.actor_role='owner' and a.previous->>'path' like '%-000000000001'
  and a.next=jsonb_build_object('path','7e200000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002','bytes',9000),row_to_json(a)::text;
 select * into strict a from public.tenant_admin_audit_events where tenant_id='7e200000-0000-4000-8000-000000000001' and action='branding.icon_removed';
 assert a.previous->>'path' like '%-000000000002' and a.next is null and a.source='api',row_to_json(a)::text;
 raise notice 'PASS T-06 set, replace, remove: the column follows, replacedPath names the old set, three audited changes';
end $$;
reset role;

-- T-07 a suspended restaurant keeps showing its icon but cannot change it.
select public.icon_test_as('7e200000-0000-4000-8000-0000000000c1') \g /dev/null
do $$ begin
 assert (public.get_tenant_icon_v1('7e200000-0000-4000-8000-000000000003')->>'canEdit')::boolean = false,'suspended canEdit';
 perform public.icon_test_fails($q$select public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000003',null,'api')$q$,'42501');
 raise notice 'PASS T-07 suspended restaurant: icon readable, not changeable';
end $$;
reset role;
rollback;

-- T-08 anon has no access to the RPCs.
set role anon;
select public.icon_test_fails($$select public.get_tenant_icon_v1('7e200000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
select public.icon_test_fails($$select public.set_tenant_icon_v1('7e200000-0000-4000-8000-000000000001',null,'api')$$,'42501') \g /dev/null
reset role;
do $$ begin raise notice 'PASS T-08 anonymous callers cannot read or set an icon'; end $$;
