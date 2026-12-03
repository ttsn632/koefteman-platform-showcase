-- DEV-011 delivery zones: sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Top-level statements run in their own transaction, like the separate PostgREST requests of the old admin save.
\set ON_ERROR_STOP on
set client_min_messages = notice;
\set owner_a d1100000-0000-4000-8000-0000000000a1
\set admin_a d1100000-0000-4000-8000-0000000000a2
\set staff_a d1100000-0000-4000-8000-0000000000a3
\set kitchen_a d1100000-0000-4000-8000-0000000000a4
\set driver_a d1100000-0000-4000-8000-0000000000a5
\set owner_b d1100000-0000-4000-8000-0000000000b1
\set owner_s d1100000-0000-4000-8000-0000000000e1
\set owner_l d1100000-0000-4000-8000-0000000000c1
-- Sessions: `select dev011.claims(<user id>)` plus `set role authenticated` signs in as that member;
-- `reset role` and `dev011.claims(null)` return to the superuser without a JWT.

-- Z-00 grants: signed-in users call the RPCs, nobody writes the tables directly, helpers stay internal.
do $$ declare t text; f text; begin
 assert not has_function_privilege('anon','public.save_delivery_settings_v1(uuid,jsonb,text)','execute'),'anon may save';
 assert not has_function_privilege('anon','public.get_delivery_settings_v1(uuid)','execute'),'anon may read via RPC';
 assert has_function_privilege('authenticated','public.save_delivery_settings_v1(uuid,jsonb,text)','execute'),'authenticated may not save';
 assert has_function_privilege('authenticated','public.get_delivery_settings_v1(uuid)','execute'),'authenticated may not read via RPC';
 foreach f in array array['public.delivery_settings_snapshot(uuid)','public.raise_delivery_settings_invalid(text,text,integer,text,integer)','public.normalize_postal_code(text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
 end loop;
 foreach t in array array['public.tenant_delivery_settings','public.tenant_delivery_zones','public.tenant_delivery_zone_postal_codes'] loop
  assert has_table_privilege('anon',t,'select'),'storefront lost read access to '||t;
  assert has_table_privilege('authenticated',t,'select'),'members lost read access to '||t;
  foreach f in array array['insert','update','delete','truncate'] loop
   assert not has_table_privilege('anon',t,f),'anon may '||f||' '||t;
   assert not has_table_privilege('authenticated',t,f),'authenticated may '||f||' '||t;
  end loop;
 end loop;
 raise notice 'PASS Z-00 grants: RPCs for signed-in users only, no direct writes, helpers internal';
end $$;

-- Z-01 D-13 reproduced on tenant L with the old admin save sequence, one autocommitted request per step:
-- for each zone in list order, delete its postal codes, then insert the new list. The owner moves 10119 from
-- zone 2 ("Nord") into zone 1 ("Mitte"). The insert for zone 1 hits the primary key because 10119 still belongs
-- to zone 2, the UI stops, and the earlier delete stays committed.
do $$ begin
 assert dev011.try_delivery('10115','d1100000-0000-4000-8000-00000000000c')='250','Z-01 precondition: 10115 delivers in L';
 assert dev011.try_delivery('10117','d1100000-0000-4000-8000-00000000000c')='250','Z-01 precondition: 10117 delivers in L';
end $$;
delete from public.tenant_delivery_zone_postal_codes where tenant_id='d1100000-0000-4000-8000-00000000000c' and zone_id='d1100000-0000-4000-8000-0000000001c1';
do $$ begin
 insert into public.tenant_delivery_zone_postal_codes(tenant_id,zone_id,postal_code) values
  ('d1100000-0000-4000-8000-00000000000c','d1100000-0000-4000-8000-0000000001c1','10115'),
  ('d1100000-0000-4000-8000-00000000000c','d1100000-0000-4000-8000-0000000001c1','10117'),
  ('d1100000-0000-4000-8000-00000000000c','d1100000-0000-4000-8000-0000000001c1','10119');
 raise exception 'Z-01 legacy insert unexpectedly succeeded';
exception when unique_violation then null;
end $$;
do $$ declare v text; begin
 v := dev011.layout('d1100000-0000-4000-8000-00000000000c');
 assert v='Mitte:|Nord:10119,10178','Z-01 legacy layout '||v;
 v := dev011.try_delivery('10115','d1100000-0000-4000-8000-00000000000c');
 assert v like '%outside the delivery area%','Z-01 legacy 10115 '||v;
 v := dev011.try_delivery('10117','d1100000-0000-4000-8000-00000000000c');
 assert v like '%outside the delivery area%','Z-01 legacy 10117 '||v;
 raise notice 'PASS Z-01 D-13 reproduced: the old per-zone delete+insert save leaves zone 1 with 0 postal codes and 10115/10117 undeliverable';
end $$;

-- Z-02 that request sequence is no longer possible: even the owner cannot write the tables directly.
reset role; select dev011.claims(:'owner_l'); set role authenticated;
do $$ begin
 begin delete from public.tenant_delivery_zone_postal_codes where tenant_id='d1100000-0000-4000-8000-00000000000c';
  raise exception 'Z-02 owner deleted postal codes directly'; exception when insufficient_privilege then null; end;
 begin insert into public.tenant_delivery_zone_postal_codes(tenant_id,zone_id,postal_code)
  values('d1100000-0000-4000-8000-00000000000c','d1100000-0000-4000-8000-0000000001c1','10115');
  raise exception 'Z-02 owner inserted a postal code directly'; exception when insufficient_privilege then null; end;
 begin update public.tenant_delivery_zones set delivery_fee_cents=0 where tenant_id='d1100000-0000-4000-8000-00000000000c';
  raise exception 'Z-02 owner updated a zone directly'; exception when insufficient_privilege then null; end;
 begin update public.tenant_delivery_settings set is_enabled=false where tenant_id='d1100000-0000-4000-8000-00000000000c';
  raise exception 'Z-02 owner switched delivery directly'; exception when insufficient_privilege then null; end;
 raise notice 'PASS Z-02 direct writes on settings, zones and postal codes are refused, so a partial save cannot happen';
end $$;
-- The same owner repairs L with one RPC call.
do $$ declare v text; begin
 v := dev011.try_save('{"is_enabled":true,"zones":[
   {"id":"d1100000-0000-4000-8000-0000000001c1","name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":1500,"is_active":true,"postal_codes":["10115","10117","10119"]},
   {"id":"d1100000-0000-4000-8000-0000000001c2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"is_active":true,"postal_codes":["10178"]}]}',
   'd1100000-0000-4000-8000-00000000000c');
 assert v='ok','Z-02 repair '||v;
end $$;
reset role; select dev011.claims(null);
do $$ declare v text; begin
 v := dev011.layout('d1100000-0000-4000-8000-00000000000c');
 assert v='Mitte:10115,10117,10119|Nord:10178','Z-02 repaired layout '||v;
 raise notice 'PASS Z-02b the owner repairs the damaged configuration with one save_delivery_settings_v1 call';
end $$;

-- Z-03 D-13 inverted on tenant A: the same move through save_delivery_settings_v1 applies completely.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v jsonb; begin
 v := public.save_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a','{"is_enabled":true,"zones":[
   {"id":"d1100000-0000-4000-8000-0000000001a1","name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":1500,"is_active":true,"postal_codes":["10115","10117"," 10119 "]},
   {"id":"d1100000-0000-4000-8000-0000000001a2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"is_active":true,"postal_codes":["10178"]}]}','admin_ui');
 assert v='{"is_enabled":true,"zones":[
   {"id":"d1100000-0000-4000-8000-0000000001a1","name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":1500,"is_active":true,"sort_order":0,"postal_codes":["10115","10117","10119"]},
   {"id":"d1100000-0000-4000-8000-0000000001a2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"is_active":true,"sort_order":1,"postal_codes":["10178"]}]}'::jsonb,
   'Z-03 returned configuration '||v;
 raise notice 'PASS Z-03a the RPC returns the saved configuration (postal codes trimmed)';
end $$;
reset role; select dev011.claims(null);
do $$ declare v text; begin
 v := dev011.layout();
 assert v='Mitte:10115,10117,10119|Nord:10178','Z-03 layout '||v;
 assert dev011.try_delivery('10115')='250','Z-03 10115';
 assert dev011.try_delivery('10117')='250','Z-03 10117';
 v := dev011.try_delivery('10119'); assert v='250','Z-03 moved 10119 charges zone 1 fee: '||v;
 v := dev011.try_delivery('10178'); assert v='400','Z-03 10178 '||v;
 raise notice 'PASS Z-03 D-13 inverted: moving 10119 into the earlier zone saves completely; every postal code still delivers with its zone fee';
end $$;

-- Z-04 the reverse move (earlier zone into a later one) and a zone swap in one call.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v text; begin
 v := dev011.try_save('{"is_enabled":true,"zones":[
   {"id":"d1100000-0000-4000-8000-0000000001a1","name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":1500,"postal_codes":["10115","10178"]},
   {"id":"d1100000-0000-4000-8000-0000000001a2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"postal_codes":["10117","10119"]}]}');
 assert v='ok','Z-04 '||v;
end $$;
reset role; select dev011.claims(null);
do $$ declare v text; begin
 v := dev011.layout(); assert v='Mitte:10115,10178|Nord:10117,10119','Z-04 layout '||v;
 assert dev011.try_delivery('10117')='400','Z-04 10117 now zone 2';
 assert dev011.try_delivery('10178')='250','Z-04 10178 now zone 1';
 raise notice 'PASS Z-04 postal codes move in both directions in one save';
end $$;

-- Z-05 every validation error is refused with errcode 22023 and a reason, before anything is written.
create table dev011.before as select public.delivery_settings_snapshot('d1100000-0000-4000-8000-00000000000a') s,
  (select count(*) from public.tenant_admin_audit_events where tenant_id='d1100000-0000-4000-8000-00000000000a') audits;
grant select on dev011.before to authenticated;
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare r record; v text; n int := 0; begin
 for r in select * from (values
  ('duplicate_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]},{"name":"Nord","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10119","10115"]}]}'),
  ('duplicate_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]},{"name":"Alt","delivery_fee_cents":0,"minimum_order_cents":0,"is_active":false,"postal_codes":[" 10115"]}]}'),
  ('duplicate_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["AB1"]},{"name":"Nord","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["ab1"]}]}'),
  ('duplicate_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["W1D 3QF"]},{"name":"Nord","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["w1d   3qf"]}]}'),
  ('empty_active_zone','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]},{"name":"Nord","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":[]}]}'),
  ('empty_active_zone','{"is_enabled":false,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":[]}]}'),
  ('invalid_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115","  "]}]}'),
  ('missing_name','{"is_enabled":true,"zones":[{"name":"  ","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('missing_name','{"is_enabled":true,"zones":[{"delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('name_too_long','{"is_enabled":true,"zones":[{"name":"'||repeat('x',101)||'","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_fee','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":-1,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_fee','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":2.5,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_fee','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":"250","minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_fee','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":2147483648,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_fee','{"is_enabled":true,"zones":[{"name":"Mitte","minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_minimum','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":2147483648,"postal_codes":["10115"]}]}'),
  ('invalid_minimum','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":99999999999999999999,"postal_codes":["10115"]}]}'),
  ('invalid_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115","10;17"]}]}'),
  ('invalid_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":[10115]}]}'),
  ('invalid_postal_code','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["12345678901234567"]}]}'),
  ('invalid_postal_codes','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":"10115"}]}'),
  ('invalid_active','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"is_active":"yes","postal_codes":["10115"]}]}'),
  ('no_active_zone','{"is_enabled":true,"zones":[{"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"is_active":false,"postal_codes":["10115"]}]}'),
  ('no_active_zone','{"is_enabled":true,"zones":[]}'),
  ('invalid_payload','{"zones":[]}'),
  ('invalid_payload','{"is_enabled":"true","zones":[]}'),
  ('invalid_payload','{"is_enabled":true}'),
  ('invalid_payload','[]'),
  ('invalid_zone','{"is_enabled":false,"zones":["Mitte"]}'),
  ('invalid_zone_id','{"is_enabled":true,"zones":[{"id":"d1100000-0000-4000-8000-0000000001b1","name":"Fremd","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('invalid_zone_id','{"is_enabled":true,"zones":[{"id":"d1100000-0000-4000-8000-0000000001a1","name":"A","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10115"]},{"id":"d1100000-0000-4000-8000-0000000001a1","name":"B","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10117"]}]}'),
  ('invalid_zone_id','{"is_enabled":true,"zones":[{"id":"zone-1","name":"Mitte","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10115"]}]}'),
  ('too_many_zones',jsonb_build_object('is_enabled',true,'zones',(select jsonb_agg(jsonb_build_object('name','Z'||i,'delivery_fee_cents',0,'minimum_order_cents',0,'postal_codes',jsonb_build_array((10000+i)::text))) from generate_series(1,51) i))::text),
  ('too_many_postal_codes',jsonb_build_object('is_enabled',true,'zones',jsonb_build_array(jsonb_build_object('name','Z','delivery_fee_cents',0,'minimum_order_cents',0,'postal_codes',(select jsonb_agg((10000+i)::text) from generate_series(1,1001) i))))::text)
 ) c(reason,payload) loop
  v := dev011.try_save(r.payload::jsonb);
  n := n + 1;
  assert v='22023 '||r.reason,format('Z-05 expected %s, got %s for %s',r.reason,v,left(r.payload,160));
 end loop;
 assert (select s from dev011.before)=public.get_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a'),'Z-05 configuration changed';
 raise notice 'PASS Z-05 % invalid payloads refused with 22023 and their reason; the configuration is unchanged', n;
end $$;
reset role; select dev011.claims(null);
do $$ begin
 assert (select audits from dev011.before)=(select count(*) from public.tenant_admin_audit_events where tenant_id='d1100000-0000-4000-8000-00000000000a'),'Z-05 audit rows written';
end $$;
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v_state text; v_message text; v_detail text; begin
 perform public.save_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a','{"is_enabled":true,"zones":[
   {"name":"Mitte","delivery_fee_cents":250,"minimum_order_cents":0,"postal_codes":["10115"]},
   {"name":"Nord","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10119","10115"]}]}','api');
 raise exception 'Z-05b duplicate accepted';
exception when invalid_parameter_value then
 get stacked diagnostics v_message = message_text, v_detail = pg_exception_detail;
 assert v_detail::jsonb='{"reason":"duplicate_postal_code","zone":2,"postal_code":"10115","other_zone":1}'::jsonb,'Z-05b detail '||v_detail;
 assert v_message='Postal code 10115 is in zone 1 and zone 2; a postal code belongs to one zone only','Z-05b message '||v_message;
 raise notice 'PASS Z-05b the error names the postal code and both zone positions for UI and API callers';
end $$;

-- Z-06 a failure after the writes began (here: the audit insert) rolls back the whole save.
reset role; select dev011.claims(null);
create function dev011.fail_audit() returns trigger language plpgsql as $$ begin raise exception 'simulated failure'; end $$;
create trigger dev011_fail_audit before insert on public.tenant_admin_audit_events for each row execute function dev011.fail_audit();
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v text; begin
 v := dev011.try_save('{"is_enabled":false,"zones":[{"id":"d1100000-0000-4000-8000-0000000001a1","name":"Mitte","delivery_fee_cents":0,"minimum_order_cents":0,"postal_codes":["10119"]}]}');
 assert v like 'P0001%','Z-06 '||v;
 assert (select s from dev011.before)=public.get_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a'),'Z-06 partial write survived';
end $$;
reset role; select dev011.claims(null);
drop trigger dev011_fail_audit on public.tenant_admin_audit_events;
do $$ begin
 assert dev011.layout()='Mitte:10115,10178|Nord:10117,10119','Z-06 layout';
 assert dev011.try_delivery('10117')='400','Z-06 10117 still delivers';
 raise notice 'PASS Z-06 an error during the write phase leaves the previous configuration completely in place';
end $$;

-- Z-07 role model A: owners and admins of an active tenant only; source must be admin_ui, api or ai.
reset role; select dev011.claims(:'admin_a'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before),p_source=>'ai')='ok','Z-07 admin'; end $$;
reset role; select dev011.claims(:'staff_a'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before))='42501 Only owners and admins of an active restaurant may do this','Z-07 staff'; end $$;
reset role; select dev011.claims(:'kitchen_a'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before)) like '42501 %','Z-07 kitchen'; end $$;
reset role; select dev011.claims(:'driver_a'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before)) like '42501 %','Z-07 driver'; end $$;
reset role; select dev011.claims(:'owner_b'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before)) like '42501 %','Z-07 owner of B on A'; end $$;
reset role; select dev011.claims(:'owner_s'); set role authenticated;
do $$ begin
 assert dev011.try_save('{"is_enabled":false,"zones":[]}','d1100000-0000-4000-8000-00000000000e') like '42501 %','Z-07 suspended owner';
end $$;
reset role; select dev011.claims(null); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before)) like '42501 %','Z-07 no session'; end $$;
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ begin assert dev011.try_save((select s from dev011.before),p_source=>'browser')='22023 Invalid source','Z-07 source'; end $$;
reset role;
set role anon;
do $$ begin
 begin perform public.save_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a','{"is_enabled":false,"zones":[]}');
  raise exception 'Z-07 anon saved'; exception when insufficient_privilege then null; end;
end $$;
reset role; select dev011.claims(null);
do $$ begin
 assert public.delivery_settings_snapshot('d1100000-0000-4000-8000-00000000000e')->>'is_enabled'='true','Z-07 suspended tenant changed';
 raise notice 'PASS Z-07 staff, kitchen, driver, other tenants, suspended tenants, anon and no session are refused; bad source refused';
end $$;

-- Z-08 audit: one row per effective change with actor, role, channel and both configurations; a no-op save
-- writes none.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ begin
 assert dev011.try_save((select s from dev011.before),p_source=>'api')='ok','Z-08 no-op save';
 assert dev011.try_save('{"is_enabled":true,"zones":[
   {"id":"d1100000-0000-4000-8000-0000000001a1","name":"Mitte","delivery_fee_cents":300,"minimum_order_cents":1500,"postal_codes":["10115","10178"]},
   {"id":"d1100000-0000-4000-8000-0000000001a2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"postal_codes":["10117","10119"]}]}',p_source=>'ai')='ok','Z-08 change';
end $$;
reset role; select dev011.claims(null);
do $$ declare e record; n int; begin
 select count(*) into n from public.tenant_admin_audit_events where tenant_id='d1100000-0000-4000-8000-00000000000a';
 assert n=(select audits from dev011.before)+1,'Z-08 audit rows '||n;
 select * into e from public.tenant_admin_audit_events where tenant_id='d1100000-0000-4000-8000-00000000000a' order by created_at desc, id desc limit 1;
 assert e.action='delivery_settings.saved' and e.target='delivery' and e.source='ai' and e.actor_role='owner'
   and e.actor_user_id='d1100000-0000-4000-8000-0000000000a1','Z-08 audit row '||row_to_json(e);
 assert e.previous=(select s from dev011.before),'Z-08 previous';
 assert (e.next->'zones'->0->>'delivery_fee_cents')='300' and e.next=public.delivery_settings_snapshot('d1100000-0000-4000-8000-00000000000a'),'Z-08 next';
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id='d1100000-0000-4000-8000-00000000000c' and action='delivery_settings.saved' and actor_role='owner' and source='admin_ui')=1,'Z-08 L repair audited';
 raise notice 'PASS Z-08 effective changes are audited with actor, role, source, previous and next; no-op saves are not';
end $$;
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ begin
 assert (select count(*) from public.tenant_admin_audit_events where action='delivery_settings.saved')=3,'Z-08b owner reads own audit rows only';
end $$;
reset role; select dev011.claims(:'staff_a'); set role authenticated;
do $$ begin
 assert (select count(*) from public.tenant_admin_audit_events)=0,'Z-08b staff reads audit rows';
 raise notice 'PASS Z-08b the audit trail is readable by owners and admins of the tenant only';
end $$;

-- Z-09 every member reads the configuration through get_delivery_settings_v1; non-members are refused.
reset role; select dev011.claims(:'driver_a'); set role authenticated;
do $$ begin
 assert (public.get_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a')->'zones'->0->>'name')='Mitte','Z-09 driver read';
 begin perform public.get_delivery_settings_v1('d1100000-0000-4000-8000-00000000000b');
  raise exception 'Z-09 driver of A read B'; exception when insufficient_privilege then null; end;
 raise notice 'PASS Z-09 members read the configuration through the RPC, other tenants are refused';
end $$;

-- Z-10 zones missing from the payload are deleted with their postal codes; a zone without id is created; the
-- array order is the display order; an inactive zone may be empty and its codes do not deliver; fee and minimum
-- have no platform cap beyond the integer column.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v jsonb; begin
 v := public.save_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a','{"is_enabled":true,"zones":[
   {"name":"Süd","delivery_fee_cents":500,"minimum_order_cents":2500,"postal_codes":["10965"]},
   {"id":"d1100000-0000-4000-8000-0000000001a2","name":"Nord","delivery_fee_cents":400,"minimum_order_cents":2000,"is_active":false,"postal_codes":["10119"]},
   {"name":"Leer","delivery_fee_cents":1000000,"minimum_order_cents":2147483647,"is_active":false,"postal_codes":[]}]}','admin_ui');
 assert jsonb_array_length(v->'zones')=3,'Z-10 zones '||v;
 assert (v->'zones'->0->>'name')='Süd' and (v->'zones'->0->>'sort_order')='0' and (v->'zones'->0->>'id') is not null,'Z-10 new zone '||v;
 assert (v->'zones'->1->>'id')='d1100000-0000-4000-8000-0000000001a2' and (v->'zones'->1->>'sort_order')='1','Z-10 kept zone '||v;
 assert (v->'zones'->2->>'delivery_fee_cents')='1000000' and (v->'zones'->2->>'minimum_order_cents')='2147483647','Z-10 large amounts '||v;
end $$;
reset role; select dev011.claims(null);
do $$ declare v text; begin
 assert not exists(select 1 from public.tenant_delivery_zones where id='d1100000-0000-4000-8000-0000000001a1'),'Z-10 removed zone still there';
 assert (select count(*) from public.tenant_delivery_zone_postal_codes where tenant_id='d1100000-0000-4000-8000-00000000000a')=2,'Z-10 orphan postal codes';
 v := dev011.try_delivery('10965'); assert v='500','Z-10 new zone fee '||v;
 v := dev011.try_delivery('10115'); assert v like '%outside the delivery area%','Z-10 removed postal code '||v;
 v := dev011.try_delivery('10119'); assert v like '%outside the delivery area%','Z-10 inactive zone '||v;
 assert (select string_agg(name,',' order by sort_order) from public.tenant_delivery_zones where tenant_id='d1100000-0000-4000-8000-00000000000a')='Süd,Nord,Leer','Z-10 order';
 raise notice 'PASS Z-10 removed zones go with their postal codes, new zones are created, order follows the payload, inactive zones do not deliver, large amounts are kept';
end $$;

-- Z-11 delivery can be switched off with no zones at all; checkout then refuses delivery.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ begin assert dev011.try_save('{"is_enabled":false,"zones":[]}')='ok','Z-11 switch off'; end $$;
reset role; select dev011.claims(null);
do $$ declare v text; begin
 assert (select count(*) from public.tenant_delivery_zones where tenant_id='d1100000-0000-4000-8000-00000000000a')=0,'Z-11 zones left';
 v := dev011.try_delivery('10965'); assert v like '%Delivery is currently unavailable%','Z-11 '||v;
 raise notice 'PASS Z-11 delivery switched off without zones; checkout refuses delivery';
end $$;

-- Z-12 tenants are independent: the same postal code may exist in different tenants, non-German formats work,
-- and tenant B is untouched by everything above.
reset role; select dev011.claims(:'owner_b'); set role authenticated;
do $$ begin
 assert dev011.try_save('{"is_enabled":true,"zones":[{"id":"d1100000-0000-4000-8000-0000000001b1","name":"Soho","delivery_fee_cents":300,"minimum_order_cents":1000,"postal_codes":["W1D 3QF","W1F-0AB","10115"]}]}',
  'd1100000-0000-4000-8000-00000000000b')='ok','Z-12 B save';
end $$;
reset role; select dev011.claims(null);
do $$ begin
 assert dev011.layout('d1100000-0000-4000-8000-00000000000b')='Soho:10115,W1D 3QF,W1F-0AB','Z-12 B layout';
 raise notice 'PASS Z-12 tenant-scoped: B keeps its own zones and postal code formats';
end $$;

-- Z-13 postal codes are normalized (trimmed, inner whitespace collapsed, upper case) when saved and at checkout,
-- so the customer's spelling does not matter; a lower-case code stored before DEV-011 still matches.
reset role; select dev011.claims(:'owner_a'); set role authenticated;
do $$ declare v jsonb; begin
 v := public.save_delivery_settings_v1('d1100000-0000-4000-8000-00000000000a','{"is_enabled":true,"zones":[
   {"name":"London","delivery_fee_cents":350,"minimum_order_cents":0,"postal_codes":["w1d  3qf"," 10115 ","W1D 3QF"]}]}','admin_ui');
 assert v->'zones'->0->'postal_codes'='["10115","W1D 3QF"]'::jsonb,'Z-13 stored codes '||v;
end $$;
reset role; select dev011.claims(null);
insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code)
select id,tenant_id,'sw1a 1aa' from public.tenant_delivery_zones where tenant_id='d1100000-0000-4000-8000-00000000000a';
do $$ declare v text; begin
 v := dev011.try_delivery('W1D 3QF'); assert v='350','Z-13 exact '||v;
 v := dev011.try_delivery(' w1d   3qf '); assert v='350','Z-13 lower case and extra spaces '||v;
 v := dev011.try_delivery('SW1A  1AA'); assert v='350','Z-13 legacy lower-case row '||v;
 v := dev011.try_delivery('W1D 3QG'); assert v like '%outside the delivery area%','Z-13 other code '||v;
 raise notice 'PASS Z-13 postal codes are stored normalized and checkout matches them regardless of case and spacing';
end $$;
