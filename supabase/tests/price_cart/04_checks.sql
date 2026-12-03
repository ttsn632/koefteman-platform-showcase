-- Checks after the price_cart migration and the phases after_v1, after_v2 and quote. Each block raises on failure
-- and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-03 the golden test: every case gives the same answer, order, lines, snapshot, redemptions, VAT, checkout token
-- and customer row before and after, apart from the intended differences (p_items null; guest cash, refused at pickup
-- and delivery since 202611091001; the answer now also carries the order's delivery fee and, since 202610231501, its
-- discount).
do $$ declare r record; v_same integer := 0; begin
  for r in select c.name, b.result before, a.result after from pc.cases c
      join pc.results b on b.phase = 'before' and b.name = c.name join pc.results a on a.phase = 'after_v1' and a.name = c.name order by c.n loop
    if r.name = 'cart_sql_null' then
      assert (r.before ->> 'ok')::boolean and r.before -> 'state' -> 'items' = '[]'::jsonb and (r.before -> 'state' -> 'order' ->> 'total')::int = 0,
        'before: p_items null placed an empty order ' || r.before::text;
      assert r.after = jsonb_build_object('ok', false, 'sqlstate', 'P0001', 'message', 'Cart is empty', 'hint', null),
        'after: p_items null is refused ' || r.after::text;
      continue;
    end if;
    if r.name in ('pay_guest_cash', 'd_guest_cash') then
      assert case r.name when 'pay_guest_cash' then (r.before ->> 'ok')::boolean and (r.before -> 'state' -> 'order' ->> 'total')::int = 750
          and not (r.before -> 'state' -> 'order' ->> 'hasCustomer')::boolean and r.before -> 'state' -> 'order' ->> 'payment' = 'cash'
        else r.before = jsonb_build_object('ok', false, 'sqlstate', 'P0001', 'message', 'Cash on delivery requires a customer account', 'hint', null) end,
        format('before: %s %s', r.name, r.before);
      assert r.after = jsonb_build_object('ok', false, 'sqlstate', '22023', 'message', 'Cash payment requires a customer account', 'hint', 'cash_requires_account'),
        format('after: %s guest cash is refused %s', r.name, r.after);
      continue;
    end if;
    if (r.after ->> 'ok')::boolean then
      assert r.before -> 'answer' -> 'deliveryFeeCents' = 'null'::jsonb
        and (r.after -> 'answer' ->> 'deliveryFeeCents')::int = (r.after -> 'state' -> 'order' ->> 'fee')::int,
        format('P-03 %s: deliveryFeeCents %s, order fee %s', r.name, r.after -> 'answer' -> 'deliveryFeeCents', r.after -> 'state' -> 'order' -> 'fee');
    end if;
    -- 202610231501 adds discountCents to the answer; no case uses a promotion, so it is 0.
    if (r.after ->> 'ok')::boolean then
      assert r.after -> 'answer' -> 'keys' ? 'discountCents' and (r.after -> 'state' -> 'order' ->> 'discount')::int = 0,
        format('P-03 %s: discountCents missing or not 0', r.name);
      r.after := jsonb_set(r.after, '{answer,keys}', (r.after -> 'answer' -> 'keys') - 'discountCents');
    end if;
    if r.before #- '{answer,deliveryFeeCents}' is distinct from r.after #- '{answer,deliveryFeeCents}' then
      raise exception 'P-03 % differs% before: % % after: %', r.name, chr(10), r.before, chr(10), r.after;
    end if;
    v_same := v_same + 1;
  end loop;
  assert v_same = (select count(*) from pc.cases) - 3, 'cases missing in a phase';
  raise notice 'PASS P-03 % carts give identical totals, lines, snapshots, VAT and errors through the old and the new order RPC (% placed, % refused); p_items null is now refused; guest cash (pickup accepted, delivery refused before) is now refused for both with 22023 cash_requires_account; the answer carries the order''s delivery fee',
    v_same, (select count(*) from pc.results where phase = 'after_v1' and (result ->> 'ok')::boolean),
    (select count(*) from pc.results where phase = 'after_v1' and not (result ->> 'ok')::boolean);
end $$;

-- P-04 create_public_order_secure_v2 with an empty context answers exactly like v1.
do $$ declare v_diff text; begin
  select string_agg(a.name, ', ') into v_diff from pc.results a join pc.results b on b.phase = 'after_v2' and b.name = a.name
  where a.phase = 'after_v1' and a.result is distinct from b.result;
  assert v_diff is null, 'P-04 v2 differs from v1: ' || v_diff;
  assert (select count(*) from pc.results where phase = 'after_v2') = (select count(*) from pc.cases), 'v2 cases missing';
  raise notice 'PASS P-04 create_public_order_secure_v2 with an empty context gives the same results as v1 in all % cases', (select count(*) from pc.cases);
end $$;

-- P-05 the quote shows what the order gets: for a placed order the same subtotal, delivery fee, total, VAT and lines;
-- for a refusal of the price run the same message and hint; checks outside the price run (opening hours, contact data,
-- payment, allergens) are not the quote's, so it prices those carts.
do $$
declare r record; q jsonb; o jsonb; v_pricing text[] := array['A product is no longer available','Loyalty rewards require a customer account',
  'Loyalty reward not available','Invalid product option','Product option requirements are not satisfied','Delivery is currently unavailable',
  'Delivery address is outside the delivery area','Minimum order value for delivery is not reached','Delivery address is required',
  'Invalid order type','Cart is empty','Restaurant is not available'];
  v_lines jsonb; v_items jsonb; v_placed integer := 0; v_refused integer := 0; v_priced integer := 0;
begin
  for r in select c.name, c.quote_expect, a.result after, qr.result quote from pc.cases c
      join pc.results a on a.phase = 'after_v1' and a.name = c.name join pc.results qr on qr.phase = 'quote' and qr.name = c.name order by c.n loop
    q := r.quote -> 'quote';
    if r.quote_expect is not null then
      assert pc.matches(r.quote, r.quote_expect), format('P-05 %s: quote %s, expected %s', r.name, r.quote, r.quote_expect);
    elsif (r.after ->> 'ok')::boolean then
      o := r.after -> 'state';
      assert (r.quote ->> 'ok')::boolean and (q ->> 'ok')::boolean, format('P-05 %s: quote refused a placed order: %s', r.name, r.quote);
      assert (q ->> 'subtotalCents')::int = (o -> 'order' ->> 'subtotal')::int and (q ->> 'deliveryFeeCents')::int = (o -> 'order' ->> 'fee')::int
        and (q ->> 'totalCents')::int = (o -> 'order' ->> 'total')::int and (q ->> 'discountCents')::int = (o -> 'order' ->> 'discount')::int
        and (q ->> 'deliveryDiscountCents')::int = 0 and q -> 'discounts' = '[]'::jsonb and q -> 'notApplied' = '[]'::jsonb
        and not exists (select 1 from jsonb_array_elements(q -> 'lines') l where l -> 'discountCents' is distinct from '0'::jsonb),
        format('P-05 %s: totals %s vs %s', r.name, q, o -> 'order');
      assert q -> 'vatBreakdown' = o -> 'vat' or (jsonb_typeof(q -> 'vatBreakdown') = 'null' and o -> 'vat' is null),
        format('P-05 %s: VAT %s vs %s', r.name, q -> 'vatBreakdown', o -> 'vat');
      select coalesce(jsonb_agg(x order by x::text), '[]'::jsonb) into v_lines from (
        select jsonb_build_object('product', l -> 'productId', 'name', l -> 'productName', 'unit', l -> 'unitPriceCents', 'quantity', l -> 'quantity',
          'options', l -> 'options', 'line', l -> 'lineTotalCents', 'note', l -> 'preparationNote', 'rate', l -> 'taxRate',
          'card', l -> 'stampCard' -> 'id', 'cardName', l -> 'stampCard' -> 'name', 'stamps', l -> 'stampCard' -> 'stampsRequired') x
        from jsonb_array_elements(q -> 'lines') l) s;
      select coalesce(jsonb_agg(x order by x::text), '[]'::jsonb) into v_items from (
        select (i - 'redemption') || jsonb_build_object('card', coalesce(i -> 'redemption' -> 'card', 'null'), 'cardName', coalesce(i -> 'redemption' -> 'cardName', 'null'),
          'stamps', coalesce(i -> 'redemption' -> 'stamps', 'null')) x
        from jsonb_array_elements(o -> 'items') i) s;
      assert v_lines = v_items, format('P-05 %s: lines%s %s%s vs %s', r.name, chr(10), v_lines, chr(10), v_items);
      v_placed := v_placed + 1;
    elsif r.after ->> 'message' = any(v_pricing) then
      assert (r.quote ->> 'ok')::boolean and not (q ->> 'ok')::boolean and q -> 'error' ->> 'message' = r.after ->> 'message'
        and (q -> 'error' ->> 'hint') is not distinct from (r.after ->> 'hint'),
        format('P-05 %s: quote %s, order %s', r.name, r.quote, r.after);
      v_refused := v_refused + 1;
    elsif r.after ->> 'sqlstate' in ('22P02', '22023') and r.after ->> 'message' not like 'payment method%' and r.after ->> 'message' not like 'allergen%'
        and r.after ->> 'hint' is null then
      -- Malformed input raises in the quote as in the order.
      assert not (r.quote ->> 'ok')::boolean and r.quote ->> 'sqlstate' = r.after ->> 'sqlstate' and r.quote ->> 'message' = r.after ->> 'message',
        format('P-05 %s: quote %s, order %s', r.name, r.quote, r.after);
      v_refused := v_refused + 1;
    else
      assert (r.quote ->> 'ok')::boolean and (q ->> 'ok')::boolean, format('P-05 %s: the quote should price this cart: %s (order: %s)', r.name, r.quote, r.after);
      v_priced := v_priced + 1;
    end if;
  end loop;
  raise notice 'PASS P-05 quote_cart_v1 matches the order: % placed carts (totals, VAT, lines, rewards; no discount per line, none not applied), % refusals (message, hint), % carts priced that only the order refuses, % documented differences',
    v_placed, v_refused, v_priced, (select count(*) from pc.cases where quote_expect is not null);
end $$;

-- P-06 orders placed before the migration keep their VAT breakdown.
do $$ declare v_diff text; begin
  select string_agg(order_id::text, ', ') into v_diff from pc.vat_before where public.order_vat_breakdown(order_id) is distinct from vat;
  assert v_diff is null, 'P-06 VAT changed for ' || v_diff;
  raise notice 'PASS P-06 order_vat_breakdown is unchanged for all % stored orders (incl. no rate, edited total, fee only, menu shares)', (select count(*) from pc.vat_before);
end $$;

-- P-07 grants: the quote and the v2 RPC are public, the pieces are not; the inner RPCs stay with the service role.
do $$ declare f text; begin
  foreach f in array array['public.quote_cart_v1(uuid,jsonb,jsonb)',
      'public.create_public_order_secure_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)',
      'public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)'] loop
    assert has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), 'not public: ' || f;
  end loop;
  -- price_cart takes p_buyer since 202610231501 (applied here too); its rights and kind stay the same.
  foreach f in array array['public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)', 'public.cart_context(jsonb)', 'public.cart_vat_breakdown(jsonb,integer)',
      'public.create_public_order_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)',
      'public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb)', 'public.order_vat_breakdown(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable by a client: ' || f;
  end loop;
  assert has_function_privilege('service_role', 'public.create_public_order_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)', 'execute'),
    'service role lost the inner RPC';
  assert (select provolatile from pg_proc where oid = 'public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure) = 's'
    and not (select prosecdef from pg_proc where oid = 'public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure), 'price_cart is not a stable invoker function';
  raise notice 'PASS P-07 quote_cart_v1 and create_public_order_secure_v1/v2 are public; price_cart, cart_context, cart_vat_breakdown and the inner order RPCs are not';
end $$;

-- P-08 the context: v2 refuses unknown keys and wrong types; the order's own type and address win over the context.
-- As a guest, so with Stripe (guests cannot pay cash since 202611091001).
set role anon;
do $$ declare v jsonb; v_ctx jsonb; v_hint text; begin
  perform set_config('request.jwt.claims', '', false); perform set_config('request.jwt.claim.sub', '', false);
  -- couponCode is known since 202610231501 (applied here too): a key still unknown, and a code of the wrong type.
  foreach v_ctx in array array['{"partnerCode":"SOMMER"}'::jsonb, '{"couponCode":5}'::jsonb, '[]'::jsonb, '"x"'::jsonb, '{"orderType":5}'::jsonb, '{"postalCode":{"a":1}}'::jsonb] loop
    begin
      perform public.create_public_order_secure_v2(pc.t('a'), '{"name":"G","email":"g@example.invalid","phone":"0"}', 'pickup', 'stripe', null, null,
        jsonb_build_array(pc.l('01', array['0101'])), v_ctx);
      raise exception 'P-08 context % accepted', v_ctx;
    exception when sqlstate '22023' then
      get stacked diagnostics v_hint = pg_exception_hint;
      assert v_hint = 'cart_context_invalid', 'hint ' || v_hint;
    end;
    begin
      perform public.quote_cart_v1(pc.t('a'), v_ctx, jsonb_build_array(pc.l('01', array['0101'])));
      raise exception 'P-08 quote context % accepted', v_ctx;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  begin
    v := public.create_public_order_secure_v2(pc.t('a'), '{"name":"G","email":"g@example.invalid","phone":"0"}', 'pickup', 'stripe', null, null,
      jsonb_build_array(pc.l('01', array['0101'])), '{"orderType":"delivery","postalCode":"99999"}');
    assert (v ->> 'totalCents')::int = 750 and (pc.order_state((v ->> 'orderId')::uuid) -> 'order' ->> 'type') = 'pickup', 'context overrode the order type: ' || v::text;
    v := public.create_public_order_secure_v2(pc.t('a'), '{"name":"G","email":"g@example.invalid","phone":"0"}', 'pickup', 'stripe', null, null,
      jsonb_build_array(pc.l('01', array['0101'])), null);
    assert (v ->> 'totalCents')::int = 750, 'null context: ' || v::text;
    raise exception using errcode = 'PC000';
  exception when sqlstate 'PC000' then null;
  end;
  raise notice 'PASS P-08 the context is checked (unknown key, not an object, wrong type: 22023 cart_context_invalid); null is {}; the order''s own type and address win';
end $$;
reset role;

-- P-09 the quote's answer for the shop: menu shares in the snapshot, the delivery zone, partial lines before a
-- refusal, the missing amount to the minimum, the refused line, a tenant that is not active, the size limit.
set role anon;
do $$ declare v jsonb; i integer; v_items jsonb; begin
  perform set_config('request.jwt.claims', '', false); perform set_config('request.jwt.claim.sub', '', false);
  v := public.quote_cart_v1(pc.t('a'), '{}', jsonb_build_array(pc.l('20', array['1101','1201'], null, pc.comp('0101',''))));
  assert (v ->> 'ok')::boolean and v ->> 'orderType' = 'pickup' and v -> 'delivery' = 'null'::jsonb and (v ->> 'totalCents')::int = 1150
    and jsonb_array_length(v -> 'lines') = 1 and jsonb_array_length(v -> 'lines' -> 0 -> 'options') = 3
    and (select sum((o ->> 'included_cents')::int) from jsonb_array_elements(v -> 'lines' -> 0 -> 'options') o) = 1150
    and v -> 'lines' -> 0 -> 'options' -> 1 ->> 'parent_id' = pc.i('1101')::text and jsonb_array_length(v -> 'vatBreakdown' -> 'rates') = 2,
    'menu quote ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), '{"orderType":"delivery","postalCode":"10115"}', jsonb_build_array(pc.l('01', array['0101'], 2)));
  assert (v ->> 'ok')::boolean and v -> 'delivery' ->> 'zoneName' = 'Innenstadt' and (v -> 'delivery' ->> 'feeCents')::int = 250
    and (v -> 'delivery' ->> 'minimumOrderCents')::int = 1500 and (v ->> 'totalCents')::int = 1750 and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1750,
    'zone quote ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), '{"orderType":"delivery","postalCode":"10115"}', jsonb_build_array(pc.l('01', array['0101'])));
  assert not (v ->> 'ok')::boolean and v -> 'error' ->> 'code' = 'delivery_minimum_not_reached' and (v -> 'error' ->> 'missingCents')::int = 750
    and (v ->> 'subtotalCents')::int = 750 and jsonb_array_length(v -> 'lines') = 1 and v -> 'delivery' ->> 'zoneName' = 'Innenstadt', 'minimum quote ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), '{"orderType":"delivery"}', jsonb_build_array(pc.l('01', array['0101'])));
  assert v -> 'error' ->> 'code' = 'delivery_address_required' and (v ->> 'subtotalCents')::int = 750, 'no postal code ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('01', array['0101']), pc.l('09'), pc.l('03')));
  assert v -> 'error' ->> 'code' = 'product_unavailable' and (v -> 'error' ->> 'lineIndex')::int = 1 and jsonb_array_length(v -> 'lines') = 1
    and v -> 'error' ->> 'hint' is null, 'refused line ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('01')));
  assert v -> 'error' ->> 'code' = 'option_too_few' and v -> 'error' ->> 'hint' = 'option_too_few' and (v -> 'error' ->> 'lineIndex')::int = 0, 'options ' || v::text;
  v := public.quote_cart_v1(pc.t('c'), null, jsonb_build_array(pc.l('61')));
  assert v -> 'error' ->> 'code' = 'tenant_unavailable' and v -> 'lines' = '[]'::jsonb, 'inactive tenant ' || v::text;
  v := public.quote_cart_v1(pc.t('d'), null, jsonb_build_array(pc.l('71')));
  assert (v ->> 'ok')::boolean and (v ->> 'totalCents')::int = 700, 'a closed tenant is priced (the order refuses it) ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('51')));
  assert v -> 'error' ->> 'code' = 'product_unavailable', 'tenant B product priced in tenant A ' || v::text;
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('03', array[]::text[], null, jsonb_build_object('stamp_card_id', pc.k('01')))));
  assert v -> 'error' ->> 'code' = 'loyalty_account_required', 'guest reward ' || v::text;
  select jsonb_agg(pc.l('03')) into v_items from generate_series(1, 100);
  v := public.quote_cart_v1(pc.t('a'), null, v_items);
  assert (v ->> 'totalCents')::int = 25000, '100 lines ' || left(v::text, 200);
  begin
    perform public.quote_cart_v1(pc.t('a'), null, v_items || jsonb_build_array(pc.l('03')));
    raise exception 'P-09 101 lines quoted';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'PASS P-09 the quote returns menu shares, zone, minimum gap, partial lines and the refused line; tenant C is unavailable; tenant B products are unknown; at most 100 lines';
end $$;
reset role;

-- P-10 a signed-in customer's quote counts their rewards and writes nothing: no order, no customer row (U3 has none),
-- no redemption.
set role authenticated;
do $$ declare v jsonb; v_before jsonb; begin
  v_before := pc.order_counts();
  perform set_config('request.jwt.claim.sub', pc.u('01')::text, false);
  perform set_config('request.jwt.claims', json_build_object('sub', pc.u('01'), 'role', 'authenticated')::text, false);
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('03', array[]::text[], null, jsonb_build_object('stamp_card_id', pc.k('01')))));
  assert (v ->> 'ok')::boolean and (v ->> 'totalCents')::int = 0 and v -> 'lines' -> 0 -> 'stampCard' ->> 'name' = 'Köfte-Karte', 'U1 reward ' || v::text;
  perform set_config('request.jwt.claim.sub', pc.u('03')::text, false);
  perform set_config('request.jwt.claims', json_build_object('sub', pc.u('03'), 'role', 'authenticated')::text, false);
  v := public.quote_cart_v1(pc.t('a'), null, jsonb_build_array(pc.l('01', array['0101'])));
  assert (v ->> 'ok')::boolean, 'U3 quote ' || v::text;
  assert pc.order_counts() = v_before, 'quotes wrote: ' || pc.order_counts()::text || ' vs ' || v_before::text;
  raise notice 'PASS P-10 a signed-in customer''s quote prices their reward; quotes write no order, customer, redemption or token';
end $$;
reset role;
select set_config('request.jwt.claims', '', false), set_config('request.jwt.claim.sub', '', false);

-- P-11 rate limit: 300 quotes per client network in 10 minutes, then HTTP 429 with the order RPC's rate_limited
-- answer; another network and the order limit are not affected. The guest's order is a Stripe one (no cash for guests since 202611091001).
set role anon;
do $$ declare v jsonb; i integer; v_items jsonb := jsonb_build_array(pc.l('01', array['0101'])); begin
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.9"}', false);
  for i in 1..300 loop
    v := public.quote_cart_v1(pc.t('a'), null, v_items);
    assert (v ->> 'ok')::boolean, 'quote ' || i || ' refused: ' || v::text;
  end loop;
  v := public.quote_cart_v1(pc.t('a'), null, v_items);
  assert v ->> 'code' = 'rate_limited' and v ->> 'hint' = 'rate_limited' and (v ->> 'retryAfterSeconds')::int > 0
    and current_setting('response.status', true) = '429', '301st quote: ' || v::text;
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.10"}', false);
  assert (public.quote_cart_v1(pc.t('a'), null, v_items) ->> 'ok')::boolean, 'another network was limited';
  perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.9"}', false);
  v := public.create_public_order_secure_v2(pc.t('a'), '{"name":"G","email":"g@example.invalid","phone":"0"}', 'pickup', 'stripe', null, null, v_items);
  assert v ? 'orderId', 'the order limit was used up by quotes: ' || v::text;
  perform set_config('request.headers', '', false);
end $$;
reset role;
do $$ begin
  assert (select sum(denied) from public.rate_limit_denials where action = 'cart_quote' and tenant_id = pc.t('a')) = 1, 'denial not counted';
  assert (select array_agg(max_hits || '/' || window_seconds order by window_seconds) from public.rate_limit_rules where action = 'cart_quote' and tenant_id is null)
    = array['300/600', '3000/86400'], 'cart_quote rules';
  raise notice 'PASS P-11 the 301st quote in 10 minutes from one network gets 429 rate_limited; another network and the order limit are unaffected';
end $$;

-- P-12 202610231501 filled the contact keys of the orders placed before it (e-mail in lower case, phone digits with
-- country code) without changing their updated_at.
do $$ declare v_orders integer; begin
  select count(*) into v_orders from public.orders o join pc.updated_before b on b.id = o.id;
  assert v_orders > 0, 'no orders from before the migrations';
  assert not exists (select 1 from public.orders o join pc.updated_before b on b.id = o.id
    where o.contact_email_key is distinct from public.normalize_contact_email(o.customer_email)
      or o.contact_phone_key is distinct from public.normalize_contact_phone(o.customer_phone)
      or o.updated_at <> b.updated_at), 'contact keys missing or updated_at changed';
  assert exists (select 1 from public.orders o join pc.updated_before b on b.id = o.id where o.contact_email_key is not null), 'no e-mail key filled';
  raise notice 'PASS P-12 the % orders from before 202610231501 got their contact keys, their updated_at unchanged', v_orders;
end $$;
