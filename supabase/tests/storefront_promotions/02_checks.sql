-- Offers in the shop (202610231901, docs/AKTIONEN_COUPONS.md "Im Shop"), on the fixtures of ../promotions. Each block
-- creates its promotions, checks and rolls back (sqlstate PT000), so every block starts from the fixtures; it raises on
-- failure and prints PASS on success. pt.offers(tenant): the labels get_storefront_promotions_v1 lists, in its order.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create function pt.offers(p_tenant uuid) returns text[] language sql as $$
  select coalesce(array_agg(o ->> 'label' order by n), '{}')
  from jsonb_array_elements(public.get_storefront_promotions_v1(p_tenant) -> 'promotions') with ordinality x(o, n) $$;
create function pt.offer(p_tenant uuid, p_label text) returns jsonb language sql as $$
  select o from jsonb_array_elements(public.get_storefront_promotions_v1(p_tenant) -> 'promotions') o where o ->> 'label' = p_label $$;
grant execute on function pt.offers(uuid), pt.offer(uuid, text) to anon, authenticated, service_role;

-- SP-01 the function: callable by the shop (anon and signed in), stable, security definer with a fixed search path;
-- the promotion tables stay closed to anon.
do $$ begin
  assert has_function_privilege('anon', 'public.get_storefront_promotions_v1(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.get_storefront_promotions_v1(uuid)', 'execute'), 'not public';
  assert (select provolatile = 's' and prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc
    where oid = 'public.get_storefront_promotions_v1(uuid)'::regprocedure), 'not stable security definer';
  assert not has_table_privilege('anon', 'public.promotions', 'select') and not has_table_privilege('anon', 'public.promotion_targets', 'select'), 'anon reads promotions';
  raise notice 'PASS SP-01 get_storefront_promotions_v1 is callable by anon and authenticated, stable security definer; the promotion tables stay closed to anon';
end $$;

-- SP-02 what is listed: running automatic promotions only, the soonest end first, then the oldest. Not: coupons,
-- inactive, not started, expired, another tenant's; nothing for an inactive tenant.
do $$ declare v jsonb; begin
  begin
    perform pt.promo(pt.t('a'), 'Immer 10 %', 'automatic', 'percent_off', 10);
    perform pt.promo(pt.t('a'), 'Bald vorbei', 'automatic', 'amount_off', 200, jsonb_build_object('ends_at', now() + interval '2 hours'));
    perform pt.promo(pt.t('a'), 'Woche', 'automatic', 'free_delivery', null, jsonb_build_object('starts_at', now() - interval '1 day', 'ends_at', now() + interval '7 days'));
    perform pt.promo(pt.t('a'), 'Später 5 %', 'automatic', 'percent_off', 5);
    perform pt.code(pt.promo(pt.t('a'), 'Geheim', 'coupon', 'percent_off', 50), 'GEHEIM');
    perform pt.promo(pt.t('a'), 'Aus', 'automatic', 'percent_off', 20, '{"is_active": false}');
    perform pt.promo(pt.t('a'), 'Noch nicht', 'automatic', 'percent_off', 20, jsonb_build_object('starts_at', now() + interval '1 hour'));
    perform pt.promo(pt.t('a'), 'Vorbei', 'automatic', 'percent_off', 20, jsonb_build_object('starts_at', now() - interval '2 days', 'ends_at', now() - interval '1 second'));
    perform pt.promo(pt.t('b'), 'B Aktion', 'automatic', 'percent_off', 30);
    assert pt.offers(pt.t('a')) = '{Bald vorbei,Woche,Immer 10 %,Später 5 %}', 'A lists ' || pt.offers(pt.t('a'))::text;
    assert pt.offers(pt.t('b')) = '{B Aktion}', 'B lists ' || pt.offers(pt.t('b'))::text;
    v := public.get_storefront_promotions_v1(pt.t('a'));
    assert (v ->> 'now')::timestamptz = now(), 'server time ' || v::text;
    assert pt.offers(gen_random_uuid()) = '{}', 'unknown tenant';
    update public.tenants set is_active = false where id = pt.t('a');
    assert pt.offers(pt.t('a')) = '{}', 'inactive tenant lists ' || pt.offers(pt.t('a'))::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS SP-02 only running automatic promotions of the tenant, soonest end first then oldest; no coupons, inactive, not started, expired or other tenants'' promotions; nothing for an inactive tenant';
end $$;

-- SP-03 what an offer says: label (never the internal name), value, minimum order, window, order types, new customers,
-- menu rule and the product and category filters by name; no codes, limits or ids of targets.
do $$ declare v jsonb; v_id uuid; begin
  begin
    v_id := pt.promo(pt.t('a'), 'Getränke 20 %', 'automatic', 'percent_off', 20, jsonb_build_object('name', 'intern: Sommer-Test',
      'min_order_cents', 2000, 'ends_at', '2099-01-01T00:00:00Z', 'order_types', '{delivery}'::text[], 'audience', 'new_customers',
      'bundle_rule', 'include', 'usage_limit_total', 100, 'usage_limit_per_customer', 1, 'is_combinable', true));
    perform pt.target(v_id, null, '03'); perform pt.target(v_id, '05'); perform pt.target(v_id, '04', null, true);
    v := pt.offer(pt.t('a'), 'Getränke 20 %');
    assert v = jsonb_build_object('id', v_id, 'label', 'Getränke 20 %', 'type', 'percent_off', 'percent', 20.00, 'amountCents', null,
      'minOrderCents', 2000, 'startsAt', null, 'endsAt', '2099-01-01T00:00:00+00:00', 'orderTypes', '["delivery"]'::jsonb,
      'newCustomersOnly', true, 'bundleRule', 'include', 'buyQuantity', null, 'getQuantity', null, 'rewardPercent', null, 'repeatable', false,
      'includes', '[{"kind":"category","name":"Getränke"},{"kind":"product","name":"Käse"}]'::jsonb,
      'excludes', '[{"kind":"product","name":"Ayran"}]'::jsonb, 'rewards', '[]'::jsonb), 'offer ' || v::text;
    assert public.get_storefront_promotions_v1(pt.t('a'))::text not like '%intern%', 'internal name shown';
    perform pt.promo(pt.t('a'), '3 € auf alles', 'automatic', 'amount_off', 300);
    v := pt.offer(pt.t('a'), '3 € auf alles');
    assert v ->> 'amountCents' = '300' and v -> 'percent' = 'null'::jsonb and v -> 'includes' = '[]'::jsonb and v -> 'excludes' = '[]'::jsonb
      and v -> 'orderTypes' = '["pickup","delivery"]'::jsonb and not (v ->> 'newCustomersOnly')::boolean and v ->> 'bundleRule' = 'exclude', 'plain offer ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS SP-03 an offer carries label, value, minimum order, window, order types, new customers, menu rule and filters by name; never the internal name, codes or limits';
end $$;

-- SP-04 used up: an automatic promotion at its total limit disappears from the shop as it stops applying; a cancelled
-- order gives the use back and the offer returns.
do $$ declare v jsonb; begin
  perform pt.as_user(null);
  begin
    perform pt.promo(pt.t('a'), 'Erster Kunde', 'automatic', 'amount_off', 100, '{"usage_limit_total": 1}');
    assert pt.offers(pt.t('a')) = '{Erster Kunde}', 'before the first use';
    v := pt.place(pt.t('a'), pt.cart(), '{}', 'erst@example.invalid', '0151 3000001');
    assert (v ->> 'totalCents')::int = 1650, 'first order ' || v::text;
    assert pt.offers(pt.t('a')) = '{}', 'used up but listed';
    assert pt.reason(pt.quote(pt.t('a'), '{}', pt.cart()), 'Erster Kunde') = 'usage_limit', 'quote at the limit';
    update public.orders set status = 'cancelled' where id = (v ->> 'orderId')::uuid;
    assert pt.offers(pt.t('a')) = '{Erster Kunde}', 'cancelled order gives the use back';
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS SP-04 a promotion at its total limit leaves the shop as it stops applying; a cancelled order brings it back';
end $$;

-- SP-05 the gap to the next minimum ("Noch 3,50 € bis ..."): the quote names it in notApplied (min_order, missingCents)
-- for the same promotion the shop lists; reached, it applies.
do $$ declare v jsonb; v_id uuid; begin
  perform pt.as_user(null);
  begin
    v_id := pt.promo(pt.t('a'), 'Gratis-Getränk ab 21 €', 'automatic', 'amount_off', 250, '{"min_order_cents": 2100}');
    assert (pt.offer(pt.t('a'), 'Gratis-Getränk ab 21 €') ->> 'minOrderCents')::int = 2100, 'listed minimum';
    v := pt.quote(pt.t('a'), '{}', pt.cart());
    assert v -> 'notApplied' = jsonb_build_array(jsonb_build_object('promotionId', v_id, 'source', 'automatic', 'label', 'Gratis-Getränk ab 21 €',
      'code', null, 'reason', 'min_order', 'missingCents', 350)), 'gap ' || v::text;
    v := pt.quote(pt.t('a'), '{}', jsonb_build_array(pt.l('01', '{}', 2), pt.l('03'), pt.l('04', '{}', 2)));
    assert pt.applied(v) = '{Gratis-Getränk ab 21 €}' and (v ->> 'totalCents')::int = 1900, 'reached ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS SP-05 the quote names the gap to a listed promotion''s minimum (notApplied min_order, missingCents 350 for 17.50 of 21.00); reached, it applies';
end $$;

-- SP-06 called as the shop: anon and a signed-in customer get the same list through the API roles.
do $$ begin perform pt.promo(pt.t('a'), 'Für alle', 'automatic', 'percent_off', 10); end $$;
set role anon;
do $$ begin
  perform pt.as_user(null);
  assert pt.offers(pt.t('a')) = '{Für alle}', 'anon ' || pt.offers(pt.t('a'))::text;
end $$;
reset role;
set role authenticated;
do $$ begin
  perform pt.as_user(pt.u('02'));
  assert pt.offers(pt.t('a')) = '{Für alle}', 'customer ' || pt.offers(pt.t('a'))::text;
  perform pt.as_user(null);
end $$;
reset role;
do $$ begin
  delete from public.promotions where tenant_id = pt.t('a');
  raise notice 'PASS SP-06 anon and a signed-in customer read the offers through the API roles';
end $$;

-- SP-07 the reward types (202610241301): a buy_x_get_y offer names what the customer buys (includes, qualifier targets
-- only) and what comes free (rewards), with its quantities and percent; a free product its reward choice group.
do $$ declare v jsonb; v_id uuid; begin
  begin
    v_id := pt.promo(pt.t('a'), 'Pide kaufen, Cola gratis', 'automatic', 'buy_x_get_y', null, '{"buy_quantity": 1, "get_quantity": 1, "reward_percent": 100}');
    perform pt.target(v_id, '02');
    insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values (pt.t('a'), v_id, pt.p('03'), 'reward');
    v := pt.offer(pt.t('a'), 'Pide kaufen, Cola gratis');
    assert v ->> 'type' = 'buy_x_get_y' and (v ->> 'buyQuantity')::int = 1 and (v ->> 'getQuantity')::int = 1 and (v ->> 'rewardPercent')::numeric = 100
      and not (v ->> 'repeatable')::boolean and v -> 'percent' = 'null'::jsonb
      and v -> 'includes' = '[{"kind":"product","name":"Pide"}]'::jsonb and v -> 'rewards' = '[{"kind":"product","name":"Cola"}]'::jsonb
      and v -> 'excludes' = '[]'::jsonb, 'buy_x_get_y ' || v::text;
    v_id := pt.promo(pt.t('a'), 'ab 25 € Getränk nach Wahl', 'automatic', 'free_product', null, '{"min_order_cents": 2500, "get_quantity": 1, "reward_percent": 100}');
    insert into public.promotion_targets(tenant_id, promotion_id, category_id, role) values (pt.t('a'), v_id, pt.c('03'), 'reward');
    v := pt.offer(pt.t('a'), 'ab 25 € Getränk nach Wahl');
    assert v ->> 'type' = 'free_product' and (v ->> 'minOrderCents')::int = 2500 and v -> 'buyQuantity' = 'null'::jsonb
      and v -> 'includes' = '[]'::jsonb and v -> 'rewards' = '[{"kind":"category","name":"Getränke"}]'::jsonb, 'free_product ' || v::text;
    raise exception using errcode = 'PT000';
  exception when sqlstate 'PT000' then null; end;
  raise notice 'PASS SP-07 buy_x_get_y and free_product offers name what is bought (includes) and what comes free (rewards) with quantities and percent';
end $$;
