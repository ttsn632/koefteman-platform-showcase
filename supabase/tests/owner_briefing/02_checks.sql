-- Chef-Briefing (202612021001). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- B-01 Data API privileges: anon reaches nothing; authenticated only reads (writes go through the RPCs); the facts are
-- internal; the cron RPCs are the service role's only.
do $$ declare p text; t text; begin
 foreach t in array array['public.tenant_briefing_settings','public.tenant_member_preferences'] loop
  foreach p in array array['select','insert','update','delete'] loop
   assert not has_table_privilege('anon',t,p), 'anon '||p||' '||t;
  end loop;
  assert has_table_privilege('authenticated',t,'select'), 'authenticated cannot read '||t;
  foreach p in array array['insert','update','delete','truncate'] loop
   assert not has_table_privilege('authenticated',t,p), 'authenticated may '||p||' '||t;
   assert not has_table_privilege('service_role',t,p), 'service_role may '||p||' '||t;
  end loop;
 end loop;
 foreach t in array array['anon','authenticated','service_role'] loop
  assert not has_function_privilege(t,'public.owner_briefing_facts(uuid,date,timestamptz)','execute'), t||' may run the facts';
  assert not has_function_privilege(t,'public.owner_briefing_local(text,timestamptz)','execute'), t||' may run owner_briefing_local';
 end loop;
 assert not has_function_privilege('anon','public.owner_briefing_v1(uuid)','execute'), 'anon may read the briefing';
 assert has_function_privilege('authenticated','public.owner_briefing_v1(uuid)','execute'), 'authenticated may not read the briefing';
 assert has_function_privilege('authenticated','public.get_owner_briefing_settings_v1(uuid)','execute'), 'get settings';
 assert has_function_privilege('authenticated','public.set_owner_briefing_settings_v1(uuid,jsonb,text)','execute'), 'set settings';
 assert not has_function_privilege('anon','public.set_owner_briefing_settings_v1(uuid,jsonb,text)','execute'), 'anon set settings';
 foreach t in array array['anon','authenticated'] loop
  assert not has_function_privilege(t,'public.claim_owner_briefings_v1(integer,timestamptz)','execute'), t||' may claim';
  assert not has_function_privilege(t,'public.record_owner_briefing_run_v1(uuid,integer,text,boolean)','execute'), t||' may record';
 end loop;
 assert has_function_privilege('service_role','public.claim_owner_briefings_v1(integer,timestamptz)','execute'), 'service_role cannot claim';
 assert has_function_privilege('service_role','public.record_owner_briefing_run_v1(uuid,integer,text,boolean)','execute'), 'service_role cannot record';
 raise notice 'PASS B-01 privileges: tables read-only for members, facts internal, cron RPCs service role only';
end $$;

-- B-02 the briefing of A for Tuesday 24.11.2026: revenue as the Übersicht counts it (by local day, 23:30 counted, 00:30
-- of the next day not), by channel, against the same weekday a week earlier; orders left open and unpaid; HACCP gaps
-- per round and values out of limit; Belege and Briefe; Personalbögen; no Z-Bericht without HelloCash.
do $$ declare f jsonb := public.owner_briefing_facts('f3000000-0000-4000-8000-00000000000a', '2026-11-24', '2026-11-25 06:00+01'); begin
 assert f->>'day' = '2026-11-24' and (f->>'version')::int = 1 and f->>'tenantName' = 'CB Restaurant A' and f->>'timezone' = 'Europe/Berlin', 'head: '||f::text;
 assert (f#>>'{sales,revenueCents}')::int = 6500, 'revenue: '||(f->'sales')::text;
 assert (f#>>'{sales,orders}')::int = 5 and (f#>>'{sales,cancelled}')::int = 1, 'orders: '||(f->'sales')::text;
 assert f#>'{sales,channels}' = '[{"channel":"counter","orders":3,"revenueCents":2500},{"channel":"online","orders":1,"revenueCents":2500},{"channel":"kiosk","orders":1,"revenueCents":1500}]'::jsonb,
   'channels: '||(f#>'{sales,channels}')::text;
 assert f#>'{sales,lastWeek}' = '{"revenueCents":5000,"orders":1}'::jsonb, 'last week: '||(f#>'{sales,lastWeek}')::text;
 assert f->'open' = '{"orders":2,"unpaid":1,"paymentAlerts":0}'::jsonb, 'open: '||(f->'open')::text;
 assert f->'haccp' = '{"devices":2,"openDay":true,"missing":[{"round":"closing","devices":1}],"outOfLimit":1,"outOfLimitPlaces":["Hackfleisch"]}'::jsonb,
   'haccp: '||(f->'haccp')::text;
 assert f->'documents' = '{"received":2,"letters":1,"toReview":2,"sendFailed":1}'::jsonb, 'documents: '||(f->'documents')::text;
 assert f->'staff' = '{"formsOpen":1,"formsToCheck":1,"hours":null}'::jsonb, 'staff: '||(f->'staff')::text;
 assert f->'zReport' = 'null'::jsonb, 'zReport without HelloCash: '||(f->'zReport')::text;
 raise notice 'PASS B-02 the briefing counts revenue, channels, open orders, HACCP, Belege and Personalbögen of the day';
end $$;

-- B-03 aggregates only: no guest name, e-mail address or phone number, no Beleg sender, subject or file name, no
-- employee name, no initials of the kitchen tablet, no corrective action text.
do $$ declare t text := public.owner_briefing_facts('f3000000-0000-4000-8000-00000000000a', '2026-11-24')::text; w text; begin
 foreach w in array array['Gast','example.invalid','+49','lieferant','Rechnung 4711','rechnung.pdf','brief.pdf','Muster','Erika','Max','AK','umgelagert','Theke'] loop
  assert position(w in t) = 0, 'briefing contains '||w||': '||t;
 end loop;
 raise notice 'PASS B-03 the briefing holds aggregates only, no personal data';
end $$;

-- B-04 isolation and days: B's briefing counts only B; A's Monday (closed) has no HACCP gaps; a day without orders is
-- zero, not null.
do $$ declare b jsonb := public.owner_briefing_facts('f3000000-0000-4000-8000-00000000000b', '2026-11-24');
  m jsonb := public.owner_briefing_facts('f3000000-0000-4000-8000-00000000000a', '2026-11-23'); begin
 assert (b#>>'{sales,revenueCents}')::int = 99900 and (b#>>'{sales,orders}')::int = 1, 'B sales: '||(b->'sales')::text;
 assert b->'haccp' = '{"devices":1,"openDay":false,"missing":[],"outOfLimit":1,"outOfLimitPlaces":["Kühlung B"]}'::jsonb, 'B haccp: '||(b->'haccp')::text;
 assert b->'documents' = '{"received":1,"letters":0,"toReview":1,"sendFailed":0}'::jsonb, 'B documents: '||(b->'documents')::text;
 assert (b->'open')::text = '{"orders": 0, "unpaid": 0, "paymentAlerts": 0}', 'B open: '||(b->'open')::text;
 assert m#>'{haccp,openDay}' = 'false'::jsonb and m#>'{haccp,missing}' = '[]'::jsonb, 'Monday haccp: '||(m->'haccp')::text;
 assert (m#>>'{sales,revenueCents}')::int = 0 and (m#>>'{sales,orders}')::int = 0 and m#>'{sales,channels}' = '[]'::jsonb, 'Monday sales: '||(m->'sales')::text;
 raise notice 'PASS B-04 one restaurant per briefing; closed days without HACCP gaps; empty days are zero';
end $$;

-- B-05 owner_briefing_v1: owners and admins of the restaurant only (also of a suspended one); staff, kitchen, cashier,
-- another restaurant, no member and anon are refused; always yesterday, no other day can be asked for.
do $$ declare a text; v text; v_today date := (now() at time zone 'Europe/Berlin')::date; begin
 foreach a in array array['owner_a','admin_a'] loop
  v := cb.as(a, $q$select public.owner_briefing_v1('f3000000-0000-4000-8000-00000000000a')->>'day'$q$);
  assert v = (v_today - 1)::text, a||' day: '||coalesce(v,'');
 end loop;
 foreach a in array array['staff_a','kitchen_a','cashier_a','owner_b','nobody','anon'] loop
  v := cb.as(a, $q$select public.owner_briefing_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
  assert v like 'ERR:42501%', a||' reads A''s briefing: '||coalesce(v,'');
 end loop;
 v := cb.as('owner_s', $q$select public.owner_briefing_v1('f3000000-0000-4000-8000-000000000005')->>'tenantName'$q$);
 assert v = 'CB Restaurant S', 'suspended owner: '||coalesce(v,'');
 v := cb.as('owner_a', format($q$select public.owner_briefing_v1('f3000000-0000-4000-8000-00000000000a', %L)::text$q$, v_today - 7));
 assert v like 'ERR:42883%', 'a day can be asked for: '||coalesce(v,'');
 assert not exists (select 1 from pg_proc where proname = 'owner_briefing_v1' and pronargs <> 1), 'a second owner_briefing_v1';
 raise notice 'PASS B-05 the briefing is read by owners and admins of the restaurant only, always for yesterday';
end $$;

-- B-06 settings: everyone else gets the classic admin and may not change anything; owners and admins choose their own
-- start page and e-mail opt-in and the restaurant's hour (5–11); invalid input refused; changes audited; each person
-- reads only their own row; another restaurant and a suspended one are refused.
do $$ declare v text; a text; begin
 foreach a in array array['staff_a','kitchen_a','cashier_a'] loop
  v := cb.as(a, $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
  assert v::jsonb = '{"available":false,"startPage":"admin"}'::jsonb, a||' settings: '||v;
  v := cb.as(a, $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{"startPage":"chef"}')::text$q$);
  assert v like 'ERR:42501%', a||' sets settings: '||v;
 end loop;
 foreach a in array array['nobody','anon','owner_b'] loop
  v := cb.as(a, $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
  assert v like 'ERR:42501%', a||' reads A''s settings: '||coalesce(v,'');
 end loop;
 v := cb.as('owner_a', $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$);
 assert v::jsonb = '{"available":true,"startPage":"admin","briefingEmail":false,"sendHour":7,"lastRun":null}'::jsonb, 'defaults: '||v;
 v := cb.as('owner_a', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{"startPage":"chef","briefingEmail":true,"sendHour":6}')::text$q$);
 assert v::jsonb @> '{"available":true,"startPage":"chef","briefingEmail":true,"sendHour":6}'::jsonb, 'owner set: '||v;
 v := cb.as('admin_a', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{"briefingEmail":true}')::text$q$);
 assert v::jsonb @> '{"startPage":"admin","briefingEmail":true,"sendHour":6}'::jsonb, 'admin set: '||v;
 foreach a in array array['{"sendHour":4}','{"sendHour":12}','{"sendHour":"7"}','{"sendHour":6.5}','{"startPage":"kitchen"}','{"briefingEmail":"yes"}','{"email":"x@example.invalid"}','[]'] loop
  v := cb.as('owner_a', format($q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a',%L::jsonb)::text$q$, a));
  assert v = 'ERR:22023:invalid_input', a||' accepted: '||v;
 end loop;
 v := cb.as('owner_a', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{}','sql')::text$q$);
 assert v like 'ERR:22023%', 'source sql accepted: '||v;
 v := cb.as('owner_b', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{"sendHour":9}')::text$q$);
 assert v like 'ERR:42501%', 'owner_b sets A: '||v;
 v := cb.as('owner_s', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-000000000005','{"briefingEmail":true}')::text$q$);
 assert v like 'ERR:42501%', 'suspended owner sets: '||v;
 v := cb.as('owner_a', $q$select count(*)::text from public.tenant_member_preferences$q$);
 assert v = '1', 'owner_a sees '||v||' preference rows';
 v := cb.as('staff_a', $q$select count(*)::text from public.tenant_member_preferences$q$);
 assert v = '0', 'staff_a sees '||v||' preference rows';
 v := cb.as('staff_a', $q$select count(*)::text from public.tenant_briefing_settings$q$);
 assert v = '0', 'staff_a sees the hour: '||v;
 v := cb.as('owner_b', $q$select count(*)::text from public.tenant_briefing_settings$q$);
 assert v = '0', 'owner_b sees A''s hour: '||v;
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and target = 'owner_briefing') = 3,
   'audit rows';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'briefing.settings_updated' and previous = '{"send_hour":7}' and next = '{"send_hour":6}'),
   'hour audit';
 assert not exists (select 1 from public.tenant_admin_audit_events where target = 'owner_briefing' and (previous::text like '%@%' or next::text like '%@%')), 'address in audit';
 -- Unchanged values add no audit row.
 v := cb.as('owner_a', $q$select public.set_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a','{"startPage":"chef","sendHour":6}')::text$q$);
 assert (select count(*) from public.tenant_admin_audit_events where target = 'owner_briefing') = 3, 'no-op audited';
 raise notice 'PASS B-06 start page and e-mail per person, hour per restaurant; owners and admins only; audited';
end $$;

-- B-07 the morning run: before the hour nothing; from the hour A is claimed once with the people who opted in (owner and
-- admin, never a staff member with a row of their own) and yesterday's briefing; a second tick that day claims nothing;
-- a failed run is claimed again an hour later; never after noon; a suspended restaurant and one without opt-in never.
do $$ declare v jsonb; t text; begin
 -- A staff row with the opt-in (only possible directly): never a recipient. S has an owner who opted in, but is suspended.
 insert into public.tenant_member_preferences(tenant_id,user_id,briefing_email) values
  ('f3000000-0000-4000-8000-00000000000a','f3000000-0000-4000-8000-000000000203',true),
  ('f3000000-0000-4000-8000-000000000005','f3000000-0000-4000-8000-000000000251',true);
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-25 05:59+01')::text$q$)::jsonb;
 assert v = '[]'::jsonb, 'claimed before the hour: '||v::text;
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-25 06:05+01')::text$q$)::jsonb;
 assert jsonb_array_length(v) = 1 and v#>>'{0,tenantId}' = 'f3000000-0000-4000-8000-00000000000a' and v#>>'{0,runDate}' = '2026-11-25', 'claim: '||v::text;
 assert v#>'{0,recipients}' = '[{"userId":"f3000000-0000-4000-8000-000000000201","email":"owner-a@example.invalid"},{"userId":"f3000000-0000-4000-8000-000000000202","email":"admin-a@example.invalid"}]'::jsonb,
   'recipients: '||(v#>'{0,recipients}')::text;
 assert v#>>'{0,facts,day}' = '2026-11-24' and (v#>>'{0,facts,sales,revenueCents}')::int = 6500, 'facts: '||(v#>'{0,facts}')::text;
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-25 06:10+01')::text$q$)::jsonb;
 assert v = '[]'::jsonb, 'claimed twice: '||v::text;
 -- The mail service was not reachable: the day is given back, an hour later it is claimed again.
 perform cb.as('service_role', $q$select public.record_owner_briefing_run_v1('f3000000-0000-4000-8000-00000000000a', 0, 'resend_unreachable', true)::text$q$);
 v := cb.as('owner_a', $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert v->'lastRun' @> ('{"runDate":null,"errorCode":"resend_unreachable","retrying":'
   ||(extract(hour from now() at time zone 'Europe/Berlin') < 11)::text||'}')::jsonb, 'retry announced before 11, not after: '||v::text;
 update public.tenant_briefing_settings set checked_at = '2026-11-25 06:10+01' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 v := cb.as('owner_a', $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert v->'lastRun' @> '{"retrying":false}'::jsonb, 'retry of a past day announced: '||v::text;
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-25 06:40+01')::text$q$)::jsonb;
 assert v = '[]'::jsonb, 'claimed within the hour after a failure: '||v::text;
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-25 07:15+01')::text$q$)::jsonb;
 assert jsonb_array_length(v) = 1, 'not claimed again after the hour: '||v::text;
 perform cb.as('service_role', $q$select public.record_owner_briefing_run_v1('f3000000-0000-4000-8000-00000000000a', 2)::text$q$);
 v := cb.as('owner_a', $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert v->'lastRun' @> '{"runDate":"2026-11-25","sent":2,"errorCode":null}'::jsonb, 'last run: '||v::text;
 -- Next day: not after noon, but in the morning.
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-26 12:05+01')::text$q$)::jsonb;
 assert v = '[]'::jsonb, 'claimed after noon: '||v::text;
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-26 11:55+01')::text$q$)::jsonb;
 assert jsonb_array_length(v) = 1 and v#>>'{0,facts,day}' = '2026-11-25', 'next morning: '||v::text;
 -- A refused sender is not given back: the day is kept, no retry is announced.
 perform cb.as('service_role', $q$select public.record_owner_briefing_run_v1('f3000000-0000-4000-8000-00000000000a', 0, 'resend_403', false)::text$q$);
 v := cb.as('owner_a', $q$select public.get_owner_briefing_settings_v1('f3000000-0000-4000-8000-00000000000a')::text$q$)::jsonb;
 assert v->'lastRun' @> '{"runDate":"2026-11-26","errorCode":"resend_403","retrying":false}'::jsonb, 'refused run: '||v::text;
 update public.tenant_briefing_settings set checked_at = '2026-11-26 11:56+01' where tenant_id = 'f3000000-0000-4000-8000-00000000000a';
 t := cb.as('service_role', $q$select public.record_owner_briefing_run_v1('f3000000-0000-4000-8000-00000000000a', 0, 'Bad Code')::text$q$);
 assert t = 'ERR:22023:invalid_input', 'invalid code accepted: '||coalesce(t,'');
 raise notice 'PASS B-07 one morning run per restaurant and day, to the owners and admins who opted in, retried after an hour, never after noon';
end $$;

-- B-08 removing a member removes their preferences; the next run goes only to who is left.
do $$ declare v jsonb; begin
 delete from public.tenant_users where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and user_id = 'f3000000-0000-4000-8000-000000000202';
 assert not exists (select 1 from public.tenant_member_preferences where user_id = 'f3000000-0000-4000-8000-000000000202'), 'preferences kept';
 v := cb.as('service_role', $q$select public.claim_owner_briefings_v1(10, '2026-11-27 08:00+01')::text$q$)::jsonb;
 assert jsonb_array_length(v#>'{0,recipients}') = 1 and v#>>'{0,recipients,0,email}' = 'owner-a@example.invalid', 'recipients: '||v::text;
 raise notice 'PASS B-08 a removed member gets no briefing';
end $$;
