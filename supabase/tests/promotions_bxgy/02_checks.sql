-- Buy X get Y and free product checks (202610241301, docs/AKTIONEN_COUPONS.md, plan 4.6). Each block creates its
-- promotions, checks and rolls back (sqlstate PT000), so every block starts from the fixtures; it raises on failure and
-- prints PASS on success. Quotes as a guest, pickup, unless a block says otherwise.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- BX-01 schema and grants: the new types need their values, the old types none; reward_percent 0 < p <= 100; a
-- free_product is never repeatable; target roles; the same product as qualifier and reward; the new functions are not
-- callable by clients.
do $$ declare v_p uuid; v_case text; v_bad text := ''; f text; begin
  begin
    v_p := pt.bxgy('Gleich', 1, 1);
    perform pt.target(v_p, '06'); perform pt.reward(v_p, '06');
    foreach v_case in array array[
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'buy_x_get_y', null)$q$,
        $q$select pt.bxgy('x', null, 1)$q$,
        $q$select pt.bxgy('x', 1, null)$q$,
        $q$select pt.bxgy('x', 1, 1, null)$q$,
        $q$select pt.bxgy('x', 1, 1, 0)$q$,
        $q$select pt.bxgy('x', 1, 1, 100.5)$q$,
        $q$select pt.bxgy('x', 0, 1)$q$,
        $q$select pt.bxgy('x', 1, 100)$q$,
        $q$select pt.bxgy('x', 1, 1, 100, '{"percent": 10}')$q$,
        $q$select pt.free('x', 2500, 1, '{"buy_quantity": 1}')$q$,
        $q$select pt.free('x', 2500, 1, '{"repeatable": true}')$q$,
        $q$select pt.free('x', 2500, null)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, '{"get_quantity": 1}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'amount_off', 100, '{"repeatable": true}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'free_delivery', null, '{"reward_percent": 100}')$q$,
        $q$insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values (pt.t('a'), '$q$ || v_p || $q$', pt.p('07'), 'trigger')$q$,
        $q$select pt.reward('$q$ || v_p || $q$', '06')$q$,
        $q$select pt.reward('$q$ || v_p || $q$', '51')$q$] loop
      begin
        execute v_case;
        v_bad := v_bad || ' | accepted: ' || v_case;
      exception when check_violation or not_null_violation or unique_violation or foreign_key_violation then null;
      end;
    end loop;
    assert v_bad = '', v_bad;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  foreach f in array array['public.promotion_targets_cover(public.promotions,uuid,boolean,text)', 'public.promotion_reward_products(public.promotions)',
      'public.promotion_reward_units(text,integer,integer,boolean,integer[],integer[],integer[],integer[],uuid[],uuid)',
      'public.promotion_hand_out(jsonb,integer[],integer[],uuid[])',
      'public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer,jsonb)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable by a client: ' || f;
  end loop;
  assert (select provolatile = 's' and not prosecdef from pg_proc where oid = 'public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer,jsonb)'::regprocedure), 'cart_promotions not stable invoker';
  assert to_regprocedure('public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer)') is null, 'the 8-argument cart_promotions is left over';
  assert (select count(*) from public.promotion_targets where role <> 'qualifier') = 0, 'existing targets are not qualifier rows';
  raise notice 'PASS BX-01 the new types need buy/get/percent, the old ones none; free_product never repeatable; roles qualifier/reward, one row per role and target, same tenant; new functions not callable by clients';
end $$;

-- BX-02 plan 4.6 "1 kaufen, 1 gratis": buy 1, get 1, category Köfte, 100 %. The cheaper piece is free; one Köfte
-- alone: reward_missing with the Köfte as products to add; repeatable: once per full set.
do $$ declare v jsonb; v_p uuid; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('1 kaufen, 1 gratis', 1, 1); perform pt.target(v_p, null, '05');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06'), pt.l('07')));
    assert (v ->> 'ok')::boolean and (v ->> 'subtotalCents')::int = 1500 and (v ->> 'discountCents')::int = 650 and (v ->> 'totalCents')::int = 850
      and pt.line_discounts(v) = '{0,650}' and pt.applied(v) = array['1 kaufen, 1 gratis'] and v -> 'discounts' -> 0 ->> 'type' = 'buy_x_get_y'
      and v -> 'discounts' -> 0 -> 'lines' = '[{"index":1,"discountCents":650}]'::jsonb and v -> 'rewards' = '[]'::jsonb
      and (v -> 'vatBreakdown' ->> 'grossCents')::int = 850, 'Teller + Wrap ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('07'), pt.l('06')));
    assert pt.line_discounts(v) = '{650,0}', 'the cheaper piece in any line order ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06')));
    assert (v ->> 'discountCents')::int = 0 and pt.reason(v, '1 kaufen, 1 gratis') = 'reward_missing'
      and pt.rewards(v) = '{"1 kaufen, 1 gratis": {"missing": 1, "chosen": null, "applied": false, "products": ["Köfte Wrap", "Köfte Teller"]}}'::jsonb
      and v -> 'rewards' -> 0 ->> 'type' = 'buy_x_get_y' and (v -> 'rewards' -> 0 ->> 'percent')::numeric = 100 and (v -> 'rewards' -> 0 ->> 'quantity')::int = 1
      and v -> 'rewards' -> 0 -> 'products' -> 0 = jsonb_build_object('productId', pt.p('07'), 'productName', 'Köfte Wrap', 'priceCents', 650, 'needsOptions', false),
      'one Köfte: reward_missing ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('07', '{}', 2)));
    assert (v ->> 'discountCents')::int = 650 and pt.line_discounts(v) = '{0,650}', 'not repeatable: once ' || v::text;
    update public.promotions set repeatable = true where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('07', '{}', 2)));
    assert (v ->> 'discountCents')::int = 1300 and pt.line_discounts(v) = '{0,1300}' and (v ->> 'totalCents')::int = 1700, 'repeatable: 4 pieces, 2 free ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('07')));
    assert (v ->> 'discountCents')::int = 650 and pt.line_discounts(v) = '{0,650}' and v -> 'rewards' = '[]'::jsonb, 'repeatable: 3 pieces, 1 free ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-02 "1 kaufen, 1 gratis": Teller 8.50 + Wrap 6.50 = 8.50 (Wrap free, in any line order); one Köfte: reward_missing offering the Köfte; 2 + 2 pieces: 1 free, repeatable 2 free; 3 pieces: 1 free';
end $$;

-- BX-03 plan 4.6 "2 kaufen, 1 gratis": buy 2, get 1, category Köfte, 100 %. The triggers are the dearest pieces, the
-- free one the cheapest of the rest; two pieces: reward_missing; one: needs_more_items.
do $$ declare v jsonb; v_p uuid; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('2 kaufen, 1 gratis', 2, 1); perform pt.target(v_p, null, '05');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('07')));
    assert (v ->> 'discountCents')::int = 650 and pt.line_discounts(v) = '{0,650}' and (v ->> 'totalCents')::int = 1700, '2 Teller + Wrap ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06'), pt.l('07')));
    assert (v ->> 'discountCents')::int = 0 and pt.reason(v, '2 kaufen, 1 gratis') = 'reward_missing'
      and (pt.rewards(v) -> '2 kaufen, 1 gratis' ->> 'missing')::int = 1, 'two pieces: reward_missing ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06')));
    assert pt.reason(v, '2 kaufen, 1 gratis') = 'needs_more_items' and v -> 'rewards' = '[]'::jsonb, 'one piece: needs_more_items ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 3), pt.l('07', '{}', 3)));
    assert (v ->> 'discountCents')::int = 650 and pt.line_discounts(v) = '{0,650}', 'not repeatable: 6 pieces, 1 free ' || v::text;
    update public.promotions set repeatable = true where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 3), pt.l('07', '{}', 3)));
    assert (v ->> 'discountCents')::int = 1300 and pt.line_discounts(v) = '{0,1300}' and (v ->> 'totalCents')::int = 3200, 'repeatable: 6 pieces, 2 free ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 5)));
    assert (v ->> 'discountCents')::int = 850 and pt.line_discounts(v) = '{850}', 'repeatable: 5 pieces of one line, 1 free ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-03 "2 kaufen, 1 gratis": 2 Teller + Wrap = 17.00 (Wrap free); 2 pieces: reward_missing; 1 piece: needs_more_items; 6 pieces: 1 free, repeatable 2 free; 5 pieces repeatable: 1 free';
end $$;

-- BX-04 plan 4.6 "2 Köfte → Pommes gratis": buy 2 of category Köfte, get 1 product Pommes, 100 %. Without Pommes the
-- engine offers them ("Pommes gratis dazunehmen?", reward_missing).
do $$ declare v jsonb; v_p uuid; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('2 Köfte → Pommes gratis', 2, 1); perform pt.target(v_p, null, '05'); perform pt.reward(v_p, '08');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('08')));
    assert (v ->> 'discountCents')::int = 300 and pt.line_discounts(v) = '{0,300}' and (v ->> 'totalCents')::int = 1700, '2 Teller + Pommes ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06'), pt.l('07')));
    assert (v ->> 'discountCents')::int = 0 and pt.reason(v, '2 Köfte → Pommes gratis') = 'reward_missing'
      and pt.rewards(v) = '{"2 Köfte → Pommes gratis": {"missing": 1, "chosen": null, "applied": false, "products": ["Pommes"]}}'::jsonb,
      'without Pommes: reward_missing offering Pommes ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06'), pt.l('08')));
    assert pt.reason(v, '2 Köfte → Pommes gratis') = 'needs_more_items' and pt.line_discounts(v) = '{0,0}', 'one Köfte: needs_more_items ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06'), pt.l('07'), pt.l('08', '{}', 2)));
    assert (v ->> 'discountCents')::int = 300 and pt.line_discounts(v) = '{0,0,300}', 'two Pommes, not repeatable: one free ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('08', '{}', 3)));
    assert pt.reason(v, '2 Köfte → Pommes gratis') = 'no_eligible_items', 'Pommes alone: no qualifier ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-04 "2 Köfte → Pommes gratis": 2 Teller + Pommes = 17.00; without Pommes: reward_missing offering Pommes; 1 Köfte: needs_more_items; 2 Pommes: 1 free; Pommes alone: no_eligible_items';
end $$;

-- BX-05 plan 4.6 "Pizza kaufen → Getränk 50 %": buy 1 of category Pizza, get 1 of category Getränke, 50 %. The
-- cheapest drink; the products offered cheapest first, the Saft with its required size needs the product window.
do $$ declare v jsonb; v_p uuid; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('Pizza kaufen → Getränk 50 %', 1, 1, 50); perform pt.target(v_p, null, '07'); perform pt.reward(v_p, null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('03'), pt.l('04')));
    assert (v ->> 'discountCents')::int = 100 and pt.line_discounts(v) = '{0,0,100}' and (v ->> 'totalCents')::int = 1250
      and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1250, 'Pizza + Cola + Ayran: Ayran half price ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 125 and pt.line_discounts(v) = '{0,125}'
      and v -> 'vatBreakdown' -> 'rates' = '[{"rate":7,"grossCents":900,"netCents":841,"vatCents":59},{"rate":19,"grossCents":125,"netCents":105,"vatCents":20}]'::jsonb,
      'Pizza + Cola: 1.25 off at 19 % ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09')));
    assert pt.reason(v, 'Pizza kaufen → Getränk 50 %') = 'reward_missing'
      and pt.rewards(v) -> 'Pizza kaufen → Getränk 50 %' -> 'products' = '["Wasser", "Ayran", "Cola", "Saft"]'::jsonb
      and (v -> 'rewards' -> 0 ->> 'percent')::numeric = 50
      and (select jsonb_agg(x -> 'needsOptions' order by n) from jsonb_array_elements(v -> 'rewards' -> 0 -> 'products') with ordinality y(x, n)) = '[false,false,false,true]'::jsonb,
      'Pizza alone: the drinks to add ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('11', array['0202'])));
    assert (v ->> 'discountCents')::int = 200 and pt.line_discounts(v) = '{0,200}', 'Saft 0,5 l (4.00) half price ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-05 "Pizza kaufen → Getränk 50 %%": Pizza + Cola + Ayran = 12.50 (Ayran half price); Cola 1.25 off at 19 %%; Pizza alone offers Wasser, Ayran, Cola, Saft (window); Saft with options 2.00 off';
end $$;

-- BX-06 plan 4.6 "3 Getränke → günstigstes gratis": buy 2, get 1, category Getränke, 100 % ("2 + 1 from the same set").
do $$ declare v jsonb; v_p uuid; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('3 Getränke → günstigstes gratis', 2, 1); perform pt.target(v_p, null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('03'), pt.l('04'), pt.l('10')));
    assert (v ->> 'discountCents')::int = 180 and pt.line_discounts(v) = '{0,0,180}' and (v ->> 'totalCents')::int = 450, 'Cola + Ayran + Wasser ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('03'), pt.l('04')));
    assert pt.reason(v, '3 Getränke → günstigstes gratis') = 'reward_missing' and (v ->> 'discountCents')::int = 0, 'two drinks ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('03', '{}', 3)));
    assert (v ->> 'discountCents')::int = 250 and pt.line_discounts(v) = '{250}', 'three Cola in one line ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('11', array['0202']), pt.l('03'), pt.l('04'), pt.l('01')));
    assert (v ->> 'discountCents')::int = 200 and pt.line_discounts(v) = '{0,0,200,0}', 'Saft 4.00 + Cola + Ayran (+ Köfte, not a drink) ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-06 "3 Getränke → günstigstes gratis": Cola + Ayran + Wasser = 4.50 (Wasser free); two drinks: reward_missing; 3 Cola: 2.50 off; other lines do not count';
end $$;

-- BX-07 "ab 25 € Getränk nach Wahl": free_product from 25 € (goods before discounts, as B2), reward targets category
-- Getränke. The customer's choice (rewardChoices), else the cheapest drink in the cart; a choice that is not in the
-- cart or no reward product falls back to the cheapest. Without a drink: reward_missing with the drinks to choose.
do $$ declare v jsonb; v_p uuid; v_items jsonb := jsonb_build_array(pt.l('06', '{}', 3), pt.l('03'), pt.l('04')); begin
  perform pt.as_user(null);
  begin
    v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 3)));
    assert (v ->> 'subtotalCents')::int = 2550 and (v ->> 'discountCents')::int = 0 and pt.reason(v, 'ab 25 € Getränk nach Wahl') = 'reward_missing'
      and pt.rewards(v) = '{"ab 25 € Getränk nach Wahl": {"missing": 1, "chosen": null, "applied": false, "products": ["Wasser", "Ayran", "Cola", "Saft"]}}'::jsonb
      and v -> 'rewards' -> 0 ->> 'type' = 'free_product' and v -> 'rewards' -> 0 ->> 'source' = 'automatic', '25.50 without a drink ' || v::text;
    v := pt.quote(pt.t('a'), '{}', v_items);
    assert (v ->> 'discountCents')::int = 200 and pt.line_discounts(v) = '{0,0,200}' and (v ->> 'totalCents')::int = 2800
      and pt.rewards(v) -> 'ab 25 € Getränk nach Wahl' = '{"missing": 0, "chosen": null, "applied": true, "products": ["Wasser", "Ayran", "Cola", "Saft"]}'::jsonb
      and v -> 'discounts' -> 0 ->> 'type' = 'free_product', 'no choice: the cheapest drink (Ayran) ' || v::text;
    v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_p, pt.p('03'))), v_items);
    assert (v ->> 'discountCents')::int = 250 and pt.line_discounts(v) = '{0,250,0}' and (v ->> 'totalCents')::int = 2750
      and v -> 'rewards' -> 0 ->> 'chosenProductId' = pt.p('03')::text and (v -> 'rewards' -> 0 ->> 'applied')::boolean
      and (v -> 'vatBreakdown' ->> 'grossCents')::int = 2750, 'Cola chosen ' || v::text;
    v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_p, pt.p('10'))), v_items);
    assert pt.line_discounts(v) = '{0,0,200}' and v -> 'rewards' -> 0 -> 'chosenProductId' = 'null'::jsonb, 'Wasser chosen, not in the cart: Ayran, no choice reported ' || v::text;
    v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_p, pt.p('06'))), v_items);
    assert pt.line_discounts(v) = '{0,0,200}' and v -> 'rewards' -> 0 -> 'chosenProductId' = 'null'::jsonb, 'a Köfte is no reward ' || v::text;
    v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_p, pt.p('51'))), v_items);
    assert pt.line_discounts(v) = '{0,0,200}' and v -> 'rewards' -> 0 -> 'chosenProductId' = 'null'::jsonb, 'another tenant''s Cola ' || v::text;
    v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(gen_random_uuid(), pt.p('03'))), v_items);
    assert pt.line_discounts(v) = '{0,0,200}', 'a choice for another promotion ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('03')));
    assert pt.reason(v, 'ab 25 € Getränk nach Wahl') = 'min_order' and (select (n ->> 'missingCents')::int from jsonb_array_elements(v -> 'notApplied') n) = 550
      and v -> 'rewards' = '[]'::jsonb and (v ->> 'discountCents')::int = 0, '19.50: 5.50 missing ' || v::text;
    -- As in B2 the minimum counts the goods before discounts, the reward piece included.
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 2), pt.l('08', '{}', 2), pt.l('03')));
    assert (v ->> 'subtotalCents')::int = 2550 and (v ->> 'discountCents')::int = 250, 'the drink counts towards 25 € ' || v::text;
    update public.promotions set get_quantity = 2 where id = v_p;
    v := pt.quote(pt.t('a'), '{}', v_items);
    assert (v ->> 'discountCents')::int = 450 and pt.line_discounts(v) = '{0,250,200}', 'two drinks free ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('06', '{}', 3), pt.l('03')));
    assert (v ->> 'discountCents')::int = 250 and (v -> 'rewards' -> 0 ->> 'missingQuantity')::int = 1 and (v -> 'rewards' -> 0 ->> 'applied')::boolean,
      'two drinks free, one in the cart ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-07 "ab 25 € Getränk nach Wahl": 25.50 offers Wasser, Ayran, Cola, Saft; no choice: Ayran free (28.00); Cola chosen: Cola free (27.50); a choice not in the cart, no reward or of another tenant: the cheapest; 19.50: min_order 5.50; the reward counts towards 25 €; two rewards';
end $$;

-- BX-08 the order stores what the quote showed with the choice: line discount on the chosen drink, order discount and
-- total, one redemption (type free_product) on that order item, VAT; expectedTotalCents is the quote's total.
do $$ declare q jsonb; v jsonb; v_p uuid; v_order uuid; v_ctx jsonb; v_items jsonb := jsonb_build_array(pt.l('06', '{}', 3), pt.l('03'), pt.l('04')); begin
  perform pt.as_user(null);
  begin
    v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
    v_ctx := jsonb_build_object('rewardChoices', jsonb_build_object(v_p, pt.p('03')));
    q := pt.quote(pt.t('a'), v_ctx, v_items);
    v := pt.place(pt.t('a'), v_items, v_ctx || jsonb_build_object('expectedTotalCents', (q ->> 'totalCents')::int));
    v_order := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 2750 and (v ->> 'discountCents')::int = 250 and v -> 'vatBreakdown' = q -> 'vatBreakdown', 'answer ' || v::text;
    assert (select subtotal_cents = 2550 + 450 and discount_cents = 250 and total_cents = 2750 from public.orders where id = v_order), 'order amounts';
    assert (select jsonb_object_agg(product_name, discount_cents) from public.order_items where order_id = v_order) = '{"Köfte Teller": 0, "Cola": 250, "Ayran": 0}'::jsonb, 'line discounts';
    assert (select promotion_type = 'free_product' and discount_cents = 250 and label = 'ab 25 € Getränk nach Wahl'
        and allocations = jsonb_build_array(jsonb_build_object('orderItemId', (select id from public.order_items where order_id = v_order and product_name = 'Cola'), 'discountCents', 250))
      from public.promotion_redemptions where order_id = v_order), 'redemption';
    assert public.order_vat_breakdown(v_order) = q -> 'vatBreakdown', 'order VAT';
    assert pt.try_place(pt.t('a'), v_items, jsonb_build_object('expectedTotalCents', 2750)) = 'ERR:price_changed', 'without the choice the order costs 28.00';
    assert pt.try_place(pt.t('a'), v_items, jsonb_build_object('rewardChoices', '[]'::jsonb)) = 'ERR:cart_context_invalid', 'order context checked';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-08 the order with the choice: Cola line 2.50 off, total 27.50, one free_product redemption on the Cola item, VAT as quoted; without the choice price_changed';
end $$;

-- BX-09 what never counts: loyalty rewards (0 € lines) and menu lines by bundle_rule, as trigger and as reward.
do $$ declare v jsonb; v_p uuid; v_stamp jsonb := pt.l('03', '{}', 1, jsonb_build_object('stamp_card_id', pt.k('01'))); begin
  begin
    perform pt.as_user(pt.u('01'));
    v_p := pt.bxgy('3 Getränke → günstigstes gratis', 2, 1); perform pt.target(v_p, null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('04'), pt.l('10'), v_stamp));
    assert (v ->> 'ok')::boolean and pt.reason(v, '3 Getränke → günstigstes gratis') = 'reward_missing' and pt.line_discounts(v) = '{0,0,0}',
      'a loyalty Cola is no drink piece ' || v::text;
    perform pt.as_user(null);
    delete from public.promotions where id = v_p;
    v_p := pt.bxgy('Pizza → Menü 50 %', 1, 1, 50); perform pt.target(v_p, null, '07'); perform pt.reward(v_p, '20');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.menu()));
    assert pt.reason(v, 'Pizza → Menü 50 %') = 'reward_missing' and v -> 'rewards' -> 0 -> 'products' = '[]'::jsonb, 'menu line excluded as reward ' || v::text;
    update public.promotions set bundle_rule = 'include' where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.menu()));
    assert (v ->> 'discountCents')::int = 575 and pt.line_discounts(v) = '{0,575}'
      and v -> 'rewards' = '[]'::jsonb and (v -> 'vatBreakdown' ->> 'grossCents')::int = (v ->> 'totalCents')::int, 'bundle_rule include: menu half price ' || v::text;
    delete from public.promotions where id = v_p;
    v_p := pt.bxgy('Menü → Cola gratis', 1, 1); perform pt.target(v_p, '20'); perform pt.reward(v_p, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu(), pt.l('03')));
    assert pt.reason(v, 'Menü → Cola gratis') = 'no_eligible_items', 'menu line excluded as trigger ' || v::text;
    update public.promotions set bundle_rule = 'include' where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu(), pt.l('03')));
    assert pt.line_discounts(v) = '{0,250}', 'bundle_rule include: menu triggers ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-09 a loyalty reward counts for nothing; menu lines are neither reward nor trigger unless bundle_rule include';
end $$;

-- BX-10 combination as in B2 and the coupon: a non-combinable buy_x_get_y against 10 % (the larger discount wins);
-- both combinable in pipeline order on what is left; a coupon whose reward is missing: the quote says reward_missing
-- and offers Pommes, the order is refused (coupon_reward_missing), with Pommes it is placed.
do $$ declare v jsonb; v_p uuid; v_c uuid; v_items jsonb := jsonb_build_array(pt.l('06', '{}', 2), pt.l('07')); begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('2 kaufen, 1 gratis', 2, 1); perform pt.target(v_p, null, '05');
    perform pt.promo(pt.t('a'), '10 % auf alles', 'automatic', 'percent_off', 10);
    v := pt.quote(pt.t('a'), '{}', v_items);
    assert pt.applied(v) = array['2 kaufen, 1 gratis'] and (v ->> 'discountCents')::int = 650 and pt.reason(v, '10 % auf alles') = 'not_combinable', 'the larger wins ' || v::text;
    update public.promotions set is_combinable = true where tenant_id = pt.t('a');
    v := pt.quote(pt.t('a'), '{}', v_items);
    assert pt.applied(v) = array['2 kaufen, 1 gratis', '10 % auf alles'] and (v ->> 'discountCents')::int = 820 and pt.line_discounts(v) = '{170,650}'
      and (v ->> 'totalCents')::int = 1530 and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1530, 'combined: 6.50, then 10 % of 17.00 ' || v::text;
    delete from public.promotions where tenant_id = pt.t('a');
    v_c := pt.promo(pt.t('a'), 'Pommes zum Köfte', 'coupon', 'buy_x_get_y', null, '{"buy_quantity": 2, "get_quantity": 1, "reward_percent": 100}');
    perform pt.target(v_c, null, '05'); perform pt.reward(v_c, '08'); perform pt.code(v_c, 'POMMES');
    v := pt.quote(pt.t('a'), '{"couponCode":"POMMES"}', jsonb_build_array(pt.l('06', '{}', 2)));
    assert v -> 'coupon' ->> 'reason' = 'reward_missing' and not (v -> 'coupon' ->> 'applied')::boolean
      and v -> 'rewards' -> 0 ->> 'code' = 'POMMES' and v -> 'rewards' -> 0 ->> 'source' = 'coupon', 'coupon, Pommes missing ' || v::text;
    assert pt.try_place(pt.t('a'), jsonb_build_array(pt.l('06', '{}', 2)), '{"couponCode":"POMMES"}') = 'ERR:coupon_reward_missing', 'order without Pommes refused';
    assert pt.try_place(pt.t('a'), jsonb_build_array(pt.l('06', '{}', 2), pt.l('08')), '{"couponCode":"POMMES"}') = 'OK:1700', 'order with Pommes';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-10 combination as in B2 (6.50 beats 10 %%; combined 8.20); coupon POMMES: reward_missing in the quote, refused without Pommes, 17.00 with them';
end $$;

-- BX-11 the context: rewardChoices is an object of at most 20 promotion ids to product ids, or null.
do $$ declare v_case jsonb; v_bad text := ''; v_ok text := ''; begin
  foreach v_case in array array['{"rewardChoices": []}', '{"rewardChoices": "x"}', '{"rewardChoices": {"x": "b2000000-0000-4000-8001-000000000003"}}',
      '{"rewardChoices": {"b2000000-0000-4000-8001-000000000003": 1}}', '{"rewardChoices": {"b2000000-0000-4000-8001-000000000003": "x"}}',
      (select jsonb_build_object('rewardChoices', jsonb_object_agg(gen_random_uuid(), pt.p('03'))) from generate_series(1, 21))]::jsonb[] loop
    begin
      perform pt.quote(pt.t('a'), v_case, pt.cart());
      v_bad := v_bad || ' | accepted: ' || v_case::text;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  foreach v_case in array array['{"rewardChoices": null}', '{"rewardChoices": {}}',
      (select jsonb_build_object('rewardChoices', jsonb_object_agg(gen_random_uuid(), pt.p('03'))) from generate_series(1, 20))]::jsonb[] loop
    if not (pt.quote(pt.t('a'), v_case, pt.cart()) ->> 'ok')::boolean then v_ok := v_ok || ' | refused: ' || v_case::text; end if;
  end loop;
  assert v_bad = '' and v_ok = '', v_bad || v_ok;
  raise notice 'PASS BX-11 rewardChoices: arrays, strings, non-uuid keys or values and 21 entries refused (cart_context_invalid); null, {} and 20 entries accepted';
end $$;

-- BX-12 400 generated carts with all reward examples active and combinable, plus 10 %: no line below 0, the line
-- discounts add up to discountCents, the VAT adds up to the total, and the order stores the same as the quote.
do $$ declare v jsonb; o jsonb; a jsonb; v_items jsonb; v_p uuid; v_cases integer := 0; v_discounted integer := 0; v_orders integer := 0; v_free uuid;
  v_lower integer := 0; v_half uuid; begin
  perform pt.as_user(null);
  perform setseed(0.5);
  begin
    v_p := pt.bxgy('1+1 Köfte', 1, 1, 100, '{"is_combinable": true, "repeatable": true}'); perform pt.target(v_p, null, '05');
    v_half := pt.bxgy('Pizza → Getränk 50 %', 1, 1, 50, '{"is_combinable": true}'); perform pt.target(v_half, null, '07'); perform pt.reward(v_half, null, '03');
    v_p := pt.bxgy('2 Köfte → Pommes', 2, 1, 100, '{"is_combinable": true}'); perform pt.target(v_p, null, '05'); perform pt.reward(v_p, '08');
    v_free := pt.free('ab 25 € Getränk', 2500, 1, '{"is_combinable": true}'); perform pt.reward(v_free, null, '03');
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10, '{"is_combinable": true}');
    for c in 1 .. 400 loop
      select jsonb_agg(pt.l(p, case when p = '11' then array['0201'] when p = '01' and random() < 0.5 then array['0101'] else '{}' end, 1 + floor(random() * 3)::int))
      into v_items from (select (array['01','03','04','06','07','08','09','10','11'])[1 + floor(random() * 9)::int] p from generate_series(1, 1 + floor(random() * 5)::int)) x;
      v := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_free, pt.p('03'))), v_items);
      assert (v ->> 'ok')::boolean, 'not ok ' || v::text;
      assert (select bool_and((l ->> 'discountCents')::int between 0 and (l ->> 'lineTotalCents')::int) and sum((l ->> 'discountCents')::int) = (v ->> 'discountCents')::int
        from jsonb_array_elements(v -> 'lines') l), 'line discounts ' || v::text;
      assert (v -> 'vatBreakdown' ->> 'grossCents')::int = (v ->> 'totalCents')::int
        and (v ->> 'totalCents')::int = (v ->> 'subtotalCents')::int - (v ->> 'discountCents')::int, 'VAT ' || v::text;
      if exists (select 1 from jsonb_array_elements(v -> 'discounts') d where d ->> 'type' in ('buy_x_get_y', 'free_product')) then v_discounted := v_discounted + 1; end if;
      if c % 20 = 0 and not exists (select 1 from jsonb_array_elements(v_items) i where i ->> 'product_id' = pt.p('11')::text) then
        o := pt.place(pt.t('a'), v_items, jsonb_build_object('rewardChoices', jsonb_build_object(v_free, pt.p('03')), 'expectedTotalCents', (v ->> 'totalCents')::int));
        assert (o ->> 'totalCents')::int = (v ->> 'totalCents')::int and o -> 'vatBreakdown' = v -> 'vatBreakdown'
          and (select array_agg(discount_cents order by discount_cents) from public.order_items where order_id = (o ->> 'orderId')::uuid)
            = (select array_agg(x order by x) from unnest(pt.line_discounts(v)) x),
          'order ' || o::text || ' quote ' || v::text;
        v_orders := v_orders + 1;
      end if;
      if c % 4 = 0 then
        update public.promotions set is_active = false where id = v_half;
        a := pt.quote(pt.t('a'), jsonb_build_object('rewardChoices', jsonb_build_object(v_free, pt.p('03'))), v_items);
        update public.promotions set is_active = true where id = v_half;
        assert (v ->> 'totalCents')::int <= (a ->> 'totalCents')::int, 'with the 50 % ' || v::text || ' without ' || a::text;
        v_lower := v_lower + 1;
      end if;
      v_cases := v_cases + 1;
    end loop;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  assert v_discounted > 150, 'too few carts with a reward: ' || v_discounted;
  assert v_lower = 100, 'carts checked without the 50 %: ' || v_lower;
  raise notice 'PASS BX-12 % generated carts (% with a reward, % placed): no line below 0, line discounts = discountCents, VAT = total, order = quote; % times the 50 %% reward (lowest percent) never raises the total', v_cases, v_discounted, v_orders, v_lower;
end $$;

-- BX-13 two combinable reward promotions on the same drinks ("Pizza kaufen → Getränk 50 %" created first, then "ab 25 €
-- Getränk nach Wahl"): a piece is the reward of one promotion only, and the pieces go to the larger discount first (the
-- free drink takes the cheapest Cola, the 50 % the next), in one line or in two. Non-reward combinables (10 %, a 1 €
-- coupon) stay in the set; adding the 50 % to the free drink and 10 % never raises the total.
do $$ declare v jsonb; w jsonb; v_a uuid; v_p uuid; v_c uuid; v_one jsonb := jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03', '{}', 2));
  v_cola jsonb := jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03'));
  v_thirty jsonb := jsonb_build_array(pt.l('09'), pt.l('07'), pt.l('08', '{}', 4), pt.l('03')); begin
  perform pt.as_user(null);
  begin
    v_a := pt.bxgy('Pizza kaufen → Getränk 50 %', 1, 1, 50, '{"is_combinable": true}'); perform pt.target(v_a, null, '07'); perform pt.reward(v_a, null, '03');
    v_p := pt.free('ab 25 € Getränk nach Wahl', 2500, 1, '{"is_combinable": true}'); perform pt.reward(v_p, null, '03');
    v := pt.quote(pt.t('a'), '{}', v_one);
    assert pt.applied(v) = array['Pizza kaufen → Getränk 50 %', 'ab 25 € Getränk nach Wahl'] and (v ->> 'discountCents')::int = 375
      and pt.line_discounts(v) = '{0,0,375}' and (v ->> 'totalCents')::int = 2725, 'one Cola line of 2 ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 375 and pt.line_discounts(v) = '{0,0,250,125}' and (v ->> 'totalCents')::int = 2725, 'two Cola lines ' || v::text;
    v := pt.quote(pt.t('a'), '{}', v_cola);
    assert (v ->> 'discountCents')::int = 250 and pt.line_discounts(v) = '{0,0,250}' and pt.applied(v) = array['ab 25 € Getränk nach Wahl']
      and pt.reason(v, 'Pizza kaufen → Getränk 50 %') = 'no_discount', 'one Cola: the free drink takes it ' || v::text;
    v_c := pt.promo(pt.t('a'), '1 € Gutschein', 'coupon', 'amount_off', 100, '{"is_combinable": true}'); perform pt.code(v_c, 'EINEURO');
    v := pt.quote(pt.t('a'), '{"couponCode":"EINEURO"}', v_cola);
    assert (v ->> 'discountCents')::int = 350 and (v -> 'coupon' ->> 'applied')::boolean
      and pt.applied(v) = array['ab 25 € Getränk nach Wahl', '1 € Gutschein'], 'one Cola with a 1 € coupon ' || v::text;
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10, '{"is_combinable": true}');
    v := pt.quote(pt.t('a'), '{}', v_thirty);
    assert (v ->> 'subtotalCents')::int = 3000 and (v ->> 'discountCents')::int = 525
      and pt.applied(v) = array['ab 25 € Getränk nach Wahl', '10 %'], '30 € with one Cola, 10 % ' || v::text;
    update public.promotions set is_active = false where id = v_a;
    w := pt.quote(pt.t('a'), '{}', v_thirty);
    assert (w ->> 'discountCents')::int = 525 and (v ->> 'totalCents')::int <= (w ->> 'totalCents')::int, 'without the 50 % ' || w::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-13 combinable rewards on the same drinks: Pizza + 2 Teller + 2 Cola = 27.25 (one Cola free, one half price) in one line or two; one Cola: free (2.50 off), with a 1 € coupon 3.50 off; 30 € with 10 %%: 5.25 off, as without the 50 %%';
end $$;

-- BX-14 offers are self-contained (owner, 24.10.): each buy_x_get_y / free_product applies whenever its own condition is
-- met, also when not combinable; a piece is the trigger or the reward of at most one offer, piece by piece, so the
-- result depends neither on how equal pieces sit in lines nor on the promotion ids.
do $$ declare v jsonb; w jsonb; v_p uuid; v_q uuid; v_ids uuid[] := array['00000000-0000-4000-8000-0000000000a1', 'ffffffff-ffff-4fff-8fff-fffffffffff1']::uuid[];
  v_drinks jsonb := jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('10'), pt.l('03'), pt.l('11', array['0201'])); v_case integer; begin
  perform pt.as_user(null);
  begin
    v_p := pt.bxgy('Pide → Cola gratis', 1, 1); perform pt.target(v_p, '02'); perform pt.reward(v_p, '03');
    v_q := pt.bxgy('2 Köfte → Pommes gratis', 2, 1); perform pt.target(v_q, null, '05'); perform pt.reward(v_q, '08');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('02'), pt.l('03'), pt.l('06', '{}', 2), pt.l('08')));
    assert pt.applied(v) = array['Pide → Cola gratis', '2 Köfte → Pommes gratis'] and (v ->> 'discountCents')::int = 550
      and pt.line_discounts(v) = '{0,250,0,300}', 'Pide → Cola and Köfte → Pommes in one order ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  begin
    v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
    v_q := pt.bxgy('3 Getränke → günstigstes gratis', 2, 1); perform pt.target(v_q, null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03', '{}', 3)));
    w := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03'), pt.l('03'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 250 and (w ->> 'discountCents')::int = 250 and (v ->> 'totalCents')::int = (w ->> 'totalCents')::int,
      '3 Cola in one line ' || v::text || ' or three ' || w::text;
    update public.promotions set is_combinable = true where tenant_id = pt.t('a');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03', '{}', 3)));
    w := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09'), pt.l('06', '{}', 2), pt.l('03'), pt.l('03'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 250 and (w ->> 'discountCents')::int = 250, 'combinable: 3 Cola in one line or three ' || v::text || w::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  for v_case in 1 .. 4 loop
    begin
      v_p := v_ids[1 + v_case / 3]; v_q := v_ids[2 - v_case / 3];
      if v_case % 2 = 1 then
        perform pt.free('ab 25 € Getränk nach Wahl', 2500, 1, jsonb_build_object('id', v_p));
        perform pt.bxgy('3 Getränke → günstigstes gratis', 2, 1, 100, jsonb_build_object('id', v_q));
      else
        perform pt.bxgy('3 Getränke → günstigstes gratis', 2, 1, 100, jsonb_build_object('id', v_q));
        perform pt.free('ab 25 € Getränk nach Wahl', 2500, 1, jsonb_build_object('id', v_p));
      end if;
      perform pt.reward(v_p, null, '03'); perform pt.target(v_q, null, '03');
      v := pt.quote(pt.t('a'), '{}', v_drinks);
      assert (v ->> 'discountCents')::int = 180 and pt.line_discounts(v) = '{0,0,180,0,0}', 'case ' || v_case || ' ' || v::text;
      raise exception using errcode = 'PT000';
    exception when sqlstate 'PT000' then null;
    end;
  end loop;
  -- Pide + Pizza + Teller + one Cola (29.50 €) with the free drink and "Pide → Cola gratis" in both creation orders: one
  -- takes the Cola, the other one asks for one more piece (rewards from the hand-out, never "set aside").
  for v_case in 1 .. 2 loop
    begin
      if v_case = 1 then
        v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
        v_q := pt.bxgy('Pide → Cola gratis', 1, 1); perform pt.target(v_q, '02'); perform pt.reward(v_q, '03');
      else
        v_q := pt.bxgy('Pide → Cola gratis', 1, 1); perform pt.target(v_q, '02'); perform pt.reward(v_q, '03');
        v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
      end if;
      v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('02'), pt.l('09'), pt.l('06'), pt.l('03')));
      assert (v ->> 'discountCents')::int = 250, 'case ' || v_case || ' ' || v::text;
      if v_case = 1 then
        assert pt.applied(v) = array['ab 25 € Getränk nach Wahl'] and pt.reason(v, 'Pide → Cola gratis') = 'no_discount'
          and pt.rewards(v) = '{"ab 25 € Getränk nach Wahl": {"missing": 0, "chosen": null, "applied": true, "products": ["Wasser", "Ayran", "Cola", "Saft"]},
            "Pide → Cola gratis": {"missing": 1, "chosen": null, "applied": false, "products": ["Cola"]}}'::jsonb, 'free drink first ' || v::text;
      else
        assert pt.applied(v) = array['Pide → Cola gratis'] and (pt.rewards(v) -> 'ab 25 € Getränk nach Wahl' ->> 'missing')::int = 1
          and not (pt.rewards(v) -> 'ab 25 € Getränk nach Wahl' ->> 'applied')::boolean, 'Pide offer first ' || v::text;
      end if;
      v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('02'), pt.l('09'), pt.l('06'), pt.l('03', '{}', 2)));
      assert (v ->> 'discountCents')::int = 500 and v -> 'rewards' @> '[{"applied": true}]' and not v -> 'rewards' @> '[{"applied": false}]',
        'case ' || v_case || ' with two Cola both apply ' || v::text;
      raise exception using errcode = 'PT000';
    exception when sqlstate 'PT000' then null;
    end;
  end loop;
  -- A coupon offer that ties with an automatic one gets the piece (coupon first in the hand-out; it is also an option
  -- alone), and the order is placed with it.
  begin
    v_p := pt.free('ab 25 € Getränk nach Wahl', 2500); perform pt.reward(v_p, null, '03');
    v_q := pt.promo(pt.t('a'), 'Pide → Cola gratis', 'coupon', 'buy_x_get_y', null, '{"buy_quantity": 1, "get_quantity": 1, "reward_percent": 100}');
    perform pt.target(v_q, '02'); perform pt.reward(v_q, '03'); perform pt.code(v_q, 'PIDECOLA');
    v := pt.quote(pt.t('a'), '{"couponCode":"PIDECOLA"}', jsonb_build_array(pt.l('02'), pt.l('09'), pt.l('06'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 250 and (v -> 'coupon' ->> 'applied')::boolean and pt.applied(v) = array['Pide → Cola gratis'], 'PIDECOLA ' || v::text;
    assert pt.try_place(pt.t('a'), jsonb_build_array(pt.l('02'), pt.l('09'), pt.l('06'), pt.l('03')), '{"couponCode":"PIDECOLA"}') = 'OK:2700', 'PIDECOLA order';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  -- Two non-combinable offers on the same pizzas: one alone may give more than both together, and it wins.
  begin
    v_p := pt.bxgy('Pizza kaufen → Getränk gratis', 1, 1); perform pt.target(v_p, null, '07'); perform pt.reward(v_p, null, '03');
    v_q := pt.bxgy('Pizza 1 + 1, zweite 50 %', 1, 1, 50); perform pt.target(v_q, null, '07');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09', '{}', 2), pt.l('03')));
    assert (v ->> 'discountCents')::int = 450 and pt.applied(v) = array['Pizza 1 + 1, zweite 50 %'] and pt.line_discounts(v) = '{450,0}', '2 Pizza + Cola ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  -- Known limit (owner, 24.10.): three non-combinable offers competing for the same pieces. The hand-out is greedy and
  -- deterministic: together "Pizza → Getränk" and the free drink tie and the older takes the Cola, so the offers together
  -- give 2.50; "1 + 1" alone gives 4.50 and wins. "1 + 1" with the free drink (7.00) is not tried.
  begin
    v_p := pt.bxgy('Pizza kaufen → Getränk gratis', 1, 1); perform pt.target(v_p, null, '07'); perform pt.reward(v_p, null, '03');
    v_q := pt.bxgy('Pizza 1 + 1, zweite 50 %', 1, 1, 50); perform pt.target(v_q, null, '07');
    perform pt.reward(pt.free('ab 25 € Getränk nach Wahl', 2500), null, '03');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('09', '{}', 2), pt.l('06'), pt.l('03')));
    assert (v ->> 'discountCents')::int = 450 and pt.applied(v) = array['Pizza 1 + 1, zweite 50 %'] and pt.line_discounts(v) = '{450,0,0}'
      and not (pt.rewards(v) -> 'ab 25 € Getränk nach Wahl' ->> 'applied')::boolean, '2 Pizza + Teller + Cola, three offers ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS BX-14 self-contained offers: Pide → Cola and 2 Köfte → Pommes both apply (5.50 off); free drink + "3 Getränke": 3 Cola in one line or three 2.50 off; Pizza + 2 Teller + Wasser + Cola + Saft: Wasser free once (1.80) whatever the ids and creation order; free drink and Pide → Cola on one Cola: one applies, the other asks for one more, in both orders; coupon PIDECOLA wins the tie and is ordered; 2 Pizza: the 1 + 1 alone (4.50), also with the free drink as third offer (greedy, deterministic)';
end $$;
