-- Raffle stamps and lots counted online, in-person guardian consent and the draw overview (202611162001,
-- docs/SCHUELERANGEBOT.md). Runs after 02_checks.sql and 03_age_checks.sql (A's earlier entries were deleted after the
-- "draw" there; the entry deadline is 30 days ahead). Each block raises on the first failed assertion and prints PASS
-- otherwise. Synthetic data only; orders are inserted directly, as the restaurant's own paths would leave them.
-- Runs on the schema before 202611172001 (run.sh): lots from stamp products are replaced there (05_all_adults.sql).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Fixtures: products of A (two stamp products, one other) and of B; three new shop accounts of A.
insert into public.products(id,tenant_id,name,slug,price_cents) values
 ('c5000000-0000-4000-8000-000000000501','c5000000-0000-4000-8000-00000000000a','Schüler Köftebrötchen','sr-schueler-broetchen',500),
 ('c5000000-0000-4000-8000-000000000502','c5000000-0000-4000-8000-00000000000a','Schüler-Combo','sr-schueler-combo',700),
 ('c5000000-0000-4000-8000-000000000503','c5000000-0000-4000-8000-00000000000a','Ayran','sr-ayran',200),
 ('c5000000-0000-4000-8000-000000000511','c5000000-0000-4000-8000-00000000000b','Köfte B','sr-koefte-b',800);
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000601','st-adult@example.invalid',now(),'{"name":"Stefan Stempel","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000602','st-minor@example.invalid',now(),'{"name":"Mona Minderjährig","age_group":"16_plus"}',now()),
 ('c5000000-0000-4000-8000-000000000603','st-other@example.invalid',now(),'{"name":"Olli Other","age_group":"16_plus"}',now());
insert into sr.actors values ('st_adult','c5000000-0000-4000-8000-000000000601'),('st_minor','c5000000-0000-4000-8000-000000000602'),
 ('st_other','c5000000-0000-4000-8000-000000000603');

-- An order of the actor's account in A with one line per product (quantity 2), as the database owner.
create function sr.stamp_order(p_actor text, p_products uuid[], p_channel text default 'online', p_payment text default 'paid',
  p_at timestamptz default now()) returns uuid language plpgsql as $$
declare v_order uuid; p uuid; begin
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents,channel,created_at)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer(p_actor), 'Test', 'test@example.invalid', '0151 0', 'cash',
    p_payment::public.payment_status, 'pickup', 'confirmed', 1000, 1000, p_channel::public.order_channel, p_at) returning id into v_order;
  foreach p in array p_products loop
    insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents)
    select 'c5000000-0000-4000-8000-00000000000a', v_order, p, name, price_cents, 2, price_cents * 2 from public.products where id = p;
  end loop;
  return v_order;
end $$;
create function sr.raffle(p_actor text) returns jsonb language sql as $$ select sr.mine(p_actor)->'raffle' $$;
create function sr.draw(p_actor text, p_customer uuid default null) returns text language sql as $$
  select sr.step(p_actor, format('select public.list_student_raffle_v1(%L,%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', 'admin_ui', p_customer))
$$;
create function sr.onsite(p_actor text, p_customer uuid, p_consent boolean, p_name text default null, p_on date default null) returns text language sql as $$
  select sr.step(p_actor, format('select public.set_student_guardian_onsite_v1(%L,%L,%L,%L,%L,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', p_customer, p_consent, p_name, p_on, 'admin_ui'))
$$;
create function sr.stamp_products(p_actor text, p_ids text) returns text language sql as $$
  select sr.step(p_actor, format('select public.set_student_stamp_products_v1(%L,%L::uuid[],%L)::text', 'c5000000-0000-4000-8000-00000000000a', p_ids, 'admin_ui'))
$$;
grant all on all functions in schema sr to public;

-- ST-01 grants: the admin calls for members; helpers and the new tables unreachable through the Data API.
do $$ declare f text; t text; begin
  foreach f in array array['public.set_student_guardian_onsite_v1(uuid,uuid,boolean,text,date,text)',
    'public.set_student_stamp_products_v1(uuid,uuid[],text)','public.list_student_raffle_v1(uuid,text,uuid)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.student_raffle_stamps(public.student_raffle_entries)','public.student_raffle_json(public.student_raffle_entries)',
    'public.student_raffle_max_stamp_lots()','public.student_raffle_status(public.student_raffle_entries)','public.student_self_json(uuid,uuid)',
    'public.student_raffle_terms_version()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  end loop;
  foreach t in array array['public.student_stamp_products','public.student_raffle_guardian_onsite'] loop
    assert (select relrowsecurity from pg_class where oid = t::regclass), 'RLS off '||t;
    assert not has_table_privilege('anon',t,'select') and not has_table_privilege('authenticated',t,'select')
      and not has_table_privilege('service_role',t,'select') and not has_table_privilege('authenticated',t,'insert'), 'table reachable '||t;
  end loop;
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-16' and public.student_raffle_max_stamp_lots() = 10, 'rules';
  raise notice 'PASS ST-01 grants: admin functions for members only; helpers and tables closed, RLS on; terms 16.11., max 10 lots from stamps';
end $$;

-- ST-02 stamp products: owners/admins of the restaurant only, own products only, replaced as a whole, audited on change.
do $$ declare r jsonb; begin
  assert sr.stamp_products('staff_a', '{c5000000-0000-4000-8000-000000000501}') = 'ERR:42501', 'staff';
  assert sr.stamp_products('owner_b', '{c5000000-0000-4000-8000-000000000501}') = 'ERR:42501', 'other restaurant';
  assert sr.stamp_products('owner_a', '{c5000000-0000-4000-8000-000000000511}') = 'ERR:P0002', 'foreign product';
  assert sr.stamp_products('owner_a', '{NULL}') = 'ERR:22023', 'null id';
  r := sr.stamp_products('owner_a', '{c5000000-0000-4000-8000-000000000503}')::jsonb;
  assert r->'stampProducts' = '[{"id": "c5000000-0000-4000-8000-000000000503", "name": "Ayran"}]', 'first ' || r;
  r := sr.stamp_products('admin_a', '{c5000000-0000-4000-8000-000000000502,c5000000-0000-4000-8000-000000000501,c5000000-0000-4000-8000-000000000501}')::jsonb;
  assert (select string_agg(x->>'name', ',') from jsonb_array_elements(r->'stampProducts') x) = 'Schüler Köftebrötchen,Schüler-Combo', 'replaced ' || r;
  assert sr.stamp_products('owner_a', '{c5000000-0000-4000-8000-000000000501,c5000000-0000-4000-8000-000000000502}') like '{%', 'same again';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.stamp_products_changed') = 2, 'audited on change only';
  assert (select count(*) from public.student_stamp_products) = 2, 'two rows';
  raise notice 'PASS ST-02 stamp products: owners/admins only, own products only, replaced as a whole, audited on change';
end $$;

-- ST-03 stamps: one per paid, not cancelled online order of the participant with a stamp product, from the
-- registration until the entry deadline; everything else gives none. Cancelling or refunding takes it back.
do $$ declare r jsonb; v_cancel uuid; v_refund uuid; v_cash uuid; s constant uuid := 'c5000000-0000-4000-8000-000000000501';
  c constant uuid := 'c5000000-0000-4000-8000-000000000502'; other constant uuid := 'c5000000-0000-4000-8000-000000000503'; begin
  perform sr.register('st_other', '18_plus');
  -- Before registering, an order gives no stamp.
  insert into public.customers(tenant_id, auth_user_id, name, email) values ('c5000000-0000-4000-8000-00000000000a', sr.uid('st_adult'), 'Stefan Stempel', 'st-adult@example.invalid');
  perform sr.stamp_order('st_adult', array[s], p_at => now() - interval '1 hour');
  r := sr.register('st_adult', '18_plus');
  assert r->>'status' = 'registered' and r->'raffle'->>'status' = 'active' and r->'raffle'->>'stamps' = '0' and r->'raffle'->>'lots' = '1'
    and r->'raffle'->>'maxStampLots' = '10' and r->'raffle'->'guardianOnsite' = 'null'::jsonb, 'registered ' || r;
  perform sr.stamp_order('st_adult', array[s]);                    -- 2 rolls in one order: 1 stamp
  perform sr.stamp_order('st_adult', array[s, c]);                 -- roll and combo in one order: 1 stamp
  perform sr.stamp_order('st_adult', array[other]);                -- no stamp product
  v_cash := sr.stamp_order('st_adult', array[c], p_payment => 'pending');   -- cash, not paid yet
  perform sr.stamp_order('st_adult', array[s], p_channel => 'counter');     -- Theke: no stamp
  perform sr.stamp_order('st_adult', array[s], p_channel => 'phone');       -- phone: no stamp
  v_cancel := sr.stamp_order('st_adult', array[s]);
  update public.orders set status = 'cancelled' where id = v_cancel;
  v_refund := sr.stamp_order('st_adult', array[s]);
  update public.orders set payment_status = 'refunded' where id = v_refund;
  perform sr.stamp_order('st_adult', array[s], p_at => now() + interval '31 days');  -- after the entry deadline
  perform sr.stamp_order('st_other', array[s]);                    -- someone else's order
  r := sr.raffle('st_adult');
  assert r->>'stamps' = '2' and r->>'lots' = '3', 'counted ' || r;
  update public.orders set payment_status = 'paid' where id = v_cash;
  assert sr.raffle('st_adult')->>'stamps' = '3' and sr.raffle('st_adult')->>'lots' = '4', 'cash paid at pickup counts';
  update public.orders set payment_status = 'refunded' where id = v_cash;
  assert sr.raffle('st_adult')->>'stamps' = '2', 'refund takes it back';
  -- A product taken off the stamp list stops counting (stamps are counted on every read).
  perform sr.stamp_products('owner_a', '{c5000000-0000-4000-8000-000000000502}');
  assert sr.raffle('st_adult')->>'stamps' = '1', 'only the combo order counts now ' || sr.raffle('st_adult');
  perform sr.stamp_products('owner_a', '{c5000000-0000-4000-8000-000000000501,c5000000-0000-4000-8000-000000000502}');
  raise notice 'PASS ST-03 stamps: one per paid online order with a stamp product from the registration to the deadline; Theke, phone, unpaid, cancelled, refunded, other products and other people give none';
end $$;

-- ST-04 lots: 1 + stamps, at most 10 from stamps (11 in all); the stamps themselves keep counting.
do $$ declare r jsonb; begin
  perform sr.stamp_order('st_adult', array['c5000000-0000-4000-8000-000000000501'::uuid]) from generate_series(1, 12);
  r := sr.raffle('st_adult');
  assert r->>'stamps' = '14' and r->>'lots' = '11', 'capped ' || r;
  raise notice 'PASS ST-04 lots: 1 for registering + 1 per stamp, at most 10 from stamps';
end $$;

-- ST-05 a minor (16/17): lots are collected but count only with the in-person consent, recorded by owners/admins
-- (name, date not in the future, recorder from the login), audited without the guardian's name; withdrawing works.
do $$ declare r jsonb; v_minor uuid; v_today date := (now() at time zone 'Europe/Berlin')::date; begin
  r := sr.register('st_minor', '16_17');
  assert r->>'status' = 'registered' and r->'raffle'->>'status' = 'awaiting_guardian' and r->'raffle'->'guardianOnsite' = '{"consentedOn": null}'
    and r->'account'->'guardian' = 'null'::jsonb, 'registered without guardian ' || r;
  v_minor := sr.customer('st_minor');
  perform sr.stamp_order('st_minor', array['c5000000-0000-4000-8000-000000000502'::uuid]);
  assert sr.raffle('st_minor')->>'stamps' = '1' and sr.raffle('st_minor')->>'lots' = '2' and sr.raffle('st_minor')->>'status' = 'awaiting_guardian', 'collected';
  assert sr.onsite('staff_a', v_minor, true, 'Eva Eltern') = 'ERR:42501', 'staff';
  assert sr.onsite('owner_b', v_minor, true, 'Eva Eltern') = 'ERR:42501', 'other restaurant';
  assert sr.onsite('owner_a', sr.customer('st_adult'), true, 'Eva Eltern') = 'ERR:22023', 'adult needs none';
  assert sr.onsite('owner_a', v_minor, true, '   ') = 'ERR:22023', 'name required';
  assert sr.onsite('owner_a', v_minor, true, repeat('x', 121)) = 'ERR:22023', 'name too long';
  assert sr.onsite('owner_a', v_minor, true, 'Eva Eltern', v_today + 1) = 'ERR:22023', 'future date';
  assert sr.onsite('owner_a', 'c5000000-0000-4000-8000-000000000201', true, 'Eva Eltern') = 'ERR:P0002', 'no entry';
  assert sr.step('owner_a', format('select public.set_student_guardian_onsite_v1(%L,%L,true,%L,null,%L)::text',
    'c5000000-0000-4000-8000-00000000000a', v_minor, 'Eva Eltern', 'web')) = 'ERR:22023', 'source';
  assert not exists (select 1 from public.student_raffle_guardian_onsite), 'nothing stored';
  r := sr.onsite('owner_a', v_minor, true, '  Eva Eltern ')::jsonb;
  assert r->'raffle'->>'status' = 'active' and r->'guardianOnsite'->>'guardianName' = 'Eva Eltern'
    and r->'guardianOnsite'->>'consentedOn' = v_today::text, 'recorded ' || r;
  assert (select recorded_by from public.student_raffle_guardian_onsite) = sr.uid('owner_a'), 'recorder from the login';
  -- The shop shows the date, not the name.
  r := sr.raffle('st_minor');
  assert r->>'status' = 'active' and r->'guardianOnsite' = jsonb_build_object('consentedOn', v_today), 'shop view ' || r;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.guardian_onsite_set' and target = v_minor::text
    and actor_user_id = sr.uid('owner_a') and next->>'consentedOn' = v_today::text) = 1, 'audit set';
  assert not exists (select 1 from public.tenant_admin_audit_events where (previous::text || next::text) like '%Eva%'), 'no name in the audit';
  -- The same again changes nothing; a corrected date is recorded (by the admin) and audited.
  perform sr.onsite('owner_a', v_minor, true, 'Eva Eltern');
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.guardian_onsite_set') = 1, 'no audit without change';
  r := sr.onsite('admin_a', v_minor, true, 'Eva Eltern', v_today - 2)::jsonb;
  assert r->'guardianOnsite'->>'consentedOn' = (v_today - 2)::text and (select recorded_by from public.student_raffle_guardian_onsite) = sr.uid('admin_a'), 'corrected ' || r;
  r := sr.onsite('owner_a', v_minor, false)::jsonb;
  assert r->'raffle'->>'status' = 'awaiting_guardian' and r->'guardianOnsite' = 'null'::jsonb, 'withdrawn ' || r;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'student_raffle.guardian_onsite_removed' and target = v_minor::text), 'audit removed';
  assert sr.onsite('owner_a', v_minor, false) like '{%', 'withdraw again';
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.guardian_onsite_removed') = 1, 'removed once';
  perform sr.onsite('owner_a', v_minor, true, 'Eva Eltern');
  raise notice 'PASS ST-05 minor: lots collected, count only with the in-person consent; owners/admins record and withdraw it, audited without the name';
end $$;

-- ST-06 draw overview: owners/admins only (read-logged); per entry number, name, stamps, lots and whether it counts;
-- totals over the counting entries; one account for the customer panel; a removed student mark does not count.
do $$ declare j jsonb; e jsonb; begin
  assert sr.draw('staff_a') = 'ERR:42501', 'staff';
  assert sr.draw('owner_b') = 'ERR:42501', 'other restaurant';
  perform sr.step('owner_a', format('select public.set_customer_student_v1(%L,%L,false,%L)::text', 'c5000000-0000-4000-8000-00000000000a', sr.customer('st_other'), 'admin_ui'));
  j := sr.draw('owner_a')::jsonb;
  assert j->>'raffleOpen' = 'true' and j->>'maxStampLots' = '10'
    and (select string_agg(x->>'name', ',') from jsonb_array_elements(j->'stampProducts') x) = 'Schüler Köftebrötchen,Schüler-Combo', 'header ' || j;
  assert (select array_agg((x->>'participantNumber')::int order by ord) = array_agg((x->>'participantNumber')::int order by (x->>'participantNumber')::int)
    from jsonb_array_elements(j->'entries') with ordinality t(x, ord)), 'sorted by number';
  select x into e from jsonb_array_elements(j->'entries') x where x->>'name' = 'Stefan Stempel';
  assert e->>'stamps' = '14' and e->>'lots' = '11' and e->>'counts' = 'true' and e->>'underEighteen' = 'false' and e->'guardianOnsite' = 'null'::jsonb, 'adult ' || e;
  select x into e from jsonb_array_elements(j->'entries') x where x->>'name' = 'Mona Minderjährig';
  assert e->>'lots' = '2' and e->>'counts' = 'true' and e->>'status' = 'active' and e->'guardianOnsite'->>'guardianName' = 'Eva Eltern'
    and e->'guardianOnsite'->>'recordedBy' = 'owner-a@example.invalid', 'minor ' || e;
  select x into e from jsonb_array_elements(j->'entries') x where x->>'name' = 'Olli Other';
  assert e->>'counts' = 'false' and e->>'status' = 'excluded', 'removed mark ' || e;
  assert (j->'totals'->>'participants')::int = jsonb_array_length(j->'entries')
    and (j->'totals'->>'counting')::int = (select count(*) from jsonb_array_elements(j->'entries') x where x->>'status' = 'active')
    and (j->'totals'->>'lots')::int = (select sum((x->>'lots')::int) from jsonb_array_elements(j->'entries') x where x->>'status' = 'active'), 'totals ' || j;
  -- Kid from 03 (14/15, under 18, no in-person consent) is listed but does not count, even with the account confirmed.
  assert exists (select 1 from jsonb_array_elements(j->'entries') x where x->>'underEighteen' = 'true' and x->>'status' = 'awaiting_guardian' and x->>'counts' = 'false'), 'minor without consent';
  j := sr.draw('admin_a', sr.customer('st_minor'))::jsonb;
  assert jsonb_array_length(j->'entries') = 1 and j->'entries'->0->>'name' = 'Mona Minderjährig', 'one account ' || j;
  assert (select count(*) from public.tenant_data_access_events where action = 'student_raffle.listed') = 2, 'read log';
  raise notice 'PASS ST-06 draw overview: owners/admins only, read-logged, stamps, lots and status per entry, totals of the counting entries';
end $$;

-- ST-07 deletion after the draw removes the in-person consents with the entries.
do $$ begin
  assert exists (select 1 from public.student_raffle_guardian_onsite), 'consent there';
  perform sr.step('owner_a', format('select public.delete_student_raffle_v1(%L,%L)::text', 'c5000000-0000-4000-8000-00000000000a', 'admin_ui'));
  assert not exists (select 1 from public.student_raffle_guardian_onsite), 'consent deleted with the raffle';
  assert not exists (select 1 from public.student_raffle_entries where tenant_id = 'c5000000-0000-4000-8000-00000000000a'), 'entries deleted';
  raise notice 'PASS ST-07 deletion: in-person consents go with the raffle entries';
end $$;
