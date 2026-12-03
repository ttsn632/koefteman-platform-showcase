-- Platform console (superadmin ship A): SQL checks. Each block raises on failure and prints PASS on success. Blocks keep
-- their effects and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-00 grants: platform_admins has RLS and no Data API access except the service role (read, add, remove); the console
-- RPCs and the status are for signed-in users (they check the gate themselves); helpers are internal; anon reaches nothing.
do $$ declare f text; p text; begin
  assert (select relrowsecurity from pg_class where oid = 'public.platform_admins'::regclass), 'RLS off on platform_admins';
  foreach p in array array['select','insert','update','delete','truncate'] loop
    assert not has_table_privilege('anon','public.platform_admins',p),'anon may '||p||' platform_admins';
    assert not has_table_privilege('authenticated','public.platform_admins',p),'authenticated may '||p||' platform_admins';
  end loop;
  foreach p in array array['select','insert','delete'] loop
    assert has_table_privilege('service_role','public.platform_admins',p),'service_role may not '||p||' platform_admins';
  end loop;
  assert not has_table_privilege('service_role','public.platform_admins','update'),'service_role may update platform_admins';
  foreach f in array array['public.is_platform_admin()','public.platform_admin_status_v1()','public.platform_tenants_v1()',
    'public.platform_health_v1()','public.platform_set_tenant_shop_theme_v1(uuid,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.platform_admin_actor()','public.platform_admins_audit()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  assert not has_table_privilege('authenticated','public.platform_audit_events','select'),'authenticated reads the platform audit';
  assert pg_get_constraintdef((select oid from pg_constraint where conname = 'platform_audit_events_source_check'))
    = 'CHECK ((source = ANY (ARRAY[''sql''::text, ''api''::text, ''ai''::text, ''admin_ui''::text])))', 'audit source check';
  raise notice 'PASS P-00 grants: platform_admins service-only, console RPCs for signed-in users, helpers internal, nothing for anon';
end $$;

-- P-01 nobody adds themselves: a signed-in user (even at aal2) cannot write platform_admins; anon cannot call anything.
do $$ begin
  assert pc.step('super','aal2',$q$insert into public.platform_admins(user_id) values ('f5000000-0000-4000-8000-000000000501') returning 'x'$q$)
    = 'ERR:42501', 'a user added themselves';
  assert pc.step('plain','aal2','select count(*)::text from public.platform_admins') = 'ERR:42501', 'a user read platform_admins';
  assert pc.step('anon',null,'select public.is_platform_admin()::text') = 'ERR:42501', 'anon ran is_platform_admin';
  assert pc.step('anon',null,'select public.platform_admin_status_v1()::text') = 'ERR:42501', 'anon read a status';
  assert pc.step('anon',null,'select public.platform_tenants_v1()::text') = 'ERR:42501', 'anon listed businesses';
  assert not exists (select 1 from public.platform_admins), 'platform_admins not empty';
  raise notice 'PASS P-01 signed-in users cannot add or read platform admins; anon reaches no platform RPC';
end $$;

-- P-02 the service role (or the SQL editor) adds the platform admin; both are audited.
do $$ declare v text; begin
  v := pc.step('service',null,$q$insert into public.platform_admins(user_id, note) values ('f5000000-0000-4000-8000-000000000501','Inhaber') returning user_id::text$q$);
  assert v = 'f5000000-0000-4000-8000-000000000501', 'service role could not add: ' || v;
  assert exists (select 1 from public.platform_audit_events where action = 'platform_admin.added' and source = 'api' and actor = 'service_role'
    and next = '{"userId":"f5000000-0000-4000-8000-000000000501"}'), 'adding not audited';
  insert into public.platform_admins(user_id) values ('f5000000-0000-4000-8000-000000000521');
  delete from public.platform_admins where user_id = 'f5000000-0000-4000-8000-000000000521';
  assert exists (select 1 from public.platform_audit_events where action = 'platform_admin.removed' and source = 'sql' and actor = 'postgres'
    and previous = '{"userId":"f5000000-0000-4000-8000-000000000521"}'), 'removing not audited';
  raise notice 'PASS P-02 platform admins are added and removed only by the service role or SQL, each audited';
end $$;

-- P-03 the gate, non-admin: a user without a platform_admins row is no platform admin at any level; the console refuses.
do $$ declare v jsonb; a text; begin
  foreach a in array array['aal1','aal2'] loop
    assert pc.step('plain',a,'select public.is_platform_admin()::text') = 'false', 'plain user is platform admin at '||a;
    assert pc.step('owner_b',a,'select public.is_platform_admin()::text') = 'false', 'tenant owner is platform admin at '||a;
    v := pc.step('plain',a,'select public.platform_admin_status_v1()::text')::jsonb;
    assert v = jsonb_build_object('listed',false,'aal',a,'active',false), 'plain status ' || v;
    assert pc.step('plain',a,'select public.platform_tenants_v1()::text') = 'ERR:42501', 'plain user listed businesses at '||a;
    assert pc.step('owner_b',a,'select public.platform_health_v1()::text') = 'ERR:42501', 'tenant owner read platform health at '||a;
  end loop;
  raise notice 'PASS P-03 non-admins (aal1 and aal2) are no platform admins; console RPCs refuse with 42501';
end $$;

-- P-04 the gate, admin at aal1 (password only) or with no aal claim: listed but not active; the console refuses.
do $$ declare v jsonb; begin
  assert pc.step('super','aal1','select public.is_platform_admin()::text') = 'false', 'admin at aal1 is platform admin';
  assert pc.step('super',null,'select public.is_platform_admin()::text') = 'false', 'admin without aal claim is platform admin';
  v := pc.step('super','aal1','select public.platform_admin_status_v1()::text')::jsonb;
  assert v = '{"listed":true,"aal":"aal1","active":false}'::jsonb, 'admin aal1 status ' || v;
  assert pc.step('super','aal1','select public.platform_tenants_v1()::text') = 'ERR:42501', 'admin at aal1 listed businesses';
  assert pc.step('super','aal1','select public.platform_health_v1()::text') = 'ERR:42501', 'admin at aal1 read platform health';
  assert pc.step('super','aal3','select public.platform_tenants_v1()::text') = 'ERR:42501', 'unknown aal accepted';
  assert not exists (select 1 from public.platform_audit_events where action like 'platform.%'), 'refused call left an audit row';
  raise notice 'PASS P-04 admin at aal1 (or without aal) is listed but not active; console RPCs refuse with 42501';
end $$;

-- P-05 the gate, admin at aal2: active; the business list (all businesses, platform fields only) and the health view
-- answer, each audited with source admin_ui and the admin's user id.
do $$ declare v jsonb; b jsonb; begin
  assert pc.step('super','aal2','select public.is_platform_admin()::text') = 'true', 'admin at aal2 is not platform admin';
  v := pc.step('super','aal2','select public.platform_admin_status_v1()::text')::jsonb;
  assert v = '{"listed":true,"aal":"aal2","active":true}'::jsonb, 'admin aal2 status ' || v;
  v := pc.step('super','aal2','select public.platform_tenants_v1()::text')::jsonb;
  assert jsonb_array_length(v) = 3, 'business list ' || v;
  assert (select array_agg(e->>'slug') from jsonb_array_elements(v) e) = array['pc-a','pc-b','pc-s'], 'business order ' || v;
  b := v->0;
  assert (select array_agg(k order by k) from jsonb_object_keys(b) k) = array['createdAt','domain','id','isActive','name','shopTheme','slug'], 'business keys ' || b;
  assert b->>'domain' = 'bestellen.pc-a.example' and (b->>'isActive')::boolean, 'business A ' || b;
  assert not (v->2->>'isActive')::boolean and v->1->'domain' = 'null'::jsonb, 'businesses B/S ' || v;
  assert exists (select 1 from public.platform_audit_events where action = 'platform.tenants_listed' and source = 'admin_ui'
    and actor = 'f5000000-0000-4000-8000-000000000501' and next = '{"count":3}'), 'business list not audited';
  v := pc.step('super','aal2','select public.platform_health_v1()::text')::jsonb;
  assert v ? 'generatedAt' and v ? 'thresholds' and v ? 'jobs', 'health keys ' || v;
  assert jsonb_array_length(v->'tenants') = 1 and v->'tenants'->0->>'name' = 'PC Restaurant B'
    and (v->'tenants'->0->>'ordersUnacknowledged')::int = 1, 'health tenants ' || v;
  assert v::text !~ 'kundin', 'health view contains customer data';
  assert exists (select 1 from public.platform_audit_events where action = 'platform.health_read' and source = 'admin_ui'
    and actor = 'f5000000-0000-4000-8000-000000000501' and next = '{"tenantsReporting":1}'), 'health read not audited';
  raise notice 'PASS P-05 admin at aal2: business list and health view answer, audited (admin_ui, user id)';
end $$;

-- P-06 no bypass: the platform admin at aal2 sees nothing inside a business it is not a member of (B), exactly like any
-- other user, and still everything of its own business (A) as its owner.
do $$ declare b constant text := 'f5000000-0000-4000-8000-00000000000b'; a constant text := 'f5000000-0000-4000-8000-00000000000a'; begin
  assert pc.step('super','aal2',format('select count(*)::text from public.customers where tenant_id = %L', b)) = '0', 'admin read B customers';
  assert pc.step('super','aal2',format('select count(*)::text from public.orders where tenant_id = %L', b)) = '0', 'admin read B orders';
  assert pc.step('super','aal2',format('select count(*)::text from public.tenant_users where tenant_id = %L', b)) = '0', 'admin read B members';
  assert pc.step('super','aal2',format('select public.has_tenant_role(%L, ''{owner,admin}'')::text', b)) = 'false', 'admin has a role in B';
  assert pc.step('super','aal2',format('select public.ops_health_v1(%L)::text', b)) = 'ERR:42501', 'admin read B tenant health';
  assert pc.step('owner_b','aal1',format('select count(*)::text from public.customers where tenant_id = %L', b)) = '1', 'B owner lost own customers';
  assert pc.step('super','aal2',format('select public.has_tenant_role(%L, ''{owner}'')::text', a)) = 'true', 'admin lost own business';
  assert pc.step('super','aal1',format('select public.has_tenant_role(%L, ''{owner}'')::text', a)) = 'true', 'tenant access needs aal2';
  raise notice 'PASS P-06 no tenant bypass: the platform admin reads only businesses it is a member of, at any level';
end $$;

-- P-08 shop design (ship C): every business starts with 'papier'; only a platform admin at aal2 changes it, to a preset
-- defined in code, audited with the previous and the new value. Owners cannot write the column; anon reads it with the
-- storefront row (the shop needs it) but cannot change it.
do $$ declare a constant text := 'f5000000-0000-4000-8000-00000000000a'; b constant text := 'f5000000-0000-4000-8000-00000000000b'; v text; begin
  assert (select bool_and(shop_theme = 'papier') from public.tenants), 'a business does not start with papier';
  assert pc.step('plain','aal2',format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b)) = 'ERR:42501', 'plain user set a theme';
  assert pc.step('owner_b','aal2',format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b)) = 'ERR:42501', 'owner set own theme by RPC';
  assert pc.step('super','aal1',format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b)) = 'ERR:42501', 'admin at aal1 set a theme';
  assert pc.step('anon',null,format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b)) = 'ERR:42501', 'anon set a theme';
  assert pc.step('owner_b','aal1',format('update public.tenants set shop_theme = ''mint'' where id = %L returning shop_theme', b)) = 'ERR:42501', 'owner updated the column';
  assert pc.step('super','aal2',format('update public.tenants set shop_theme = ''mint'' where id = %L returning shop_theme', a)) = 'ERR:42501', 'platform admin updated the column directly';
  v := pc.step('anon',null,format('update public.tenants set shop_theme = ''mint'' where id = %L returning shop_theme', b));
  assert v is null or v like 'ERR:%', 'anon updated the column: ' || v;
  assert (select bool_and(shop_theme = 'papier') from public.tenants), 'a refused write changed a theme';
  assert not exists (select 1 from public.platform_audit_events where action = 'platform.tenant_shop_theme_set'), 'refused write audited';
  assert pc.step('anon',null,format('select shop_theme from public.tenants where id = %L', b)) = 'papier', 'shop cannot read the theme';
  assert pc.step('super','aal2',format('select public.platform_set_tenant_shop_theme_v1(%L,''neon'')::text', b)) = 'ERR:22023', 'unknown preset accepted';
  assert pc.step('super','aal2','select public.platform_set_tenant_shop_theme_v1(''f5000000-0000-4000-8000-0000000000ff'',''mint'')::text') = 'ERR:P0002', 'unknown business accepted';
  v := pc.step('super','aal2',format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b));
  assert v::jsonb = jsonb_build_object('id', b, 'shopTheme', 'mint'), 'set theme answer ' || v;
  assert (select shop_theme from public.tenants where id = b::uuid) = 'mint', 'theme not stored';
  assert (select count(*) from public.platform_audit_events where action = 'platform.tenant_shop_theme_set' and source = 'admin_ui'
    and actor = 'f5000000-0000-4000-8000-000000000501' and previous = jsonb_build_object('tenantId', b, 'shopTheme', 'papier')
    and next = jsonb_build_object('tenantId', b, 'shopTheme', 'mint')) = 1, 'theme change not audited';
  perform pc.step('super','aal2',format('select public.platform_set_tenant_shop_theme_v1(%L,''mint'')::text', b));
  assert (select count(*) from public.platform_audit_events where action = 'platform.tenant_shop_theme_set') = 1, 'unchanged theme audited again';
  v := pc.step('super','aal2','select public.platform_tenants_v1()::text');
  assert (select e->>'shopTheme' from jsonb_array_elements(v::jsonb) e where e->>'id' = b) = 'mint', 'business list theme ' || v;
  assert pc.step('owner_b','aal1',format('select count(*)::text from public.customers where tenant_id = %L', b)) = '1', 'B owner lost own customers';
  raise notice 'PASS P-08 shop design: papier by default, set only by a platform admin at aal2 to a known preset, audited; nobody else writes it';
end $$;

-- P-07 removal and deletion end the role at once; a deleted user leaves no row behind.
do $$ begin
  delete from public.platform_admins where user_id = 'f5000000-0000-4000-8000-000000000501';
  assert pc.step('super','aal2','select public.is_platform_admin()::text') = 'false', 'removed admin still active';
  assert pc.step('super','aal2','select public.platform_tenants_v1()::text') = 'ERR:42501', 'removed admin listed businesses';
  insert into public.platform_admins(user_id) values ('f5000000-0000-4000-8000-000000000521');
  delete from auth.users where id = 'f5000000-0000-4000-8000-000000000521';
  assert not exists (select 1 from public.platform_admins where user_id = 'f5000000-0000-4000-8000-000000000521'), 'deleted user kept the role';
  raise notice 'PASS P-07 removing the row or deleting the user ends the platform role at once';
end $$;
