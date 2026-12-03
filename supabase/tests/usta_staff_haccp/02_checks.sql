-- Usta in Arbeitszeiten und HACCP (Stufe 3) checks: both areas exist after Belege with owner and admin only and start off
-- for every restaurant; their gates follow Usta's switch, the area's switch and the role; the reads carry no Personalbogen
-- field, no reason, no initials and no account; a correction or an alarm's action from Usta's card runs the existing
-- audited write (append-only correction row marked via_usta, alarm closed with source ai) only with 'propose' in the area.
\set ON_ERROR_STOP on

-- US-01 The areas: after Belege, owner and admin propose, nobody else; every restaurant has them off; nothing reads or
-- writes from Usta while off.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; v text; r jsonb; mint uuid;
begin
  assert (select string_agg(area, ',' order by sort_order) from public.usta_areas) like 'sortiment,orders,hours,delivery,promotions,loyalty,stats,documents,staff,haccp%', 'areas in order (E-Mails follows since 202612030231)';
  assert (select string_agg(label, ',' order by sort_order) from public.usta_areas where area in ('staff', 'haccp')) = 'Arbeitszeiten,HACCP', 'labels';
  assert (select string_agg(area || '/' || role || ':' || access, ',' order by area, role) from public.usta_role_matrix where area in ('staff', 'haccp'))
    = 'haccp/owner:propose,haccp/admin:propose,staff/owner:propose,staff/admin:propose', 'owner and admin only';
  assert (select count(*) from public.tenant_usta_areas where area in ('staff', 'haccp') and not enabled) = 2 * (select count(*) from public.tenants), 'every restaurant has both, off';
  insert into public.tenants(name, slug, is_active, shop_theme) values ('Mint', 'mint', true, 'mint') returning id into mint;
  assert (select count(*) from public.tenant_usta_areas where tenant_id = mint and area in ('staff', 'haccp') and not enabled and released_roles is null) = 2, 'a new restaurant gets them off';
  delete from public.tenants where id = mint;
  r := (us.run(owner, format($q$ select public.usta_staff_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'false' and r->>'released' = 'false', 'staff off: '||r::text;
  r := (us.run(owner, format($q$ select public.usta_haccp_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'false' and r->>'released' = 'false', 'haccp off: '||r::text;
  v := us.run(owner, format($q$ select public.usta_staff_time_v1(%L, current_date - 7, current_date)::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no log while off: '||v;
  v := us.run(owner, format($q$ select public.usta_haccp_overview_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no temperatures while off: '||v;
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() - interval '1 hour', 'Gehen vergessen', 'ai')::text $q$, a, us.id(4, 1)));
  assert v = 'ERR:42501:agent_off', 'no correction from Usta while off: '||v;
  v := us.run(owner, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, 'Tür geschlossen', 'TT', 'ai')::text $q$, a, us.id(7, 1)));
  assert v = 'ERR:42501:agent_off', 'no alarm closed from Usta while off: '||v;
  raise notice 'PASS US-01 areas Arbeitszeiten and HACCP after Belege, owner and admin only, off for every restaurant; nothing from Usta while off';
end $$;

-- Usta on for A (the kitchen in the orders, as Köfteman), then both areas on by the operator; the kitchen is not in their matrix.
select public.set_kitchen_agent_v1(us.tenant('a'), true, '{kitchen}', 'Betreiber, Test');
do $$ declare v text; begin
  v := us.run('c5c00000-0000-4000-8001-000000000001', format($q$ select public.set_usta_area_v1(%L, 'staff', true, null, 'owner')::text $q$, us.tenant('a')));
  assert v like 'ERR:42501:%', 'an owner cannot switch: '||v;
  begin
    perform public.set_usta_area_v1(us.tenant('a'), 'haccp', true, '{kitchen}', 'Betreiber, Test');
    assert false, 'kitchen is not in the matrix for HACCP';
  exception when others then
    assert sqlerrm like 'A role the matrix does not give this area%', sqlerrm;
  end;
end $$;
select public.set_usta_area_v1(us.tenant('a'), 'staff', true, null, 'Betreiber, Test');
select public.set_usta_area_v1(us.tenant('a'), 'haccp', true, null, 'Betreiber, Test');

-- US-02 The gates: owner and admin of A; not the kitchen, not anon, not B's owner; internal helpers stay closed.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; admin uuid := 'c5c00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5c00000-0000-4000-8001-000000000003'; other uuid := 'c5c00000-0000-4000-8001-000000000011'; v text; r jsonb; f text;
begin
  foreach f in array array['usta_staff_access_v1', 'usta_haccp_access_v1'] loop
    r := (us.run(owner, format('select public.%s(%L)::text', f, a)))::jsonb;
    assert r->>'enabled' = 'true' and r->>'released' = 'true' and r->>'access' = 'propose' and r->>'role' = 'owner', f || ' owner: '||r::text;
    r := (us.run(admin, format('select public.%s(%L)::text', f, a)))::jsonb;
    assert r->>'released' = 'true' and r->>'access' = 'propose', f || ' admin: '||r::text;
    r := (us.run(kitchen, format('select public.%s(%L)::text', f, a)))::jsonb;
    assert r->>'enabled' = 'true' and r->>'released' = 'false', f || ' kitchen: '||r::text;
  end loop;
  v := us.run(kitchen, format($q$ select public.usta_staff_time_v1(%L, current_date - 7, current_date)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'kitchen reads no log: '||v;
  v := us.run(kitchen, format($q$ select public.usta_haccp_overview_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'kitchen gets no overview from Usta: '||v;
  v := us.run(null, format($q$ select public.usta_haccp_readings_v1(%L, current_date - 7, current_date)::text $q$, a));
  assert v like 'ERR:42501:%', 'anon: '||v;
  v := us.run(other, format($q$ select public.usta_staff_time_v1(%L, current_date - 7, current_date)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'B''s owner cannot read A: '||v;
  v := us.run(other, format($q$ select public.usta_haccp_overview_v1(%L)::text $q$, us.tenant('b')));
  assert v = 'ERR:42501:agent_off', 'B has HACCP off: '||v;
  foreach f in array array['usta_staff_access_v1(uuid)', 'usta_haccp_access_v1(uuid)', 'usta_staff_time_v1(uuid,date,date)', 'usta_haccp_overview_v1(uuid)',
      'usta_haccp_readings_v1(uuid,date,date,uuid)'] loop
    assert not has_function_privilege('anon', 'public.' || f, 'execute'), 'anon may not execute ' || f;
    assert has_function_privilege('authenticated', 'public.' || f, 'execute'), 'authenticated executes ' || f;
  end loop;
  raise notice 'PASS US-02 gates for owner and admin of A only; kitchen, anon and other restaurants closed; explicit grants';
end $$;

-- US-03 The log for Usta: the period's rows with the correction (before and after), the employees by name only; no
-- Personalbogen field, no reason, no account; at most 62 days.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; v text; r jsonb; keys text;
begin
  r := (us.run(owner, format($q$ select public.usta_staff_time_v1(%L, current_date - 7, current_date)::text $q$, a)))::jsonb;
  assert r->>'timeZone' = 'Europe/Berlin', 'time zone: '||r::text;
  assert (select string_agg(x->>'firstName' || ' ' || (x->>'lastName') || ':' || (x->>'hasPin'), ',' order by x->>'firstName') from jsonb_array_elements(r->'staff') x)
    = 'Ayse Kaya:true,Ben Lutz:false', 'A''s employees only: '||(r->'staff')::text;
  select string_agg(distinct k, ',' order by k) into keys from jsonb_array_elements(r->'staff') x, jsonb_object_keys(x) k;
  assert keys = 'firstName,hasPin,id,lastName', 'names only, no Personalbogen field: '||keys;
  assert (select string_agg(x->>'firstName' || ' ' || (x->>'lastName') || ':' || (x->>'former'), ',' order by x->>'firstName') from jsonb_array_elements(r->'names') x)
    = 'Ayse Kaya:false,Ben Lutz:false,Cem Okur:true', 'every employee of A by name, also one gone long ago: '||(r->'names')::text;
  select string_agg(distinct k, ',' order by k) into keys from jsonb_array_elements(r->'names') x, jsonb_object_keys(x) k;
  assert keys = 'firstName,former,id,lastName', 'the names, nothing else: '||keys;
  select string_agg(distinct k, ',' order by k) into keys from jsonb_array_elements(r->'entries') x, jsonb_object_keys(x) k;
  assert keys = 'enteredAt,id,isVoid,kind,occurredAt,origin,replacesId,seq,staffRecordId', 'no reason, no account: '||keys;
  assert jsonb_array_length(r->'entries') = 7, 'six punches and one correction of A: '||jsonb_array_length(r->'entries');
  assert exists (select 1 from jsonb_array_elements(r->'entries') x where x->>'replacesId' = us.id(5, 5)::text and x->>'origin' = 'correction'), 'the correction is there';
  assert r::text not like '%Kasse gezählt%' and r::text not like '%example.invalid%' and r::text not like '%Emil%', 'no reason, no e-mail, nothing of B';
  v := us.run(owner, format($q$ select public.usta_staff_time_v1(%L, current_date - 70, current_date)::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'at most 62 days: '||v;
  v := us.run(owner, format($q$ select public.usta_staff_time_v1(%L, current_date, current_date - 1)::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'to before from: '||v;
  raise notice 'PASS US-03 log of a period with corrections, names only (every employee''s name); no reason, account or Personalbogen field';
end $$;

-- US-04 A correction from Usta's card: owner and admin with propose, the same checks and the same append-only row,
-- marked via_usta; the kitchen never; other time-clock RPCs still refuse ai; the hand-made path stays unmarked.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; admin uuid := 'c5c00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5c00000-0000-4000-8001-000000000003'; v text; r jsonb; e public.staff_time_entries; n bigint;
begin
  n := (select count(*) from public.staff_time_entries);
  -- Ben's missing Gehen two days ago, entered from the card.
  r := (us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', %L, 'Gehen vergessen, laut Dienstplan 18 Uhr', 'ai')::text $q$,
    a, us.id(4, 2), us.at(2, '18:00'))))::jsonb;
  select * into e from public.staff_time_entries where id = (r->>'id')::uuid;
  assert e.origin = 'correction' and e.via_usta and e.kind = 'clock_out' and e.occurred_at = us.at(2, '18:00') and e.reason = 'Gehen vergessen, laut Dienstplan 18 Uhr'
    and e.recorded_by = owner and e.recorded_role = 'owner' and e.replaces_id is null, 'added as a correction row: '||r::text;
  -- The admin changes Ben's yesterday Kommen (09:00 → 08:45).
  r := (us.run(admin, format($q$ select public.correct_staff_time_v1(%L, %L, 'change', %L, null, %L, 'Früher angefangen (Lieferung)', 'ai')::text $q$,
    a, us.id(4, 2), us.id(5, 2), us.at(1, '08:45'))))::jsonb;
  assert (select via_usta and replaces_id = us.id(5, 2) and recorded_role = 'admin' from public.staff_time_entries where id = (r->>'id')::uuid), 'changed by the admin: '||r::text;
  assert exists (select 1 from public.staff_time_entries where id = us.id(5, 2) and origin = 'clock' and not via_usta), 'the old row stays as before';
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'change', %L, null, %L, 'Nochmal', 'ai')::text $q$, a, us.id(4, 2), us.id(5, 2), us.at(1, '08:30')));
  assert v = 'ERR:22023:not_current', 'an entry is corrected once: '||v;
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() - interval '1 hour', 'x', 'ai')::text $q$, a, us.id(4, 1)));
  assert v = 'ERR:22023:invalid_reason', 'a reason is required: '||v;
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() + interval '2 hours', 'In der Zukunft', 'ai')::text $q$, a, us.id(4, 1)));
  assert v = 'ERR:22023:invalid_time', 'nothing in the future: '||v;
  v := us.run(kitchen, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() - interval '1 hour', 'Gehen vergessen', 'ai')::text $q$, a, us.id(4, 1)));
  assert v = 'ERR:42501:role_not_released', 'the kitchen never corrects: '||v;
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() - interval '1 hour', 'Gehen vergessen', 'ai')::text $q$, a, us.id(4, 11)));
  assert v = 'ERR:P0002:record_not_found', 'another restaurant''s employee: '||v;
  v := us.run(owner, format($q$ select public.staff_time_month_v1(%L, date_trunc('month', now())::date, 'ai')::text $q$, a));
  assert v = 'ERR:42501:ai_refused', 'the monthly list still refuses ai: '||v;
  v := us.run(owner, format($q$ select public.set_staff_time_pin_v1(%L, %L, '3691', 'ai')::text $q$, a, us.id(4, 2)));
  assert v = 'ERR:42501:ai_refused', 'PINs still refuse ai: '||v;
  -- The hand-made path is unchanged and unmarked.
  r := (us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'void', %L, null, null, 'Versehentlich gestempelt', 'admin_ui')::text $q$, a, us.id(4, 2), us.id(5, 6))))::jsonb;
  assert (select is_void and not via_usta from public.staff_time_entries where id = (r->>'id')::uuid), 'admin_ui unmarked: '||r::text;
  assert (select count(*) from public.staff_time_entries) - n = 3, 'three rows added, none changed';
  -- via_usta only on a correction.
  begin
    insert into public.staff_time_entries(tenant_id, staff_record_id, kind, occurred_at, origin, entered_at, via_usta)
    values (a, us.id(4, 1), 'clock_out', now(), 'clock', now(), true);
    assert false, 'a punch marked via_usta';
  exception when check_violation then null;
  end;
  v := us.run(owner, $q$ update public.staff_time_entries set via_usta = true returning id::text $q$);
  assert v like 'ERR:42501%', 'no update through the Data API: '||v;
  raise notice 'PASS US-04 corrections from the card: owner/admin, reason, append-only, marked via_usta; kitchen and other RPCs refused';
end $$;

-- US-05 HACCP for Usta: devices with newest and today's values, open and recent alarms, today's core temperatures; no
-- initials and no account; a period per device and day with the values out of limit and their action.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; v text; r jsonb; d jsonb;
begin
  r := (us.run(owner, format($q$ select public.usta_haccp_overview_v1(%L)::text $q$, a)))::jsonb;
  assert (select string_agg(x->>'name', ',' order by ord) from jsonb_array_elements(r->'devices') with ordinality e(x, ord)) = 'Kühlung 1,Tiefkühler', 'devices: '||r::text;
  d := r->'devices'->0;
  assert d->>'sensor' = 'true' and (d->>'maxCelsius')::numeric = 7 and (d->'last'->>'celsius')::numeric = 9.1 and d->'last'->>'source' = 'sensor'
    and d->'last'->>'outOfLimit' = 'true', 'newest value of Kühlung 1: '||d::text;
  assert (d->'today'->>'count')::int = 2 and (d->'today'->>'outOfLimit')::int = 1 and (d->'today'->>'max')::numeric = 9.1 and (d->'today'->>'manual')::int = 1, 'today: '||d::text;
  assert (select string_agg(x->>'deviceName' || ':' || (x->>'kind') || ':' || coalesce(x->>'closedAt', 'open'), ',' order by ord)
            from jsonb_array_elements(r->'alarms') with ordinality e(x, ord)) like 'Kühlung 1:out_of_range:open,Tiefkühler:missing:open,Kühlung 1:out_of_range:2%', 'alarms: '||(r->'alarms')::text;
  assert (r->'alarms'->2->>'hasAction') = 'true', 'the closed one has its action';
  assert r::text not like '%"AK"%' and r::text not like '%BL%' and r::text not like '%example.invalid%' and r::text not like '%Kühlung B%', 'no initials, no account, nothing of B: '||r::text;
  r := (us.run(owner, format($q$ select public.usta_haccp_readings_v1(%L, current_date - 7, current_date + 1)::text $q$, a)))::jsonb;
  assert jsonb_array_length(r->'outOfLimit') = 2, 'two values out of limit: '||r::text;
  assert r->'outOfLimit'->1->>'action' = 'Tür war offen, nach 30 Min. 5,9 °C' and r->'outOfLimit'->0->>'action' is null, 'with their action: '||(r->'outOfLimit')::text;
  assert exists (select 1 from jsonb_array_elements(r->'days') x where x->>'device' = 'Kühlung 1' and (x->>'count')::int = 2 and (x->>'outOfLimit')::int = 1), 'per day: '||(r->'days')::text;
  v := us.run(owner, format($q$ select public.usta_haccp_readings_v1(%L, current_date - 7, current_date, %L)::text $q$, a, us.id(6, 11)));
  assert v = 'ERR:22023:unknown_device', 'B''s device: '||v;
  v := us.run(owner, format($q$ select public.usta_haccp_readings_v1(%L, current_date - 90, current_date)::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'at most 62 days: '||v;
  raise notice 'PASS US-05 HACCP overview and period for Usta, no initials or accounts, nothing of other restaurants';
end $$;

-- US-06 An alarm's corrective action from Usta's card: owner or admin with propose, action required for out of range,
-- audited with source ai; the kitchen not from Usta (still by hand); an alarm closed meanwhile is unknown.
do $$
declare a uuid := us.tenant('a'); owner uuid := 'c5c00000-0000-4000-8001-000000000001'; admin uuid := 'c5c00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5c00000-0000-4000-8001-000000000003'; v text;
begin
  v := us.run(owner, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, null, 'TT', 'ai')::text $q$, a, us.id(7, 1)));
  assert v = 'ERR:23514:action_required', 'out of range needs the action: '||v;
  v := us.run(kitchen, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, 'Tür geschlossen', 'KÜ', 'ai')::text $q$, a, us.id(7, 1)));
  assert v = 'ERR:42501:role_not_released', 'the kitchen not from Usta: '||v;
  v := us.run(owner, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, 'Tür war offen, geschlossen, nach 30 Min. 5,2 °C', 'TT', 'ai')::text $q$, a, us.id(7, 1)));
  assert v::jsonb->>'closed' = 'true', 'closed: '||v;
  assert (select closed_by = owner and closed_role = 'owner' and closed_by_name = 'TT' and corrective_action like 'Tür war offen%' from public.haccp_sensor_alarms where id = us.id(7, 1)), 'stored';
  assert exists (select 1 from public.tenant_admin_audit_events where target = 'haccp_sensor_alarm:' || us.id(7, 1) and source = 'ai' and action = 'haccp.sensor_alarm_closed'), 'audited as ai';
  v := us.run(admin, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, 'Nochmal', 'AD', 'ai')::text $q$, a, us.id(7, 1)));
  assert v = 'ERR:22023:unknown_alarm', 'closed meanwhile: '||v;
  v := us.run(admin, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, null, 'AD', 'ai')::text $q$, a, us.id(7, 11)));
  assert v = 'ERR:22023:unknown_alarm', 'B''s alarm: '||v;
  v := us.run(kitchen, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, null, 'KÜ', 'admin_ui')::text $q$, a, us.id(7, 2)));
  assert v::jsonb->>'closed' = 'true', 'the kitchen still closes by hand: '||v;
  -- Usta never records a temperature.
  v := us.run(owner, format($q$ select public.record_haccp_readings_v1(%L, 'spot', 'TT', %L::jsonb, null, false, 'ai')::text $q$, a,
    jsonb_build_array(jsonb_build_object('deviceId', us.id(6, 2), 'celsius', -19))));
  assert v like 'ERR:22023%', 'no temperature from Usta: '||v;
  -- Area off again: Usta's card is refused, the hand-made path stays.
  perform public.set_usta_area_v1(a, 'haccp', false, null, 'Betreiber, Test');
  v := us.run(owner, format($q$ select public.close_haccp_sensor_alarm_v1(%L, %L, 'x y z', 'TT', 'ai')::text $q$, a, us.id(7, 1)));
  assert v = 'ERR:42501:agent_off', 'off again: '||v;
  perform public.set_usta_area_v1(a, 'staff', false, null, 'Betreiber, Test');
  v := us.run(owner, format($q$ select public.correct_staff_time_v1(%L, %L, 'add', null, 'clock_out', now() - interval '1 hour', 'Gehen vergessen', 'ai')::text $q$, a, us.id(4, 1)));
  assert v = 'ERR:42501:agent_off', 'staff off again: '||v;
  raise notice 'PASS US-06 alarm actions from the card with propose, action required, audited as ai; area off closes it; no temperature from Usta';
end $$;

-- US-07 Metering: Usta's answers in both areas are their own features (Stufe 2's kept); anything else is refused.
do $$
declare a uuid := us.tenant('a'); f text; r jsonb; begin
  foreach f in array array['agent.staff', 'agent.haccp', 'agent.hours', 'agent.stats', 'agent.belege'] loop
    r := public.record_ai_usage_v1(a, f, 'anthropic:claude-haiku-5-5', 100, 10, 'req-' || f);
    assert r->>'recorded' = 'true', f || ': ' || r::text;
  end loop;
  begin
    perform public.record_ai_usage_v1(a, 'agent.payroll', 'anthropic:claude-haiku-5-5', 1);
    assert false, 'unknown feature';
  exception when others then assert sqlerrm = 'Invalid feature', sqlerrm;
  end;
  assert not has_function_privilege('authenticated', 'public.record_ai_usage_v1(uuid,text,text,integer,integer,text,integer,integer)', 'execute'), 'service role only';
  raise notice 'PASS US-07 agent.staff and agent.haccp metered (agent.hours, agent.stats, agent.belege kept)';
end $$;
