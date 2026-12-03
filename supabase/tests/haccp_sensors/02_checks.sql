-- Funk-Thermometer (202612021431_haccp_switchbot_sensors.sql). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- S-01 Data API privileges: the account table (Vault reference) is closed to every browser role; alarms and owner
-- events are read-only for authenticated; the service-role functions are not callable by anon or authenticated.
do $$ declare p text; f text; begin
 foreach p in array array['select','insert','update','delete'] loop
  assert not has_table_privilege('anon','public.haccp_sensor_accounts',p), 'anon '||p||' accounts';
  assert not has_table_privilege('authenticated','public.haccp_sensor_accounts',p), 'authenticated '||p||' accounts';
  assert not has_table_privilege('anon','public.haccp_sensor_alarms',p), 'anon '||p||' alarms';
  assert not has_table_privilege('anon','public.tenant_owner_events',p), 'anon '||p||' events';
 end loop;
 foreach p in array array['insert','update','delete','truncate'] loop
  assert not has_table_privilege('authenticated','public.haccp_sensor_alarms',p), 'authenticated may '||p||' alarms';
  assert not has_table_privilege('authenticated','public.tenant_owner_events',p), 'authenticated may '||p||' events';
 end loop;
 assert has_table_privilege('authenticated','public.haccp_sensor_alarms','select'), 'authenticated cannot read alarms';
 assert has_table_privilege('authenticated','public.tenant_owner_events','select'), 'authenticated cannot read events';
 foreach f in array array['public.save_switchbot_account_v1(uuid,uuid,text,text,integer,text)','public.clear_switchbot_account_v1(uuid,uuid,text)',
   'public.switchbot_credentials_v1(uuid)','public.claim_haccp_sensor_polls_v1(integer,uuid)','public.record_haccp_sensor_poll_v1(uuid,jsonb,integer,text)',
   'public.evaluate_haccp_sensor_alarms_v1(uuid)','public.claim_haccp_sensor_alarm_mails_v1(integer)','public.record_haccp_sensor_alarm_mail_v1(uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'), 'authenticated may execute '||f;
  assert has_function_privilege('service_role',f,'execute'), 'service_role may not execute '||f;
 end loop;
 foreach f in array array['public.get_haccp_sensor_status_v1(uuid)','public.set_haccp_device_sensor_v1(uuid,uuid,text,text,text)',
   'public.close_haccp_sensor_alarm_v1(uuid,uuid,text,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'), 'authenticated may not execute '||f;
 end loop;
 raise notice 'PASS S-01 privileges: account closed, alarms/events read-only, service functions not for browsers';
end $$;

-- S-02 connecting: owner or admin of the restaurant only (re-checked in the function); token and secret only in Vault;
-- a second save replaces the secret instead of adding one; malformed credentials refused; audited without the secret.
do $$ declare v text; begin
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000204','f3000000-0000-4000-8000-00000000000a','TOKENaaaa0123456789bbbb','SECRETcc01',1,'admin_ui')::text$q$);
 assert v like 'ERR:42501%', 'kitchen connects: '||v;
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000211','f3000000-0000-4000-8000-00000000000a','TOKENaaaa0123456789bbbb','SECRETcc01',1,'admin_ui')::text$q$);
 assert v like 'ERR:42501%', 'owner of B connects A: '||v;
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000201','f3000000-0000-4000-8000-00000000000a','short','SECRETcc01',1,'admin_ui')::text$q$);
 assert v = 'ERR:22023:invalid_credentials', 'short token: '||v;
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000201','f3000000-0000-4000-8000-00000000000a','TOKENaaaa0123456789bbbb','SECRET-cc 01',1,'admin_ui')::text$q$);
 assert v = 'ERR:22023:invalid_credentials', 'odd secret: '||v;
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000201','f3000000-0000-4000-8000-00000000000a','TOKENaaaa0123456789bbbb','SECRETcc01',1,'admin_ui')::text$q$);
 assert (v::jsonb ->> 'connected') = 'true', 'owner connects: '||v;
 v := hs.as('service_role', $q$select public.save_switchbot_account_v1('f3000000-0000-4000-8000-000000000202','f3000000-0000-4000-8000-00000000000a','TOKENdddd0123456789eeee','SECRETff02',1,'admin_ui')::text$q$);
 assert (v::jsonb ->> 'connected') = 'true', 'admin reconnects: '||v;
 assert (select count(*) from vault.secrets where name = 'switchbot_credentials:f3000000-0000-4000-8000-00000000000a') = 1, 'reconnect added a secret';
 assert (select decrypted_secret::jsonb ->> 'token' from vault.decrypted_secrets where name = 'switchbot_credentials:f3000000-0000-4000-8000-00000000000a') = 'TOKENdddd0123456789eeee', 'token not replaced in Vault';
 assert not exists (select 1 from public.haccp_sensor_accounts a where a::text like '%TOKEN%' or a::text like '%SECRET%'), 'credentials in the table';
 assert not exists (select 1 from public.tenant_admin_audit_events e where e::text like '%TOKEN%' or e::text like '%SECRET%'), 'credentials in the audit';
 assert (select count(*) from public.tenant_admin_audit_events where target = 'switchbot' and action = 'integration.credentials_saved') = 2, 'connect not audited';
 assert (select calls_count from public.haccp_sensor_accounts where tenant_id = 'f3000000-0000-4000-8000-00000000000a') = 2, 'check calls not counted';
 v := hs.as('service_role', $q$select public.switchbot_credentials_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (v::jsonb ->> 'secret') = 'SECRETff02', 'credentials for the Worker: '||v;
 v := hs.as('service_role', $q$select coalesce(public.switchbot_credentials_v1('f3000000-0000-4000-8000-000000000005')::text, 'none')$q$);
 assert v = 'none', 'credentials of a suspended restaurant: '||v;
 raise notice 'PASS S-02 connect: owner/admin only, secret only in Vault and replaced, refused shapes, audited without secret';
end $$;

-- S-03 the state for the admin: owners and admins of the restaurant only, never the secret.
do $$ declare v text; begin
 v := hs.as('owner_a', $q$select public.get_haccp_sensor_status_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (v::jsonb ->> 'connected') = 'true' and (v::jsonb ->> 'status') = 'connected' and (v::jsonb ->> 'callsToday') = '2', 'owner status: '||v;
 assert v not like '%TOKEN%' and v not like '%SECRET%' and v not like '%vault%', 'status shows the secret: '||v;
 v := hs.as('kitchen_a', $q$select public.get_haccp_sensor_status_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert v like 'ERR:42501%', 'kitchen status: '||v;
 v := hs.as('owner_b', $q$select public.get_haccp_sensor_status_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert v like 'ERR:42501%', 'owner of B reads A: '||v;
 v := hs.as('owner_b', $q$select public.get_haccp_sensor_status_v1('f3000000-0000-4000-8000-00000000000b')::text$q$);
 assert (v::jsonb ->> 'connected') = 'false', 'B not connected: '||v;
 raise notice 'PASS S-03 status: owner/admin of the restaurant only, no secret';
end $$;

-- S-04 mapping a sensor to a cold store: owner/admin of an active restaurant; one sensor per device of a restaurant;
-- the mapping time is the server's; unmapping clears provider and name; audited.
do $$ declare v text; begin
 v := hs.as('kitchen_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000301','C1A2B3C4D5E6','Meter Küche')::text$q$);
 assert v like 'ERR:42501%', 'kitchen maps: '||v;
 v := hs.as('owner_b', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000301','C1A2B3C4D5E6','Meter Küche')::text$q$);
 assert v like 'ERR:42501%', 'owner of B maps A: '||v;
 v := hs.as('owner_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000311','C1A2B3C4D5E6','x')::text$q$);
 assert v = 'ERR:22023:unknown_device', 'device of another restaurant: '||v;
 v := hs.as('owner_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000301','bad id!','x')::text$q$);
 assert v = 'ERR:22023:invalid_sensor', 'bad sensor id: '||v;
 v := hs.as('owner_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000301','C1A2B3C4D5E6','Meter Küche')::text$q$);
 assert (v::jsonb ->> 'mapped') = 'true', 'owner maps: '||v;
 assert (select sensor_provider = 'switchbot' and sensor_name = 'Meter Küche' and sensor_mapped_at is not null from public.haccp_devices where id = 'f3000000-0000-4000-8000-000000000301'), 'mapping not stored';
 v := hs.as('admin_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000302','C1A2B3C4D5E6','x')::text$q$);
 assert v like 'ERR:23505%', 'one sensor on two devices: '||v;
 v := hs.as('admin_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000302','D1A2B3C4D5E6','Meter Hack')::text$q$);
 assert (v::jsonb ->> 'mapped') = 'true', 'admin maps: '||v;
 v := hs.as('admin_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000303','E1A2B3C4D5E6','Meter Geflügel')::text$q$);
 v := hs.as('admin_a', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000303',null)::text$q$);
 assert (v::jsonb ->> 'mapped') = 'false', 'unmap: '||v;
 assert (select sensor_provider is null and sensor_name is null and external_id is null and sensor_mapped_at is null from public.haccp_devices where id = 'f3000000-0000-4000-8000-000000000303'), 'unmap left data';
 assert (select count(*) from public.tenant_admin_audit_events where action in ('haccp.sensor_mapped','haccp.sensor_unmapped')) = 4, 'mapping not audited';
 -- Restaurant B maps a sensor too, but has no SwitchBot account.
 v := hs.as('owner_b', $q$select public.set_haccp_device_sensor_v1('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000311','B1A2B3C4D5E6','Meter B')::text$q$);
 assert (v::jsonb ->> 'mapped') = 'true', 'owner of B maps B: '||v;
 raise notice 'PASS S-04 mapping: owner/admin of the restaurant, one sensor per device, audited';
end $$;

-- S-05 claiming polls: only restaurants with an account, active and with a mapped active device; a claimed one waits
-- 15 minutes (60 after refused credentials), "Jetzt abfragen" once a minute; the day's budget (9,000 calls) is kept.
do $$ declare v text; begin
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) = 1 and (v::jsonb -> 0 ->> 'tenantId') = 'f3000000-0000-4000-8000-00000000000a', 'claim: '||v;
 assert jsonb_array_length(v::jsonb -> 0 -> 'devices') = 2, 'claimed devices: '||v;
 assert (v::jsonb -> 0 -> 'devices' -> 0 ->> 'externalId') = 'C1A2B3C4D5E6', 'device order/external id: '||v;
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20)::text$q$);
 assert v = '[]', 'claimed twice: '||v;
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20,'f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert v = '[]', 'forced within a minute: '||v;
 update public.haccp_sensor_accounts set poll_claimed_at = now() - interval '2 minutes' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20,'f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert jsonb_array_length(v::jsonb) = 1, 'forced after a minute: '||v;
 update public.haccp_sensor_accounts set poll_claimed_at = now() - interval '20 minutes', calls_count = 8999,
   calls_day = (now() at time zone 'utc')::date where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20)::text$q$);
 assert v = '[]', 'over the budget: '||v;
 update public.haccp_sensor_accounts set calls_count = 8999, calls_day = (now() at time zone 'utc')::date - 1 where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) = 1, 'a new day resets the budget: '||v;
 raise notice 'PASS S-05 claims: due restaurants only, 15-minute rhythm, forced once a minute, daily budget kept';
end $$;

-- S-06 storing a poll: values become log rows (sensor, spot, limit from the device, server time); a value above the
-- limit is stored without an action; the same 15-minute slot adds nothing; values for a device that is not mapped to
-- that sensor (or of another restaurant) are skipped; calls are counted; refused credentials turn the account to
-- error with one event; an answer turns it back.
do $$ declare v text; n integer; begin
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000301','externalId','C1A2B3C4D5E6','celsius',4.24),
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000302','externalId','D1A2B3C4D5E6','celsius',3.5),
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000303','externalId','E1A2B3C4D5E6','celsius',1),
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000311','externalId','B1A2B3C4D5E6','celsius',1),
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000301','externalId','D1A2B3C4D5E6','celsius',1),
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000301','externalId','C1A2B3C4D5E6','celsius','warm')), 2, null)::text$q$);
 assert (v::jsonb ->> 'stored') = '2', 'stored: '||v;
 assert (select count(*) from public.haccp_temperature_readings where source = 'sensor' and tenant_id = 'f3000000-0000-4000-8000-00000000000a') = 2, 'sensor rows';
 assert (select celsius = 4.2 and round = 'spot' and limit_celsius = 7 and corrective_action is null and recorded_by is null and measured_at is not null
           and sensor_reading_id like 'switchbot:C1A2B3C4D5E6:%' from public.haccp_temperature_readings
         where source = 'sensor' and device_id = 'f3000000-0000-4000-8000-000000000301'), 'sensor row shape';
 assert (select out_of_limit and corrective_action is null from public.haccp_temperature_readings
         where source = 'sensor' and device_id = 'f3000000-0000-4000-8000-000000000302'), 'out-of-limit sensor row';
 assert (select bool_and(sensor_unchanged = false and sensor_humidity is null and sensor_battery is null) from public.haccp_temperature_readings
         where source = 'sensor' and tenant_id = 'f3000000-0000-4000-8000-00000000000a'), 'first value after mapping not fresh';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000301','externalId','C1A2B3C4D5E6','celsius',4.3)), 1, null)::text$q$);
 assert (v::jsonb ->> 'stored') = '0', 'same slot stored again: '||v;
 assert (select calls_count from public.haccp_sensor_accounts where tenant_id = 'f3000000-0000-4000-8000-00000000000a') = 3, 'calls not counted';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000b', '[]', 1, null)::text$q$);
 assert (v::jsonb ->> 'connected') = 'false', 'B without account: '||v;
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', '[]', 1, 'unauthorized')::text$q$);
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', '[]', 1, 'unauthorized')::text$q$);
 assert (select status = 'error' and last_error_code = 'unauthorized' from public.haccp_sensor_accounts where tenant_id = 'f3000000-0000-4000-8000-00000000000a'), 'not error';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_account_error') = 1, 'account error event not once';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', '[]', 1, 'Odd Code!')::text$q$);
 assert (select status = 'error' and last_error_code = 'error' from public.haccp_sensor_accounts where tenant_id = 'f3000000-0000-4000-8000-00000000000a'), 'odd code kept';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', '[]', 1, null)::text$q$);
 assert (select status = 'connected' and last_error_code is null from public.haccp_sensor_accounts where tenant_id = 'f3000000-0000-4000-8000-00000000000a'), 'not back to connected';
 -- The log stays append-only for the service role too.
 v := hs.as('service_role', $q$update public.haccp_temperature_readings set celsius = 1 where source = 'sensor' returning id::text$q$);
 assert v like 'ERR:42501%', 'service role updates the log: '||v;
 raise notice 'PASS S-06 poll stored as sensor log rows; slot dedupe; foreign values skipped; account error once';
end $$;

-- Direct mapping for the alarm checks (as set_haccp_device_sensor_v1 does), with the mapping time backdated.
create function hs.map(p_device uuid, p_external text, p_minutes integer) returns void language sql as $$
  update public.haccp_devices set external_id = p_external, sensor_provider = 'switchbot' where id = p_device;
  update public.haccp_devices set sensor_mapped_at = now() - make_interval(mins => p_minutes) where id = p_device;
$$;

-- S-07 out-of-range alarm: only after the run above the limit lasted sensor_alarm_minutes (30); one alarm, an event, the
-- e-mail pending; within the limit again it ends but stays open; it closes only with a corrective action, by a member
-- who records temperatures of that restaurant.
do $$ declare v text; v_alarm uuid; begin
 perform hs.map('f3000000-0000-4000-8000-000000000304', 'H1A2B3C4D5E6', 180);
 perform hs.sample('f3000000-0000-4000-8000-000000000304', -20, 60);
 perform hs.sample('f3000000-0000-4000-8000-000000000304', -12.1, 20);
 perform hs.sample('f3000000-0000-4000-8000-000000000304', -9.4, 10);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert not exists (select 1 from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000304'), '20 minutes alarmed: '||v;
 perform hs.sample('f3000000-0000-4000-8000-000000000304', -12.6, 40);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 select id into v_alarm from public.haccp_sensor_alarms where kind = 'out_of_range' and device_id = 'f3000000-0000-4000-8000-000000000304';
 assert v_alarm is not null, 'no alarm after 40 minutes: '||v;
 assert (select started_at = now() - interval '40 minutes' and peak_celsius = -9.4 and last_celsius = -9.4 and limit_celsius = -18
           and mail_status = 'pending' and closed_at is null and ended_at is null
         from public.haccp_sensor_alarms where id = v_alarm), 'alarm fields';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_out_of_range' and subject_id = v_alarm and severity = 'critical'
           and title = 'Tiefkühltruhe: Temperatur über dem Grenzwert' and body like '-9,4 °C (Grenzwert ≤ -18,0 °C) seit %') = 1, 'alarm event';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000304') = 1, 'second alarm';
 -- The minced-meat device (limit 2) is above its limit since the poll in S-06, only seconds: no alarm.
 assert not exists (select 1 from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000302'), 'fresh run alarmed';
 -- Back within the limit.
 perform hs.sample('f3000000-0000-4000-8000-000000000304', -19.5, -1);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select ended_at is not null and closed_at is null and last_celsius = -19.5 from public.haccp_sensor_alarms where id = v_alarm), 'ended alarm';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_in_range' and subject_id = v_alarm) = 1, 'in-range event';
 -- Closing.
 v := hs.as('kitchen_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, '  ', 'AK'));
 assert v = 'ERR:23514:action_required', 'closed without action: '||v;
 v := hs.as('kitchen_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'Tür war offen', ''));
 assert v = 'ERR:22023:invalid_name', 'closed without initials: '||v;
 v := hs.as('kitchen_b', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000b', v_alarm, 'Tür war offen', 'XY'));
 assert v = 'ERR:22023:unknown_alarm', 'closed from another restaurant: '||v;
 v := hs.as('kitchen_b', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'Tür war offen', 'XY'));
 assert v like 'ERR:42501%', 'kitchen of B closes A: '||v;
 v := hs.as('driver_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'Tür war offen', 'XY'));
 assert v like 'ERR:42501%', 'driver closes: '||v;
 v := hs.as('kitchen_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'Tür war offen, Ware umgelagert, nach 30 Min. -19,5 °C', 'AK'));
 assert (v::jsonb ->> 'closed') = 'true', 'kitchen closes: '||v;
 assert (select closed_by_name = 'AK' and closed_role = 'kitchen' and corrective_action like 'Tür war offen%' from public.haccp_sensor_alarms where id = v_alarm), 'closed fields';
 v := hs.as('kitchen_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'nochmal', 'AK'));
 assert v = 'ERR:22023:unknown_alarm', 'closed twice: '||v;
 assert (select count(*) from public.tenant_admin_audit_events where action = 'haccp.sensor_alarm_closed') = 1, 'close not audited';
 raise notice 'PASS S-07 out-of-range alarm after the delay, once; ends in range; closes only with action, own restaurant';
end $$;

-- S-08 still too warm after the alarm was closed: a new alarm only after the delay counted from the closing.
do $$ declare v text; begin
 perform hs.map('f3000000-0000-4000-8000-000000000303', 'J1A2B3C4D5E6', 180);
 perform hs.sample('f3000000-0000-4000-8000-000000000303', 9, 120);
 perform hs.sample('f3000000-0000-4000-8000-000000000303', 9, 90);
 perform hs.sample('f3000000-0000-4000-8000-000000000303', 9, 30);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000303' and kind = 'out_of_range' and closed_at is null) = 1, 'no alarm: '||v;
 update public.haccp_sensor_alarms set closed_at = now() - interval '10 minutes', corrective_action = 'Ware umgelagert', closed_by_name = 'AK'
  where device_id = 'f3000000-0000-4000-8000-000000000303';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000303' and kind = 'out_of_range' and closed_at is null) = 0,
   'alarm again 10 minutes after closing';
 update public.haccp_sensor_alarms set closed_at = now() - interval '45 minutes' where device_id = 'f3000000-0000-4000-8000-000000000303';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000303' and kind = 'out_of_range' and closed_at is null) = 1,
   'no new alarm 45 minutes after closing while still too warm';
 raise notice 'PASS S-08 a closed alarm alarms again only after the delay';
end $$;

-- S-09 missing values: a mapped sensor without a value for sensor_missing_minutes (60) alarms once; values coming again
-- close it by themselves with an event. The setting changes the delay. A suspended restaurant and one without an
-- account get no alarms.
do $$ declare v text; v_alarm uuid; begin
 perform hs.map('f3000000-0000-4000-8000-000000000305', 'K1A2B3C4D5E6', 50);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert not exists (select 1 from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000305'), '50 minutes alarmed';
 update public.haccp_devices set sensor_mapped_at = now() - interval '90 minutes' where id = 'f3000000-0000-4000-8000-000000000305';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 select id into v_alarm from public.haccp_sensor_alarms where kind = 'missing' and device_id = 'f3000000-0000-4000-8000-000000000305' and closed_at is null;
 assert v_alarm is not null, 'no missing alarm: '||v;
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_missing' and subject_id = v_alarm and severity = 'warning') = 1, 'missing event';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000305') = 1, 'missing twice';
 perform hs.sample('f3000000-0000-4000-8000-000000000305', 5.5, 0);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select closed_at is not null and closed_by_name = 'automatisch' and ended_at is not null from public.haccp_sensor_alarms where id = v_alarm), 'missing not closed';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_back' and subject_id = v_alarm) = 1, 'back event';
 -- The setting: 30 minutes, for a device mapped 40 minutes ago without a value.
 insert into public.haccp_settings(tenant_id, sensor_missing_minutes) values ('f3000000-0000-4000-8000-00000000000a', 30);
 perform hs.map('f3000000-0000-4000-8000-000000000306', 'L1A2B3C4D5E6', 40);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert exists (select 1 from public.haccp_sensor_alarms where kind = 'missing' and device_id = 'f3000000-0000-4000-8000-000000000306' and closed_at is null), 'setting ignored';
 v := hs.as('owner_a', $q$update public.haccp_settings set sensor_missing_minutes = 5 where tenant_id = 'f3000000-0000-4000-8000-00000000000a' returning sensor_missing_minutes::text$q$);
 assert v like 'ERR:23514%', 'missing minutes 5 accepted: '||v;
 v := hs.as('owner_a', $q$update public.haccp_settings set sensor_alarm_minutes = 15 where tenant_id = 'f3000000-0000-4000-8000-00000000000a' returning sensor_alarm_minutes::text$q$);
 assert v = '15', 'owner sets the alarm delay: '||v;
 v := hs.as('kitchen_a', $q$update public.haccp_settings set sensor_alarm_minutes = 600 where tenant_id = 'f3000000-0000-4000-8000-00000000000a' returning sensor_alarm_minutes::text$q$);
 assert v is null, 'kitchen changed the alarm delay';
 -- B (no account) and S (suspended) never alarm, however old their mapping.
 update public.haccp_devices set sensor_mapped_at = now() - interval '1 day' where id in ('f3000000-0000-4000-8000-000000000311','f3000000-0000-4000-8000-000000000351');
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert not exists (select 1 from public.haccp_sensor_alarms where tenant_id <> 'f3000000-0000-4000-8000-00000000000a'), 'alarm without account or suspended';
 raise notice 'PASS S-09 missing alarm after the setting, closes by itself; no alarms without account or when suspended';
end $$;

-- S-10 reading alarms and events: alarms for owner/admin/staff/kitchen of the restaurant; events for owner/admin only.
do $$ declare a text; v text; begin
 foreach a in array array['owner_a','admin_a','staff_a','kitchen_a'] loop
  v := hs.as(a, $q$select count(*)::text from public.haccp_sensor_alarms$q$);
  assert v::int >= 3, a||' sees '||v||' alarms';
 end loop;
 foreach a in array array['driver_a','cashier_a','owner_b','kitchen_b','nobody'] loop
  v := hs.as(a, $q$select count(*)::text from public.haccp_sensor_alarms$q$);
  assert v = '0', a||' sees '||v||' alarms';
 end loop;
 foreach a in array array['owner_a','admin_a'] loop
  v := hs.as(a, $q$select count(*)::text from public.tenant_owner_events$q$);
  assert v::int >= 5, a||' sees '||v||' events';
 end loop;
 foreach a in array array['staff_a','kitchen_a','owner_b'] loop
  v := hs.as(a, $q$select count(*)::text from public.tenant_owner_events$q$);
  assert v = '0', a||' sees '||v||' events';
 end loop;
 raise notice 'PASS S-10 alarms readable by who records temperatures, events by owner/admin, each in their restaurant';
end $$;

-- S-11 e-mails: claimed once with the owners' login addresses (no alarm address) or the alarm address; sent stays
-- sent; failed is tried again; given up after 24 hours.
do $$ declare v text; v_id text; begin
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) >= 3, 'claimed mails: '||v;
 assert (select bool_and(e -> 'recipients' = '["owner-a@example.invalid"]'::jsonb and e ->> 'tenantName' = 'HS Restaurant A') from jsonb_array_elements(v::jsonb) e), 'recipients: '||v;
 v_id := v::jsonb -> 0 ->> 'id';
 assert hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$) = '[]', 'claimed twice';
 perform public.record_haccp_sensor_alarm_mail_v1(v_id::uuid, 'sent');
 perform public.record_haccp_sensor_alarm_mail_v1(id, 'failed') from public.haccp_sensor_alarms where id <> v_id::uuid and mail_status = 'sending';
 assert (select mail_status = 'sent' and mailed_at is not null from public.haccp_sensor_alarms where id = v_id::uuid), 'sent';
 insert into public.tenant_alert_settings(tenant_id, alert_email) values ('f3000000-0000-4000-8000-00000000000a', 'alarm-a@example.invalid');
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) >= 2 and (v::jsonb -> 0 -> 'recipients') = '["alarm-a@example.invalid"]'::jsonb, 'retry to the alarm address: '||v;
 assert not (v like '%' || v_id || '%'), 'sent mail claimed again';
 update public.haccp_sensor_alarms set mail_status = 'pending', raised_at = now() - interval '25 hours' where mail_status = 'sending';
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$);
 assert v = '[]', 'old alarm mailed: '||v;
 assert not exists (select 1 from public.haccp_sensor_alarms where mail_status in ('pending','sending')), 'old alarm not given up';
 raise notice 'PASS S-11 alarm mails claimed once, to the alarm address or the owners, retried, given up after 24 hours';
end $$;

-- S-13 stale values: a hub repeating a dead sensor's last value. A poll with temperature, humidity and battery all equal
-- to the previous sensor row is stored but marked unchanged; only fresh values stop the clock of the missing alarm, so
-- after the delay with nothing but repeats the alarm comes and says the values did not change (event and e-mail); a
-- repeat does not close it; a changed value (here the battery) closes it.
do $$ declare v text; v_alarm uuid; begin
 update public.haccp_sensor_alarms set closed_at = now() - interval '2 hours', closed_by_name = 'AK' where device_id = 'f3000000-0000-4000-8000-000000000306' and closed_at is null;
 perform hs.map('f3000000-0000-4000-8000-000000000306', 'N1A2B3C4D5E6', 120);
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000306','externalId','N1A2B3C4D5E6','celsius',4.0,'humidity',50,'battery',90)), 1, null)::text$q$);
 assert (v::jsonb ->> 'stored') = '1', 'first value: '||v;
 assert (select sensor_unchanged = false and sensor_humidity = 50 and sensor_battery = 90 from public.haccp_temperature_readings
         where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor'), 'first value not fresh';
 -- 100 minutes pass (the stored row is moved back; the log is append-only only for the Data API roles).
 update public.haccp_temperature_readings set measured_at = now() - interval '100 minutes', sensor_reading_id = 'test:stale:1'
  where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000306','externalId','N1A2B3C4D5E6','celsius',4.04,'humidity',50,'battery',90)), 1, null)::text$q$);
 assert (v::jsonb ->> 'stored') = '1', 'repeat not stored: '||v;
 assert (select sensor_unchanged and celsius = 4.0 and sensor_humidity = 50 and sensor_battery = 90 from public.haccp_temperature_readings
         where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor' and measured_at = now()), 'repeat not marked unchanged';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 select id into v_alarm from public.haccp_sensor_alarms where kind = 'missing' and device_id = 'f3000000-0000-4000-8000-000000000306' and closed_at is null;
 assert v_alarm is not null, 'no missing alarm with only repeats: '||v;
 assert (select started_at = now() - interval '100 minutes' and last_reading_at = now() and last_celsius = 4.0 from public.haccp_sensor_alarms where id = v_alarm), 'stale alarm fields';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_missing' and subject_id = v_alarm
           and body like '%haben sich die Werte nicht geändert (immer 4,0 °C). Bitte Sensor, Batterie und Hub prüfen%') = 1, 'stale event text';
 assert not exists (select 1 from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000306' and kind = 'out_of_range'), 'out of range within the limit';
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) = 1 and (v::jsonb -> 0 ->> 'id') = v_alarm::text and (v::jsonb -> 0 ->> 'unchanged') = 'true', 'stale mail claim: '||v;
 perform public.record_haccp_sensor_alarm_mail_v1(v_alarm, 'sent');
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (select closed_at is null from public.haccp_sensor_alarms where id = v_alarm), 'closed by a repeat';
 -- 50 minutes later the battery reading changes: a fresh value.
 update public.haccp_temperature_readings set measured_at = now() - interval '50 minutes', sensor_reading_id = 'test:stale:2'
  where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor' and measured_at = now();
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000306','externalId','N1A2B3C4D5E6','celsius',4.0,'humidity',50,'battery',89)), 1, null)::text$q$);
 assert (select sensor_unchanged = false from public.haccp_temperature_readings
         where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor' and measured_at = now()), 'changed value marked unchanged';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (select closed_at is not null and closed_by_name = 'automatisch' and ended_at = now() from public.haccp_sensor_alarms where id = v_alarm), 'changed value did not close';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_back' and subject_id = v_alarm) = 1, 'back event';
 -- A mail retried after the alarm closed by itself still says the values did not change.
 update public.haccp_sensor_alarms set mail_status = 'pending' where id = v_alarm;
 v := hs.as('service_role', $q$select public.claim_haccp_sensor_alarm_mails_v1(20)::text$q$);
 assert jsonb_array_length(v::jsonb) = 1 and (v::jsonb -> 0 ->> 'unchanged') = 'true', 'retried stale mail after closing: '||v;
 perform public.record_haccp_sensor_alarm_mail_v1(v_alarm, 'sent');
 assert (select count(*) filter (where values_unchanged) = 1 from public.haccp_sensor_alarms where kind = 'missing'), 'only the stale alarm is marked unchanged';
 assert (select count(*) from public.haccp_temperature_readings where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor') = 3, 'repeats kept in the log';
 raise notice 'PASS S-13 unchanged repeats stored and marked, missing alarm after the delay with its own text, a changed value closes it';
end $$;

-- S-14 no alarm flood after closing "kein Wert" by hand: while the values stay unchanged, evaluations within the delay
-- after the closing raise no new alarm, event or mail; after the full delay exactly one new alarm.
do $$ declare v text; v_alarm uuid; v_events integer; v_alarms integer; i integer; begin
 -- Everything of S-13 happened five hours ago.
 update public.haccp_temperature_readings set measured_at = measured_at - interval '300 minutes', sensor_reading_id = 'test:shifted:' || sensor_reading_id where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor';
 update public.haccp_devices set sensor_mapped_at = sensor_mapped_at - interval '300 minutes' where id = 'f3000000-0000-4000-8000-000000000306';
 update public.haccp_sensor_alarms set started_at = started_at - interval '300 minutes', raised_at = raised_at - interval '300 minutes',
   last_reading_at = last_reading_at - interval '300 minutes', ended_at = ended_at - interval '300 minutes', closed_at = closed_at - interval '300 minutes'
  where device_id = 'f3000000-0000-4000-8000-000000000306';
 v := hs.as('service_role', $q$select public.record_haccp_sensor_poll_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('deviceId','f3000000-0000-4000-8000-000000000306','externalId','N1A2B3C4D5E6','celsius',4.0,'humidity',50,'battery',89)), 1, null)::text$q$);
 assert (select sensor_unchanged from public.haccp_temperature_readings where device_id = 'f3000000-0000-4000-8000-000000000306' and source = 'sensor' and measured_at = now()), 'repeat not unchanged';
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 select id into v_alarm from public.haccp_sensor_alarms where kind = 'missing' and device_id = 'f3000000-0000-4000-8000-000000000306' and closed_at is null;
 assert v_alarm is not null and (select values_unchanged from public.haccp_sensor_alarms where id = v_alarm), 'no stale alarm: '||v;
 v := hs.as('kitchen_a', format('select public.close_haccp_sensor_alarm_v1(%L,%L,%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', v_alarm, 'Sensor wird getauscht, messen von Hand', 'AK'));
 assert (v::jsonb ->> 'closed') = 'true', 'manual close: '||v;
 update public.haccp_sensor_alarms set mail_status = 'sent' where mail_status in ('pending','sending');
 select count(*) into v_alarms from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000306';
 select count(*) into v_events from public.tenant_owner_events where kind = 'haccp.sensor_missing';
 for i in 1..3 loop
  v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 end loop;
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000306') = v_alarms, 'alarm again right after the manual close';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_missing') = v_events, 'event again right after the manual close';
 assert not exists (select 1 from public.haccp_sensor_alarms where mail_status = 'pending'), 'mail again right after the manual close';
 update public.haccp_sensor_alarms set closed_at = now() - interval '29 minutes' where id = v_alarm;
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000306') = v_alarms, 'alarm again within the delay';
 update public.haccp_sensor_alarms set closed_at = now() - interval '31 minutes' where id = v_alarm;
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms where device_id = 'f3000000-0000-4000-8000-000000000306') = v_alarms + 1, 'not exactly one alarm after the delay';
 assert (select values_unchanged and mail_status = 'pending' and started_at between now() - interval '301 minutes' and now() - interval '299 minutes' from public.haccp_sensor_alarms
         where device_id = 'f3000000-0000-4000-8000-000000000306' and kind = 'missing' and closed_at is null), 'new alarm fields';
 assert (select count(*) from public.tenant_owner_events where kind = 'haccp.sensor_missing') = v_events + 1, 'not exactly one event after the delay';
 raise notice 'PASS S-14 no new "kein Wert" alarm within the delay after a manual close; exactly one after it';
end $$;

-- S-12 disconnecting: owner/admin only; the secret leaves Vault; no polls and no new alarms afterwards; open alarms
-- and the mapping stay.
do $$ declare v text; n integer; begin
 v := hs.as('service_role', $q$select public.clear_switchbot_account_v1('f3000000-0000-4000-8000-000000000203','f3000000-0000-4000-8000-00000000000a','admin_ui')::text$q$);
 assert v like 'ERR:42501%', 'staff disconnects: '||v;
 v := hs.as('service_role', $q$select public.clear_switchbot_account_v1('f3000000-0000-4000-8000-000000000201','f3000000-0000-4000-8000-00000000000a','admin_ui')::text$q$);
 assert (v::jsonb ->> 'connected') = 'false', 'owner disconnects: '||v;
 assert not exists (select 1 from vault.secrets where name = 'switchbot_credentials:f3000000-0000-4000-8000-00000000000a'), 'secret left in Vault';
 assert (select count(*) from public.tenant_admin_audit_events where action = 'integration.credentials_cleared' and target = 'switchbot') = 1, 'disconnect not audited';
 select count(*) into n from public.haccp_sensor_alarms;
 update public.haccp_devices set sensor_mapped_at = now() - interval '1 day' where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and sensor_provider is not null;
 v := hs.as('service_role', $q$select public.evaluate_haccp_sensor_alarms_v1()::text$q$);
 assert (select count(*) from public.haccp_sensor_alarms) = n, 'alarm raised without account';
 assert hs.as('service_role', $q$select public.claim_haccp_sensor_polls_v1(20)::text$q$) = '[]', 'polled without account';
 assert (select count(*) from public.haccp_devices where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and sensor_provider is not null) = 6, 'mapping lost';
 v := hs.as('owner_a', $q$select public.get_haccp_sensor_status_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert (v::jsonb ->> 'connected') = 'false', 'status after disconnect: '||v;
 raise notice 'PASS S-12 disconnect: secret removed, no polls or new alarms, mapping and open alarms stay';
end $$;
