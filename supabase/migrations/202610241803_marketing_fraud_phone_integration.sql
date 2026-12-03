-- After 202610241801 (phone) and 202610241802_cart_promotions_priority (E3 priorities) replaced cart_promotions,
-- restore E1 (202610241501) on top: reward_eligibility_v1 in the price run and as fraud_ hold reasons for referrals,
-- while keeping phone checks (needs_verified_phone; invitee_/referrer_phone_unverified) and E3 priority ordering.
-- Renamed from 202610241802_marketing_fraud_phone_integration.sql to avoid colliding with E3's 241802 version.
-- reward_phone_verified stays null: the SMS switch owns phone gating via its own reasons.

-- ---------------------------------------------------------------------------------------------
-- Referrals: phone holds (241801) then shared eligibility fraud_ reasons (241501)
-- ---------------------------------------------------------------------------------------------
create or replace function public.referral_extra_hold_reasons(p_referral public.referrals, p_order_id uuid) returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_phone text[] := case when not public.phone_verification_required() then '{}'::text[] else
    case when public.customer_phone_verified(p_referral.tenant_id, p_referral.invitee_customer_id) then '{}'::text[] else array['invitee_phone_unverified'] end
    || case when p_order_id is not null and not public.customer_phone_verified(p_referral.tenant_id, p_referral.referrer_customer_id)
         then array['referrer_phone_unverified'] else '{}'::text[] end end;
  v jsonb;
  v_fraud text[];
begin
  v := public.reward_eligibility_v1(p_referral.tenant_id, p_referral.invitee_customer_id, jsonb_strip_nulls(jsonb_build_object(
    'orderId', p_order_id, 'relatedCustomerId', p_referral.referrer_customer_id, 'useRequestConnection', p_order_id is null, 'purpose', 'referral')));
  if v ->> 'status' = 'eligible' then
    v_fraud := '{}';
  else
    v_fraud := coalesce((select array_agg('fraud_' || r order by n) from jsonb_array_elements_text(v -> 'reasons') with ordinality x(r, n)), '{}');
  end if;
  return v_phone || v_fraud;
end $$;
revoke all on function public.referral_extra_hold_reasons(public.referrals, uuid) from public, anon, authenticated;


-- ---------------------------------------------------------------------------------------------
-- Price run: 241802 body (phone + priority) plus E1 cart_reward_reason after not_new_customer, and held orders of
-- an open or approved Prüfliste entry left out of the earlier-order check.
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
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb; v_reward_reason text;
  v_verified text; v_phone_required boolean := public.phone_verification_required();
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
  v_verified := public.normalize_contact_phone(v_customer.verified_phone);
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;
  -- One person, one new-customer benefit (docs/BETRUGSSIGNALE.md); phone confirmation is checked separately below.
  if p_customer_id is not null and exists (select 1 from public.promotions a where a.tenant_id = p_tenant_id and a.is_active and a.audience = 'new_customers') then
    v_reward_reason := public.cart_reward_reason(p_tenant_id, p_customer_id, p_buyer);
  end if;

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
    elsif p.audience = 'new_customers' and v_phone_required and v_customer.verified_phone is null then v_reason := 'needs_verified_phone';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified)
          and not exists (select 1 from public.marketing_fraud_reviews r where r.tenant_id = p_tenant_id and r.customer_id = p_customer_id
            and r.status in ('open', 'approved') and o.id = any(r.held_order_ids)))) then v_reason := 'not_new_customer';
    elsif p.audience = 'new_customers' and v_reward_reason is not null then v_reason := v_reward_reason;
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null or v_verified is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified)) >= p.usage_limit_per_customer then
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
