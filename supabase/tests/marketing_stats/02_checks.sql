-- Marketing statistics (202610241601, docs/MARKETING_STATISTIKEN.md) on the promotions fixtures (../promotions/01_fixtures.sql):
-- owner 91, staff 92 and kitchen 93 of tenant A, owner 94 of tenant B. The fixture orders of A: 15.00 picked up (counts),
-- 7.50 cancelled (does not count), 7.50 picked up (moved to a fixed time for the time-zone check). The checks place
-- orders like the shop, write upselling impressions as the test owner and read the statistics as role authenticated
-- with the member's JWT. Each block raises on failure and prints PASS on success; the blocks build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema ms;
grant usage on schema ms to anon, authenticated;
create table ms.ids(k text primary key, v uuid);
grant select, insert, update on ms.ids to authenticated;
create function ms.id(p_k text) returns uuid language sql stable as $$ select v from ms.ids where k = p_k $$;
create function ms.keep(p_k text, p_v uuid) returns uuid language sql as $$
 insert into ms.ids values (p_k, p_v) on conflict (k) do update set v = excluded.v returning v $$;
-- 'OK' or '<sqlstate>:<message>' of a statement, run as the current role.
create function ms.try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_sql; return 'OK';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ':' || v_message;
end $$;
-- Today in the restaurant's time zone (the fixtures keep the default Europe/Berlin).
create function ms.today() returns date language sql stable as $$ select (now() at time zone 'Europe/Berlin')::date $$;
create function ms.stats(p_from date default ms.today(), p_to date default ms.today(), p_tenant uuid default pt.t('a')) returns jsonb
language sql as $$ select public.get_marketing_stats_v1(p_tenant, p_from, p_to) $$;
-- Places the usual cart (two Köfte and a Cola, 17.50 €) as a guest and keeps the order id.
create function ms.order(p_key text, p_context jsonb default '{}', p_tenant uuid default pt.t('a'), p_items jsonb default pt.cart()) returns integer
language plpgsql as $$ declare v jsonb; begin
 perform pt.as_user(null);
 v := pt.place(p_tenant, p_items, p_context);
 if not v ? 'orderId' then raise exception 'order % not placed: %', p_key, v; end if;
 perform ms.keep(p_key, (v ->> 'orderId')::uuid);
 return (v ->> 'totalCents')::integer;
end $$;
grant execute on all functions in schema ms to anon, authenticated;

-- MS-01 grants: the statistics are for signed-in members (checked inside), never for anon; security definer.
do $$ declare f text := 'public.get_marketing_stats_v1(uuid,date,date)'; begin
  assert not has_function_privilege('anon', f, 'execute'), 'anon may call ' || f;
  assert has_function_privilege('authenticated', f, 'execute'), 'members may not call ' || f;
  assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  raise notice 'PASS MS-01 the statistics RPC is for members only (checked inside), never anon';
end $$;

-- MS-02 data: an automatic 10 % promotion (one order), then a 5 € coupon with the code FUENF (one order today, one
-- cancelled, one 40 days ago), an order without a discount, tenant B's own promotion and order. Upselling: the default
-- rule "Zum Menü machen" and a rule "Ayran dazu" with impressions today, 40 days ago and in tenant B.
update public.orders set created_at = '2026-03-10 23:30:00+00' where id = 'b2000000-0000-4000-8009-000000000003';
do $$ declare v_total integer; begin
  perform ms.keep('herbst', pt.promo(pt.t('a'), 'Herbst 10 %', 'automatic', 'percent_off', 10));
  v_total := ms.order('o-herbst');
  assert v_total = 1575, 'order with 10 % ' || v_total;
  update public.promotions set is_active = false where id = ms.id('herbst');
  perform ms.keep('fuenf', pt.promo(pt.t('a'), '5 € Willkommen', 'coupon', 'amount_off', 500));
  perform ms.keep('code', pt.code(ms.id('fuenf'), 'FUENF'));
  v_total := ms.order('o-coupon', '{"couponCode": "FUENF"}');
  assert v_total = 1250, 'order with the code ' || v_total;
  v_total := ms.order('o-cancelled', '{"couponCode": "FUENF"}');
  v_total := ms.order('o-old', '{"couponCode": "FUENF"}');
  v_total := ms.order('o-plain');
  assert v_total = 1750, 'order without discount ' || v_total;
  perform ms.keep('b-promo', pt.promo(pt.t('b'), 'B 10 %', 'automatic', 'percent_off', 10));
  v_total := ms.order('o-b', '{}', pt.t('b'), jsonb_build_array(pt.l('51', '{}', 4)));
  assert v_total = 900, 'order of B ' || v_total;
end $$;
update public.orders set status = 'cancelled' where id = ms.id('o-cancelled');
update public.orders set created_at = now() - interval '40 days' where id = ms.id('o-old');
update public.promotion_redemptions set created_at = now() - interval '40 days' where order_id = ms.id('o-old');
do $$ declare v_menu uuid; v_ayran uuid; v_b uuid; begin
  select id into v_menu from public.upsell_rules where tenant_id = pt.t('a') and step = 'product';
  select id into v_b from public.upsell_rules where tenant_id = pt.t('b') and step = 'product';
  insert into public.upsell_rules(tenant_id, name, step, suggest_product_id) values (pt.t('a'), 'Ayran dazu', 'add', pt.p('04')) returning id into v_ayran;
  insert into public.upsell_impressions(tenant_id, rule_id, step, product_id, price_cents, shown_at, accepted_at, extra_cents) values
    (pt.t('a'), v_ayran, 'add', pt.p('04'), 200, now(), now(), 200),
    (pt.t('a'), v_ayran, 'add', pt.p('04'), 200, now(), null, null),
    (pt.t('a'), v_ayran, 'add', pt.p('04'), 200, now(), null, null),
    (pt.t('a'), v_menu, 'product', pt.p('20'), 1150, now(), now(), 400),
    (pt.t('a'), v_menu, 'product', pt.p('20'), 1150, now() - interval '40 days', now() - interval '40 days', 999),
    (pt.t('b'), v_b, 'product', pt.p('51'), 250, now(), now(), 250);
  perform ms.keep('rule-menu', v_menu); perform ms.keep('rule-ayran', v_ayran);
  assert (select count(*) from public.promotion_redemptions where tenant_id = pt.t('a')) = 4, 'redemptions of A';
  raise notice 'PASS MS-02 orders with an automatic promotion, a coupon (today, cancelled, 40 days ago), without a discount and in tenant B; upselling impressions';
end $$;

-- MS-03 roles: owners and admins of the tenant read; staff, kitchen, a customer, a guest and the owner of another tenant
-- are refused (42501). A missing date, from after to and more than 366 days are refused (22023); 366 days are fine.
select pt.as_user(pt.u('92')); set role authenticated;
do $$ declare v_who text; begin
  foreach v_who in array array['92', '93', '01', '94'] loop
    perform pt.as_user(pt.u(v_who));
    assert ms.try($q$select ms.stats()$q$) like '42501:%', v_who || ' reads A';
  end loop;
  perform pt.as_user(null);
  assert ms.try($q$select ms.stats()$q$) like '42501:%', 'guest reads';
  perform pt.as_user(pt.u('91'));
  assert ms.try($q$select ms.stats(null, ms.today())$q$) = '22023:invalid range', 'no from';
  assert ms.try($q$select ms.stats(ms.today(), null)$q$) = '22023:invalid range', 'no to';
  assert ms.try($q$select ms.stats(ms.today() + 1, ms.today())$q$) = '22023:invalid range', 'from after to';
  assert ms.try($q$select ms.stats(date '2025-01-01', date '2026-01-02')$q$) = '22023:invalid range', '367 days';
  assert ms.try($q$select ms.stats(date '2024-01-01', date '2024-12-31')$q$) = 'OK', '366 days (leap year)';
  assert ms.try($q$select public.get_marketing_stats_v1(null, ms.today(), ms.today())$q$) like '42501:%', 'no tenant';
end $$;
reset role;
do $$ begin raise notice 'PASS MS-03 owners and admins only; staff, kitchen, customers, guests and other tenants are refused; the range is checked'; end $$;

-- MS-04 today: orders that count (not cancelled, payment neither refunded nor failed), revenue after discounts, the
-- discounted orders, uses, coupon uses and the discount; per promotion and per code with the same rule; no customer data.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; t jsonb; p jsonb; begin
  v := ms.stats();
  assert v -> 'range' = jsonb_build_object('from', ms.today(), 'to', ms.today(), 'timeZone', 'Europe/Berlin'), 'range ' || (v -> 'range')::text;
  t := v -> 'totals';
  -- 15.00 (fixture) + 15.75 (10 %) + 12.50 (FUENF) + 17.50 (plain); the cancelled order and the old one are out.
  assert t = jsonb_build_object('orders', 4, 'revenueCents', 6075, 'discountedOrders', 2, 'discountedRevenueCents', 2825, 'uses', 2,
    'couponUses', 1, 'discountCents', 675, 'deliveryDiscountCents', 0), 'totals ' || t::text;
  assert jsonb_array_length(v -> 'promotions') = 2, 'promotions ' || (v -> 'promotions')::text;
  p := v -> 'promotions' -> 0;
  assert p = jsonb_build_object('promotionId', ms.id('fuenf'), 'name', '5 € Willkommen', 'publicLabel', '5 € Willkommen', 'trigger', 'coupon',
    'type', 'amount_off', 'isActive', true, 'uses', 1, 'revenueCents', 1250, 'discountCents', 500, 'deliveryDiscountCents', 0), 'coupon promotion ' || p::text;
  p := v -> 'promotions' -> 1;
  assert p ->> 'promotionId' = ms.id('herbst')::text and p ->> 'trigger' = 'automatic' and not (p ->> 'isActive')::boolean
    and (p ->> 'uses')::int = 1 and (p ->> 'revenueCents')::int = 1575 and (p ->> 'discountCents')::int = 175, 'switched-off promotion keeps its numbers ' || p::text;
  assert v -> 'coupons' = jsonb_build_array(jsonb_build_object('codeId', ms.id('code'), 'code', 'FUENF', 'promotionId', ms.id('fuenf'),
    'promotionName', '5 € Willkommen', 'uses', 1, 'revenueCents', 1250, 'discountCents', 500)), 'coupons ' || (v -> 'coupons')::text;
  assert v::text not like '%@%' and v::text not like '%Promo Kunde%' and v::text not like '%0151%', 'customer data in the answer';
end $$;
reset role;
do $$ begin raise notice 'PASS MS-04 today: counted orders, revenue after discounts, discounted orders, uses and discount in total, per promotion and per code; no customer data'; end $$;

-- MS-05 range and time zone: 40 days ago only the old coupon order; a range without orders is empty; an order at
-- 23:30 UTC on 10 March is 11 March in Berlin and 10 March for a tenant in New York.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; begin
  v := ms.stats(ms.today() - 41, ms.today() - 39);
  assert (v -> 'totals' ->> 'orders')::int = 1 and (v -> 'totals' ->> 'couponUses')::int = 1 and (v -> 'totals' ->> 'revenueCents')::int = 1250
    and v -> 'coupons' -> 0 ->> 'code' = 'FUENF' and jsonb_array_length(v -> 'promotions') = 1, '40 days ago ' || v::text;
  assert (v -> 'upselling' ->> 'shown')::int = 1 and (v -> 'upselling' ->> 'extraCents')::int = 999, 'upselling 40 days ago ' || (v -> 'upselling')::text;
  v := ms.stats(ms.today() - 41, ms.today());
  assert (v -> 'totals' ->> 'orders')::int = 5 and (v -> 'totals' ->> 'uses')::int = 3
    and (v -> 'coupons' -> 0 ->> 'uses')::int = 2 and (v -> 'promotions' -> 0 ->> 'uses')::int = 2, 'both ranges ' || v::text;
  v := ms.stats(date '2020-01-01', date '2020-01-31');
  assert v -> 'totals' = jsonb_build_object('orders', 0, 'revenueCents', 0, 'discountedOrders', 0, 'discountedRevenueCents', 0, 'uses', 0,
    'couponUses', 0, 'discountCents', 0, 'deliveryDiscountCents', 0) and v -> 'promotions' = '[]' and v -> 'coupons' = '[]'
    and v -> 'upselling' = jsonb_build_object('shown', 0, 'accepted', 0, 'extraCents', 0, 'rules', '[]'::jsonb)
    and v -> 'referrals' = jsonb_build_object('claimed', 0, 'pending', 0, 'qualified', 0, 'rewarded', 0, 'held', 0, 'rewardsRedeemed', 0,
      'refused', 0, 'revoked', 0, 'cancelled', 0, 'fraud', 0), 'empty range ' || v::text;
  assert (ms.stats(date '2026-03-11', date '2026-03-11') -> 'totals' ->> 'revenueCents')::int = 750, 'Berlin: 11 March';
  assert (ms.stats(date '2026-03-10', date '2026-03-10') -> 'totals' ->> 'orders')::int = 0, 'Berlin: not 10 March';
end $$;
reset role;
update public.tenants set timezone = 'America/New_York' where id = pt.t('a');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin
  assert (ms.stats(date '2026-03-10', date '2026-03-10') -> 'totals' ->> 'revenueCents')::int = 750, 'New York: 10 March';
  assert ms.stats(date '2026-03-10', date '2026-03-10') -> 'range' ->> 'timeZone' = 'America/New_York', 'time zone';
end $$;
reset role;
update public.tenants set timezone = 'Europe/Berlin' where id = pt.t('a');
do $$ begin raise notice 'PASS MS-05 whole days in the tenant''s time zone; older orders by their range; an empty range is zero'; end $$;

-- MS-06 refunded and failed payments do not count; a pending online payment counts (like the uses of a promotion).
update public.orders set payment_status = 'refunded' where id = ms.id('o-coupon');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; begin
  v := ms.stats();
  assert (v -> 'totals' ->> 'orders')::int = 3 and (v -> 'totals' ->> 'couponUses')::int = 0 and v -> 'coupons' = '[]'
    and jsonb_array_length(v -> 'promotions') = 1, 'refunded order counts ' || v::text;
end $$;
reset role;
update public.orders set payment_status = 'failed', payment_method = 'stripe' where id = ms.id('o-coupon');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin assert (ms.stats() -> 'totals' ->> 'couponUses')::int = 0, 'failed payment counts'; end $$;
reset role;
update public.orders set payment_status = 'pending' where id = ms.id('o-coupon');
select pt.as_user(pt.u('91')); set role authenticated;
do $$ begin assert (ms.stats() -> 'totals' ->> 'couponUses')::int = 1, 'pending online payment does not count'; end $$;
reset role;
do $$ begin raise notice 'PASS MS-06 refunded and failed payments do not count; a pending online payment counts like a use'; end $$;

-- MS-07 upselling: shown in the range, of those accepted with the extra revenue, per rule in the order of the upselling
-- page (product window first); tenant B's impressions and those of 40 days ago are out.
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; begin
  v := ms.stats() -> 'upselling';
  assert (v ->> 'shown')::int = 4 and (v ->> 'accepted')::int = 2 and (v ->> 'extraCents')::int = 600, 'upselling ' || v::text;
  assert v -> 'rules' = jsonb_build_array(
    jsonb_build_object('ruleId', ms.id('rule-menu'), 'name', 'Zum Menü machen', 'step', 'product', 'isActive', true, 'shown', 1, 'accepted', 1, 'extraCents', 400),
    jsonb_build_object('ruleId', ms.id('rule-ayran'), 'name', 'Ayran dazu', 'step', 'add', 'isActive', true, 'shown', 3, 'accepted', 1, 'extraCents', 200)),
    'rules ' || (v -> 'rules')::text;
end $$;
reset role;
do $$ begin raise notice 'PASS MS-07 upselling: shown in the range, accepted and extra revenue, per rule; other tenants and other days are out'; end $$;

-- MS-08 tenant isolation: the owner of B sees only B's order, promotion and upselling.
select pt.as_user(pt.u('94')); set role authenticated;
do $$ declare v jsonb; begin
  v := ms.stats(ms.today(), ms.today(), pt.t('b'));
  assert (v -> 'totals' ->> 'orders')::int = 1 and (v -> 'totals' ->> 'revenueCents')::int = 900 and (v -> 'totals' ->> 'discountCents')::int = 100
    and jsonb_array_length(v -> 'promotions') = 1 and v -> 'promotions' -> 0 ->> 'promotionId' = ms.id('b-promo')::text and v -> 'coupons' = '[]'
    and (v -> 'upselling' ->> 'shown')::int = 1 and (v -> 'upselling' ->> 'extraCents')::int = 250, 'B ' || v::text;
end $$;
reset role;
do $$ begin raise notice 'PASS MS-08 each tenant sees only its own orders, promotions, codes and upselling'; end $$;

-- MS-09 buy X get Y (202610241301): its uses are redemptions like any other promotion's; buy two Köfte, get the Cola
-- free is a promotion row of type buy_x_get_y with the reward's value as its discount.
do $$ declare v_total integer; begin
  perform ms.keep('bxgy', pt.promo(pt.t('a'), '2 Köfte, Cola gratis', 'automatic', 'buy_x_get_y', null,
    '{"buy_quantity": 2, "get_quantity": 1, "reward_percent": 100}'));
  perform pt.target(ms.id('bxgy'), '01');
  insert into public.promotion_targets(tenant_id, promotion_id, product_id, role) values (pt.t('a'), ms.id('bxgy'), pt.p('03'), 'reward');
  v_total := ms.order('o-bxgy');
  assert v_total = 1500, 'order with buy X get Y ' || v_total;
end $$;
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; begin
  v := ms.stats();
  select value into p from jsonb_array_elements(v -> 'promotions') where value ->> 'promotionId' = ms.id('bxgy')::text;
  assert p ->> 'type' = 'buy_x_get_y' and (p ->> 'uses')::int = 1 and (p ->> 'revenueCents')::int = 1500 and (p ->> 'discountCents')::int = 250,
    'buy X get Y row ' || coalesce(p::text, 'missing');
  assert (v -> 'totals' ->> 'discountedOrders')::int = 3 and (v -> 'totals' ->> 'discountCents')::int = 925, 'totals with buy X get Y ' || (v -> 'totals')::text;
end $$;
reset role;
do $$ begin raise notice 'PASS MS-09 buy X get Y counts as a promotion row with the reward''s value as its discount'; end $$;

-- MS-10 referral funnel (202610251001): claims/qualifications in the range, personal reward-code redemptions with
-- trigger "referral" (not listed under coupons), refusals and held grants; tenant B stays at zero; older activity is out.
do $$ declare v_promo uuid; v_code uuid; v_ref_code uuid; v_ref uuid; v_held uuid; v_order uuid; v_total integer; v jsonb; p jsonb; begin
  v_promo := pt.promo(pt.t('a'), 'Empfehlungs-Belohnung', 'coupon', 'amount_off', 500);
  perform ms.keep('ref-promo', v_promo);
  insert into public.referral_settings(tenant_id, is_enabled, min_order_cents, referrer_promotion_id, invitee_promotion_id,
    max_rewards_per_period, reward_period_days, requires_approval)
  values (pt.t('a'), true, 1500, v_promo, null, 5, 30, false)
  on conflict (tenant_id) do update set is_enabled = true, referrer_promotion_id = excluded.referrer_promotion_id;
  select id into v_ref_code from public.referral_codes where customer_id = pt.cu('01');
  assert v_ref_code is not null, 'U1 has a referral code';
  insert into public.referrals(tenant_id, referral_code_id, referrer_customer_id, invitee_customer_id, status, claimed_at)
  values (pt.t('a'), v_ref_code, pt.cu('01'), pt.cu('02'), 'pending', now())
  returning id into v_ref;
  perform ms.keep('ref-pending', v_ref);
  insert into public.referrals(tenant_id, referral_code_id, referrer_customer_id, invitee_customer_id, status, claimed_at, qualified_at)
  values (pt.t('a'), v_ref_code, pt.cu('01'), pt.cu('03'), 'rewarded', now(), now())
  returning id into v_ref;
  perform ms.keep('ref-rewarded', v_ref);
  insert into public.referrals(tenant_id, referral_code_id, referrer_customer_id, invitee_customer_id, status, claimed_at, qualified_at)
  values (pt.t('a'), v_ref_code, pt.cu('01'), pt.cu('04'), 'rewarded', now() - interval '40 days', now() - interval '40 days');
  insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses, is_referral_reward)
  values (pt.t('a'), v_promo, 'REF-STATSTEST1', 1, true) returning id into v_code;
  perform ms.keep('ref-code', v_code);
  insert into public.referral_reward_grants(tenant_id, referral_id, recipient, customer_id, promotion_id, promotion_trigger,
    coupon_code_id, status, created_at)
  values (pt.t('a'), ms.id('ref-rewarded'), 'referrer', pt.cu('01'), v_promo, 'coupon', v_code, 'active', now());
  insert into public.referral_reward_grants(tenant_id, referral_id, recipient, customer_id, promotion_id, promotion_trigger, status, created_at)
  values (pt.t('a'), ms.id('ref-pending'), 'referrer', pt.cu('01'), v_promo, 'coupon', 'held', now())
  returning id into v_held;
  perform ms.keep('ref-held', v_held);
  insert into public.referral_claim_refusals(tenant_id, referral_code_id, invitee_customer_id, reason, created_at)
  values (pt.t('a'), v_ref_code, pt.cu('02'), 'already_referred', now());
  perform pt.as_user(pt.u('01'));
  v := pt.place(pt.t('a'), pt.cart(), jsonb_build_object('couponCode', 'REF-STATSTEST1'), 'u1@example.invalid', '0151 1000001');
  assert v ? 'orderId', 'referrer redeems personal code ' || coalesce(v::text, 'null');
  v_order := (v ->> 'orderId')::uuid;
  v_total := (v ->> 'totalCents')::integer;
  perform ms.keep('o-ref', v_order);
  assert v_total = 1250, 'referral reward discount ' || v_total;
  perform pt.as_user(null);
end $$;
select pt.as_user(pt.u('91')); set role authenticated;
do $$ declare v jsonb; p jsonb; r jsonb; begin
  v := ms.stats();
  r := v -> 'referrals';
  assert (r ->> 'claimed')::int = 2 and (r ->> 'pending')::int = 1 and (r ->> 'qualified')::int = 1
    and (r ->> 'rewarded')::int = 1 and (r ->> 'held')::int = 1 and (r ->> 'rewardsRedeemed')::int = 1
    and (r ->> 'refused')::int = 1 and (r ->> 'revoked')::int = 0 and (r ->> 'cancelled')::int = 0 and (r ->> 'fraud')::int = 0,
    'referrals today ' || r::text;
  select value into p from jsonb_array_elements(v -> 'promotions') where value ->> 'trigger' = 'referral';
  assert p is not null and p ->> 'promotionId' = ms.id('ref-promo')::text and (p ->> 'uses')::int = 1
    and (p ->> 'discountCents')::int = 500, 'referral promotion row ' || coalesce(p::text, 'missing');
  assert not exists (select 1 from jsonb_array_elements(v -> 'coupons') c where c ->> 'codeId' = ms.id('ref-code')::text),
    'referral code listed under coupons ' || (v -> 'coupons')::text;
  assert (v -> 'totals' ->> 'couponUses')::int =
    (select coalesce(sum((c ->> 'uses')::int), 0) from jsonb_array_elements(v -> 'coupons') c),
    'couponUses includes referral reward ' || (v -> 'totals' ->> 'couponUses') || ' vs coupons ' || (v -> 'coupons')::text;
  assert v::text not like '%u1@%' and v::text not like '%Kunde Eins%' and v::text not like '%0151 1000001%', 'customer data in referrals';
  v := ms.stats(ms.today() - 41, ms.today() - 39);
  assert (v -> 'referrals' ->> 'claimed')::int = 1 and (v -> 'referrals' ->> 'qualified')::int = 1
    and (v -> 'referrals' ->> 'rewardsRedeemed')::int = 0, 'referrals 40 days ago ' || (v -> 'referrals')::text;
end $$;
reset role;
select pt.as_user(pt.u('94')); set role authenticated;
do $$ declare v jsonb; begin
  v := ms.stats(ms.today(), ms.today(), pt.t('b'));
  assert v -> 'referrals' = jsonb_build_object('claimed', 0, 'pending', 0, 'qualified', 0, 'rewarded', 0, 'held', 0, 'rewardsRedeemed', 0,
    'refused', 0, 'revoked', 0, 'cancelled', 0, 'fraud', 0), 'B referrals ' || (v -> 'referrals')::text;
end $$;
reset role;
do $$ begin raise notice 'PASS MS-10 referral funnel counts in the range; personal reward redemptions use trigger referral and stay out of coupons'; end $$;
