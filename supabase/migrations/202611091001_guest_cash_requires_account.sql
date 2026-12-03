-- Cash is an account benefit for every order type (owner, 09.11.2026): a guest order (no signed-in customer) with
-- payment method cash is refused for pickup as well as for delivery. Signed-in customers keep cash at pickup and at
-- delivery exactly as before; Stripe and PayPal are unchanged.
-- * create_public_order_v2 (202611032301) is replaced with only its cash guard changed; everything else is unchanged.
--   create_public_order_secure_v2 and the legacy create_public_order_v1 wrapper reach it, so both refuse guest cash.
-- * The refusal is raised before any order row exists, with errcode 22023 and hint cash_requires_account, so the
--   shop can tell it apart from other refusals.
-- * Counter (POS) orders use create_counter_order_v1 and are not affected. No data is changed or deleted.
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
  if p_payment_method = 'cash' and v_auth_user is null then
    raise exception 'Cash payment requires a customer account' using errcode = '22023', hint = 'cash_requires_account';
  end if;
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
    insert into order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, preparation_note, tax_rate, discount_cents,
      deposit_cents)
    values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName', (v_line ->> 'unitPriceCents')::integer,
      (v_line ->> 'quantity')::integer, v_line -> 'options', (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
      (v_line ->> 'taxRate')::numeric, coalesce((v_line ->> 'discountCents')::integer, 0), coalesce((v_line ->> 'depositCents')::integer, 0))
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
    deposit_cents = coalesce((v_price ->> 'depositCents')::integer, 0), total_cents = (v_price ->> 'totalCents')::integer, updated_at = now()
  where id = v_order_id;
  return v_order_id;
end $$;
revoke all on function public.create_public_order_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_public_order_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) to service_role;
