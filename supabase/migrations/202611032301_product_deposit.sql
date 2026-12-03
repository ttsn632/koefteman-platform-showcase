-- Pfand (deposit) per product (owner's decision of 04.11.2026, docs/PFAND.md): its own field, never part of the price,
-- the price formula, the purchase price (EK) or the contribution margin. The shop shows "zzgl. 0,25 € Pfand", cart and
-- checkout add it as their own line "Pfand", and the receipt / till books it as its own position at 19 % VAT.
--
-- * products.deposit_cents: the deposit of one unit in cents (0 = none), owner/admin edit it in the product form like
--   the price (staff stay limited to the shop switches, products_staff_update_guard). Readable like the price.
-- * The deposit of an order line per unit is the deposit of its product plus the deposit of every product its options
--   and menu components are (a Cola chosen in a menu brings its Pfand); a loyalty reward keeps its deposit (Pfand is no
--   price). order_items.deposit_cents stores it per unit, orders.deposit_cents the order's sum. Both are written on the
--   server only (price_cart; the order RPCs never read it from the client): an owner's own order line gets the
--   product's deposit (trigger, as the tax rate), and the Data API cannot change either afterwards.
-- * orders.total_cents includes the deposit, so the online payment (checkout_attempts.amount_cents = total_cents), the
--   receipts and every statistic that reads the total include it. subtotal_cents stays the goods: the minimum order
--   value, promotions, coupons and customer credit never apply to the deposit, and the delivery fee is split over the
--   goods only.
-- * VAT: the deposit is its own part at 19 % (deposit_tax_rate()), added to the breakdown after the delivery fee was
--   split over the goods (cart_vat_breakdown, order_vat_breakdown).
-- * price_cart: each line gets depositCents (per unit), the result depositCents (sum); totalCents includes it.
--   create_public_order_v2 and create_counter_order_v1 store it; the receipt job context, the order confirmation, the
--   e-mail payload and the customer account's order list name it.
-- Explicit grants on the new column (docs/DATA_API_GRANTS.md). Everything else as before.

alter table public.products add column deposit_cents integer not null default 0
  constraint products_deposit_cents_range check (deposit_cents between 0 and 10000);
comment on column public.products.deposit_cents is
  'Pfand of one unit in cents (0 = none). Never part of the price, formula, EK or margin; added to orders as its own line at 19 % VAT.';
grant select (deposit_cents) on public.products to anon, authenticated;

alter table public.order_items add column deposit_cents integer not null default 0
  constraint order_items_deposit_cents_range check (deposit_cents between 0 and 1000000);
comment on column public.order_items.deposit_cents is
  'Pfand of one unit of the line in cents (product plus the products of its options), set by the server; line deposit = deposit_cents x quantity.';
alter table public.orders add column deposit_cents integer not null default 0
  constraint orders_deposit_cents_range check (deposit_cents >= 0);
comment on column public.orders.deposit_cents is 'Pfand of the order in cents (sum of its lines), included in total_cents.';

-- The VAT rate of the deposit (docs/PFAND.md): 19 %.
create function public.deposit_tax_rate() returns numeric language sql immutable set search_path = public, pg_temp as $$ select 19::numeric $$;
revoke all on function public.deposit_tax_rate() from public, anon, authenticated;

-- The deposit of one unit of a priced line: the product's own plus the products of its options and menu components
-- (option snapshot as price_cart builds it: product_id for a menu component, else the option item's linked product).
create function public.line_deposit_cents(p_tenant_id uuid, p_product_id uuid, p_options jsonb) returns integer
language sql stable set search_path = public, pg_temp as $$
  select (coalesce((select p.deposit_cents from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id), 0)
    + coalesce((select sum(x.deposit_cents) from jsonb_array_elements(case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end) o
        left join public.product_option_group_items gi on gi.tenant_id = p_tenant_id
          and gi.id = case when (o ->> 'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (o ->> 'id')::uuid end
        join public.products x on x.tenant_id = p_tenant_id and x.id = coalesce(
          case when (o ->> 'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then (o ->> 'product_id')::uuid end,
          gi.linked_product_id)), 0))::integer
$$;
revoke all on function public.line_deposit_cents(uuid, uuid, jsonb) from public, anon, authenticated;

-- A line written through the Data API (an owner's own order line) gets its product's deposit, like its tax rate
-- (order_items_tax_rate_guard); afterwards neither a line's nor an order's deposit changes through the API.
create function public.guard_order_deposit() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_table_name = 'order_items' and tg_op = 'INSERT' then
    new.deposit_cents := coalesce((select p.deposit_cents from public.products p where p.id = new.product_id and p.tenant_id = new.tenant_id), 0);
  elsif tg_op = 'INSERT' then
    new.deposit_cents := 0;
  elsif new.deposit_cents is distinct from old.deposit_cents then
    raise exception 'the deposit of an order cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_deposit() from public, anon, authenticated;
create trigger order_items_deposit_guard before insert or update of deposit_cents on public.order_items
  for each row execute function public.guard_order_deposit();
create trigger orders_deposit_guard before insert or update of deposit_cents on public.orders
  for each row execute function public.guard_order_deposit();

-- ---------------------------------------------------------------------------------------------
-- VAT of a cart / an order: the deposit is its own part at 19 % (202610231501 plus depositCents per line).
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_vat_breakdown(p_lines jsonb, p_delivery_fee_cents integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_line jsonb; v_parts jsonb := '[]'::jsonb; v_line_parts jsonb; v_discount integer; v_shares jsonb;
  v_deposit bigint := 0; v_result jsonb;
begin
  for v_line in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    if v_line ->> 'taxRate' is null then return null; end if;
    with l as (
      select (v_line ->> 'taxRate')::numeric rate, (v_line ->> 'quantity')::integer quantity, (v_line ->> 'lineTotalCents')::integer line_total,
        case when jsonb_typeof(v_line -> 'options') = 'array' then v_line -> 'options' else '[]'::jsonb end options),
    parts as (
      select l.rate, l.line_total - l.quantity * coalesce((select sum(coalesce((x ->> 'price_delta_cents')::integer, 0)
          + coalesce((x ->> 'included_cents')::integer, 0)) from jsonb_array_elements(l.options) x), 0) gross
      from l
      union all
      select coalesce((x ->> 'tax_rate')::numeric, l.rate), l.quantity * (coalesce((x ->> 'price_delta_cents')::integer, 0)
        + coalesce((x ->> 'included_cents')::integer, 0))
      from l cross join lateral jsonb_array_elements(l.options) x),
    by_rate as (select rate, sum(gross)::bigint gross from parts group by rate)
    select jsonb_agg(jsonb_build_object('rate', rate, 'grossCents', gross) order by rate desc) into v_line_parts from by_rate;
    v_discount := coalesce((v_line ->> 'discountCents')::integer, 0);
    if v_discount > 0 then
      v_shares := public.bundle_shares(v_discount, (select jsonb_agg(jsonb_build_object('weightCents', e -> 'grossCents', 'rate', e -> 'rate') order by n)
        from jsonb_array_elements(v_line_parts) with ordinality x(e, n)));
      select jsonb_agg(jsonb_build_object('rate', e -> 'rate', 'grossCents', (e ->> 'grossCents')::bigint - (v_shares ->> (n - 1)::integer)::bigint) order by n)
      into v_line_parts from jsonb_array_elements(v_line_parts) with ordinality x(e, n);
    end if;
    v_parts := v_parts || v_line_parts;
    v_deposit := v_deposit + coalesce((v_line ->> 'depositCents')::bigint, 0) * coalesce((v_line ->> 'quantity')::integer, 1);
  end loop;
  v_result := public.vat_breakdown(v_parts, p_delivery_fee_cents);
  if v_result is null or v_deposit = 0 then return v_result; end if;
  -- The deposit (202611032301): its own part at 19 %, after the delivery fee was split over the goods.
  return public.vat_breakdown(coalesce((select jsonb_agg(jsonb_build_object('rate', r -> 'rate', 'grossCents', r -> 'grossCents'))
      from jsonb_array_elements(v_result -> 'rates') r), '[]'::jsonb)
    || jsonb_build_array(jsonb_build_object('rate', public.deposit_tax_rate(), 'grossCents', v_deposit)), 0);
end $$;
revoke all on function public.cart_vat_breakdown(jsonb, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A placed order: its lines with their deposit (202610231501 plus deposit_cents).
-- ---------------------------------------------------------------------------------------------
create or replace function public.order_vat_breakdown(p_order_id uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_lines jsonb; v_line_discount integer; v_result jsonb;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('taxRate', i.tax_rate, 'quantity', i.quantity, 'lineTotalCents', i.line_total_cents,
      'discountCents', i.discount_cents, 'options', i.options, 'depositCents', i.deposit_cents)), '[]'::jsonb), coalesce(sum(i.discount_cents), 0)
  into v_lines, v_line_discount
  from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id;
  v_result := public.cart_vat_breakdown(v_lines, o.delivery_fee_cents - (o.discount_cents - v_line_discount));
  if v_result is null or (v_result ->> 'grossCents')::bigint <> o.total_cents then return null; end if;
  return v_result;
end $$;
revoke all on function public.order_vat_breakdown(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The price run (202610300401) with the deposit per line and in the total.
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
  v_unit_deposit integer; v_deposit integer := 0;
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
      where c.id = v_card_id and c.tenant_id = p_tenant_id and c.is_active
        and (c.reward_product_id = v_product.id or exists (select 1 from public.loyalty_stamp_card_rewards cr
          where cr.card_id = c.id and cr.tenant_id = c.tenant_id and cr.product_id = v_product.id));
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
    -- The deposit (202611032301): the product's and its options' products', per unit; also on a loyalty reward.
    v_unit_deposit := public.line_deposit_cents(p_tenant_id, v_product.id, v_options_snapshot);
    v_deposit := v_deposit + v_unit_deposit * v_quantity;
    v_subtotal := v_subtotal + (v_unit_total * v_quantity);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('productId', v_product.id, 'productName', v_product.name,
      'quantity', v_quantity, 'unitPriceCents', v_unit_total, 'lineTotalCents', v_unit_total * v_quantity, 'discountCents', 0, 'taxRate', v_product.tax_rate,
      'depositCents', v_unit_deposit,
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
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount + v_deposit;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee - v_delivery_discount);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', v_discounts,
    'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'depositCents', v_deposit, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', v_promotions -> 'notApplied',
    'coupon', v_promotions -> 'coupon', 'rewards', v_promotions -> 'rewards',
    'credit', case when p_customer_id is not null then jsonb_build_object('balanceCents', v_balance, 'appliedCents', coalesce((v_credit ->> 'creditCents')::integer, 0)) end);
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The order (202610241703) stores the deposit of each line and of the order.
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

-- ---------------------------------------------------------------------------------------------
-- Theke / Telefon (202610251101): the desk total keeps the deposit; lines and order store it.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_counter_order_v1(
  p_tenant_id uuid,
  p_channel text,
  p_payment_method public.payment_method,
  p_customer_name text,
  p_customer_phone text default null,
  p_notes text default null,
  p_items jsonb default '[]'::jsonb,
  p_free_items jsonb default '[]'::jsonb,
  p_context jsonb default '{}'::jsonb,
  p_mark_paid boolean default false,
  p_source text default 'api'
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role;
  v_order_id uuid;
  v_pickup integer;
  v_context jsonb;
  v_price jsonb;
  v_error jsonb;
  v_line jsonb;
  v_item_id uuid;
  v_item_ids uuid[] := '{}';
  v_free jsonb;
  v_free_cents integer := 0;
  v_name text := nullif(trim(coalesce(p_customer_name, '')), '');
  v_phone text := nullif(trim(coalesce(p_customer_phone, '')), '');
  v_channel public.order_channel;
  v_payment_status public.payment_status;
  v_expected numeric;
  v_total integer;
  v_qty integer;
  v_unit integer;
  v_tax numeric;
  v_fname text;
  v_desk_lines jsonb;
  v_missing text;
begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  perform public.assert_tenant_writable(p_tenant_id);
  if p_channel is null or p_channel not in ('counter', 'phone') then
    raise exception 'channel must be counter or phone' using errcode = '22023';
  end if;
  v_channel := p_channel::public.order_channel;
  if p_payment_method not in ('cash', 'card') then
    raise exception 'counter payment must be cash or card' using errcode = '22023';
  end if;
  if v_name is null then
    raise exception 'Name or pickup label is required' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Cart is empty' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_free_items, '[]'::jsonb)) <> 'array' then
    raise exception 'Invalid free items' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0
     and jsonb_array_length(coalesce(p_free_items, '[]'::jsonb)) = 0 then
    raise exception 'Cart is empty' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_free_items, '[]'::jsonb)) > 0 and v_role not in ('owner', 'admin') then
    raise exception 'Only owners and admins may add a free line' using errcode = '42501';
  end if;

  -- Free lines: name, unitPriceCents, quantity, taxRate (percent), optional preparationNote.
  for v_free in select value from jsonb_array_elements(coalesce(p_free_items, '[]'::jsonb)) loop
    v_fname := nullif(trim(coalesce(v_free ->> 'name', '')), '');
    v_unit := coalesce((v_free ->> 'unitPriceCents')::integer, -1);
    v_qty := coalesce((v_free ->> 'quantity')::integer, 0);
    v_tax := (v_free ->> 'taxRate')::numeric;
    if v_fname is null or v_unit < 0 or v_qty < 1 or v_tax is null or v_tax < 0 then
      raise exception 'Invalid free line' using errcode = '22023', hint = 'free_line_invalid';
    end if;
    v_free_cents := v_free_cents + v_unit * v_qty;
  end loop;

  v_context := public.cart_context(coalesce(p_context, '{}'::jsonb)) || jsonb_build_object('orderType', 'pickup');
  v_context := v_context - 'postalCode';
  v_payment_status := case when p_mark_paid then 'paid'::public.payment_status else 'pending'::public.payment_status end;
  v_pickup := public.next_pickup_number(p_tenant_id);

  insert into public.orders(
    tenant_id, customer_id, customer_name, customer_email, customer_phone, delivery_address,
    order_type, channel, pickup_number, status, payment_method, payment_status,
    subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes)
  values (
    p_tenant_id, null, v_name, null, v_phone, null,
    'pickup', v_channel, v_pickup, 'confirmed', p_payment_method, v_payment_status,
    0, 0, 0, 0, nullif(trim(coalesce(p_notes, '')), ''))
  returning id into v_order_id;

  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) > 0 then
    v_price := public.price_cart(p_tenant_id, null, v_context, p_items,
      jsonb_build_object('email', null, 'phone', v_phone, 'orderId', v_order_id));
    v_error := v_price -> 'error';
    if not (v_price ->> 'ok')::boolean then
      if v_error ->> 'hint' is null then
        raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode';
      end if;
      raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode', hint = v_error ->> 'hint';
    end if;
    -- Desk sticker = cash taken: drop automatic shop promotions (and any line discounts they wrote).
    select coalesce(jsonb_agg((l - 'discountCents') || jsonb_build_object('discountCents', 0) order by n), '[]'::jsonb)
      into v_desk_lines
      from jsonb_array_elements(v_price -> 'lines') with ordinality x(l, n);
    v_price := v_price || jsonb_build_object(
      'lines', v_desk_lines,
      'discountCents', 0,
      'deliveryDiscountCents', 0,
      'discounts', '[]'::jsonb,
      'totalCents', coalesce((v_price ->> 'subtotalCents')::integer, 0)
        + coalesce((v_price ->> 'deliveryFeeCents')::integer, 0)
        + coalesce((v_price ->> 'depositCents')::integer, 0));
    for v_line in select value from jsonb_array_elements(v_price -> 'lines') loop
      insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity,
        options, line_total_cents, preparation_note, tax_rate, discount_cents, deposit_cents)
      values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName',
        (v_line ->> 'unitPriceCents')::integer, (v_line ->> 'quantity')::integer, v_line -> 'options',
        (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
        (v_line ->> 'taxRate')::numeric, 0, coalesce((v_line ->> 'depositCents')::integer, 0))
      returning id into v_item_id;
      v_item_ids := v_item_ids || v_item_id;
    end loop;
    v_total := (v_price ->> 'totalCents')::integer + v_free_cents;
  else
    v_price := jsonb_build_object('ok', true, 'subtotalCents', 0, 'deliveryFeeCents', 0, 'discountCents', 0,
      'deliveryDiscountCents', 0, 'depositCents', 0, 'totalCents', 0);
    v_total := v_free_cents;
  end if;

  for v_free in select value from jsonb_array_elements(coalesce(p_free_items, '[]'::jsonb)) loop
    insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity,
      options, line_total_cents, preparation_note, tax_rate, discount_cents)
    values (p_tenant_id, v_order_id, null, trim(v_free ->> 'name'),
      (v_free ->> 'unitPriceCents')::integer, (v_free ->> 'quantity')::integer,
      '[]'::jsonb,
      (v_free ->> 'unitPriceCents')::integer * (v_free ->> 'quantity')::integer,
      nullif(trim(coalesce(v_free ->> 'preparationNote', '')), ''),
      (v_free ->> 'taxRate')::numeric, 0);
  end loop;

  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_order_id
        and oi.product_id is not null
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = oi.product_id)
    union all
    select o ->> 'name' from public.order_items oi cross join lateral jsonb_array_elements(oi.options) o
      where oi.order_id = v_order_id and oi.product_id is not null
        and public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;

  v_expected := nullif(v_context ->> 'expectedTotalCents', '')::numeric;
  if v_expected is not null and v_total::numeric > v_expected then
    raise exception 'The order total is higher than shown' using errcode = '22023', hint = 'price_changed',
      detail = v_total::text;
  end if;

  update public.orders set
    subtotal_cents = coalesce((v_price ->> 'subtotalCents')::integer, 0) + v_free_cents,
    delivery_fee_cents = coalesce((v_price ->> 'deliveryFeeCents')::integer, 0),
    discount_cents = coalesce((v_price ->> 'discountCents')::integer, 0)
      + coalesce((v_price ->> 'deliveryDiscountCents')::integer, 0),
    deposit_cents = coalesce((v_price ->> 'depositCents')::integer, 0),
    total_cents = v_total,
    updated_at = now()
  where id = v_order_id;

  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'order.counter_created', v_order_id::text, null,
    jsonb_build_object('channel', v_channel, 'pickupNumber', v_pickup, 'paymentMethod', p_payment_method,
      'paymentStatus', v_payment_status, 'totalCents', v_total, 'customerName', v_name));

  return jsonb_build_object(
    'orderId', v_order_id,
    'pickupNumber', v_pickup,
    'orderNumber', (select order_number from public.orders where id = v_order_id),
    'channel', v_channel,
    'status', 'confirmed',
    'paymentMethod', p_payment_method,
    'paymentStatus', v_payment_status,
    'totalCents', v_total);
end $$;
revoke all on function public.create_counter_order_v1(uuid, text, public.payment_method, text, text, text, jsonb, jsonb, jsonb, boolean, text)
  from public, anon;
grant execute on function public.create_counter_order_v1(uuid, text, public.payment_method, text, text, text, jsonb, jsonb, jsonb, boolean, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Receipt job context (202610281001) with the deposit per line and of the order (packages/orders/src/receipt.ts).
-- ---------------------------------------------------------------------------------------------
create or replace function public.order_receipt_job_context_v1(p_tenant_id uuid, p_provider text, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_sale public.order_receipts%rowtype; v_cancel public.order_receipts%rowtype; v_items jsonb; v_articles jsonb; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then return jsonb_build_object('order', null); end if;
  select * into v_sale from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'sale';
  select * into v_cancel from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'cancellation';
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'name', i.product_name, 'quantity', i.quantity,
      'unitPriceCents', i.unit_price_cents, 'lineTotalCents', i.line_total_cents, 'discountCents', i.discount_cents, 'taxRate', i.tax_rate, 'depositCents', i.deposit_cents,
      'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = i.tenant_id and b.product_id = i.product_id)
        or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end) x where x ? 'included_cents'),
      'isReward', exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = i.id))
    order by i.created_at, i.id), '[]'::jsonb)
  into v_items from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id;
  select coalesce(jsonb_object_agg(m.product_id::text, m.external_id), '{}'::jsonb) into v_articles
  from public.product_external_mappings m
  where m.tenant_id = p_tenant_id and m.provider = p_provider and m.external_id is not null and m.product_id in (
    select i.product_id from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id and i.product_id is not null
    union
    select (x ->> 'product_id')::uuid from public.order_items i
      cross join lateral jsonb_array_elements(case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end) x
    where i.order_id = o.id and i.tenant_id = o.tenant_id and (x ->> 'product_id') ~* '^[0-9a-f-]{36}$');
  return jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'orderNumber', o.order_number::text, 'pickupNumber', o.pickup_number,
      'channel', o.channel, 'status', o.status, 'paymentMethod', o.payment_method,
      'paymentStatus', o.payment_status, 'orderType', o.order_type, 'totalCents', o.total_cents, 'deliveryFeeCents', o.delivery_fee_cents,
      'discountCents', o.discount_cents, 'depositCents', o.deposit_cents, 'createdAt', o.created_at),
    'items', v_items, 'vat', public.order_vat_breakdown(o.id), 'articles', v_articles,
    'sale', public.order_receipt_json(v_sale), 'cancellation', public.order_receipt_json(v_cancel),
    'companyId', public.receipt_company(p_tenant_id, p_provider),
    'testMode', (select coalesce((t.configuration ->> 'test_mode')::boolean, true) from public.tenant_integrations t
      where t.tenant_id = p_tenant_id and t.provider = p_provider));
end $$;
revoke all on function public.order_receipt_job_context_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.order_receipt_job_context_v1(uuid, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Order confirmation (202610231401) names the deposit (line "Pfand").
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_public_order_confirmation_v1(p_order_id uuid,p_tenant_id uuid,p_token text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; v_currency text; v_items jsonb; v_retry boolean; v_receipt jsonb; begin
 if p_order_id is null or p_tenant_id is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
 if not exists(select 1 from public.checkout_capabilities c
   where c.order_id=p_order_id and c.tenant_id=p_tenant_id
     and c.token_hash=extensions.digest(p_token,'sha256') and c.created_at>now()-interval '24 hours') then
  return null;
 end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id;
 if not found then return null; end if;
 select currency into v_currency from public.tenants where id=o.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,'depositCents',i.deposit_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 -- The PayPal capture reservation was released without a capture: the guest may approve again.
 v_retry := o.payment_method='paypal' and o.payment_status='pending' and o.status<>'cancelled'
   and exists(select 1 from public.checkout_attempts a where a.order_id=o.id and a.tenant_id=o.tenant_id
     and a.provider='paypal' and a.status='ready' and a.capture_started_at is null and a.capture_released_at is not null);
 select case when r.status='issued' then jsonb_build_object('status','issued','number',r.external_number,'url',r.receipt_url,'qr',r.receipt_qr,'testMode',r.test_mode)
   when r.status in ('pending','parked','sending','unknown') then jsonb_build_object('status','pending') end
 into v_receipt from public.order_receipts r
 where r.tenant_id=o.tenant_id and r.order_id=o.id and r.kind='sale' and o.status<>'cancelled' and o.payment_status<>'refunded'
 order by r.created_at limit 1;
 return jsonb_build_object('orderNumber',public.customer_order_number(o),
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'depositCents',o.deposit_cents,'vatBreakdown',public.order_vat_breakdown(o.id),
  'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items,
  'paymentRetryPossible',v_retry,'paymentOpen',public.customer_payment_open(o),'receipt',v_receipt);
end $$;

-- ---------------------------------------------------------------------------------------------
-- E-mail payload (202611011731) names the deposit (line "Pfand").
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_order_notification_payload_v1(p_id uuid,p_dispatch_token uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n public.order_notification_outbox%rowtype; o public.orders%rowtype; t public.tenants%rowtype;
 s public.tenant_email_settings%rowtype; v_key text; v_template jsonb; v_items jsonb; begin
 select * into n from public.order_notification_outbox where id=p_id and dispatch_token=p_dispatch_token;
 if not found then return null; end if;
 select * into o from public.orders where id=n.order_id and tenant_id=n.tenant_id;
 if not found then return jsonb_build_object('event',n.event,'order',null); end if;
 select * into t from public.tenants where id=o.tenant_id;
 select * into s from public.tenant_email_settings where tenant_id=o.tenant_id;
 v_key := case when n.event='order_ready' then 'order_ready_'||o.order_type else n.event end;
 select jsonb_build_object('key',d.template_key,'subject',coalesce(x.subject,d.subject),'body',coalesce(x.body,d.body),
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true),'accent',x.accent,'showSummary',coalesce(x.show_summary,d.show_summary))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,'depositCents',i.deposit_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'depositCents',o.deposit_cents,'discounts',public.order_discounts(o.id),
   'vatBreakdown',public.order_vat_breakdown(o.id),'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,'logoUrl',t.logo_url,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;
revoke all on function public.get_order_notification_payload_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_order_notification_payload_v1(uuid,uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Customer account (202610231501): the order list names the deposit (row "Pfand").
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_customer_orders_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'order_number',public.customer_order_number(o),'status',o.status,
   'order_type',o.order_type,'total_cents',o.total_cents,'created_at',o.created_at,'estimated_ready_at',o.estimated_ready_at,
   'payment_method',o.payment_method,'payment_open',public.customer_payment_open(o),'delivery_fee_cents',o.delivery_fee_cents,'deposit_cents',o.deposit_cents,
   'discounts',public.order_discounts(o.id),
   'order_items',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'order_id',i.order_id,
     'product_id',i.product_id,'product_name',i.product_name,'quantity',i.quantity,'options',i.options,'unit_price_cents',i.unit_price_cents,
     'line_total_cents',i.line_total_cents,'preparation_note',i.preparation_note,
     'loyalty_reward',(select r.card_name from public.loyalty_stamp_redemptions r where r.order_item_id=i.id)) order by i.created_at,i.id),'[]'::jsonb)
     from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id)) order by o.created_at desc, o.id),'[]'::jsonb)
 from public.orders o join public.customers c on c.id=o.customer_id and c.tenant_id=o.tenant_id
 where o.tenant_id=p_tenant_id and c.auth_user_id=auth.uid()
$$;
revoke all on function public.list_customer_orders_v1(uuid) from public, anon;
grant execute on function public.list_customer_orders_v1(uuid) to authenticated;
