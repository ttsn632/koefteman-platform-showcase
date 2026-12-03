-- Product audit (202611030102): sequential checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- PA-01 the owner switches one product out of the shop in the admin (direct table write): one row with actor, role,
-- source admin_ui, the name and both switches before and after; no batch.
do $$
declare owner uuid := 'ad000000-0000-4000-8001-000000000001'; r public.tenant_admin_audit_events; v text; begin
  v := pa.run('authenticated', owner, $q$update public.products set is_available = false where id = 'ad000000-0000-4000-8003-000000000006' returning 'ok'$q$);
  assert v = 'ok', 'owner hides: ' || coalesce(v, 'null');
  assert (select count(*) from pa.rows('ad000000-0000-4000-8003-000000000006')) = 1, 'one row';
  select * into r from pa.rows('ad000000-0000-4000-8003-000000000006');
  assert r.tenant_id = 'ad000000-0000-4000-8000-00000000000a' and r.actor_user_id = owner and r.actor_role = 'owner' and r.source = 'admin_ui'
    and r.action = 'product.availability_changed', row_to_json(r)::text;
  assert r.previous = '{"name":"Cola","is_available":true,"is_sold_out":false}'::jsonb, r.previous::text;
  assert r.next = '{"is_available":false,"is_sold_out":false}'::jsonb, r.next::text;
  raise notice 'PASS PA-01 hiding one product in the admin is audited with actor, role, source and both switches';
end $$;

-- PA-02 bulk "Nur als Option" over three products: three rows, each with batch 3; "Ausverkauft" is audited too.
do $$
declare admin uuid := 'ad000000-0000-4000-8001-000000000002'; v text; begin
  v := pa.run('authenticated', admin, $q$with u as (update public.products set is_available = false
    where tenant_id = 'ad000000-0000-4000-8000-00000000000a' and id in ('ad000000-0000-4000-8003-000000000003','ad000000-0000-4000-8003-000000000004','ad000000-0000-4000-8003-000000000005') returning 1)
    select count(*)::text from u$q$);
  assert v = '3', 'bulk: ' || coalesce(v, 'null');
  assert (select count(*) from public.tenant_admin_audit_events where action = 'product.availability_changed' and actor_user_id = admin
    and actor_role = 'admin' and source = 'admin_ui' and (next ->> 'batch')::int = 3 and next ->> 'is_available' = 'false') = 3, 'three bulk rows';
  v := pa.run('authenticated', admin, $q$update public.products set is_sold_out = true where id = 'ad000000-0000-4000-8003-000000000002' returning 'ok'$q$);
  assert v = 'ok', v;
  assert exists (select 1 from pa.rows('ad000000-0000-4000-8003-000000000002') where previous ->> 'is_sold_out' = 'false'
    and next = '{"is_available":true,"is_sold_out":true}'::jsonb), 'sold out audited';
  raise notice 'PASS PA-02 a bulk listing change leaves one row per product with the batch size; sold out is audited';
end $$;

-- PA-03 no row when the switches do not change: another column, the same value again, a bulk where nothing flips.
do $$
declare owner uuid := 'ad000000-0000-4000-8001-000000000001'; before bigint; v text; begin
  select count(*) into before from public.tenant_admin_audit_events where action like 'product.%';
  v := pa.run('authenticated', owner, $q$update public.products set name = 'Toast Classic XL', price_cents = 600 where id = 'ad000000-0000-4000-8003-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  v := pa.run('authenticated', owner, $q$update public.products set is_available = true where id = 'ad000000-0000-4000-8003-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  v := pa.run('authenticated', owner, $q$with u as (update public.products set is_available = false
    where id in ('ad000000-0000-4000-8003-000000000003','ad000000-0000-4000-8003-000000000004') returning 1) select count(*)::text from u$q$);
  assert v = '2', v;
  assert (select count(*) from public.tenant_admin_audit_events where action like 'product.%') = before, 'audited a non-change';
  raise notice 'PASS PA-03 edits that leave both switches as they are write no audit row';
end $$;

-- PA-04 source: an RPC that states its channel (koefteman.audit_source 'ai'), a change applied from an integration
-- (sync), the service role without a person (api, no actor). The audit functions are not callable through the API.
do $$
declare owner uuid := 'ad000000-0000-4000-8001-000000000001'; v text; begin
  v := pa.run('authenticated', owner, $q$update public.products set is_available = true where id = 'ad000000-0000-4000-8003-000000000003' returning 'ok'$q$,
    $s$select set_config('koefteman.audit_source', 'ai', true)$s$);
  assert v = 'ok', v;
  assert exists (select 1 from pa.rows('ad000000-0000-4000-8003-000000000003') where source = 'ai' and actor_user_id = owner and actor_role = 'owner'
    and next ->> 'is_available' = 'true'), 'ai source';
  v := pa.run('service_role', null, $q$update public.products set is_available = true where id = 'ad000000-0000-4000-8003-000000000004' returning 'ok'$q$,
    $s$select set_config('koefteman.integration_apply', 'on', true)$s$);
  assert v = 'ok', v;
  assert exists (select 1 from pa.rows('ad000000-0000-4000-8003-000000000004') where source = 'sync' and actor_user_id is null and actor_role is null), 'sync source';
  v := pa.run('service_role', null, $q$update public.products set is_sold_out = true where id = 'ad000000-0000-4000-8003-000000000005' returning 'ok'$q$);
  assert v = 'ok', v;
  assert exists (select 1 from pa.rows('ad000000-0000-4000-8003-000000000005') where source = 'api' and actor_user_id is null and next ->> 'is_sold_out' = 'true'), 'api source';
  assert not has_function_privilege('authenticated', 'public.audit_product_availability()', 'execute')
    and not has_function_privilege('authenticated', 'public.audit_product_deleted()', 'execute')
    and not has_function_privilege('anon', 'public.catalog_audit_source()', 'execute')
    and not has_function_privilege('authenticated', 'public.catalog_audit_source()', 'execute'), 'audit functions callable by API roles';
  raise notice 'PASS PA-04 source follows the stating RPC (ai), an integration apply (sync) and the service role (api); audit functions are internal';
end $$;

-- PA-05 delete: one product (name, category and switches kept), then two at once (batch 2). Members read the rows.
do $$
declare owner uuid := 'ad000000-0000-4000-8001-000000000001'; r public.tenant_admin_audit_events; v text; begin
  v := pa.run('authenticated', owner, $q$delete from public.products where id = 'ad000000-0000-4000-8003-000000000001' returning 'ok'$q$);
  assert v = 'ok', v;
  select * into r from pa.rows('ad000000-0000-4000-8003-000000000001') where action = 'product.deleted';
  assert r.id is not null and r.actor_user_id = owner and r.actor_role = 'owner' and r.source = 'admin_ui', coalesce(row_to_json(r)::text, 'no row');
  assert r.previous = '{"name":"Toast Classic XL","category_id":null,"is_available":true,"is_sold_out":false}'::jsonb, r.previous::text;
  assert r.next = '{"deleted":true}'::jsonb, r.next::text;
  v := pa.run('authenticated', owner, $q$with d as (delete from public.products
    where id in ('ad000000-0000-4000-8003-000000000002','ad000000-0000-4000-8003-000000000006') returning 1) select count(*)::text from d$q$);
  assert v = '2', v;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'product.deleted' and (next ->> 'batch')::int = 2
    and target in ('ad000000-0000-4000-8003-000000000002','ad000000-0000-4000-8003-000000000006')) = 2, 'bulk delete';
  v := pa.run('authenticated', owner, $q$select count(*)::text from public.tenant_admin_audit_events where action like 'product.%'$q$);
  assert v = (select count(*)::text from public.tenant_admin_audit_events where action like 'product.%'
    and tenant_id = 'ad000000-0000-4000-8000-00000000000a'), 'owner reads: ' || v;
  raise notice 'PASS PA-05 deleting one or several products is audited with name and switches; the owner reads the rows';
end $$;

-- PA-06 deleting a whole restaurant takes its products without audit rows and without failing.
do $$ begin
  delete from public.tenants where id = 'ad000000-0000-4000-8000-00000000000b';
  assert not exists (select 1 from public.tenant_admin_audit_events where tenant_id = 'ad000000-0000-4000-8000-00000000000b'), 'rows for a deleted restaurant';
  assert not exists (select 1 from public.products where id = 'ad000000-0000-4000-8003-000000000021'), 'product left';
  raise notice 'PASS PA-06 a restaurant with products can be deleted';
end $$;
