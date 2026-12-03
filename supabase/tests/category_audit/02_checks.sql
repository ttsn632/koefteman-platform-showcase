-- Category audit (202611031001): sequential checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- CA-01 the owner renames a category with the edit pencil (direct table write, as the admin does): one row with actor,
-- role, source admin_ui and the fields before and after; the slug stays.
do $$
declare owner uuid := 'ca000000-0000-4000-8001-000000000001'; r public.tenant_admin_audit_events; v text; begin
  v := ca.run('authenticated', owner, $q$with u as (update public.categories set name = 'Getränke', description = 'Kalt und warm'
    where tenant_id = 'ca000000-0000-4000-8000-00000000000a' and id = 'ca000000-0000-4000-8002-000000000002' returning 1) select count(*)::text from u$q$);
  assert v = '1', 'owner renames: ' || coalesce(v, 'null');
  assert (select name from public.categories where id = 'ca000000-0000-4000-8002-000000000002') = 'Getränke', 'renamed';
  assert (select slug from public.categories where id = 'ca000000-0000-4000-8002-000000000002') = 'getraenke', 'slug kept';
  assert (select count(*) from ca.rows('ca000000-0000-4000-8002-000000000002')) = 1, 'one row';
  select * into r from ca.rows('ca000000-0000-4000-8002-000000000002');
  assert r.tenant_id = 'ca000000-0000-4000-8000-00000000000a' and r.actor_user_id = owner and r.actor_role = 'owner' and r.source = 'admin_ui'
    and r.action = 'category.updated', row_to_json(r)::text;
  assert r.previous = '{"name":"Getraenke","description":null,"sort_order":1,"is_active":true,"parent_id":null}'::jsonb, r.previous::text;
  assert r.next = '{"name":"Getränke","description":"Kalt und warm","sort_order":1,"is_active":true,"parent_id":null}'::jsonb, r.next::text;
  raise notice 'PASS CA-01 the owner renames a category; the row names actor, role, source and the fields before and after';
end $$;

-- CA-02 the admin changes order, parent and switches the category off: audited with role admin.
do $$
declare admin uuid := 'ca000000-0000-4000-8001-000000000002'; r public.tenant_admin_audit_events; v text; begin
  v := ca.run('authenticated', admin, $q$with u as (update public.categories set sort_order = 5, is_active = false, parent_id = 'ca000000-0000-4000-8002-000000000001'
    where tenant_id = 'ca000000-0000-4000-8000-00000000000a' and id = 'ca000000-0000-4000-8002-000000000003' returning 1) select count(*)::text from u$q$);
  assert v = '1', 'admin edits: ' || coalesce(v, 'null');
  select * into r from ca.rows('ca000000-0000-4000-8002-000000000003');
  assert r.actor_user_id = admin and r.actor_role = 'admin' and r.source = 'admin_ui', row_to_json(r)::text;
  assert r.previous ->> 'sort_order' = '2' and r.next ->> 'sort_order' = '5' and r.next ->> 'is_active' = 'false'
    and r.next ->> 'parent_id' = 'ca000000-0000-4000-8002-000000000001' and r.next ->> 'name' = 'Saucen', r.next::text;
  raise notice 'PASS CA-02 the admin changes order, parent and active; audited with role admin';
end $$;

-- CA-03 staff, cashier and the owner of another restaurant change nothing (RLS) and leave no row.
do $$
declare before bigint; v text; u uuid; begin
  select count(*) into before from public.tenant_admin_audit_events where action like 'category.%';
  foreach u in array array['ca000000-0000-4000-8001-000000000003','ca000000-0000-4000-8001-000000000004','ca000000-0000-4000-8001-000000000005']::uuid[] loop
    v := ca.run('authenticated', u, $q$with u as (update public.categories set name = 'Gehackt'
      where id = 'ca000000-0000-4000-8002-000000000001' returning 1) select count(*)::text from u$q$);
    assert v = '0', u::text || ' changed a category: ' || coalesce(v, 'null');
  end loop;
  v := ca.run('anon', null, $q$with u as (update public.categories set name = 'Gehackt' where id = 'ca000000-0000-4000-8002-000000000001' returning 1) select count(*)::text from u$q$);
  assert v = '0' or v like 'ERR:42501:%', 'anon: ' || coalesce(v, 'null');
  assert (select name from public.categories where id = 'ca000000-0000-4000-8002-000000000001') = 'Köfte', 'name unchanged';
  assert (select count(*) from public.tenant_admin_audit_events where action like 'category.%') = before, 'a refused change was audited';
  raise notice 'PASS CA-03 staff, cashier, another restaurant and anon cannot change a category; nothing is audited';
end $$;

-- CA-04 no row when nothing audited changes: the same values again, only the slug.
do $$
declare owner uuid := 'ca000000-0000-4000-8001-000000000001'; before bigint; v text; begin
  select count(*) into before from public.tenant_admin_audit_events where action like 'category.%';
  v := ca.run('authenticated', owner, $q$update public.categories set name = 'Köfte', sort_order = 0 where id = 'ca000000-0000-4000-8002-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  v := ca.run('authenticated', owner, $q$update public.categories set slug = 'koefte-neu' where id = 'ca000000-0000-4000-8002-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  assert (select count(*) from public.tenant_admin_audit_events where action like 'category.%') = before, 'audited a non-change';
  raise notice 'PASS CA-04 an update that changes no audited field writes no row';
end $$;

-- CA-05 a statement over several categories: one row per changed category with the batch size; a stated source (ai)
-- and the service role (api, no actor) are recorded; the audit function is not callable through the API.
do $$
declare owner uuid := 'ca000000-0000-4000-8001-000000000001'; v text; begin
  v := ca.run('authenticated', owner, $q$with u as (update public.categories set is_active = true
    where tenant_id = 'ca000000-0000-4000-8000-00000000000a' returning 1) select count(*)::text from u$q$);
  assert v = '3', v;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'category.updated' and (next ->> 'batch')::int is not null) = 0,
    'only one category changed, no batch';
  v := ca.run('authenticated', owner, $q$with u as (update public.categories set sort_order = sort_order + 10
    where tenant_id = 'ca000000-0000-4000-8000-00000000000a' returning 1) select count(*)::text from u$q$);
  assert v = '3', v;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'category.updated' and (next ->> 'batch')::int = 3) = 3, 'three batch rows';
  v := ca.run('authenticated', owner, $q$update public.categories set description = 'Von Usta' where id = 'ca000000-0000-4000-8002-000000000001' returning 'ok'$q$,
    $s$select set_config('koefteman.audit_source', 'ai', true)$s$);
  assert v = 'ok', v;
  assert exists (select 1 from ca.rows('ca000000-0000-4000-8002-000000000001') where source = 'ai' and actor_role = 'owner' and next ->> 'description' = 'Von Usta'), 'ai source';
  v := ca.run('service_role', null, $q$update public.categories set description = null where id = 'ca000000-0000-4000-8002-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  assert exists (select 1 from ca.rows('ca000000-0000-4000-8002-000000000001') where source = 'api' and actor_user_id is null and actor_role is null
    and next -> 'description' = 'null'::jsonb), 'api source';
  v := ca.run('authenticated', owner, $q$select public.audit_category_updated()::text$q$);
  assert v like 'ERR:42501:%', 'trigger function callable: ' || coalesce(v, 'null');
  raise notice 'PASS CA-05 bulk rows carry the batch size; ai and api sources are recorded; the function is not callable';
end $$;

-- CA-06 the audit is readable by owners and admins of the restaurant only.
do $$
declare v text; begin
  v := ca.run('authenticated', 'ca000000-0000-4000-8001-000000000002', $q$select count(*)::text from public.tenant_admin_audit_events where action like 'category.%'$q$);
  assert v::int > 0, 'admin reads: ' || coalesce(v, 'null');
  v := ca.run('authenticated', 'ca000000-0000-4000-8001-000000000003', $q$select count(*)::text from public.tenant_admin_audit_events where action like 'category.%'$q$);
  assert v = '0', 'staff reads: ' || coalesce(v, 'null');
  v := ca.run('authenticated', 'ca000000-0000-4000-8001-000000000005', $q$select count(*)::text from public.tenant_admin_audit_events where action like 'category.%'$q$);
  assert v = '0', 'other restaurant reads: ' || coalesce(v, 'null');
  raise notice 'PASS CA-06 only owners and admins of the restaurant read the category audit';
end $$;
