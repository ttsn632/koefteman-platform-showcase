-- The price run with the extended rewards (plan E3, docs/PREISBERECHNUNG.md, docs/GUTHABEN_PUNKTE.md): price_cart
-- (202610241301) gets the menu price modes (202610241702), the promotion priorities and the customer credit as step 9;
-- the final price and VAT become step 10. The promotion steps 4, 5 and 8 keep their rules.
-- * Steps 1-3: a menu line costs menu_selection's menuPriceCents plus its charges (the fixed price as before, or the
--   sum of the chosen products minus percent / amount). A loyalty reward menu is priced in the fixed mode at 0, as before.
-- * Steps 4/5 (cart_promotions): automatic promotions are checked, offered as choices and stacked by priority (higher
--   first), then by age as before; on an equal discount the coupon still wins first, then the choice with the highest
--   priority of its automatic promotions, then the earlier choice. The best discount still wins: a priority never
--   beats a larger discount.
-- * Step 9 (cart_credit): the credit of the customer account (customer_credit_balance, guests have none) pays what is
--   left of the order after all discounts and the delivery discount, up to that amount. It is shared over the lines and
--   the delivery fee in proportion to what is left of them (bundle_shares, whole cents) and taken off like a discount:
--   lines carry it in discountCents, the fee in deliveryDiscountCents, so the VAT and the stored order work as for the
--   promotions. The answer lists it in "discounts" as {"source": "credit", "label": "Guthaben", "type": "credit"} after
--   the promotions and names it in "credit": {"balanceCents", "appliedCents"} (null for a guest).
-- * Order RPC: locks the customer row before pricing when the account has credit rows (like a loyalty reward), so two
--   orders of one account use the same credit in turn; writes the redemption row (customer_credit_entries, kind
--   redemption, with delivery part and order items) and no promotion_redemptions row for it. The credit comes back
--   when the order is cancelled (also expired unpaid) or refunded; a failed payment keeps it reserved, since it can
--   still be confirmed late (customer_credit_balance). orders.discount_cents
--   includes the credit, so total_cents stays subtotal_cents + delivery_fee_cents - discount_cents.
-- * order_discounts lists the credit as "Guthaben" after the promotions, so the e-mail, the customer's order list and
--   the confirmation show it above the total.
-- Credit is taken off as a price reduction (a credit granted for free, e.g. goodwill or a reward). Credit sold for
-- money (a voucher bought) is a means of payment, not a discount, and is not supported here.

-- ---------------------------------------------------------------------------------------------
-- Steps 4, 5 and 8 (202610241301, with the reward types and choices) with the priorities: the candidates are checked in the order automatic promotions by
-- priority (highest first), then by age, then the coupon. That order is the order of the choices (ties: the coupon,
-- then the higher top priority, then the earlier one) and of the stacked combinable promotions. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_promotions(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb, p_order_type text,
  p_coupon_code text, p_lines jsonb, p_subtotal_cents integer, p_delivery_fee_cents integer, p_reward_choices jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_customer public.customers; v_email text; v_phone text; v_order_id uuid; v_code text := public.normalize_coupon_code(p_coupon_code);
  v_code_row public.coupon_codes; v_coupon jsonb; p public.promotions; v_promotion_id uuid; v_source text; v_code_id uuid; v_created_at timestamptz;
  v_priority integer;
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

  -- Every candidate checked in reason order: active automatic promotions in their time window by priority, then the
  -- coupon.
  for v_promotion_id, v_source, v_code_id, v_priority, v_created_at in
    select a.id, 'automatic', null::uuid, a.priority::integer, a.created_at from public.promotions a
    where a.tenant_id = p_tenant_id and a.is_active and a.trigger = 'automatic'
      and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    union all
    select v_code_row.promotion_id, 'coupon', v_code_row.id, null, null where v_code_row.id is not null
    order by 2, 4 desc, 5, 1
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
  -- with the largest discount wins; on a tie the one with the coupon, then the one with the highest priority of its
  -- automatic promotions, then the earlier choice (the non-combinable buy_x_get_y and free_product offers alone come
  -- last, so on a tie the offers together win).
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
    select coalesce(max(a.priority), -1) into v_priority from jsonb_array_elements(v_set) m
    join public.promotions a on a.tenant_id = p_tenant_id and a.id = (m ->> 'promotionId')::uuid
    where m ->> 'source' = 'automatic';
    v_set := public.promotion_hand_out(v_set, v_prices, v_quantities, v_products);
    v_result := public.cart_promotions_apply(v_set, v_totals, p_delivery_fee_cents) || jsonb_build_object('set', v_set, 'priority', v_priority);
    if v_best is null or (v_result ->> 'valueCents')::integer > (v_best ->> 'valueCents')::integer
       or ((v_result ->> 'valueCents')::integer = (v_best ->> 'valueCents')::integer
           and ((v_result ->> 'hasCoupon')::boolean and not (v_best ->> 'hasCoupon')::boolean
             or ((v_result ->> 'hasCoupon')::boolean = (v_best ->> 'hasCoupon')::boolean
               and (v_result ->> 'priority')::integer > (v_best ->> 'priority')::integer))) then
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

-- ---------------------------------------------------------------------------------------------
-- Step 9, pure: p_balance_cents of credit (at most what is left) pays p_left (what is left of each line after the
-- discounts) and p_fee_left (the delivery fee after its discount), shared in proportion to them by bundle_shares
-- (lines first, then the fee; whole cents by largest remainder, ties the earlier part). No part gets more than is left
-- of it. Answer: {"creditCents", "lineCredits": [cents per line], "deliveryCreditCents", "lines": [{"index",
-- "discountCents"}] (the lines it reduced)}.
-- ---------------------------------------------------------------------------------------------
create function public.cart_credit(p_balance_cents integer, p_left integer[], p_fee_left integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_left integer[] := coalesce(p_left, '{}'); v_fee integer := greatest(coalesce(p_fee_left, 0), 0); v_n integer;
  v_credit integer; v_shares jsonb; v_lines jsonb := '[]'::jsonb; v_line_credits jsonb := '[]'::jsonb; v_share integer; k integer;
begin
  v_n := cardinality(v_left);
  v_credit := least(greatest(coalesce(p_balance_cents, 0), 0),
    (select coalesce(sum(greatest(x, 0)), 0) from unnest(v_left) x)::integer + v_fee);
  if v_credit > 0 then
    v_shares := public.bundle_shares(v_credit, (select jsonb_agg(jsonb_build_object('weightCents', w, 'rate', 0) order by n)
      from unnest(v_left || v_fee) with ordinality u(w, n)));
  end if;
  for k in 1 .. v_n loop
    v_share := coalesce((v_shares ->> (k - 1))::integer, 0);
    v_line_credits := v_line_credits || to_jsonb(v_share);
    if v_share > 0 then v_lines := v_lines || jsonb_build_array(jsonb_build_object('index', k - 1, 'discountCents', v_share)); end if;
  end loop;
  return jsonb_build_object('creditCents', v_credit, 'lineCredits', v_line_credits,
    'deliveryCreditCents', coalesce((v_shares ->> v_n)::integer, 0), 'lines', v_lines);
end $$;
revoke all on function public.cart_credit(integer, integer[], integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- price_cart (202610241301, with the rewards) with the menu price modes and step 9. Unchanged except:
-- * a menu line's unit price is menu_selection's menuPriceCents plus its charges (a reward menu: fixed mode at 0);
-- * step 9: the credit of the customer account (cart_credit), added to the lines' discountCents, discountCents (goods)
--   and deliveryDiscountCents, listed in "discounts" ({"promotionId": null, "source": "credit", "label": "Guthaben",
--   "code": null, "type": "credit", ...}) after the promotions;
-- * "credit": {"balanceCents" (before this order, at least 0), "appliedCents"} for a customer account, null for a
--   guest.
-- totalCents = subtotalCents - discountCents + deliveryFeeCents - deliveryDiscountCents, as before.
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
  v_meta jsonb := '[]'::jsonb; v_promotions jsonb; v_discounts jsonb; v_balance integer; v_left integer[]; v_credit jsonb;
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

  -- Steps 1-3: per line the product's price (0 for a loyalty reward), its options, a menu's price (by its price mode) with its slots and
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
        -- A loyalty reward waives the menu price in every mode: fixed at 0, so it costs only its options.
        v_menu := case when v_card_id is not null then v_menu || '{"pricingMode": "fixed_plus_surcharges", "priceCents": 0}'::jsonb
          else jsonb_set(v_menu, '{priceCents}', to_jsonb(v_product.unit_price)) end;
        v_priced := public.menu_selection(v_menu, jsonb_build_object('optionIds', to_jsonb(v_option_ids), 'componentOptions', v_components));
        if (v_priced ->> 'ok')::boolean then v_product.unit_price := (v_priced ->> 'menuPriceCents')::integer; end if;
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
  v_discounts := (select coalesce(jsonb_agg(d - 'codeId'), '[]'::jsonb) from jsonb_array_elements(v_promotions -> 'discounts') d);

  -- Step 9: the credit of the customer account pays what is left of the lines and the delivery fee (cart_credit).
  if p_customer_id is not null then
    v_balance := greatest(public.customer_credit_balance(p_tenant_id, p_customer_id), 0);
    select coalesce(array_agg((l ->> 'lineTotalCents')::integer - (l ->> 'discountCents')::integer order by n), '{}') into v_left
    from jsonb_array_elements(v_lines) with ordinality x(l, n);
    v_credit := public.cart_credit(v_balance, v_left, v_delivery_fee - v_delivery_discount);
    if (v_credit ->> 'creditCents')::integer > 0 then
      select coalesce(jsonb_agg(l || jsonb_build_object('discountCents', (l ->> 'discountCents')::integer + (v_credit -> 'lineCredits' ->> (n - 1)::integer)::integer) order by n), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality x(l, n);
      v_discount := v_discount + (v_credit ->> 'creditCents')::integer - (v_credit ->> 'deliveryCreditCents')::integer;
      v_delivery_discount := v_delivery_discount + (v_credit ->> 'deliveryCreditCents')::integer;
      v_discounts := v_discounts || jsonb_build_array(jsonb_build_object('promotionId', null, 'source', 'credit', 'label', 'Guthaben', 'code', null,
        'type', 'credit', 'discountCents', (v_credit ->> 'creditCents')::integer - (v_credit ->> 'deliveryCreditCents')::integer,
        'deliveryDiscountCents', (v_credit ->> 'deliveryCreditCents')::integer, 'lines', v_credit -> 'lines'));
    end if;
  end if;

  -- Step 10: the total.
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee - v_delivery_discount);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', v_discounts,
    'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', v_promotions -> 'notApplied',
    'coupon', v_promotions -> 'coupon', 'rewards', v_promotions -> 'rewards',
    'credit', case when p_customer_id is not null then jsonb_build_object('balanceCents', v_balance, 'appliedCents', coalesce((v_credit ->> 'creditCents')::integer, 0)) end);
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC (202610231501) with the credit: the customer row is also locked when the account has credit rows, the
-- promotion redemptions skip the credit, and the credit becomes a redemption row of customer_credit_entries (the
-- whole amount as a negative amount_cents, its delivery part and its order items). Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_v2(p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb, p_context jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order_id uuid; v_customer_id uuid; v_customer_name text := nullif(trim(coalesce(p_customer ->> 'name', '')), '');
  v_customer_email text := nullif(trim(coalesce(p_customer ->> 'email', '')), ''); v_customer_phone text := nullif(trim(coalesce(p_customer ->> 'phone', '')), '');
  v_auth_user uuid := auth.uid(); v_context jsonb; v_price jsonb; v_error jsonb; v_line jsonb; v_item_id uuid; v_item_ids uuid[] := '{}';
  v_code text; v_discount jsonb; v_reason text;
begin
  if not exists (select 1 from tenants where id = p_tenant_id and is_active = true) then raise exception 'Restaurant is not available'; end if;
  if not public.tenant_is_open(p_tenant_id, now()) then raise exception 'Restaurant is currently closed'; end if;
  if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
  if p_order_type not in ('pickup', 'delivery') then raise exception 'Invalid order type'; end if;
  if p_order_type = 'delivery' and (p_delivery_address is null or coalesce(p_delivery_address ->> 'address_line1', '') = ''
     or coalesce(p_delivery_address ->> 'postal_code', '') = '' or coalesce(p_delivery_address ->> 'city', '') = '') then
    raise exception 'Delivery address is required';
  end if;
  if p_order_type = 'delivery' and p_payment_method = 'cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Cart is empty'; end if;
  v_context := public.cart_context(p_context) || jsonb_build_object('orderType', p_order_type)
    || case when p_order_type = 'delivery' then jsonb_build_object('postalCode', p_delivery_address ->> 'postal_code') else '{}'::jsonb end;
  if p_order_type <> 'delivery' then v_context := v_context - 'postalCode'; end if;
  v_code := public.normalize_coupon_code(v_context ->> 'couponCode');
  if v_auth_user is not null then
    insert into customers(tenant_id, auth_user_id, name, email, phone, referral_code)
    values (p_tenant_id, v_auth_user, v_customer_name, v_customer_email, v_customer_phone, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)))
    on conflict (tenant_id, auth_user_id) where auth_user_id is not null
    do update set name = excluded.name, email = excluded.email, phone = excluded.phone, updated_at = now()
    returning id into v_customer_id;
  end if;
  insert into orders(tenant_id, customer_id, customer_name, customer_email, customer_phone, delivery_address, order_type, status, payment_method,
    payment_status, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes)
  values (p_tenant_id, v_customer_id, v_customer_name, v_customer_email, v_customer_phone,
    case when p_order_type = 'delivery' then p_delivery_address else null end, p_order_type, 'new', p_payment_method, 'pending', 0, 0, 0, 0,
    nullif(trim(coalesce(p_notes, '')), ''))
  returning id into v_order_id;
  -- Every redemption (loyalty reward, credit) of this account waits here until the other order commits; price_cart then
  -- counts again.
  if v_customer_id is not null and (exists (select 1 from jsonb_array_elements(p_items) l where nullif(l ->> 'stamp_card_id', '') is not null)
      or exists (select 1 from customer_credit_entries e where e.tenant_id = p_tenant_id and e.customer_id = v_customer_id)) then
    perform 1 from customers where id = v_customer_id for update;
  end if;
  -- Every order that may use a limited promotion waits here for the others (always in id order, so no deadlock).
  perform 1 from promotions p
  where p.tenant_id = p_tenant_id and p.is_active
    and (p.usage_limit_total is not null or p.usage_limit_per_customer is not null or p.audience = 'new_customers')
    and (p.trigger = 'automatic' or (v_code is not null and p.id in (select c.promotion_id from coupon_codes c where c.tenant_id = p_tenant_id and c.code = v_code)))
  order by p.id for update;
  if v_code is not null then
    perform 1 from coupon_codes c where c.tenant_id = p_tenant_id and c.code = v_code and c.max_uses is not null for update;
  end if;
  v_price := public.price_cart(p_tenant_id, v_customer_id, v_context, p_items,
    jsonb_build_object('email', v_customer_email, 'phone', v_customer_phone, 'orderId', v_order_id));
  for v_line in select value from jsonb_array_elements(v_price -> 'lines') loop
    insert into order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, preparation_note, tax_rate, discount_cents)
    values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName', (v_line ->> 'unitPriceCents')::integer,
      (v_line ->> 'quantity')::integer, v_line -> 'options', (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
      (v_line ->> 'taxRate')::numeric, coalesce((v_line ->> 'discountCents')::integer, 0))
    returning id into v_item_id;
    v_item_ids := v_item_ids || v_item_id;
    if jsonb_typeof(v_line -> 'stampCard') = 'object' then
      insert into loyalty_stamp_redemptions(tenant_id, card_id, customer_id, order_id, order_item_id, card_name, stamps_used)
      values (p_tenant_id, (v_line -> 'stampCard' ->> 'id')::uuid, v_customer_id, v_order_id, v_item_id, v_line -> 'stampCard' ->> 'name',
        (v_line -> 'stampCard' ->> 'stampsRequired')::integer);
    end if;
  end loop;
  v_error := v_price -> 'error';
  if not (v_price ->> 'ok')::boolean then
    if v_error ->> 'hint' is null then
      raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode';
    end if;
    raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode', hint = v_error ->> 'hint';
  end if;
  v_reason := v_price -> 'coupon' ->> 'reason';
  if v_code is not null and v_reason is not null and v_reason <> 'not_combinable' then
    raise exception 'Coupon code does not apply' using errcode = '22023',
      hint = 'coupon_' || case when v_reason in ('not_new_customer', 'usage_limit_customer') then 'not_available' else v_reason end;
  end if;
  if (v_price ->> 'totalCents')::numeric > (v_context ->> 'expectedTotalCents')::numeric then
    raise exception 'The order total is higher than shown' using errcode = '22023', hint = 'price_changed', detail = v_price ->> 'totalCents';
  end if;
  if p_payment_method in ('stripe', 'paypal') and (v_price ->> 'totalCents')::integer <= 0 then
    raise exception 'Online payment needs an order total above zero' using errcode = '22023', hint = 'zero_total_online_payment';
  end if;
  for v_discount in select value from jsonb_array_elements(v_price -> 'discounts') loop
    if v_discount ->> 'source' = 'credit' then
      insert into customer_credit_entries(tenant_id, customer_id, kind, amount_cents, order_id, delivery_cents, allocations)
      values (p_tenant_id, v_customer_id, 'redemption', -((v_discount ->> 'discountCents')::integer + (v_discount ->> 'deliveryDiscountCents')::integer),
        v_order_id, (v_discount ->> 'deliveryDiscountCents')::integer,
        (select coalesce(jsonb_agg(jsonb_build_object('orderItemId', v_item_ids[(a ->> 'index')::integer + 1], 'discountCents', a -> 'discountCents')
          order by (a ->> 'index')::integer), '[]'::jsonb) from jsonb_array_elements(v_discount -> 'lines') a));
      continue;
    end if;
    insert into promotion_redemptions(tenant_id, promotion_id, coupon_code_id, order_id, customer_id, source, label, code, promotion_type,
      discount_cents, delivery_discount_cents, allocations)
    values (p_tenant_id, (v_discount ->> 'promotionId')::uuid,
      (select c.id from coupon_codes c where v_discount ->> 'source' = 'coupon' and c.tenant_id = p_tenant_id and c.code = v_discount ->> 'code'),
      v_order_id, v_customer_id, v_discount ->> 'source', v_discount ->> 'label', v_discount ->> 'code', v_discount ->> 'type',
      (v_discount ->> 'discountCents')::integer, (v_discount ->> 'deliveryDiscountCents')::integer,
      (select coalesce(jsonb_agg(jsonb_build_object('orderItemId', v_item_ids[(a ->> 'index')::integer + 1], 'discountCents', a -> 'discountCents')
        order by (a ->> 'index')::integer), '[]'::jsonb) from jsonb_array_elements(v_discount -> 'lines') a));
  end loop;
  update orders set subtotal_cents = (v_price ->> 'subtotalCents')::integer, delivery_fee_cents = (v_price ->> 'deliveryFeeCents')::integer,
    discount_cents = (v_price ->> 'discountCents')::integer + (v_price ->> 'deliveryDiscountCents')::integer,
    total_cents = (v_price ->> 'totalCents')::integer, updated_at = now()
  where id = v_order_id;
  return v_order_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- The discounts an order got (202610231501), with the credit it used as "Guthaben" after the promotions and the coupon.
-- ---------------------------------------------------------------------------------------------
create or replace function public.order_discounts(p_order_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x.discount order by x.pos, x.label, x.id), '[]'::jsonb) from (
    select jsonb_build_object('label', r.label, 'code', r.code, 'discountCents', r.discount_cents + r.delivery_discount_cents) discount,
      case when r.source = 'coupon' then 1 else 0 end pos, r.label, r.id
    from public.promotion_redemptions r where r.order_id = p_order_id
    union all
    select jsonb_build_object('label', 'Guthaben', 'code', null, 'discountCents', -e.amount_cents), 2, 'Guthaben', e.id
    from public.customer_credit_entries e where e.order_id = p_order_id and e.kind = 'redemption') x
$$;
revoke all on function public.order_discounts(uuid) from public, anon, authenticated;
