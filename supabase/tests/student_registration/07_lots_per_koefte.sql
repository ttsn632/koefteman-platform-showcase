-- Lots per Köfte im Brot without a maximum (202611201801, docs/GEWINNSPIEL.md): the starting list of Köfte im Brot
-- products, 1 lot per Köfte im Brot (also inside a menu, quantity counts) in paid, not cancelled online orders from the
-- sign-up to the deadline, no minimum order value and no maximum, the list set by owners/admins (audited), the shop and
-- draw JSON and the new terms version. Runs after 07_before.sql and 202611201801. Each block raises on the first failed
-- assertion and prints PASS otherwise. Synthetic data only; orders are inserted directly.
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,created_at) values
 ('c5000000-0000-4000-8000-000000000921','lk-buyer@example.invalid',now(),'{"name":"Kemal Köfte","age_group":"16_plus"}',now());
insert into sr.actors values ('lk_buyer','c5000000-0000-4000-8000-000000000921');

-- An order of the actor's account in A, as the database owner. p_lines: [{"product": uuid or null, "quantity": n,
-- "options": [...]}]; menu components are options entries with product_id and included_cents (as the order RPC stores
-- them), an ordinary option has no included_cents. The goods value is p_subtotal (it no longer matters).
create function sr.lk_order(p_actor text, p_lines jsonb, p_subtotal integer default 400, p_channel text default 'online',
  p_payment text default 'paid', p_status text default 'confirmed', p_at timestamptz default now()) returns uuid language plpgsql as $$
declare v uuid; l jsonb; begin
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,
    subtotal_cents,total_cents,channel,created_at)
  values ('c5000000-0000-4000-8000-00000000000a', sr.customer(p_actor), 'Test', 'test@example.invalid', '0151 0', 'cash',
    p_payment::public.payment_status, 'pickup', p_status::public.order_status, p_subtotal, p_subtotal, p_channel::public.order_channel, p_at)
  returning id into v;
  for l in select x from jsonb_array_elements(p_lines) x loop
    insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents, options, tax_rate)
    values ('c5000000-0000-4000-8000-00000000000a', v, (l->>'product')::uuid, 'Ware', 100, (l->>'quantity')::integer,
      100 * (l->>'quantity')::integer, coalesce(l->'options', '[]'::jsonb), 7);
  end loop;
  return v;
end $$;
create function sr.lot_products(p_actor text, p_ids text, p_tenant text default 'c5000000-0000-4000-8000-00000000000a') returns text language sql as $$
  select sr.step(p_actor, format('select public.set_raffle_lot_products_v1(%L,%L::uuid[],%L)::text', p_tenant, p_ids, 'admin_ui'))
$$;
grant all on all functions in schema sr to public;

-- LK-01 grants and rules: the list RPC for members, the table and the counting helper closed; the cap and the 5 € rule
-- are gone; terms of 20.11.
do $$ declare f text; begin
  assert not has_function_privilege('anon','public.set_raffle_lot_products_v1(uuid,uuid[],text)','execute'), 'anon may set';
  assert has_function_privilege('authenticated','public.set_raffle_lot_products_v1(uuid,uuid[],text)','execute'), 'members may not set';
  assert not has_function_privilege('authenticated','public.raffle_line_lots(public.order_items)','execute')
    and not has_function_privilege('anon','public.raffle_line_lots(public.order_items)','execute'), 'helper open';
  assert not has_table_privilege('authenticated','public.raffle_lot_products','select') and not has_table_privilege('anon','public.raffle_lot_products','select')
    and not has_table_privilege('service_role','public.raffle_lot_products','select'), 'table open';
  assert to_regprocedure('public.student_raffle_max_stamp_lots()') is null and to_regprocedure('public.raffle_min_order_cents()') is null, 'old rules still there';
  assert public.student_raffle_terms_version() = 'teilnahme-2026-11-20', 'terms version';
  raise notice 'PASS LK-01 grants: list RPC for members, table and counting helper closed; no maximum and no 5 € rule any more; terms of 20.11.';
end $$;

-- LK-02 starting list: every product named "Köfte im Brot…" that is not a menu, per restaurant.
do $$ begin
  assert (select array_agg(product_id order by product_id) from public.raffle_lot_products where tenant_id = 'c5000000-0000-4000-8000-00000000000a')
    = array['c5000000-0000-4000-8000-000000000901','c5000000-0000-4000-8000-000000000902']::uuid[], 'A list';
  assert (select array_agg(product_id) from public.raffle_lot_products where tenant_id = 'c5000000-0000-4000-8000-00000000000b')
    = array['c5000000-0000-4000-8000-000000000911']::uuid[], 'B list';
  raise notice 'PASS LK-02 starting list: Köfte im Brot and Köfte im Brot XL of A, Köfte im Brot of B; no menu, no other product';
end $$;

-- LK-03 lots: 1 per Köfte im Brot (quantity counts), also inside a menu; ordinary options and other products give none;
-- no minimum order value; Theke, phone, unpaid, cancelled, refunded, before the sign-up and after the deadline give none.
do $$ declare r jsonb; v_cash uuid; v_cancel uuid;
  kib constant text := 'c5000000-0000-4000-8000-000000000901'; xl constant text := 'c5000000-0000-4000-8000-000000000902';
  menu constant text := 'c5000000-0000-4000-8000-000000000904'; pommes constant text := 'c5000000-0000-4000-8000-000000000905';
  one jsonb; begin
  r := sr.raffle_signup('lk_buyer');
  assert r->>'status' = 'registered' and r->'raffle'->>'lots' = '1' and r->'raffle'->>'stamps' = '0' and not (r->'raffle' ? 'maxStampLots'), 'signed up ' || r::text;
  one := jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 1));
  perform sr.lk_order('lk_buyer', one, p_at => now() - interval '1 hour');                       -- before the sign-up
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 2)), p_subtotal => 1500); -- 2
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', xl, 'quantity', 1)), p_subtotal => 100);   -- 1, 1 €
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', menu, 'quantity', 2, 'options', jsonb_build_array(
    jsonb_build_object('id', 'slot-main', 'name', 'Köfte im Brot', 'group_id', 'g1', 'price_delta_cents', 0, 'product_id', kib, 'included_cents', 600),
    jsonb_build_object('id', 'sauce', 'name', 'Knoblauch', 'group_id', 'g2', 'price_delta_cents', 0, 'parent_id', 'slot-main'),
    jsonb_build_object('id', 'slot-side', 'name', 'Pommes', 'group_id', 'g3', 'price_delta_cents', 0, 'product_id', pommes, 'included_cents', 300),
    jsonb_build_object('id', 'slot-extra', 'name', 'Köfte im Brot XL', 'group_id', 'g4', 'price_delta_cents', 200, 'product_id', xl, 'included_cents', 250)))));
    -- 2 menus with a Köfte im Brot and a Köfte im Brot XL each: 4
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', pommes, 'quantity', 3, 'options', jsonb_build_array(
    jsonb_build_object('id', 'extra', 'name', 'Köfte im Brot', 'group_id', 'g5', 'price_delta_cents', 500, 'product_id', kib)))));
    -- an ordinary option linked to the product (no included_cents) and Pommes: none
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', null, 'quantity', 1)));  -- deleted product: none
  perform sr.lk_order('lk_buyer', one, p_channel => 'counter');                                  -- Theke
  perform sr.lk_order('lk_buyer', one, p_channel => 'phone');                                    -- phone
  v_cash := sr.lk_order('lk_buyer', one, p_payment => 'pending');                                -- cash, not paid yet
  v_cancel := sr.lk_order('lk_buyer', one);
  update public.orders set status = 'cancelled' where id = v_cancel;
  perform sr.lk_order('lk_buyer', one, p_payment => 'refunded');
  perform sr.lk_order('lk_buyer', one, p_at => now() + interval '31 days');                      -- after the deadline
  r := sr.raffle('lk_buyer');
  assert r->>'stamps' = '7' and r->>'lots' = '8', 'counted ' || r::text;
  update public.orders set payment_status = 'paid' where id = v_cash;
  assert sr.raffle('lk_buyer')->>'lots' = '9', 'cash paid at pickup counts';
  update public.orders set payment_status = 'refunded' where id = v_cash;
  assert sr.raffle('lk_buyer')->>'lots' = '8', 'refund takes it back';
  perform sr.lk_order('lk_buyer', jsonb_build_array(jsonb_build_object('product', kib, 'quantity', 20)));
  r := sr.raffle('lk_buyer');
  assert r->>'stamps' = '27' and r->>'lots' = '28', 'no maximum ' || r::text;
  raise notice 'PASS LK-03 lots: 1 per Köfte im Brot (2 in a line = 2, in 2 menus = 2 each), no minimum order value, no maximum (28 lots); options, Pommes, Theke, phone, unpaid, cancelled, refunded, before the sign-up and after the deadline give none';
end $$;

-- LK-04 draw overview: lots = 1 + Köfte im Brot, the Köfte im Brot products in the header, no cap and no 5 € rule.
do $$ declare j jsonb; e jsonb; begin
  j := sr.draw('owner_a')::jsonb;
  select x into e from jsonb_array_elements(j->'entries') x where x->>'customerId' = sr.customer('lk_buyer')::text;
  assert e->>'stamps' = '27' and e->>'lots' = '28' and e->>'counts' = 'true', 'entry ' || e::text;
  assert j->'lotProducts' = jsonb_build_array(jsonb_build_object('id', 'c5000000-0000-4000-8000-000000000901', 'name', 'Köfte im Brot'),
    jsonb_build_object('id', 'c5000000-0000-4000-8000-000000000902', 'name', 'köfte im brot XL')), 'header ' || (j->'lotProducts')::text;
  assert not (j ? 'maxStampLots') and not (j ? 'minOrderCents') and j ? 'stampProducts', 'header keys';
  assert (j->'totals'->>'lots')::integer = (select sum((x->>'lots')::integer) from jsonb_array_elements(j->'entries') x where (x->>'counts')::boolean), 'totals';
  raise notice 'PASS LK-04 draw overview: lots 1 + Köfte im Brot, Köfte im Brot products in the header, no maximum and no 5 € rule';
end $$;

-- LK-05 the list: owners/admins of the restaurant only, own products only, no menu, replaced as a whole, audited on change.
do $$ declare r jsonb; begin
  assert sr.lot_products('staff_a', '{c5000000-0000-4000-8000-000000000901}') = 'ERR:42501', 'staff';
  assert sr.lot_products('owner_b', '{c5000000-0000-4000-8000-000000000901}') = 'ERR:42501', 'other restaurant';
  assert sr.lot_products('lk_buyer', '{c5000000-0000-4000-8000-000000000901}') = 'ERR:42501', 'customer';
  assert sr.lot_products('owner_a', '{c5000000-0000-4000-8000-000000000911}') = 'ERR:P0002', 'product of B';
  assert sr.lot_products('owner_a', '{c5000000-0000-4000-8000-000000000904}') = 'ERR:22023', 'menu';
  assert sr.lot_products('owner_a', null) = 'ERR:22023', 'null';
  r := sr.lot_products('admin_a', '{c5000000-0000-4000-8000-000000000901,c5000000-0000-4000-8000-000000000901}')::jsonb;
  assert r = jsonb_build_object('lotProducts', jsonb_build_array(jsonb_build_object('id', 'c5000000-0000-4000-8000-000000000901', 'name', 'Köfte im Brot'))), 'set ' || r::text;
  -- Without the XL: the XL line and the 2 XL in the menus no longer count (27 - 1 - 2 = 24 Köfte im Brot).
  assert sr.raffle('lk_buyer')->>'lots' = '25', 'XL removed ' || (sr.raffle('lk_buyer'))::text;
  perform sr.lot_products('owner_a', '{c5000000-0000-4000-8000-000000000901}');
  assert (select count(*) from public.tenant_admin_audit_events where action = 'student_raffle.lot_products_changed') = 1, 'audited on change only';
  assert (select next from public.tenant_admin_audit_events where action = 'student_raffle.lot_products_changed')
    = jsonb_build_object('productIds', jsonb_build_array('c5000000-0000-4000-8000-000000000901')), 'audit content';
  perform sr.lot_products('owner_a', '{}');
  assert sr.raffle('lk_buyer')->>'lots' = '1', 'empty list: only the sign-up lot';
  perform sr.lot_products('owner_a', '{c5000000-0000-4000-8000-000000000901,c5000000-0000-4000-8000-000000000902}');
  assert sr.raffle('lk_buyer')->>'lots' = '28', 'back';
  raise notice 'PASS LK-05 Köfte im Brot products: owners/admins only, own products only, no menu, replaced as a whole, audited on change';
end $$;

-- LK-06 terms: the sign-up and the 18+ confirmation need the terms of 20.11.; the public facts name them.
do $$ begin
  assert sr.raffle_signup('lk_buyer', p_version => 'teilnahme-2026-11-17')->>'status' = 'outdated_terms', 'old terms';
  assert sr.facts('anon')->>'termsVersion' = 'teilnahme-2026-11-20', 'facts';
  raise notice 'PASS LK-06 terms of 20.11.: older terms are refused, the public facts name the new version';
end $$;
