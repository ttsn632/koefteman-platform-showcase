-- Loyalty cost report (202610300701, docs/TREUEPROGRAMM.md "Treuekosten") on the promotions fixtures plus tenant C, the
-- scout report's synthetic restaurant (sections 3.2 to 3.6): owner 95, staff 96 and two customer accounts (97, 98).
-- Products: Köfte im Brot 7.50, Köfte-Teller 12.90, Pommes 3.50, Softdrink 2.50 (19 %), Menü XXL 16.90 (fixed price;
-- Teller XXL 14.50, Pommes, Getränk 0,5 l 3.20 at 19 %), Spießbraten 13.90 and "Sonstiges" for the rest of the sales.
-- Cards K1 to K5 as in table 3.4 with their plan per month, q = 0.80. The sales of one month (table 3.2 plus the rest up
-- to the net sales of 52,196.65 €) are counter orders of yesterday. Checks: LC-01 grants, LC-02 roles and arguments,
-- LC-03 table 3.4, LC-04 table 3.6, LC-05 counted units of a card older than the window, LC-06 the statistics block,
-- LC-07 no customer data in either answer. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema lc;
grant usage on schema lc to anon, authenticated;
create function lc.try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_message text; begin
 execute p_sql; return 'OK';
exception when others then
 get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
 return v_state || ':' || v_message;
end $$;
create function lc.alloc(p_q numeric default null, p_days integer default 30) returns jsonb language sql as $$
 select public.loyalty_cost_allocation_v1(pt.t('c'), p_q, p_days) $$;
create function lc.card(p_answer jsonb, p_name text) returns jsonb language sql immutable as $$
 select x from jsonb_array_elements(p_answer -> 'cards') x where x ->> 'name' = p_name $$;
create function lc.product(p_answer jsonb, p_id text) returns jsonb language sql immutable as $$
 select x from jsonb_array_elements(p_answer -> 'products') x where (x ->> 'productId')::uuid = pt.p(p_id) $$;
create function lc.num(p_value jsonb, p_key text) returns numeric language sql immutable as $$ select (p_value ->> p_key)::numeric $$;
create function lc.today() returns date language sql stable as $$ select (now() at time zone 'Europe/Berlin')::date $$;
-- The restaurant's calendar day of a moment p_ago before now.
create function lc.day(p_ago interval) returns date language sql stable as $$ select ((now() - p_ago) at time zone 'Europe/Berlin')::date $$;
grant execute on all functions in schema lc to anon, authenticated;

-- Tenant C (scout report 3.3; costs net: food cost + packaging).
insert into public.tenants(id, name, slug, is_active) values (pt.t('c'), 'Treue C', 'treue-c', true);
insert into public.categories(id, tenant_id, name, slug) values (pt.c('c1'), pt.t('c'), 'Speisen', 'speisen');
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order,
  food_cost_net_cents, packaging_cost_net_cents) values
 (pt.p('c1'), pt.t('c'), pt.c('c1'), 'Köfte im Brot', 'c-brot', 750, 7, true, false, 1, 220, 20),
 (pt.p('c2'), pt.t('c'), pt.c('c1'), 'Köfte-Teller', 'c-teller', 1290, 7, true, false, 2, 380, 45),
 (pt.p('c3'), pt.t('c'), pt.c('c1'), 'Pommes', 'c-pommes', 350, 7, true, false, 3, 60, 15),
 (pt.p('c4'), pt.t('c'), pt.c('c1'), 'Softdrink 0,33 l', 'c-soft', 250, 19, true, false, 4, 70, 0),
 (pt.p('c5'), pt.t('c'), pt.c('c1'), 'Menü XXL', 'c-xxl', 1690, 7, true, false, 5, 560, 45),
 (pt.p('c6'), pt.t('c'), pt.c('c1'), 'Spießbraten', 'c-spiess', 1390, 7, true, false, 6, 460, 40),
 (pt.p('c7'), pt.t('c'), pt.c('c1'), 'Teller XXL', 'c-teller-xxl', 1450, 7, true, false, 7, 410, 0),
 (pt.p('c8'), pt.t('c'), pt.c('c1'), 'Getränk 0,5 l', 'c-drink05', 320, 19, true, false, 8, 90, 0),
 (pt.p('c9'), pt.t('c'), pt.c('c1'), 'Sonstiges', 'c-sonstiges', 668983, 7, true, false, 9, 100, 0);
insert into public.product_bundles(tenant_id, product_id) values (pt.t('c'), pt.p('c5'));
insert into public.product_option_groups(id, tenant_id, name, kind, min_selections, max_selections, is_required, free_selection_count,
  is_active, charge_additional_from_product, sort_order) values
 (pt.g('c1'), pt.t('c'), 'Hauptgericht', 'bundle_slot', 1, 1, true, 0, true, true, 1),
 (pt.g('c2'), pt.t('c'), 'Beilage', 'bundle_slot', 1, 1, true, 0, true, true, 2),
 (pt.g('c3'), pt.t('c'), 'Getränk', 'bundle_slot', 1, 1, true, 0, true, true, 3);
insert into public.product_option_group_items(id, tenant_id, group_id, name, price_delta_cents, linked_product_id, max_quantity, sort_order) values
 (pt.i('00c1'), pt.t('c'), pt.g('c1'), 'Teller XXL', 0, pt.p('c7'), 1, 1),
 (pt.i('00c2'), pt.t('c'), pt.g('c2'), 'Pommes', 0, pt.p('c3'), 1, 1),
 (pt.i('00c3'), pt.t('c'), pt.g('c3'), 'Getränk 0,5 l', 0, pt.p('c8'), 1, 1);
insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order) values
 (pt.t('c'), pt.p('c5'), pt.g('c1'), 1), (pt.t('c'), pt.p('c5'), pt.g('c2'), 2), (pt.t('c'), pt.p('c5'), pt.g('c3'), 3);
insert into auth.users(id, email, created_at) values
 (pt.u('95'), 'owner-c@example.invalid', now()), (pt.u('96'), 'staff-c@example.invalid', now()),
 (pt.u('97'), 'kundin-c@example.invalid', now()), (pt.u('98'), 'kunde-c@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values (pt.t('c'), pt.u('95'), 'owner'), (pt.t('c'), pt.u('96'), 'staff');
insert into public.customers(id, tenant_id, auth_user_id, name, email, phone, created_at) values
 (pt.cu('c1'), pt.t('c'), pt.u('97'), 'Kundin Treue', 'kundin-c@example.invalid', '0151 7000097', now() - interval '200 days'),
 (pt.cu('c2'), pt.t('c'), pt.u('98'), 'Kunde Treue', 'kunde-c@example.invalid', '0151 7000098', now() - interval '200 days');
insert into public.loyalty_settings(tenant_id, planned_redemption_rate, cost_budget_percent) values (pt.t('c'), 0.80, 2.00);
-- Table 3.4: K1 10 Köfte -> Köfte im Brot, K2 25 drinks -> Menü XXL, K3 10 orders from 15 € -> Softdrink, K4 10 deliveries
-- from 15 € -> Menü XXL, K5 20x cash from 15 € -> Spießbraten; plan per month 900, 600, 675, 405, 270. New cards.
insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id, is_active, count_unit, all_products,
  order_types, payment_methods, min_order_cents, one_order_per_day, planned_units_per_month, created_at) values
 (pt.k('c1'), pt.t('c'), 'K1', 10, pt.p('c1'), true, 'item', false, null, null, null, false, 900, now() - interval '1 hour'),
 (pt.k('c2'), pt.t('c'), 'K2', 25, pt.p('c5'), true, 'item', false, null, null, null, false, 600, now() - interval '1 hour'),
 (pt.k('c3'), pt.t('c'), 'K3', 10, pt.p('c4'), true, 'order', true, null, null, 1500, true, 675, now() - interval '1 hour'),
 (pt.k('c4'), pt.t('c'), 'K4', 10, pt.p('c5'), true, 'order', true, '{delivery}', null, 1500, true, 405, now() - interval '1 hour'),
 (pt.k('c5'), pt.t('c'), 'K5', 20, pt.p('c6'), true, 'order', true, null, '{cash}', 1500, true, 270, now() - interval '1 hour');
insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id) values
 (pt.t('c'), pt.k('c1'), pt.p('c1')), (pt.t('c'), pt.k('c1'), pt.p('c2')), (pt.t('c'), pt.k('c2'), pt.p('c4'));
-- One month of sales (table 3.2), all channels, as counter orders of yesterday: 2,200 Köfte im Brot, 950 Köfte-Teller,
-- 1,600 Pommes, 2,100 Softdrinks, 350 Menü XXL, 300 Spießbraten and the rest of the net sales (52,196.65 €).
insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, channel,
  subtotal_cents, total_cents, created_at)
select ('b2000000-0000-4000-800c-0000000000' || k)::uuid, pt.t('c'), 'Theke', 'pickup', 'picked_up', 'cash', 'paid', 'counter', t, t,
  now() - interval '1 day'
from (values ('01', 1650000), ('02', 1225500), ('03', 560000), ('04', 525000), ('05', 591500), ('06', 417000), ('09', 668983)) v(k, t);
insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate)
select pt.t('c'), ('b2000000-0000-4000-800c-0000000000' || k)::uuid, pt.p('c' || right(k, 1)), n, u, q, '[]', u * q, r
from (values ('01', 'Köfte im Brot', 750, 2200, 7), ('02', 'Köfte-Teller', 1290, 950, 7), ('03', 'Pommes', 350, 1600, 7),
  ('04', 'Softdrink 0,33 l', 250, 2100, 19), ('05', 'Menü XXL', 1690, 350, 7), ('06', 'Spießbraten', 1390, 300, 7),
  ('09', 'Sonstiges', 668983, 1, 7)) v(k, n, u, q, r);
-- A cancelled order does not count as a sale.
insert into public.orders(id, tenant_id, customer_name, order_type, status, payment_method, payment_status, channel, subtotal_cents, total_cents, created_at)
values ('b2000000-0000-4000-800c-000000000010', pt.t('c'), 'Theke', 'pickup', 'cancelled', 'cash', 'pending', 'counter', 75000, 75000, now() - interval '1 day');
insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate)
values (pt.t('c'), 'b2000000-0000-4000-800c-000000000010', pt.p('c1'), 'Köfte im Brot', 750, 100, '[]', 75000, 7);

-- LC-01 grants: both RPCs are for signed-in members (checked inside), never anon, security definer; the helpers are
-- internal.
do $$ declare f text; begin
  foreach f in array array['public.loyalty_cost_allocation_v1(uuid,numeric,integer)', 'public.get_loyalty_cost_stats_v1(uuid,date,date)'] loop
    assert not has_function_privilege('anon', f, 'execute'), 'anon may call ' || f;
    assert has_function_privilege('authenticated', f, 'execute'), 'members may not call ' || f;
    assert (select prosecdef from pg_proc where oid = f::regprocedure), 'not security definer: ' || f;
  end loop;
  foreach f in array array['public.loyalty_product_figures(uuid,uuid)',
      'public.loyalty_card_counted_units(public.loyalty_stamp_cards,timestamptz,timestamptz)'] loop
    assert not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'), 'callable: ' || f;
  end loop;
  raise notice 'PASS LC-01 allocation and statistics RPCs for members only (checked inside), never anon; helpers internal';
end $$;

-- LC-02 roles and arguments: owners and admins of the tenant; staff, a customer, a guest and the owner of another
-- tenant are refused (42501). q outside 0.10..1.00 or with three decimals, days outside 7..366 are refused (22023).
select pt.as_user(pt.u('96')); set role authenticated;
do $$ declare v_who uuid; begin
  foreach v_who in array array[pt.u('96'), pt.u('97'), pt.u('91')] loop
    perform pt.as_user(v_who);
    assert lc.try($q$select lc.alloc()$q$) like '42501:%', v_who || ' reads the allocation of C';
    assert lc.try($q$select public.get_loyalty_cost_stats_v1(pt.t('c'), lc.today(), lc.today())$q$) like '42501:%', v_who || ' reads the statistics of C';
  end loop;
  perform pt.as_user(null);
  assert lc.try($q$select lc.alloc()$q$) like '42501:%', 'guest reads';
  perform pt.as_user(pt.u('95'));
  assert lc.try($q$select lc.alloc(0.05)$q$) = '22023:invalid allocation', 'q 0.05';
  assert lc.try($q$select lc.alloc(1.01)$q$) = '22023:invalid allocation', 'q 1.01';
  assert lc.try($q$select lc.alloc(0.805)$q$) = '22023:invalid allocation', 'q 0.805';
  assert lc.try($q$select lc.alloc(null, 6)$q$) = '22023:invalid allocation', '6 days';
  assert lc.try($q$select lc.alloc(null, 367)$q$) = '22023:invalid allocation', '367 days';
  assert lc.try($q$select lc.alloc(null, null)$q$) = '22023:invalid allocation', 'no days';
  assert lc.try($q$select public.loyalty_cost_allocation_v1(pt.t('c'))$q$) = 'OK', 'defaults';
  assert lc.try($q$select public.get_loyalty_cost_stats_v1(pt.t('c'), lc.today(), lc.today() - 1)$q$) = '22023:invalid range', 'from after to';
end $$;
reset role;
do $$ begin raise notice 'PASS LC-02 owners and admins only; staff, customers, guests and other tenants are refused; q and days are checked'; end $$;

-- LC-03 table 3.4: reward at its variable cost (Menü XXL with its standard choice 6.20 €), cost per counted unit at
-- q = 1, cost per month at q = 0.6 / 0.8 / 1.0 from the plan of the new cards (each younger than the window).
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v jsonb; v_q jsonb; k jsonb; v_name text; v_i integer := 0;
  v_reward integer[] := array[240, 620, 70, 620, 500]; v_unit numeric[] := array[24.0, 24.8, 7.0, 62.0, 25.0];
  v_month numeric[] := array[17280, 11904, 3780, 20088, 5400]; begin
  v := lc.alloc();
  assert lc.num(v, 'q') = 0.80 and lc.num(v, 'days') = 30, 'q and days ' || v::text;
  foreach v_name in array array['K1', 'K2', 'K3', 'K4', 'K5'] loop
    v_i := v_i + 1;
    k := lc.card(v, v_name);
    assert lc.num(k, 'rewardCostCents') = v_reward[v_i], v_name || ' reward cost ' || k::text;
    assert k ->> 'unitsSource' = 'plan' and lc.num(k, 'unitsPerMonth') = (array[900, 600, 675, 405, 270])[v_i], v_name || ' plan ' || k::text;
    assert round(lc.num(k, 'costPerMonthCents'), 2) = v_month[v_i], v_name || ' month at q 0.8 ' || k::text;
    assert round(lc.num(lc.card(lc.alloc(1.00), v_name), 'costPerUnitCents'), 1) = v_unit[v_i], v_name || ' per unit at q 1';
  end loop;
  assert lc.num(v, 'costPerMonthCents') = 58452, 'sum at q 0.8 ' || (v ->> 'costPerMonthCents');
  assert lc.num(lc.alloc(0.60), 'costPerMonthCents') = 43839, 'sum at q 0.6';
  assert lc.num(lc.alloc(1.00), 'costPerMonthCents') = 73065, 'sum at q 1.0';
  -- The window does not change a month: 90 days of the same plan.
  assert lc.num(lc.alloc(null, 90), 'costPerMonthCents') = 58452, 'sum over 90 days';
  assert (select array_agg(x ->> 'allocation' order by x ->> 'name') from jsonb_array_elements(v -> 'cards') x)
    = array['piece', 'piece', 'order', 'order', 'order'], 'allocation ' || (v -> 'cards')::text;
end $$;
reset role;
do $$ begin raise notice 'PASS LC-03 table 3.4: reward costs, cost per unit at q = 1 and per month at q = 0.6 / 0.8 / 1.0 (584.52 €)'; end $$;

-- LC-04 table 3.6 (q = 0.8): K1 on 3,150 Köfte (5.5 ct each), K2 on 2,100 Softdrinks (5.7 ct), the order cards
-- 0.561 % of the net sales of all channels (52,196.65 €); share per product (B, net) and in % of its net price.
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v jsonb; p jsonb; v_id text; v_i integer := 0;
  v_share numeric[] := array[9.4, 12.2, 1.8, 6.8, 8.7, 7.3]; v_percent numeric[] := array[1.34, 1.02, 0.56, 3.26, 0.56, 0.56]; begin
  v := lc.alloc();
  assert v ->> 'revenueSource' = 'actual' and round(lc.num(v, 'netRevenueCents')) = 5219665, 'net sales ' || (v ->> 'netRevenueCents');
  assert round(lc.num(v, 'orderSharePercent'), 3) = 0.561, 'order share ' || (v ->> 'orderSharePercent');
  assert lc.num(lc.card(v, 'K1'), 'soldPerMonth') = 3150 and round(lc.num(lc.card(v, 'K1'), 'perPieceCents'), 1) = 5.5, 'K1 ' || lc.card(v, 'K1')::text;
  assert lc.num(lc.card(v, 'K2'), 'soldPerMonth') = 2100 and round(lc.num(lc.card(v, 'K2'), 'perPieceCents'), 1) = 5.7, 'K2 ' || lc.card(v, 'K2')::text;
  foreach v_id in array array['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] loop
    v_i := v_i + 1;
    p := lc.product(v, v_id);
    assert round(lc.num(p, 'shareCents'), 1) = v_share[v_i], v_id || ' share ' || p::text;
    assert round(lc.num(p, 'sharePercent'), 2) = v_percent[v_i], v_id || ' share % ' || p::text;
  end loop;
  -- Menü XXL: 16.90 € shared over its standard choice at 7 / 7 / 19 % = 15.55 € net (3.3).
  assert round(lc.num(lc.product(v, 'c5'), 'netCents')) = 1555 and lc.num(lc.product(v, 'c5'), 'grossCents') = 1690, 'menu ' || lc.product(v, 'c5')::text;
  assert lc.num(lc.product(v, 'c3'), 'pieceCents') = 0 and lc.num(lc.product(v, 'c1'), 'soldPerMonth') = 2200, 'Pommes / Brot ' || v::text;
  -- Spread over the month's sales, the shares pay for the cards: up to 1 € a month, since the menu lines were sold at
  -- 7 % while the share takes the menu's net price of its standard choice.
  assert abs((select sum(lc.num(x, 'soldPerMonth') * lc.num(x, 'shareCents')) from jsonb_array_elements(v -> 'products') x)
    - lc.num(v, 'costPerMonthCents')) < 100, 'shares x sales = cost';
  assert lc.num(v, 'unallocatedPerMonthCents') = 0, 'nothing unallocated';
end $$;
reset role;
do $$ begin raise notice 'PASS LC-04 table 3.6: 5.5 ct per Köfte, 5.7 ct per Softdrink, 0.561 %% for the order cards, share B per product in ct and %%'; end $$;

-- LC-05 counted units of a card older than the window: K1 counts the customers' own website orders of the window
-- (completed, with an account); a counter order with the account, a guest order and an order before the window do not.
-- Kundin: 10 Köfte im Brot 40 days ago (redeemed 40 days ago), 23 two days ago, a reward yesterday; Kunde: 4 Köfte.
update public.loyalty_stamp_cards set created_at = now() - interval '200 days' where id = pt.k('c1');
insert into public.orders(id, tenant_id, customer_id, customer_name, order_type, status, payment_method, payment_status, channel,
  subtotal_cents, total_cents, created_at) values
 ('b2000000-0000-4000-800c-000000000020', pt.t('c'), pt.cu('c1'), 'Kundin Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 7500, 7500, now() - interval '40 days'),
 ('b2000000-0000-4000-800c-000000000021', pt.t('c'), pt.cu('c1'), 'Kundin Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 0, 0, now() - interval '40 days'),
 ('b2000000-0000-4000-800c-000000000022', pt.t('c'), pt.cu('c1'), 'Kundin Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 17250, 17250, now() - interval '2 days'),
 ('b2000000-0000-4000-800c-000000000023', pt.t('c'), pt.cu('c1'), 'Kundin Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 250, 250, now() - interval '1 day'),
 ('b2000000-0000-4000-800c-000000000024', pt.t('c'), pt.cu('c2'), 'Kunde Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 3000, 3000, now() - interval '3 days'),
 ('b2000000-0000-4000-800c-000000000025', pt.t('c'), pt.cu('c2'), 'Kunde Treue', 'pickup', 'picked_up', 'cash', 'paid', 'counter', 3750, 3750, now() - interval '3 days'),
 ('b2000000-0000-4000-800c-000000000026', pt.t('c'), null, 'Gast', 'pickup', 'picked_up', 'cash', 'paid', 'online', 3750, 3750, now() - interval '3 days'),
 ('b2000000-0000-4000-800c-000000000027', pt.t('c'), pt.cu('c2'), 'Kunde Treue', 'pickup', 'picked_up', 'cash', 'paid', 'online', 7500, 7500, now() - interval '120 days'),
 ('b2000000-0000-4000-800c-000000000028', pt.t('c'), pt.cu('c2'), 'Kunde Treue', 'pickup', 'cancelled', 'cash', 'pending', 'online', 0, 0, now() - interval '1 day');
insert into public.order_items(id, tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate) values
 ('b2000000-0000-4000-800d-000000000020', pt.t('c'), 'b2000000-0000-4000-800c-000000000020', pt.p('c1'), 'Köfte im Brot', 750, 10, '[]', 7500, 7),
 ('b2000000-0000-4000-800d-000000000021', pt.t('c'), 'b2000000-0000-4000-800c-000000000021', pt.p('c1'), 'Köfte im Brot', 0, 1, '[]', 0, 7),
 ('b2000000-0000-4000-800d-000000000022', pt.t('c'), 'b2000000-0000-4000-800c-000000000022', pt.p('c1'), 'Köfte im Brot', 750, 23, '[]', 17250, 7),
 ('b2000000-0000-4000-800d-000000000023', pt.t('c'), 'b2000000-0000-4000-800c-000000000023', pt.p('c1'), 'Köfte im Brot', 0, 1, '[]', 0, 7),
 ('b2000000-0000-4000-800d-000000000033', pt.t('c'), 'b2000000-0000-4000-800c-000000000023', pt.p('c4'), 'Softdrink 0,33 l', 250, 1, '[]', 250, 19),
 ('b2000000-0000-4000-800d-000000000024', pt.t('c'), 'b2000000-0000-4000-800c-000000000024', pt.p('c1'), 'Köfte im Brot', 750, 4, '[]', 3000, 7),
 ('b2000000-0000-4000-800d-000000000025', pt.t('c'), 'b2000000-0000-4000-800c-000000000025', pt.p('c1'), 'Köfte im Brot', 750, 5, '[]', 3750, 7),
 ('b2000000-0000-4000-800d-000000000026', pt.t('c'), 'b2000000-0000-4000-800c-000000000026', pt.p('c1'), 'Köfte im Brot', 750, 5, '[]', 3750, 7),
 ('b2000000-0000-4000-800d-000000000027', pt.t('c'), 'b2000000-0000-4000-800c-000000000027', pt.p('c1'), 'Köfte im Brot', 750, 10, '[]', 7500, 7),
 ('b2000000-0000-4000-800d-000000000028', pt.t('c'), 'b2000000-0000-4000-800c-000000000028', pt.p('c1'), 'Köfte im Brot', 0, 1, '[]', 0, 7);
-- Rewards with their cost snapshot: 40 days ago and yesterday (2.40 €), and one in a cancelled order (does not count).
insert into public.loyalty_stamp_redemptions(tenant_id, card_id, customer_id, order_id, order_item_id, card_name, stamps_used, reward_cost_cents, created_at) values
 (pt.t('c'), pt.k('c1'), pt.cu('c1'), 'b2000000-0000-4000-800c-000000000021', 'b2000000-0000-4000-800d-000000000021', 'K1', 10, 240, now() - interval '40 days'),
 (pt.t('c'), pt.k('c1'), pt.cu('c1'), 'b2000000-0000-4000-800c-000000000023', 'b2000000-0000-4000-800d-000000000023', 'K1', 10, 240, now() - interval '1 day'),
 (pt.t('c'), pt.k('c1'), pt.cu('c2'), 'b2000000-0000-4000-800c-000000000028', 'b2000000-0000-4000-800d-000000000028', 'K1', 10, 999, now() - interval '1 day');
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v jsonb; k jsonb; begin
  -- 90 days: 10 + 23 + 4 Köfte = 37 counted; K = 37 x 0.8 x 2.40 € / 10 = 7.104 € in 90 days, 2.368 € per month.
  v := lc.alloc(null, 90);
  k := lc.card(v, 'K1');
  assert k ->> 'unitsSource' = 'actual' and round(lc.num(k, 'unitsPerMonth'), 2) = 12.33 and round(lc.num(k, 'costPerMonthCents'), 1) = 236.8,
    'K1 over 90 days ' || k::text;
  -- 30 days: only the 23 and the 4.
  k := lc.card(lc.alloc(), 'K1');
  assert lc.num(k, 'unitsPerMonth') = 27 and round(lc.num(k, 'costPerMonthCents'), 1) = 518.4, 'K1 over 30 days ' || k::text;
  -- Sales of all channels in the window: the online, counter and guest orders count, the reward lines do not.
  assert lc.num(k, 'soldPerMonth') = 3150 + 23 + 4 + 5 + 5, 'K1 sold ' || k::text;
end $$;
reset role;
do $$ begin raise notice 'PASS LC-05 a card older than the window counts the website orders of customer accounts; counter, guest, older orders and rewards do not'; end $$;

-- LC-06 statistics block: the range of yesterday to today has the reward of yesterday (2.40 €), the one 40 days ago
-- is in its own range; the reward of the cancelled order counts nowhere. Open claims: Kundin 33 - 20 = 13 stamps
-- (1 reward unlocked, 0.3), Kunde 10 + 4 = 14 (1 reward, 0.4) on K1 -> 2 rewards and 0.7, 2.7 x 2.40 € = 6.48 €;
-- withoutCost 0 while every open card has a reward cost. Redemption rate over 12 months 2 / (2 + 2.7). The loyalty
-- revenue is the pieces sold in the range x today's share (default 90 days). Then a card whose reward has no food cost:
-- its stamps still count in rewards/fractions and the rate, costCents stays, withoutCost = stamps / N.
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v jsonb; v_old jsonb; v_none jsonb; v_alloc jsonb; v_expected numeric; begin
  v := public.get_loyalty_cost_stats_v1(pt.t('c'), lc.day('1 day'), lc.today());
  assert v -> 'range' = jsonb_build_object('from', lc.day('1 day'), 'to', lc.today(), 'timeZone', 'Europe/Berlin'), 'range ' || (v -> 'range')::text;
  assert (v ->> 'active')::boolean and lc.num(v, 'redeemed') = 1 and lc.num(v, 'costCents') = 240 and lc.num(v, 'withoutCost') = 0, 'redeemed ' || v::text;
  assert v -> 'cards' = jsonb_build_array(jsonb_build_object('cardId', pt.k('c1'), 'name', 'K1', 'isActive', true, 'redeemed', 1, 'costCents', 240)),
    'cards ' || (v -> 'cards')::text;
  assert v -> 'openClaims' = '{"rewards": 2, "fractions": 0.70, "costCents": 648.00, "withoutCost": 0.00}'::jsonb,
    'open claims ' || (v -> 'openClaims')::text;
  assert (select array_agg(k order by k) from jsonb_object_keys(v -> 'openClaims') k)
    = array['costCents', 'fractions', 'rewards', 'withoutCost'], 'openClaims keys';
  assert lc.num(v -> 'redemptionRate', 'redeemed') = 2 and lc.num(v -> 'redemptionRate', 'open') = 2.7
    and lc.num(v -> 'redemptionRate', 'rate') = 0.4255, 'rate ' || (v -> 'redemptionRate')::text;
  assert lc.num(v, 'plannedRedemptionRate') = 0.80, 'planned q';
  v_alloc := public.loyalty_cost_allocation_v1(pt.t('c'));
  assert lc.num(v, 'plannedCostCents') = round(lc.num(v_alloc, 'costPerMonthCents') * (lc.today() - lc.day('1 day') + 1) / 30, 2), 'planned cost of the range ' || v::text;
  select sum(oi.quantity * (x ->> 'shareCents')::numeric) into v_expected
  from public.order_items oi join public.orders o on o.id = oi.order_id
  join jsonb_array_elements(v_alloc -> 'products') x on (x ->> 'productId')::uuid = oi.product_id
  where o.tenant_id = pt.t('c') and o.created_at >= lc.day('1 day')::timestamp at time zone 'Europe/Berlin' and o.status <> 'cancelled'
    and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id);
  assert lc.num(v, 'loyaltyRevenueCents') = round(v_expected, 2) and v_expected > 0, 'loyalty revenue ' || v::text || ' expected ' || v_expected;
  assert v -> 'coverage' ->> 'light' = 'green' and lc.num(v -> 'coverage', 'ratio') = round(v_expected / 240, 4), 'coverage ' || (v -> 'coverage')::text;
  -- 40 days ago: one reward (2.40 €), but only 10 Köfte sold that day -> the share does not cover it.
  v_old := public.get_loyalty_cost_stats_v1(pt.t('c'), lc.day('40 days'), lc.day('40 days'));
  assert lc.num(v_old, 'redeemed') = 1 and lc.num(v_old, 'costCents') = 240, 'old range ' || v_old::text;
  assert lc.num(v_old, 'loyaltyRevenueCents') = round(10 * lc.num(lc.product(v_alloc, 'c1'), 'shareCents'), 2)
    and v_old -> 'coverage' ->> 'light' = 'red', 'old coverage ' || v_old::text;
  -- A range without rewards: nothing to cover.
  v_none := public.get_loyalty_cost_stats_v1(pt.t('c'), lc.today() - 20, lc.today() - 10);
  assert lc.num(v_none, 'redeemed') = 0 and v_none -> 'cards' = '[]'::jsonb and v_none -> 'coverage' = '{"ratio": null, "light": "none"}'::jsonb,
    'no rewards ' || v_none::text;
  -- Tenant B has no card.
  perform pt.as_user(pt.u('94'));
  assert not (public.get_loyalty_cost_stats_v1(pt.t('b'), lc.today(), lc.today()) ->> 'active')::boolean, 'B has no card';
end $$;
reset role;
-- Reward without food cost: Kundin 33 and Kunde 14 stamps on K6 (same Köfte as K1, no redemptions on K6) ->
-- withoutCost 4.7; rewards/fractions grow, costCents of open claims stays 6.48 €; rate uses all open claims.
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, tax_rate, is_available, is_sold_out, sort_order,
  food_cost_net_cents, packaging_cost_net_cents) values
 (pt.p('ca'), pt.t('c'), pt.c('c1'), 'Prämie ohne Kosten', 'c-nocost', 500, 7, true, false, 10, null, 0);
insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id, is_active, count_unit, all_products,
  order_types, payment_methods, min_order_cents, one_order_per_day, planned_units_per_month, created_at) values
 (pt.k('c6'), pt.t('c'), 'K6 ohne Kosten', 10, pt.p('ca'), true, 'item', false, null, null, null, false, 100, now() - interval '200 days');
insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id) values (pt.t('c'), pt.k('c6'), pt.p('c1'));
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v jsonb; begin
  assert lc.card(public.loyalty_cost_allocation_v1(pt.t('c')), 'K6 ohne Kosten') ->> 'allocation' = 'missing', 'K6 missing in allocation';
  v := public.get_loyalty_cost_stats_v1(pt.t('c'), lc.day('1 day'), lc.today());
  assert v -> 'openClaims' = '{"rewards": 6, "fractions": 1.40, "costCents": 648.00, "withoutCost": 4.70}'::jsonb,
    'open claims without cost ' || (v -> 'openClaims')::text;
  assert lc.num(v -> 'redemptionRate', 'redeemed') = 2 and lc.num(v -> 'redemptionRate', 'open') = 7.4
    and lc.num(v -> 'redemptionRate', 'rate') = 0.2128, 'rate with withoutCost ' || (v -> 'redemptionRate')::text;
end $$;
reset role;
do $$ begin raise notice 'PASS LC-06 statistics: rewards x cost snapshot, open claims (incl. withoutCost), redemption rate over 12 months, loyalty revenue and coverage light'; end $$;

-- LC-07 no customer data: neither answer names a customer, an e-mail, a phone, a customer or order id; only the keys
-- of the documented aggregates.
select pt.as_user(pt.u('95')); set role authenticated;
do $$ declare v_text text; v_alloc jsonb; v_stats jsonb; v_secret text; begin
  v_alloc := public.loyalty_cost_allocation_v1(pt.t('c'));
  v_stats := public.get_loyalty_cost_stats_v1(pt.t('c'), lc.today() - 60, lc.today());
  v_text := v_alloc::text || v_stats::text;
  foreach v_secret in array array['Kundin', 'Kunde Treue', 'example.invalid', '0151 7000097', '0151 7000098', pt.cu('c1')::text, pt.cu('c2')::text,
      pt.u('97')::text, 'b2000000-0000-4000-800c', 'b2000000-0000-4000-800d'] loop
    assert position(v_secret in v_text) = 0, 'answer contains ' || v_secret;
  end loop;
  assert (select array_agg(k order by k) from jsonb_object_keys(v_alloc) k) = array['cards', 'costPerMonthCents', 'days', 'from',
    'netRevenueCents', 'orderSharePercent', 'products', 'q', 'revenueSource', 'to', 'unallocatedPerMonthCents'], 'allocation keys';
  assert (select array_agg(k order by k) from jsonb_object_keys(v_stats) k) = array['active', 'cards', 'costCents', 'coverage',
    'loyaltyRevenueCents', 'openClaims', 'plannedCostCents', 'plannedRedemptionRate', 'range', 'redeemed', 'redemptionRate', 'withoutCost'],
    'statistics keys';
  assert (select array_agg(k order by k) from jsonb_object_keys(v_stats -> 'openClaims') k)
    = array['costCents', 'fractions', 'rewards', 'withoutCost'], 'openClaims keys';
  assert (select bool_and((select array_agg(k order by k) from jsonb_object_keys(x) k) = array['grossCents', 'netCents', 'orderShareCents',
    'pieceCents', 'productId', 'shareCents', 'sharePercent', 'soldPerMonth']) from jsonb_array_elements(v_alloc -> 'products') x), 'product keys';
end $$;
reset role;
do $$ begin raise notice 'PASS LC-07 no customer data: no names, e-mails, phones, customer or order ids; aggregate keys only'; end $$;
