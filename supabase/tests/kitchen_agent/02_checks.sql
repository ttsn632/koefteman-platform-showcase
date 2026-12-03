-- Kitchen agent (Usta, Bestellungen): sequential checks of the switch, the release per role, the read model and
-- "Bestellung annehmen" with the channel ai.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Off by default: no restaurant is switched on, nobody is released, no read, no ai accept.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  o_new uuid := 'a9e00000-0000-4000-8005-000000000001';
  v text;
begin
  assert (select count(*) = 0 from public.tenant_kitchen_agent_settings), 'the migration switches no restaurant on';
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": false, "released": false, "role": "kitchen"}'::jsonb, 'access while off: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'no read while off: '||v;
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_new));
  assert v like 'ERR:42501:%', 'no ai accept while off: '||v;
  assert (select status = 'new' from public.orders where id = o_new), 'order unchanged';
  raise notice 'PASS KA-01 off by default: no restaurant switched on, no read, no ai accept';
end $$;

-- Data API: the settings and the internal helpers are closed; anon gets nothing.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9e00000-0000-4000-8001-000000000001';
  o_new uuid := 'a9e00000-0000-4000-8005-000000000001';
  v text;
begin
  v := ka.member(owner, $q$ select count(*)::text from public.tenant_kitchen_agent_settings $q$);
  assert v like 'ERR:42501:%', 'owner cannot read the settings table: '||v;
  v := ka.member(owner, format($q$ select public.set_kitchen_agent_v1(%L, true, '{kitchen}', 'owner')::text $q$, t));
  assert v like 'ERR:42501:%', 'owner cannot switch it on: '||v;
  v := ka.member(owner, format($q$ select public.kitchen_agent_role(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'internal gate not callable: '||v;
  v := ka.member(owner, format($q$ select public.kitchen_agent_order_json(o, 'owner')::text from public.orders o where id = %L $q$, o_new));
  assert v like 'ERR:42501:%', 'internal order json not callable: '||v;
  v := ka.run('anon', null, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: access: '||v;
  v := ka.run('anon', null, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: read: '||v;
  v := ka.run('anon', null, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_new));
  assert v like 'ERR:42501:%', 'anon: accept: '||v;
  raise notice 'PASS KA-02 settings table and helpers closed to tenants; anon reaches nothing';
end $$;

-- The operator switches A on for the kitchen (service role), audited; only the kitchen of A is released.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9e00000-0000-4000-8000-00000000000b';
  owner uuid := 'a9e00000-0000-4000-8001-000000000001';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  staff uuid := 'a9e00000-0000-4000-8001-000000000003';
  kitchen_b uuid := 'a9e00000-0000-4000-8001-000000000005';
  v text;
begin
  v := ka.run('service_role', null, format($q$ select public.set_kitchen_agent_v1(%L, true, '{kitchen}', 'Inhaber per SQL')::text $q$, t));
  assert v not like 'ERR:%', 'service role switches on: '||v;
  assert (select count(*) = 1 from public.platform_audit_events where action = 'kitchen_agent.set' and actor = 'Inhaber per SQL'
    and next->>'enabled' = 'true' and previous is null), 'audited';
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": true, "released": true, "role": "kitchen"}'::jsonb, 'kitchen released: '||v;
  v := ka.member(staff, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": true, "released": false, "role": "staff"}'::jsonb, 'staff not released: '||v;
  v := ka.member(owner, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": true, "released": false, "role": "owner"}'::jsonb, 'owner not released: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, tb));
  assert v::jsonb = '{"enabled": false, "released": false, "role": "kitchen"}'::jsonb, 'B stays off: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": true, "released": false, "role": null}'::jsonb, 'a non-member of A is not released: '||v;
  v := ka.member(staff, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%role%', 'staff (not released) cannot read: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'a member of B cannot read A: '||v;
  raise notice 'PASS KA-03 the operator switches one restaurant on (audited); only its kitchen is released';
end $$;

-- Read model: operational columns only, never name, phone, e-mail, address, notes or error texts.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  o_picked uuid := 'a9e00000-0000-4000-8005-000000000002';
  n bigint := (select order_number from public.orders where id = 'a9e00000-0000-4000-8005-000000000002');
  v text; o jsonb; keys text[];
begin
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v not like 'ERR:%', 'kitchen reads current orders: '||v;
  assert jsonb_array_length(v::jsonb->'orders') = 5, 'all five orders of A, none of B or C: '||v;
  assert v::jsonb->>'role' = 'kitchen' and v::jsonb->>'receiptsEnabled' = 'false', 'role and receipts switch';
  assert v !~* '(erika|mustermann|example\.invalid|\+49|1111111|klingeln|nüsse|teststraße|berlin|10115|hinterhof|receipt\.example|deckel|rückfrage|yilmaz|herrn)',
    'no personal data, notes, typed free-line names or error texts in the read model';
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L, array[%s]::bigint[])::text $q$, t, n));
  assert jsonb_array_length(v::jsonb->'orders') = 1, 'by number: '||v;
  o := v::jsonb->'orders'->0;
  select array_agg(k order by k) into keys from jsonb_object_keys(o) k;
  assert keys = array['channel','createdAt','deliveryFeeCents','discountCents','estimatedReadyAt','id','items','orderNumber','orderType',
    'paymentExpiredAt','paymentMethod','paymentStatus','printJobs','receipts','receiptsVisible','status','subtotalCents','totalCents','updatedAt'],
    'exactly the allowed keys: '||array_to_string(keys, ',');
  assert o->>'id' = o_picked::text and o->>'status' = 'picked_up' and o->>'paymentMethod' = 'cash' and o->>'paymentStatus' = 'pending',
    'picked up, cash still pending: '||o::text;
  assert o->'items' @> '[{"name": "Köfte Teller", "quantity": 2}, {"name": "Freie Position", "quantity": 1}]'::jsonb
    and jsonb_array_length(o->'items') = 2, 'item names and counts, a free line only as "Freie Position": '||(o->'items')::text;
  assert o->'receipts' = '[]'::jsonb and (o->>'receiptsVisible')::boolean, 'pickup: kitchen sees that there is no receipt';
  assert o->'printJobs'->0->>'status' = 'printed', 'kitchen sees the print state of a pickup';
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  select x into o from jsonb_array_elements(v::jsonb->'orders') x where x->>'orderType' = 'delivery';
  assert not (o->>'receiptsVisible')::boolean and o->'receipts' = 'null'::jsonb and o->'printJobs' = 'null'::jsonb,
    'kitchen: no receipt or print state of a delivery (as order_receipt_v1): '||o::text;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L, array[1,2,3,4,5,6,7,8,9,10,11]::bigint[])::text $q$, t));
  assert v like 'ERR:22023:%', 'at most 10 numbers: '||v;
  raise notice 'PASS KA-04 read model: explicit operational columns, item names and counts, no personal data, notes or error texts';
end $$;

-- Yesterday's order (the report of 02.11.2026: "er wusste nicht, dass ich gestern eine Bestellung hatte, 34646"): a finished
-- order of yesterday is not among the current orders (open ones and those changed in the last 12 hours), so a question
-- without its number ("hatte ich gestern Bestellungen?") never reached it. By its number it is found, whatever its age.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  o_yesterday uuid := 'a9e00000-0000-4000-8005-000000000008';
  o_old uuid := 'a9e00000-0000-4000-8005-000000000009';
  n bigint := (select order_number from public.orders where id = o_yesterday);
  n_old bigint := (select order_number from public.orders where id = o_old);
  v text;
begin
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert not exists (select 1 from jsonb_array_elements(v::jsonb->'orders') x where x->>'id' = o_yesterday::text),
    'yesterday''s finished order is not among the current orders: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_v1(%L, array[%s, %s]::bigint[])::text $q$, t, n, n_old));
  assert (select array_agg(x->>'id' order by x->>'id') from jsonb_array_elements(v::jsonb->'orders') x) = array[o_yesterday::text, o_old::text],
    'by number: yesterday''s and an older order are found: '||v;
  raise notice 'PASS KA-09 a finished order of yesterday is not a current order; by its number it is found at any age';
end $$;

-- The orders of one day (kitchen_agent_orders_of_day_v1, 202611021601): yesterday in the restaurant's time zone, today
-- and the 13 days before only, the same columns and gates as the current orders.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9e00000-0000-4000-8000-00000000000b';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  staff uuid := 'a9e00000-0000-4000-8001-000000000003';
  kitchen_b uuid := 'a9e00000-0000-4000-8001-000000000005';
  o_yesterday uuid := 'a9e00000-0000-4000-8005-000000000008';
  today date := (now() at time zone 'Europe/Berlin')::date;
  v text; o jsonb; keys text[];
begin
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today - 1));
  assert v not like 'ERR:%', 'kitchen reads yesterday: '||v;
  assert (v::jsonb->>'total')::int = 1 and jsonb_array_length(v::jsonb->'orders') = 1 and v::jsonb->>'day' = (today - 1)::text,
    'exactly yesterday''s order: '||v;
  o := v::jsonb->'orders'->0;
  assert o->>'id' = o_yesterday::text and o->>'status' = 'picked_up' and o->>'paymentStatus' = 'paid', 'yesterday''s order: '||o::text;
  select array_agg(k order by k) into keys from jsonb_object_keys(o) k;
  assert keys = array['channel','createdAt','deliveryFeeCents','discountCents','estimatedReadyAt','id','items','orderNumber','orderType',
    'paymentExpiredAt','paymentMethod','paymentStatus','printJobs','receipts','receiptsVisible','status','subtotalCents','totalCents','updatedAt'],
    'the same allowed keys: '||array_to_string(keys, ',');
  assert v !~* '(erika|mustermann|example\.invalid|\+49|1111111|gestern abgeholt)', 'no personal data or notes: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today));
  assert (v::jsonb->>'total')::int = 5 and jsonb_array_length(v::jsonb->'orders') = 5, 'today: the five orders created today: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L, 2)::text $q$, t, today));
  assert (v::jsonb->>'total')::int = 5 and jsonb_array_length(v::jsonb->'orders') = 2, 'limit, with the total of the day: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today - 13));
  assert (v::jsonb->>'total')::int = 0 and v::jsonb->'orders' = '[]'::jsonb, '13 days ago: allowed, nothing: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today - 20));
  assert v like 'ERR:22023:%', '20 days ago is out of range (by number only): '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today + 1));
  assert v like 'ERR:22023:%', 'no future day: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, null)::text $q$, t));
  assert v like 'ERR:22023:%', 'a day is required: '||v;
  v := ka.member(staff, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today - 1));
  assert v like 'ERR:42501:%role%', 'staff (not released) cannot read a day: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today - 1));
  assert v like 'ERR:42501:%', 'a member of B cannot read a day of A: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, tb, today));
  assert v like 'ERR:42501:%', 'B is switched off: '||v;
  v := ka.run('anon', null, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, %L)::text $q$, t, today));
  assert v like 'ERR:42501:%', 'anon: '||v;
  raise notice 'PASS KA-10 orders of one day: yesterday in the restaurant''s time zone, 14 days back at most, same columns and gates';
end $$;

-- The overview of one day (kitchen_agent_day_overview_v1, 202611021801; "der dann alles erzählt"): counts and sums of
-- every order of the day, numbers and times only; receipt and print problems only of the orders the role may see.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9e00000-0000-4000-8000-00000000000b';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  staff uuid := 'a9e00000-0000-4000-8001-000000000003';
  kitchen_b uuid := 'a9e00000-0000-4000-8001-000000000005';
  today date := (now() at time zone 'Europe/Berlin')::date;
  v text; o jsonb; keys text[];
begin
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today));
  assert v not like 'ERR:%', 'kitchen reads today''s overview: '||v;
  o := v::jsonb;
  select array_agg(k order by k) into keys from jsonb_object_keys(o) k;
  assert keys = array['byChannel','byStatus','byType','day','failedPayments','firstAt','handedOverUnpaid','lastAt','openPayments','paid',
    'printFailed','receiptProblems','receiptsVisibleOrders','refunded','role','total','totalCents'], 'exactly the overview keys: '||array_to_string(keys, ',');
  assert (o->>'total')::int = 5 and o->>'day' = today::text, 'the five orders created today: '||v;
  assert o->'byStatus' = '{"new": 2, "confirmed": 2, "in_preparation": 0, "ready": 0, "picked_up": 1, "on_the_way": 0, "delivered": 0, "cancelled": 0}'::jsonb,
    'by status: '||(o->'byStatus')::text;
  assert o->'byType' = '{"pickup": 4, "delivery": 1}'::jsonb and o->'byChannel' = '{"online": 5, "counter": 0, "phone": 0}'::jsonb, 'by type and channel: '||v;
  assert (o->>'totalCents')::int = 7500, 'total without cancelled: '||v;
  assert o->'paid' = '{"count": 1, "cents": 1500}'::jsonb and o->'openPayments' = '{"count": 4, "cents": 6000}'::jsonb, 'paid and open payments: '||v;
  assert o->'handedOverUnpaid' = '{"count": 1, "cents": 2400}'::jsonb, 'picked up, cash not confirmed: '||v;
  assert (o->>'receiptsVisibleOrders')::int = 4 and (o->>'printFailed')::int = 0 and (o->>'receiptProblems')::int = 0,
    'kitchen: receipt and print problems of pickups only (the delivery''s failed print is not counted): '||v;
  assert v !~* '(erika|mustermann|example\.invalid|\+49|1111111|klingeln|nüsse|teststraße|berlin|hinterhof|deckel|rückfrage|yilmaz|köfte|EPTR)',
    'no personal data, notes, items or error texts: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today - 1));
  assert (v::jsonb->>'total')::int = 1 and v::jsonb->'paid' = '{"count": 1, "cents": 1200}'::jsonb
    and v::jsonb->'byStatus'->>'picked_up' = '1', 'yesterday: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today - 13));
  assert (v::jsonb->>'total')::int = 0 and (v::jsonb->>'totalCents')::int = 0 and v::jsonb->'firstAt' = 'null'::jsonb, '13 days ago: empty: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today - 14));
  assert v like 'ERR:22023:%', '14 days ago is out of range: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today + 1));
  assert v like 'ERR:22023:%', 'no future day: '||v;
  v := ka.member(staff, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today));
  assert v like 'ERR:42501:%role%', 'staff (not released) cannot read the overview: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today));
  assert v like 'ERR:42501:%', 'a member of B cannot read A''s overview: '||v;
  v := ka.member(kitchen_b, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, tb, today));
  assert v like 'ERR:42501:%', 'B is switched off: '||v;
  v := ka.run('anon', null, format($q$ select public.kitchen_agent_day_overview_v1(%L, %L)::text $q$, t, today));
  assert v like 'ERR:42501:%', 'anon: '||v;
  raise notice 'PASS KA-11 overview of one day: counts and sums of every order, no order or customer data, same gates';
end $$;

-- Release staff as well: staff sees receipt and print state of every order (codes, never texts or links).
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  staff uuid := 'a9e00000-0000-4000-8001-000000000003';
  driver uuid := 'a9e00000-0000-4000-8001-000000000004';
  v text; o jsonb;
begin
  v := ka.run('service_role', null, format($q$ select public.set_kitchen_agent_v1(%L, true, '{staff,kitchen,staff}', 'Inhaber per SQL')::text $q$, t));
  assert v::jsonb->'releasedRoles' = '["staff", "kitchen"]'::jsonb, 'roles deduplicated: '||v;
  assert (select previous->>'enabled' = 'true' from public.platform_audit_events where action = 'kitchen_agent.set' order by id desc limit 1), 'previous state audited';
  v := ka.member(staff, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v not like 'ERR:%', 'staff released: '||v;
  select x into o from jsonb_array_elements(v::jsonb->'orders') x where x->>'orderType' = 'delivery';
  assert (select array_agg(k order by k) from jsonb_object_keys(o->'receipts'->0) k)
    = array['errorCode','issuedAt','kind','provider','request','status','testMode'], 'receipt keys: '||o::text;
  assert o->'receipts'->0->>'status' = 'issued' and o->'receipts'->0->>'provider' = 'hellocash' and o->'receipts'->0->>'kind' = 'sale',
    'receipt state: '||o::text;
  assert o->'printJobs'->0->>'status' = 'failed' and o->'printJobs'->0->>'errorCode' = 'EPTR_COVER_OPEN' and (o->'printJobs'->0->>'attempts')::int = 5,
    'print state with its code: '||o::text;
  assert v !~* '(erika|mustermann|deckel|rückfrage|receipt\.example|teststraße)', 'no texts, links or address';
  v := ka.member(staff, format($q$ select public.kitchen_agent_day_overview_v1(%L, (now() at time zone 'Europe/Berlin')::date)::text $q$, t));
  assert (v::jsonb->>'receiptsVisibleOrders')::int = 5 and (v::jsonb->>'printFailed')::int = 1 and (v::jsonb->>'receiptProblems')::int = 0,
    'staff: the delivery''s failed print counts in the overview: '||v;
  v := ka.member(driver, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'driver not released: '||v;
  raise notice 'PASS KA-05 release per role: staff released on top, sees receipt and print codes, drivers stay off';
end $$;

-- Accept with the channel ai: only new orders, audited with the source, refused across restaurants and roles.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  tc uuid := 'a9e00000-0000-4000-8000-00000000000c';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  driver uuid := 'a9e00000-0000-4000-8001-000000000004';
  kitchen_c uuid := 'a9e00000-0000-4000-8001-000000000006';
  o_new uuid := 'a9e00000-0000-4000-8005-000000000001';
  o_b uuid := 'a9e00000-0000-4000-8005-000000000005';
  o_c uuid := 'a9e00000-0000-4000-8005-000000000006';
  v text;
begin
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_new));
  assert v::jsonb->>'changed' = 'true' and v::jsonb->>'status' = 'confirmed', 'kitchen accepts through the agent: '||v;
  assert (select count(*) = 1 from public.tenant_admin_audit_events where tenant_id = t and action = 'order.accepted' and source = 'ai'
    and actor_user_id = kitchen and actor_role = 'kitchen' and target = o_new::text and previous->>'status' = 'new' and next->>'status' = 'confirmed'),
    'audited with source ai';
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_new));
  assert v::jsonb->>'changed' = 'false' and v::jsonb->>'status' = 'confirmed', 'a second accept changes nothing: '||v;
  assert (select count(*) = 1 from public.tenant_admin_audit_events where action = 'order.accepted' and target = o_new::text), 'audited once';
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_b));
  assert v like 'ERR:P0002:%', 'order of another restaurant is not found: '||v;
  assert (select status = 'new' from public.orders where id = o_b);
  v := ka.member(driver, format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$, t, o_new));
  assert v like 'ERR:42501:%', 'drivers do not accept: '||v;
  v := ka.member(kitchen_c, format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$, tc, o_c));
  assert v like 'ERR:42501:%', 'suspended restaurant: '||v;
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'chat')::text $q$, t, o_new));
  assert v like 'ERR:22023:%', 'unknown source: '||v;
  raise notice 'PASS KA-06 accept through the agent: new orders only, audited with source ai, own restaurant and accepting roles only';
end $$;

-- Switched off again: ai accept refused, the boards' channel keeps working.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  kitchen uuid := 'a9e00000-0000-4000-8001-000000000002';
  o_new uuid := 'a9e00000-0000-4000-8005-000000000007';
  v text;
begin
  v := ka.run('service_role', null, format($q$ select public.set_kitchen_agent_v1(%L, false, '{kitchen}', 'Inhaber per SQL')::text $q$, t));
  assert v::jsonb->>'enabled' = 'false', 'switched off: '||v;
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, o_new));
  assert v like 'ERR:42501:%', 'ai accept refused while off: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_orders_of_day_v1(%L, (now() at time zone 'Europe/Berlin')::date)::text $q$, t));
  assert v like 'ERR:42501:%', 'no day read while off: '||v;
  v := ka.member(kitchen, format($q$ select public.kitchen_agent_day_overview_v1(%L, (now() at time zone 'Europe/Berlin')::date)::text $q$, t));
  assert v like 'ERR:42501:%', 'no overview while off: '||v;
  v := ka.member(kitchen, format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$, t, o_new));
  assert v::jsonb->>'changed' = 'true', 'admin_ui accept unaffected: '||v;
  assert (select source = 'admin_ui' from public.tenant_admin_audit_events where action = 'order.accepted' and target = o_new::text), 'audited admin_ui';
  raise notice 'PASS KA-07 switch off stops the ai channel and the day read only';
end $$;

-- AI usage: the agent's calls are metered as feature agent.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  v text;
begin
  v := ka.run('service_role', null, format($q$ select public.record_ai_usage_v1(%L, 'agent', 'anthropic:claude-opus-5-5', 1000, 200, 'agent-test-1')::text $q$, t));
  assert v::jsonb->>'recorded' = 'true', 'agent usage recorded: '||v;
  assert (select feature = 'agent' and priced_as = 'anthropic:claude-opus-5-5' from public.ai_usage_events where request_id = 'agent-test-1');
  v := ka.run('service_role', null, format($q$ select public.record_ai_usage_v1(%L, 'other', 'anthropic:claude-opus-5-5', 1, 1)::text $q$, t));
  assert v like 'ERR:22023:%', 'unknown feature refused: '||v;
  raise notice 'PASS KA-08 agent usage metered as feature agent';
end $$;

-- Cost (migration 202611022001): Claude Haiku 5.5 has its own price; the agent's daily budget (default 1 EUR) is asked
-- with the month's budget before every model call; only the operator sets it (audited).
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9e00000-0000-4000-8000-00000000000b';
  owner uuid := 'a9e00000-0000-4000-8001-000000000001';
  v text;
begin
  assert (select input_eur_per_mtok = 0.10 and output_eur_per_mtok = 0.50 from public.ai_price_table where model = 'anthropic:claude-haiku-5-5'),
    'Haiku 5.5 priced from the list price';
  v := ka.run('service_role', null, format($q$ select public.record_ai_usage_v1(%L, 'agent', 'anthropic:claude-haiku-5-5', 100000, 1000, 'agent-haiku-1')::text $q$, t));
  assert (select priced_as = 'anthropic:claude-haiku-5-5' and cost_eur = 0.0105 from public.ai_usage_events where request_id = 'agent-haiku-1'),
    'not priced with the * row: '||v;
  assert (select daily_budget_eur = 1.00 from public.tenant_kitchen_agent_settings where tenant_id = t), 'default daily budget 1 EUR';

  v := ka.run('service_role', null, format($q$ select public.kitchen_agent_budget_allows_v1(%L)::text $q$, t));
  assert v::jsonb->>'allowed' = 'true' and (v::jsonb->>'dailyBudgetEur')::numeric = 1.00 and (v::jsonb->>'usedTodayEur')::numeric = 0.02
    and v::jsonb ? 'budgetEur', 'allowed below the day''s budget, with month and day: '||v;
  -- 10 million input tokens of Haiku: exactly 1.00 EUR more today.
  v := ka.run('service_role', null, format($q$ select public.record_ai_usage_v1(%L, 'agent', 'anthropic:claude-haiku-5-5', 10000000, 0, 'agent-haiku-2')::text $q$, t));
  v := ka.run('service_role', null, format($q$ select public.kitchen_agent_budget_allows_v1(%L)::text $q$, t));
  assert v::jsonb->>'allowed' = 'false' and v::jsonb->>'reason' = 'daily_budget_exhausted'
    and v::jsonb->>'message' like 'Tagesbudget erreicht: Usta hat heute 1.02 von 1.00 € verbraucht%' and v::jsonb ? 'resetsAt', 'day used up: '||v;
  assert (public.ai_budget_allows_v1(t)->>'allowed')::boolean, 'the month (30 EUR) still allows: only the agent pauses';

  v := ka.run('authenticated', owner, format($q$ select public.set_kitchen_agent_daily_budget_v1(%L, 5, 'Inhaber')::text $q$, t));
  assert v like 'ERR:42501:%', 'not even the owner sets it in the app: '||v;
  v := ka.run('authenticated', owner, format($q$ select public.kitchen_agent_budget_allows_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'the guard is the service role''s: '||v;
  v := ka.run('service_role', null, format($q$ select public.set_kitchen_agent_daily_budget_v1(%L, 1.234, 'Inhaber')::text $q$, t));
  assert v like 'ERR:22023:%', 'cent precision: '||v;
  v := ka.run('service_role', null, format($q$ select public.set_kitchen_agent_daily_budget_v1(%L, 2.50, 'Inhaber per SQL')::text $q$, t));
  assert (v::jsonb->>'dailyBudgetEur')::numeric = 2.50 and v::jsonb->>'enabled' = 'false', 'raised, switch untouched: '||v;
  assert (select count(*) = 1 from public.platform_audit_events where action = 'kitchen_agent.daily_budget_set' and actor = 'Inhaber per SQL'
    and (previous->>'dailyBudgetEur')::numeric = 1.00 and (next->>'dailyBudgetEur')::numeric = 2.50), 'audited before/after';
  assert (public.kitchen_agent_budget_allows_v1(t)->>'allowed')::boolean, 'a raised daily budget lifts the pause at once';
  perform public.set_kitchen_agent_daily_budget_v1(t, 0, 'Inhaber per SQL');
  assert public.kitchen_agent_budget_allows_v1(t)->>'reason' = 'daily_budget_exhausted', '0 pauses the agent';

  -- Other features do not count against the agent's day; the month's refusal comes first.
  perform public.record_ai_usage_v1(tb, 'receipt', 'anthropic:claude-sonnet-5-5', 2500000, 0, 'receipt-b-1');
  assert (public.kitchen_agent_budget_allows_v1(tb)->>'allowed')::boolean, 'receipts (5 EUR) do not use the agent''s day';
  perform public.record_ai_usage_v1(tb, 'receipt', 'anthropic:claude-sonnet-5-5', 15000000, 0, 'receipt-b-2');
  assert public.kitchen_agent_budget_allows_v1(tb)->>'reason' = 'budget_exhausted', 'the month used up: the month''s refusal';
  assert public.kitchen_agent_budget_allows_v1('a9e00000-0000-4000-8000-0000000000ff')->>'reason' = 'unknown_tenant';
  raise notice 'PASS KA-12 Haiku priced, the agent''s daily budget (1 EUR default) asked with the month, set by the operator only (audited)';
end $$;

-- Usta's areas share the day (202611031301): orders, Sortiment and the import, each with its cache tokens, are summed
-- against the one daily budget; 'agent' rows recorded before the split count too.
do $$
declare
  t uuid := 'a9e00000-0000-4000-8000-00000000000d';
begin
  insert into public.tenants(id, name, slug, is_active) values (t, 'Agent D', 'agent-d', true);
  perform public.set_kitchen_agent_daily_budget_v1(t, 1.00, 'Inhaber per SQL');
  -- Haiku orders 0.30 (incl. 1M cache reads 0.01 and 1M cache writes 0.125), Sortiment 0.30, a pre-split 'agent' row 0.30.
  perform public.record_ai_usage_v1(t, 'agent.orders', 'anthropic:claude-haiku-5-5', 1650000, 0, 'area-1', 1000000, 1000000);
  perform public.record_ai_usage_v1(t, 'agent.sortiment', 'anthropic:claude-haiku-5-5', 3000000, 0, 'area-2');
  perform public.record_ai_usage_v1(t, 'agent', 'anthropic:claude-haiku-5-5', 3000000, 0, 'area-3');
  assert (select sum(cost_eur) = 0.9 from public.ai_usage_events where tenant_id = t), 'costs with cache';
  assert (public.kitchen_agent_budget_allows_v1(t)->>'allowed')::boolean and (public.kitchen_agent_budget_allows_v1(t)->>'usedTodayEur')::numeric = 0.90,
    'below 1 EUR: allowed with all areas summed';
  -- Sonnet import with cache: 20k cache writes (0.05) + 1M cache reads (0.10) = 0.15 -> 1.05 EUR today.
  perform public.record_ai_usage_v1(t, 'agent.import', 'anthropic:claude-sonnet-5-5', 0, 0, 'area-4', 20000, 1000000);
  assert public.kitchen_agent_budget_allows_v1(t)->>'reason' = 'daily_budget_exhausted'
    and (public.kitchen_agent_budget_allows_v1(t)->>'usedTodayEur')::numeric = 1.05, 'the import''s cache cost tips the day over 1 EUR';
  raise notice 'PASS KA-13 orders, Sortiment, import and pre-split agent rows (with cache) share Usta''s 1 EUR day';
end $$;

