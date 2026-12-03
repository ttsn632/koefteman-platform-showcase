-- Loyalty cost report and loyalty share per product (docs/TREUEPROGRAMM.md "Treuekosten", docs/KALKULATION.md
-- "Treueanteil"), stage 1 of the loyalty programme, PR 5 of 5. A free reward costs its variable cost c (food cost +
-- packaging, net; PR 1), and the prices of all channels pay for it without the customer noticing:
-- * loyalty_cost_allocation_v1(tenant, q, days := 90): per product the loyalty share in cents (net) and % of its net
--   price, from the active cards, their thresholds and reward costs and the sales of the last days (sums only):
--   - a card costs k = q x c / N per counted unit and K = E x k for E counted units (website orders with a customer
--     account, as the stamps count them). A card younger than the window uses its plan planned_units_per_month (PR 3)
--     when it has one;
--   - piece cards (count_unit item) lie on the products they count: K / U per piece, U the pieces of those products
--     sold in all channels; without such sales their K joins the order cards;
--   - order cards are a share o = sum K / net sales (all channels; without sales the planned net sales of
--     loyalty_settings) of every product's net price;
--   - share of a product = sum (K / U of the piece cards it counts on) + o x its net price.
-- * get_loyalty_cost_stats_v1(tenant, from, to): the block "Treueprogramm" of Marketing -> Statistiken: rewards
--   redeemed x their reward_cost_cents snapshot, open claims, the redemption rate of the last 12 months, the loyalty
--   revenue (pieces sold x today's loyalty share) and the coverage with a traffic light.
-- Owners and admins only, aggregates only: neither returns a customer, an order or a single redemption. No new table,
-- no change to the shop, the price run or the order RPCs; the price proposals of the calculation view are proposals.

-- ---------------------------------------------------------------------------------------------
-- A product's price, net price and variable cost as the calculation view (apps/admin/src/calculationModel.ts) has
-- them: a product at its gross price and rate with loyalty_reward_cost_cents (PR 2) as its cost. A menu for its
-- standard choice: per active slot in the menu's order its pre-selected products first, then the others in the slot's
-- order, until the slot's minimum (at least the pre-selected ones, at most its maximum) is reached, a product up to its
-- maximum quantity in a slot with several picks; only products that are not menus. Its price is the fixed price plus the
-- surcharges or the products' sum minus % / amount, its net price the price shared by the products' single prices
-- (minus surcharges) at each product's rate; its cost loyalty_reward_cost_cents of that choice. A required slot no
-- product fills leaves the cost empty (null), like a missing food cost.
-- ---------------------------------------------------------------------------------------------
create function public.loyalty_product_figures(p_tenant_id uuid, p_product_id uuid)
returns table(gross_cents numeric, net_cents numeric, cost_cents integer)
language plpgsql stable set search_path = public, pg_temp as $$
declare p public.products; b public.product_bundles; s record; it record; v_sum_mode boolean; v_multiple boolean;
  v_left integer; v_take integer; v_defaults integer; v_complete boolean := true; v_options jsonb := '[]'::jsonb;
  v_parts jsonb := '[]'::jsonb; v_menu numeric; v_weights numeric; v_surcharges numeric; v_top numeric;
begin
  select * into p from public.products where tenant_id = p_tenant_id and id = p_product_id;
  if not found then return; end if;
  select * into b from public.product_bundles where tenant_id = p_tenant_id and product_id = p_product_id;
  if not found then
    gross_cents := coalesce(p.selling_price_gross_cents, p.price_cents, 0);
    net_cents := gross_cents * 100 / (100 + coalesce(p.tax_rate, 0));
    cost_cents := public.loyalty_reward_cost_cents(p_tenant_id, p_product_id, '[]'::jsonb);
    return next; return;
  end if;
  v_sum_mode := b.pricing_mode in ('sum_minus_percent', 'sum_minus_amount');
  for s in select g.* from public.product_option_groups g
      join public.product_option_group_products l on l.group_id = g.id and l.tenant_id = g.tenant_id
      where l.tenant_id = p_tenant_id and l.product_id = p_product_id and g.kind = 'bundle_slot' and g.is_active
      order by l.sort_order, g.sort_order, g.name, g.id loop
    v_multiple := s.max_selections is distinct from 1;
    select coalesce(sum(case when v_multiple then i.max_quantity else 1 end), 0) into v_defaults
    from public.product_option_group_items i join public.products cp on cp.tenant_id = i.tenant_id and cp.id = i.linked_product_id
    where i.tenant_id = p_tenant_id and i.group_id = s.id and i.is_active and i.default_selected
      and not exists (select 1 from public.product_bundles x where x.tenant_id = cp.tenant_id and x.product_id = cp.id);
    v_left := greatest(case when s.is_required then greatest(1, s.min_selections) else s.min_selections end,
      least(v_defaults, coalesce(s.max_selections, v_defaults)));
    for it in select i.linked_product_id, i.max_quantity, greatest(0, coalesce(i.price_override_cents, 0)) surcharge,
        coalesce(cp.selling_price_gross_cents, cp.price_cents, 0) price, coalesce(cp.tax_rate, 0) rate
      from public.product_option_group_items i join public.products cp on cp.tenant_id = i.tenant_id and cp.id = i.linked_product_id
      where i.tenant_id = p_tenant_id and i.group_id = s.id and i.is_active
        and not exists (select 1 from public.product_bundles x where x.tenant_id = cp.tenant_id and x.product_id = cp.id)
      order by i.default_selected desc, i.sort_order, i.id loop
      exit when v_left <= 0;
      v_take := least(v_left, case when v_multiple then greatest(1, it.max_quantity) else 1 end);
      for n in 1..v_take loop
        v_options := v_options || jsonb_build_array(jsonb_build_object('product_id', it.linked_product_id));
        v_parts := v_parts || jsonb_build_array(jsonb_build_object('price', it.price,
          'surcharge', case when v_sum_mode then 0 else it.surcharge end, 'rate', it.rate));
      end loop;
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 then v_complete := false; end if;
  end loop;
  v_surcharges := (select coalesce(sum((x ->> 'surcharge')::numeric), 0) from jsonb_array_elements(v_parts) x);
  if v_sum_mode then
    v_menu := (select coalesce(sum((x ->> 'price')::numeric), 0) from jsonb_array_elements(v_parts) x);
    v_menu := case when b.pricing_mode = 'sum_minus_amount' then greatest(0, v_menu - coalesce(b.pricing_amount_cents, 0))
      else v_menu - floor((v_menu * round(coalesce(b.pricing_percent, 0) * 100) + 5000) / 10000) end;
  else
    v_menu := coalesce(p.selling_price_gross_cents, p.price_cents, 0);
  end if;
  gross_cents := v_menu + v_surcharges;
  if jsonb_array_length(v_parts) = 0 then
    net_cents := gross_cents * 100 / (100 + coalesce(p.tax_rate, 0));
  else
    v_weights := (select sum(greatest(0, (e.part ->> 'price')::numeric - (e.part ->> 'surcharge')::numeric))
      from jsonb_array_elements(v_parts) e(part));
    -- Without weights the whole price goes to the first product with the highest rate (bundleShares).
    select e.n into v_top from jsonb_array_elements(v_parts) with ordinality e(part, n)
    order by (e.part ->> 'rate')::numeric desc, e.n limit 1;
    net_cents := (select sum((case when v_weights > 0
          then v_menu * greatest(0, (e.part ->> 'price')::numeric - (e.part ->> 'surcharge')::numeric) / v_weights
          when e.n = v_top then v_menu else 0 end + (e.part ->> 'surcharge')::numeric)
        * 100 / (100 + (e.part ->> 'rate')::numeric))
      from jsonb_array_elements(v_parts) with ordinality e(part, n));
  end if;
  cost_cents := case when v_complete then public.loyalty_reward_cost_cents(p_tenant_id, p_product_id, v_options) end;
  return next;
end $$;
revoke all on function public.loyalty_product_figures(uuid, uuid) from public, anon, authenticated;

-- The units a card counted from p_from to p_to over all customer accounts, by the rules of loyalty_card_stamps
-- (202610300401): website orders with a customer account since the card exists, completed, not refunded, of the card's
-- order types and payment methods, from its minimum goods value, inside its time window, with at least one qualifying
-- piece that is not a reward; with one_order_per_day the first of each customer's local day. Pieces (item) or orders.
create function public.loyalty_card_counted_units(p_card public.loyalty_stamp_cards, p_from timestamptz, p_to timestamptz) returns integer
language sql stable set search_path = public, pg_temp as $$
  with zone as (select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') tz from public.tenants t where t.id = p_card.tenant_id),
  covered as (select p.id from public.products p where p.tenant_id = p_card.tenant_id and public.loyalty_card_covers(p_card, p.id)),
  earning as (
    select o.id, o.customer_id, o.created_at at time zone zone.tz local_at,
      (select coalesce(sum(oi.quantity), 0) from public.order_items oi join covered on covered.id = oi.product_id
        where oi.order_id = o.id and oi.tenant_id = o.tenant_id
          and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id)) pieces
    from public.orders o cross join zone
    where o.tenant_id = p_card.tenant_id and o.customer_id is not null and o.channel = 'online'
      and o.created_at >= greatest(p_from, p_card.created_at) and o.created_at < p_to
      and (o.status = 'delivered' or (o.order_type = 'pickup' and o.status = 'picked_up'))
      and o.payment_status <> 'refunded'
      and (p_card.order_types is null or o.order_type = any(p_card.order_types))
      and (p_card.payment_methods is null or o.payment_method = any(p_card.payment_methods))
      and o.subtotal_cents >= coalesce(p_card.min_order_cents, 0)
      and (p_card.time_from is null or (o.created_at at time zone zone.tz)::time >= p_card.time_from)
      and (p_card.time_until is null or (o.created_at at time zone zone.tz)::time < p_card.time_until)),
  counted as (
    select pieces, row_number() over (partition by customer_id, local_at::date order by local_at, id) day_rank
    from earning where pieces > 0)
  select coalesce(sum(case when p_card.count_unit = 'order' then 1 else pieces end)
    filter (where not p_card.one_order_per_day or day_rank = 1), 0)::integer from counted
$$;
revoke all on function public.loyalty_card_counted_units(public.loyalty_stamp_cards, timestamptz, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- loyalty_cost_allocation_v1(tenant, q, days): the loyalty share per product (scout report 3.1, 3.9 point 2).
-- p_q: the redemption rate 0.10 to 1.00 (two decimals); null = loyalty_settings.planned_redemption_rate (default 0.80).
-- p_days: the window of sales and counted units, 7 to 366 days back from now (default 90). A month is 30 days.
-- Sales: orders of all channels in the window, neither cancelled nor refunded and not failed at payment (like the
-- marketing statistics); reward lines are not sales. Net sales: the lines after discounts at their rate (goods only).
-- Returns {"q", "days", "from", "to", "netRevenueCents" (per month), "revenueSource" ("actual" | "plan" | null),
--   "orderSharePercent" (o; null without net sales while order cards cost something), "costPerMonthCents" (cards with
--   a reward cost), "unallocatedPerMonthCents" (order costs without net sales),
--   "cards": [{"cardId", "name", "countUnit", "stampsRequired", "rewardCostCents" (the dearest reward; null = a cost is
--     missing), "costPerUnitCents" (k at q), "unitsPerMonth", "unitsSource" ("actual": the window; "plan": younger than
--     the window, its plan; "partial": younger without a plan, its units so far), "costPerMonthCents",
--     "allocation" ("piece" | "order" | "flat": a piece card without sales, spread like an order card | "missing"),
--     "soldPerMonth" (piece cards: pieces of its products sold), "perPieceCents" (piece cards: K / U)}],
--   "products": [{"productId", "soldPerMonth", "grossCents", "netCents", "pieceCents", "orderShareCents",
--     "shareCents", "sharePercent"}] (every product of the tenant)}.
-- Owners and admins of the tenant; no customer data. Refusals: role 42501, 'invalid allocation' (22023).
-- ---------------------------------------------------------------------------------------------
create function public.loyalty_cost_allocation_v1(p_tenant_id uuid, p_q numeric default null, p_days integer default 90) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_q numeric; v_to timestamptz := now(); v_from timestamptz; v_month numeric; v_plan_revenue integer; v_result jsonb;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_days is null or p_days not between 7 and 366 or (p_q is not null and (p_q <> round(p_q, 2) or p_q not between 0.10 and 1.00)) then
    raise exception 'invalid allocation' using errcode = '22023';
  end if;
  select s.planned_redemption_rate, s.planned_net_revenue_cents into v_q, v_plan_revenue
  from public.loyalty_settings s where s.tenant_id = p_tenant_id;
  v_q := coalesce(p_q, v_q, 0.80);
  v_from := v_to - make_interval(days => p_days);
  v_month := 30.0 / p_days;

  with sales as (
    select oi.product_id, sum(oi.quantity)::numeric qty,
      sum(greatest(0, oi.line_total_cents - oi.discount_cents) * 100.0 / (100 + coalesce(oi.tax_rate, p.tax_rate, 0))) net
    from public.orders o
    join public.order_items oi on oi.order_id = o.id and oi.tenant_id = o.tenant_id
    left join public.products p on p.id = oi.product_id and p.tenant_id = oi.tenant_id
    where o.tenant_id = p_tenant_id and o.created_at >= v_from and o.created_at < v_to
      and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
      and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id)
    group by oi.product_id),
  -- Net sales of the window; without any, the planned net sales per month for the window.
  revenue as (
    select case when a.net > 0 then a.net when v_plan_revenue > 0 then v_plan_revenue / v_month end net,
      case when a.net > 0 then 'actual' when v_plan_revenue > 0 then 'plan' end source
    from (select coalesce(sum(net), 0) net from sales) a),
  cards as (
    select c.id, c.name, c.count_unit, c.stamps_required, c.created_at, rc.cost reward_cost,
      v_q * rc.cost / c.stamps_required per_unit, u.units, u.source units_source,
      u.units * v_q * rc.cost / c.stamps_required cost, sold.qty sold,
      case when rc.cost is null then 'missing' when c.count_unit = 'order' then 'order' when sold.qty > 0 then 'piece' else 'flat' end allocation
    from public.loyalty_stamp_cards c
    -- The dearest reward; unknown while one of them has no cost.
    cross join lateral (select case when bool_and(f.cost_cents is not null) then max(f.cost_cents) end cost
      from (select c.reward_product_id product_id union select cr.product_id from public.loyalty_stamp_card_rewards cr where cr.card_id = c.id) r
      cross join lateral public.loyalty_product_figures(p_tenant_id, r.product_id) f) rc
    cross join lateral (select case when c.created_at > v_from and c.planned_units_per_month is not null
        then c.planned_units_per_month / v_month else public.loyalty_card_counted_units(c, v_from, v_to)::numeric end units,
      case when c.created_at <= v_from then 'actual' when c.planned_units_per_month is not null then 'plan' else 'partial' end source) u
    cross join lateral (select coalesce(sum(s.qty), 0) qty from sales s
      where c.count_unit = 'item' and s.product_id in (select p.id from public.products p where p.tenant_id = p_tenant_id
        and public.loyalty_card_covers(c, p.id))) sold
    where c.tenant_id = p_tenant_id and c.is_active),
  share as (
    select r.net revenue, r.source, pool.pool,
      case when r.net > 0 then pool.pool / r.net when pool.pool = 0 then 0 end o
    from revenue r cross join (select coalesce(sum(cost), 0) pool from cards where allocation in ('order', 'flat')) pool),
  figures as (
    select p.id, p.sort_order, p.name, f.gross_cents, f.net_cents, coalesce(s.qty, 0) qty,
      coalesce((select sum(k.cost / k.sold) from cards k join public.loyalty_stamp_cards c on c.id = k.id
        where k.allocation = 'piece' and public.loyalty_card_covers(c, p.id)), 0) piece
    from public.products p
    cross join lateral public.loyalty_product_figures(p_tenant_id, p.id) f
    left join sales s on s.product_id = p.id
    where p.tenant_id = p_tenant_id)
  select jsonb_build_object('q', v_q, 'days', p_days, 'from', v_from, 'to', v_to,
    'netRevenueCents', round(sh.revenue * v_month, 2), 'revenueSource', sh.source,
    'orderSharePercent', round(sh.o * 100, 4),
    'costPerMonthCents', (select round(coalesce(sum(cost), 0) * v_month, 2) from cards where allocation <> 'missing'),
    'unallocatedPerMonthCents', case when sh.o is null then round(sh.pool * v_month, 2) else 0 end,
    'cards', (select coalesce(jsonb_agg(jsonb_build_object('cardId', k.id, 'name', k.name, 'countUnit', k.count_unit,
        'stampsRequired', k.stamps_required, 'rewardCostCents', k.reward_cost, 'costPerUnitCents', round(k.per_unit, 4),
        'unitsPerMonth', round(k.units * v_month, 2), 'unitsSource', k.units_source, 'costPerMonthCents', round(k.cost * v_month, 2),
        'allocation', k.allocation, 'soldPerMonth', case when k.count_unit = 'item' then round(k.sold * v_month, 2) end,
        'perPieceCents', case when k.allocation = 'piece' then round(k.cost / k.sold, 4) end) order by k.created_at, k.id), '[]'::jsonb)
      from cards k),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('productId', x.id, 'soldPerMonth', round(x.qty * v_month, 2),
        'grossCents', round(x.gross_cents, 2), 'netCents', round(x.net_cents, 4), 'pieceCents', round(x.piece, 4),
        'orderShareCents', round(coalesce(sh.o, 0) * x.net_cents, 4), 'shareCents', round(x.piece + coalesce(sh.o, 0) * x.net_cents, 4),
        'sharePercent', case when x.net_cents > 0 then round((x.piece + coalesce(sh.o, 0) * x.net_cents) * 100 / x.net_cents, 4) end)
        order by x.sort_order, x.name, x.id), '[]'::jsonb) from figures x))
  into v_result
  from share sh;
  return v_result;
end $$;
revoke all on function public.loyalty_cost_allocation_v1(uuid, numeric, integer) from public, anon;
grant execute on function public.loyalty_cost_allocation_v1(uuid, numeric, integer) to authenticated;
comment on function public.loyalty_cost_allocation_v1(uuid, numeric, integer) is
  'Loyalty share per product (cents net and % of the net price) from the active stamp cards and the sales of the last days; owners and admins, aggregates only.';

-- ---------------------------------------------------------------------------------------------
-- get_loyalty_cost_stats_v1(tenant, from, to): the block "Treueprogramm" of Marketing -> Statistiken (scout report
-- 3.9 point 5), the monthly actual-vs-plan check. Range as get_marketing_stats_v1 (whole days in the tenant's time
-- zone, at most 366); an order counts as there (neither cancelled nor refunded, payment not failed).
-- {"range": {"from", "to", "timeZone"}, "active" (the tenant has a stamp card),
--  "redeemed", "costCents" (sum of reward_cost_cents of the rewards redeemed in the range), "withoutCost" (rewards
--    redeemed without a cost snapshot),
--  "cards": [{"cardId", "name", "isActive", "redeemed", "costCents"}] (cards with rewards in the range),
--  "plannedCostCents" (the allocation's cost per month for the days of the range), "plannedRedemptionRate",
--  "openClaims": {"rewards" (unlocked, not redeemed), "fractions" (stamps towards the next reward, in rewards),
--    "costCents" (sum stamps / N x c over the active cards with a known c), "withoutCost" (stamps / N on cards
--    whose reward cost is unknown)},
--  "redemptionRate": {"redeemed" (last 12 months), "open" (rewards and fractions open now), "rate" (null = nothing)},
--  "loyaltyRevenueCents" (pieces sold in the range x today's loyalty share, net), "coverage": {"ratio", "light"}}.
-- light: "green" (revenue covers the cost), "yellow" (at least 90 %), "red" (below 90 %), "none" (no cost).
-- Owners and admins; no customer data (the open claims are sums over all accounts). Refusals: role 42501,
-- 'invalid range' (22023).
-- ---------------------------------------------------------------------------------------------
create function public.get_loyalty_cost_stats_v1(p_tenant_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_start timestamptz; v_end timestamptz; v_allocation jsonb; v_cost numeric; v_revenue numeric;
  v_open jsonb; v_redeemed12 integer; v_open_total numeric; v_result jsonb;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 365 then
    raise exception 'invalid range' using errcode = '22023';
  end if;
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;
  v_allocation := public.loyalty_cost_allocation_v1(p_tenant_id);

  -- Open claims now: per active card and customer account the stamps not yet redeemed (a gap counts 0).
  with stamps as (
    select c.stamps_required n, (x ->> 'rewardCostCents')::numeric reward_cost,
      greatest(0, public.loyalty_card_stamps(c, k.customer_id)) stamps
    from public.loyalty_stamp_cards c
    left join jsonb_array_elements(v_allocation -> 'cards') x on (x ->> 'cardId')::uuid = c.id
    cross join lateral (select distinct o.customer_id from public.orders o
      where o.tenant_id = p_tenant_id and o.channel = 'online' and o.customer_id is not null and o.created_at >= c.created_at) k
    where c.tenant_id = p_tenant_id and c.is_active)
  select jsonb_build_object('rewards', coalesce(sum(stamps / n), 0),
    'fractions', round(coalesce(sum((stamps % n)::numeric / n), 0), 2),
    'costCents', round(coalesce(sum(stamps::numeric / n * reward_cost), 0), 2),
    'withoutCost', round(coalesce(sum(case when reward_cost is null then stamps::numeric / n else 0 end), 0), 2))
  into v_open from stamps;

  select count(*) into v_redeemed12
  from public.loyalty_stamp_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
  where r.tenant_id = p_tenant_id and o.created_at >= now() - interval '12 months'
    and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed');
  v_open_total := (v_open ->> 'rewards')::numeric + (v_open ->> 'fractions')::numeric;

  select coalesce(sum(r.reward_cost_cents), 0) into v_cost
  from public.loyalty_stamp_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
  where r.tenant_id = p_tenant_id and o.created_at >= v_start and o.created_at < v_end
    and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed');

  select coalesce(sum(oi.quantity * (x ->> 'shareCents')::numeric), 0) into v_revenue
  from public.orders o
  join public.order_items oi on oi.order_id = o.id and oi.tenant_id = o.tenant_id
  join jsonb_array_elements(v_allocation -> 'products') x on (x ->> 'productId')::uuid = oi.product_id
  where o.tenant_id = p_tenant_id and o.created_at >= v_start and o.created_at < v_end
    and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
    and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id);

  with redeemed as (
    select r.card_id, r.reward_cost_cents from public.loyalty_stamp_redemptions r
    join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id and o.created_at >= v_start and o.created_at < v_end
      and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed'))
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'timeZone', v_tz),
    'active', exists (select 1 from public.loyalty_stamp_cards c where c.tenant_id = p_tenant_id),
    'redeemed', (select count(*) from redeemed), 'costCents', v_cost,
    'withoutCost', (select count(*) from redeemed where reward_cost_cents is null),
    'cards', coalesce((select jsonb_agg(jsonb_build_object('cardId', c.id, 'name', c.name, 'isActive', c.is_active,
          'redeemed', s.redeemed, 'costCents', s.cost) order by s.cost desc, c.name, c.id)
      from (select card_id, count(*) redeemed, coalesce(sum(reward_cost_cents), 0) cost from redeemed group by card_id) s
      join public.loyalty_stamp_cards c on c.tenant_id = p_tenant_id and c.id = s.card_id), '[]'::jsonb),
    'plannedCostCents', round((v_allocation ->> 'costPerMonthCents')::numeric * (p_to - p_from + 1) / 30, 2),
    'plannedRedemptionRate', (v_allocation -> 'q'),
    'openClaims', v_open,
    'redemptionRate', jsonb_build_object('redeemed', v_redeemed12, 'open', v_open_total,
      'rate', case when v_redeemed12 + v_open_total > 0 then round(v_redeemed12 / (v_redeemed12 + v_open_total), 4) end),
    'loyaltyRevenueCents', round(v_revenue, 2),
    'coverage', jsonb_build_object('ratio', case when v_cost > 0 then round(v_revenue / v_cost, 4) end,
      'light', case when v_cost <= 0 then 'none' when v_revenue >= v_cost then 'green' when v_revenue >= 0.9 * v_cost then 'yellow' else 'red' end))
  into v_result;
  return v_result;
end $$;
revoke all on function public.get_loyalty_cost_stats_v1(uuid, date, date) from public, anon;
grant execute on function public.get_loyalty_cost_stats_v1(uuid, date, date) to authenticated;
comment on function public.get_loyalty_cost_stats_v1(uuid, date, date) is
  'Marketing statistics block "Treueprogramm": reward costs, open claims, redemption rate, loyalty revenue and coverage; owners and admins, aggregates only.';
