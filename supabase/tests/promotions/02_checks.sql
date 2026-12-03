-- Promotions and coupons checks (202610231501, docs/AKTIONEN_COUPONS.md). Each block creates its promotions, checks and
-- rolls back (sqlstate PT000), so every block starts from the fixtures; it raises on failure and prints PASS on success.
-- The default cart pt.cart(): two Köfte (15.00 at 7 %) and a Cola (2.50 at 19 %), 17.50 €, pickup, as a guest.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- PR-01 tables, grants and functions: RLS on, clients read only (members by policy), the service role writes; the
-- pieces of the price run are not callable by clients; price_cart stays a stable invoker function.
do $$ declare t text; f text; begin
  foreach t in array array['promotions','promotion_targets','coupon_codes','promotion_redemptions'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), 'RLS off: ' || t;
    assert not has_table_privilege('anon', 'public.' || t, 'select') and not has_table_privilege('anon', 'public.' || t, 'insert'), 'anon: ' || t;
    assert has_table_privilege('authenticated', 'public.' || t, 'select') and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update') and not has_table_privilege('authenticated', 'public.' || t, 'delete'), 'authenticated: ' || t;
    assert has_table_privilege('service_role', 'public.' || t, 'insert') and has_table_privilege('service_role', 'public.' || t, 'update'), 'service_role: ' || t;
  end loop;
  foreach f in array array['public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)', 'public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer,jsonb)',
      'public.cart_promotions_apply(jsonb,integer[],integer)', 'public.promotion_covers(public.promotions,uuid,boolean)',
      'public.product_category_path(uuid,uuid)', 'public.normalize_coupon_code(text)', 'public.normalize_contact_email(text)',
      'public.normalize_contact_phone(text)', 'public.set_order_contact_keys()', 'public.rate_limit_wait(uuid,text,text,text)', 'public.coupon_code_exists(uuid,text)',
      'public.guard_order_item_discount()', 'public.cart_vat_breakdown(jsonb,integer)', 'public.cart_context(jsonb)', 'public.order_discounts(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable by a client: ' || f;
  end loop;
  foreach f in array array['public.quote_cart_v1(uuid,jsonb,jsonb)',
      'public.create_public_order_secure_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)'] loop
    assert has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), 'not public: ' || f;
  end loop;
  assert not has_function_privilege('anon', 'public.create_public_order_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)', 'execute'), 'inner RPC public';
  assert (select provolatile = 's' and not prosecdef from pg_proc where oid = 'public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure), 'price_cart not stable invoker';
  assert (select provolatile = 's' and not prosecdef from pg_proc where oid = 'public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer,jsonb)'::regprocedure), 'cart_promotions not stable invoker';
  assert to_regprocedure('public.price_cart(uuid,uuid,jsonb,jsonb)') is null, 'the 4-argument price_cart is left over';
  raise notice 'PASS PR-01 the four tables have RLS, clients only read them, the service role writes; the price run''s pieces are not callable by clients; price_cart and cart_promotions are stable invoker functions';
end $$;

-- PR-02 constraints: values per type, order types, code format, a code only for a coupon promotion, no link to another
-- tenant's product, category, promotion, code, order or customer; one code per tenant, the same code in two tenants.
do $$ declare v_a uuid; v_b uuid; v_auto uuid; v_state text; v_bad text := ''; v_case text; begin
  begin
    v_a := pt.promo(pt.t('a'), 'A Coupon', 'coupon', 'amount_off', 100);
    v_b := pt.promo(pt.t('b'), 'B Coupon', 'coupon', 'amount_off', 100);
    v_auto := pt.promo(pt.t('a'), 'A Auto', 'automatic', 'percent_off', 10);
    perform pt.code(v_a, 'GLEICH'); perform pt.code(v_b, 'GLEICH');
    foreach v_case in array array[
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 0)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 100.5)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'amount_off', 0)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'free_delivery', null, '{"amount_cents": 100}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, '{"amount_cents": 100}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'buy_x_get_y', null)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'referral', 'percent_off', 10)$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, '{"order_types": ["pickup","table"]}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, '{"order_types": []}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, '{"new_customer_days": 30}')$q$,
        $q$select pt.promo(pt.t('a'), 'x', 'automatic', 'percent_off', 10, jsonb_build_object('starts_at', now(), 'ends_at', now() - interval '1 day'))$q$,
        $q$select pt.promo(pt.t('a'), ' ', 'automatic', 'percent_off', 10)$q$,
        $q$select pt.code('$q$ || v_a || $q$', 'klein')$q$,
        $q$select pt.code('$q$ || v_a || $q$', 'AB')$q$,
        $q$select pt.code('$q$ || v_a || $q$', 'MIT LEER')$q$,
        $q$select pt.code('$q$ || v_a || $q$', 'GLEICH')$q$,
        $q$select pt.code('$q$ || v_auto || $q$', 'AUTOCODE')$q$,
        $q$insert into public.coupon_codes(tenant_id, promotion_id, code) values (pt.t('a'), '$q$ || v_b || $q$', 'FREMD')$q$,
        $q$select pt.target('$q$ || v_a || $q$', '51')$q$,
        $q$select pt.target('$q$ || v_a || $q$', null, '51')$q$,
        $q$insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id) values (pt.t('a'), '$q$ || v_a || $q$', pt.p('01'), pt.c('01'))$q$,
        $q$insert into public.promotion_targets(tenant_id, promotion_id) values (pt.t('a'), '$q$ || v_a || $q$')$q$,
        $q$insert into public.promotion_targets(tenant_id, promotion_id, product_id) values (pt.t('b'), '$q$ || v_a || $q$', pt.p('51'))$q$,
        $q$insert into public.promotion_redemptions(tenant_id, promotion_id, order_id, source, label, promotion_type) values (pt.t('b'), '$q$ || v_a || $q$', 'b2000000-0000-4000-8009-000000000001', 'automatic', 'x', 'amount_off')$q$,
        $q$insert into public.promotion_redemptions(tenant_id, promotion_id, order_id, source, label, promotion_type) values (pt.t('a'), '$q$ || v_a || $q$', 'b2000000-0000-4000-8009-000000000001', 'coupon', 'x', 'amount_off')$q$] loop
      begin
        execute v_case;
        v_bad := v_bad || E'\n accepted: ' || v_case;
      exception when sqlstate '23514' or sqlstate '23503' or sqlstate '23505' or sqlstate '22P02' then null;
      end;
    end loop;
    assert v_bad = '', 'PR-02' || v_bad;
    perform pt.target(v_a, '01'); perform pt.target(v_a, null, '01', true);
    assert (select count(*) from public.coupon_codes where code = 'GLEICH') = 2, 'same code in two tenants';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS PR-02 promotions refuse wrong values, types, triggers, order types and windows; codes are upper case, unique per tenant, only on coupons; nothing links to another tenant';
end $$;

-- PR-03 the types: percent (rounded half up, split by largest remainder), amount (up to the goods it applies to), free
-- delivery (the zone's fee; nothing to take off for pickup or a free zone).
do $$ declare v jsonb; v_p uuid; begin
  begin
    v_p := pt.promo(pt.t('a'), '10 % auf alles', 'automatic', 'percent_off', 10);
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert (v ->> 'ok')::boolean and (v ->> 'subtotalCents')::int = 1750 and (v ->> 'discountCents')::int = 175 and (v ->> 'totalCents')::int = 1575
      and pt.line_discounts(v) = '{150,25}' and pt.applied(v) = '{10 % auf alles}' and v -> 'coupon' = 'null'::jsonb
      and v -> 'discounts' -> 0 ->> 'source' = 'automatic' and v -> 'discounts' -> 0 ->> 'type' = 'percent_off'
      and v -> 'discounts' -> 0 -> 'lines' = '[{"index":0,"discountCents":150},{"index":1,"discountCents":25}]'::jsonb
      and v -> 'vatBreakdown' = '{"rates":[{"rate":7,"grossCents":1350,"netCents":1262,"vatCents":88},{"rate":19,"grossCents":225,"netCents":189,"vatCents":36}],"grossCents":1575,"netCents":1451,"vatCents":124}'::jsonb,
      'percent ' || v::text;
    update public.promotions set percent = 15 where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('04')));
    assert (v ->> 'discountCents')::int = 143 and pt.line_discounts(v) = '{113,30}' and (v ->> 'totalCents')::int = 807, '15 % of 9.50 ' || v::text;
    delete from public.promotions where id = v_p;
    v_p := pt.promo(pt.t('a'), '3 € auf Ayran', 'automatic', 'amount_off', 300);
    perform pt.target(v_p, '04');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('04'), pt.l('01')));
    assert (v ->> 'discountCents')::int = 200 and pt.line_discounts(v) = '{200,0}' and (v ->> 'totalCents')::int = 750
      and (v -> 'vatBreakdown' ->> 'grossCents')::int = 750, 'amount above its goods ' || v::text;
    delete from public.promotions where id = v_p;
    perform pt.promo(pt.t('a'), 'Gratis-Lieferung', 'automatic', 'free_delivery');
    v := pt.quote(pt.t('a'), '{"orderType":"delivery","postalCode":"10115"}', jsonb_build_array(pt.l('01', '{}', 2)));
    assert (v ->> 'deliveryFeeCents')::int = 250 and (v ->> 'deliveryDiscountCents')::int = 250 and (v ->> 'discountCents')::int = 0
      and (v ->> 'totalCents')::int = 1500 and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1500 and pt.line_discounts(v) = '{0}'
      and v -> 'discounts' -> 0 ->> 'deliveryDiscountCents' = '250' and v -> 'discounts' -> 0 -> 'lines' = '[]'::jsonb, 'free delivery ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01', '{}', 2)));
    assert (v ->> 'totalCents')::int = 1500 and pt.reason(v, 'Gratis-Lieferung') = 'no_delivery_fee', 'free delivery on pickup ' || v::text;
    v := pt.quote(pt.t('a'), '{"orderType":"delivery","postalCode":"10119"}', jsonb_build_array(pt.l('01', '{}', 2)));
    assert (v ->> 'totalCents')::int = 1500 and pt.reason(v, 'Gratis-Lieferung') = 'no_delivery_fee', 'free delivery in a free zone ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS PR-03 percent (10 %% of 17.50 = 1.75 split 1.50/0.25; 15 %% of 9.50 = 1.43 rounded half up), amount (3 € on a 2 € Ayran takes 2 €) and free delivery (2.50; nothing on pickup or in a free zone)';
end $$;

-- PR-04 the rules: minimum order, time window, order type, active, unknown codes, product / category (with
-- subcategories) / exclusion filters, menu lines by bundle_rule, reward lines never.
do $$ declare v jsonb; v_p uuid; v_c uuid; begin
  perform pt.as_user(null);
  begin
    v_c := pt.promo(pt.t('a'), 'Ab 20 €', 'coupon', 'amount_off', 300, '{"min_order_cents": 2000}'); perform pt.code(v_c, 'AB20');
    v := pt.quote(pt.t('a'), '{"couponCode":"AB20"}', pt.cart());
    assert v -> 'coupon' = '{"code":"AB20","applied":false,"reason":"min_order","missingCents":250,"label":"Ab 20 €"}'::jsonb
      and (v ->> 'totalCents')::int = 1750 and pt.reason(v, 'Ab 20 €') = 'min_order'
      and (select (n ->> 'missingCents')::int from jsonb_array_elements(v -> 'notApplied') n) = 250, 'min order ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"AB20"}') = 'ERR:coupon_min_order', 'order with a code below its minimum';
    v := pt.quote(pt.t('a'), '{"couponCode":"ab20"}', jsonb_build_array(pt.l('01', '{}', 3), pt.l('03')));
    assert (v -> 'coupon' ->> 'applied')::boolean and (v ->> 'totalCents')::int = 2200, 'min order reached ' || v::text;
    v_c := pt.promo(pt.t('a'), 'Später', 'coupon', 'amount_off', 100, jsonb_build_object('starts_at', now() + interval '1 day')); perform pt.code(v_c, 'SPAETER');
    v_c := pt.promo(pt.t('a'), 'Vorbei', 'coupon', 'amount_off', 100, jsonb_build_object('starts_at', now() - interval '2 days', 'ends_at', now() - interval '1 hour')); perform pt.code(v_c, 'VORBEI');
    v_c := pt.promo(pt.t('a'), 'Nur Lieferung', 'coupon', 'amount_off', 100, '{"order_types": ["delivery"]}'); perform pt.code(v_c, 'LIEFER');
    v_c := pt.promo(pt.t('a'), 'Aus', 'coupon', 'amount_off', 100, '{"is_active": false}'); perform pt.code(v_c, 'AUS');
    v_c := pt.promo(pt.t('a'), 'Code aus', 'coupon', 'amount_off', 100); perform pt.code(v_c, 'CODEAUS'); update public.coupon_codes set is_active = false where code = 'CODEAUS';
    v_c := pt.promo(pt.t('a'), 'Drei Euro', 'coupon', 'amount_off', 300); perform pt.code(v_c, 'DREI');
    perform pt.promo(pt.t('a'), 'Alte Aktion', 'automatic', 'percent_off', 50, jsonb_build_object('starts_at', now() - interval '2 days', 'ends_at', now() - interval '1 hour'));
    perform pt.promo(pt.t('a'), 'Neue Aktion', 'automatic', 'percent_off', 50, jsonb_build_object('starts_at', now() + interval '1 hour'));
    perform pt.promo(pt.t('a'), 'Inaktive Aktion', 'automatic', 'percent_off', 50, '{"is_active": false}');
    assert pt.quote(pt.t('a'), '{"couponCode":"SPAETER"}', pt.cart()) -> 'coupon' ->> 'reason' = 'not_started', 'not started';
    assert pt.quote(pt.t('a'), '{"couponCode":"VORBEI"}', pt.cart()) -> 'coupon' ->> 'reason' = 'expired', 'expired';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"VORBEI"}') = 'ERR:coupon_expired', 'order with an expired code';
    assert pt.quote(pt.t('a'), '{"couponCode":"LIEFER"}', pt.cart()) -> 'coupon' ->> 'reason' = 'order_type', 'order type';
    assert (pt.quote(pt.t('a'), '{"couponCode":"LIEFER","orderType":"delivery","postalCode":"10115"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'delivery code on delivery';
    v := pt.quote(pt.t('a'), '{"couponCode":"AUS"}', pt.cart());
    assert v -> 'coupon' = '{"code":"AUS","applied":false,"reason":"unknown","missingCents":null,"label":null}'::jsonb
      and v -> 'notApplied' = '[]'::jsonb and v -> 'discounts' = '[]'::jsonb, 'inactive promotion ' || v::text;
    assert pt.quote(pt.t('a'), '{"couponCode":"CODEAUS"}', pt.cart()) -> 'coupon' ->> 'reason' = 'unknown', 'inactive code';
    assert pt.quote(pt.t('a'), '{"couponCode":"NOPE"}', pt.cart()) -> 'coupon' ->> 'reason' = 'unknown', 'unknown code';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"NOPE"}') = 'ERR:coupon_unknown', 'order with an unknown code';
    v := pt.quote(pt.t('a'), '{"couponCode":"  d rei "}', pt.cart());
    assert v -> 'coupon' ->> 'code' = 'DREI' and (v -> 'coupon' ->> 'applied')::boolean and (v ->> 'totalCents')::int = 1450, 'normalised code ' || v::text;
    assert pt.quote(pt.t('a'), '{"couponCode":""}', pt.cart()) -> 'coupon' = 'null'::jsonb, 'empty code';
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert v -> 'discounts' = '[]'::jsonb and v -> 'notApplied' = '[]'::jsonb, 'automatic promotions outside their window or inactive are not shown ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  begin
    v_p := pt.promo(pt.t('a'), 'Zehn', 'automatic', 'percent_off', 10);
    perform pt.target(v_p, null, '01');
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('02'), pt.l('03')));
    assert pt.line_discounts(v) = '{75,95,0}', 'category with subcategory ' || v::text;
    perform pt.target(v_p, '02', null, true);
    assert pt.line_discounts(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('02'), pt.l('03')))) = '{75,0,0}', 'excluded product';
    delete from public.promotion_targets where promotion_id = v_p and exclude; perform pt.target(v_p, null, '02', true);
    assert pt.line_discounts(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('02'), pt.l('03')))) = '{75,0,0}', 'excluded subcategory';
    delete from public.promotion_targets where promotion_id = v_p; perform pt.target(v_p, '03');
    assert pt.line_discounts(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('02'), pt.l('03')))) = '{0,0,25}', 'product filter';
    delete from public.promotion_targets where promotion_id = v_p; perform pt.target(v_p, null, '03', true);
    assert pt.line_discounts(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('02'), pt.l('03')))) = '{75,95,0}', 'exclusion only';
    delete from public.promotion_targets where promotion_id = v_p; perform pt.target(v_p, '04');
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.reason(v, 'Zehn') = 'no_eligible_items' and (v ->> 'totalCents')::int = 1750, 'nothing to apply to ' || v::text;
    delete from public.promotion_targets where promotion_id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu(), pt.l('03')));
    assert pt.line_discounts(v) = '{0,25}' and (v ->> 'totalCents')::int = 1375, 'menu excluded ' || v::text;
    update public.promotions set bundle_rule = 'include' where id = v_p;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu(), pt.l('03')));
    assert pt.line_discounts(v) = '{115,25}' and (v ->> 'totalCents')::int = 1260 and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1260, 'menu included ' || v::text;
    update public.promotions set bundle_rule = 'only' where id = v_p;
    assert pt.line_discounts(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu(), pt.l('03')))) = '{115,0}', 'menus only';
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Zehn') = 'no_eligible_items', 'menus only without a menu';
    update public.promotions set bundle_rule = 'exclude' where id = v_p;
    perform pt.target(v_p, '20');
    assert pt.reason(pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu())), 'Zehn') = 'no_eligible_items', 'a menu named as product still needs bundle_rule';
    delete from public.promotion_targets where promotion_id = v_p;
    perform pt.as_user(pt.u('01'));
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01'), pt.l('03', '{}', 1, jsonb_build_object('stamp_card_id', pt.k('01')))));
    assert pt.line_discounts(v) = '{75,0}' and (v ->> 'totalCents')::int = 675, 'reward line ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('03', '{}', 1, jsonb_build_object('stamp_card_id', pt.k('01')))));
    assert pt.reason(v, 'Zehn') = 'no_eligible_items' and (v ->> 'totalCents')::int = 0, 'only a reward line ' || v::text;
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null;
  end;
  raise notice 'PASS PR-04 minimum order (missing 2.50), window, order type, inactive and unknown codes, normalised codes; category filters include subcategories, exclusions win; menus only with bundle_rule include/only; reward lines are never discounted';
end $$;

-- PR-05 the stacking matrix (rules 1-7 of docs/AKTIONEN_COUPONS.md). Default cart 17.50 €.
do $$ declare v jsonb; v_c uuid; begin
  perform pt.as_user(null);
  -- S1 two non-combinable automatic promotions: the larger one.
  begin
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10); perform pt.promo(pt.t('a'), '2 €', 'automatic', 'amount_off', 200);
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(v) = '{2 €}' and (v ->> 'discountCents')::int = 200 and pt.reason(v, '10 %') = 'not_combinable', 'S1 ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S2 a non-combinable one against all combinable ones together (applied one after the other on what is left).
  begin
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10);
    perform pt.promo(pt.t('a'), '5 % kombinierbar', 'automatic', 'percent_off', 5, '{"is_combinable": true}');
    perform pt.promo(pt.t('a'), '1 € kombinierbar', 'automatic', 'amount_off', 100, '{"is_combinable": true}');
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(v) = '{5 % kombinierbar,1 € kombinierbar}' and (v ->> 'discountCents')::int = 188 and pt.line_discounts(v) = '{161,27}'
      and pt.reason(v, '10 %') = 'not_combinable', 'S2 ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S3 combinable automatic plus combinable coupon: both, the coupon after the automatic one.
  begin
    perform pt.promo(pt.t('a'), '5 % kombinierbar', 'automatic', 'percent_off', 5, '{"is_combinable": true}');
    v_c := pt.promo(pt.t('a'), '3 € Gutschein', 'coupon', 'amount_off', 300, '{"is_combinable": true}'); perform pt.code(v_c, 'DREI');
    v := pt.quote(pt.t('a'), '{"couponCode":"DREI"}', pt.cart());
    assert pt.applied(v) = '{5 % kombinierbar,3 € Gutschein}' and (v ->> 'discountCents')::int = 388 and pt.line_discounts(v) = '{332,56}'
      and (v ->> 'totalCents')::int = 1362 and (v -> 'coupon' ->> 'applied')::boolean and v -> 'notApplied' = '[]'::jsonb, 'S3 ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S4 a combinable coupon smaller than a non-combinable automatic one: the automatic one; the order is not refused.
  begin
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10);
    v_c := pt.promo(pt.t('a'), '1 € Gutschein', 'coupon', 'amount_off', 100, '{"is_combinable": true}'); perform pt.code(v_c, 'EINS');
    v := pt.quote(pt.t('a'), '{"couponCode":"EINS"}', pt.cart());
    assert pt.applied(v) = '{10 %}' and v -> 'coupon' ->> 'reason' = 'not_combinable' and not (v -> 'coupon' ->> 'applied')::boolean
      and pt.reason(v, '1 € Gutschein') = 'not_combinable', 'S4 ' || v::text;
    v := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"EINS"}');
    assert (v ->> 'totalCents')::int = 1575 and (v ->> 'discountCents')::int = 175
      and (select array_agg(label) from public.promotion_redemptions where order_id = (v ->> 'orderId')::uuid) = '{10 %}', 'S4 order ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S5 a non-combinable coupon larger than a combinable automatic one: the coupon alone.
  begin
    perform pt.promo(pt.t('a'), '5 % kombinierbar', 'automatic', 'percent_off', 5, '{"is_combinable": true}');
    v_c := pt.promo(pt.t('a'), '3 € allein', 'coupon', 'amount_off', 300); perform pt.code(v_c, 'DREINK');
    v := pt.quote(pt.t('a'), '{"couponCode":"DREINK"}', pt.cart());
    assert pt.applied(v) = '{3 € allein}' and (v ->> 'totalCents')::int = 1450 and pt.reason(v, '5 % kombinierbar') = 'not_combinable', 'S5 ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S6 a tie: the coupon the customer entered.
  begin
    perform pt.promo(pt.t('a'), '1 € Aktion', 'automatic', 'amount_off', 100);
    v_c := pt.promo(pt.t('a'), '1 € Gutschein', 'coupon', 'amount_off', 100, '{"is_combinable": true}'); perform pt.code(v_c, 'EINS');
    v := pt.quote(pt.t('a'), '{"couponCode":"EINS"}', pt.cart());
    assert pt.applied(v) = '{1 € Gutschein}' and pt.reason(v, '1 € Aktion') = 'not_combinable', 'S6 ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S7 free delivery and a percentage, both combinable: both; free delivery in a non-combinable choice stays alone.
  begin
    perform pt.promo(pt.t('a'), 'Gratis-Lieferung', 'automatic', 'free_delivery', null, '{"is_combinable": true}');
    perform pt.promo(pt.t('a'), '5 % kombinierbar', 'automatic', 'percent_off', 5, '{"is_combinable": true}');
    v := pt.quote(pt.t('a'), '{"orderType":"delivery","postalCode":"10115"}', pt.cart());
    assert pt.applied(v) = '{Gratis-Lieferung,5 % kombinierbar}' and (v ->> 'discountCents')::int = 88 and (v ->> 'deliveryDiscountCents')::int = 250
      and (v ->> 'totalCents')::int = 1662 and (v -> 'vatBreakdown' ->> 'grossCents')::int = 1662, 'S7 ' || v::text;
    update public.promotions set is_combinable = false where public_label = 'Gratis-Lieferung';
    v := pt.quote(pt.t('a'), '{"orderType":"delivery","postalCode":"10115"}', pt.cart());
    assert pt.applied(v) = '{Gratis-Lieferung}' and (v ->> 'totalCents')::int = 1750 and pt.reason(v, '5 % kombinierbar') = 'not_combinable', 'S7b ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S8 discounts above the goods: no line below 0, total 0; cash (of an account) allowed, online payment of 0 € refused.
  begin
    perform pt.promo(pt.t('a'), '10 € kombinierbar', 'automatic', 'amount_off', 1000, '{"is_combinable": true}');
    v_c := pt.promo(pt.t('a'), '15 € Gutschein', 'coupon', 'amount_off', 1500, '{"is_combinable": true}'); perform pt.code(v_c, 'VIEL');
    v := pt.quote(pt.t('a'), '{"couponCode":"VIEL"}', pt.cart());
    assert pt.line_discounts(v) = '{1500,250}' and (v ->> 'discountCents')::int = 1750 and (v ->> 'totalCents')::int = 0
      and (v -> 'discounts' -> 0 ->> 'discountCents')::int = 1000 and (v -> 'discounts' -> 1 ->> 'discountCents')::int = 750
      and v -> 'discounts' -> 0 -> 'lines' = '[{"index":0,"discountCents":857},{"index":1,"discountCents":143}]'::jsonb, 'S8 ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"VIEL"}', 'gast@example.invalid', '0151 5550000', 'stripe') = 'ERR:zero_total_online_payment', 'S8 online 0 €';
    perform pt.as_user(pt.u('03')); -- cash needs an account (202611091001)
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"VIEL"}', 'u3@example.invalid', '0151 1000003', 'cash') = 'OK:0', 'S8 cash 0 €';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  -- S9 one code: a list or a too long code is not a context.
  begin
    perform pt.quote(pt.t('a'), '{"couponCode":["A","B"]}', pt.cart());
    raise exception 'S9 a list of codes was accepted';
  exception when sqlstate '22023' then null; end;
  begin
    perform pt.quote(pt.t('a'), jsonb_build_object('couponCode', repeat('A', 65)), pt.cart());
    raise exception 'S9 a 65-character code was accepted';
  exception when sqlstate '22023' then null; end;
  raise notice 'PASS PR-05 stacking matrix: best non-combinable vs all combinable; coupon + automatic only when both combinable (otherwise the larger, ties the coupon, a beaten code does not refuse the order); free delivery stacks; no line below 0, 0 € only for cash; one code';
end $$;

-- PR-06 VAT with discounts: a line's discount is split over its rates; for 400 generated carts (types, filters, menus,
-- options, delivery, code or not) the VAT adds up to the total, line discounts add up to the discount and stay within
-- their line, each discount's lines add up to its amount.
do $$ declare v jsonb; v_items jsonb; v_ctx jsonb; i integer; k integer; v_c uuid; v_lines integer; v_bad text; begin
  begin
    perform pt.promo(pt.t('a'), '10 %', 'automatic', 'percent_off', 10);
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01', array['0101'])));
    assert (v ->> 'discountCents')::int = 85
      and v -> 'vatBreakdown' = '{"rates":[{"rate":7,"grossCents":675,"netCents":631,"vatCents":44},{"rate":19,"grossCents":90,"netCents":76,"vatCents":14}],"grossCents":765,"netCents":707,"vatCents":58}'::jsonb,
      'line with two rates ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    v_c := pt.promo(pt.t('a'), '7,5 % Getränke', 'automatic', 'percent_off', 7.5, '{"is_combinable": true}'); perform pt.target(v_c, null, '03');
    perform pt.promo(pt.t('a'), '1,37 € mit Menüs', 'automatic', 'amount_off', 137, '{"is_combinable": true, "bundle_rule": "include"}');
    perform pt.promo(pt.t('a'), 'Gratis ab 20 €', 'automatic', 'free_delivery', null, '{"is_combinable": true, "min_order_cents": 2000}');
    perform pt.promo(pt.t('a'), '33 % Hauptgerichte', 'automatic', 'percent_off', 33, '{"min_order_cents": 3000}');
    v_c := pt.promo(pt.t('a'), '12,5 % Code', 'coupon', 'percent_off', 12.5, '{"is_combinable": true, "bundle_rule": "include"}'); perform pt.code(v_c, 'ZUFALL');
    perform setseed(0.42);
    for i in 1 .. 400 loop
      select jsonb_agg(case (random() * 5)::int when 0 then pt.l('01', case when random() < 0.5 then array['0101'] else '{}' end, 1 + (random() * 2)::int)
        when 1 then pt.l('02', '{}', 1 + (random() * 2)::int) when 2 then pt.l('03', '{}', 1 + (random() * 3)::int)
        when 3 then pt.l('04', '{}', 1 + (random() * 2)::int) else pt.menu(1 + (random() * 2)::int) end)
      into v_items from generate_series(1, 1 + (random() * 4)::int);
      v_ctx := case when random() < 0.5 then '{"orderType":"delivery","postalCode":"10115"}'::jsonb else '{}'::jsonb end
        || case when random() < 0.5 then '{"couponCode":"ZUFALL"}'::jsonb else '{}'::jsonb end;
      v := pt.quote(pt.t('a'), v_ctx, v_items);
      v_bad := case
        when not (v ->> 'ok')::boolean then 'refused'
        when jsonb_typeof(v -> 'vatBreakdown') <> 'object' then 'no VAT'
        when (v -> 'vatBreakdown' ->> 'grossCents')::int <> (v ->> 'totalCents')::int then 'VAT gross <> total'
        when (v ->> 'totalCents')::int <> (v ->> 'subtotalCents')::int - (v ->> 'discountCents')::int + (v ->> 'deliveryFeeCents')::int - (v ->> 'deliveryDiscountCents')::int then 'total'
        when (v ->> 'totalCents')::int < 0 or (v ->> 'deliveryDiscountCents')::int > (v ->> 'deliveryFeeCents')::int then 'negative'
        when (select sum((l ->> 'discountCents')::int) from jsonb_array_elements(v -> 'lines') l) <> (v ->> 'discountCents')::int then 'line sum'
        when exists (select 1 from jsonb_array_elements(v -> 'lines') l where (l ->> 'discountCents')::int not between 0 and (l ->> 'lineTotalCents')::int) then 'line range'
        when (select coalesce(sum((d ->> 'discountCents')::int), 0) from jsonb_array_elements(v -> 'discounts') d) <> (v ->> 'discountCents')::int then 'discount sum'
        when (select coalesce(sum((d ->> 'deliveryDiscountCents')::int), 0) from jsonb_array_elements(v -> 'discounts') d) <> (v ->> 'deliveryDiscountCents')::int then 'delivery sum'
        when exists (select 1 from jsonb_array_elements(v -> 'discounts') d where (d ->> 'discountCents')::int
          <> (select coalesce(sum((a ->> 'discountCents')::int), 0) from jsonb_array_elements(d -> 'lines') a)) then 'allocation'
        when exists (select 1 from jsonb_array_elements(v -> 'vatBreakdown' -> 'rates') r where (r ->> 'grossCents')::int < 0) then 'rate below 0' end;
      assert v_bad is null, format('PR-06 cart %s: %s%s %s%s %s', i, v_bad, chr(10), v_items, chr(10), v);
      k := coalesce(k, 0) + case when (v ->> 'discountCents')::int > 0 then 1 else 0 end;
    end loop;
    assert k > 300, 'too few discounted carts: ' || k;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-06 VAT with discounts: 0.85 off a 7 %%/19 %% line is split 0.75/0.10; 400 generated carts: VAT = total, lines and allocations add up, no line or rate below 0';
end $$;

-- PR-07 the order stores what the quote showed: line discounts, order discount (goods + delivery), total, VAT, one
-- redemption per discount with label, code, type, amounts and order items. Later changes to promotions and codes do
-- not change it; a used promotion or code cannot be deleted.
do $$ declare q jsonb; v jsonb; v_order uuid; v_ctx jsonb := '{"orderType":"delivery","postalCode":"10115","couponCode":"DREI"}';
  v_items jsonb := jsonb_build_array(pt.l('01', array['0101'], 2), pt.l('03')); v_c uuid; v_auto uuid; v_vat jsonb; v_red jsonb; v_mail jsonb; begin
  perform pt.as_user(null);
  begin
    v_auto := pt.promo(pt.t('a'), '5 % kombinierbar', 'automatic', 'percent_off', 5, '{"is_combinable": true}');
    v_c := pt.promo(pt.t('a'), '3 € Gutschein', 'coupon', 'amount_off', 300, '{"is_combinable": true}'); perform pt.code(v_c, 'DREI');
    perform pt.promo(pt.t('a'), 'Gratis-Lieferung', 'automatic', 'free_delivery', null, '{"is_combinable": true}');
    q := pt.quote(pt.t('a'), v_ctx, v_items);
    v := pt.place(pt.t('a'), v_items, v_ctx, 'gast@example.invalid', '0151 5550000', 'stripe', 'delivery');
    v_order := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = (q ->> 'totalCents')::int and (v ->> 'deliveryFeeCents')::int = 250
      and (v ->> 'discountCents')::int = (q ->> 'discountCents')::int + 250 and v -> 'vatBreakdown' = q -> 'vatBreakdown', 'answer ' || v::text || ' quote ' || q::text;
    assert (select subtotal_cents = (q ->> 'subtotalCents')::int and delivery_fee_cents = 250 and discount_cents = (q ->> 'discountCents')::int + 250
      and total_cents = (q ->> 'totalCents')::int and total_cents = subtotal_cents + delivery_fee_cents - discount_cents from public.orders where id = v_order), 'order amounts';
    assert (select array_agg(discount_cents order by line_total_cents desc) from public.order_items where order_id = v_order) = pt.line_discounts(q), 'line discounts';
    select jsonb_agg(jsonb_build_object('label', label, 'code', code, 'source', source, 'type', promotion_type, 'goods', discount_cents,
      'delivery', delivery_discount_cents, 'codeId', coupon_code_id is not null, 'allocated', (select coalesce(sum((a ->> 'discountCents')::int), 0) from jsonb_array_elements(allocations) a),
      'items', (select bool_and(exists (select 1 from public.order_items i where i.id = (a ->> 'orderItemId')::uuid and i.order_id = v_order)) from jsonb_array_elements(allocations) a))
      order by label) into v_red from public.promotion_redemptions where order_id = v_order and tenant_id = pt.t('a');
    assert v_red = jsonb_build_array(
      jsonb_build_object('label', '3 € Gutschein', 'code', 'DREI', 'source', 'coupon', 'type', 'amount_off', 'goods', 300, 'delivery', 0, 'codeId', true, 'allocated', 300, 'items', true),
      jsonb_build_object('label', '5 % kombinierbar', 'code', null, 'source', 'automatic', 'type', 'percent_off', 'goods', (select (d ->> 'discountCents')::int from jsonb_array_elements(q -> 'discounts') d where d ->> 'label' = '5 % kombinierbar'), 'delivery', 0, 'codeId', false,
        'allocated', (select (d ->> 'discountCents')::int from jsonb_array_elements(q -> 'discounts') d where d ->> 'label' = '5 % kombinierbar'), 'items', true),
      jsonb_build_object('label', 'Gratis-Lieferung', 'code', null, 'source', 'automatic', 'type', 'free_delivery', 'goods', 0, 'delivery', 250, 'codeId', false, 'allocated', 0, 'items', null)),
      'redemptions ' || v_red::text;
    assert pt.applied(q) = '{5 % kombinierbar,Gratis-Lieferung,3 € Gutschein}', 'pipeline order: automatic before the coupon ' || q::text;
    v_vat := public.order_vat_breakdown(v_order);
    assert v_vat = q -> 'vatBreakdown' and (v_vat ->> 'grossCents')::int = (q ->> 'totalCents')::int, 'order VAT ' || v_vat::text;
    update public.promotions set public_label = 'Geändert', percent = case when type = 'percent_off' then 50 end where tenant_id = pt.t('a');
    update public.coupon_codes set is_active = false where tenant_id = pt.t('a');
    assert public.order_vat_breakdown(v_order) = v_vat
      and (select array_agg(label order by label) from public.promotion_redemptions where order_id = v_order) = '{3 € Gutschein,5 % kombinierbar,Gratis-Lieferung}'
      and (select total_cents from public.orders where id = v_order) = (q ->> 'totalCents')::int, 'history changed with the promotion';
    insert into public.order_notification_outbox(tenant_id, order_id, event) values (pt.t('a'), v_order, 'order_paid') on conflict do nothing;
    select public.get_order_notification_payload_v1(n.id, n.dispatch_token) -> 'order' -> 'discounts' into v_mail
    from public.order_notification_outbox n where n.order_id = v_order and n.event = 'order_paid';
    assert v_mail = public.order_discounts(v_order)
      and (select jsonb_agg(jsonb_build_array(d ->> 'label', d ->> 'code')) from jsonb_array_elements(v_mail) d)
        = '[["5 % kombinierbar",null],["Gratis-Lieferung",null],["3 € Gutschein","DREI"]]'::jsonb
      and (select sum((d ->> 'discountCents')::int) from jsonb_array_elements(v_mail) d) = (select discount_cents from public.orders where id = v_order)
      and (select (d ->> 'discountCents')::int from jsonb_array_elements(v_mail) d where d ->> 'label' = 'Gratis-Lieferung') = 250,
      'e-mail discounts: one row per redemption as stored, automatic before the coupon ' || v_mail::text;
    begin
      delete from public.promotions where id = v_auto;
      raise exception 'PR-07 a used promotion was deleted';
    exception when foreign_key_violation then null; end;
    begin
      delete from public.coupon_codes where code = 'DREI' and tenant_id = pt.t('a');
      raise exception 'PR-07 a used code was deleted';
    exception when foreign_key_violation then null; end;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-07 the order stores the quote''s line discounts, discount (goods + 2.50 delivery), total and VAT; three redemptions with label, code, type, amounts and items, which the e-mail payload lists; changing promotions later changes nothing; used promotions and codes cannot be deleted';
end $$;

-- PR-08 usage limits: total (also of one code) and per customer (same account, e-mail or phone in any notation); a
-- cancelled or refunded order gives its use back; an automatic promotion at its limit just stops applying.
do $$ declare v jsonb; v_c uuid; v_first jsonb; begin
  perform pt.as_user(null);
  begin
    v_c := pt.promo(pt.t('a'), 'Einmal', 'coupon', 'amount_off', 100, '{"usage_limit_total": 1}'); perform pt.code(v_c, 'EINMAL');
    v_first := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"EINMAL"}', 'erst@example.invalid', '0151 2000001');
    assert (v_first ->> 'totalCents')::int = 1650, 'first use ' || v_first::text;
    assert pt.quote(pt.t('a'), '{"couponCode":"EINMAL"}', pt.cart()) -> 'coupon' ->> 'reason' = 'usage_limit', 'quote at the limit';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"EINMAL"}', 'zweit@example.invalid', '0151 2000002') = 'ERR:coupon_usage_limit', 'second use';
    update public.orders set status = 'cancelled' where id = (v_first ->> 'orderId')::uuid;
    assert (pt.quote(pt.t('a'), '{"couponCode":"EINMAL"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'cancelled order gives the use back';
    update public.orders set status = 'picked_up', payment_status = 'refunded' where id = (v_first ->> 'orderId')::uuid;
    assert (pt.quote(pt.t('a'), '{"couponCode":"EINMAL"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'refunded order gives the use back';
    update public.orders set payment_status = 'paid' where id = (v_first ->> 'orderId')::uuid;
    assert pt.quote(pt.t('a'), '{"couponCode":"EINMAL"}', pt.cart()) -> 'coupon' ->> 'reason' = 'usage_limit', 'paid order counts';

    v_c := pt.promo(pt.t('a'), 'Pro Kunde', 'coupon', 'amount_off', 100, '{"usage_limit_per_customer": 1}'); perform pt.code(v_c, 'PROKUNDE');
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'kunde@example.invalid', '0151 2345678') = 'OK:1650', 'per customer first';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', ' KUNDE@Example.invalid', '0170 0000001') = 'ERR:coupon_not_available', 'same e-mail';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'anders@example.invalid', '+49 (151) 234-5678') = 'ERR:coupon_not_available', 'same phone';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'anders@example.invalid', '0049 151 2345678') = 'ERR:coupon_not_available', 'same phone 0049';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'neu@example.invalid', '0151 7654321') = 'OK:1650', 'another customer';
    perform pt.as_user(pt.u('02'));
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'u2@example.invalid', '0151 1000002') = 'OK:1650', 'account first';
    assert pt.quote(pt.t('a'), '{"couponCode":"PROKUNDE"}', pt.cart()) -> 'coupon' ->> 'reason' = 'usage_limit_customer', 'account quote';
    perform pt.as_user(pt.u('04'));
    update public.customers set email = 'kunde@example.invalid', phone = '0151 2345678' where id = pt.cu('04');
    v := pt.quote(pt.t('a'), '{"couponCode":"PROKUNDE"}', pt.cart());
    assert (v -> 'coupon' ->> 'applied')::boolean and v -> 'coupon' ->> 'reason' is null and (v ->> 'totalCents')::int = 1650,
      'an account with another person''s e-mail and phone gets the quote as if nobody had redeemed the code ' || v::text;
    perform pt.as_user(pt.u('02'));
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"PROKUNDE"}', 'u2-neu@example.invalid', '0151 1000099') = 'ERR:coupon_not_available', 'same account, new contact data';
    perform pt.as_user(null);
    assert (pt.quote(pt.t('a'), '{"couponCode":"PROKUNDE"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'a guest quote without contact data cannot know';

    v_c := pt.promo(pt.t('a'), 'Serie', 'coupon', 'amount_off', 100); perform pt.code(v_c, 'SERIE-A', 1); perform pt.code(v_c, 'SERIE-B', 1);
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"SERIE-A"}') = 'OK:1650', 'series code A';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"SERIE-A"}', 'x@example.invalid', '0151 3000001') = 'ERR:coupon_usage_limit', 'series code A used';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"SERIE-B"}', 'x@example.invalid', '0151 3000001') = 'OK:1650', 'series code B';

    v_c := pt.promo(pt.t('a'), 'Einmalig', 'coupon', 'amount_off', 100, '{"usage_limit_total": 1, "usage_limit_per_customer": 1}'); perform pt.code(v_c, 'EINMALIG', 1);
    v_first := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"EINMALIG"}', 'karte@example.invalid', '0151 6000001', 'stripe');
    assert (v_first ->> 'totalCents')::int = 1650, 'one-time code paid online ' || v_first::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"EINMALIG"}', 'karte@example.invalid', '0151 6000001', 'stripe') = 'ERR:coupon_usage_limit',
      'a pending online payment holds the use';
    update public.orders set payment_status = 'failed' where id = (v_first ->> 'orderId')::uuid;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"EINMALIG"}', 'karte@example.invalid', '0151 6000001', 'stripe') = 'OK:1650',
      'after a declined card the same customer retries with the same one-time code';

    perform pt.promo(pt.t('a'), 'Erste 1', 'automatic', 'amount_off', 200, '{"usage_limit_total": 1}');
    assert pt.try_place(pt.t('a'), pt.cart()) = 'OK:1550', 'automatic first';
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.reason(v, 'Erste 1') = 'usage_limit' and (v ->> 'totalCents')::int = 1750, 'automatic at its limit ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart()) = 'OK:1750', 'automatic second order is placed without it';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-08 limits: total (and per code) counts orders that are neither cancelled nor refunded and whose payment has not failed (a pending one counts); per customer by account, e-mail or phone (+49/0049/0), refused as coupon_not_available; an automatic promotion at its limit stops applying';
end $$;

-- PR-09 new customers: only with an account; not with an earlier order (account, or a guest order with the same e-mail
-- or phone) unless it was cancelled or refunded; optionally only N days after the customer row.
do $$ declare v jsonb; v_c uuid; begin
  begin
    perform pt.promo(pt.t('a'), 'Neukunden 20 %', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    perform pt.promo(pt.t('a'), 'Neukunden 30 Tage', 'automatic', 'amount_off', 100, '{"audience": "new_customers", "new_customer_days": 30, "is_combinable": true}');
    v_c := pt.promo(pt.t('a'), 'Willkommen', 'coupon', 'amount_off', 500, '{"audience": "new_customers"}'); perform pt.code(v_c, 'WILLKOMMEN');
    perform pt.as_user(null);
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert pt.reason(v, 'Neukunden 20 %') = 'needs_account' and v -> 'coupon' ->> 'reason' = 'needs_account' and (v ->> 'totalCents')::int = 1750, 'guest ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}') = 'ERR:coupon_needs_account', 'guest order with a new-customer code';
    perform pt.as_user(pt.u('01'));
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Neukunden 20 %') = 'not_new_customer', 'U1 ordered before';
    perform pt.as_user(pt.u('03'));
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Neukunden 20 %') = 'not_new_customer', 'U3 ordered as a guest with the same e-mail';
    perform pt.as_user(pt.u('04'));
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(v) = '{Neukunden 20 %}' and pt.reason(v, 'Neukunden 30 Tage') = 'not_new_customer', 'U4 is new, but not within 30 days ' || v::text;
    perform pt.as_user(pt.u('02'));
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert pt.applied(v) = '{Willkommen}' and pt.reason(v, 'Neukunden 20 %') = 'not_combinable' and (v ->> 'totalCents')::int = 1250,
      'U2 is new (its cancelled guest order does not count) ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u2@example.invalid', '0151 1000002') = 'OK:1250', 'U2 first order';
    assert public.list_customer_orders_v1(pt.t('a')) -> 0 -> 'discounts' = '[{"label":"Willkommen","code":"WILLKOMMEN","discountCents":500}]'::jsonb
      and public.list_customer_orders_v1(pt.t('a')) -> 0 ->> 'delivery_fee_cents' = '0',
      'U2''s order list shows the coupon ' || public.list_customer_orders_v1(pt.t('a'))::text;
    perform pt.as_user(pt.u('04'));
    assert (pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'U4 is new';
    update public.customers set email = 'u2@example.invalid', phone = '0151 1000002' where id = pt.cu('04');
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert (v -> 'coupon' ->> 'applied')::boolean and v -> 'coupon' ->> 'reason' is null and (v ->> 'totalCents')::int = 1250,
      'U4 with U2''s e-mail and phone in its account gets the quote as if U2 had never ordered ' || v::text;
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(v) = '{Neukunden 20 %}' and (v ->> 'totalCents')::int = 1400,
      'the automatic new-customer promotion applies to U4 as well ' || v::text;
    update public.customers set email = 'u4@example.invalid', phone = '0151 1000004' where id = pt.cu('04');
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u2@example.invalid', '0151 7000004') = 'ERR:coupon_not_available',
      'an order with U2''s e-mail does not tell that U2 has ordered';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u4-neu@example.invalid', '0151 1000002') = 'ERR:coupon_not_available',
      'an order with U2''s phone does not tell that U2 has ordered';
    perform pt.as_user(pt.u('02'));
    v := pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart());
    assert v -> 'coupon' ->> 'reason' = 'not_new_customer' and pt.reason(v, 'Neukunden 20 %') = 'not_new_customer' and (v ->> 'totalCents')::int = 1750, 'U2 after its order ' || v::text;
    update public.orders set status = 'cancelled' where customer_id = pt.cu('02');
    assert (pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'U2 after cancelling it';
    v := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u2@example.invalid', '0151 1000002', 'stripe');
    assert (v ->> 'totalCents')::int = 1250, 'U2 pays online ' || v::text;
    assert pt.quote(pt.t('a'), '{"couponCode":"WILLKOMMEN"}', pt.cart()) -> 'coupon' ->> 'reason' = 'not_new_customer', 'a pending online payment counts';
    update public.orders set payment_status = 'failed' where id = (v ->> 'orderId')::uuid;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"WILLKOMMEN"}', 'u2@example.invalid', '0151 1000002', 'stripe') = 'OK:1250',
      'after a declined card U2 is still new and retries with the welcome code';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-09 new customers: guests need an account; an earlier order (account or same e-mail as a guest) excludes, a cancelled one or one whose payment failed does not; the order RPC answers coupon_not_available for another person''s contact data and the quote ignores the editable contact data of the account; new_customer_days counts from the customer row';
end $$;

-- PR-10 tenant isolation: a code is found only in its own tenant (the same code in two tenants gives each its own
-- promotion); another tenant's automatic promotions never apply or show.
do $$ declare v jsonb; v_c uuid; begin
  perform pt.as_user(null);
  begin
    v_c := pt.promo(pt.t('a'), 'A Willkommen', 'coupon', 'amount_off', 100); perform pt.code(v_c, 'WELCOME');
    v_c := pt.promo(pt.t('b'), 'B Willkommen', 'coupon', 'percent_off', 50); perform pt.code(v_c, 'WELCOME'); perform pt.code(v_c, 'BONLY');
    perform pt.promo(pt.t('b'), 'B Automatisch', 'automatic', 'percent_off', 30);
    v := pt.quote(pt.t('a'), '{"couponCode":"WELCOME"}', pt.cart());
    assert pt.applied(v) = '{A Willkommen}' and (v ->> 'totalCents')::int = 1650 and v -> 'notApplied' = '[]'::jsonb, 'A with WELCOME ' || v::text;
    assert pt.quote(pt.t('a'), '{"couponCode":"BONLY"}', pt.cart()) -> 'coupon' ->> 'reason' = 'unknown', 'B''s code in A';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"BONLY"}') = 'ERR:coupon_unknown', 'B''s code in an order of A';
    v := pt.quote(pt.t('b'), '{"couponCode":"WELCOME"}', jsonb_build_array(pt.l('51', '{}', 2)));
    assert pt.applied(v) = '{B Willkommen}' and (v ->> 'totalCents')::int = 250 and pt.reason(v, 'B Automatisch') = 'not_combinable', 'B with WELCOME ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-10 tenant isolation: the same code in A and B gives each its own promotion; B''s code is unknown in A (quote and order); B''s automatic promotion never shows in A';
end $$;

-- PR-11 coupon guessing (API requests): 20 unknown codes per network in 10 minutes, then every quote and order with a
-- code is refused (429) even for a valid code; quotes without a code, other networks and valid codes are not counted;
-- an order with an unknown code is counted too (answered 400 coupon_unknown instead of raising).
do $$ declare v_c uuid; begin
  v_c := pt.promo(pt.t('a'), '3 € Gutschein', 'coupon', 'amount_off', 300); perform pt.code(v_c, 'DREI');
end $$;
set role anon;
do $$ declare v jsonb; i integer; begin
  perform pt.as_user(null);
  perform set_config('request.headers', '{"cf-connecting-ip":"198.51.100.1"}', false);
  for i in 1 .. 20 loop
    v := pt.quote(pt.t('a'), jsonb_build_object('couponCode', 'RATE' || i), pt.cart());
    assert v -> 'coupon' ->> 'reason' = 'unknown', 'guess ' || i || ': ' || v::text;
  end loop;
  v := pt.quote(pt.t('a'), '{"couponCode":"DREI"}', pt.cart());
  assert v ->> 'code' = 'rate_limited' and v ->> 'hint' = 'rate_limited' and current_setting('response.status', true) = '429', '21st with a valid code ' || v::text;
  perform set_config('response.status', '', false);
  v := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"DREI"}');
  assert v ->> 'code' = 'rate_limited' and current_setting('response.status', true) = '429', 'order with a code from a blocked network ' || v::text;
  perform set_config('response.status', '', false);
  assert (pt.quote(pt.t('a'), '{}', pt.cart()) ->> 'ok')::boolean, 'a quote without a code';
  perform set_config('request.headers', '{"cf-connecting-ip":"198.51.100.2"}', false);
  for i in 1 .. 25 loop
    assert (pt.quote(pt.t('a'), '{"couponCode":"DREI"}', pt.cart()) -> 'coupon' ->> 'applied')::boolean, 'valid code ' || i;
  end loop;
  perform set_config('request.headers', '{"cf-connecting-ip":"198.51.100.3"}', false);
  for i in 1 .. 19 loop perform pt.quote(pt.t('a'), jsonb_build_object('couponCode', 'RATE' || i), pt.cart()); end loop;
  v := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"NOPE"}');
  assert v = '{"code":"22023","message":"Coupon code does not apply","hint":"coupon_unknown","details":null}'::jsonb
    and current_setting('response.status', true) = '400', 'order with an unknown code ' || v::text;
  perform set_config('response.status', '', false);
  assert pt.quote(pt.t('a'), '{"couponCode":"DREI"}', pt.cart()) ->> 'code' = 'rate_limited', 'the order''s unknown code was counted';
  perform set_config('response.status', '', false);
  perform set_config('request.headers', '', false);
end $$;
reset role;
do $$ begin
  assert (select array_agg(max_hits || '/' || window_seconds order by window_seconds) from public.rate_limit_rules where action = 'coupon_attempt' and tenant_id is null)
    = array['20/600', '100/86400'], 'coupon_attempt rules';
  assert (select sum(denied) from public.rate_limit_denials where action = 'coupon_attempt' and tenant_id = pt.t('a')) >= 1, 'no denial counted';
  delete from public.coupon_codes where tenant_id = pt.t('a'); delete from public.promotions where tenant_id = pt.t('a');
  raise notice 'PASS PR-11 after 20 unknown codes a network gets 429 for every code (quote and order); valid codes and quotes without a code are not counted; an order''s unknown code counts (HTTP 400 coupon_unknown)';
end $$;

-- PR-12 who reads what: owner and staff read their tenant's promotions, targets and codes, kitchen and customers none;
-- redemptions with the order. Members cannot write promotions; an order line's discount is fixed.
do $$ declare v_c uuid; v_b uuid; v jsonb; begin
  v_c := pt.promo(pt.t('a'), 'RLS A', 'coupon', 'amount_off', 100); perform pt.code(v_c, 'RLSA'); perform pt.target(v_c, null, '01');
  v_b := pt.promo(pt.t('b'), 'RLS B', 'coupon', 'amount_off', 100); perform pt.code(v_b, 'RLSB');
  perform pt.as_user(null);
  v := pt.place(pt.t('a'), pt.cart(), '{"couponCode":"RLSA"}');
  assert (v ->> 'totalCents')::int = 1650, 'RLS order ' || v::text;
  create table pt.rls_order as select (v ->> 'orderId')::uuid id;
  grant select on pt.rls_order to authenticated;
end $$;
set role authenticated;
do $$ declare v_counts text; v_order uuid := (select id from pt.rls_order); v_role text; begin
  for v_role in select unnest(array['91','92','93','94','02']) loop
    perform pt.as_user(pt.u(v_role));
    v_counts := concat_ws('/', (select count(*) from public.promotions), (select count(*) from public.promotion_targets),
      (select count(*) from public.coupon_codes), (select count(*) from public.promotion_redemptions));
    assert v_counts = case v_role when '91' then '1/1/1/1' when '92' then '1/1/1/1' when '93' then '0/0/0/1' when '94' then '1/0/1/0' else '0/0/0/0' end,
      'role ' || v_role || ' sees ' || v_counts;
  end loop;
  perform pt.as_user(pt.u('91'));
  begin
    insert into public.promotions(tenant_id, name, public_label, trigger, type, percent) values (pt.t('a'), 'x', 'x', 'automatic', 'percent_off', 10);
    raise exception 'PR-12 owner wrote a promotion';
  exception when insufficient_privilege then null; end;
  insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents, discount_cents)
  values (pt.t('a'), v_order, pt.p('03'), 'Cola', 250, 1, 250, 100);
  assert (select discount_cents from public.order_items where order_id = v_order and product_name = 'Cola' and quantity = 1 and unit_price_cents = 250
    order by created_at desc limit 1) = 0, 'a member''s line got a discount';
  begin
    update public.order_items set discount_cents = 0 where order_id = v_order and discount_cents > 0;
    raise exception 'PR-12 a line discount was changed';
  exception when insufficient_privilege then null; end;
  begin
    update public.orders set discount_cents = 0 where id = v_order;
    raise exception 'PR-12 an order discount was changed';
  exception when insufficient_privilege then null; end;
  perform pt.as_user(null);
end $$;
reset role;
do $$ begin
  raise notice 'PASS PR-12 owner and staff read their promotions, targets and codes; kitchen and customers none; whoever reads the order reads its redemptions; members write no promotion, no line or order discount';
end $$;

-- PR-14 an order never costs more than the shop showed: with expectedTotalCents a higher server total is refused
-- (price_changed, the order's total in the detail), an equal or lower one is placed; without it nothing is checked. The
-- case it is for: the quote applies an automatic new-customer promotion (it ignores the account's phone), the order
-- does not (an earlier guest order with that phone).
do $$ declare v jsonb; v_state text; v_hint text; v_detail text; v_case text; v_bad text := ''; begin
  perform pt.as_user(null);
  begin
    assert pt.try_place(pt.t('a'), pt.cart(), '{"expectedTotalCents": 1749}') = 'ERR:price_changed', 'higher than shown';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"expectedTotalCents": 1750}') = 'OK:1750', 'as shown';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"expectedTotalCents": 1800}') = 'OK:1750', 'lower than shown';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}') = 'OK:1750', 'without expectedTotalCents';
    assert (pt.quote(pt.t('a'), '{"expectedTotalCents": 1}', pt.cart()) ->> 'totalCents')::int = 1750, 'the quote ignores it';
    foreach v_case in array array['{"expectedTotalCents": -1}', '{"expectedTotalCents": 17.5}', '{"expectedTotalCents": "1750"}'] loop
      if pt.try_place(pt.t('a'), pt.cart(), v_case::jsonb) <> 'ERR:cart_context_invalid' then v_bad := v_bad || ' ' || v_case; end if;
    end loop;
    assert v_bad = '', 'accepted:' || v_bad;

    perform pt.promo(pt.t('a'), 'Neukunden 20 %', 'automatic', 'percent_off', 20, '{"audience": "new_customers"}');
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'frueher@example.invalid', '0151 9000004') = 'OK:1750', 'earlier guest order';
    perform pt.as_user(pt.u('04'));
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(v) = '{Neukunden 20 %}' and (v ->> 'totalCents')::int = 1400, 'the quote shows the promotion ' || v::text;
    begin
      perform public.create_public_order_secure_v2(pt.t('a'), '{"name":"Kunde Vier","email":"u4@example.invalid","phone":"0151 9000004"}',
        'pickup', 'cash', null, null, pt.cart(), '{"expectedTotalCents": 1400}');
      raise exception 'PR-14 the order was placed above the shown total';
    exception when sqlstate '22023' then
      get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    end;
    assert v_hint = 'price_changed' and v_detail = '1750', 'refused with the order''s total: ' || coalesce(v_hint, '') || ' ' || coalesce(v_detail, '');
    assert (select count(*) from public.orders where customer_id = pt.cu('04')) = 0, 'no order left behind';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"expectedTotalCents": 1750}', 'u4@example.invalid', '0151 9000004') = 'OK:1750',
      'confirmed at the order''s total';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS PR-14 expectedTotalCents: higher refused (price_changed with the order''s total), equal and lower placed, missing unchecked, invalid refused; a promotion the quote showed but the order does not get is refused, then placed at the confirmed total';
end $$;

-- PR-15 coupons only with a customer account (202611261001, "nur mit Kundenkonto"): a guest gets needs_account in the
-- quote and coupon_needs_account at the order, with any e-mail and phone; signed in, the code applies once per account
-- (the existing per-customer limit); the same coupon without the switch works for guests as before; an automatic
-- promotion cannot have it.
do $$ declare v jsonb; v_c uuid; begin
  begin
    v_c := pt.promo(pt.t('a'), 'Konto 20 %', 'coupon', 'percent_off', 20, '{"requires_account": true, "usage_limit_per_customer": 1}');
    perform pt.code(v_c, 'KONTO20');
    perform pt.as_user(null);
    v := pt.quote(pt.t('a'), '{"couponCode":"KONTO20"}', pt.cart());
    assert v -> 'coupon' ->> 'reason' = 'needs_account' and not (v -> 'coupon' ->> 'applied')::boolean and (v ->> 'totalCents')::int = 1750
      and pt.reason(v, 'Konto 20 %') = 'needs_account', 'guest quote ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"KONTO20"}') = 'ERR:coupon_needs_account', 'guest order';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"KONTO20"}', 'zweit-gast@example.invalid', '0151 5559999') = 'ERR:coupon_needs_account',
      'guest order with other contact data';
    assert not exists (select 1 from public.promotion_redemptions where promotion_id = v_c), 'no redemption for a guest';
    perform pt.as_user(pt.u('04'));
    v := pt.quote(pt.t('a'), '{"couponCode":"KONTO20"}', pt.cart());
    assert (v -> 'coupon' ->> 'applied')::boolean and v -> 'coupon' ->> 'reason' is null and (v ->> 'totalCents')::int = 1400, 'signed in ' || v::text;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"KONTO20"}', 'u4@example.invalid', '0151 1000004') = 'OK:1400', 'signed-in order';
    assert pt.quote(pt.t('a'), '{"couponCode":"KONTO20"}', pt.cart()) -> 'coupon' ->> 'reason' = 'usage_limit_customer', 'once per account';
    assert pt.try_place(pt.t('a'), pt.cart(), '{"couponCode":"KONTO20"}', 'u4-anders@example.invalid', '0151 5558888') = 'ERR:coupon_not_available',
      'the same account a second time, with other contact data';
    perform pt.as_user(null);
    update public.promotions set requires_account = false where id = v_c;
    v := pt.quote(pt.t('a'), '{"couponCode":"KONTO20"}', pt.cart());
    assert (v -> 'coupon' ->> 'applied')::boolean and (v ->> 'totalCents')::int = 1400, 'switched off: a guest redeems it as before ' || v::text;
    begin
      perform pt.promo(pt.t('a'), 'Auto Konto', 'automatic', 'percent_off', 5, '{"requires_account": true}');
      assert false, 'an automatic promotion with requires_account';
    exception when check_violation then null; end;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS PR-15 nur mit Kundenkonto: a guest gets needs_account (quote) and coupon_needs_account (order) with any contact data; signed in the code applies once per account; switched off a guest redeems it; automatic promotions cannot require an account';
end $$;
