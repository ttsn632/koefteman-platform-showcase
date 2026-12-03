-- Usta in Öffnungszeiten und Statistiken (Stufe 2) checks: both areas start off; a closed day closes its service in the
-- ordering guard; the weekly hours, closed days and the pause change only through their audited paths, with source ai
-- only for a role that proposes in Öffnungszeiten and only while the area is on; the stats count revenue exactly as the
-- Übersicht does and carry no order or customer data; the gates follow Usta's switch, the area's switch and the role.
\set ON_ERROR_STOP on

-- UH-01 Both areas exist since Schritt 0 and are off for every restaurant; nothing is readable while off.
do $$
declare a uuid := uh.tenant('a'); owner uuid := uh.user(1); v text; r jsonb;
begin
  assert (select string_agg(role || ':' || access, ',' order by role) from public.usta_role_matrix where area = 'hours') = 'owner:propose,admin:propose,staff:read,cashier:read', 'hours matrix';
  assert (select string_agg(role || ':' || access, ',' order by role) from public.usta_role_matrix where area = 'stats') = 'owner:read,admin:read', 'stats matrix';
  assert (select count(*) from public.tenant_usta_areas where area in ('hours', 'stats') and enabled) = 0, 'off everywhere';
  r := (uh.run(owner, format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'false' and r->>'released' = 'false', 'hours off: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'false' and r->>'released' = 'false', 'stats off: '||r::text;
  v := uh.run(owner, format($q$ select public.usta_hours_read_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no hours read while off: '||v;
  v := uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no stats while off: '||v;
  -- The card's write (source ai) is refused while the area is off; by hand (admin_ui) it works.
  v := uh.run(owner, format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":false,"opens":"10:00","closes":"22:00"}]', null, 'ai')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no Usta write while off: '||v;
  v := uh.run(owner, format($q$ select public.set_order_acceptance_v1(%L, 'closed_today', null, null, 'ai')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no Usta pause while off: '||v;
  v := uh.run(owner, format($q$ select public.add_closed_day_v1(%L, uh.next(5), 'Test', 'ai')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no Usta closed day while off: '||v;
  raise notice 'PASS UH-01 areas Öffnungszeiten and Statistiken off for every restaurant; no read and no Usta write while off';
end $$;

-- UH-02 Weekly hours by hand: owner or admin only, validated, audited; a stale expected state writes nothing.
do $$
declare a uuid := uh.tenant('a'); v text; r jsonb; n int;
begin
  r := (uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":false,"opens":"10:00","closes":"22:00"}]', null, 'admin_ui')::text $q$, a)))::jsonb;
  assert r->>'changed' = 'true' and jsonb_array_length(r->'week') = 7 and r->'week'->0->>'opens' = '10:00', 'owner sets Monday: '||r::text;
  assert (select opens_at = '10:00' from public.tenant_opening_hours where tenant_id = a and weekday = 1), 'stored';
  select count(*) into n from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.updated' and source = 'admin_ui'
    and actor_user_id = uh.user(1) and previous->'days'->0->>'opens' = '11:00' and next->'days'->0->>'opens' = '10:00';
  assert n = 1, 'audited with before and after';
  -- The same again: nothing changes, nothing audited.
  r := (uh.run(uh.user(2), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":false,"opens":"10:00","closes":"22:00"}]', null, 'admin_ui')::text $q$, a)))::jsonb;
  assert r->>'changed' = 'false', 'admin, no change: '||r::text;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.updated') = 1, 'no audit without change';
  -- Stale: the card saw Monday 11:00-22:00, it is 10:00 now.
  v := uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":false,"opens":"12:00","closes":"22:00"}]',
    '[{"weekday":1,"closed":false,"opens":"11:00","closes":"22:00"}]', 'admin_ui')::text $q$, a));
  assert v = 'ERR:P0001:stale', 'stale: '||v;
  assert (select opens_at = '10:00' from public.tenant_opening_hours where tenant_id = a and weekday = 1), 'nothing written when stale';
  -- Validation.
  for v in select unnest(array[
    '[{"weekday":1,"closed":false,"opens":"25:00","closes":"22:00"}]', '[{"weekday":1,"closed":false,"opens":"10:00","closes":"10:00"}]',
    '[{"weekday":8,"closed":true}]', '[{"weekday":1,"closed":true},{"weekday":1,"closed":true}]', '[]', '{"weekday":1}',
    '[{"weekday":1,"closed":"nein"}]', '[{"weekday":1,"closed":false,"opens":"9:00","closes":"22:00"}]']) loop
    v := uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, %L, null, 'admin_ui')::text $q$, a, v));
    assert v = 'ERR:22023:invalid_hours', 'refused: '||v;
  end loop;
  -- Closed and a window past midnight are fine; closed carries no times.
  r := (uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":7,"closed":true,"opens":"11:00","closes":"12:00"},{"weekday":5,"closed":false,"opens":"11:00","closes":"02:00"}]', null, 'admin_ui')::text $q$, a)))::jsonb;
  assert r->>'changed' = 'false', 'Friday and Sunday as they were: '||r::text;
  -- Not for service, cashier, kitchen, another restaurant or anon.
  for n in 3..5 loop
    v := uh.run(uh.user(n), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":true}]', null, 'admin_ui')::text $q$, a));
    assert v like 'ERR:42501:%', 'role '||n||': '||v;
  end loop;
  v := uh.run(uh.user(11), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":true}]', null, 'admin_ui')::text $q$, a));
  assert v like 'ERR:42501:%', 'B''s owner: '||v;
  v := uh.run(null, format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":true}]', null, 'admin_ui')::text $q$, a));
  assert v like 'ERR:42501:%', 'anon: '||v;
  for v in select unnest(array['opening_hours_canonical(''[]'')', format('opening_hours_of(%L, array[1])', a)]) loop
    v := uh.run(uh.user(1), 'select public.' || v || '::text');
    assert v like 'ERR:42501:%', 'internal: '||v;
  end loop;
  -- Monday back to 11:00 for the checks below.
  perform uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":false,"opens":"11:00","closes":"22:00"}]', null, 'admin_ui')::text $q$, a));
  raise notice 'PASS UH-02 weekly hours: owner and admin, validated, audited with before and after, stale refused, nobody else';
end $$;

-- UH-03 A closed day closes its service day in the ordering guard (also past midnight), and the next opening skips it.
do $$
declare a uuid := uh.tenant('a'); fri date := uh.next(5); sat date := uh.next(5) + 1; thu date := uh.next(5) - 1; v text; r jsonb;
begin
  assert public.tenant_hours_open_at(a, uh.at(fri, '12:00')) and public.tenant_hours_open_at(a, uh.at(sat, '01:00')), 'Friday open, also after midnight';
  r := (uh.run(uh.user(1), format($q$ select public.add_closed_day_v1(%L, %L, '  Betriebsausflug  ', 'admin_ui')::text $q$, a, fri)))::jsonb;
  assert r->>'added' = 'true' and r->>'note' = 'Betriebsausflug', 'added: '||r::text;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.closed_day_added'
    and target = 'closed_day:' || fri and next->>'note' = 'Betriebsausflug') = 1, 'audited';
  assert not public.tenant_hours_open_at(a, uh.at(fri, '12:00')), 'closed Friday noon';
  assert not public.tenant_hours_open_at(a, uh.at(fri, '23:30')), 'closed Friday night';
  assert not public.tenant_hours_open_at(a, uh.at(sat, '01:00')), 'Friday''s window past midnight is closed too';
  assert public.tenant_hours_open_at(a, uh.at(thu, '12:00')) and public.tenant_hours_open_at(a, uh.at(sat, '13:00')), 'Thursday and Saturday open';
  assert not public.tenant_is_open(a, uh.at(fri, '12:00')), 'orders refused on the closed day';
  assert public.tenant_next_order_acceptance_at(a, uh.at(fri, '10:00')) = uh.at(sat, '12:00'), 'next opening Saturday 12:00';
  r := public.get_order_acceptance_status_v1(a, uh.at(fri, '12:00'));
  assert r->>'accepting_orders' = 'false' and r->>'state' = 'closed' and (r->>'next_opening_at')::timestamptz = uh.at(sat, '12:00'), 'shop status: '||r::text;
  -- A closed Saturday leaves Friday's window past midnight to Friday (closed here) and closes Saturday's own service.
  delete from public.tenant_closed_days where tenant_id = a and day = fri;
  insert into public.tenant_closed_days(tenant_id, day) values (a, sat);
  assert public.tenant_hours_open_at(a, uh.at(sat, '01:00')), 'Saturday 01:00 belongs to Friday';
  assert not public.tenant_hours_open_at(a, uh.at(sat, '13:00')), 'Saturday closed';
  delete from public.tenant_closed_days where tenant_id = a and day = sat;
  insert into public.tenant_closed_days(tenant_id, day, note) values (a, fri, 'Betriebsausflug');
  -- Twice: nothing new. Past or more than a year ahead: refused. A long note: refused.
  r := (uh.run(uh.user(2), format($q$ select public.add_closed_day_v1(%L, %L, null, 'admin_ui')::text $q$, a, fri)))::jsonb;
  assert r->>'added' = 'false', 'already closed: '||r::text;
  v := uh.run(uh.user(1), format($q$ select public.add_closed_day_v1(%L, current_date - 2, null, 'admin_ui')::text $q$, a));
  assert v = 'ERR:22023:invalid_day', 'past: '||v;
  v := uh.run(uh.user(1), format($q$ select public.add_closed_day_v1(%L, current_date + 400, null, 'admin_ui')::text $q$, a));
  assert v = 'ERR:22023:invalid_day', 'too far: '||v;
  v := uh.run(uh.user(1), format($q$ select public.add_closed_day_v1(%L, %L, repeat('x', 121), 'admin_ui')::text $q$, a, fri + 7));
  assert v = 'ERR:22023:invalid_note', 'note: '||v;
  v := uh.run(uh.user(3), format($q$ select public.add_closed_day_v1(%L, %L, null, 'admin_ui')::text $q$, a, fri + 7));
  assert v like 'ERR:42501:%', 'service may not: '||v;
  -- The table is read-only through the Data API; members read it.
  v := uh.run(uh.user(1), format($q$ insert into public.tenant_closed_days(tenant_id, day) values (%L, %L) returning 'x' $q$, a, fri + 14));
  assert v like 'ERR:42501:%', 'no direct insert: '||v;
  v := uh.run(uh.user(3), format($q$ select count(*)::text from public.tenant_closed_days where tenant_id = %L $q$, a));
  assert v = '1', 'members read: '||v;
  v := uh.run(uh.user(11), format($q$ select count(*)::text from public.tenant_closed_days where tenant_id = %L $q$, a));
  assert v = '0', 'B''s owner reads none of A: '||v;
  raise notice 'PASS UH-03 closed day closes its service day (also past midnight), next opening skips it, added only by owner and admin, audited';
end $$;

-- Usta on for A (orders for the kitchen, as Köfteman), then Öffnungszeiten and Statistiken on by the operator.
select public.set_kitchen_agent_v1(uh.tenant('a'), true, '{kitchen}', 'Betreiber, Test');
select public.set_usta_area_v1(uh.tenant('a'), 'hours', true, null, 'Betreiber, Test');
select public.set_usta_area_v1(uh.tenant('a'), 'stats', true, null, 'Betreiber, Test');

-- UH-04 The gate of Öffnungszeiten and the reads: owner and admin propose, service and cashier read; not the kitchen,
-- not anon, not another restaurant.
do $$
declare a uuid := uh.tenant('a'); v text; r jsonb; fri date := uh.next(5);
begin
  r := (uh.run(uh.user(1), format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'true' and r->>'access' = 'propose' and r->>'role' = 'owner', 'owner: '||r::text;
  r := (uh.run(uh.user(2), format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'access' = 'propose', 'admin: '||r::text;
  r := (uh.run(uh.user(3), format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'access' = 'read' and r->>'released' = 'true', 'service reads: '||r::text;
  r := (uh.run(uh.user(4), format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'access' = 'read', 'cashier reads: '||r::text;
  r := (uh.run(uh.user(5), format($q$ select public.usta_hours_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'released' = 'false', 'kitchen: '||r::text;
  r := (uh.run(uh.user(3), format($q$ select public.usta_hours_read_v1(%L)::text $q$, a)))::jsonb;
  assert jsonb_array_length(r->'week') = 7 and r->'week'->4->>'closes' = '02:00' and r->'week'->6->>'closed' = 'true', 'week: '||r::text;
  assert r->'closedDays'->0->>'day' = fri::text and r->'closedDays'->0->>'note' = 'Betriebsausflug' and r->>'timezone' = 'Europe/Berlin', 'closed days: '||r::text;
  assert r->'status' ? 'accepting_orders' and r->'status' ? 'next_opening_at', 'status: '||r::text;
  r := (uh.run(uh.user(4), format($q$ select public.usta_hours_status_v1(%L, %L)::text $q$, a, uh.at(fri, '12:00'))))::jsonb;
  assert r->>'accepting_orders' = 'false' and r->'closedDay'->>'note' = 'Betriebsausflug' and r->>'at' = fri || 'T12:00', 'status on Friday: '||r::text;
  r := (uh.run(uh.user(1), format($q$ select public.usta_hours_status_v1(%L, %L)::text $q$, a, uh.at(fri + 1, '13:00'))))::jsonb;
  assert r->>'accepting_orders' = 'true' and r->'closedDay' = 'null'::jsonb, 'status on Saturday: '||r::text;
  v := uh.run(uh.user(1), format($q$ select public.usta_hours_status_v1(%L, now() + interval '400 days')::text $q$, a));
  assert v = 'ERR:22023:invalid_moment', 'too far: '||v;
  v := uh.run(uh.user(5), format($q$ select public.usta_hours_read_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'kitchen: '||v;
  v := uh.run(uh.user(11), format($q$ select public.usta_hours_read_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'B''s owner: '||v;
  v := uh.run(null, format($q$ select public.usta_hours_read_v1(%L)::text $q$, a));
  assert v like 'ERR:42501:%', 'anon: '||v;
  raise notice 'PASS UH-04 Öffnungszeiten gate: owner and admin propose, service and cashier read; kitchen, anon and another restaurant refused';
end $$;

-- UH-05 Usta's card (source ai): owner and admin change hours, add a closed day and pause; service and cashier are
-- read-only (read_only); nobody removes a closed day through Usta; area off again closes it.
do $$
declare a uuid := uh.tenant('a'); v text; r jsonb; fri date := uh.next(5);
begin
  r := (uh.run(uh.user(1), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":2,"closed":false,"opens":"11:00","closes":"23:00"}]',
    '[{"weekday":2,"closed":false,"opens":"11:00","closes":"22:00"}]', 'ai')::text $q$, a)))::jsonb;
  assert r->>'changed' = 'true', 'owner via Usta: '||r::text;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.updated' and source = 'ai' and actor_role = 'owner') = 1, 'audited as ai';
  r := (uh.run(uh.user(2), format($q$ select public.add_closed_day_v1(%L, %L, 'Heiligabend', 'ai')::text $q$, a, fri + 7)))::jsonb;
  assert r->>'added' = 'true', 'admin via Usta: '||r::text;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.closed_day_added' and source = 'ai') = 1, 'closed day audited as ai';
  r := (uh.run(uh.user(1), format($q$ select public.set_order_acceptance_v1(%L, 'paused', now() + interval '30 minutes', null, 'ai')::text $q$, a)))::jsonb;
  assert r->>'state' = 'paused', 'pause via Usta: '||r::text;
  assert (select count(*) from public.tenant_order_acceptance_events where tenant_id = a and source = 'ai' and mode = 'paused') = 1, 'pause audited as ai';
  perform uh.run(uh.user(1), format($q$ select public.set_order_acceptance_v1(%L, 'open', null, null, 'ai')::text $q$, a));
  -- Service and cashier read only: no Usta writes (also not the pause, which service may set by hand).
  v := uh.run(uh.user(3), format($q$ select public.set_order_acceptance_v1(%L, 'closed_today', null, null, 'ai')::text $q$, a));
  assert v = 'ERR:42501:read_only', 'service via Usta: '||v;
  r := (uh.run(uh.user(3), format($q$ select public.set_order_acceptance_v1(%L, 'open', null, null, 'admin_ui')::text $q$, a)))::jsonb;
  assert r ? 'state', 'service by hand as before: '||r::text;
  v := uh.run(uh.user(4), format($q$ select public.set_opening_hours_v1(%L, '[{"weekday":1,"closed":true}]', null, 'ai')::text $q$, a));
  assert v like 'ERR:42501:%', 'cashier: '||v;
  v := uh.run(uh.user(1), format($q$ select public.remove_closed_day_v1(%L, %L, 'ai')::text $q$, a, fri));
  assert v = 'ERR:42501:not_for_usta', 'no removal through Usta: '||v;
  r := (uh.run(uh.user(2), format($q$ select public.remove_closed_day_v1(%L, %L, 'admin_ui')::text $q$, a, fri + 7)))::jsonb;
  assert r->>'removed' = 'true', 'by hand: '||r::text;
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a and action = 'opening_hours.closed_day_removed' and previous->>'note' = 'Heiligabend') = 1, 'removal audited';
  -- The area off: Usta's writes refused again, by hand still fine.
  perform public.set_usta_area_v1(a, 'hours', false, null, 'Betreiber, Test');
  v := uh.run(uh.user(1), format($q$ select public.add_closed_day_v1(%L, %L, null, 'ai')::text $q$, a, fri + 7));
  assert v = 'ERR:42501:agent_off', 'area off: '||v;
  perform public.set_usta_area_v1(a, 'hours', true, null, 'Betreiber, Test');
  raise notice 'PASS UH-05 Usta writes (ai) for owner and admin only while the area is on, audited as ai; read roles refused; closed days removed by hand only';
end $$;

-- UH-06 Statistiken gate: owner and admin read; service, cashier, kitchen, anon and another restaurant refused.
do $$
declare a uuid := uh.tenant('a'); v text; r jsonb; n int;
begin
  r := (uh.run(uh.user(1), format($q$ select public.usta_stats_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'true' and r->>'access' = 'read', 'owner: '||r::text;
  r := (uh.run(uh.user(2), format($q$ select public.usta_stats_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'access' = 'read', 'admin: '||r::text;
  for n in 3..5 loop
    v := uh.run(uh.user(n), format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
    assert v = 'ERR:42501:role_not_released', 'role '||n||': '||v;
  end loop;
  v := uh.run(uh.user(11), format($q$ select public.usta_stats_top_products_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'B''s owner: '||v;
  v := uh.run(null, format($q$ select public.usta_stats_peak_hours_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v like 'ERR:42501:%', 'anon: '||v;
  for v in select unnest(array[format('usta_stats_orders(%L, ''2026-11-01'', ''2026-11-30'')', a), format('usta_stats_check(%L, ''2026-11-01'', ''2026-11-30'')', a)]) loop
    v := uh.run(uh.user(1), 'select count(*)::text from public.' || v);
    assert v like 'ERR:42501:%', 'internal: '||v;
  end loop;
  raise notice 'PASS UH-06 Statistiken gate: owner and admin read; service, cashier, kitchen, anon and another restaurant refused';
end $$;

-- UH-07 Revenue as the Statistiken page counts it: the same totals as get_marketing_stats_v1 for every period; the online
-- payments still open named apart (the Übersicht leaves them out: apps/admin/tests/usta-stats-parity.test.mjs).
do $$
declare a uuid := uh.tenant('a'); owner uuid := uh.user(1); v text; r jsonb;
begin
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a)))::jsonb;
  assert r->>'orders' = '8' and r->>'revenueCents' = '13850' and r->>'averageCents' = '1731' and r->>'notCounted' = '3'
    and r->'openOnline' = '{"orders":1,"revenueCents":1500}'::jsonb and not (r ? 'groups'), 'November: '||r::text;
  -- Parity with the Statistiken page (its Umsatz tile and order count) for each period it can show.
  for v in select unnest(array['2026-11-01|2026-11-30', '2026-11-23|2026-11-23', '2026-11-24|2026-11-30', '2026-12-01|2026-12-01', '2026-10-01|2026-10-31', '2026-11-01|2026-12-31']) loop
    declare m jsonb; u jsonb; begin
      m := (uh.run(owner, format($q$ select public.get_marketing_stats_v1(%L, %L, %L)::text $q$, a, split_part(v, '|', 1), split_part(v, '|', 2))))::jsonb;
      u := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, %L, %L)::text $q$, a, split_part(v, '|', 1), split_part(v, '|', 2))))::jsonb;
      assert m->'totals'->'orders' = u->'orders' and m->'totals'->'revenueCents' = u->'revenueCents', 'parity with Statistiken '||v||': '||m->>'totals'||' vs '||u::text;
    end;
  end loop;
  assert r::text !~* '(customer|email|phone|gast|order_number|"id"|note|address)', 'no order or customer data: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30', 'day')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key":"2026-11-23","orders":5,"revenueCents":8750,"averageCents":1750},{"key":"2026-11-24","orders":2,"revenueCents":4100,"averageCents":2050},{"key":"2026-11-30","orders":1,"revenueCents":1000,"averageCents":1000}]'::jsonb, 'per day: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30', 'week')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key":"2026-W48","orders":7,"revenueCents":12850,"averageCents":1836},{"key":"2026-W49","orders":1,"revenueCents":1000,"averageCents":1000}]'::jsonb, 'per week: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-12-31', 'month')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key":"2026-11","orders":8,"revenueCents":13850,"averageCents":1731},{"key":"2026-12","orders":1,"revenueCents":600,"averageCents":600}]'::jsonb, 'per month (00:10 on 01.12. is December): '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30', 'channel')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key":"Abholung","orders":3,"revenueCents":4500,"averageCents":1500},{"key":"Kiosk","orders":1,"revenueCents":1700,"averageCents":1700},{"key":"Lieferung","orders":2,"revenueCents":5500,"averageCents":2750},{"key":"Telefon","orders":1,"revenueCents":900,"averageCents":900},{"key":"Theke","orders":1,"revenueCents":1250,"averageCents":1250}]'::jsonb, 'per channel: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30', 'weekday')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key":"1","orders":6,"revenueCents":9750,"averageCents":1625},{"key":"2","orders":2,"revenueCents":4100,"averageCents":2050}]'::jsonb, 'per weekday: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-12-01', '2026-12-01')::text $q$, a)))::jsonb;
  assert r->>'orders' = '1' and r->>'revenueCents' = '600', '01.12. local: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-10-01', '2026-10-31')::text $q$, a)))::jsonb;
  assert r->>'orders' = '0' and r->>'revenueCents' = '0' and r->'averageCents' = 'null'::jsonb, 'empty period: '||r::text;
  v := uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-01-01', '2026-12-31', 'day')::text $q$, a));
  assert v = 'ERR:22023:invalid_group', 'per day at most 93 days: '||v;
  v := uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30', 'customer')::text $q$, a));
  assert v = 'ERR:22023:invalid_group', 'unknown grouping: '||v;
  v := uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2023-01-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'two years at most: '||v;
  v := uh.run(owner, format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-30', '2026-11-01')::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'to before from: '||v;
  raise notice 'PASS UH-07 revenue, orders and average order value per period, day, week, month, weekday and channel as the Statistiken page counts them (parity with get_marketing_stats_v1), open online payments named apart';
end $$;

-- UH-08 Top products and peak hours (counted orders only, names case-insensitive, nothing of B).
do $$
declare a uuid := uh.tenant('a'); owner uuid := uh.user(1); v text; r jsonb;
begin
  r := (uh.run(owner, format($q$ select public.usta_stats_top_products_v1(%L, '2026-11-01', '2026-11-30', 2)::text $q$, a)))::jsonb;
  assert r->'products' = '[{"name":"Köfte Teller","quantity":9,"revenueCents":13500},{"name":"Köfte im Brot","quantity":6,"revenueCents":3000}]'::jsonb, 'top 2: '||r::text;
  assert r->'others' = '{"products":2,"quantity":7,"revenueCents":2600}'::jsonb and r->>'quantity' = '22', 'the rest: '||r::text;
  r := (uh.run(owner, format($q$ select public.usta_stats_top_products_v1(%L, '2026-11-01', '2026-11-30', 20)::text $q$, a)))::jsonb;
  assert jsonb_array_length(r->'products') = 4 and lower(r->'products'->3->>'name') = 'ayran' and r->'products'->3->>'quantity' = '3'
    and r->'products'->2->>'name' = 'Pommes', 'all four, Ayran and ayran as one: '||r::text;
  v := uh.run(owner, format($q$ select public.usta_stats_top_products_v1(%L, '2026-11-01', '2026-11-30', 21)::text $q$, a));
  assert v = 'ERR:22023:invalid_limit', 'limit: '||v;
  r := (uh.run(owner, format($q$ select public.usta_stats_peak_hours_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a)))::jsonb;
  assert r->'hours' = '[{"hour":11,"orders":1,"revenueCents":2000},{"hour":12,"orders":3,"revenueCents":3850},{"hour":18,"orders":1,"revenueCents":3100},{"hour":19,"orders":1,"revenueCents":1500},{"hour":23,"orders":2,"revenueCents":3400}]'::jsonb, 'hours: '||r::text;
  assert r->'weekdays' = '[{"weekday":1,"orders":6,"revenueCents":9750},{"weekday":2,"orders":2,"revenueCents":4100}]'::jsonb and r->>'days' = '30' and r->>'orders' = '8', 'weekdays: '||r::text;
  assert r::text !~* '(customer|email|phone|gast|order_number|"id"|note|address)', 'no order or customer data: '||r::text;
  -- B's own stats are off; B's orders never in A's.
  v := uh.run(uh.user(11), format($q$ select public.usta_stats_revenue_v1(%L, '2026-11-01', '2026-11-30')::text $q$, uh.tenant('b')));
  assert v = 'ERR:42501:agent_off', 'B off: '||v;
  raise notice 'PASS UH-08 top products and peak hours from counted orders only, no order or customer data';
end $$;

-- UH-09 Metering: the features agent.hours and agent.stats are recorded (service role); others still refused.
do $$
declare r jsonb; a uuid := uh.tenant('a'); begin
  set local role service_role;
  r := public.record_ai_usage_v1(a, 'agent.hours', 'anthropic:claude-haiku-5-5', 100, 10, 'uh-test-1');
  assert r->>'recorded' = 'true', 'agent.hours: '||r::text;
  r := public.record_ai_usage_v1(a, 'agent.stats', 'anthropic:claude-haiku-5-5', 100, 10, 'uh-test-2');
  assert r->>'recorded' = 'true', 'agent.stats: '||r::text;
  begin
    perform public.record_ai_usage_v1(a, 'agent.everything', 'anthropic:claude-haiku-5-5', 1, 1, 'uh-test-3');
    assert false, 'unknown feature accepted';
  exception when others then
    assert sqlerrm = 'Invalid feature', sqlerrm;
  end;
  reset role;
  raise notice 'PASS UH-09 metering: agent.hours and agent.stats recorded';
end $$;
