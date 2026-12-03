-- D3 order-acceptance pause: sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;
\set tenant_a '''d3000000-0000-4000-8000-000000000001'''
\set owner_a '{"sub":"d3000000-0000-4000-8000-0000000000a1","role":"authenticated"}'
\set staff_a '{"sub":"d3000000-0000-4000-8000-0000000000a2","role":"authenticated"}'
\set kitchen_a '{"sub":"d3000000-0000-4000-8000-0000000000a3","role":"authenticated"}'
\set admin_b '{"sub":"d3000000-0000-4000-8000-0000000000b1","role":"authenticated"}'
\set customer '{"sub":"d3000000-0000-4000-8000-0000000000c1","role":"authenticated"}'

-- D-01 grants: only signed-in users may call the write RPC; state and audit are not writable directly.
do $$ declare f text; t text; begin
 assert not has_function_privilege('anon','public.set_order_acceptance_v1(uuid,text,timestamptz,text,text)','execute'),'anon may set';
 assert has_function_privilege('authenticated','public.set_order_acceptance_v1(uuid,text,timestamptz,text,text)','execute'),'authenticated may not set';
 assert has_function_privilege('anon','public.get_order_acceptance_status_v1(uuid,timestamptz)','execute'),'anon may not read status';
 assert has_function_privilege('anon','public.tenant_is_open(uuid,timestamptz)','execute'),'anon may not call tenant_is_open';
 foreach f in array array['public.tenant_hours_open_at(uuid,timestamptz)','public.tenant_next_order_acceptance_at(uuid,timestamptz)',
   'public.tenant_closed_today_until(uuid,timestamptz)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
 end loop;
 foreach t in array array['public.tenant_order_acceptance','public.tenant_order_acceptance_events'] loop
  assert not has_table_privilege('anon',t,'select'),'anon may read '||t;
  assert not has_table_privilege('authenticated',t,'insert'),'authenticated may insert '||t;
  assert not has_table_privilege('authenticated',t,'update'),'authenticated may update '||t;
  assert not has_table_privilege('authenticated',t,'delete'),'authenticated may delete '||t;
 end loop;
 raise notice 'PASS D-01 grants';
end $$;

-- D-02 authorization at runtime: anon, no session, kitchen role and another tenant's admin are refused.
set role anon;
do $$ begin
 begin perform public.set_order_acceptance_v1('d3000000-0000-4000-8000-000000000001','paused',now()+interval '1 hour');
  raise exception 'D-02 anon paused'; exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
 begin perform public.set_order_acceptance_v1('d3000000-0000-4000-8000-000000000001','paused',now()+interval '1 hour');
  raise exception 'D-02 no session paused'; exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims',:'kitchen_a',false),set_config('request.jwt.claim.sub',:'kitchen_a'::jsonb->>'sub',false) \g /dev/null
do $$ begin
 begin perform public.set_order_acceptance_v1('d3000000-0000-4000-8000-000000000001','paused',now()+interval '1 hour');
  raise exception 'D-02 kitchen paused'; exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims',:'admin_b',false),set_config('request.jwt.claim.sub',:'admin_b'::jsonb->>'sub',false) \g /dev/null
do $$ begin
 begin perform public.set_order_acceptance_v1('d3000000-0000-4000-8000-000000000001','closed_today');
  raise exception 'D-02 foreign admin closed tenant A'; exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claims',:'owner_a',false),set_config('request.jwt.claim.sub',:'owner_a'::jsonb->>'sub',false) \g /dev/null
do $$ begin
 begin insert into public.tenant_order_acceptance(tenant_id,mode,paused_until)
  values('d3000000-0000-4000-8000-000000000001','paused',now()+interval '1 hour');
  raise exception 'D-02 owner wrote state without audit'; exception when insufficient_privilege then null; end;
 begin insert into public.tenant_order_acceptance_events(tenant_id,source,previous_mode,mode)
  values('d3000000-0000-4000-8000-000000000001','api','open','open');
  raise exception 'D-02 owner forged an audit row'; exception when insufficient_privilege then null; end;
 raise notice 'PASS D-02 anon, no session, kitchen, foreign tenant and direct writes are refused';
end $$;
reset role;
do $$ begin
 assert not exists(select 1 from public.tenant_order_acceptance),'D-02 state row written';
 assert not exists(select 1 from public.tenant_order_acceptance_events),'D-02 audit row written';
end $$;

-- D-03 invalid input is rejected without state change or audit row.
set role authenticated;
select set_config('request.jwt.claims',:'staff_a',false),set_config('request.jwt.claim.sub',:'staff_a'::jsonb->>'sub',false) \g /dev/null
do $$ declare a uuid := 'd3000000-0000-4000-8000-000000000001'; c record; begin
 for c in select * from (values
   ('paused',null::timestamptz,null::text,'admin_ui','Pause end must be in the future'),
   ('paused',now()-interval '1 minute',null,'admin_ui','Pause end must be in the future'),
   ('paused',now()+interval '8 days',null,'admin_ui','Pause end must be within 7 days'),
   ('open',now()+interval '1 hour',null,'admin_ui','Pause end is only allowed for mode paused'),
   ('closed_today',now()+interval '1 hour',null,'admin_ui','Pause end is only allowed for mode paused'),
   ('holiday',null,null,'admin_ui','Invalid order acceptance mode'),
   ('paused',now()+interval '1 hour',null,'robot','Invalid source'),
   ('paused',now()+interval '1 hour',repeat('x',501),'admin_ui','Note is too long')) v(mode,until,note,source,msg) loop
  begin perform public.set_order_acceptance_v1(a,c.mode,c.until,c.note,c.source);
   raise exception 'D-03 accepted %/%',c.mode,c.source;
  exception when invalid_parameter_value then
   assert sqlerrm=c.msg,format('D-03 %s: expected %L got %L',c.mode,c.msg,sqlerrm);
  end;
 end loop;
 raise notice 'PASS D-03 invalid mode, end time, source and note are rejected';
end $$;
reset role;
do $$ begin
 assert not exists(select 1 from public.tenant_order_acceptance),'D-03 state row written';
 assert not exists(select 1 from public.tenant_order_acceptance_events),'D-03 audit row written';
end $$;

-- D-04 staff pauses for 30 minutes: not accepting now, accepting again exactly at the pause end.
set role authenticated;
select set_config('request.jwt.claims',:'staff_a',false),set_config('request.jwt.claim.sub',:'staff_a'::jsonb->>'sub',false) \g /dev/null
do $$ declare a uuid := 'd3000000-0000-4000-8000-000000000001'; s jsonb; u timestamptz; begin
 assert public.tenant_is_open(a),'D-04 tenant A should be open before the pause';
 s := public.set_order_acceptance_v1(a,'paused',now()+interval '30 minutes','Küche überlastet','admin_ui');
 u := (s->>'paused_until')::timestamptz;
 assert s->>'state'='paused','D-04 state '||s::text;
 assert (s->>'accepting_orders')::boolean is false,'D-04 accepting';
 assert u=now()+interval '30 minutes','D-04 paused_until';
 assert (s->>'next_opening_at')::timestamptz=u,'D-04 next opening should be the pause end';
 assert s->>'timezone'='Europe/Berlin','D-04 timezone';
 assert not public.tenant_is_open(a,now()),'D-04 open during pause';
 assert not public.tenant_is_open(a,u-interval '1 second'),'D-04 open just before pause end';
 assert public.tenant_is_open(a,u),'D-04 not open at pause end';
 perform set_config('d3.pause_until',u::text,false);
 raise notice 'PASS D-04 pause until a time blocks now and resumes at its end';
end $$;
reset role;

-- D-05 the public order path refuses orders while paused and writes nothing; anon sees the status only.
set role authenticated;
select set_config('request.jwt.claims',:'customer',false),set_config('request.jwt.claim.sub',:'customer'::jsonb->>'sub',false) \g /dev/null
do $$ declare r text; begin
 r := d3_test.try_order();
 assert r='ERROR: Restaurant is currently closed','D-05 order while paused: '||coalesce(r,'null');
end $$;
reset role;
set role anon;
select set_config('request.jwt.claims','',false),set_config('request.jwt.claim.sub','',false) \g /dev/null
do $$ declare s jsonb; begin
 s := public.get_order_acceptance_status_v1('d3000000-0000-4000-8000-000000000001');
 assert s->>'state'='paused' and (s->>'accepting_orders')::boolean is false,'D-05 anon status '||s::text;
 assert not (s ? 'note'),'D-05 internal note exposed to anon';
 begin perform 1 from public.tenant_order_acceptance; raise exception 'D-05 anon read pause table';
 exception when insufficient_privilege then null; end;
 raise notice 'PASS D-05 public order rejected while paused; status visible to anon without internal note';
end $$;
reset role;
do $$ begin
 assert not exists(select 1 from public.orders where tenant_id='d3000000-0000-4000-8000-000000000001'),'D-05 order row written';
end $$;

-- D-06 owner resumes (declared as AI channel): orders are accepted again. Since 202612022301 the AI channel is Usta's card
-- in Öffnungszeiten: it needs Usta and that area on for the restaurant (the operator's switches).
select public.set_kitchen_agent_v1('d3000000-0000-4000-8000-000000000001', true, '{kitchen}', 'Betreiber, Test'),
  public.set_usta_area_v1('d3000000-0000-4000-8000-000000000001', 'hours', true, null, 'Betreiber, Test') \g /dev/null
set role authenticated;
select set_config('request.jwt.claims',:'owner_a',false),set_config('request.jwt.claim.sub',:'owner_a'::jsonb->>'sub',false) \g /dev/null
do $$ declare s jsonb; begin
 s := public.set_order_acceptance_v1('d3000000-0000-4000-8000-000000000001','open',null,null,'ai');
 assert s->>'state'='open' and (s->>'accepting_orders')::boolean,'D-06 state '||s::text;
 assert s->'paused_until'='null'::jsonb and s->'next_opening_at'='null'::jsonb,'D-06 leftovers '||s::text;
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claims',:'customer',false),set_config('request.jwt.claim.sub',:'customer'::jsonb->>'sub',false) \g /dev/null
do $$ declare r text; begin
 r := d3_test.try_order();
 assert r ~ '^[0-9a-f-]{36}$','D-06 order after resume: '||coalesce(r,'null');
 raise notice 'PASS D-06 manual resume accepts orders again';
end $$;
reset role;
do $$ begin
 assert (select count(*) from public.orders where tenant_id='d3000000-0000-4000-8000-000000000001')=1,'D-06 order count';
end $$;

-- D-07 closed for today: rejects for the rest of today's service, reopens at the next day's opening.
set role authenticated;
select set_config('request.jwt.claims',:'owner_a',false),set_config('request.jwt.claim.sub',:'owner_a'::jsonb->>'sub',false) \g /dev/null
do $$ declare a uuid := 'd3000000-0000-4000-8000-000000000001'; s jsonb; u timestamptz; begin
 s := public.set_order_acceptance_v1(a,'closed_today');
 u := (s->>'paused_until')::timestamptz;
 assert s->>'state'='closed_today' and (s->>'accepting_orders')::boolean is false,'D-07 state '||s::text;
 -- Tenant A opens every day at now-3h local time, so the next service starts about 21 hours from now.
 assert u between now()+interval '20 hours' and now()+interval '22 hours','D-07 paused_until '||u;
 assert (s->>'next_opening_at')::timestamptz=u,'D-07 next opening';
 assert not public.tenant_is_open(a,now()+interval '2 hours'),'D-07 open later today';
 assert public.tenant_is_open(a,u),'D-07 not open at next day opening';
end $$;
reset role;
do $$ begin
 assert public.tenant_hours_open_at('d3000000-0000-4000-8000-000000000001',now()+interval '2 hours'),'D-07 fixture: regular hours still open in 2 hours';
end $$;
set role authenticated;
select set_config('request.jwt.claims',:'customer',false),set_config('request.jwt.claim.sub',:'customer'::jsonb->>'sub',false) \g /dev/null
do $$ declare r text; begin
 r := d3_test.try_order();
 assert r='ERROR: Restaurant is currently closed','D-07 order while closed today: '||coalesce(r,'null');
 raise notice 'PASS D-07 closed today rejects orders until the next day''s opening';
end $$;
reset role;

-- D-08 every change is audited with actor, role, channel and the replaced state; members only.
do $$ declare e record; n int := 0; begin
 for e in select * from public.tenant_order_acceptance_events where tenant_id='d3000000-0000-4000-8000-000000000001' order by created_at,id loop
  n := n+1;
  if n=1 then
   assert e.actor_user_id='d3000000-0000-4000-8000-0000000000a2' and e.actor_role='staff' and e.source='admin_ui'
     and e.previous_mode='open' and e.previous_paused_until is null and e.mode='paused'
     and e.paused_until=current_setting('d3.pause_until')::timestamptz and e.note='Küche überlastet','D-08 event 1 '||row_to_json(e)::text;
  elsif n=2 then
   assert e.actor_user_id='d3000000-0000-4000-8000-0000000000a1' and e.actor_role='owner' and e.source='ai'
     and e.previous_mode='paused' and e.previous_paused_until=current_setting('d3.pause_until')::timestamptz
     and e.mode='open' and e.paused_until is null,'D-08 event 2 '||row_to_json(e)::text;
  elsif n=3 then
   assert e.actor_role='owner' and e.source='api' and e.previous_mode='open' and e.mode='closed_today'
     and e.paused_until=(select paused_until from public.tenant_order_acceptance where tenant_id=e.tenant_id),'D-08 event 3 '||row_to_json(e)::text;
  end if;
 end loop;
 assert n=3,'D-08 expected 3 audit rows, got '||n;
 assert (select updated_by from public.tenant_order_acceptance where tenant_id='d3000000-0000-4000-8000-000000000001')='d3000000-0000-4000-8000-0000000000a1','D-08 updated_by';
end $$;
set role authenticated;
select set_config('request.jwt.claims',:'kitchen_a',false),set_config('request.jwt.claim.sub',:'kitchen_a'::jsonb->>'sub',false) \g /dev/null
do $$ begin
 assert (select count(*) from public.tenant_order_acceptance_events)=3,'D-08 member of A cannot read audit';
 assert (select mode from public.tenant_order_acceptance)='closed_today','D-08 member of A cannot read state';
end $$;
select set_config('request.jwt.claims',:'admin_b',false),set_config('request.jwt.claim.sub',:'admin_b'::jsonb->>'sub',false) \g /dev/null
do $$ begin
 assert (select count(*) from public.tenant_order_acceptance_events)=0,'D-08 tenant B admin reads A audit';
 assert (select count(*) from public.tenant_order_acceptance)=0,'D-08 tenant B admin reads A state';
 raise notice 'PASS D-08 audit rows record actor, role, channel and previous state; readable by members only';
end $$;
reset role;

-- D-09 timezone: pause and opening hours are evaluated per tenant timezone at explicit instants.
insert into public.tenant_order_acceptance(tenant_id,mode,paused_until)
 values('d3000000-0000-4000-8000-000000000002','paused','2026-10-14 15:00 America/New_York');
do $$ declare b uuid := 'd3000000-0000-4000-8000-000000000002'; c uuid := 'd3000000-0000-4000-8000-000000000003'; s jsonb; begin
 assert not public.tenant_is_open(b,'2026-10-14 14:59:59-04'),'D-09 B open before pause end';
 assert public.tenant_is_open(b,'2026-10-14 15:00:00-04'),'D-09 B closed at pause end';
 -- Same instant, two tenants: 12:00 in Berlin is 06:00 in New York.
 assert public.tenant_is_open(c,'2026-10-14 12:00 Europe/Berlin'),'D-09 C (Berlin 12:00) closed';
 assert not public.tenant_hours_open_at(b,'2026-10-14 12:00 Europe/Berlin'),'D-09 B (New York 06:00) open';
 s := public.get_order_acceptance_status_v1(b,'2026-10-14 12:00-04');
 assert s->>'state'='paused' and (s->>'next_opening_at')::timestamptz='2026-10-14 15:00-04'
   and s->>'timezone'='America/New_York','D-09 paused status '||s::text;
 s := public.get_order_acceptance_status_v1(b,'2026-10-14 16:00-04');
 assert s->>'state'='open' and (s->>'accepting_orders')::boolean and s->'paused_until'='null'::jsonb,'D-09 expired pause '||s::text;
 s := public.get_order_acceptance_status_v1(b,'2026-10-19 12:00-04');
 assert s->>'state'='closed' and (s->>'next_opening_at')::timestamptz='2026-10-20 11:00-04','D-09 Monday closed '||s::text;
 update public.tenant_order_acceptance set paused_until='2026-10-14 23:00-04' where tenant_id=b;
 s := public.get_order_acceptance_status_v1(b,'2026-10-14 20:00-04');
 assert s->>'state'='paused' and (s->>'next_opening_at')::timestamptz='2026-10-15 11:00-04','D-09 pause past closing '||s::text;
 delete from public.tenant_order_acceptance where tenant_id=b;
 -- Regular hours stay as before (opens inclusive, closes exclusive, overnight Friday).
 assert not public.tenant_is_open(b,'2026-10-13 10:59:59-04') and public.tenant_is_open(b,'2026-10-13 11:00-04')
   and public.tenant_is_open(b,'2026-10-13 21:59:59-04') and not public.tenant_is_open(b,'2026-10-13 22:00-04'),'D-09 boundaries';
 assert public.tenant_is_open(b,'2026-10-16 23:00-04') and public.tenant_is_open(b,'2026-10-17 01:59-04')
   and not public.tenant_is_open(b,'2026-10-17 02:00-04'),'D-09 overnight';
 assert public.get_order_acceptance_status_v1('d3000000-0000-4000-8000-0000000000ff') is null,'D-09 unknown tenant';
 raise notice 'PASS D-09 pause and hours use the tenant timezone; next opening is computed from both';
end $$;

-- D-10 "closed today" end: next service day's opening, overnight service, closed days, DST end.
do $$ declare b uuid := 'd3000000-0000-4000-8000-000000000002'; c uuid := 'd3000000-0000-4000-8000-000000000003'; begin
 assert public.tenant_closed_today_until(b,'2026-10-14 12:00-04')='2026-10-15 11:00-04','D-10 Wednesday noon';
 assert public.tenant_closed_today_until(b,'2026-10-14 09:00-04')='2026-10-15 11:00-04','D-10 before opening closes the whole day';
 assert public.tenant_closed_today_until(b,'2026-10-16 19:00-04')='2026-10-17 11:00-04','D-10 Friday night';
 assert public.tenant_closed_today_until(b,'2026-10-17 01:00-04')='2026-10-17 11:00-04','D-10 after midnight in Friday service';
 assert public.tenant_closed_today_until(b,'2026-10-17 03:00-04')='2026-10-18 11:00-04','D-10 Saturday early morning';
 assert public.tenant_closed_today_until(b,'2026-10-18 12:00-04')='2026-10-20 11:00-04','D-10 skips closed Monday';
 assert public.tenant_closed_today_until(c,'2026-10-24 12:00+02')='2026-10-25 11:00+01','D-10 DST end Berlin';
 raise notice 'PASS D-10 closed-today end follows service day, overnight hours, closed days and DST';
end $$;
