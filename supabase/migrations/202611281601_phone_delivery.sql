-- Lieferung bei Telefonbestellung (owner, 28.11.2026: "Lieferung bei Telefonbestellung"; Theke "Telefon": Lieferung mit
-- Adresse, Liefergebiet-/Mindestbestellwert-Prüfung, Liefergebühr wie im Shop, Fahrer-Bon). docs/THEKE.md "Lieferung am
-- Telefon", docs/KITCHEN_DELIVERY_UX.md "Telefon-Bestellungen".
-- * create_counter_order_v1 (202611032301) takes a phone order for delivery: p_context.orderType 'delivery' with
--   p_context.deliveryAddress {address_line1, postal_code, city} (the shape the shop stores). Only the phone channel may
--   deliver (a Theke order is handed over at the counter), the phone number is required (the driver calls), and at least
--   one product of the catalogue (a free line alone is not priced, so it could not be checked against the delivery area).
--   The delivery rules are the shop's own: price_cart with orderType delivery and the postal code refuses delivery while
--   tenant_delivery_settings.is_enabled is false ("Delivery is currently unavailable"), outside the delivery zones
--   ("Delivery address is outside the delivery area") and below the zone's minimum order ("Minimum order value for
--   delivery is not reached"), exactly as for an online order, and gives the zone's delivery fee, which stays in the desk
--   total (the desk still drops automatic shop promotions, so no delivery discount either). The order is stored with
--   order_type delivery and the address, confirmed, payment open (cash or card at the door) like every phone order. The
--   signature is unchanged; a pickup phone order and every Theke order are placed exactly as before. The audit entry and
--   the answer also carry the order type and the delivery fee.
-- * claim_print_job_v1 (202611092101): the kitchen ticket of a phone delivery order carries the Fahrer-Bon (customer
--   name, phone, address, amount to collect or "bezahlt") in its context as "delivery"; every other kitchen ticket, the
--   online delivery ones included, gets the same context as before. The ticket is queued as before when the phone order
--   comes in (202611132101), so with a kitchen network printer the Fahrer-Bon prints in the kitchen without a tablet.
-- No setting and no data is changed.

-- ---------------------------------------------------------------------------------------------
-- Theke / Telefon (202611032301) with delivery for phone orders.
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
  v_order_type text;
  v_raw_address jsonb;
  v_address jsonb;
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
  if p_context is not null and jsonb_typeof(p_context) not in ('object', 'null') then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;

  -- Delivery (202611281601): phone orders only, with the address and a phone number; the delivery area, the minimum
  -- order and the fee come from price_cart below, as for an online order.
  v_order_type := coalesce(nullif(p_context ->> 'orderType', ''), 'pickup');
  if v_order_type not in ('pickup', 'delivery') then
    raise exception 'Invalid order type' using errcode = '22023';
  end if;
  v_raw_address := p_context -> 'deliveryAddress';
  if v_order_type = 'delivery' then
    if v_channel <> 'phone' then
      raise exception 'Only a phone order can be delivered' using errcode = '22023', hint = 'delivery_phone_only';
    end if;
    if jsonb_typeof(v_raw_address) is distinct from 'object'
       or coalesce(trim(v_raw_address ->> 'address_line1'), '') = '' or coalesce(trim(v_raw_address ->> 'postal_code'), '') = ''
       or coalesce(trim(v_raw_address ->> 'city'), '') = '' then
      raise exception 'Delivery address is required' using errcode = '22023', hint = 'delivery_address_required';
    end if;
    if length(v_raw_address ->> 'address_line1') > 200 or length(v_raw_address ->> 'postal_code') > 16
       or length(v_raw_address ->> 'city') > 100 then
      raise exception 'Delivery address is too long' using errcode = '22023', hint = 'delivery_address_invalid';
    end if;
    if v_phone is null then
      raise exception 'Phone number is required for delivery' using errcode = '22023', hint = 'delivery_phone_required';
    end if;
    if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then
      raise exception 'Delivery needs a product of the catalogue' using errcode = '22023', hint = 'delivery_needs_products';
    end if;
    v_address := jsonb_build_object('address_line1', trim(v_raw_address ->> 'address_line1'),
      'postal_code', trim(v_raw_address ->> 'postal_code'), 'city', trim(v_raw_address ->> 'city'), 'country_code', 'DE');
  elsif v_raw_address is not null and jsonb_typeof(v_raw_address) <> 'null' then
    raise exception 'A pickup order has no delivery address' using errcode = '22023', hint = 'cart_context_invalid';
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

  v_context := public.cart_context(coalesce(p_context, '{}'::jsonb) - 'deliveryAddress') || jsonb_build_object('orderType', v_order_type);
  v_context := v_context - 'postalCode'
    || case when v_order_type = 'delivery' then jsonb_build_object('postalCode', v_address ->> 'postal_code') else '{}'::jsonb end;
  v_payment_status := case when p_mark_paid then 'paid'::public.payment_status else 'pending'::public.payment_status end;
  v_pickup := public.next_pickup_number(p_tenant_id);

  insert into public.orders(
    tenant_id, customer_id, customer_name, customer_email, customer_phone, delivery_address,
    order_type, channel, pickup_number, status, payment_method, payment_status,
    subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes)
  values (
    p_tenant_id, null, v_name, null, v_phone, v_address,
    v_order_type, v_channel, v_pickup, 'confirmed', p_payment_method, v_payment_status,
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
      'paymentStatus', v_payment_status, 'totalCents', v_total, 'customerName', v_name, 'orderType', v_order_type,
      'deliveryFeeCents', coalesce((v_price ->> 'deliveryFeeCents')::integer, 0)));

  return jsonb_build_object(
    'orderId', v_order_id,
    'pickupNumber', v_pickup,
    'orderNumber', (select order_number from public.orders where id = v_order_id),
    'channel', v_channel,
    'status', 'confirmed',
    'paymentMethod', p_payment_method,
    'paymentStatus', v_payment_status,
    'orderType', v_order_type,
    'deliveryFeeCents', coalesce((v_price ->> 'deliveryFeeCents')::integer, 0),
    'totalCents', v_total);
end $$;
revoke all on function public.create_counter_order_v1(uuid, text, public.payment_method, text, text, text, jsonb, jsonb, jsonb, boolean, text)
  from public, anon;
grant execute on function public.create_counter_order_v1(uuid, text, public.payment_method, text, text, text, jsonb, jsonb, jsonb, boolean, text)
  to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The Epson kitchen ticket (202611092101) with the Fahrer-Bon of a phone delivery order. Otherwise unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.claim_print_job_v1(p_printer_id uuid, p_lease_seconds integer default 60) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_printer public.tenant_printers%rowtype; v_job public.print_jobs%rowtype; v_context jsonb; begin
  if p_lease_seconds is null or p_lease_seconds not between 10 and 300 then raise exception 'Invalid lease' using errcode = '22023'; end if;
  select * into v_printer from public.tenant_printers where id = p_printer_id and enabled;
  if not found then return null; end if;
  update public.tenant_printers set last_seen_at = now()
  where id = v_printer.id and (last_seen_at is null or last_seen_at < now() - interval '15 seconds');

  update public.print_jobs set status = 'failed', leased_until = null, last_error_code = 'outcome_unknown',
    last_error = 'Der Drucker hat nicht gemeldet, ob gedruckt wurde. Bitte am Drucker prüfen und bei Bedarf erneut drucken.',
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'leased' and leased_until < now();
  update public.print_jobs set status = 'failed', last_error_code = 'expired',
    last_error = case when receipt_type in ('theke_fiscal','online_fiscal') and not exists (select 1 from public.order_receipts r
        where r.tenant_id = print_jobs.tenant_id and r.order_id = print_jobs.order_id and r.provider = 'hellocash' and r.kind = 'sale'
          and r.status = 'issued' and r.external_id is not null)
      then 'Der Beleg wurde nicht rechtzeitig an der Kasse gebucht und daher nicht gedruckt.'
      else 'Der Auftrag konnte 30 Minuten lang nicht gedruckt werden und ist verfallen.' end,
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'pending' and queued_at < now() - interval '30 minutes';

  select j.* into v_job from public.print_jobs j
  where j.printer_id = v_printer.id and j.status = 'pending' and j.next_attempt_at <= now()
    and (j.receipt_type not in ('theke_fiscal','online_fiscal') or exists (select 1 from public.order_receipts r
      where r.tenant_id = j.tenant_id and r.order_id = j.order_id and r.provider = 'hellocash' and r.kind = 'sale'
        and r.status = 'issued' and r.external_id is not null))
  order by j.next_attempt_at, j.queued_at
  limit 1
  for update of j skip locked;
  delete from public.print_jobs where printer_id = v_printer.id and status in ('printed','failed','cancelled') and completed_at < now() - interval '30 days';
  if v_job.id is null then return null; end if;

  update public.print_jobs set status = 'leased', attempts = attempts + 1, printjobid = 'kp' || encode(extensions.gen_random_bytes(10), 'hex'),
    leased_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = v_job.id returning * into v_job;
  if v_job.receipt_type = 'test' then
    v_context := jsonb_build_object('tenantName', (select name from public.tenants where id = v_job.tenant_id), 'printerLabel', v_printer.label);
  elsif v_job.receipt_type = 'kitchen' then
    select jsonb_build_object('order', jsonb_build_object('order_number', o.order_number, 'order_type', o.order_type, 'channel', o.channel,
        'payment_method', o.payment_method, 'notes', o.notes, 'created_at', o.created_at)
        || case when o.order_type = 'delivery' and o.channel = 'phone' then jsonb_build_object('delivery', jsonb_build_object(
          'customer_name', o.customer_name, 'customer_phone', o.customer_phone, 'delivery_address', o.delivery_address,
          'total_cents', o.total_cents, 'payment_status', o.payment_status)) else '{}'::jsonb end,
      'items', coalesce((select jsonb_agg(jsonb_build_object('product_name', i.product_name, 'quantity', i.quantity,
          'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end, 'preparation_note', i.preparation_note,
          'loyalty_reward', (select jsonb_build_object('card_name', r.card_name) from public.loyalty_stamp_redemptions r where r.order_item_id = i.id limit 1),
          'removed_options', i.removed_options)
        order by i.created_at, i.id) from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id), '[]'::jsonb))
    into v_context from public.orders o where o.id = v_job.order_id;
  else
    select jsonb_build_object('provider', r.provider, 'saleExternalId', r.external_id) into v_context from public.order_receipts r
    where r.tenant_id = v_job.tenant_id and r.order_id = v_job.order_id and r.provider = 'hellocash' and r.kind = 'sale';
  end if;
  return jsonb_build_object('id', v_job.id, 'tenantId', v_job.tenant_id, 'receiptType', v_job.receipt_type, 'orderId', v_job.order_id,
    'attempts', v_job.attempts, 'maxAttempts', v_job.max_attempts, 'printjobid', v_job.printjobid, 'paperWidthMm', v_printer.paper_width_mm,
    'context', coalesce(v_context, '{}'::jsonb));
end $$;
revoke all on function public.claim_print_job_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_print_job_v1(uuid, integer) to service_role;
