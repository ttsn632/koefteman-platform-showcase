-- HACCP-Temperaturprotokoll (202611251001). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- H-01 Data API privileges: anon reaches nothing; authenticated reads the log and never writes it (append-only through
-- the RPC); the service role may add (the sensor import) but neither change nor delete a row.
do $$ declare p text; begin
 foreach p in array array['select','insert','update','delete'] loop
  assert not has_table_privilege('anon','public.haccp_devices',p), 'anon '||p||' devices';
  assert not has_table_privilege('anon','public.haccp_temperature_readings',p), 'anon '||p||' readings';
  assert has_table_privilege('authenticated','public.haccp_devices',p), 'authenticated lacks '||p||' on devices';
 end loop;
 assert has_table_privilege('authenticated','public.haccp_temperature_readings','select'), 'authenticated cannot read readings';
 foreach p in array array['insert','update','delete','truncate'] loop
  assert not has_table_privilege('authenticated','public.haccp_temperature_readings',p), 'authenticated may '||p||' readings';
 end loop;
 assert has_table_privilege('service_role','public.haccp_temperature_readings','insert'), 'service_role cannot insert readings';
 foreach p in array array['update','delete','truncate'] loop
  assert not has_table_privilege('service_role','public.haccp_temperature_readings',p), 'service_role may '||p||' readings';
 end loop;
 assert not has_function_privilege('anon','public.record_haccp_readings_v1(uuid,text,text,jsonb,date,boolean,text)','execute'), 'anon may record';
 assert has_function_privilege('authenticated','public.record_haccp_readings_v1(uuid,text,text,jsonb,date,boolean,text)','execute'), 'authenticated may not record';
 raise notice 'PASS H-01 privileges: log append-only, anon nothing';
end $$;

-- H-02 devices: owner/admin/staff/kitchen of A read A's devices only; driver, cashier, anon and another restaurant see
-- none of them.
do $$ declare a text; v text; begin
 foreach a in array array['owner_a','admin_a','staff_a','kitchen_a'] loop
  v := hc.as(a, $q$select count(*)::text from public.haccp_devices$q$);
  assert v = '4', a||' sees '||v||' devices';
 end loop;
 foreach a in array array['driver_a','cashier_a','nobody'] loop
  v := hc.as(a, $q$select count(*)::text from public.haccp_devices$q$);
  assert v = '0', a||' sees '||v||' devices';
 end loop;
 v := hc.as('anon', $q$select count(*)::text from public.haccp_devices$q$);
 assert v like 'ERR:42501%', 'anon reads devices: '||v;
 v := hc.as('kitchen_b', $q$select count(*)::text from public.haccp_devices$q$);
 assert v = '1', 'kitchen_b sees '||v||' devices';
 raise notice 'PASS H-02 devices readable by owner/admin/staff/kitchen of the restaurant only';
end $$;

-- H-03 devices: owner and admin create, change and switch off; staff and kitchen are refused; nobody writes into
-- another restaurant or a suspended one; the limit range and the kind are checked.
do $$ declare v text; begin
 v := hc.as('owner_a', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','Getränke','cooling',7) returning name$q$);
 assert v = 'Getränke', 'owner insert: '||v;
 v := hc.as('admin_a', $q$update public.haccp_devices set max_celsius = 6 where name = 'Getränke' returning max_celsius::text$q$);
 assert v = '6.0', 'admin update: '||v;
 v := hc.as('kitchen_a', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','K','cooling',7) returning name$q$);
 assert v like 'ERR:42501%', 'kitchen insert: '||v;
 v := hc.as('staff_a', $q$update public.haccp_devices set max_celsius = 20 where name = 'Getränke' returning name$q$);
 assert v is null, 'staff update changed a row: '||coalesce(v,'');
 v := hc.as('kitchen_a', $q$delete from public.haccp_devices where name = 'Getränke' returning name$q$);
 assert v is null, 'kitchen delete removed a row: '||coalesce(v,'');
 v := hc.as('owner_b', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','X','cooling',7) returning name$q$);
 assert v like 'ERR:42501%', 'owner_b inserts into A: '||v;
 v := hc.as('owner_a', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','Heiß','cooling',30) returning name$q$);
 assert v like 'ERR:23514%', 'limit 30 accepted: '||v;
 v := hc.as('owner_a', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','Ofen','oven',7) returning name$q$);
 assert v like 'ERR:23514%', 'kind oven accepted: '||v;
 v := hc.as('owner_a', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius) values ('f2000000-0000-4000-8000-00000000000a','getränke','cooling',7) returning name$q$);
 assert v like 'ERR:23505%', 'second active device of the same name: '||v;
 v := hc.as('admin_a', $q$update public.haccp_devices set is_active = false where name = 'Getränke' returning is_active::text$q$);
 assert v = 'false', 'switch off: '||v;
 assert public.haccp_core_min('koefte') = 72 and public.haccp_core_min('poultry') = 75 and public.haccp_core_min('hot_holding') = 65, 'core limits';
 raise notice 'PASS H-03 devices written by owner/admin of an active restaurant only; limits and kinds checked';
end $$;

-- H-04 a round within the limits: kitchen records all four devices; who (account, role, initials) and when (server
-- time, business date of the restaurant) are stored; the limit and the name come from the device.
do $$ declare v text; r record; begin
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', jsonb_build_array(
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',4.04),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',1.5),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000303','celsius',3),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000304','celsius',-20.5)), ' AK ');
 assert v not like 'ERR:%', 'opening round refused: '||v;
 assert (v::jsonb ->> 'outOfLimit') = '0' and jsonb_array_length(v::jsonb -> 'ids') = 4, 'answer: '||v;
 select count(*) n, bool_and(recorded_by = hc.uid('kitchen_a')) who, bool_and(recorded_role = 'kitchen') role,
        bool_and(recorded_by_name = 'AK') initials, bool_and(measured_at > now() - interval '1 minute') at_now,
        bool_and(business_date = (now() at time zone 'Europe/Berlin')::date) on_day, bool_and(source = 'manual') manual,
        bool_and(not out_of_limit) ok
   into r from public.haccp_temperature_readings where tenant_id = 'f2000000-0000-4000-8000-00000000000a' and round = 'opening';
 assert r.n = 4 and r.who and r.role and r.initials and r.at_now and r.on_day and r.manual and r.ok, 'stored: '||row_to_json(r)::text;
 assert (select celsius = 4.0 and limit_celsius = 7 and device_name = 'Kühlschrank Küche' from public.haccp_temperature_readings
   where device_id = 'f2000000-0000-4000-8000-000000000301'), 'value rounded / limit or name not from the device';
 -- The kitchen reads its log; another restaurant does not.
 v := hc.as('kitchen_a', $q$select count(*)::text from public.haccp_temperature_readings$q$);
 assert v = '4', 'kitchen_a reads '||v;
 v := hc.as('owner_b', $q$select count(*)::text from public.haccp_temperature_readings$q$);
 assert v = '0', 'owner_b reads '||v;
 v := hc.as('driver_a', $q$select count(*)::text from public.haccp_temperature_readings$q$);
 assert v = '0', 'driver_a reads '||v;
 raise notice 'PASS H-04 round recorded with who/when; limit and name from the device; log readable in the restaurant only';
end $$;

-- H-05 out of limit: refused without a corrective action (nothing of the round written), accepted with one; a value
-- above the limit cannot be hidden by a client limit (the RPC ignores any limit sent).
do $$ declare v text; n_before integer; begin
 select count(*) into n_before from public.haccp_temperature_readings;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', jsonb_build_array(
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',5),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',3.2,'limit',10)));
 assert v = 'ERR:23514:action_required', 'out of limit without action: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', jsonb_build_array(
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',3.2,'action','  ')));
 assert v = 'ERR:23514:action_required', 'blank action accepted: '||v;
 assert (select count(*) from public.haccp_temperature_readings) = n_before, 'a refused round wrote rows';
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', jsonb_build_array(
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',5),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',3.2,'action','Ware umgelagert, Techniker gerufen'),
   jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000304','celsius',-15,'action','Tür war offen, geschlossen')));
 assert v not like 'ERR:%' and (v::jsonb ->> 'outOfLimit') = '2', 'closing with actions: '||v;
 assert (select count(*) from public.haccp_temperature_readings where round = 'closing' and out_of_limit and corrective_action is not null) = 2,
   'out-of-limit rows not stored with their action';
 -- The table itself refuses a typed-in out-of-limit row without an action. A sensor value may be out of limit without
 -- one (202612021431: the thermometer cannot write an action; it is required on the sensor alarm instead).
 begin
  insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,source,recorded_by_name,business_date)
  values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000301','Kühlschrank Küche','spot',9,'max',7,'manual','AK',current_date);
  raise exception 'table accepted an out-of-limit row without action';
 exception when check_violation then null; end;
 raise notice 'PASS H-05 out of limit needs a corrective action (RPC and table); a refused round writes nothing';
end $$;

-- H-06 core temperature spot check: limits fixed per type (Köfte 72, Geflügel 75, Heißhalten 65), below needs an
-- action; only in round spot; an unknown type or no product refused.
do $$ declare v text; begin
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', jsonb_build_array(
   jsonb_build_object('coreType','koefte','product','Köfte im Brot','celsius',74.5),
   jsonb_build_object('coreType','hot_holding','product','Reis','celsius',66)));
 assert v not like 'ERR:%' and (v::jsonb ->> 'outOfLimit') = '0', 'core within limits: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', jsonb_build_array(
   jsonb_build_object('coreType','poultry','product','Hähnchen','celsius',74)));
 assert v = 'ERR:23514:action_required', 'poultry 74 without action: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', jsonb_build_array(
   jsonb_build_object('coreType','poultry','product','Hähnchen','celsius',74,'action','Weiter gegart bis 80 °C')));
 assert v not like 'ERR:%' and (v::jsonb ->> 'outOfLimit') = '1', 'poultry with action: '||v;
 assert (select limit_celsius = 75 and limit_type = 'min' and out_of_limit from public.haccp_temperature_readings where product = 'Hähnchen'),
   'poultry limit not 75';
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', jsonb_build_array(
   jsonb_build_object('coreType','koefte','product','Köfte','celsius',80)));
 assert v = 'ERR:22023:invalid_core', 'core in round opening: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', jsonb_build_array(
   jsonb_build_object('coreType','soup','product','Suppe','celsius',80)));
 assert v = 'ERR:22023:invalid_core', 'unknown core type: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', jsonb_build_array(
   jsonb_build_object('coreType','koefte','product',' ','celsius',80)));
 assert v = 'ERR:22023:invalid_core', 'core without product: '||v;
 raise notice 'PASS H-06 core temperature with fixed limits per type';
end $$;

-- H-07 who may record: owner, admin, staff, kitchen of an active restaurant. Driver, cashier, anon, a non-member,
-- another restaurant's kitchen (also with its own device id) and the kitchen of a suspended restaurant are refused.
do $$ declare a text; v text; e jsonb := jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',3)); begin
 foreach a in array array['owner_a','admin_a','staff_a'] loop
  v := hc.record(a,'f2000000-0000-4000-8000-00000000000a','spot', e);
  assert v not like 'ERR:%', a||' refused: '||v;
 end loop;
 foreach a in array array['driver_a','cashier_a','nobody','kitchen_b'] loop
  v := hc.record(a,'f2000000-0000-4000-8000-00000000000a','spot', e);
  assert v like 'ERR:42501%', a||' recorded: '||v;
 end loop;
 v := hc.as('anon', format('select public.record_haccp_readings_v1(%L,%L,%L,%L::jsonb)::text','f2000000-0000-4000-8000-00000000000a','spot','X',e));
 assert v like 'ERR:42501%', 'anon recorded: '||v;
 -- Restaurant B's kitchen cannot write A's device into its own log either.
 v := hc.record('kitchen_b','f2000000-0000-4000-8000-00000000000b','spot', e);
 assert v = 'ERR:22023:unknown_device', 'foreign device accepted: '||v;
 v := hc.record('kitchen_s','f2000000-0000-4000-8000-000000000005','spot',
   jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000351','celsius',3)));
 assert v like 'ERR:42501%', 'suspended restaurant recorded: '||v;
 -- A switched-off device takes no new values.
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot',
   jsonb_build_array(jsonb_build_object('deviceId',(select id from public.haccp_devices where name = 'Getränke'),'celsius',3)));
 assert v = 'ERR:22023:unknown_device', 'switched-off device accepted: '||v;
 raise notice 'PASS H-07 recording only for owner/admin/staff/kitchen of an active restaurant and its own active devices';
end $$;

-- H-08 input checks: initials required, round, entries (empty, too many, not a number, out of range), business date
-- today or yesterday only (a closing after midnight), source.
do $$ declare v text; e jsonb := jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',3));
  v_today date := (now() at time zone 'Europe/Berlin')::date; begin
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, '  ');
 assert v = 'ERR:22023:invalid_name', 'no initials: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','lunch', e);
 assert v = 'ERR:22023:invalid_round', 'round lunch: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', '[]');
 assert v = 'ERR:22023:invalid_entries', 'empty entries: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening',
   (select jsonb_agg(e -> 0) from generate_series(1,51)));
 assert v = 'ERR:22023:invalid_entries', '51 entries: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening',
   jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius','3')));
 assert v = 'ERR:22023:invalid_value', 'celsius as text: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening',
   jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000301','celsius',200)));
 assert v = 'ERR:22023:invalid_value', 'celsius 200: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', e, 'AK', v_today - 1);
 assert v not like 'ERR:%' and (v::jsonb ->> 'businessDate') = (v_today - 1)::text, 'yesterday refused: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', e, 'AK', v_today - 2);
 assert v = 'ERR:22023:invalid_date', 'two days back: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', e, 'AK', v_today + 1);
 assert v = 'ERR:22023:invalid_date', 'tomorrow: '||v;
 v := hc.as('kitchen_a', format('select public.record_haccp_readings_v1(%L,%L,%L,%L::jsonb,null,false,%L)::text','f2000000-0000-4000-8000-00000000000a','spot','AK',e,'ai'));
 assert v like 'ERR:22023%', 'source ai: '||v;
 raise notice 'PASS H-08 input checks (initials, round, entries, value, business date, source)';
end $$;

-- H-09 prepared for radio thermometers: a sensor row needs the sensor's id (no initials), a resend of the same value is
-- refused as a duplicate; a manual row cannot carry a sensor id (the import itself: supabase/tests/haccp_sensors).
do $$ declare v text; begin
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,source,sensor_reading_id,business_date)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000301','Kühlschrank Küche','spot',4,'max',7,'sensor','shelly-1',current_date) returning source$q$);
 assert v = 'sensor', 'sensor row: '||v;
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,source,sensor_reading_id,business_date)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000301','Kühlschrank Küche','spot',4,'max',7,'sensor','shelly-1',current_date) returning source$q$);
 assert v like 'ERR:23505%', 'duplicate sensor value: '||v;
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,source,business_date)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000301','Kühlschrank Küche','spot',4,'max',7,'sensor',current_date) returning source$q$);
 assert v like 'ERR:23514%', 'sensor row without sensor id: '||v;
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,source,recorded_by_name,sensor_reading_id,business_date)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000301','Kühlschrank Küche','spot',4,'max',7,'manual','AK','x',current_date) returning source$q$);
 assert v like 'ERR:23514%', 'manual row with sensor id: '||v;
 v := hc.as('owner_a', $q$update public.haccp_devices set external_id = 'shellyht-ab12' where id = 'f2000000-0000-4000-8000-000000000301' returning external_id$q$);
 assert v = 'shellyht-ab12', 'external id: '||v;
 v := hc.as('owner_b', $q$insert into public.haccp_devices(tenant_id,name,kind,max_celsius,external_id) values ('f2000000-0000-4000-8000-00000000000b','B2','cooling',7,'shellyht-ab12') returning name$q$);
 assert v = 'B2', 'the same external id in another restaurant refused: '||v;
 raise notice 'PASS H-09 sensor rows prepared (sensor id required, unique per device)';
end $$;

-- H-10 the log stays: nobody updates or deletes a reading through the Data API; a device with entries cannot be
-- deleted (switch it off instead); changing a device keeps the name and limit stored with its old entries.
do $$ declare a text; v text; begin
 foreach a in array array['owner_a','kitchen_a','service_role'] loop
  v := hc.as(a, $q$update public.haccp_temperature_readings set celsius = 1 returning id::text$q$);
  assert v like 'ERR:42501%', a||' updated a reading: '||coalesce(v,'');
  v := hc.as(a, $q$delete from public.haccp_temperature_readings returning id::text$q$);
  assert v like 'ERR:42501%', a||' deleted a reading: '||coalesce(v,'');
 end loop;
 v := hc.as('owner_a', $q$delete from public.haccp_devices where id = 'f2000000-0000-4000-8000-000000000301' returning name$q$);
 assert v like 'ERR:23503%', 'device with entries deleted: '||coalesce(v,'');
 v := hc.as('owner_a', $q$update public.haccp_devices set name = 'Kühlung 1', max_celsius = 5 where id = 'f2000000-0000-4000-8000-000000000301' returning name$q$);
 assert v = 'Kühlung 1', 'rename: '||v;
 assert not exists(select 1 from public.haccp_temperature_readings where device_id = 'f2000000-0000-4000-8000-000000000301'
   and (device_name <> 'Kühlschrank Küche' or limit_celsius <> 7)), 'old entries changed with the device';
 -- A device without entries can be deleted.
 v := hc.as('owner_b', $q$delete from public.haccp_devices where name = 'B2' returning name$q$);
 assert v = 'B2', 'device without entries not deleted: '||coalesce(v,'');
 raise notice 'PASS H-10 log append-only; device with entries kept; old entries keep name and limit';
end $$;

-- H-11 Nachtrag (backfill): a past day from 06.11.2026 on, morning (opening) or evening (closing) round only; stored
-- without measuring time, marked as backfilled, entered_at and who entered it from the server; no earlier day, no
-- future day, no core entry; out of limit still needs a corrective action. A live row cannot pose as backfilled or the
-- other way round.
do $$ declare v text; r record; e jsonb := jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',1.8));
  v_today date := (now() at time zone 'Europe/Berlin')::date; begin
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, 'MK', date '2026-11-06', true);
 assert v not like 'ERR:%' and (v::jsonb ->> 'backfill') = 'true', 'backfill 06.11. refused: '||v;
 select * into r from public.haccp_temperature_readings where business_date = date '2026-11-06';
 assert r.is_backfill and r.measured_at is null and r.entered_at > now() - interval '1 minute' and r.recorded_by = hc.uid('kitchen_a')
   and r.recorded_by_name = 'MK' and r.round = 'opening', 'backfill row: '||row_to_json(r)::text;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing', e, 'MK', v_today, true);
 assert v not like 'ERR:%', 'backfill today refused: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, 'MK', date '2026-11-05', true);
 assert v = 'ERR:22023:invalid_date', 'backfill 05.11.: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, 'MK', v_today + 1, true);
 assert v = 'ERR:22023:invalid_date', 'backfill tomorrow: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, 'MK', null, true);
 assert v = 'ERR:22023:invalid_date', 'backfill without a day: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','spot', e, 'MK', date '2026-11-10', true);
 assert v = 'ERR:22023:invalid_round', 'backfill spot: '||v;
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','closing',
   jsonb_build_array(jsonb_build_object('deviceId','f2000000-0000-4000-8000-000000000302','celsius',3)), 'MK', date '2026-11-10', true);
 assert v = 'ERR:23514:action_required', 'backfill out of limit without action: '||v;
 -- A live entry for an old day is still refused (only a backfill may go back).
 v := hc.record('kitchen_a','f2000000-0000-4000-8000-00000000000a','opening', e, 'MK', date '2026-11-10', false);
 assert v = 'ERR:22023:invalid_date', 'live entry for 10.11.: '||v;
 -- The table: a backfilled row with a measuring time, or a live row without one, is refused.
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,recorded_by_name,business_date,is_backfill)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000302','Hackfleisch','opening',1,'max',2,'MK','2026-11-10',true) returning id::text$q$);
 assert v like 'ERR:23514%', 'backfill with measuring time: '||v;
 v := hc.as('service_role', $q$insert into public.haccp_temperature_readings(tenant_id,kind,device_id,device_name,round,celsius,limit_type,limit_celsius,recorded_by_name,business_date,measured_at)
   values ('f2000000-0000-4000-8000-00000000000a','device','f2000000-0000-4000-8000-000000000302','Hackfleisch','opening',1,'max',2,'MK','2026-11-10',null) returning id::text$q$);
 assert v like 'ERR:23514%', 'live row without measuring time: '||v;
 raise notice 'PASS H-11 backfill from 06.11.2026, marked, without measuring time, entered_at from the server';
end $$;

-- H-12 reminder settings: default both rounds (no row); owner/admin change them, kitchen and staff read but cannot
-- change; at least one round stays on.
do $$ declare v text; begin
 v := hc.as('kitchen_a', $q$select count(*)::text from public.haccp_settings$q$);
 assert v = '0', 'settings row before any change: '||v;
 v := hc.as('owner_a', $q$insert into public.haccp_settings(tenant_id,remind_opening,remind_closing) values ('f2000000-0000-4000-8000-00000000000a',true,false) returning remind_closing::text$q$);
 assert v = 'false', 'owner insert settings: '||v;
 v := hc.as('kitchen_a', $q$select remind_opening::text||remind_closing::text from public.haccp_settings$q$);
 assert v = 'truefalse', 'kitchen reads settings: '||coalesce(v,'');
 v := hc.as('kitchen_a', $q$update public.haccp_settings set remind_closing = true returning tenant_id::text$q$);
 assert v is null, 'kitchen changed settings';
 v := hc.as('admin_a', $q$update public.haccp_settings set remind_opening = false returning tenant_id::text$q$);
 assert v like 'ERR:23514%', 'both reminders off: '||coalesce(v,'');
 v := hc.as('owner_b', $q$insert into public.haccp_settings(tenant_id) values ('f2000000-0000-4000-8000-00000000000a') returning tenant_id::text$q$);
 assert v like 'ERR:%', 'owner_b wrote A settings: '||coalesce(v,'');
 v := hc.as('anon', $q$select count(*)::text from public.haccp_settings$q$);
 assert v like 'ERR:42501%', 'anon reads settings: '||v;
 raise notice 'PASS H-12 reminder settings (default 2x, owner/admin change, at least one round)';
end $$;
