-- Extended rewards checks (202610241701 to 202610241703, docs/GUTHABEN_PUNKTE.md): the credit account as step 9 of the
-- price run, the points ledger, promotion priorities and the menu price modes. On the promotions fixtures
-- (supabase/tests/promotions/01_fixtures.sql): the default cart pt.cart() is two Köfte (15.00 at 7 %) and a Cola (2.50
-- at 19 %), 17.50 €; U1 (customer cu01) is a shop account of tenant A; the Köfte Menü (p20) has the slots Köfte and Cola.
-- Each block rolls back (sqlstate PT000) unless it says otherwise; it raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- pt.credit(customer, cents, kind): a row of the credit account (service role, as the database owner here).
create function pt.credit(p_customer text, p_cents integer, p_kind text default 'grant') returns uuid language sql as $$
 insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, note)
 select tenant_id, id, p_kind, p_cents, 'Test' from public.customers where id = pt.cu(p_customer) returning id $$;
-- The applied credit of a quote (its "Guthaben" discount, goods and delivery), or 0.
create function pt.credit_used(p_quote jsonb) returns integer language sql immutable as $$
 select coalesce(sum((d ->> 'discountCents')::int + (d ->> 'deliveryDiscountCents')::int), 0)::int
 from jsonb_array_elements(p_quote -> 'discounts') d where d ->> 'source' = 'credit' $$;
grant execute on all functions in schema pt to anon, authenticated, service_role;

-- ER-01 tables, grants and functions: RLS on both ledgers, clients only read them, the service role writes; the credit
-- helpers of the price run are not callable by clients; the admin RPCs are for members only; price_cart stays a
-- stable invoker function.
do $$ declare t text; f text; begin
  foreach t in array array['customer_credit_entries','customer_point_entries'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass), 'RLS off: ' || t;
    assert not has_table_privilege('anon', 'public.' || t, 'select') and not has_table_privilege('anon', 'public.' || t, 'insert'), 'anon: ' || t;
    assert has_column_privilege('authenticated', 'public.' || t, 'customer_id', 'select') and has_column_privilege('authenticated', 'public.' || t, 'order_id', 'select')
      and not has_column_privilege('authenticated', 'public.' || t, 'note', 'select') and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update') and not has_table_privilege('authenticated', 'public.' || t, 'delete'), 'authenticated: ' || t;
    assert has_table_privilege('service_role', 'public.' || t, 'insert') and has_table_privilege('service_role', 'public.' || t, 'update'), 'service_role: ' || t;
  end loop;
  foreach f in array array['public.customer_credit_balance(uuid,uuid)', 'public.cart_credit(integer,integer[],integer)',
      'public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)', 'public.cart_promotions(uuid,uuid,jsonb,text,text,jsonb,integer,integer,jsonb)',
      'public.menu_selection(jsonb,jsonb)', 'public.product_menu_config(uuid,uuid)', 'public.menu_offer(jsonb,text)', 'public.order_discounts(uuid)',
      'public.promotion_snapshot(uuid)', 'public.product_bundle_snapshot(uuid)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'callable by a client: ' || f;
  end loop;
  foreach f in array array['public.get_customer_credit_v1(uuid)', 'public.set_menu_pricing_v1(uuid,uuid,jsonb,text)'] loop
    assert not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), 'member RPC grants: ' || f;
  end loop;
  assert (select provolatile = 's' and not prosecdef from pg_proc where oid = 'public.price_cart(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure), 'price_cart not stable invoker';
  assert has_function_privilege('anon', 'public.quote_cart_v1(uuid,jsonb,jsonb)', 'execute')
    and has_function_privilege('anon', 'public.get_storefront_promotions_v1(uuid)', 'execute'), 'public RPCs';
  raise notice 'PASS ER-01 credit and points ledgers have RLS, clients only read them (not the internal note), the service role writes; the price run''s pieces stay internal; the admin RPCs are for members; price_cart is a stable invoker function';
end $$;

-- ER-02 constraints: a grant is positive, a redemption negative and tied to an order (one per order), an adjustment
-- either way; nothing points to another tenant's customer or order; points: earn positive, redeem and expiry negative.
do $$ declare v_case text; v_bad text := ''; v_order uuid := 'b2000000-0000-4000-8009-000000000001'; begin
  begin
    perform pt.credit('01', 500); perform pt.credit('01', -200, 'adjustment'); perform pt.credit('01', 200, 'adjustment');
    insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id) values (pt.t('a'), pt.cu('01'), 'redemption', -100, v_order);
    insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'earn', 10), (pt.t('a'), pt.cu('01'), 'redeem', -5),
      (pt.t('a'), pt.cu('01'), 'adjustment', -1), (pt.t('a'), pt.cu('01'), 'expiry', -2);
    foreach v_case in array array[
        $q$select pt.credit('01', -500)$q$,
        $q$select pt.credit('01', 0, 'adjustment')$q$,
        $q$select pt.credit('01', 500, 'refund')$q$,
        $q$select pt.credit('01', 500, 'redemption')$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id) values (pt.t('a'), pt.cu('01'), 'redemption', 100, 'b2000000-0000-4000-8009-000000000001')$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id) values (pt.t('a'), pt.cu('01'), 'redemption', -100, 'b2000000-0000-4000-8009-000000000001')$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id) values (pt.t('a'), pt.cu('01'), 'grant', 100, 'b2000000-0000-4000-8009-000000000001')$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, delivery_cents) values (pt.t('a'), pt.cu('01'), 'grant', 100, 50)$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents) values (pt.t('b'), pt.cu('01'), 'grant', 100)$q$,
        $q$insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents, note) values (pt.t('a'), pt.cu('01'), 'grant', 100, ' ')$q$,
        $q$insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'earn', -1)$q$,
        $q$insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'redeem', 1)$q$,
        $q$insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'expiry', 1)$q$,
        $q$insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'bonus', 1)$q$,
        $q$insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('b'), pt.cu('01'), 'earn', 1)$q$] loop
      begin
        execute v_case;
        v_bad := v_bad || E'\n  accepted: ' || v_case;
      exception when check_violation or foreign_key_violation or unique_violation or not_null_violation then null; end;
    end loop;
    assert v_bad = '', 'ER-02 constraints:' || v_bad;
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 400, 'balance 500 - 200 + 200 - 100';
    assert public.customer_credit_balance(pt.t('b'), pt.cu('01')) = 0 and public.customer_credit_balance(pt.t('a'), pt.cu('02')) = 0, 'other tenant or customer';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-02 credit rows: grant positive, redemption negative with its order (one per order), adjustment either way, notes not blank; points by kind; no link to another tenant';
end $$;

-- ER-03 step 9 in the quote: a customer account's credit pays what is left, shared over the lines by what is left of
-- them (largest remainder), listed as "Guthaben" after the promotions; the VAT adds up to the lower total. A guest has
-- none ("credit": null), a customer without credit has balance 0.
do $$ declare q jsonb; begin
  begin
    perform pt.as_user(pt.u('01'));
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert q -> 'credit' = '{"balanceCents": 0, "appliedCents": 0}'::jsonb and pt.applied(q) = '{}' and (q ->> 'totalCents')::int = 1750, 'no credit yet ' || q::text;
    perform pt.credit('01', 500);
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert (q ->> 'totalCents')::int = 1250 and (q ->> 'discountCents')::int = 500 and (q ->> 'deliveryDiscountCents')::int = 0, 'total ' || q::text;
    assert pt.line_discounts(q) = '{429,71}', 'shares 500 * 1500/1750 and 500 * 250/1750, the cent to the larger remainder: ' || pt.line_discounts(q)::text;
    assert q -> 'credit' = '{"balanceCents": 500, "appliedCents": 500}'::jsonb, 'credit ' || (q -> 'credit')::text;
    assert q -> 'discounts' = '[{"promotionId": null, "source": "credit", "label": "Guthaben", "code": null, "type": "credit", "discountCents": 500,
      "deliveryDiscountCents": 0, "lines": [{"index": 0, "discountCents": 429}, {"index": 1, "discountCents": 71}]}]'::jsonb, 'discounts ' || (q -> 'discounts')::text;
    assert (q -> 'vatBreakdown' ->> 'grossCents')::int = 1250
      and (select (r ->> 'grossCents')::int from jsonb_array_elements(q -> 'vatBreakdown' -> 'rates') r where (r ->> 'rate')::numeric = 7) = 1071
      and (select (r ->> 'grossCents')::int from jsonb_array_elements(q -> 'vatBreakdown' -> 'rates') r where (r ->> 'rate')::numeric = 19) = 179, 'VAT ' || (q -> 'vatBreakdown')::text;
    perform pt.as_user(null);
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert q -> 'credit' = 'null'::jsonb and (q ->> 'totalCents')::int = 1750 and pt.credit_used(q) = 0, 'guest ' || q::text;
    perform pt.as_user(pt.u('02'));
    assert (pt.quote(pt.t('a'), '{}', pt.cart()) ->> 'totalCents')::int = 1750, 'another account has no credit of U1';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-03 the quote takes 5.00 € credit off 17.50 € (4.29 / 0.71 by what is left of the lines), lists it as "Guthaben", the VAT adds up to 12.50 €; guests and other accounts get none';
end $$;

-- ER-04 credit larger than the order: it pays the goods and the delivery fee (by what is left of them) down to 0 €,
-- keeps the rest; after the promotions it pays only what they left; a negative balance pays nothing.
do $$ declare q jsonb; v_auto uuid; begin
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 5000);
    q := pt.quote(pt.t('a'), '{"orderType":"delivery","postalCode":"10115"}', pt.cart());
    assert (q ->> 'totalCents')::int = 0 and (q ->> 'deliveryDiscountCents')::int = 250 and (q ->> 'discountCents')::int = 1750
      and pt.line_discounts(q) = '{1500,250}' and q -> 'credit' = '{"balanceCents": 5000, "appliedCents": 2000}'::jsonb, 'all paid ' || q::text;
    assert (q -> 'vatBreakdown' ->> 'grossCents')::int = 0, 'VAT of 0 € ' || (q -> 'vatBreakdown')::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 500);
    v_auto := pt.promo(pt.t('a'), '10 % auf alles', 'automatic', 'percent_off', 10);
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{10 % auf alles,Guthaben}' and (q ->> 'totalCents')::int = 1075 and pt.line_discounts(q) = '{579,96}'
      and pt.credit_used(q) = 500, 'after the promotion: 150 + 429 and 25 + 71 ' || q::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', -300, 'adjustment');
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert q -> 'credit' = '{"balanceCents": 0, "appliedCents": 0}'::jsonb and (q ->> 'totalCents')::int = 1750, 'negative balance ' || q::text;
    perform pt.credit('01', 200);
    assert pt.credit_used(pt.quote(pt.t('a'), '{}', pt.cart())) = 0, 'still below 0';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS ER-04 50 € credit pays 17.50 € goods and 2.50 € fee down to 0 €; after 10 %% off it pays what is left (10.75 €); a negative balance pays nothing';
end $$;

-- ER-05 the order uses the credit as quoted: line discounts, orders.discount_cents, one redemption row (the whole amount
-- negative, its order items), no promotion redemption, "Guthaben" in order_discounts (e-mail, account), VAT of the
-- order. The balance is 0 afterwards; the next order gets none. Cancelling or refunding gives it back; a failed payment
-- keeps it reserved (it can still be confirmed late, ER-15).
do $$ declare q jsonb; v jsonb; v_order uuid; v_row public.customer_credit_entries; v_status text; begin
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 500);
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    v := pt.place(pt.t('a'), pt.cart(), jsonb_build_object('expectedTotalCents', 1250), 'u1@example.invalid', '0151 1000001');
    v_order := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 1250 and (v ->> 'discountCents')::int = 500 and v -> 'vatBreakdown' = q -> 'vatBreakdown', 'answer ' || v::text;
    assert (select discount_cents = 500 and total_cents = 1250 and customer_id = pt.cu('01') from public.orders where id = v_order), 'order';
    assert (select array_agg(discount_cents order by line_total_cents desc) from public.order_items where order_id = v_order) = '{429,71}', 'line discounts';
    select * into v_row from public.customer_credit_entries where order_id = v_order;
    assert v_row.kind = 'redemption' and v_row.amount_cents = -500 and v_row.delivery_cents = 0 and v_row.customer_id = pt.cu('01')
      and (select sum((a ->> 'discountCents')::int) from jsonb_array_elements(v_row.allocations) a) = 500
      and (select bool_and(exists (select 1 from public.order_items i where i.id = (a ->> 'orderItemId')::uuid and i.order_id = v_order)) from jsonb_array_elements(v_row.allocations) a),
      'redemption row ' || row_to_json(v_row)::text;
    assert not exists (select 1 from public.promotion_redemptions where order_id = v_order), 'no promotion redemption for the credit';
    assert public.order_discounts(v_order) = '[{"label": "Guthaben", "code": null, "discountCents": 500}]'::jsonb, 'order_discounts ' || public.order_discounts(v_order)::text;
    assert public.order_vat_breakdown(v_order) = q -> 'vatBreakdown', 'order VAT';
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'used up';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001') = 'OK:1750', 'the next order gets none';
    assert (select count(*) from public.customer_credit_entries where customer_id = pt.cu('01') and kind = 'redemption') = 1, 'no empty redemption row';
    foreach v_status in array array['cancelled', 'refunded'] loop
      update public.orders set status = (case when v_status = 'cancelled' then 'cancelled' else 'new' end)::public.order_status,
        payment_status = (case v_status when 'refunded' then 'refunded' else 'pending' end)::public.payment_status where id = v_order;
      assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 500, 'given back when ' || v_status;
      assert (pt.quote(pt.t('a'), '{}', pt.cart()) ->> 'totalCents')::int = 1250, 'usable again when ' || v_status;
    end loop;
    update public.orders set status = 'new', payment_status = 'failed' where id = v_order;
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'still reserved when the payment failed';
    update public.orders set status = 'new', payment_status = 'pending' where id = v_order;
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'counts again';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-05 the order uses 5.00 € credit as quoted (lines 4.29 / 0.71, discount, VAT, one redemption row with its items, "Guthaben" in order_discounts); the next order gets none; cancelled or refunded give it back, a failed payment keeps it reserved';
end $$;

-- ER-06 delivery and payment: the credit pays the fee too (its delivery part is stored); an order the credit pays in
-- full cannot be paid online (zero_total_online_payment) and writes nothing; cash works. A total higher than the shop
-- showed (the credit was used up in between) is refused with price_changed.
do $$ declare v jsonb; v_order uuid; v_grant uuid; begin
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 1800);
    v := pt.place(pt.t('a'), pt.cart(), '{"postalCode":"10115"}', 'u1@example.invalid', '0151 1000001', 'cash', 'delivery');
    v_order := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 200 and (v ->> 'deliveryFeeCents')::int = 250 and (v ->> 'discountCents')::int = 1800, 'delivery ' || v::text;
    assert (select amount_cents = -1800 and delivery_cents = 225 from public.customer_credit_entries where order_id = v_order), 'delivery part: 1800 * 250 / 2000';
    assert (public.order_vat_breakdown(v_order) ->> 'grossCents')::int = 200, 'order VAT with the fee part';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 5000);
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001', 'stripe') = 'ERR:zero_total_online_payment', 'online at 0 €';
    assert not exists (select 1 from public.customer_credit_entries where kind = 'redemption'), 'nothing written';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001', 'cash') = 'OK:0', 'cash at 0 €';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    perform pt.as_user(pt.u('01'));
    v_grant := pt.credit('01', 500);
    assert (pt.quote(pt.t('a'), '{}', pt.cart()) ->> 'totalCents')::int = 1250, 'shown with credit';
    delete from public.customer_credit_entries where id = v_grant;
    assert pt.try_place(pt.t('a'), pt.cart(), '{"expectedTotalCents": 1250}', 'u1@example.invalid', '0151 1000001') = 'ERR:price_changed', 'credit gone in between';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  perform pt.as_user(null);
  raise notice 'PASS ER-06 the credit pays the delivery fee too (2.25 € of 18.00 € stored as its delivery part); a 0 € order is refused online and placed in cash; a credit gone since the quote gives price_changed';
end $$;

-- ER-07 who reads the ledgers: owner and staff of the tenant all its rows, a customer the rows of their own account,
-- kitchen, another tenant's owner and other customers none; nobody writes through the API.
do $$ begin
  perform pt.credit('01', 700);
  perform pt.credit('03', 300);
  insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'earn', 10), (pt.t('a'), pt.cu('03'), 'earn', 5);
end $$;
set role authenticated;
do $$ declare v_role text; v_counts text; begin
  for v_role in select unnest(array['91','92','93','94','01','02']) loop
    perform pt.as_user(pt.u(v_role));
    v_counts := concat_ws('/', (select count(*) from public.customer_credit_entries), (select count(*) from public.customer_point_entries));
    assert v_counts = case v_role when '91' then '2/2' when '92' then '2/2' when '01' then '1/1' else '0/0' end, 'role ' || v_role || ' sees ' || v_counts;
  end loop;
  perform pt.as_user(pt.u('91'));
  begin
    insert into public.customer_credit_entries(tenant_id, customer_id, kind, amount_cents) values (pt.t('a'), pt.cu('01'), 'grant', 100);
    raise exception 'ER-07 an owner wrote credit';
  exception when insufficient_privilege then null; end;
  perform pt.as_user(pt.u('01'));
  begin
    update public.customer_credit_entries set amount_cents = 100000;
    raise exception 'ER-07 a customer changed credit';
  exception when insufficient_privilege then null; end;
  perform pt.as_user(null);
end $$;
reset role;
do $$ begin
  raise notice 'PASS ER-07 owner and staff read the tenant''s credit and points rows, a customer only their own; kitchen, other tenants and customers none; no client writes them';
end $$;

-- ER-08 get_customer_credit_v1: owners and admins see every account with a balance (largest first) and the total held;
-- staff, kitchen and other tenants are refused.
set role authenticated;
do $$ declare v jsonb; v_role text; v_state text; begin
  perform pt.as_user(pt.u('91'));
  v := public.get_customer_credit_v1(pt.t('a'));
  assert (v ->> 'totalCents')::int = 1000 and jsonb_array_length(v -> 'accounts') = 2
    and v -> 'accounts' -> 0 ->> 'name' = 'Kunde Eins' and (v -> 'accounts' -> 0 ->> 'balanceCents')::int = 700 and (v -> 'accounts' -> 0 ->> 'entries')::int = 1
    and v -> 'accounts' -> 1 ->> 'name' = 'Kunde Drei', 'owner ' || v::text;
  foreach v_role in array array['92','93','94','01'] loop
    perform pt.as_user(pt.u(v_role));
    begin
      perform public.get_customer_credit_v1(pt.t('a'));
      raise exception 'ER-08 % read the credit', v_role;
    exception when insufficient_privilege then null; end;
  end loop;
  perform pt.as_user(null);
end $$;
reset role;
delete from public.customer_credit_entries; delete from public.customer_point_entries;
do $$ begin
  raise notice 'PASS ER-08 the owner reads every account with credit (7.00 € and 3.00 €, 10.00 € held); staff, kitchen, other tenants and customers are refused';
end $$;

-- ER-09 points are prepared only: rows in the ledger change no quote and no order.
do $$ declare q jsonb; begin
  begin
    perform pt.as_user(pt.u('01'));
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    insert into public.customer_point_entries(tenant_id, customer_id, kind, points) values (pt.t('a'), pt.cu('01'), 'earn', 5000);
    assert pt.quote(pt.t('a'), '{}', pt.cart()) = q, 'points changed the quote';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001') = 'OK:1750', 'points changed the order';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-09 points rows change neither the quote nor the order';
end $$;

-- ER-10 promotion priorities in the price run: of two equal non-combinable discounts the higher priority wins (by
-- default the older one); a larger discount still wins over a higher priority; combinable promotions stack by
-- priority (10 % then 3 € = 4.75 €; 3 € first, then 10 % of the rest = 4.45 €).
do $$ declare q jsonb; v_old uuid; v_new uuid; v_pct uuid; begin
  begin
    v_old := pt.promo(pt.t('a'), 'Alt 3 €', 'automatic', 'amount_off', 300);
    v_new := pt.promo(pt.t('a'), 'Neu 3 €', 'automatic', 'amount_off', 300);
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{Alt 3 €}' and pt.reason(q, 'Neu 3 €') = 'not_combinable', 'default: the older one ' || q::text;
    update public.promotions set priority = 10 where id = v_new;
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{Neu 3 €}' and pt.reason(q, 'Alt 3 €') = 'not_combinable', 'priority 10 wins the tie ' || q::text;
    v_pct := pt.promo(pt.t('a'), '10 % hoch', 'automatic', 'percent_off', 10, '{"priority": 100}');
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{Neu 3 €}' and pt.reason(q, '10 % hoch') = 'not_combinable', 'the larger discount (3.00 > 1.75) beats priority 100 ' || q::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    v_pct := pt.promo(pt.t('a'), '10 % kombi', 'automatic', 'percent_off', 10, '{"is_combinable": true}');
    v_new := pt.promo(pt.t('a'), '3 € kombi', 'automatic', 'amount_off', 300, '{"is_combinable": true}');
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{10 % kombi,3 € kombi}' and (q ->> 'discountCents')::int = 475, 'by age: 10 % then 3 € ' || q::text;
    update public.promotions set priority = 5 where id = v_new;
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{3 € kombi,10 % kombi}' and (q ->> 'discountCents')::int = 445, 'by priority: 3 € then 10 % of 14.50 € ' || q::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  begin
    v_old := pt.promo(pt.t('a'), 'Allein 3 €', 'automatic', 'amount_off', 300);
    v_new := pt.promo(pt.t('a'), 'Kombi 3 €', 'automatic', 'amount_off', 300, '{"is_combinable": true, "priority": 100}');
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{Kombi 3 €}' and pt.reason(q, 'Allein 3 €') = 'not_combinable', 'priority 100 (combinable) wins the tie over the non-combinable choice ' || q::text;
    update public.promotions set priority = 0 where id = v_new;
    update public.promotions set priority = 100 where id = v_old;
    q := pt.quote(pt.t('a'), '{}', pt.cart());
    assert pt.applied(q) = '{Allein 3 €}' and pt.reason(q, 'Kombi 3 €') = 'not_combinable', 'priority 100 (non-combinable) wins the tie ' || q::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-10 priorities: the higher one wins an equal discount (also across choice shapes), a larger discount still wins, combinable promotions stack by priority (4.75 € or 4.45 €)';
end $$;

-- ER-11 the priority in save_promotion_v1 and the shop's order: the owner sets 0 to 100 with the promotion (audited with
-- it, a repeat writes nothing); a get_promotions_v1 row saves back unchanged, without "priority" the priority stays;
-- other values are refused; the shop lists the offers by priority, then as before.
do $$ declare v_a uuid; v_b uuid; begin
  v_a := pt.promo(pt.t('a'), 'Prio A', 'automatic', 'percent_off', 5);
  v_b := pt.promo(pt.t('a'), 'Prio B', 'automatic', 'percent_off', 5, jsonb_build_object('ends_at', now() + interval '2 days'));
  create table pt.prio as select v_a a, v_b b;
  grant select on pt.prio to authenticated;
end $$;
set role authenticated;
do $$ declare v jsonb; p jsonb; v_a uuid := (select a from pt.prio); v_case text; begin
  perform pt.as_user(pt.u('91'));
  assert (select array_agg(x ->> 'label' order by n) from jsonb_array_elements(public.get_storefront_promotions_v1(pt.t('a')) -> 'promotions') with ordinality y(x, n))
    = '{Prio B,Prio A}', 'before: the soonest end first';
  select x into p from jsonb_array_elements(public.get_promotions_v1(pt.t('a')) -> 'promotions') x where (x ->> 'id')::uuid = v_a;
  p := p - 'createdAt' - 'updatedAt' - 'uses' - 'discountCents' - 'deletable' - 'codes';
  assert (p ->> 'priority')::int = 0, 'get_promotions_v1 names the priority ' || p::text;
  v := public.save_promotion_v1(pt.t('a'), p || '{"priority": 40}', 'admin_ui');
  assert (select (x ->> 'priority')::int from jsonb_array_elements(v -> 'promotions') x where (x ->> 'id')::uuid = v_a) = 40, 'answer ' || v::text;
  perform public.save_promotion_v1(pt.t('a'), p || '{"priority": 40}', 'admin_ui');
  v := public.save_promotion_v1(pt.t('a'), p - 'priority', 'admin_ui');
  assert (select (x ->> 'priority')::int from jsonb_array_elements(v -> 'promotions') x where (x ->> 'id')::uuid = v_a) = 40, 'absent keeps it';
  assert (select array_agg(x ->> 'label' order by n) from jsonb_array_elements(public.get_storefront_promotions_v1(pt.t('a')) -> 'promotions') with ordinality y(x, n))
    = '{Prio A,Prio B}', 'after: the higher priority first';
  foreach v_case in array array['-1', '101', '1.5', '"5"'] loop
    begin
      perform public.save_promotion_v1(pt.t('a'), p || jsonb_build_object('priority', v_case::jsonb), 'admin_ui');
      raise exception 'ER-11 priority % accepted', v_case;
    exception when sqlstate '22023' then null; end;
  end loop;
  v := public.save_promotion_v1(pt.t('a'), (p - 'id') || '{"name": "Prio neu", "publicLabel": "Prio neu"}', 'admin_ui');
  assert (select (x ->> 'priority')::int from jsonb_array_elements(v -> 'promotions') x where (x ->> 'id')::uuid = (v ->> 'savedId')::uuid) = 0, 'a new one without it: 0';
  perform pt.as_user(null);
end $$;
reset role;
do $$ declare v_a uuid := (select a from pt.prio); begin
  assert (select count(*) from public.tenant_admin_audit_events where target = v_a::text and action = 'promotion.updated') = 1, 'one audit event';
  assert (select (previous ->> 'priority')::int = 0 and (next ->> 'priority')::int = 40 from public.tenant_admin_audit_events
    where target = v_a::text and action = 'promotion.updated'), 'audit before and after';
  delete from public.tenant_admin_audit_events where action like 'promotion.%';
  delete from public.promotions where tenant_id = pt.t('a');
  drop table pt.prio;
  raise notice 'PASS ER-11 the owner saves a priority with the promotion (audited once, a repeat writes nothing), a get_promotions_v1 row saves back, without it the priority stays; out-of-range values are refused; the shop lists offers by it';
end $$;

-- ER-12 menu price modes: the owner switches the Köfte Menü (Köfte 7.50 + Cola 2.50) to "sum minus 10 %" (9.00 €) and
-- "sum minus 1.50 €" (8.50 €) and back (11.50 €), audited as bundle.updated; in a sum mode a slot surcharge does not
-- apply; the quote, the order (components' shares and VAT) and the shop's offer use the mode. Invalid values, staff
-- and other tenants are refused.
do $$ begin
  update public.product_option_group_items set price_override_cents = 50 where id = pt.i('1201');
end $$;
set role authenticated;
do $$ declare v jsonb; q jsonb; v_case text; v_menu uuid := pt.p('20'); begin
  perform pt.as_user(pt.u('91'));
  q := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu()));
  assert (q -> 'lines' -> 0 ->> 'unitPriceCents')::int = 1200, 'fixed: 11.50 + Cola surcharge 0.50 ' || q::text;
  v := public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "sum_minus_percent", "percent": 10}', 'admin_ui');
  assert v = jsonb_build_object('productId', v_menu, 'pricingMode', 'sum_minus_percent', 'pricingPercent', 10, 'pricingAmountCents', null), 'answer ' || v::text;
  q := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu()));
  assert (q -> 'lines' -> 0 ->> 'unitPriceCents')::int = 900, 'sum - 10 %: no surcharge ' || q::text;
  assert (select array_agg((o ->> 'included_cents')::int order by n) from jsonb_array_elements(q -> 'lines' -> 0 -> 'options') with ordinality x(o, n)) = '{675,225}'
    and (select bool_and((o ->> 'price_delta_cents')::int = 0) from jsonb_array_elements(q -> 'lines' -> 0 -> 'options') o), 'shares ' || (q -> 'lines' -> 0 -> 'options')::text;
  assert (q -> 'vatBreakdown' ->> 'grossCents')::int = 900, 'VAT';
  v := public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "sum_minus_amount", "amountCents": 150, "percent": null}', 'admin_ui');
  assert (pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu())) -> 'lines' -> 0 ->> 'unitPriceCents')::int = 850, 'sum - 1.50 €';
  perform public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "sum_minus_amount", "amountCents": 150}', 'admin_ui');
  foreach v_case in array array['{"mode": "sum_minus_percent"}', '{"mode": "sum_minus_percent", "percent": 0}', '{"mode": "sum_minus_percent", "percent": 100.5}',
      '{"mode": "sum_minus_percent", "percent": 12.345}', '{"mode": "sum_minus_percent", "percent": 10, "amountCents": 100}', '{"mode": "sum_minus_amount", "amountCents": 0}',
      '{"mode": "sum_minus_amount", "amountCents": 1.5}', '{"mode": "sum_minus_amount", "amountCents": 100001}', '{"mode": "fixed_plus_surcharges", "percent": 10}',
      '{"mode": "free"}', '{"mode": "sum_minus_percent", "percent": "10"}', '{"mode": "fixed_plus_surcharges", "extra": 1}', '[]', 'null'] loop
    begin
      perform public.set_menu_pricing_v1(pt.t('a'), v_menu, v_case::jsonb, 'admin_ui');
      raise exception 'ER-12 accepted %', v_case;
    exception when sqlstate '22023' then null; end;
  end loop;
  begin perform public.set_menu_pricing_v1(pt.t('a'), pt.p('01'), '{"mode": "fixed_plus_surcharges"}', 'admin_ui'); raise exception 'ER-12 a product that is no menu';
  exception when sqlstate 'P0002' then null; end;
  perform pt.as_user(pt.u('92'));
  begin perform public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "fixed_plus_surcharges"}', 'admin_ui'); raise exception 'ER-12 staff set the price mode';
  exception when insufficient_privilege then null; end;
  perform pt.as_user(pt.u('94'));
  begin perform public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "fixed_plus_surcharges"}', 'admin_ui'); raise exception 'ER-12 another tenant set the price mode';
  exception when insufficient_privilege then null; end;
  begin perform public.set_menu_pricing_v1(pt.t('b'), v_menu, '{"mode": "fixed_plus_surcharges"}', 'admin_ui'); raise exception 'ER-12 found another tenant''s menu';
  exception when sqlstate 'P0002' then null; end;
  perform pt.as_user(pt.u('91'));
  perform public.set_menu_pricing_v1(pt.t('a'), v_menu, '{"mode": "sum_minus_percent", "percent": 10}', 'admin_ui');
  perform pt.as_user(null);
end $$;
reset role;
do $$ declare v jsonb; v_order uuid; v_offer jsonb; v_audit text[]; begin
  -- The order and the shop's offer in the mode "sum minus 10 %".
  perform pt.as_user(null);
  v := pt.place(pt.t('a'), jsonb_build_array(pt.menu()));
  v_order := (v ->> 'orderId')::uuid;
  assert (v ->> 'totalCents')::int = 900 and (public.order_vat_breakdown(v_order) ->> 'grossCents')::int = 900, 'order ' || v::text;
  assert (select sum((o ->> 'included_cents')::int) from public.order_items i cross join lateral jsonb_array_elements(i.options) o where i.order_id = v_order) = 900, 'stored shares';
  select m -> 'offer' into v_offer from jsonb_array_elements(public.get_storefront_menus_v1(pt.t('a'))) m where (m ->> 'productId')::uuid = pt.p('20');
  assert (v_offer ->> 'priceCents')::int = 900 and (v_offer ->> 'singleCents')::int = 1000 and (v_offer ->> 'savingsCents')::int = 100, 'offer ' || v_offer::text;
  assert (select cfg -> 'slots' -> 'items' from (select public.product_menu_config(pt.t('a'), pt.p('20')) cfg) x)
    @> '[{"chargeCents": 0}]'::jsonb and not exists (select 1 from jsonb_array_elements(public.product_menu_config(pt.t('a'), pt.p('20')) -> 'slots' -> 'items') i
      where (i ->> 'chargeCents')::int <> 0), 'the config sends no slot surcharge in a sum mode';
  -- One event per change (same transaction, so compared as a set): percent, amount, percent again; the repeat wrote none.
  select array_agg(x order by x) into v_audit from (select coalesce(next ->> 'pricingMode', '') || ':' || coalesce(next ->> 'pricingPercent', next ->> 'pricingAmountCents', '') x
    from public.tenant_admin_audit_events where target = pt.p('20')::text and action = 'bundle.updated') e;
  assert v_audit = '{sum_minus_amount:150,sum_minus_percent:10.00,sum_minus_percent:10.00}', 'audit ' || v_audit::text;
  -- Back to the fixed price: the surcharge applies again.
  update public.product_bundles set pricing_mode = 'fixed_plus_surcharges', pricing_percent = null where product_id = pt.p('20');
  assert (pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu())) -> 'lines' -> 0 ->> 'unitPriceCents')::int = 1200, 'fixed again';
  begin
    update public.product_bundles set pricing_mode = 'sum_minus_amount' where product_id = pt.p('20');
    raise exception 'ER-12 a sum mode without its amount';
  exception when check_violation then null; end;
  delete from public.tenant_admin_audit_events where target = pt.p('20')::text;
  update public.product_option_group_items set price_override_cents = null where id = pt.i('1201');
  raise notice 'PASS ER-12 the menu costs 12.00 € fixed, 9.00 € as sum - 10 %% and 8.50 € as sum - 1.50 € (no slot surcharge); quote, order, shares and the shop''s offer follow; audited; 14 invalid values, staff and other tenants refused';
end $$;

-- ER-13 a menu as loyalty reward waives the menu price in a sum mode too (it costs only its options), like the fixed
-- mode.
do $$ declare q jsonb; begin
  begin
    insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id, is_active, created_at)
    values (pt.k('02'), pt.t('a'), 'Menü-Karte', 2, pt.p('20'), true, now() - interval '1 day');
    insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id) values (pt.t('a'), pt.k('02'), pt.p('01'));
    update public.product_bundles set pricing_mode = 'sum_minus_amount', pricing_amount_cents = 100 where product_id = pt.p('20');
    perform pt.as_user(pt.u('01'));
    q := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.menu() || jsonb_build_object('stamp_card_id', pt.k('02'))));
    assert q ->> 'ok' = 'true' and (q -> 'lines' -> 0 ->> 'unitPriceCents')::int = 0 and (q ->> 'totalCents')::int = 0, 'reward menu ' || q::text;
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-13 a menu reward costs 0 € in a sum mode as in the fixed mode';
end $$;

-- ER-15 a failed online payment confirmed late never spends the credit twice: an order pays 5.00 € with credit by
-- Stripe, the payment fails (the credit stays reserved), a second order gets no credit, the payment is then confirmed
-- late (apply_checkout_event_v2): the balance stays 0, never below, and the late payment alert is raised. Only the
-- order's cancellation (also the expiry of an unpaid order) gives the credit back.
do $$ declare v jsonb; v_order uuid; v_attempt uuid; begin
  begin
    perform pt.as_user(pt.u('01'));
    perform pt.credit('01', 500);
    v := pt.place(pt.t('a'), pt.cart(), jsonb_build_object('expectedTotalCents', 1250), 'u1@example.invalid', '0151 1000001', 'stripe');
    v_order := (v ->> 'orderId')::uuid;
    assert (v ->> 'totalCents')::int = 1250 and public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'first order uses the credit ' || v::text;
    insert into public.checkout_attempts(order_id, tenant_id, provider, status, amount_cents, currency, provider_account, provider_reference)
    values (v_order, pt.t('a'), 'stripe', 'ready', 1250, 'EUR', 'acct_er15', 'cs_er15') returning id into v_attempt;
    assert public.apply_checkout_event_v2('stripe', 'acct_er15', 'evt_er15_failed', 'cs_er15', 1250, 'eur', 'failed', 'webhook'), 'failed event';
    assert (select payment_status = 'failed' from public.orders where id = v_order), 'payment failed';
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'still reserved after the failed payment';
    assert pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001') = 'OK:1750', 'the second order gets no credit';
    assert public.apply_checkout_event_v2('stripe', 'acct_er15', 'evt_er15_paid', 'cs_er15', 1250, 'eur', 'paid', 'webhook'), 'late paid event';
    assert (select payment_status = 'paid' and payment_late_confirmed_at is not null from public.orders where id = v_order), 'confirmed late';
    assert exists (select 1 from public.order_payment_alert_events where order_id = v_order and alert = 'payment_late_confirmed'), 'late payment alert';
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 0, 'never below 0 after the late payment';
    assert (select count(*) from public.customer_credit_entries where customer_id = pt.cu('01') and kind = 'redemption') = 1, 'one redemption';
    update public.orders set status = 'cancelled' where id = v_order;
    assert public.customer_credit_balance(pt.t('a'), pt.cu('01')) = 500, 'given back when cancelled';
    perform pt.as_user(null);
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS ER-15 a failed payment keeps 5.00 € credit reserved: the second order pays 17.50 €, the late confirmation leaves the balance at 0 € and raises the late payment alert; a cancellation gives it back';
end $$;
