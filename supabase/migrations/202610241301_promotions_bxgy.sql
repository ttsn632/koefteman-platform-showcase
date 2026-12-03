-- Buy X get Y and free product with a choice (docs/AKTIONEN_COUPONS.md, plan B5, plan 4.6): two more promotion types in
-- the one price run price_cart (202610231002, 202610231501). Same rules, candidates, combination and pipeline as the
-- other types; only what a promotion takes off differs.
-- * buy_x_get_y: buy_quantity (X) pieces of the qualifier targets give get_quantity (Y) pieces of the reward targets
--   (without reward targets: the qualifier targets) reward_percent off; repeatable: once per full set, else once. The
--   pieces counted as triggers are taken first (pieces that are no reward piece, then the dearest), the reward pieces
--   are the cheapest of the rest. Loyalty rewards and menu lines (by bundle_rule) count for neither.
-- * free_product: from min_order_cents (goods before discounts, as for every type), get_quantity pieces of the reward
--   targets (the reward choice group; without reward targets: the qualifier targets) reward_percent off. The customer
--   chooses the product (rewardChoices in the context: {"<promotion id>": "<product id>"}); without a choice, or when
--   the chosen product is not in the cart, the cheapest reward pieces in the cart.
-- * The reward piece must be in the cart: the discount lands as discount_cents on the lines that carry it. Without one
--   the promotion is not applied (reason reward_missing) and price_cart's new "rewards" names the products the shop
--   can offer ("Pommes gratis dazunehmen?"; "Getränk nach Wahl"). Fewer than X qualifier pieces: needs_more_items.
-- * promotion_targets.role: 'qualifier' (the B2 filter; every existing row) or 'reward' (the reward choice group).
--   Rows of the other types are qualifier rows; reward rows only count for the two new types.
-- Open owner decisions are left as B2 has them: the minimum order counts the goods before discounts (a reward piece
-- in the cart counts towards it), combination as in B2 (is_combinable per promotion), uses counted as in B2.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
alter table public.promotions add column buy_quantity integer check (buy_quantity between 1 and 99),
  add column get_quantity integer check (get_quantity between 1 and 99),
  add column reward_percent numeric(5,2) check (reward_percent > 0 and reward_percent <= 100),
  add column repeatable boolean not null default false;
alter table public.promotions drop constraint promotions_type_check;
alter table public.promotions add constraint promotions_type_check
  check (type in ('percent_off', 'amount_off', 'free_delivery', 'buy_x_get_y', 'free_product'));
alter table public.promotions drop constraint promotions_value_check;
alter table public.promotions add constraint promotions_value_check check (
  (type = 'percent_off' and percent > 0 and percent <= 100 and amount_cents is null)
  or (type = 'amount_off' and amount_cents between 1 and 10000000 and percent is null)
  or (type = 'free_delivery' and percent is null and amount_cents is null)
  or (type in ('buy_x_get_y', 'free_product') and percent is null and amount_cents is null));
alter table public.promotions add constraint promotions_reward_check check (
  (type = 'buy_x_get_y' and buy_quantity is not null and get_quantity is not null and reward_percent is not null)
  or (type = 'free_product' and buy_quantity is null and get_quantity is not null and reward_percent is not null and not repeatable)
  or (type not in ('buy_x_get_y', 'free_product') and buy_quantity is null and get_quantity is null and reward_percent is null and not repeatable));
comment on column public.promotions.buy_quantity is 'buy_x_get_y: pieces of the qualifier targets that earn the reward (X).';
comment on column public.promotions.get_quantity is 'buy_x_get_y and free_product: reward pieces per application (Y).';
comment on column public.promotions.reward_percent is 'buy_x_get_y and free_product: percent off each reward piece (100 = free).';
comment on column public.promotions.repeatable is 'buy_x_get_y: applies once per full set of X + Y pieces; otherwise once per order.';

alter table public.promotion_targets add column role text not null default 'qualifier' check (role in ('qualifier', 'reward'));
alter table public.promotion_targets drop constraint promotion_targets_promotion_id_product_id_category_id_key;
alter table public.promotion_targets add constraint promotion_targets_promotion_role_target_key
  unique nulls not distinct (promotion_id, role, product_id, category_id);
comment on column public.promotion_targets.role is
  'qualifier: which lines the promotion applies to (buy_x_get_y: the pieces that earn the reward); reward: the reward choice group of buy_x_get_y and free_product (none: the qualifier targets).';

-- ---------------------------------------------------------------------------------------------
-- Which line counts for which role
-- ---------------------------------------------------------------------------------------------
-- Whether a line of p_product_id counts for the targets of p_role: menu lines by bundle_rule, then the include filters
-- (none: every product), then the exclude filters. A reward without reward rows takes the qualifier rows.
create function public.promotion_targets_cover(p_promotion public.promotions, p_product_id uuid, p_is_menu boolean, p_role text) returns boolean
language sql stable set search_path = public, pg_temp as $$
  with path as (select public.product_category_path(p_promotion.tenant_id, p_product_id) categories),
  role as (select case when p_role = 'reward' and exists (select 1 from public.promotion_targets r
      where r.tenant_id = p_promotion.tenant_id and r.promotion_id = p_promotion.id and r.role = 'reward') then 'reward' else 'qualifier' end r),
  targets as (
    select t.exclude, (t.product_id = p_product_id or t.category_id = any(path.categories)) hit
    from public.promotion_targets t cross join path cross join role
    where t.tenant_id = p_promotion.tenant_id and t.promotion_id = p_promotion.id and t.role = role.r)
  select case p_promotion.bundle_rule when 'exclude' then not p_is_menu when 'only' then p_is_menu else true end
    and (not exists (select 1 from targets where not exclude) or exists (select 1 from targets where not exclude and hit))
    and not exists (select 1 from targets where exclude and hit)
$$;
revoke all on function public.promotion_targets_cover(public.promotions, uuid, boolean, text) from public, anon, authenticated;

-- The qualifier filter (202610231501), now only over qualifier rows.
create or replace function public.promotion_covers(p_promotion public.promotions, p_product_id uuid, p_is_menu boolean) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select public.promotion_targets_cover(p_promotion, p_product_id, p_is_menu, 'qualifier')
$$;

-- The products a reward may be chosen from, for the shop to offer: in the shop, not sold out, orderable (allergen
-- declaration or a menu), covered by the reward targets; cheapest first, at most 20. "needsOptions": a menu, or a
-- product whose required options have no valid preselection (the shop opens its window instead of adding it).
create function public.promotion_reward_products(p_promotion public.promotions) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('productId', x.id, 'productName', x.name, 'priceCents', x.price,
      'needsOptions', x.is_menu or not coalesce((public.option_selection(public.product_option_config(p_promotion.tenant_id, x.id), '[]'::jsonb) ->> 'ok')::boolean, false))
    order by x.price, x.sort_order, x.name, x.id), '[]'::jsonb)
  from (
    select p.id, p.name, coalesce(p.selling_price_gross_cents, p.price_cents) price, p.sort_order, m.is_menu
    from public.products p
    cross join lateral (select exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id) is_menu) m
    where p.tenant_id = p_promotion.tenant_id and p.is_available and not p.is_sold_out
      and (m.is_menu or exists (select 1 from public.food_declarations d where d.tenant_id = p.tenant_id and d.product_id = p.id))
      and public.promotion_targets_cover(p_promotion, p.id, m.is_menu, 'reward')
    order by price, p.sort_order, p.name, p.id
    limit 20) x
$$;
revoke all on function public.promotion_reward_products(public.promotions) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The reward pieces of a buy_x_get_y or free_product promotion in a cart. Read-only, no table access.
-- p_qualifier / p_reward: indexes (from 0) of the lines that count as qualifier / reward pieces; p_prices: unit price
-- per line; p_quantities: pieces per line; p_products: product per line; p_choice: the chosen product or null.
-- buy_x_get_y: n applications (repeatable: up to all full sets, else 1) need n * X trigger pieces and n * Y reward pieces
-- that are no trigger. Triggers are taken in this order: qualifier pieces that are no reward piece, then the dearest;
-- the reward pieces are the cheapest of the rest. free_product: up to Y reward pieces, the chosen product's first,
-- then the cheapest. Ties: the earlier line.
-- Answer: {"reason": null | "needs_more_items" | "reward_missing", "missingQuantity" (pieces still to add), "units" (the
-- reward pieces), "lines": [{"index", "units", "quantity"}] (the pieces per line that can be reward pieces, in the order
-- they are taken: the first "units" of them are the reward pieces), "triggers": [{"index", "units"}] (the pieces per
-- line counted as triggers)}.
-- ---------------------------------------------------------------------------------------------
create function public.promotion_reward_units(p_type text, p_buy integer, p_get integer, p_repeatable boolean, p_qualifier integer[],
  p_reward integer[], p_prices integer[], p_quantities integer[], p_products uuid[], p_choice uuid) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_units jsonb; v_buy integer := case when p_type = 'buy_x_get_y' then p_buy else 0 end; v_qualifiers integer;
  v_bound integer; v_sets integer := 0; v_available integer; v_take integer; v_lines jsonb;
begin
  -- Every piece that counts, with its rank as trigger (t) and as reward (w).
  select coalesce(jsonb_agg(jsonb_build_object('idx', idx, 'q', q, 'r', r, 't', case when q then t end, 'w', case when r then w end)), '[]'::jsonb)
  into v_units
  from (select idx, q, r, row_number() over (order by q desc, r, price desc, idx desc, n) t,
      row_number() over (order by r desc, coalesce(product = p_choice, false) desc, price, idx, n) w
    from (select k - 1 idx, n, p_prices[k] price, p_products[k] product, (k - 1) = any(p_qualifier) q, (k - 1) = any(p_reward) r
      from generate_series(1, cardinality(p_prices)) k cross join lateral generate_series(1, p_quantities[k]) n
      where (k - 1) = any(p_qualifier) or (k - 1) = any(p_reward)) u) ranked;
  select count(*) filter (where (u ->> 'q')::boolean) into v_qualifiers from jsonb_array_elements(v_units) u;
  if v_qualifiers < v_buy then
    return jsonb_build_object('reason', 'needs_more_items', 'missingQuantity', v_buy - v_qualifiers, 'lines', '[]'::jsonb);
  end if;
  v_bound := case when p_type = 'buy_x_get_y' and p_repeatable then v_qualifiers / v_buy else 1 end;
  for i in 1 .. v_bound loop
    select count(*) into v_available from jsonb_array_elements(v_units) u
    where (u ->> 'r')::boolean and not ((u ->> 'q')::boolean and (u ->> 't')::integer <= i * v_buy);
    exit when v_available < i * p_get and not (p_type = 'free_product' and v_available > 0);
    v_sets := i;
    v_take := least(v_available, i * p_get);
  end loop;
  if v_sets = 0 then
    select count(*) into v_available from jsonb_array_elements(v_units) u
    where (u ->> 'r')::boolean and not ((u ->> 'q')::boolean and (u ->> 't')::integer <= v_buy);
    return jsonb_build_object('reason', 'reward_missing', 'missingQuantity', p_get - v_available, 'lines', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('index', idx, 'units', units, 'quantity', p_quantities[idx + 1]) order by w), '[]'::jsonb) into v_lines
  from (select (u ->> 'idx')::integer idx, count(*)::integer units, min((u ->> 'w')::integer) w
    from jsonb_array_elements(v_units) u
    where (u ->> 'r')::boolean and not ((u ->> 'q')::boolean and (u ->> 't')::integer <= v_sets * v_buy)
    group by 1) y;
  return jsonb_build_object('reason', null, 'missingQuantity', p_get * v_sets - v_take, 'units', v_take, 'lines', v_lines,
    'triggers', (select coalesce(jsonb_agg(jsonb_build_object('index', idx, 'units', units) order by idx), '[]'::jsonb)
      from (select (u ->> 'idx')::integer idx, count(*)::integer units from jsonb_array_elements(v_units) u
        where (u ->> 'q')::boolean and (u ->> 't')::integer <= v_sets * v_buy group by 1) y));
end $$;
revoke all on function public.promotion_reward_units(text, integer, integer, boolean, integer[], integer[], integer[], integer[], uuid[], uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- promotion_hand_out: the pieces of one choice (p_set, see cart_promotions) for its buy_x_get_y and free_product
-- promotions. Each offer is self-contained: it takes its triggers and reward pieces as promotion_reward_units does on
-- its own, but only from the pieces no offer before it took, piece by piece (never by line). A piece is the trigger of
-- at most one offer or the reward of at most one offer, never both. Order: the larger discount first (higher
-- reward_percent, then more cents off on the pieces it would take on its own), then the coupon, then the pipeline order.
-- Answer: p_set with each such promotion's rewardLines replaced by the pieces it got ([{"index", "units", "quantity"}],
-- quantity of the line; an offer that cannot be fulfilled from what is left gets none) and "handOut": {"reason",
-- "missingQuantity"} of promotion_reward_units on what was left for it.
-- ---------------------------------------------------------------------------------------------
create function public.promotion_hand_out(p_set jsonb, p_prices integer[], p_quantities integer[], p_products uuid[]) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_set jsonb := coalesce(p_set, '[]'::jsonb); v_used integer[] := array_fill(0, array[cardinality(p_quantities)]);
  v_c jsonb; v_n bigint; v_u jsonb; v_r jsonb; v_k integer; v_need integer; v_units integer; v_mine jsonb;
begin
  for v_c, v_n in select value, n from jsonb_array_elements(v_set) with ordinality x(value, n)
      where value ->> 'type' in ('buy_x_get_y', 'free_product')
      order by (value ->> 'percent')::numeric desc,
        (select coalesce(sum(p_prices[(l ->> 'index')::integer + 1]
            * least((l ->> 'units')::integer, greatest((value ->> 'rewardUnits')::integer - before, 0))), 0)
          from (select l, coalesce(sum((l ->> 'units')::integer) over (order by m rows between unbounded preceding and 1 preceding), 0) before
            from jsonb_array_elements(value -> 'rewardLines') with ordinality y(l, m)) z) desc,
        value ->> 'source' = 'coupon' desc, n loop
    v_u := public.promotion_reward_units(v_c ->> 'type', (v_c ->> 'buyQuantity')::integer, (v_c ->> 'getQuantity')::integer,
      coalesce((v_c ->> 'repeatable')::boolean, false),
      array(select value::integer from jsonb_array_elements_text(v_c -> 'lines')),
      array(select value::integer from jsonb_array_elements_text(v_c -> 'rewardIndexes')),
      p_prices, array(select p_quantities[k] - v_used[k] from generate_series(1, cardinality(p_quantities)) k order by k),
      p_products, (v_c ->> 'choice')::uuid);
    v_mine := '[]'::jsonb;
    if v_u ->> 'reason' is null then
      for v_r in select value from jsonb_array_elements(v_u -> 'triggers') loop
        v_k := (v_r ->> 'index')::integer + 1; v_used[v_k] := v_used[v_k] + (v_r ->> 'units')::integer;
      end loop;
      v_need := (v_u ->> 'units')::integer;
      for v_r in select value from jsonb_array_elements(v_u -> 'lines') loop
        exit when v_need <= 0;
        v_k := (v_r ->> 'index')::integer + 1; v_units := least(v_need, (v_r ->> 'units')::integer);
        v_used[v_k] := v_used[v_k] + v_units; v_need := v_need - v_units;
        v_mine := v_mine || jsonb_build_array(jsonb_build_object('index', v_k - 1, 'units', v_units, 'quantity', p_quantities[v_k]));
      end loop;
    end if;
    v_set := jsonb_set(jsonb_set(v_set, array[(v_n - 1)::text, 'rewardLines'], v_mine), array[(v_n - 1)::text, 'handOut'],
      jsonb_build_object('reason', v_u -> 'reason', 'missingQuantity', coalesce((v_u ->> 'missingQuantity')::integer, 0)));
  end loop;
  return v_set;
end $$;
revoke all on function public.promotion_hand_out(jsonb, integer[], integer[], uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The context now also knows rewardChoices: {"<promotion id>": "<product id>"} (at most 20) or null. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_context(p_context jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_key text; v_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
begin
  if p_context is null or jsonb_typeof(p_context) = 'null' then return '{}'::jsonb; end if;
  if jsonb_typeof(p_context) <> 'object' then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  select k into v_key from jsonb_object_keys(p_context) k
  where k not in ('orderType', 'postalCode', 'couponCode', 'expectedTotalCents', 'rewardChoices') order by k limit 1;
  if v_key is not null then
    raise exception 'Unknown cart context: %', v_key using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  if jsonb_typeof(p_context -> 'orderType') not in ('string', 'null')
     or jsonb_typeof(p_context -> 'postalCode') not in ('string', 'null')
     or jsonb_typeof(p_context -> 'couponCode') not in ('string', 'null')
     or length(p_context ->> 'couponCode') > 64
     or (case when jsonb_typeof(p_context -> 'expectedTotalCents') = 'number'
          then (p_context ->> 'expectedTotalCents')::numeric < 0 or (p_context ->> 'expectedTotalCents')::numeric % 1 <> 0
          else jsonb_typeof(p_context -> 'expectedTotalCents') <> 'null' end)
     or (case when jsonb_typeof(p_context -> 'rewardChoices') = 'object'
          then (select count(*) > 20 or bool_or(e.key !~ v_uuid or jsonb_typeof(e.value) <> 'string' or (e.value #>> '{}') !~ v_uuid)
            from jsonb_each(p_context -> 'rewardChoices') e)
          else jsonb_typeof(p_context -> 'rewardChoices') <> 'null' end) then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  return p_context;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Steps 4, 5 and 8 of price_cart (202610231501) with the reward types. New: p_reward_choices (the context's
-- rewardChoices), "quantity" per line in p_lines, the reasons needs_more_items and reward_missing (after min_order and
-- before not_combinable), and "rewards" in the answer: the buy_x_get_y promotions whose reward piece is missing and every
-- free_product promotion the cart may get (rules and minimum order met), as [{"promotionId", "source", "label",
-- "code", "type", "percent", "quantity" (Y), "missingQuantity" (reward pieces still to add), "chosenProductId" (the
-- customer's choice when it is a reward product, else null), "applied" (in the discounts), "products"
-- (promotion_reward_products)}]. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
drop function public.cart_promotions(uuid, uuid, jsonb, text, text, jsonb, integer, integer);
create function public.cart_promotions(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb, p_order_type text,
  p_coupon_code text, p_lines jsonb, p_subtotal_cents integer, p_delivery_fee_cents integer, p_reward_choices jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_customer public.customers; v_email text; v_phone text; v_order_id uuid; v_code text := public.normalize_coupon_code(p_coupon_code);
  v_code_row public.coupon_codes; v_coupon jsonb; p public.promotions; v_promotion_id uuid; v_source text; v_code_id uuid; v_created_at timestamptz;
  v_n integer := jsonb_array_length(coalesce(p_lines, '[]'::jsonb)); v_totals integer[]; v_menu boolean[]; v_reward boolean[]; v_products uuid[];
  v_quantities integer[]; v_prices integer[]; v_reward_lines integer[]; v_choice uuid; v_units jsonb; v_rewards jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb; v_not_applied jsonb := '[]'::jsonb; v_c jsonb; v_reason text; v_missing integer; v_lines integer[];
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb;
begin
  select coalesce(array_agg((l ->> 'lineTotalCents')::integer order by n), '{}'), coalesce(array_agg(coalesce((l ->> 'isMenu')::boolean, false) order by n), '{}'),
    coalesce(array_agg(coalesce((l ->> 'isReward')::boolean, false) order by n), '{}'), coalesce(array_agg((l ->> 'productId')::uuid order by n), '{}'),
    coalesce(array_agg(greatest(coalesce((l ->> 'quantity')::integer, 1), 1) order by n), '{}')
  into v_totals, v_menu, v_reward, v_products, v_quantities
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality x(l, n);
  select coalesce(array_agg(v_totals[k] / v_quantities[k] order by k), '{}') into v_prices from generate_series(1, v_n) k;
  if p_customer_id is not null then
    select * into v_customer from public.customers where id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;

  -- The coupon: an active code of an active coupon promotion of this tenant, else unknown.
  if v_code is not null then
    select c.* into v_code_row from public.coupon_codes c
    join public.promotions cp on cp.tenant_id = c.tenant_id and cp.id = c.promotion_id and cp.is_active
    where c.tenant_id = p_tenant_id and c.code = v_code and c.is_active;
    v_coupon := jsonb_build_object('code', v_code, 'applied', false, 'reason', case when v_code_row.id is null then 'unknown' end,
      'missingCents', null, 'label', null);
  end if;

  -- Every candidate checked in reason order: active automatic promotions in their time window, then the coupon.
  for v_promotion_id, v_source, v_code_id, v_created_at in
    select a.id, 'automatic', null::uuid, a.created_at from public.promotions a
    where a.tenant_id = p_tenant_id and a.is_active and a.trigger = 'automatic'
      and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    union all
    select v_code_row.promotion_id, 'coupon', v_code_row.id, null where v_code_row.id is not null
    order by 2, 4, 1
  loop
    select * into p from public.promotions where id = v_promotion_id and tenant_id = p_tenant_id;
    v_reason := null; v_missing := null; v_lines := '{}'; v_units := null; v_choice := null; v_reward_lines := '{}';
    if p.starts_at is not null and p.starts_at > now() then v_reason := 'not_started';
    elsif p.ends_at is not null and p.ends_at <= now() then v_reason := 'expired';
    elsif not (p_order_type = any(p.order_types)) then v_reason := 'order_type';
    elsif p.audience = 'new_customers' and p_customer_id is null then v_reason := 'needs_account';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone))) then v_reason := 'not_new_customer';
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone)) >= p.usage_limit_per_customer then
      v_reason := 'usage_limit_customer';
    else
      if p.type <> 'free_delivery' then
        select coalesce(array_agg(k - 1 order by k), '{}') into v_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_covers(p, v_products[k], v_menu[k]);
      end if;
      if p.type <> 'free_delivery' and cardinality(v_lines) = 0 then v_reason := 'no_eligible_items';
      elsif p_subtotal_cents < p.min_order_cents then v_reason := 'min_order'; v_missing := p.min_order_cents - p_subtotal_cents;
      elsif p.type = 'free_delivery' and p_delivery_fee_cents <= 0 then v_reason := 'no_delivery_fee';
      elsif p.type in ('buy_x_get_y', 'free_product') then
        -- The reward pieces: lines of the reward targets (no loyalty reward, not free already); the customer's choice
        -- counts for free_product only, and only when it is a reward product in the cart.
        select coalesce(array_agg(k - 1 order by k), '{}') into v_reward_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_targets_cover(p, v_products[k], v_menu[k], 'reward');
        if p.type = 'free_product' and jsonb_typeof(p_reward_choices -> p.id::text) = 'string' then
          select x.id into v_choice from public.products x
          where x.tenant_id = p_tenant_id and x.id = (p_reward_choices ->> p.id::text)::uuid
            and exists (select 1 from unnest(v_reward_lines) r where v_products[r + 1] = x.id);
        end if;
        v_units := public.promotion_reward_units(p.type, p.buy_quantity, p.get_quantity, p.repeatable, v_lines, v_reward_lines,
          v_prices, v_quantities, v_products, v_choice);
        v_reason := v_units ->> 'reason';
        -- listed: what rewards shows when the offer is not in the winning choice; in it, the hand-out decides (below).
        if v_reason is null or v_reason = 'reward_missing' then
          v_rewards := v_rewards || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
            'code', case when v_code_id is not null then v_code end, 'type', p.type, 'percent', p.reward_percent, 'quantity', p.get_quantity,
            'missingQuantity', (v_units ->> 'missingQuantity')::integer, 'chosenProductId', v_choice, 'applied', false,
            'products', public.promotion_reward_products(p), 'listed', p.type = 'free_product' or v_reason = 'reward_missing'));
        end if;
      end if;
    end if;
    v_c := jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label, 'code', case when v_code_id is not null then v_code end,
      'codeId', v_code_id, 'type', p.type, 'percent', coalesce(p.percent, p.reward_percent), 'amountCents', p.amount_cents, 'combinable', p.is_combinable,
      'lines', to_jsonb(v_lines), 'rewardUnits', coalesce((v_units ->> 'units')::integer, 0), 'rewardLines', coalesce(v_units -> 'lines', '[]'::jsonb),
      'buyQuantity', p.buy_quantity, 'getQuantity', p.get_quantity, 'repeatable', p.repeatable, 'rewardIndexes', to_jsonb(v_reward_lines), 'choice', v_choice);
    if v_reason is null then
      v_candidates := v_candidates || jsonb_build_array(v_c);
    else
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
        'code', v_c -> 'code', 'reason', v_reason, 'missingCents', v_missing));
    end if;
    if v_code_id is not null then
      v_coupon := v_coupon || jsonb_build_object('reason', v_reason, 'missingCents', v_missing, 'label', p.public_label);
    end if;
  end loop;

  -- The choices: each non-combinable promotion alone, all combinable ones together (automatic ones first, then the
  -- coupon, as in the pipeline), and, when one of them is not combinable, all buy_x_get_y and free_product offers
  -- together: each offer is self-contained and applies whenever its own condition is met (promotion_hand_out). The one
  -- with the largest discount wins; on a tie the one with the coupon, then the earlier choice (the non-combinable
  -- buy_x_get_y and free_product offers alone come last, so on a tie the offers together win).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' not in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where (value ->> 'combinable')::boolean;
  if v_set is not null then v_options := v_options || jsonb_build_array(v_set); end if;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where value ->> 'type' in ('buy_x_get_y', 'free_product');
  if v_set is not null and exists (select 1 from jsonb_array_elements(v_set) c where not (c ->> 'combinable')::boolean) then
    v_options := v_options || jsonb_build_array(v_set);
  end if;
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  for v_set in select value from jsonb_array_elements(v_options) loop
    v_set := public.promotion_hand_out(v_set, v_prices, v_quantities, v_products);
    v_result := public.cart_promotions_apply(v_set, v_totals, p_delivery_fee_cents) || jsonb_build_object('set', v_set);
    if v_best is null or (v_result ->> 'valueCents')::integer > (v_best ->> 'valueCents')::integer
       or ((v_result ->> 'valueCents')::integer = (v_best ->> 'valueCents')::integer
           and (v_result ->> 'hasCoupon')::boolean and not (v_best ->> 'hasCoupon')::boolean) then
      v_best := v_result;
    end if;
  end loop;
  v_best := coalesce(v_best, public.cart_promotions_apply('[]'::jsonb, v_totals, p_delivery_fee_cents));

  -- Candidates outside the winning choice (not_combinable) or without effect in it (no_discount).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    v_reason := case
      when not exists (select 1 from jsonb_array_elements(v_best -> 'members') m where m = v_c -> 'promotionId') then 'not_combinable'
      when not exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d where d -> 'promotionId' = v_c -> 'promotionId') then 'no_discount' end;
    if v_reason is not null then
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', v_c -> 'promotionId', 'source', v_c -> 'source',
        'label', v_c -> 'label', 'code', v_c -> 'code', 'reason', v_reason, 'missingCents', null));
    end if;
    if v_c ->> 'source' = 'coupon' then
      v_coupon := v_coupon || jsonb_build_object('applied', v_reason is null, 'reason', v_reason);
    end if;
  end loop;
  -- The rewards: an offer of the winning choice as the hand-out left it (a buy_x_get_y that lost its reward piece to
  -- another offer asks for one more; a free product says how many are still missing); any other as on its own.
  select coalesce(jsonb_agg((r - 'listed') || jsonb_build_object('applied', exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d
      where d -> 'promotionId' = r -> 'promotionId'), 'missingQuantity', coalesce((h ->> 'missingQuantity')::integer, (r ->> 'missingQuantity')::integer))
    order by n) filter (where case when h is null then (r ->> 'listed')::boolean else r ->> 'type' = 'free_product' or h ->> 'reason' = 'reward_missing' end), '[]'::jsonb)
  into v_rewards from jsonb_array_elements(v_rewards) with ordinality x(r, n)
  left join lateral (select m -> 'handOut' h from jsonb_array_elements(coalesce(v_best -> 'set', '[]'::jsonb)) m
    where m -> 'promotionId' = r -> 'promotionId') y on true;

  select coalesce(jsonb_agg(to_jsonb(coalesce((v_best -> 'lineDiscounts' ->> (k - 1))::integer, 0)) order by k), '[]'::jsonb) into v_line_discounts
  from generate_series(1, v_n) k;
  return jsonb_build_object('discounts', v_best -> 'discounts', 'lineDiscounts', v_line_discounts,
    'discountCents', (select coalesce(sum(value::integer), 0) from jsonb_array_elements_text(v_line_discounts)),
    'deliveryDiscountCents', (v_best ->> 'deliveryDiscountCents')::integer, 'coupon', v_coupon, 'notApplied', v_not_applied,
    'rewards', v_rewards);
end $$;
revoke all on function public.cart_promotions(uuid, uuid, jsonb, text, text, jsonb, integer, integer, jsonb) from public, anon, authenticated;

-- One choice applied in order on what is left (202610231501). New: buy_x_get_y and free_product take reward_percent of
-- what is left of their reward pieces (rewardLines, handed out by promotion_hand_out, one promotion per piece), rounded
-- half up, in the pipeline order; each priced from what is left of its line's unrewarded pieces (v_open; percent_off and
-- amount_off take from them in proportion).
create or replace function public.cart_promotions_apply(p_set jsonb, p_totals integer[], p_delivery_fee_cents integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_left integer[] := coalesce(p_totals, '{}'); v_fee_left integer := greatest(coalesce(p_delivery_fee_cents, 0), 0);
  v_c jsonb; v_lines integer[]; v_base bigint; v_amount integer; v_shares jsonb; v_allocations jsonb; v_delivery integer;
  v_discounts jsonb := '[]'::jsonb; v_value integer := 0; v_delivery_total integer := 0; j integer; v_share integer; v_r jsonb; v_k integer;
  v_open integer[] := coalesce(p_totals, '{}'); v_rewarded integer[] := array_fill(0, array[cardinality(coalesce(p_totals, '{}'))]);
  v_free integer; v_units integer;
begin
  for v_c in select value from jsonb_array_elements(coalesce(p_set, '[]'::jsonb)) loop
    v_amount := 0; v_delivery := 0; v_allocations := '[]'::jsonb;
    if v_c ->> 'type' = 'free_delivery' then
      v_delivery := v_fee_left; v_fee_left := 0;
    elsif v_c ->> 'type' in ('buy_x_get_y', 'free_product') then
      for v_r in select value from jsonb_array_elements(v_c -> 'rewardLines') loop
        v_k := (v_r ->> 'index')::integer + 1;
        v_free := (v_r ->> 'quantity')::integer - v_rewarded[v_k];
        v_units := (v_r ->> 'units')::integer;
        v_share := least(v_left[v_k], round(v_open[v_k]::numeric * v_units * (v_c ->> 'percent')::numeric / (v_free * 100))::integer);
        v_open[v_k] := v_open[v_k] - round(v_open[v_k]::numeric * v_units / v_free)::integer;
        v_rewarded[v_k] := v_rewarded[v_k] + v_units;
        if v_share > 0 then
          v_left[v_k] := v_left[v_k] - v_share; v_amount := v_amount + v_share;
          v_allocations := v_allocations || jsonb_build_array(jsonb_build_object('index', v_k - 1, 'discountCents', v_share));
        end if;
      end loop;
    else
      select coalesce(array_agg(value::integer order by n), '{}') into v_lines from jsonb_array_elements_text(v_c -> 'lines') with ordinality x(value, n);
      select coalesce(sum(v_left[k + 1]), 0) into v_base from unnest(v_lines) k;
      v_amount := case when v_c ->> 'type' = 'percent_off' then round(v_base * (v_c ->> 'percent')::numeric / 100)::integer
        else least((v_c ->> 'amountCents')::bigint, v_base)::integer end;
      if v_amount > 0 then
        v_shares := public.bundle_shares(v_amount, (select jsonb_agg(jsonb_build_object('weightCents', v_left[k + 1], 'rate', 0) order by n)
          from unnest(v_lines) with ordinality u(k, n)));
        for j in 1 .. cardinality(v_lines) loop
          v_share := (v_shares ->> (j - 1))::integer;
          if v_share > 0 then
            v_open[v_lines[j] + 1] := v_open[v_lines[j] + 1] - round(v_open[v_lines[j] + 1]::numeric * v_share / v_left[v_lines[j] + 1])::integer;
            v_left[v_lines[j] + 1] := v_left[v_lines[j] + 1] - v_share;
            v_allocations := v_allocations || jsonb_build_array(jsonb_build_object('index', v_lines[j], 'discountCents', v_share));
          end if;
        end loop;
      end if;
    end if;
    if v_amount > 0 or v_delivery > 0 then
      v_discounts := v_discounts || jsonb_build_array(jsonb_build_object('promotionId', v_c -> 'promotionId', 'source', v_c -> 'source',
        'label', v_c -> 'label', 'code', v_c -> 'code', 'codeId', v_c -> 'codeId', 'type', v_c -> 'type', 'discountCents', v_amount,
        'deliveryDiscountCents', v_delivery, 'lines', v_allocations));
      v_value := v_value + v_amount + v_delivery; v_delivery_total := v_delivery_total + v_delivery;
    end if;
  end loop;
  return jsonb_build_object('valueCents', v_value,
    'hasCoupon', exists (select 1 from jsonb_array_elements(v_discounts) d where d ->> 'source' = 'coupon'),
    'members', coalesce((select jsonb_agg(value -> 'promotionId') from jsonb_array_elements(coalesce(p_set, '[]'::jsonb))), '[]'::jsonb),
    'discounts', v_discounts,
    'lineDiscounts', (select coalesce(jsonb_agg(to_jsonb(coalesce(p_totals[k], 0) - coalesce(v_left[k], 0)) order by k), '[]'::jsonb)
      from generate_series(1, cardinality(coalesce(p_totals, '{}'))) k),
    'deliveryDiscountCents', v_delivery_total);
end $$;

-- ---------------------------------------------------------------------------------------------
-- price_cart (202610231501) with the reward steps: each line's quantity goes to cart_promotions with the context's
-- rewardChoices, and the answer also carries "rewards" (cart_promotions). Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.price_cart(p_tenant_id uuid, p_customer_id uuid, p_context jsonb, p_items jsonb, p_buyer jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_context jsonb := public.cart_context(p_context); v_order_type text; v_postal_code text;
  v_lines jsonb := '[]'::jsonb; v_line jsonb; v_index integer := -1; v_product record; v_quantity integer;
  v_option_ids uuid[]; v_priced jsonb; v_options_snapshot jsonb; v_unit_total integer; v_subtotal integer := 0;
  v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[] := '{}'; v_menu jsonb; v_components jsonb;
  v_delivery_settings record; v_delivery_zone record; v_delivery jsonb; v_delivery_fee integer := 0;
  v_discount integer := 0; v_delivery_discount integer := 0; v_total integer; v_vat jsonb;
  v_meta jsonb := '[]'::jsonb; v_promotions jsonb;
begin
  v_order_type := coalesce(v_context ->> 'orderType', 'pickup');
  if v_order_type not in ('pickup', 'delivery') then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_order_type', 'message', 'Invalid order type',
      'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
  end if;
  if coalesce(jsonb_typeof(p_items), '') <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'cart_empty', 'message', 'Cart is empty',
      'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
  end if;

  -- Steps 1-3: per line the product's price (0 for a loyalty reward), its options, a menu's price with its slots and
  -- the options of its components.
  for v_line in select value from jsonb_array_elements(p_items) loop
    v_index := v_index + 1;
    v_quantity := greatest(1, least(99, coalesce((v_line ->> 'quantity')::integer, 1)));
    select p.id, p.name, coalesce(p.selling_price_gross_cents, p.price_cents) unit_price, p.tax_rate into v_product
    from public.products p
    where p.id = (v_line ->> 'product_id')::uuid and p.tenant_id = p_tenant_id and p.is_available = true and not p.is_sold_out;
    if not found then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'product_unavailable',
        'message', 'A product is no longer available', 'errcode', 'P0001', 'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_card_id := nullif(v_line ->> 'stamp_card_id', '')::uuid;
    if v_card_id is not null then
      if p_customer_id is null then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'loyalty_account_required',
          'message', 'Loyalty rewards require a customer account', 'hint', 'loyalty_account_required', 'errcode', '22023',
          'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
      end if;
      select c.* into v_card from public.loyalty_stamp_cards c
      where c.id = v_card_id and c.tenant_id = p_tenant_id and c.is_active and c.reward_product_id = v_product.id;
      -- The order RPC locks the customer row before it calls this, so concurrent redemptions are counted here in turn.
      if not found or coalesce((v_line ->> 'quantity')::integer, 1) <> 1 or v_card_id = any(v_redeemed)
         or public.loyalty_card_stamps(v_card, p_customer_id) < v_card.stamps_required then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'loyalty_reward_unavailable',
          'message', 'Loyalty reward not available', 'hint', 'loyalty_reward_unavailable', 'errcode', '22023',
          'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
      end if;
      v_redeemed := v_redeemed || v_card_id;
      v_product.unit_price := 0;
    end if;
    select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_option_ids
    from jsonb_array_elements_text(coalesce(v_line -> 'option_ids', '[]'::jsonb));
    v_menu := public.product_menu_config(p_tenant_id, v_product.id);
    v_components := v_line -> 'component_options';
    if v_menu is null then
      if coalesce(jsonb_typeof(v_components), 'null') <> 'null' and v_components <> '[]'::jsonb then
        v_priced := jsonb_build_object('ok', false, 'error', 'component_mismatch');
      else
        v_priced := public.option_selection(public.product_option_config(p_tenant_id, v_product.id), to_jsonb(v_option_ids));
      end if;
    else
      -- The ids of each component's options in their canonical form, like option_ids.
      if jsonb_typeof(v_components) = 'array' then
        begin
          select coalesce(jsonb_agg(case when jsonb_typeof(c) = 'array' then (select coalesce(jsonb_agg(to_jsonb((e #>> '{}')::uuid) order by m), '[]'::jsonb)
              from jsonb_array_elements(c) with ordinality y(e, m)) else c end order by n), '[]'::jsonb)
          into v_components from jsonb_array_elements(v_components) with ordinality x(c, n);
        exception when invalid_text_representation then
          v_priced := jsonb_build_object('ok', false, 'error', 'unknown_option');
        end;
      end if;
      if v_priced is null then
        v_priced := public.menu_selection(jsonb_set(v_menu, '{priceCents}', to_jsonb(v_product.unit_price)),
          jsonb_build_object('optionIds', to_jsonb(v_option_ids), 'componentOptions', v_components));
      end if;
    end if;
    if not (v_priced ->> 'ok')::boolean then
      return jsonb_build_object('ok', false, 'error', case v_priced ->> 'error'
          when 'unknown_option' then jsonb_build_object('code', 'option_unknown', 'message', 'Invalid product option', 'hint', 'option_unknown')
          when 'component_mismatch' then jsonb_build_object('code', 'option_component_mismatch', 'message', 'Invalid product option', 'hint', 'option_component_mismatch')
          else jsonb_build_object('code', 'option_' || (v_priced ->> 'error'), 'message', 'Product option requirements are not satisfied',
            'hint', 'option_' || (v_priced ->> 'error')) end
        || jsonb_build_object('errcode', 'P0001', 'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x -> 'id', 'name', x -> 'name', 'group_id', x -> 'groupId', 'price_delta_cents', x -> 'chargeCents',
        'tax_rate', x -> 'taxRate') || jsonb_strip_nulls(jsonb_build_object('product_id', x -> 'productId', 'included_cents', x -> 'includedCents',
        'parent_id', x -> 'parentId')) order by n), '[]'::jsonb)
    into v_options_snapshot from jsonb_array_elements(v_priced -> 'options') with ordinality o(x, n);
    v_unit_total := v_product.unit_price + (v_priced ->> 'chargeCents')::integer;
    v_subtotal := v_subtotal + (v_unit_total * v_quantity);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('productId', v_product.id, 'productName', v_product.name,
      'quantity', v_quantity, 'unitPriceCents', v_unit_total, 'lineTotalCents', v_unit_total * v_quantity, 'discountCents', 0, 'taxRate', v_product.tax_rate,
      'options', v_options_snapshot, 'preparationNote', nullif(trim(coalesce(v_line ->> 'preparation_note', '')), ''),
      'stampCard', case when v_card_id is null then null
        else jsonb_build_object('id', v_card.id, 'name', v_card.name, 'stampsRequired', v_card.stamps_required) end));
    v_meta := v_meta || jsonb_build_array(jsonb_build_object('productId', v_product.id, 'lineTotalCents', v_unit_total * v_quantity,
      'quantity', v_quantity, 'isMenu', v_menu is not null, 'isReward', v_card_id is not null));
    v_priced := null;
  end loop;

  -- Step 7 (found first, applied in its place): delivery fee of the zone of the postal code; the zone's minimum order
  -- counts the goods (subtotal, before discounts).
  if v_order_type = 'delivery' then
    select * into v_delivery_settings from public.tenant_delivery_settings where tenant_id = p_tenant_id;
    if not found or not v_delivery_settings.is_enabled then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_unavailable',
        'message', 'Delivery is currently unavailable', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    -- The order RPC refuses an order without a postal code before pricing; a quote may come before the address.
    if v_context ->> 'postalCode' is null then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_address_required',
        'message', 'Delivery address is required', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_postal_code := public.normalize_postal_code(v_context ->> 'postalCode');
    select z.* into v_delivery_zone from public.tenant_delivery_zones z
    join public.tenant_delivery_zone_postal_codes zp on zp.zone_id = z.id and zp.tenant_id = z.tenant_id
    where z.tenant_id = p_tenant_id and z.is_active = true and public.normalize_postal_code(zp.postal_code) = v_postal_code limit 1;
    if not found then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_outside_area',
        'message', 'Delivery address is outside the delivery area', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_delivery := jsonb_build_object('zoneId', v_delivery_zone.id, 'zoneName', v_delivery_zone.name,
      'feeCents', v_delivery_zone.delivery_fee_cents, 'minimumOrderCents', v_delivery_zone.minimum_order_cents);
    if v_subtotal < v_delivery_zone.minimum_order_cents then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_minimum_not_reached',
        'message', 'Minimum order value for delivery is not reached', 'errcode', 'P0001',
        'missingCents', v_delivery_zone.minimum_order_cents - v_subtotal), 'lines', v_lines, 'subtotalCents', v_subtotal,
        'delivery', v_delivery);
    end if;
    v_delivery_fee := v_delivery_zone.delivery_fee_cents;
  end if;

  -- Steps 4, 5 and 8: automatic promotions, the coupon (at most one code) and the delivery discount, with the
  -- combination rules and the customer's reward choices (cart_promotions). Step 6 (referral / partner benefit): Phase C.
  v_promotions := public.cart_promotions(p_tenant_id, p_customer_id, p_buyer, v_order_type, v_context ->> 'couponCode', v_meta, v_subtotal, v_delivery_fee,
    v_context -> 'rewardChoices');
  select coalesce(jsonb_agg(l || jsonb_build_object('discountCents', coalesce((v_promotions -> 'lineDiscounts' ->> (n - 1)::integer)::integer, 0)) order by n), '[]'::jsonb)
  into v_lines from jsonb_array_elements(v_lines) with ordinality x(l, n);
  v_discount := (v_promotions ->> 'discountCents')::integer;
  v_delivery_discount := (v_promotions ->> 'deliveryDiscountCents')::integer;

  -- Step 9: the total.
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee - v_delivery_discount);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', (select coalesce(jsonb_agg(d - 'codeId'), '[]'::jsonb) from jsonb_array_elements(v_promotions -> 'discounts') d),
    'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', v_promotions -> 'notApplied',
    'coupon', v_promotions -> 'coupon', 'rewards', v_promotions -> 'rewards');
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin (202610231801) with the reward types: promotion_snapshot (and so get_promotions_v1 and the audit) also carries
-- "buyQuantity", "getQuantity", "rewardPercent", "repeatable" and each target's "role" (qualifier | reward);
-- save_promotion_v1 also takes them, checked like the table: buy_x_get_y needs buyQuantity and getQuantity (1 to 99) and
-- rewardPercent (over 0 to 100); free_product getQuantity and rewardPercent, no buyQuantity, never repeatable; the other
-- types none of them. Reward targets only for these two types, each target at most once per role. A save without
-- "role" keeps every target a qualifier row, as before. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.promotion_snapshot(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'publicLabel', p.public_label, 'trigger', p.trigger, 'type', p.type,
    'percent', p.percent, 'amountCents', p.amount_cents, 'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at,
    'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types), 'audience', p.audience, 'newCustomerDays', p.new_customer_days,
    'bundleRule', p.bundle_rule, 'isCombinable', p.is_combinable, 'usageLimitTotal', p.usage_limit_total,
    'usageLimitPerCustomer', p.usage_limit_per_customer, 'isActive', p.is_active, 'buyQuantity', p.buy_quantity,
    'getQuantity', p.get_quantity, 'rewardPercent', p.reward_percent, 'repeatable', p.repeatable,
    'targets', coalesce((select jsonb_agg(jsonb_build_object('productId', t.product_id, 'categoryId', t.category_id, 'exclude', t.exclude, 'role', t.role)
      order by t.role, t.exclude, t.product_id nulls last, t.category_id) from public.promotion_targets t
      where t.tenant_id = p.tenant_id and t.promotion_id = p.id), '[]'::jsonb))
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.promotion_snapshot(uuid) from public, anon, authenticated;

create or replace function public.save_promotion_v1(p_tenant_id uuid, p_promotion jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_promotion; v_id uuid; v_name text; v_label text; v_trigger text; v_type text;
  v_percent numeric; v_amount numeric; v_min numeric; v_starts timestamptz; v_ends timestamptz; v_order_types text[];
  v_audience text; v_days numeric; v_bundle text; v_total numeric; v_customer numeric; v_targets jsonb := '[]'::jsonb;
  t jsonb; v_product uuid; v_category uuid; v_before jsonb; v_after jsonb; v_buy numeric; v_get numeric; v_reward numeric;
  v_repeatable boolean; v_target_role text; v_bxgy boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('id','name','publicLabel','trigger','type','percent','amountCents',
       'minOrderCents','startsAt','endsAt','orderTypes','audience','newCustomerDays','bundleRule','isCombinable','usageLimitTotal',
       'usageLimitPerCustomer','isActive','targets','buyQuantity','getQuantity','rewardPercent','repeatable'))
     or coalesce(jsonb_typeof(j -> 'id'), 'null') not in ('null','string')
     or jsonb_typeof(j -> 'name') is distinct from 'string' or jsonb_typeof(j -> 'publicLabel') is distinct from 'string'
     or jsonb_typeof(j -> 'trigger') is distinct from 'string' or jsonb_typeof(j -> 'type') is distinct from 'string'
     or coalesce(jsonb_typeof(j -> 'percent'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'amountCents'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'minOrderCents'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'startsAt'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(j -> 'endsAt'), 'null') not in ('null','string')
     or jsonb_typeof(j -> 'orderTypes') is distinct from 'array'
     or jsonb_typeof(j -> 'audience') is distinct from 'string'
     or coalesce(jsonb_typeof(j -> 'newCustomerDays'), 'null') not in ('null','number')
     or jsonb_typeof(j -> 'bundleRule') is distinct from 'string'
     or jsonb_typeof(j -> 'isCombinable') is distinct from 'boolean'
     or coalesce(jsonb_typeof(j -> 'usageLimitTotal'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'usageLimitPerCustomer'), 'null') not in ('null','number')
     or jsonb_typeof(j -> 'isActive') is distinct from 'boolean'
     or coalesce(jsonb_typeof(j -> 'targets'), 'null') not in ('null','array')
     or coalesce(jsonb_typeof(j -> 'buyQuantity'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'getQuantity'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'rewardPercent'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'repeatable'), 'null') not in ('null','boolean') then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(j -> 'orderTypes') o where jsonb_typeof(o) <> 'string')
     or jsonb_array_length(coalesce(j -> 'targets', '[]'::jsonb)) > 100 then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  begin
    v_id := (j ->> 'id')::uuid;
    v_starts := (j ->> 'startsAt')::timestamptz;
    v_ends := (j ->> 'endsAt')::timestamptz;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception 'invalid promotion' using errcode = '22023';
  end;
  v_name := btrim(j ->> 'name');
  v_label := btrim(j ->> 'publicLabel');
  v_trigger := j ->> 'trigger';
  v_type := j ->> 'type';
  v_percent := (j ->> 'percent')::numeric;
  v_amount := (j ->> 'amountCents')::numeric;
  v_min := coalesce((j ->> 'minOrderCents')::numeric, 0);
  v_audience := j ->> 'audience';
  v_days := (j ->> 'newCustomerDays')::numeric;
  v_bundle := j ->> 'bundleRule';
  v_total := (j ->> 'usageLimitTotal')::numeric;
  v_customer := (j ->> 'usageLimitPerCustomer')::numeric;
  v_buy := (j ->> 'buyQuantity')::numeric;
  v_get := (j ->> 'getQuantity')::numeric;
  v_reward := (j ->> 'rewardPercent')::numeric;
  v_repeatable := coalesce((j ->> 'repeatable')::boolean, false);
  v_bxgy := v_type in ('buy_x_get_y', 'free_product');
  select coalesce(array_agg(o order by array_position(array['pickup','delivery'], o)), '{}') into v_order_types
  from (select distinct value o from jsonb_array_elements_text(j -> 'orderTypes')) x;
  if length(v_name) not between 1 and 120 or length(v_label) not between 1 and 80
     or v_trigger not in ('automatic','coupon') or v_type not in ('percent_off','amount_off','free_delivery','buy_x_get_y','free_product')
     or (v_bxgy and (v_percent is not null or v_amount is not null or v_get is null or v_get <> trunc(v_get) or v_get not between 1 and 99
       or v_reward is null or v_reward <= 0 or v_reward > 100 or v_reward <> round(v_reward, 2)))
     or (v_type = 'buy_x_get_y' and (v_buy is null or v_buy <> trunc(v_buy) or v_buy not between 1 and 99))
     or (v_type = 'free_product' and (v_buy is not null or v_repeatable))
     or (not v_bxgy and (v_buy is not null or v_get is not null or v_reward is not null or v_repeatable))
     or (v_type = 'percent_off' and (v_percent is null or v_percent <= 0 or v_percent > 100 or v_percent <> round(v_percent, 2) or v_amount is not null))
     or (v_type = 'amount_off' and (v_amount is null or v_amount <> trunc(v_amount) or v_amount not between 1 and 10000000 or v_percent is not null))
     or (v_type = 'free_delivery' and (v_percent is not null or v_amount is not null))
     or v_min <> trunc(v_min) or v_min not between 0 and 10000000
     or (v_starts is not null and v_ends is not null and v_starts >= v_ends)
     or cardinality(v_order_types) = 0 or not (v_order_types <@ array['pickup','delivery'])
     or (v_type = 'free_delivery' and not ('delivery' = any(v_order_types)))
     or v_audience not in ('all','new_customers')
     or (v_days is not null and (v_audience <> 'new_customers' or v_days <> trunc(v_days) or v_days not between 1 and 3650))
     or v_bundle not in ('exclude','include','only')
     or (v_total is not null and (v_total <> trunc(v_total) or v_total not between 1 and 10000000))
     or (v_customer is not null and (v_customer <> trunc(v_customer) or v_customer not between 1 and 10000))
     or (v_type = 'free_delivery' and jsonb_array_length(coalesce(j -> 'targets', '[]'::jsonb)) > 0) then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  -- Filters: one product or one category each, each at most once per role; reward rows (the reward choice group) only
  -- for buy_x_get_y and free_product.
  for t in select value from jsonb_array_elements(coalesce(j -> 'targets', '[]'::jsonb)) loop
    if jsonb_typeof(t) <> 'object' or exists (select 1 from jsonb_object_keys(t) k where k not in ('productId','categoryId','exclude','role'))
       or coalesce(jsonb_typeof(t -> 'role'), 'null') not in ('null','string')
       or coalesce(jsonb_typeof(t -> 'productId'), 'null') not in ('null','string')
       or coalesce(jsonb_typeof(t -> 'categoryId'), 'null') not in ('null','string')
       or jsonb_typeof(t -> 'exclude') is distinct from 'boolean' then
      raise exception 'invalid promotion' using errcode = '22023';
    end if;
    begin
      v_product := (t ->> 'productId')::uuid;
      v_category := (t ->> 'categoryId')::uuid;
    exception when invalid_text_representation then
      raise exception 'invalid promotion' using errcode = '22023';
    end;
    v_target_role := coalesce(t ->> 'role', 'qualifier');
    if num_nonnulls(v_product, v_category) <> 1 or v_target_role not in ('qualifier','reward') or (v_target_role = 'reward' and not v_bxgy)
       or exists (select 1 from jsonb_array_elements(v_targets) e where e ->> 'productId' is not distinct from v_product::text
         and e ->> 'categoryId' is not distinct from v_category::text and e ->> 'role' = v_target_role) then
      raise exception 'invalid promotion' using errcode = '22023';
    end if;
    if v_product is not null and not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_product) then
      raise exception 'unknown product' using errcode = '22023';
    end if;
    if v_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_category) then
      raise exception 'unknown category' using errcode = '22023';
    end if;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object('productId', v_product, 'categoryId', v_category, 'exclude', t -> 'exclude', 'role', v_target_role));
  end loop;

  -- Serializes the promotion writes of a tenant (promotion limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    perform 1 from public.promotions where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
    if v_trigger <> 'coupon' and exists (select 1 from public.coupon_codes where tenant_id = p_tenant_id and promotion_id = v_id) then
      raise exception 'promotion has codes' using errcode = '22023';
    end if;
    v_before := public.promotion_snapshot(v_id);
    update public.promotions set name = v_name, public_label = v_label, trigger = v_trigger, type = v_type, percent = v_percent,
      amount_cents = v_amount, min_order_cents = v_min, starts_at = v_starts, ends_at = v_ends, order_types = v_order_types,
      audience = v_audience, new_customer_days = v_days, bundle_rule = v_bundle, is_combinable = (j ->> 'isCombinable')::boolean,
      usage_limit_total = v_total, usage_limit_per_customer = v_customer, is_active = (j ->> 'isActive')::boolean,
      buy_quantity = v_buy, get_quantity = v_get, reward_percent = v_reward, repeatable = v_repeatable
    where id = v_id;
    delete from public.promotion_targets where tenant_id = p_tenant_id and promotion_id = v_id;
  else
    if (select count(*) from public.promotions where tenant_id = p_tenant_id) >= 200 then
      raise exception 'too many promotions' using errcode = '23514';
    end if;
    insert into public.promotions(tenant_id, name, public_label, trigger, type, percent, amount_cents, min_order_cents, starts_at, ends_at,
      order_types, audience, new_customer_days, bundle_rule, is_combinable, usage_limit_total, usage_limit_per_customer, is_active,
      buy_quantity, get_quantity, reward_percent, repeatable)
    values (p_tenant_id, v_name, v_label, v_trigger, v_type, v_percent, v_amount, v_min, v_starts, v_ends, v_order_types, v_audience,
      v_days, v_bundle, (j ->> 'isCombinable')::boolean, v_total, v_customer, (j ->> 'isActive')::boolean, v_buy, v_get, v_reward, v_repeatable)
    returning id into v_id;
  end if;
  insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id, exclude, role)
  select p_tenant_id, v_id, (e ->> 'productId')::uuid, (e ->> 'categoryId')::uuid, (e ->> 'exclude')::boolean, e ->> 'role'
  from jsonb_array_elements(v_targets) e;
  v_after := public.promotion_snapshot(v_id);
  if v_after is distinct from v_before then
    update public.promotions set updated_at = now() where id = v_id and v_before is not null;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'promotion.created' else 'promotion.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_promotions_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_promotion_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_promotion_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's offers (202610231901) with the reward types: also "buyQuantity", "getQuantity", "rewardPercent",
-- "repeatable"; "includes" and "excludes" are the qualifier targets only (buy_x_get_y: what the customer buys), and
-- "rewards" the reward targets ([{"kind", "name"}]; none: the qualifier targets). Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_storefront_promotions_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('now', now(), 'promotions', coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'label', p.public_label, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents,
      'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at, 'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types),
      'newCustomersOnly', p.audience = 'new_customers', 'bundleRule', p.bundle_rule, 'buyQuantity', p.buy_quantity,
      'getQuantity', p.get_quantity, 'rewardPercent', p.reward_percent, 'repeatable', p.repeatable,
      'includes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'qualifier' and not t.exclude), '[]'::jsonb),
      'excludes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'qualifier' and t.exclude), '[]'::jsonb),
      'rewards', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'reward' and not t.exclude), '[]'::jsonb))
    order by p.ends_at nulls last, p.created_at, p.id), '[]'::jsonb))
  from public.promotions p
  join public.tenants tn on tn.id = p.tenant_id and tn.is_active
  where p.tenant_id = p_tenant_id and p.is_active and p.trigger = 'automatic'
    and (p.starts_at is null or p.starts_at <= now()) and (p.ends_at is null or p.ends_at > now())
    and (p.usage_limit_total is null or (select count(*) from public.promotion_redemptions r
      join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
      where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled'
        and o.payment_status not in ('refunded', 'failed')) < p.usage_limit_total)
$$;
