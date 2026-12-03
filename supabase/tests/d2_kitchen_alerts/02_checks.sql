-- D2 kitchen alert sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- K-01 realtime publication carries orders and order_items.
do $$ begin
 assert exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='orders'),'orders not published';
 assert exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='order_items'),'order_items not published';
 raise notice 'PASS K-01 orders and order_items are in publication supabase_realtime';
end $$;

-- A-01 grants: anon has nothing; authenticated reads tables and calls the RPCs but cannot write tables directly.
do $$ declare f text; t text; begin
 foreach f in array array['public.get_kitchen_alert_settings_v1(uuid,uuid)','public.set_kitchen_alert_settings_v1(uuid,jsonb,text)',
  'public.set_kitchen_alert_device_settings_v1(uuid,uuid,jsonb,text)','public.remove_kitchen_alert_device_v1(uuid,uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 foreach f in array array['public.kitchen_alert_require_role(uuid,public.user_role[])','public.kitchen_alert_check_patch(jsonb,boolean)'] loop
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
 end loop;
 foreach t in array array['public.tenant_kitchen_alert_settings','public.tenant_kitchen_alert_devices','public.kitchen_alert_settings_audit'] loop
  assert not has_table_privilege('anon',t,'select'),'anon may read '||t;
  assert has_table_privilege('authenticated',t,'select'),'authenticated may not read '||t;
  assert not has_table_privilege('authenticated',t,'insert') and not has_table_privilege('authenticated',t,'update')
   and not has_table_privilege('authenticated',t,'delete'),'authenticated may write '||t;
 end loop;
 raise notice 'PASS A-01 grants: writes only through the RPCs';
end $$;
set role anon;
select public.d2_test_fails($$select public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
reset role;

-- A-02 defaults for a tenant without a settings row; a kitchen member reads but may not change the tenant default.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a2') \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1');
 assert v->'effective'='{"soundEnabled":true,"orderTypes":["pickup","delivery"],"repeatIntervalSeconds":15,"volumePercent":80}'::jsonb,'defaults '||v::text;
 assert v->'device'='null'::jsonb and v->'devices'='[]'::jsonb and v->>'canEditTenant'='false' and v->>'canEditDevice'='true',v::text;
 perform public.d2_test_fails($q$select public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"soundEnabled":false}')$q$,'42501');
 raise notice 'PASS A-02 defaults; kitchen role cannot change the tenant default';
end $$;

-- A-03 kitchen member sets a device override; effective = device over tenant; audit records actor, role and source.
do $$ declare v jsonb; begin
 perform public.d2_test_fails($q$select public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{"volumePercent":100}')$q$,'22023');
 v := public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1',
  '{"label":"  Küchentablet ","volumePercent":100,"repeatIntervalSeconds":10}','admin_ui');
 assert v->'effective'='{"soundEnabled":true,"orderTypes":["pickup","delivery"],"repeatIntervalSeconds":10,"volumePercent":100}'::jsonb,v::text;
 assert v#>>'{device,label}'='Küchentablet' and v#>'{device,soundEnabled}'='null'::jsonb,v::text;
 assert jsonb_array_length(v->'devices')=1;
 assert public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001')->'effective'->>'volumePercent'='80','other devices keep the default';
 raise notice 'PASS A-03 device override applies to that device only';
end $$;
reset role;
do $$ declare a record; begin
 select * into strict a from public.kitchen_alert_settings_audit where action='device_settings_updated';
 assert a.actor_user_id='d2000000-0000-4000-8000-0000000000a2' and a.actor_role='kitchen' and a.source='admin_ui'
  and a.device_id='d2000000-0000-4000-8000-0000000000d1' and a.old_values is null and (a.new_values->>'volume_percent')='100',row_to_json(a)::text;
 raise notice 'PASS A-04 device change audited with actor, role, source and values';
end $$;

-- A-04b staff/kitchen change only devices they created; a second kitchen user may add and remove its own device.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a4') \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1');
 assert v->>'canEditDevice'='false' and v#>>'{device,canEdit}'='false' and v#>>'{devices,0,canEdit}'='false',v::text;
 perform public.d2_test_fails($q$select public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{"soundEnabled":false}')$q$,'42501');
 perform public.d2_test_fails($q$select public.remove_kitchen_alert_device_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1')$q$,'42501');
 v := public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d3','{"label":"Theke"}');
 assert v->>'canEditDevice'='true' and v#>>'{device,canEdit}'='true',v::text;
 v := public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d3','{"volumePercent":50}');
 assert v#>>'{device,volumePercent}'='50',v::text;
 assert public.remove_kitchen_alert_device_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d3');
 raise notice 'PASS A-04b a second kitchen user cannot change or remove another user''s device but manages its own';
end $$;
reset role;
do $$ begin
 assert (select volume_percent from public.tenant_kitchen_alert_devices where device_id='d2000000-0000-4000-8000-0000000000d1')=100,'foreign device unchanged';
 assert (select count(*) from public.kitchen_alert_settings_audit where device_id='d2000000-0000-4000-8000-0000000000d1')=1,'denied calls not audited';
end $$;
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{"label":"Küchentablet"}');
 assert v#>>'{device,canEdit}'='true' and v#>>'{devices,0,canEdit}'='true',v::text;
 raise notice 'PASS A-04c admin may change any device';
end $$;
reset role;

-- A-05 admin changes the tenant default (partial patch); device override still wins where set.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"orderTypes":["delivery","pickup","delivery"],"repeatIntervalSeconds":30}','ai_agent');
 assert v->'tenant'->'orderTypes'='["delivery","pickup"]'::jsonb and v->'tenant'->>'repeatIntervalSeconds'='30' and v->'tenant'->>'soundEnabled'='true',v::text;
 v := public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"soundEnabled":false,"orderTypes":["pickup"]}');
 assert v->'tenant'->>'repeatIntervalSeconds'='30' and v->'tenant'->>'soundEnabled'='false','partial patch keeps other fields '||v::text;
 v := public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1');
 assert v->'effective'='{"soundEnabled":false,"orderTypes":["pickup"],"repeatIntervalSeconds":10,"volumePercent":100}'::jsonb,v::text;
 assert v->>'canEditTenant'='true';
 raise notice 'PASS A-05 admin updates the tenant default; device override wins where set';
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.kitchen_alert_settings_audit where action='tenant_settings_updated')=2;
 assert (select source from public.kitchen_alert_settings_audit where action='tenant_settings_updated' order by id limit 1)='ai_agent';
 assert (select old_values->>'sound_enabled'||'>'||(new_values->>'sound_enabled') from public.kitchen_alert_settings_audit
  where action='tenant_settings_updated' order by id desc limit 1)='true>false';
 assert (select source from public.kitchen_alert_settings_audit where action='tenant_settings_updated' order by id desc limit 1)='api','default source';
 raise notice 'PASS A-06 tenant changes audited with old and new values and the caller-declared source';
end $$;

-- A-07 device null = inherit the tenant default again.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a2') \g /dev/null
do $$ declare v jsonb; begin
 v := public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{"volumePercent":null,"soundEnabled":true}');
 assert v->'effective'='{"soundEnabled":true,"orderTypes":["pickup"],"repeatIntervalSeconds":10,"volumePercent":80}'::jsonb,v::text;
 raise notice 'PASS A-07 null on a device inherits the tenant default';
end $$;

-- A-08 validation rejects malformed patches and sources.
do $$ declare s text; begin
 foreach s in array array['{"bogus":1}','{"repeatIntervalSeconds":4}','{"repeatIntervalSeconds":12.5}','{"repeatIntervalSeconds":"15"}',
  '{"volumePercent":5}','{"volumePercent":101}','{"orderTypes":[]}','{"orderTypes":["dine_in"]}','{"orderTypes":"pickup"}',
  '{"soundEnabled":"yes"}','{"label":""}','{"label":null}','[]'] loop
  perform public.d2_test_fails(format('select public.set_kitchen_alert_device_settings_v1(%L,%L,%L)',
   'd2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1',s),'22023');
 end loop;
 perform public.d2_test_fails($q$select public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{}','browser')$q$,'22023');
 raise notice 'PASS A-08 malformed settings and unknown sources are rejected';
end $$;
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ begin
 perform public.d2_test_fails($q$select public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"soundEnabled":null}')$q$,'22023');
 perform public.d2_test_fails($q$select public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"label":"x"}')$q$,'22023');
 raise notice 'PASS A-09 tenant defaults take no nulls and no device fields';
end $$;

-- A-10 tenant isolation and roles: other tenant's admin and the driver are denied; RLS hides other tenants' rows.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000b1') \g /dev/null
do $$ begin
 perform public.d2_test_fails($q$select public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001')$q$,'42501');
 perform public.d2_test_fails($q$select public.set_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','{"soundEnabled":true}')$q$,'42501');
 perform public.d2_test_fails($q$select public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','{"soundEnabled":false}')$q$,'42501');
 perform public.d2_test_fails($q$select public.remove_kitchen_alert_device_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1')$q$,'42501');
 assert (select count(*) from public.tenant_kitchen_alert_settings)=0 and (select count(*) from public.tenant_kitchen_alert_devices)=0
  and (select count(*) from public.kitchen_alert_settings_audit)=0,'other tenant rows visible';
 perform public.d2_test_fails($q$update public.tenant_kitchen_alert_settings set sound_enabled=false$q$,'42501');
 raise notice 'PASS A-10 other tenant denied and isolated';
end $$;
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a3') \g /dev/null
do $$ begin
 assert (select count(*) from public.tenant_kitchen_alert_settings)=1,'member reads own tenant row';
 assert (select count(*) from public.kitchen_alert_settings_audit)=0,'audit is for owner/admin only';
 perform public.d2_test_fails($q$select public.set_kitchen_alert_device_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d2','{"label":"Fahrer"}')$q$,'42501');
 raise notice 'PASS A-11 driver reads settings but cannot change them; audit hidden';
end $$;

-- A-12 remove device: audited once, then reports false.
select public.d2_test_as('d2000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ begin
 assert (select count(*) from public.kitchen_alert_settings_audit)>0,'admin reads audit';
 assert public.remove_kitchen_alert_device_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','admin_ui');
 assert not public.remove_kitchen_alert_device_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1','admin_ui');
 assert (select count(*) from public.kitchen_alert_settings_audit where action='device_removed' and device_id='d2000000-0000-4000-8000-0000000000d1')=1;
 assert public.get_kitchen_alert_settings_v1('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000d1')->'device'='null'::jsonb;
 raise notice 'PASS A-12 device removal audited once';
end $$;
reset role;

-- F-11 Realtime does not RLS-filter DELETE events, so supabase_realtime publishes only insert and update.
do $$ begin
 assert (select pubinsert and pubupdate and not pubdelete and not pubtruncate from pg_publication where pubname='supabase_realtime'),
  'supabase_realtime must publish insert and update only';
 raise notice 'PASS F-11a supabase_realtime publishes insert and update, not delete or truncate';
end $$;
-- Decode the publication like Realtime does: an order insert and update are streamed, its delete is not.
select pg_create_logical_replication_slot('d2_f11','pgoutput') \g /dev/null
insert into public.orders(id,tenant_id,customer_name,payment_method) values
 ('d2000000-0000-4000-8000-0000000000f1','d2000000-0000-4000-8000-000000000002','F11 Test','cash');
update public.orders set notes='f11' where id='d2000000-0000-4000-8000-0000000000f1';
delete from public.orders where id='d2000000-0000-4000-8000-0000000000f1';
do $$ declare kinds text; begin
 select string_agg(chr(get_byte(data,0)),'' order by lsn) into kinds
  from pg_logical_slot_peek_binary_changes('d2_f11',null,null,'proto_version','1','publication_names','supabase_realtime');
 perform pg_drop_replication_slot('d2_f11');
 assert kinds like '%I%' and kinds like '%U%','insert/update not streamed: '||coalesce(kinds,'<none>');
 assert kinds not like '%D%','delete was streamed: '||kinds;
 raise notice 'PASS F-11b an order delete produces no Realtime change event (stream %)', kinds;
end $$;

-- S-01..S-06 delivery "Gesehen" (mark_delivery_seen_v1, migration 202610151001): role check, tenant binding,
-- idempotent and audited, columns never written directly.
insert into public.orders(id,tenant_id,customer_name,payment_method,order_type) values
 ('d20e1000-0000-4000-8000-0000000000e1','d2000000-0000-4000-8000-000000000001','S Ready','cash','delivery'),
 ('d20e2000-0000-4000-8000-0000000000e2','d2000000-0000-4000-8000-000000000001','S New','cash','delivery'),
 ('d20e3000-0000-4000-8000-0000000000e3','d2000000-0000-4000-8000-000000000001','S Pickup','cash','pickup'),
 ('d20e4000-0000-4000-8000-0000000000e4','d2000000-0000-4000-8000-000000000002','S Other','cash','delivery'),
 ('d20e5000-0000-4000-8000-0000000000e5','d2000000-0000-4000-8000-000000000001','S On the way','cash','delivery');
update public.orders set status='ready' where id in ('d20e1000-0000-4000-8000-0000000000e1','d20e3000-0000-4000-8000-0000000000e3','d20e4000-0000-4000-8000-0000000000e4');
update public.orders set status='picked_up' where id='d20e5000-0000-4000-8000-0000000000e5';
do $$ begin
 assert not has_function_privilege('anon','public.mark_delivery_seen_v1(uuid,text)','execute'),'anon may mark deliveries seen';
 assert has_function_privilege('authenticated','public.mark_delivery_seen_v1(uuid,text)','execute'),'authenticated may not mark deliveries seen';
 assert not has_table_privilege('authenticated','public.order_delivery_seen_audit','insert'),'authenticated may write the seen audit';
 raise notice 'PASS S-01 grants: seen only through mark_delivery_seen_v1';
end $$;

select public.d2_test_as('d2000000-0000-4000-8000-0000000000a2') \g /dev/null
do $$ begin
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e1000-0000-4000-8000-0000000000e1','admin_ui')$q$,'42501');
 raise notice 'PASS S-02 kitchen role may not mark a delivery as seen';
end $$;

select public.d2_test_as('d2000000-0000-4000-8000-0000000000a3') \g /dev/null
do $$ declare v jsonb; w jsonb; begin
 perform public.d2_test_fails($q$update public.orders set delivery_seen_at=now() where id='d20e1000-0000-4000-8000-0000000000e1'$q$,'42501');
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e4000-0000-4000-8000-0000000000e4','admin_ui')$q$,'P0002');
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e2000-0000-4000-8000-0000000000e2','admin_ui')$q$,'22023');
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e5000-0000-4000-8000-0000000000e5','admin_ui')$q$,'22023');
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e1000-0000-4000-8000-0000000000e1','bogus')$q$,'22023');
 v := public.mark_delivery_seen_v1('d20e1000-0000-4000-8000-0000000000e1','admin_ui');
 assert v->>'seenBy'='d2000000-0000-4000-8000-0000000000a3' and v->>'seenAt' is not null,v::text;
 assert (select delivery_seen_by from public.orders where id='d20e1000-0000-4000-8000-0000000000e1')='d2000000-0000-4000-8000-0000000000a3','driver reads the seen marker';
 w := public.mark_delivery_seen_v1('d20e1000-0000-4000-8000-0000000000e1','api');
 assert w=v,'second call keeps the first seen marker: '||w::text;
 raise notice 'PASS S-03 driver marks a ready delivery as seen once; other tenants, new or picked-up orders, bad source and direct writes refused';
end $$;
reset role;
do $$ declare a record; begin
 select * into strict a from public.order_delivery_seen_audit;
 assert a.order_id='d20e1000-0000-4000-8000-0000000000e1' and a.tenant_id='d2000000-0000-4000-8000-000000000001'
  and a.actor_user_id='d2000000-0000-4000-8000-0000000000a3' and a.actor_role='driver' and a.source='admin_ui',row_to_json(a)::text;
 raise notice 'PASS S-04 seen audited once with actor, role and source';
end $$;

select public.d2_test_as('d2000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ begin
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e3000-0000-4000-8000-0000000000e3','api')$q$,'22023');
 assert (select count(*) from public.order_delivery_seen_audit)=1,'admin reads the seen audit';
 raise notice 'PASS S-05 a pickup order cannot be marked as a seen delivery; admin reads the audit';
end $$;
reset role;
update public.tenants set is_active=false where id='d2000000-0000-4000-8000-000000000002';
select public.d2_test_as('d2000000-0000-4000-8000-0000000000b1') \g /dev/null
do $$ begin
 perform public.d2_test_fails($q$select public.mark_delivery_seen_v1('d20e4000-0000-4000-8000-0000000000e4','api')$q$,'42501');
 raise notice 'PASS S-06 a suspended tenant cannot mark deliveries as seen';
end $$;
reset role;
update public.tenants set is_active=true where id='d2000000-0000-4000-8000-000000000002';
