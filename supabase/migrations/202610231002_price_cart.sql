-- One price calculation for the cart (docs/PREISBERECHNUNG.md, plan B1). The pricing of create_public_order_v1
-- moves unchanged into price_cart, which the order RPC and the shop's new quote use, so the shop shows the totals the
-- order will have. No price, rule or message changes: supabase/tests/price_cart runs the same carts through the old
-- and the new RPC and compares every total, line, snapshot, VAT breakdown and error.
-- * price_cart(tenant, customer, context, items): the pipeline, read-only. Steps in the order of the spec (point 13):
--   product prices -> options -> menu price -> automatic promotions -> coupon -> referral/affiliate benefit ->
--   delivery fee -> delivery discount -> total. Steps 4, 5, 6 and 8 apply nothing yet (promotions and coupons: B2+);
--   the answer already carries their place (discounts, discountCents per line and in total, deliveryDiscountCents,
--   notApplied).
-- * cart_context(context): the one check of the context object both callers take. B1 knows orderType and postalCode;
--   couponCode, affiliateCode and rewardChoices come with their steps. Unknown keys are refused, so a client never
--   believes a coupon was applied that the server ignored.
-- * cart_vat_breakdown(lines, delivery fee): the VAT of priced lines; order_vat_breakdown now reads its order's lines
--   through it, so a quote and the placed order split VAT by the same rule.
-- * create_public_order_v2 / create_public_order_secure_v2: the order RPCs with a context parameter. v1 of both stay as
--   wrappers that pass an empty context (old clients, the service role, the test suites).
-- * quote_cart_v1(tenant, context, items): public, rate-limited per client network (action cart_quote).

-- ---------------------------------------------------------------------------------------------
-- Rate limit for the quote. The shop asks again after each cart change (debounced) and each change of order type or
-- postal code; a household or an office stays well below 300 quotes in 10 minutes, a script probing prices does not.
-- Platform-wide like address_lookup; counted per tenant like order_create.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote'));
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'cart_quote', 'ip', 300, 600),
  (null, 'cart_quote', 'ip', 3000, 86400);

-- ---------------------------------------------------------------------------------------------
-- The context of a price calculation: a JSON object (null counts as {}) with only known keys.
-- orderType: 'pickup' (default) or 'delivery'. postalCode: the delivery postal code as the customer typed it.
-- Returns the context; raises 22023 with hint 'cart_context_invalid' otherwise.
-- ---------------------------------------------------------------------------------------------
create function public.cart_context(p_context jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_key text;
begin
  if p_context is null or jsonb_typeof(p_context) = 'null' then return '{}'::jsonb; end if;
  if jsonb_typeof(p_context) <> 'object' then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  select k into v_key from jsonb_object_keys(p_context) k where k not in ('orderType', 'postalCode') order by k limit 1;
  if v_key is not null then
    raise exception 'Unknown cart context: %', v_key using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  if jsonb_typeof(p_context -> 'orderType') not in ('string', 'null')
     or jsonb_typeof(p_context -> 'postalCode') not in ('string', 'null') then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  return p_context;
end $$;
revoke all on function public.cart_context(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The VAT of priced lines, pure. p_lines: [{"taxRate", "quantity", "lineTotalCents", "options": the line's snapshot
-- as stored in order_items.options}]. Per line the product's part (line total without the option surcharges and
-- menu shares) at the line's rate, each surcharge and menu share at the option's rate (else the line's), plus the
-- delivery fee (vat_breakdown). null when a line has no rate. Same rule as order_vat_breakdown in 202610222101.
-- ---------------------------------------------------------------------------------------------
create function public.cart_vat_breakdown(p_lines jsonb, p_delivery_fee_cents integer) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with lines as (
    select (l ->> 'taxRate')::numeric rate, (l ->> 'quantity')::integer quantity, (l ->> 'lineTotalCents')::integer line_total,
      case when jsonb_typeof(l -> 'options') = 'array' then l -> 'options' else '[]'::jsonb end options
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l)
  select case when exists (select 1 from lines where rate is null) then null
    else public.vat_breakdown(coalesce((select jsonb_agg(part) from (
      select jsonb_build_object('rate', l.rate, 'grossCents', l.line_total - l.quantity
        * coalesce((select sum(coalesce((x ->> 'price_delta_cents')::integer, 0) + coalesce((x ->> 'included_cents')::integer, 0))
          from jsonb_array_elements(l.options) x), 0)) part
      from lines l
      union all
      select jsonb_build_object('rate', coalesce((x ->> 'tax_rate')::numeric, l.rate),
        'grossCents', l.quantity * (coalesce((x ->> 'price_delta_cents')::integer, 0) + coalesce((x ->> 'included_cents')::integer, 0)))
      from lines l cross join lateral jsonb_array_elements(l.options) x) parts), '[]'::jsonb), p_delivery_fee_cents) end
$$;
revoke all on function public.cart_vat_breakdown(jsonb, integer) from public, anon, authenticated;

-- VAT of a placed order: unchanged rule (202610222101), its lines read through cart_vat_breakdown. null when a line has
-- no recorded rate or the result does not add up to exactly the order total.
create or replace function public.order_vat_breakdown(p_order_id uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_result jsonb;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return null; end if;
  v_result := public.cart_vat_breakdown((select coalesce(jsonb_agg(jsonb_build_object('taxRate', i.tax_rate, 'quantity', i.quantity,
      'lineTotalCents', i.line_total_cents, 'options', i.options)), '[]'::jsonb)
    from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id), o.delivery_fee_cents);
  if v_result is null or (v_result ->> 'grossCents')::bigint <> o.total_cents then return null; end if;
  return v_result;
end $$;
revoke all on function public.order_vat_breakdown(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The price of a cart, read-only. Moved unchanged from create_public_order_v1 (202610222101): same checks in the same
-- order, same prices, same snapshot, same messages.
-- p_customer_id: the customer's row, null without an account (loyalty rewards need one). p_context: cart_context.
-- p_items: the order RPC's items [{"product_id", "quantity", "option_ids", "component_options", "preparation_note",
-- "stamp_card_id"}].
-- Answer:
--   {"ok": true, "orderType", "lines": [{"productId", "productName", "quantity", "unitPriceCents", "lineTotalCents",
--    "taxRate", "options" (the snapshot order_items.options stores), "preparationNote", "stampCard": {"id", "name",
--    "stampsRequired"} or null}], "subtotalCents", "discounts": [], "discountCents", "delivery": null or {"zoneId",
--    "zoneName", "feeCents", "minimumOrderCents"}, "deliveryFeeCents", "deliveryDiscountCents", "totalCents",
--    "vatBreakdown" (cart_vat_breakdown, null unless it adds up to totalCents)}
--   or {"ok": false, "error": {"code", "message", "hint", "errcode", "lineIndex" (from 0, for a line's refusal),
--    "missingCents" (minimum order)}, "lines": the lines priced before the refusal, "subtotalCents" (their sum)}.
--   The order RPC raises the error as it did before (message, errcode, hint); code names it for the shop.
-- Malformed input (a product or option id that is not a uuid, a quantity that is not a number) raises like before.
-- ---------------------------------------------------------------------------------------------
create function public.price_cart(p_tenant_id uuid, p_customer_id uuid, p_context jsonb, p_items jsonb) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_context jsonb := public.cart_context(p_context); v_order_type text; v_postal_code text;
  v_lines jsonb := '[]'::jsonb; v_line jsonb; v_index integer := -1; v_product record; v_quantity integer;
  v_option_ids uuid[]; v_priced jsonb; v_options_snapshot jsonb; v_unit_total integer; v_subtotal integer := 0;
  v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[] := '{}'; v_menu jsonb; v_components jsonb;
  v_delivery_settings record; v_delivery_zone record; v_delivery jsonb; v_delivery_fee integer := 0;
  v_discount integer := 0; v_delivery_discount integer := 0; v_total integer; v_vat jsonb;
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
    v_priced := null;
  end loop;

  -- Step 4: automatic promotions. None yet (B2).
  -- Step 5: coupon, at most one code. None yet (B2).
  -- Step 6: referral / affiliate benefit. None yet (Phase C/D).

  -- Step 7: delivery fee of the zone of the postal code; the zone's minimum order counts the goods (subtotal).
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

  -- Step 8: delivery discount (free delivery). None yet (B2).

  -- Step 9: the total.
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', '[]'::jsonb, 'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', '[]'::jsonb);
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC with a context (create_public_order_v1 of 202610222101 plus p_context): the same checks before pricing,
-- the customer row, the order, then price_cart and its lines written as before. A refusal of price_cart is raised as
-- create_public_order_v1 raised it, after the lines priced before it are written (as before, a line that fails a check
-- of order_items comes first). The orderType and postalCode of the context are taken from p_order_type and
-- p_delivery_address. One intended difference: p_items null (not a JSON array) is refused as 'Cart is empty' by
-- price_cart; v1 created an order without lines. Callable by the service role only, like v1 (202610100199).
-- ---------------------------------------------------------------------------------------------
create function public.create_public_order_v2(p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb, p_context jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order_id uuid; v_customer_id uuid; v_customer_name text := nullif(trim(coalesce(p_customer ->> 'name', '')), '');
  v_customer_email text := nullif(trim(coalesce(p_customer ->> 'email', '')), ''); v_customer_phone text := nullif(trim(coalesce(p_customer ->> 'phone', '')), '');
  v_auth_user uuid := auth.uid(); v_context jsonb; v_price jsonb; v_error jsonb; v_line jsonb; v_item_id uuid;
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
  -- Every redemption of this account waits here until the other order commits; price_cart then counts again.
  if v_customer_id is not null and exists (select 1 from jsonb_array_elements(p_items) l where nullif(l ->> 'stamp_card_id', '') is not null) then
    perform 1 from customers where id = v_customer_id for update;
  end if;
  v_price := public.price_cart(p_tenant_id, v_customer_id, v_context, p_items);
  for v_line in select value from jsonb_array_elements(v_price -> 'lines') loop
    insert into order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, preparation_note, tax_rate)
    values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName', (v_line ->> 'unitPriceCents')::integer,
      (v_line ->> 'quantity')::integer, v_line -> 'options', (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
      (v_line ->> 'taxRate')::numeric)
    returning id into v_item_id;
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
  if p_payment_method in ('stripe', 'paypal') and (v_price ->> 'totalCents')::integer <= 0 then
    raise exception 'Online payment needs an order total above zero' using errcode = '22023', hint = 'zero_total_online_payment';
  end if;
  update orders set subtotal_cents = (v_price ->> 'subtotalCents')::integer, delivery_fee_cents = (v_price ->> 'deliveryFeeCents')::integer,
    discount_cents = (v_price ->> 'discountCents')::integer, total_cents = (v_price ->> 'totalCents')::integer, updated_at = now()
  where id = v_order_id;
  return v_order_id;
end $$;
revoke all on function public.create_public_order_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.create_public_order_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) to service_role;

-- The legacy inner RPC: create_public_order_v2 without a context. The grants revoked by 202610100199 are kept by
-- CREATE OR REPLACE.
create or replace function public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.create_public_order_v2(p_tenant_id, p_customer, p_order_type, p_payment_method, p_notes, p_delivery_address, p_items, '{}'::jsonb);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Public order RPC with a context: create_public_order_secure_v1 of 202610222101 (rate limit, payment method,
-- allergen check, checkout token, answer) calling create_public_order_v2. The answer also carries the order's delivery
-- fee, so the shop's confirmation shows the fee the total contains.
-- ---------------------------------------------------------------------------------------------
create function public.create_public_order_secure_v2(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb, p_context jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; v_total integer; v_fee integer; v_wait integer; begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'order_create', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many orders', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if p_payment_method in ('stripe','paypal') and not public.tenant_accepts_payment_method(p_tenant_id, p_payment_method) then
    raise exception 'payment method not available: %', p_payment_method using errcode = '22023';
  end if;
  v_id := public.create_public_order_v2(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items,p_context);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = oi.product_id)
    union all
    select o ->> 'name' from public.order_items oi cross join lateral jsonb_array_elements(oi.options) o
      where oi.order_id = v_id and public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;
  if p_payment_method in ('stripe','paypal') then
    v_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
    values(v_id,p_tenant_id,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
  end if;
  select public.customer_order_number(o), o.total_cents, o.delivery_fee_cents into v_number, v_total, v_fee
  from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token,
    'totalCents',v_total,'deliveryFeeCents',v_fee,'vatBreakdown',public.order_vat_breakdown(v_id));
end $$;
revoke all on function public.create_public_order_secure_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) from public;
grant execute on function public.create_public_order_secure_v2(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb, jsonb) to anon, authenticated, service_role;

-- The public v1: v2 without a context, for clients that do not send one. Grants unchanged (CREATE OR REPLACE).
create or replace function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.create_public_order_secure_v2(p_tenant_id, p_customer, p_order_type, p_payment_method, p_notes, p_delivery_address, p_items, '{}'::jsonb);
end $$;

-- ---------------------------------------------------------------------------------------------
-- The shop's quote: price_cart for the caller, before ordering. Public; at most 100 lines; rate-limited per client
-- network (cart_quote, refused with HTTP 429 and the order RPC's rate_limited answer). The signed-in customer's row
-- (if any) decides loyalty rewards. Only checks that belong to the price run: tenant active, products, options,
-- rewards, delivery zone and minimum. Opening hours, contact data and payment are checked when ordering.
-- Answer: price_cart's, or {"ok": false, "error": {"code": "tenant_unavailable", ...}} for a tenant that is not active.
-- ---------------------------------------------------------------------------------------------
create function public.quote_cart_v1(p_tenant_id uuid, p_context jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_context jsonb; v_customer_id uuid; begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'cart_quote', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many quotes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  v_context := public.cart_context(p_context);
  if jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 100 then
    raise exception 'Cart is too large' using errcode = '22023', hint = 'cart_too_large';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'tenant_unavailable',
      'message', 'Restaurant is not available', 'errcode', 'P0001'), 'lines', '[]'::jsonb, 'subtotalCents', 0);
  end if;
  if auth.uid() is not null then
    select id into v_customer_id from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  return public.price_cart(p_tenant_id, v_customer_id, v_context, p_items);
end $$;
revoke all on function public.quote_cart_v1(uuid, jsonb, jsonb) from public;
grant execute on function public.quote_cart_v1(uuid, jsonb, jsonb) to anon, authenticated, service_role;
