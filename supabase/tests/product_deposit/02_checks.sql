-- Pfand (deposit) checks (202611032301, 202611032302; docs/PFAND.md): the price run adds the deposit per line and in the
-- total at 19 %, never to the goods (minimum order value, discounts, delivery split); the order RPCs store it from the
-- product (never from the client); VAT breakdown, receipt context and the desk keep it; the Data API cannot change it;
-- Usta proposes and accepts it. Synthetic data only.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$ declare f text; begin
  assert has_column_privilege('anon', 'public.products', 'deposit_cents', 'select'), 'shop reads the deposit';
  assert has_column_privilege('authenticated', 'public.products', 'deposit_cents', 'select'), 'admin reads the deposit';
  foreach f in array array['public.deposit_tax_rate()', 'public.line_deposit_cents(uuid,uuid,jsonb)', 'public.agent_deposit(jsonb)',
      'public.agent_proposal_checked(uuid,jsonb,text[],text[],uuid[],uuid[])', 'public.agent_proposal_before_deposit_checked(uuid,jsonb,text[],text[],uuid[],uuid[])',
      'public.agent_proposal_choice_checked(uuid,jsonb,text[],text[],uuid[],uuid[])'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'internal: '||f;
  end loop;
  assert has_function_privilege('authenticated', 'public.accept_agent_proposal_v1(uuid,uuid,numeric,jsonb,jsonb,boolean)', 'execute')
    and not has_function_privilege('anon', 'public.accept_agent_proposal_v1(uuid,uuid,numeric,jsonb,jsonb,boolean)', 'execute'), 'accept grants';
  assert (select not prosecdef from pg_proc where oid = 'public.accept_agent_proposal_v1(uuid,uuid,numeric,jsonb,jsonb,boolean)'::regprocedure), 'accept stays invoker';
  assert public.deposit_tax_rate() = 19;
  raise notice 'PASS PD-01 grants: deposit readable like the price; helpers internal; accept stays authenticated SECURITY INVOKER';
end $$;

-- The price run: per line and in the total, VAT 19 %, the goods without it.
do $$
declare q jsonb; begin
  q := pd.quote('{}', jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2)));
  assert (q->>'ok')::boolean, q::text;
  assert (q->>'subtotalCents')::int = 1250 and (q->>'depositCents')::int = 50 and (q->>'totalCents')::int = 1300, q::text;
  assert (select jsonb_agg((l->>'depositCents')::int order by n) from jsonb_array_elements(q->'lines') with ordinality x(l, n)) = '[0, 25]'::jsonb, q::text;
  assert q->'vatBreakdown'->'rates' = '[{"rate": 7, "grossCents": 750, "netCents": 701, "vatCents": 49}, {"rate": 19, "grossCents": 550, "netCents": 462, "vatCents": 88}]'::jsonb, q::text;
  assert (q->'vatBreakdown'->>'grossCents')::int = 1300, q::text;
  -- A 7 % drink: its deposit is 19 % all the same.
  q := pd.quote('{}', jsonb_build_array(pd.l('03')));
  assert (q->>'totalCents')::int = 215 and q->'vatBreakdown'->'rates' @> '[{"rate": 7, "grossCents": 200}, {"rate": 19, "grossCents": 15}]'::jsonb, q::text;
  -- Menu with a Cola component and a Köfte with two Colas as option: the products of options and components bring theirs.
  q := pd.quote('{}', jsonb_build_array(pd.menu(), pd.l('01', array['0101','0101'], 2)));
  assert (select jsonb_agg((l->>'depositCents')::int order by n) from jsonb_array_elements(q->'lines') with ordinality x(l, n)) = '[25, 50]'::jsonb, q::text;
  assert (q->>'depositCents')::int = 125 and (q->>'totalCents')::int = (q->>'subtotalCents')::int + 125, q::text;
  assert (q->'vatBreakdown'->>'grossCents')::int = (q->>'totalCents')::int, q::text;
  raise notice 'PASS PD-02 price run: depositCents per line (product plus its options'' and components'' products) and in total, totalCents includes it, VAT 19 %% even for a 7 %% drink';
end $$;

do $$
declare q jsonb; v_promo uuid := gen_random_uuid(); begin
  -- Minimum order value counts the goods only: 12,50 € goods + 0,50 € Pfand do not reach 12,60 €.
  q := pd.quote('{"orderType": "delivery", "postalCode": "10115"}', jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2)));
  assert not (q->>'ok')::boolean and q->'error'->>'code' = 'delivery_minimum_not_reached' and (q->'error'->>'missingCents')::int = 10, q::text;
  -- The delivery fee is split over the goods only; the deposit is added at 19 % afterwards.
  q := pd.quote('{"orderType": "delivery", "postalCode": "10115"}', jsonb_build_array(pd.l('01'), pd.l('02'), pd.l('03', '{}', 2)));
  assert (q->>'ok')::boolean and (q->>'subtotalCents')::int = 1400 and (q->>'depositCents')::int = 55 and (q->>'totalCents')::int = 1705, q::text;
  assert q->'vatBreakdown'->'rates' @> '[{"rate": 7, "grossCents": 1355}, {"rate": 19, "grossCents": 350}]'::jsonb, q::text;
  -- A promotion takes 10 % of the goods, never of the deposit.
  insert into public.promotions select * from jsonb_populate_record(null::public.promotions, jsonb_build_object(
    'id', v_promo, 'tenant_id', pd.t('a'), 'name', '10 %', 'public_label', '10 %', 'trigger', 'automatic', 'type', 'percent_off', 'percent', 10,
    'min_order_cents', 0, 'order_types', '{pickup,delivery}'::text[], 'audience', 'all', 'bundle_rule', 'exclude', 'is_combinable', false,
    'repeatable', false, 'is_active', true, 'priority', 0, 'requires_account', false, 'created_at', clock_timestamp(), 'updated_at', now()));
  q := pd.quote('{}', jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2)));
  assert (q->>'discountCents')::int = 125 and (q->>'depositCents')::int = 50 and (q->>'totalCents')::int = 1175, q::text;
  assert q->'vatBreakdown'->'rates' @> '[{"rate": 7, "grossCents": 675}, {"rate": 19, "grossCents": 500}]'::jsonb, q::text;
  delete from public.promotions where id = v_promo;
  raise notice 'PASS PD-03 goods only: minimum order value, promotions and the delivery split never see the deposit';
end $$;

-- The order: stored from the product, total and payment amount include it, VAT and receipt context name it.
do $$
declare r jsonb; o uuid; q jsonb; c jsonb; v text; begin
  r := pd.place(jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2)), '{"expectedTotalCents": 1250}');
  assert r->>'error' like 'ERR:22023:price_changed%', 'a total without the deposit is lower than the order: '||r::text;
  q := pd.quote('{}', jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2)));
  -- The client cannot bring its own deposit: an unknown key is refused, a line field is ignored.
  r := pd.place(jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2, '{"deposit_cents": 0, "depositCents": 0}')), '{"expectedTotalCents": 1300, "depositCents": 0}');
  assert r->>'error' like 'ERR:22023:cart_context_invalid%', r::text;
  r := pd.place(jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2, '{"deposit_cents": 0, "depositCents": 0}')), '{"expectedTotalCents": 1300}');
  assert r ? 'orderId' and (r->>'totalCents')::int = 1300, r::text;
  o := (r->>'orderId')::uuid;
  assert (select subtotal_cents = 1250 and deposit_cents = 50 and total_cents = 1300 from public.orders where id = o);
  assert (select jsonb_agg(jsonb_build_array(product_name, deposit_cents) order by product_name desc) from public.order_items where order_id = o)
    = '[["Köfte", 0], ["Cola", 25]]'::jsonb;
  assert public.order_vat_breakdown(o) = q->'vatBreakdown' and r->'vatBreakdown' = q->'vatBreakdown', 'order VAT = quote VAT';
  c := public.order_receipt_job_context_v1(pd.t('a'), 'hellocash', o);
  assert (c->'order'->>'depositCents')::int = 50 and (select jsonb_agg((i->>'depositCents')::int order by (i->>'name') desc) from jsonb_array_elements(c->'items') i) = '[0, 25]'::jsonb, c::text;
  assert (c->'vat'->>'grossCents')::int = 1300, c::text;
  -- A Stripe order's payment attempt takes the order total, deposit included.
  r := pd.run('anon', null, format($q$ select public.create_public_order_secure_v2(%L, '{"name":"Gast","email":"gast@example.invalid","phone":"0151 5550000"}'::jsonb,
    'pickup', 'stripe', null, null, %L, '{"expectedTotalCents": 1300}')::text $q$, pd.t('a'), jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2))))::jsonb;
  assert (select total_cents = 1300 and deposit_cents = 50 from public.orders where id = (r->>'orderId')::uuid), r::text;
  raise notice 'PASS PD-04 order: deposit per line and order from the product, total (and so the payment amount) includes it, order VAT = quote VAT, receipt context names it; the client cannot set it';
end $$;

-- Theke: the desk total keeps the deposit while dropping shop promotions.
do $$
declare v text; o uuid; begin
  v := pd.member(pd.u('91'), format($q$ select public.create_counter_order_v1(%L, 'counter', 'cash', 'Gast', null, null, %L, '[]'::jsonb,
    '{"orderType":"pickup","expectedTotalCents":1300}'::jsonb, true, 'admin_ui')::text $q$, pd.t('a'), jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2))));
  assert v not like 'ERR:%' and (v::jsonb->>'totalCents')::int = 1300, v;
  o := (v::jsonb->>'orderId')::uuid;
  assert (select deposit_cents = 50 and total_cents = 1300 and subtotal_cents = 1250 from public.orders where id = o);
  assert (select sum(deposit_cents * quantity) from public.order_items where order_id = o) = 50;
  assert (public.order_vat_breakdown(o)->>'grossCents')::int = 1300 and public.order_vat_breakdown(o)->'rates' @> '[{"rate": 19, "grossCents": 550}]'::jsonb;
  v := pd.member(pd.u('91'), format($q$ select public.create_counter_order_v1(%L, 'counter', 'cash', 'Gast', null, null, %L, '[]'::jsonb,
    '{"orderType":"pickup","expectedTotalCents":1250}'::jsonb, true, 'admin_ui')::text $q$, pd.t('a'), jsonb_build_array(pd.l('01'), pd.l('02', '{}', 2))));
  assert v like 'ERR:22023:price_changed%', v;
  raise notice 'PASS PD-05 Theke: the counter order stores and totals the deposit; a shown total without it is refused (price_changed)';
end $$;

-- The Data API: the product's deposit only by owner/admin, a line's and an order's never.
do $$
declare v text; o uuid; begin
  v := pd.member(pd.u('92'), format($q$ update public.products set deposit_cents = 99 where id = %L returning deposit_cents::text $q$, pd.p('02')));
  assert v like 'ERR:%' or v is null, 'staff may not set a deposit: '||coalesce(v, 'null');
  assert (select deposit_cents from public.products where id = pd.p('02')) = 25;
  v := pd.member(pd.u('91'), format($q$ update public.products set deposit_cents = 30 where id = %L returning deposit_cents::text $q$, pd.p('02')));
  assert v = '30', 'owner sets the deposit: '||coalesce(v, 'null');
  v := pd.member(pd.u('91'), format($q$ update public.products set deposit_cents = 10001 where id = %L returning deposit_cents::text $q$, pd.p('02')));
  assert v like 'ERR:23514:%', 'at most 100 €: '||coalesce(v, 'null');
  update public.products set deposit_cents = 25 where id = pd.p('02');
  select id into o from public.orders where tenant_id = pd.t('a') and channel = 'counter' order by created_at limit 1;
  v := pd.member(pd.u('91'), format($q$ update public.order_items set deposit_cents = 0 where order_id = %L returning deposit_cents::text $q$, o));
  assert v like 'ERR:42501:%' or v is null, 'a line keeps its deposit: '||coalesce(v, 'null');
  v := pd.member(pd.u('91'), format($q$ update public.orders set deposit_cents = 0 where id = %L returning deposit_cents::text $q$, o));
  assert v like 'ERR:42501:%' or v is null, 'an order keeps its deposit: '||coalesce(v, 'null');
  assert (select deposit_cents from public.orders where id = o) = 50;
  v := pd.member(pd.u('91'), format($q$ insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents, deposit_cents)
    values (%L, %L, %L, 'Cola', 250, 1, 250, 999) returning deposit_cents::text $q$, pd.t('a'), o, pd.p('02')));
  assert v like 'ERR:%' or v = '25', 'an own line gets the product''s deposit: '||coalesce(v, 'null');
  raise notice 'PASS PD-06 Data API: owner sets the product deposit (0–100 €), staff cannot; a line''s or an order''s deposit never changes, an own line gets the product''s';
end $$;

-- Usta: depositCents on product.create and product.update, accepted like the product editor, stale when changed by hand.
do $$
declare t uuid := pd.t('a'); owner uuid := pd.u('91'); r jsonb; begin
  perform public.set_kitchen_agent_v1(t, true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(t, '{owner,admin}', 'Betreiber, Test');
  r := pd.record(t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Fanta', 'priceCents', 250, 'taxRate', 19, 'isAvailable', true, 'depositCents', 25)),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Wasser', 'priceCents', 150, 'taxRate', 19, 'isAvailable', true, 'depositCents', 0)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pd.p('02'), 'changes', jsonb_build_object('depositCents', 30))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pd.p('03'), 'changes', jsonb_build_object('description', 'Kalt', 'depositCents', 15))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pd.p('01'), 'changes', jsonb_build_object('depositCents', 0))),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Sprite', 'priceCents', 250, 'taxRate', 19, 'isAvailable', true, 'depositCents', 10001)),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Mezzo', 'priceCents', 250, 'taxRate', 19, 'isAvailable', true, 'depositCents', 2.5)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pd.p('20'), 'changes', jsonb_build_object('depositCents', -1)))));
  assert jsonb_array_length(r->'proposals') = 4, r::text;
  assert (r->'dropped') = '[{"hint": "no_change", "index": 5}, {"hint": "invalid_deposit", "index": 6}, {"hint": "invalid_deposit", "index": 7}, {"hint": "invalid_deposit", "index": 8}]'::jsonb, r::text;
  assert (select jsonb_agg(p->'payload' order by n) from jsonb_array_elements(r->'proposals') with ordinality x(p, n) where p->>'kind' = 'product.create')
    = '[{"name": "Fanta", "taxRate": 19, "priceCents": 250, "isAvailable": true, "depositCents": 25}, {"name": "Wasser", "taxRate": 19, "priceCents": 150, "isAvailable": true}]'::jsonb, r::text;
  assert (select p->'payload'->'changes' = '{"depositCents": 30}'::jsonb and p->'before' = '{"name": "Cola", "depositCents": 25}'::jsonb
    from jsonb_array_elements(r->'proposals') p where p->>'targetId' = pd.p('02')::text), r::text;
  assert (select p->'payload'->'changes' = '{"description": "Kalt"}'::jsonb and not (p->'before' ? 'depositCents')
    from jsonb_array_elements(r->'proposals') p where p->>'targetId' = pd.p('03')::text), 'the same deposit is no change: '||r::text;
  raise notice 'PASS PD-07 Usta records depositCents on a new product (0 left out) and as a change of an existing one (before: its deposit; the same deposit is no change; 0–100 €, whole cents)';
end $$;

do $$
declare t uuid := pd.t('a'); owner uuid := pd.u('91'); staff uuid := pd.u('92'); owner_b uuid := pd.u('94'); fanta uuid; cola uuid; ayran uuid; v text; r jsonb; begin
  select id into fanta from public.agent_proposals where tenant_id = t and payload->>'name' = 'Fanta';
  select id into cola from public.agent_proposals where tenant_id = t and target_id = pd.p('02') and status = 'proposed';
  select id into ayran from public.agent_proposals where tenant_id = t and target_id = pd.p('03') and status = 'proposed';
  -- Not around the gates: staff (not released), another restaurant's owner.
  v := pd.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta));
  assert v like 'ERR:42501:%', 'staff: '||v;
  v := pd.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta));
  assert v like 'ERR:42501:%', 'other restaurant: '||v;
  v := pd.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta));
  assert v not like 'ERR:%' and v::jsonb->>'status' = 'accepted', v;
  assert (select deposit_cents = 25 and coalesce(selling_price_gross_cents, price_cents) = 250 from public.products where tenant_id = t and name = 'Fanta'), 'Fanta with its deposit';
  v := pd.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cola));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select deposit_cents from public.products where id = pd.p('02')) = 30;
  assert (select previous->'depositCents' = '25' and next->'depositCents' = '30' from public.tenant_admin_audit_events
    where tenant_id = t and action = 'product.updated' and next->>'proposalId' = cola::text), 'audited with before and after';
  v := pd.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ayran));
  assert v::jsonb->>'status' = 'accepted' and (select description = 'Kalt' and deposit_cents = 15 from public.products where id = pd.p('03')), v;
  -- Changed by hand since: stale, nothing written.
  r := pd.record(t, owner, jsonb_build_array(jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pd.p('02'), 'changes', jsonb_build_object('depositCents', 40, 'priceCents', 260)))));
  assert r->'proposals'->0->'payload'->'changes' = '{"priceCents": 260, "depositCents": 40}'::jsonb, r::text;
  update public.products set deposit_cents = 35 where id = pd.p('02');
  v := pd.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (r->'proposals'->0->>'id')::uuid));
  assert v::jsonb->>'status' = 'stale' and v::jsonb->'result'->>'reason' = 'changed_since', v;
  assert (select deposit_cents = 35 and coalesce(selling_price_gross_cents, price_cents) = 250 from public.products where id = pd.p('02'));
  update public.products set deposit_cents = 25 where id = pd.p('02');
  raise notice 'PASS PD-08 Usta accept: as the editor (new product with its deposit, change of an existing deposit, audited before → after), behind the gates (role, restaurant), stale when changed by hand';
end $$;

-- Usta reads each product's deposit; price formula and costs never see it.
do $$
declare v text; begin
  v := pd.member(pd.u('91'), format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, pd.t('a')));
  assert (select (p->>'depositCents')::int from jsonb_array_elements(v::jsonb->'products') p where p->>'name' = 'Cola') = 25, v;
  v := pd.member(pd.u('91'), format($q$ select public.usta_price_basis_v1(%L)::text $q$, pd.t('a')));
  assert v not like '%deposit%', 'price basis without deposit: '||v;
  raise notice 'PASS PD-09 Usta reads each product''s depositCents; the price basis (formula, costs) has none';
end $$;
