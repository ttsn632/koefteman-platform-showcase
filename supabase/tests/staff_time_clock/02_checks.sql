-- Zeiterfassung (202612021401). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- T-01 Data API privileges: no role reaches the log or the PIN hashes directly (append-only through the RPCs); anon
-- cannot call any RPC; signed-in users can (each RPC checks the role itself).
do $$ declare p text; r text; f text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  foreach p in array array['select','insert','update','delete','truncate'] loop
   assert not has_table_privilege(r,'public.staff_time_entries',p), r||' may '||p||' entries';
   assert not has_table_privilege(r,'public.staff_time_pins',p), r||' may '||p||' pins';
  end loop;
 end loop;
 foreach f in array array['public.time_clock_roster_v1(uuid,text)','public.time_clock_punch_v1(uuid,uuid,text,text,text)',
   'public.set_staff_time_pin_v1(uuid,uuid,text,text)','public.staff_time_pins_v1(uuid,text)','public.staff_time_month_v1(uuid,date,text)',
   'public.correct_staff_time_v1(uuid,uuid,text,uuid,text,timestamptz,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may call '||f;
  assert has_function_privilege('authenticated',f,'execute'), 'authenticated may not call '||f;
 end loop;
 foreach f in array array['public.staff_time_caller(uuid,public.user_role[],text)','public.staff_time_effective(uuid,uuid)',
   'public.staff_time_state(uuid,uuid)','public.staff_time_record(uuid,uuid)'] loop
  assert not has_function_privilege('authenticated',f,'execute'), 'authenticated may call helper '||f;
 end loop;
 raise notice 'PASS T-01 privileges: tables closed to every Data API role, RPCs for signed-in users only';
end $$;

-- T-02 PIN: owner and admin set it; it is stored only as a bcrypt hash; staff, kitchen, cashier, driver, another
-- restaurant, a suspended one and AI are refused; invalid and easy PINs are refused.
do $$ declare v text; a text; begin
 v := tc.pin('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580');
 assert (v::jsonb ->> 'pinSet') = 'true', 'owner sets PIN: '||v;
 v := tc.pin('admin_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4711');
 assert (v::jsonb ->> 'pinSet') = 'true', 'admin sets PIN: '||v;
 assert (select pin_hash like '$2%' and pin_hash not like '%2580%' and pin_hash <> '2580' from public.staff_time_pins
   where staff_record_id = 'f3000000-0000-4000-8000-000000000501'), 'PIN not stored as bcrypt hash';
 assert (select set_by = tc.uid('owner_a') from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000501'), 'set_by';
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','nobody','owner_b'] loop
  v := tc.pin(a,'f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502','3691');
  assert v like 'ERR:42501%', a||' sets a PIN: '||v;
 end loop;
 v := tc.pin('owner_b','f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000502','3691');
 assert v = 'ERR:P0002:record_not_found', 'owner_b sets a PIN for an employee of A via B: '||v;
 v := tc.pin('owner_s','f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000551','3691');
 assert v like 'ERR:42501%', 'suspended restaurant sets a PIN: '||v;
 v := tc.pin('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502','3691','ai');
 assert v = 'ERR:42501:ai_refused', 'AI sets a PIN: '||v;
 foreach a in array array['123','1234567','12a4',' 2580',''] loop
  v := tc.pin('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502',a);
  assert v = 'ERR:22023:invalid_pin', 'PIN '||a||' accepted: '||v;
 end loop;
 foreach a in array array['0000','1111','1234','4321','98765','7890','123456'] loop
  v := tc.pin('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502',a);
  assert v = 'ERR:22023:weak_pin', 'easy PIN '||a||' accepted: '||v;
 end loop;
 assert not exists (select 1 from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000502'), 'Ben got a PIN';
 v := tc.as('owner_a', $q$select public.staff_time_pins_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert jsonb_array_length(v::jsonb) = 3 and v not like '%$2%', 'PIN list: '||v;
 v := tc.as('kitchen_a', $q$select public.staff_time_pins_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert v like 'ERR:42501%', 'kitchen lists PINs: '||v;
 raise notice 'PASS T-02 PIN set by owner/admin only, bcrypt hash, invalid/easy PINs and AI refused';
end $$;

-- T-03 roster: the shared devices of A (kitchen, cashier) see the employees of A with a PIN who have not left (Ayse,
-- Dana; not Ben without PIN, not Cem who left), with first name and initial only; the personal accounts (owner, admin,
-- staff), driver, nobody, anon, B's kitchen for A and the suspended restaurant are refused; B's kitchen sees nobody of A.
do $$ declare v text; a text; begin
 foreach a in array array['kitchen_a','cashier_a'] loop
  v := tc.roster(a,'f3000000-0000-4000-8000-00000000000a');
  assert v not like 'ERR:%', a||' roster: '||v;
  assert (select array_agg(x ->> 'name' order by x ->> 'name') from jsonb_array_elements(v::jsonb -> 'staff') x) = array['Ayse K.','Dana N.'], a||' roster: '||v;
  assert v not like '%Kaya%' and v not like '%$2%', 'roster shows more than the initial: '||v;
 end loop;
 assert (tc.tile(v,'f3000000-0000-4000-8000-000000000501') ->> 'state') = 'out', 'Ayse not out at start: '||v;
 foreach a in array array['owner_a','admin_a','staff_a','driver_a','nobody','kitchen_b'] loop
  v := tc.roster(a,'f3000000-0000-4000-8000-00000000000a');
  assert v like 'ERR:42501%', a||' reads A''s roster: '||v;
 end loop;
 v := tc.roster('anon','f3000000-0000-4000-8000-00000000000a');
 assert v like 'ERR:42501%', 'anon reads the roster: '||v;
 v := tc.roster('kitchen_s','f3000000-0000-4000-8000-000000000005');
 assert v like 'ERR:42501%', 'suspended restaurant reads its roster: '||v;
 v := tc.roster('kitchen_b','f3000000-0000-4000-8000-00000000000b');
 assert v::jsonb -> 'staff' = '[]'::jsonb, 'B''s roster: '||v;
 raise notice 'PASS T-03 roster: employees with PIN who have not left, kitchen and cashier of the restaurant only';
end $$;

-- T-04 punches: Kommen, Pause, Pause beenden, Pause, Gehen (ends the break first, same instant); invalid moves are
-- answered, not stored; server time, origin clock, who (account, role) stored; personal accounts never punch.
do $$ declare v text; n integer; r record; a text; begin
 foreach a in array array['owner_a','admin_a','staff_a'] loop
  v := tc.punch(a,'f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','clock_in');
  assert v like 'ERR:42501%', a||' punches: '||v;
 end loop;
 assert not exists (select 1 from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501'), 'personal account punched';
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','clock_in');
 assert (v::jsonb ->> 'ok') = 'true' and (v::jsonb ->> 'state') = 'in' and (v::jsonb ->> 'name') = 'Ayse K.', 'Kommen: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','clock_in');
 assert v::jsonb = '{"ok":false,"error":"invalid_action","state":"in"}'::jsonb, 'second Kommen: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','break_end');
 assert (v::jsonb ->> 'error') = 'invalid_action', 'Pause beenden without break: '||v;
 v := tc.punch('cashier_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','break_start');
 assert (v::jsonb ->> 'state') = 'break', 'Pause: '||v;
 assert (tc.tile(tc.roster('kitchen_a','f3000000-0000-4000-8000-00000000000a'),'f3000000-0000-4000-8000-000000000501') ->> 'state') = 'break', 'roster not in break';
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','break_end');
 assert (v::jsonb ->> 'state') = 'in', 'Pause beenden: '||v;
 v := tc.punch('cashier_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','break_start');
 assert (v::jsonb ->> 'state') = 'break', 'second Pause: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','clock_out');
 assert (v::jsonb ->> 'state') = 'out', 'Gehen during break: '||v;
 select count(*) into n from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501';
 assert n = 6, 'entries: '||n;
 assert (select array_agg(kind order by seq) from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501')
   = array['clock_in','break_start','break_end','break_start','break_end','clock_out'], 'order of entries';
 for r in select * from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501' loop
  assert r.origin = 'clock' and r.occurred_at = r.entered_at and r.occurred_at = now() and r.recorded_by is not null
    and r.recorded_role is not null and r.reason is null and r.replaces_id is null, 'entry who/when: '||row_to_json(r)::text;
 end loop;
 assert (select recorded_role from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501' and kind = 'clock_in') = 'kitchen', 'role of Kommen';
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','lunch');
 assert v = 'ERR:22023:invalid_action', 'unknown action: '||v;
 v := tc.punch('driver_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','2580','clock_in');
 assert v like 'ERR:42501%', 'driver punches: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502','3691','clock_in');
 assert v::jsonb = '{"ok":false,"error":"no_pin"}'::jsonb, 'Ben without PIN: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000503','2580','clock_in');
 assert v = 'ERR:P0002:record_not_found', 'Cem who left: '||v;
 raise notice 'PASS T-04 punches follow Kommen/Pause/Gehen, server time and who stored, invalid moves not stored';
end $$;

-- T-05 tenant isolation: B's kitchen cannot punch A's employees (neither through A nor through B); the suspended
-- restaurant cannot punch at all.
do $$ declare v text; begin
 v := tc.punch('kitchen_b','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4711','clock_in');
 assert v like 'ERR:42501%', 'kitchen_b punches in A: '||v;
 v := tc.punch('kitchen_b','f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000504','4711','clock_in');
 assert v = 'ERR:P0002:record_not_found', 'kitchen_b punches A''s employee via B: '||v;
 v := tc.punch('kitchen_s','f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000551','2580','clock_in');
 assert v like 'ERR:42501%', 'suspended restaurant punches: '||v;
 assert not exists (select 1 from public.staff_time_entries where staff_record_id in ('f3000000-0000-4000-8000-000000000504','f3000000-0000-4000-8000-000000000551')), 'entry written';
 raise notice 'PASS T-05 tenant isolation of the clock';
end $$;

-- T-06 wrong PINs: answered with the attempts left and kept; the 5th wrong PIN locks the employee's clock (even the
-- right PIN is refused then); a new PIN by the owner unlocks it; a right PIN resets the counter.
do $$ declare v text; i integer; begin
 for i in 1..4 loop
  v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','0815','clock_in');
  assert (v::jsonb ->> 'error') = 'wrong_pin' and (v::jsonb ->> 'attemptsLeft')::int = 5 - i, 'wrong PIN '||i||': '||v;
 end loop;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4711x','clock_in');
 assert (v::jsonb ->> 'error') = 'locked' and (v::jsonb ->> 'lockedUntil')::timestamptz between now() + interval '14 minutes' and now() + interval '16 minutes', '5th wrong PIN: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4711','clock_in');
 assert (v::jsonb ->> 'error') = 'locked', 'right PIN while locked: '||v;
 assert (tc.tile(tc.roster('kitchen_a','f3000000-0000-4000-8000-00000000000a'),'f3000000-0000-4000-8000-000000000504') ->> 'lockedUntil') is not null, 'roster shows no lock';
 -- The next lock doubles: 5 more wrong PINs after the first lock has run out.
 update public.staff_time_pins set locked_until = now() - interval '1 second' where staff_record_id = 'f3000000-0000-4000-8000-000000000504';
 for i in 1..5 loop
  v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','0815','clock_in');
 end loop;
 assert (v::jsonb ->> 'error') = 'locked' and (v::jsonb ->> 'lockedUntil')::timestamptz between now() + interval '29 minutes' and now() + interval '31 minutes', '2nd lock: '||v;
 v := tc.pin('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4712');
 assert (v::jsonb ->> 'pinSet') = 'true', 'reset PIN: '||v;
 assert (select failed_count = 0 and locked_until is null from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000504'), 'not unlocked';
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4711','clock_in');
 assert (v::jsonb ->> 'error') = 'wrong_pin', 'old PIN still works: '||v;
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','4712','clock_in');
 assert (v::jsonb ->> 'ok') = 'true', 'new PIN: '||v;
 assert (select failed_count from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000504') = 0, 'counter not reset';
 assert not exists (select 1 from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000504' and kind <> 'clock_in'), 'wrong PIN wrote an entry';
 -- After weeks of wrong PINs the lock stays at 24 hours (no overflow that would turn the lock off).
 update public.staff_time_pins set failed_count = 144, locked_until = now() - interval '1 second' where staff_record_id = 'f3000000-0000-4000-8000-000000000504';
 v := tc.punch('kitchen_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000504','0815','clock_out');
 assert (v::jsonb ->> 'error') = 'locked' and (v::jsonb ->> 'lockedUntil')::timestamptz = now() + interval '24 hours', '30th lock: '||v;
 assert (select failed_count = 145 and locked_until = now() + interval '24 hours' from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000504'), 'lock not stored';
 raise notice 'PASS T-06 wrong PINs counted, lock after 5 (doubling, at most 24 hours), new PIN unlocks';
end $$;

-- T-07 open shift: Kommen more than 16 hours ago without Gehen counts as gone (missingOut) and Kommen works again;
-- within 16 hours the employee is still in.
do $$ declare v text; begin
 insert into public.staff_time_entries(tenant_id,staff_record_id,kind,occurred_at,origin,entered_at,recorded_role)
 values ('f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000511','clock_in',now() - interval '20 hours','clock',now() - interval '20 hours','kitchen');
 insert into public.staff_time_pins(staff_record_id,tenant_id,pin_hash) values
  ('f3000000-0000-4000-8000-000000000511','f3000000-0000-4000-8000-00000000000b',extensions.crypt('3691',extensions.gen_salt('bf',4)));
 v := tc.roster('kitchen_b','f3000000-0000-4000-8000-00000000000b');
 assert (tc.tile(v,'f3000000-0000-4000-8000-000000000511') ->> 'state') = 'out'
   and (tc.tile(v,'f3000000-0000-4000-8000-000000000511') ->> 'missingOut') = 'true', 'open shift of 20 h: '||v;
 v := tc.punch('kitchen_b','f3000000-0000-4000-8000-00000000000b','f3000000-0000-4000-8000-000000000511','3691','clock_in');
 assert (v::jsonb ->> 'ok') = 'true' and (v::jsonb ->> 'missingOut') = 'true', 'Kommen after open shift: '||v;
 v := tc.roster('kitchen_b','f3000000-0000-4000-8000-00000000000b');
 assert (tc.tile(v,'f3000000-0000-4000-8000-000000000511') ->> 'state') = 'in', 'not in after Kommen: '||v;
 raise notice 'PASS T-07 open shift older than 16 hours counts as missing clock-out';
end $$;

-- T-08 corrections: only owner and admin; reason required; change keeps the old row as "before"; an entry is corrected
-- once (the correction can be corrected again); void marks it; add fills a gap; future times refused; who/when stored.
do $$ declare v text; v_in uuid; v_new uuid; v_out uuid; a text; begin
 select id into v_in from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501' and kind = 'clock_in';
 foreach a in array array['staff_a','kitchen_a','cashier_a','driver_a','owner_b'] loop
  v := tc.correct(a,'f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,null,now() - interval '1 hour','Vergessen');
  assert v like 'ERR:42501%', a||' corrects: '||v;
 end loop;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,null,now() - interval '1 hour','  ');
 assert v = 'ERR:22023:invalid_reason', 'no reason: '||v;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,null,now() + interval '2 hours','Zu früh');
 assert v = 'ERR:22023:invalid_time', 'future time: '||v;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,'pause',now(),'Falsch');
 assert v = 'ERR:22023:invalid_kind', 'unknown kind: '||v;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502','change',v_in,null,now() - interval '1 hour','Falsche Person');
 assert v = 'ERR:P0002:entry_not_found', 'entry of another employee: '||v;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,null,date_trunc('minute', now()) - interval '2 hours','Kommen vergessen, laut Dienstplan');
 assert v not like 'ERR:%', 'change: '||v;
 v_new := (v::jsonb ->> 'id')::uuid;
 assert (select replaces_id = v_in and origin = 'correction' and occurred_at = date_trunc('minute', now()) - interval '2 hours'
   and recorded_by = tc.uid('owner_a') and recorded_role = 'owner' and reason = 'Kommen vergessen, laut Dienstplan'
   from public.staff_time_entries where id = v_new), 'correction row';
 assert (select occurred_at = entered_at and origin = 'clock' and not is_void from public.staff_time_entries where id = v_in), 'the before was changed';
 v := tc.correct('admin_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_in,null,now() - interval '3 hours','Nochmal');
 assert v = 'ERR:22023:not_current', 'corrected twice: '||v;
 v := tc.correct('admin_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_new,null,date_trunc('minute', now()) - interval '2 hours','Gleich');
 assert v = 'ERR:22023:no_change', 'no change: '||v;
 v := tc.correct('admin_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','change',v_new,null,now() - interval '150 minutes','Korrektur der Korrektur');
 assert v not like 'ERR:%', 'correcting the correction: '||v;
 select id into v_out from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501' and kind = 'clock_out';
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','void',v_out,null,null,'Aus Versehen gestempelt');
 assert v not like 'ERR:%', 'void: '||v;
 assert (select is_void and kind = 'clock_out' and replaces_id = v_out from public.staff_time_entries where id = (v::jsonb ->> 'id')::uuid), 'void row';
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','add',null,'clock_out',now(),'Gehen nachgetragen');
 assert v not like 'ERR:%', 'add: '||v;
 v := tc.correct('owner_a','f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','add',null,null,now(),'Ohne Art');
 assert v = 'ERR:22023:invalid_kind', 'add without kind: '||v;
 raise notice 'PASS T-08 corrections by owner/admin with reason, before kept, one correction per entry';
end $$;

-- T-09 AI refused for every RPC (a correction from Usta's card only with Usta's area Arbeitszeiten on, 202612030101:
-- off here, supabase/tests/usta_staff_haccp); nothing is ever updated or deleted through the Data API; the effective
-- state after the corrections.
do $$ declare v text; begin
 v := tc.as('owner_a', $q$select public.correct_staff_time_v1('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','add',null,'clock_in',now(),'Test','ai')::text$q$);
 assert v = 'ERR:42501:agent_off', 'AI corrects while Usta is off: '||v;
 v := tc.as('owner_a', $q$select public.staff_time_month_v1('f3000000-0000-4000-8000-00000000000a',date_trunc('month', now())::date,'ai')::text$q$);
 assert v = 'ERR:42501:ai_refused', 'AI reads the month: '||v;
 v := tc.as('kitchen_a', $q$select public.time_clock_roster_v1('f3000000-0000-4000-8000-00000000000a','ai')::text$q$);
 assert v = 'ERR:42501:ai_refused', 'AI reads the roster: '||v;
 v := tc.as('owner_a', $q$delete from public.staff_time_entries returning id::text$q$);
 assert v like 'ERR:42501%', 'owner deletes entries: '||v;
 v := tc.as('owner_a', $q$update public.staff_time_entries set occurred_at = now() returning id::text$q$);
 assert v like 'ERR:42501%', 'owner updates entries: '||v;
 v := tc.as('service_role', $q$delete from public.staff_time_entries returning id::text$q$);
 assert v like 'ERR:42501%', 'service_role deletes entries: '||v;
 v := tc.as('owner_a', $q$select count(*)::text from public.staff_time_pins$q$);
 assert v like 'ERR:42501%', 'owner reads PIN hashes: '||v;
 assert (select array_agg(kind order by kind) from public.staff_time_effective('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501'))
   = array['break_end','break_end','break_start','break_start','clock_in','clock_out'], 'effective entries after corrections';
 assert (select origin from public.staff_time_effective('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501') where kind = 'clock_out') = 'correction', 'voided Gehen still counts';
 assert (select occurred_at from public.staff_time_effective('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501') where kind = 'clock_in')
   = date_trunc('minute', now() - interval '150 minutes'), 'effective Kommen';
 -- Ben has no entries: his record is deleted as before.
 v := tc.as('service_role', format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', tc.uid('owner_a'),
   'f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000502','api'));
 assert (v::jsonb ->> 'deleted') = 'true', 'record without entries not deleted: '||v;
 raise notice 'PASS T-09 AI refused, no update/delete, effective entries after corrections';
end $$;

-- T-10 monthly material: owner/admin only; employees with names (and whether they have a PIN), every row of the month
-- including the replaced ones with who corrected; another restaurant's rows never appear.
do $$ declare v text; j jsonb; begin
 v := tc.as('kitchen_a', $q$select public.staff_time_month_v1('f3000000-0000-4000-8000-00000000000a',date_trunc('month', now())::date)::text$q$);
 assert v like 'ERR:42501%', 'kitchen reads the month: '||v;
 v := tc.as('owner_a', $q$select public.staff_time_month_v1('f3000000-0000-4000-8000-00000000000a',date '2026-12-02')::text$q$);
 assert v = 'ERR:22023:invalid_month', 'month not on the 1st: '||v;
 v := tc.as('admin_a', format('select public.staff_time_month_v1(%L,%L)::text', 'f3000000-0000-4000-8000-00000000000a', date_trunc('month', now() at time zone 'Europe/Berlin')::date));
 assert v not like 'ERR:%', 'admin reads the month: '||v;
 j := v::jsonb;
 assert j ->> 'timeZone' = 'Europe/Berlin', 'time zone';
 assert (select array_agg(x ->> 'lastName' order by x ->> 'lastName') from jsonb_array_elements(j -> 'staff') x) = array['Kaya','Neu'], 'staff: '||(j -> 'staff')::text;
 assert (select bool_and((x ->> 'hasPin')::boolean) from jsonb_array_elements(j -> 'staff') x), 'hasPin';
 assert (select count(*) from jsonb_array_elements(j -> 'entries') x where x ->> 'staffRecordId' = 'f3000000-0000-4000-8000-000000000501') = 10, 'rows of Ayse: '||(j -> 'entries')::text;
 assert (select count(*) from jsonb_array_elements(j -> 'entries') x where x ->> 'origin' = 'correction' and x ->> 'recordedBy' in ('owner-a@example.invalid','admin-a@example.invalid')) = 4, 'correctors';
 assert v not like '%f3000000-0000-4000-8000-000000000511%', 'B''s employee in A''s month';
 raise notice 'PASS T-10 monthly material for owner/admin with every row and corrector';
end $$;

-- T-11 "Endgültig löschen" of a Personalbogen with entries (punches and corrections): the record, its PIN and its whole
-- log go in one transaction (no foreign key error); other employees and another restaurant keep their log.
do $$ declare v text; n integer; begin
 assert exists (select 1 from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501' and origin = 'correction'), 'fixture: no correction';
 select count(*) into n from public.staff_time_entries where tenant_id = 'f3000000-0000-4000-8000-00000000000b';
 assert n > 0, 'fixture: B has no entries';
 v := tc.as('service_role', format('select public.delete_staff_record_v1(%L,%L,%L,%L)::text', tc.uid('owner_a'),
   'f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000501','api'));
 assert (v::jsonb ->> 'deleted') = 'true', 'Personalbogen with entries not deleted: '||v;
 assert not exists (select 1 from public.staff_records where id = 'f3000000-0000-4000-8000-000000000501'), 'record kept';
 assert not exists (select 1 from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000501'), 'entries kept';
 assert not exists (select 1 from public.staff_time_pins where staff_record_id = 'f3000000-0000-4000-8000-000000000501'), 'PIN kept';
 assert (select count(*) from public.staff_time_entries where tenant_id = 'f3000000-0000-4000-8000-00000000000b') = n, 'B''s log touched';
 assert exists (select 1 from public.staff_time_entries where staff_record_id = 'f3000000-0000-4000-8000-000000000504'), 'Dana''s log touched';
 raise notice 'PASS T-11 deleting a Personalbogen deletes its time entries and PIN, other employees and restaurants untouched';
end $$;
