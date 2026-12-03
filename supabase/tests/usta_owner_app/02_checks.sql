-- Usta als App (202612021317). Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- U-01 Data API privileges: clients only read events (RLS decides which); push subscriptions are the service role's
-- only; the service RPCs are closed to clients; the person's RPCs closed to anon.
do $$ declare p text; f text; begin
 foreach p in array array['select','insert','update','delete'] loop
  assert not has_table_privilege('anon','public.usta_owner_events',p), 'anon '||p||' events';
  assert not has_table_privilege('anon','public.usta_push_subscriptions',p), 'anon '||p||' subscriptions';
  assert not has_table_privilege('authenticated','public.usta_push_subscriptions',p), 'authenticated '||p||' subscriptions';
  assert has_table_privilege('service_role','public.usta_owner_events',p), 'service_role lacks '||p||' events';
  assert has_table_privilege('service_role','public.usta_push_subscriptions',p), 'service_role lacks '||p||' subscriptions';
  assert not has_table_privilege('anon','public.usta_owner_push_state',p), 'anon '||p||' push state';
  assert not has_table_privilege('authenticated','public.usta_owner_push_state',p), 'authenticated '||p||' push state';
  assert has_table_privilege('service_role','public.usta_owner_push_state',p), 'service_role lacks '||p||' push state';
 end loop;
 assert has_table_privilege('authenticated','public.usta_owner_events','select'), 'authenticated cannot read events';
 foreach p in array array['insert','update','delete'] loop
  assert not has_table_privilege('authenticated','public.usta_owner_events',p), 'authenticated may '||p||' events';
 end loop;
 foreach f in array array['public.usta_owner_signals_v1(uuid)','public.sync_usta_owner_events_v1(uuid,jsonb,text[],text[],boolean)',
   'public.usta_owner_push_tenants_v1(integer)','public.usta_push_targets_v1(uuid)','public.record_usta_push_v1(uuid,uuid[],uuid[],uuid[])','public.purge_usta_owner_app_v1()'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may run '||f;
  assert not has_function_privilege('authenticated',f,'execute'), 'authenticated may run '||f;
  assert has_function_privilege('service_role',f,'execute'), 'service_role may not run '||f;
 end loop;
 foreach f in array array['public.set_usta_event_status_v1(uuid,uuid,boolean,text)','public.register_usta_push_v1(uuid,text,text,text,text,text)',
   'public.usta_push_devices_v1(uuid)','public.revoke_usta_push_v1(uuid,uuid)'] loop
  assert not has_function_privilege('anon',f,'execute'), 'anon may run '||f;
  assert has_function_privilege('authenticated',f,'execute'), 'authenticated may not run '||f;
 end loop;
 raise notice 'PASS U-01 privileges: events read-only, subscriptions and service RPCs closed to clients';
end $$;

-- U-02 signals: the business's own orders only; not accepted means new, cash or paid, older than the operator threshold
-- (20 min); an unpaid online order and an accepted one are not in it; nothing for an inactive business; no customer name.
do $$ declare s jsonb; begin
 s := public.usta_owner_signals_v1('f3000000-0000-4000-8000-00000000000a');
 assert jsonb_array_length(s->'ordersUnaccepted') = 1, 'unaccepted: '||(s->'ordersUnaccepted')::text;
 assert s->'ordersUnaccepted'->0->>'id' = 'f3000000-0000-4000-8000-000000000401', 'wrong order';
 assert (s->'thresholds'->>'ordersUnacknowledgedMinutes')::int = 20, 'threshold';
 assert s->>'timezone' = 'Europe/Berlin', 'timezone';
 assert s::text not like '%Fiktiv%', 'customer name in signals';
 assert jsonb_typeof(s->'haccp'->'devices') = 'array' and jsonb_typeof(s->'revenue') = 'array' and jsonb_array_length(s->'revenue') = 4, 'shape';
 assert public.usta_owner_signals_v1('f3000000-0000-4000-8000-000000000005') is null, 'inactive business has signals';
 s := public.usta_owner_signals_v1('f3000000-0000-4000-8000-00000000000b');
 assert s->'ordersUnaccepted'->0->>'id' = 'f3000000-0000-4000-8000-000000000411' and jsonb_array_length(s->'ordersUnaccepted') = 1, 'B sees other orders';
 raise notice 'PASS U-02 signals: own business only, operator threshold, no customer data, none when inactive';
end $$;

-- U-02b revenue: the four days (today, yesterday, a week before each) in one shape; an order of the same weekday a
-- week ago counts on its day, a cancelled one only as cancelled, an older one and another business's not at all.
do $$ declare s jsonb; d date := (now() at time zone 'Europe/Berlin')::date; r jsonb; begin
 insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, subtotal_cents, total_cents, created_at) values
  ('f3000000-0000-4000-8000-000000000421', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'picked_up', 'cash', 'paid', 3300, 3300, ((d - 7)::timestamp + interval '12 hours') at time zone 'Europe/Berlin'),
  ('f3000000-0000-4000-8000-000000000422', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'cancelled', 'cash', 'pending', 900, 900, ((d - 7)::timestamp + interval '13 hours') at time zone 'Europe/Berlin'),
  ('f3000000-0000-4000-8000-000000000423', 'f3000000-0000-4000-8000-00000000000a', 'Gast Fiktiv', 'pickup', 'picked_up', 'cash', 'paid', 7700, 7700, ((d - 9)::timestamp + interval '23 hours 30 minutes') at time zone 'Europe/Berlin');
 s := public.usta_owner_signals_v1('f3000000-0000-4000-8000-00000000000a');
 assert (select array_agg(x->>'date' order by x->>'date') from jsonb_array_elements(s->'revenue') x) = array[(d-8)::text, (d-7)::text, (d-1)::text, d::text], 'days: '||(s->'revenue')::text;
 r := (select x from jsonb_array_elements(s->'revenue') x where x->>'date' = (d-7)::text);
 assert (r->>'cents')::int = 3300 and (r->>'orders')::int = 1 and (r->>'cancelled')::int = 1, 'week before: '||r::text;
 r := (select x from jsonb_array_elements(s->'revenue') x where x->>'date' = (d-8)::text);
 assert (r->>'cents')::int = 0 and (r->>'orders')::int = 0 and (r->>'cancelled')::int = 0, 'older order counted: '||r::text;
 assert (select sum((x->>'cents')::int) from jsonb_array_elements(s->'revenue') x where x->>'date' in ((d-1)::text, d::text)) = 4150, 'today and yesterday: '||(s->'revenue')::text;
 delete from public.orders where id in ('f3000000-0000-4000-8000-000000000421','f3000000-0000-4000-8000-000000000422','f3000000-0000-4000-8000-000000000423');
 raise notice 'PASS U-02b revenue: four days, counted like the overview, older orders and other businesses left out';
end $$;

-- U-03 sync: new events open (a refresh of the app claims nothing and marks nothing as delivered), updated in place, a vanished one of a resolving
-- kind is resolved, sticky kinds stay, a key must start with its kind.
do $$ declare r jsonb; v text; begin
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('key','order_unaccepted:f3000000-0000-4000-8000-000000000401','kind','order_unaccepted','severity','critical',
     'title','Bestellung Nr. 1 wartet auf Annahme','reason','Seit 45 Min. nicht angenommen.','view','orders','orderId','f3000000-0000-4000-8000-000000000401','occurredAt',now()),
   jsonb_build_object('key','day_summary:2026-12-01','kind','day_summary','severity','info','title','Tagesabschluss','reason','Umsatz 0,00 €.','view','overview'),
   jsonb_build_object('key','register_problem:failed','kind','register_problem','severity','warning','title','Kasse','reason','2 Belege.','view','integrations','count',2)),
   array['order_unaccepted','register_problem'], '{}', false);
 assert (r->'claimed') = '[]'::jsonb, 'a refresh claimed for push';
 assert (select count(*) from public.usta_owner_events where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and status = 'open' and pushed_at is null) = 3, 'a refresh marked events as delivered';
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('key','register_problem:failed','kind','register_problem','severity','warning','title','Kasse','reason','2 Belege.','view','integrations','count',2)),
   array['register_problem'], '{}', false);
 assert (select pushed_at is null from public.usta_owner_events where event_key = 'register_problem:failed'), 'second refresh marked as delivered';
 assert (select order_id from public.usta_owner_events where event_key = 'order_unaccepted:f3000000-0000-4000-8000-000000000401') = 'f3000000-0000-4000-8000-000000000401', 'order link';
 -- The order was accepted, the receipts went through: both resolve; the day summary stays.
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]'::jsonb, array['order_unaccepted','register_problem','day_summary'], '{}', false);
 assert (r->>'resolved')::int = 2, 'resolved '||(r->>'resolved');
 assert (select status from public.usta_owner_events where event_key = 'day_summary:2026-12-01') = 'open', 'day summary resolved';
 -- An order event pointing to another business's order keeps no link.
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('key','order_unpaid:x1','kind','order_unpaid','severity','warning','title','T','reason','R','view','orders','orderId','f3000000-0000-4000-8000-000000000411')),
   '{}', '{}', false);
 assert (select order_id from public.usta_owner_events where event_key = 'order_unpaid:x1') is null, 'foreign order linked';
 begin
   perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
     jsonb_build_object('key','day_summary:x','kind','order_unpaid','severity','warning','title','T','reason','R','view','orders')), '{}', '{}', false);
   assert false, 'key of another kind accepted';
 exception when sqlstate '22023' then null; end;
 begin
   perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
     jsonb_build_object('key','order_unpaid:y','kind','order_unpaid','severity','loud','title','T','reason','R','view','orders')), '{}', '{}', false);
   assert false, 'unknown severity accepted';
 exception when check_violation then null; end;
 raise notice 'PASS U-03 sync: open, update, resolve, sticky kinds stay, keys checked, foreign orders unlinked';
end $$;

-- U-04 push claim and reopen: the cron claims each open event once; a resolved event that is back opens again and is
-- pushed again; a done one opens again only when its count grew, or when it was over and is back.
do $$ declare r jsonb; ev jsonb; begin
 ev := jsonb_build_array(jsonb_build_object('key','register_problem:unclear','kind','register_problem','severity','warning','title','Kasse','reason','1 Beleg unklar.','view','integrations','count',1));
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['register_problem'], '{}', true);
 -- The cron also claims the open events the app's refresh left unpushed (the day summary, the unpaid order of U-03).
 assert (select array_agg(x->>'kind' order by x->>'kind') from jsonb_array_elements(r->'claimed') x) = array['day_summary','order_unpaid','register_problem'], 'not claimed: '||(r->'claimed')::text;
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['register_problem'], '{}', true);
 assert jsonb_array_length(r->'claimed') = 0, 'claimed twice';
 -- Done by the owner; same count: stays done. Count grows: open and pushed again.
 update public.usta_owner_events set status = 'done', done_at = now() where event_key = 'register_problem:unclear';
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['register_problem'], '{}', true);
 assert (select status from public.usta_owner_events where event_key = 'register_problem:unclear') = 'done', 'done reopened without growth';
 ev := jsonb_set(ev, '{0,count}', '3');
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['register_problem'], '{}', true);
 assert (select status from public.usta_owner_events where event_key = 'register_problem:unclear') = 'open', 'done not reopened on growth';
 assert jsonb_array_length(r->'claimed') = 1, 'grown event not pushed again';
 -- Resolved, then back: open and pushed again.
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]', array['register_problem'], '{}', true);
 assert (select status from public.usta_owner_events where event_key = 'register_problem:unclear') = 'resolved', 'not resolved';
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['register_problem'], '{}', true);
 assert (select status from public.usta_owner_events where event_key = 'register_problem:unclear') = 'open' and jsonb_array_length(r->'claimed') = 1, 'resolved not reopened';
 -- An outage under a fixed key, first seen days ago: done by the owner during it, resolved when it is over (done or
 -- not), back days later: open again with its new time, not marked by a refresh, pushed by the cron.
 ev := jsonb_build_array(jsonb_build_object('key','sumup_problem:connection','kind','sumup_problem','severity','critical','title','SumUp','reason','Getrennt.','view','integrations','occurredAt',now() - interval '3 days'));
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['sumup_problem'], '{}', true);
 update public.usta_owner_events set created_at = now() - interval '3 days', status = 'done', done_at = now() - interval '3 days' where event_key = 'sumup_problem:connection';
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]', array['sumup_problem'], '{}', true);
 assert (select status from public.usta_owner_events where event_key = 'sumup_problem:connection') = 'resolved', 'done outage not resolved when over';
 ev := jsonb_set(ev, '{0,occurredAt}', to_jsonb(now()));
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['sumup_problem'], '{}', false);
 assert (select status = 'open' and pushed_at is null and occurred_at = now() from public.usta_owner_events where event_key = 'sumup_problem:connection'), 'outage back: not open, marked delivered or old time';
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', ev, array['sumup_problem'], '{}', true);
 assert (select count(*) from jsonb_array_elements(r->'claimed') x where x->>'kind' = 'sumup_problem') = 1, 'outage back not pushed: '||(r->'claimed')::text;
 -- An event first seen long ago and never reopened is not pushed late.
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('key','payment_alert:old','kind','payment_alert','severity','warning','title','T','reason','R','view','orders','occurredAt',now() - interval '2 days')), '{}', '{}', false);
 update public.usta_owner_events set created_at = now() - interval '2 days' where event_key = 'payment_alert:old';
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]', '{}', '{}', true);
 assert not exists (select 1 from jsonb_array_elements(r->'claimed') x where x->>'kind' = 'payment_alert'), 'old event pushed: '||(r->'claimed')::text;
 delete from public.usta_owner_events where event_key = 'payment_alert:old';
 -- A missed HACCP round resolves only by its key (entered afterwards), never by absence.
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', jsonb_build_array(
   jsonb_build_object('key','haccp_missing:2026-12-01:opening','kind','haccp_missing','severity','warning','title','T','reason','R','view','haccp')), '{}', '{}', false);
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]', array['haccp_missing'], '{}', false);
 assert (select status from public.usta_owner_events where event_key = 'haccp_missing:2026-12-01:opening') = 'open', 'haccp missing resolved by absence';
 perform public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-00000000000a', '[]', '{}', array['haccp_missing:2026-12-01:opening'], false);
 assert (select status from public.usta_owner_events where event_key = 'haccp_missing:2026-12-01:opening') = 'resolved', 'haccp key not resolved';
 -- An inactive business gets nothing.
 r := public.sync_usta_owner_events_v1('f3000000-0000-4000-8000-000000000005', ev, array['register_problem'], '{}', true);
 assert (select count(*) from public.usta_owner_events where tenant_id = 'f3000000-0000-4000-8000-000000000005') = 0, 'inactive business got events';
 raise notice 'PASS U-04 push claim once, reopen on return or growth, HACCP rounds by key, nothing for an inactive business';
end $$;

-- U-05 RLS: owner and admin of A read A's events; staff, kitchen, cashier, nobody and B's owner see none of A's.
do $$ declare a text; v text; n text; begin
 n := (select count(*)::text from public.usta_owner_events where tenant_id = 'f3000000-0000-4000-8000-00000000000a');
 foreach a in array array['owner_a','admin_a'] loop
  v := ua.as(a, $q$select count(*)::text from public.usta_owner_events$q$);
  assert v = n, a||' sees '||v||' of '||n;
 end loop;
 foreach a in array array['staff_a','kitchen_a','cashier_a','nobody','owner_b'] loop
  v := ua.as(a, $q$select count(*)::text from public.usta_owner_events$q$);
  assert v = '0', a||' sees '||v;
 end loop;
 v := ua.as('anon', $q$select count(*)::text from public.usta_owner_events$q$);
 assert v like 'ERR:42501%', 'anon reads events: '||v;
 v := ua.as('owner_a', $q$update public.usta_owner_events set status = 'done'$q$);
 assert v like 'ERR:42501%', 'owner writes the table directly: '||coalesce(v,'null');
 raise notice 'PASS U-05 RLS: events of a business for its owners and admins only';
end $$;

-- U-06 "erledigt": owner/admin of A, audited; staff, B's owner and another business's event refused; reopen works.
do $$ declare v text; e uuid; begin
 select id into e from public.usta_owner_events where event_key = 'day_summary:2026-12-01';
 v := ua.as('admin_a', format($q$select public.set_usta_event_status_v1(%L,%L,true,'admin_ui')$q$, 'f3000000-0000-4000-8000-00000000000a', e));
 assert v = 'done', 'admin done: '||v;
 assert (select done_by from public.usta_owner_events where id = e) = ua.uid('admin_a'), 'done_by';
 assert exists (select 1 from public.tenant_admin_audit_events where action = 'usta_event.done' and target = e::text and actor_user_id = ua.uid('admin_a')), 'not audited';
 v := ua.as('owner_a', format($q$select public.set_usta_event_status_v1(%L,%L,false,'admin_ui')$q$, 'f3000000-0000-4000-8000-00000000000a', e));
 assert v = 'open', 'owner reopen: '||v;
 v := ua.as('staff_a', format($q$select public.set_usta_event_status_v1(%L,%L,true,'admin_ui')$q$, 'f3000000-0000-4000-8000-00000000000a', e));
 assert v like 'ERR:42501%', 'staff: '||v;
 v := ua.as('owner_b', format($q$select public.set_usta_event_status_v1(%L,%L,true,'admin_ui')$q$, 'f3000000-0000-4000-8000-00000000000a', e));
 assert v like 'ERR:42501%', 'owner of B: '||v;
 v := ua.as('owner_b', format($q$select public.set_usta_event_status_v1(%L,%L,true,'admin_ui')$q$, 'f3000000-0000-4000-8000-00000000000b', e));
 assert v like 'ERR:P0002%', 'event of A through B: '||v;
 v := ua.as('owner_s', format($q$select public.set_usta_event_status_v1(%L,%L,true,'admin_ui')$q$, 'f3000000-0000-4000-8000-000000000005', e));
 assert v like 'ERR:42501%', 'suspended business: '||v;
 raise notice 'PASS U-06 erledigt: owner/admin only, own business, audited, reopen';
end $$;

-- U-07 push phones: owner/admin register their own (endpoint of a known push service, keys of the right shape); staff
-- and other businesses cannot; the list shows the person's own phones without endpoint or keys; revoke only own.
do $$ declare v text; id1 text; id2 text; begin
 v := ua.as('staff_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,'iPhone · Safari','admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(1), ua.p256dh(1), ua.auth(1)));
 assert v like 'ERR:42501%', 'staff registered: '||v;
 id1 := ua.as('owner_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,'iPhone · Safari','admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(1), ua.p256dh(1), ua.auth(1)));
 assert id1 ~ '^[0-9a-f-]{36}$', 'owner register: '||id1;
 id2 := ua.as('admin_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(2), ua.p256dh(2), ua.auth(2)));
 assert id2 ~ '^[0-9a-f-]{36}$', 'admin register: '||id2;
 v := ua.as('owner_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', 'https://evil.example/x', ua.p256dh(3), ua.auth(3)));
 assert v = 'ERR:22023:invalid_subscription', 'foreign endpoint: '||v;
 v := ua.as('owner_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(3), 'kurz', ua.auth(3)));
 assert v = 'ERR:22023:invalid_subscription', 'bad key: '||v;
 v := ua.as('owner_b', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(4), ua.p256dh(4), ua.auth(4)));
 assert v like 'ERR:42501%', 'B registered for A: '||v;
 v := ua.as('owner_a', format($q$select public.usta_push_devices_v1(%L)::text$q$, 'f3000000-0000-4000-8000-00000000000a'));
 assert jsonb_array_length(v::jsonb) = 1 and v::jsonb->0->>'id' = id1 and v::jsonb->0->>'deviceLabel' = 'iPhone · Safari', 'owner list: '||v;
 assert v not like '%web.push.apple.com%' and v not like '%'||ua.auth(1)||'%', 'list shows endpoint or keys';
 v := ua.as('staff_a', format($q$select public.usta_push_devices_v1(%L)::text$q$, 'f3000000-0000-4000-8000-00000000000a'));
 assert v like 'ERR:42501%', 'staff list: '||v;
 v := ua.as('owner_a', format($q$select public.revoke_usta_push_v1(%L,%L)::text$q$, 'f3000000-0000-4000-8000-00000000000a', id2));
 assert v = 'false', 'owner revoked the admin''s phone: '||v;
 v := ua.as('admin_a', format($q$select public.revoke_usta_push_v1(%L,%L)::text$q$, 'f3000000-0000-4000-8000-00000000000a', id2));
 assert v = 'true', 'admin revoke: '||v;
 assert not exists (select 1 from public.usta_push_subscriptions where id = id2::uuid), 'still there';
 -- The same browser for another person of the business: it moves to them (one browser, one person).
 v := ua.as('admin2_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(1), ua.p256dh(1), ua.auth(1)));
 assert v = id1 and (select user_id from public.usta_push_subscriptions where id = id1::uuid) = ua.uid('admin2_a'), 'browser not taken over: '||v;
 v := ua.as('owner_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
   'f3000000-0000-4000-8000-00000000000a', ua.endpoint(1), ua.p256dh(1), ua.auth(1)));
 assert v = id1, 'owner back: '||v;
 raise notice 'PASS U-07 push phones: own only, known push services, checked keys, no endpoint in the list, revocable';
end $$;

-- U-08 at most 10 phones per person; the targets are current owners and admins; leaving the business or losing the
-- role deletes the person's phones at once.
do $$ declare i int; v text; begin
 for i in 10..21 loop
  v := ua.as('admin_a', format($q$select public.register_usta_push_v1(%L,%L,%L,%L,null,'admin_ui')::text$q$,
    'f3000000-0000-4000-8000-00000000000a', ua.endpoint(i), ua.p256dh(i), ua.auth(i)));
  assert v ~ '^[0-9a-f-]{36}$', 'register '||i||': '||v;
 end loop;
 assert (select count(*) from public.usta_push_subscriptions where user_id = ua.uid('admin_a')) = 10, 'more than 10 phones';
 assert exists (select 1 from public.usta_push_subscriptions where endpoint = ua.endpoint(21)) and not exists (select 1 from public.usta_push_subscriptions where endpoint = ua.endpoint(10)), 'not the oldest dropped';
 assert jsonb_array_length(public.usta_push_targets_v1('f3000000-0000-4000-8000-00000000000a')) = 11, 'targets';
 assert 'f3000000-0000-4000-8000-00000000000a' = any (public.usta_owner_push_tenants_v1(1000)), 'A not a push tenant';
 update public.tenant_users set role = 'staff' where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and user_id = ua.uid('admin_a');
 assert not exists (select 1 from public.usta_push_subscriptions where user_id = ua.uid('admin_a')), 'demoted admin keeps phones';
 delete from public.tenant_users where tenant_id = 'f3000000-0000-4000-8000-00000000000a' and user_id = ua.uid('owner_a');
 assert not exists (select 1 from public.usta_push_subscriptions where user_id = ua.uid('owner_a')), 'leaving owner keeps phones';
 assert jsonb_array_length(public.usta_push_targets_v1('f3000000-0000-4000-8000-00000000000a')) = 0, 'targets after leaving';
 assert not ('f3000000-0000-4000-8000-00000000000a' = any (public.usta_owner_push_tenants_v1(1000))), 'A still a push tenant';
 insert into public.tenant_users(tenant_id,user_id,role) values ('f3000000-0000-4000-8000-00000000000a', ua.uid('owner_a'), 'owner');
 raise notice 'PASS U-08 at most 10 phones; only current owners and admins; phones go with the role';
end $$;

-- U-09 push outcomes and the purge: delivered resets failures, gone deletes, failures count; the purge removes events
-- after 30 days and phones refused 10 times or unused for 120 days.
do $$ declare a uuid; b uuid; c uuid; r jsonb; begin
 insert into public.usta_push_subscriptions(tenant_id,user_id,endpoint,p256dh,auth_secret) values
  ('f3000000-0000-4000-8000-00000000000a', ua.uid('owner_a'), ua.endpoint(31), ua.p256dh(31), ua.auth(31)) returning id into a;
 insert into public.usta_push_subscriptions(tenant_id,user_id,endpoint,p256dh,auth_secret,failure_count) values
  ('f3000000-0000-4000-8000-00000000000a', ua.uid('owner_a'), ua.endpoint(32), ua.p256dh(32), ua.auth(32), 9) returning id into b;
 insert into public.usta_push_subscriptions(tenant_id,user_id,endpoint,p256dh,auth_secret,created_at) values
  ('f3000000-0000-4000-8000-00000000000a', ua.uid('owner_a'), ua.endpoint(33), ua.p256dh(33), ua.auth(33), now() - interval '200 days') returning id into c;
 perform public.record_usta_push_v1('f3000000-0000-4000-8000-00000000000a', array[a], '{}', array[b]);
 assert (select last_success_at is not null from public.usta_push_subscriptions where id = a), 'success not recorded';
 assert (select failure_count from public.usta_push_subscriptions where id = b) = 10, 'failure not counted';
 perform public.record_usta_push_v1('f3000000-0000-4000-8000-00000000000b', '{}', array[a], '{}');
 assert exists (select 1 from public.usta_push_subscriptions where id = a), 'another business deleted a phone';
 update public.usta_owner_events set occurred_at = now() - interval '31 days' where event_key = 'day_summary:2026-12-01';
 r := public.purge_usta_owner_app_v1();
 assert (r->>'events')::int = 1 and (r->>'subscriptions')::int = 2, 'purge: '||r::text;
 assert exists (select 1 from public.usta_push_subscriptions where id = a) and not exists (select 1 from public.usta_push_subscriptions where id in (b, c)), 'wrong phones purged';
 perform public.record_usta_push_v1('f3000000-0000-4000-8000-00000000000a', '{}', array[a], '{}');
 assert not exists (select 1 from public.usta_push_subscriptions where id = a), 'gone phone kept';
 raise notice 'PASS U-09 push outcomes recorded per business; purge after 30 days / 10 refusals / 120 days';
end $$;

-- U-10 the cron's businesses rotate: with more than 50 push businesses each run takes at most 50, the least recently
-- taken first, so consecutive runs reach every business; a business without a phone or inactive is never taken.
do $$ declare i int; n int; r1 uuid[]; r2 uuid[]; r3 uuid[]; v_all uuid[]; v_user uuid := 'f3000000-0000-4000-8000-000000000260'; begin
 insert into auth.users(id,email,created_at) values (v_user,'owner-many@example.invalid',now());
 for i in 1..55 loop
  insert into public.tenants(id,name,slug,is_active) values
   (('f3100000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'UA Rotation '||i, 'ua-rot-'||i, true);
  insert into public.tenant_users(tenant_id,user_id,role) values (('f3100000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, v_user, 'owner');
  insert into public.usta_push_subscriptions(tenant_id,user_id,endpoint,p256dh,auth_secret) values
   (('f3100000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, v_user, ua.endpoint(100), ua.p256dh(100), ua.auth(100));
 end loop;
 update public.tenants set is_active = false where id = 'f3100000-0000-4000-8000-000000000055';
 select array_agg(distinct s.tenant_id) into v_all from public.usta_push_subscriptions s
   join public.tenants t on t.id = s.tenant_id and t.is_active
   join public.tenant_users tu on tu.tenant_id = s.tenant_id and tu.user_id = s.user_id and tu.role in ('owner','admin');
 n := cardinality(v_all);
 assert n between 54 and 99, 'push businesses: '||n;
 r1 := public.usta_owner_push_tenants_v1(50);
 r2 := public.usta_owner_push_tenants_v1(50);
 r3 := public.usta_owner_push_tenants_v1(50);
 assert cardinality(r1) = 50 and cardinality(r2) = 50 and cardinality(r3) = 50, 'not 50 per run';
 assert (select count(distinct x) from unnest(r1 || r2) x) = n, 'two runs do not reach every business';
 assert (select bool_and(x = any (r1 || r2)) from unnest(v_all) x), 'a business never taken';
 assert r3 @> (select array_agg(x) from unnest(r1) x where not x = any (r2)), 'run 3 not the least recently taken';
 assert not ('f3100000-0000-4000-8000-000000000055' = any (r1 || r2 || r3)), 'inactive business taken';
 assert (select count(*) from public.usta_owner_push_state where tenant_id = any (v_all)) = n, 'not every business stamped';
 assert cardinality(public.usta_owner_push_tenants_v1(0)) = 0, 'limit 0';
 raise notice 'PASS U-10 the cron takes at most 50 businesses per run, least recently taken first, and reaches every one';
end $$;
