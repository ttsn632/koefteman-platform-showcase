-- Counter / Theke POS (docs/THEKE.md): industry-neutral order channel, short daily pickup numbers, desk RPC to
-- place a counter or phone order with the same price_cart pipeline as the shop, status confirmed at once (no
-- "Annehmen"), card as an on-device payment method, and HelloCash receipts for cash/card on that channel.
-- Live receipt booking stays behind the existing platform gate (off per tenant until tax-advisor approval).

-- ---------------------------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------------------------
alter type public.payment_method add value if not exists 'card';

create type public.order_channel as enum ('online', 'counter', 'phone');
comment on type public.order_channel is
  'How the order entered: online shop, staff at the counter (Theke), or phone taken at the desk.';

alter table public.orders
  add column if not exists channel public.order_channel not null default 'online',
  add column if not exists pickup_number integer;
comment on column public.orders.channel is
  'online (shop), counter (Theke), or phone (desk). Counter and phone skip the new→confirmed accept step.';
comment on column public.orders.pickup_number is
  'Short daily pickup number per tenant (1, 2, …), assigned for counter and phone; null for online.';

create index if not exists orders_tenant_channel_created_idx on public.orders(tenant_id, channel, created_at desc);
create index if not exists orders_tenant_pickup_number_idx on public.orders(tenant_id, pickup_number)
  where pickup_number is not null;

-- Daily counter: one row per tenant and calendar day (Europe/Berlin). Grants explicit (Data-API rule).
create table public.tenant_pickup_number_counters (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  day date not null,
  last_number integer not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, day)
);
alter table public.tenant_pickup_number_counters enable row level security;
revoke all on table public.tenant_pickup_number_counters from public, anon, authenticated;
grant select, insert, update, delete on table public.tenant_pickup_number_counters to service_role;
comment on table public.tenant_pickup_number_counters is
  'Short pickup numbers for counter/phone: last_number for tenant+day (Europe/Berlin). Internal; no member Data-API access.';

create function public.next_pickup_number(p_tenant_id uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_day date := (timezone('Europe/Berlin', now()))::date; v_n integer; begin
  insert into public.tenant_pickup_number_counters(tenant_id, day, last_number)
  values (p_tenant_id, v_day, 1)
  on conflict (tenant_id, day) do update
    set last_number = public.tenant_pickup_number_counters.last_number + 1, updated_at = now()
  returning last_number into v_n;
  return v_n;
end $$;
revoke all on function public.next_pickup_number(uuid) from public, anon, authenticated;

-- Desk role check: owners, admins and staff of an active tenant (same source contract as other audited RPCs).
create function public.tenant_desk_role(p_tenant_id uuid, p_actor uuid, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  if p_actor is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu
    join public.tenants t on t.id = tu.tenant_id and t.is_active
   where tu.tenant_id = p_tenant_id and tu.user_id = p_actor;
  if v_role is null or v_role not in ('owner', 'admin', 'staff') then
    raise exception 'Only owners, admins and staff of an active restaurant may do this' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function public.tenant_desk_role(uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- create_counter_order_v1: same price_cart product/option/menu pipeline as the shop, but desk sticker
-- pricing (no automatic shop promotions, no promotion_redemptions); no e-mail, delivery zone or public
-- rate limit; status confirmed; channel counter|phone; optional free lines (owner/admin only).
-- ---------------------------------------------------------------------------------------------
create function public.create_counter_order_v1(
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
        + coalesce((v_price ->> 'deliveryFeeCents')::integer, 0));
    for v_line in select value from jsonb_array_elements(v_price -> 'lines') loop
      insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity,
        options, line_total_cents, preparation_note, tax_rate, discount_cents)
      values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName',
        (v_line ->> 'unitPriceCents')::integer, (v_line ->> 'quantity')::integer, v_line -> 'options',
        (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
        (v_line ->> 'taxRate')::numeric, 0)
      returning id into v_item_id;
      v_item_ids := v_item_ids || v_item_id;
    end loop;
    v_total := (v_price ->> 'totalCents')::integer + v_free_cents;
  else
    v_price := jsonb_build_object('ok', true, 'subtotalCents', 0, 'deliveryFeeCents', 0, 'discountCents', 0,
      'deliveryDiscountCents', 0, 'totalCents', 0);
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

-- Storno after payment: only owner/admin (desk staff may cancel unpaid counter/phone only).
create function public.cancel_counter_order_v1(p_order_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role;
  v_prev_status public.order_status; v_prev_payment public.payment_status; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  select * into v from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select role into v_role from public.tenant_users where tenant_id = v.tenant_id and user_id = auth.uid();
  if v_role is null or v_role not in ('owner', 'admin', 'staff') then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.assert_tenant_writable(v.tenant_id);
  if v.channel not in ('counter', 'phone') then
    raise exception 'not a counter order' using errcode = '22023';
  end if;
  if v.status = 'cancelled' then
    return jsonb_build_object('orderId', v.id, 'status', v.status);
  end if;
  if v.payment_status = 'paid' and v_role not in ('owner', 'admin') then
    raise exception 'Only owners and admins may cancel a paid counter order' using errcode = '42501';
  end if;
  v_prev_status := v.status;
  v_prev_payment := v.payment_status;
  update public.orders set status = 'cancelled', updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (v.tenant_id, auth.uid(), v_role, p_source, 'order.counter_cancelled', v.id::text,
    jsonb_build_object('status', v_prev_status, 'paymentStatus', v_prev_payment),
    jsonb_build_object('status', 'cancelled', 'paymentStatus', v.payment_status));
  return jsonb_build_object('orderId', v.id, 'status', v.status);
end $$;
revoke all on function public.cancel_counter_order_v1(uuid, text) from public, anon;
grant execute on function public.cancel_counter_order_v1(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Receipts: cash and card on any channel park on accept/confirm; counter creates confirmed at once.
-- ---------------------------------------------------------------------------------------------
create or replace function public.queue_order_receipts() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare i record; v_sale public.order_receipts%rowtype; v_test boolean; v_cancel boolean; v_newly_paid boolean;
  v_newly_accepted boolean; v_gate text; v_desk_pay boolean; begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.payment_status is not distinct from old.payment_status then
    return null;
  end if;
  v_cancel := new.status = 'cancelled' or new.payment_status = 'refunded';
  v_newly_paid := new.payment_status = 'paid' and (tg_op = 'INSERT' or old.payment_status is distinct from 'paid');
  v_newly_accepted := new.status in ('confirmed','in_preparation','ready','picked_up','delivered')
    and (tg_op = 'INSERT' or old.status not in ('confirmed','in_preparation','ready','picked_up','delivered'));
  v_desk_pay := new.payment_method in ('cash', 'card');
  v_gate := coalesce((select gate from public.platform_receipt_settings where id), 'off');
  for i in select t.provider, t.configuration, t.configuration ->> 'receipts_enabled' = 'true' as enabled from public.tenant_integrations t
    where t.tenant_id = new.tenant_id and public.receipt_provider_supported(t.provider)
      and (t.configuration ->> 'receipts_enabled' = 'true'
        or exists (select 1 from public.order_receipts r where r.tenant_id = new.tenant_id and r.order_id = new.id and r.provider = t.provider)) loop
    begin
      v_test := coalesce((i.configuration ->> 'test_mode')::boolean, true);
      select * into v_sale from public.order_receipts
      where tenant_id = new.tenant_id and order_id = new.id and provider = i.provider and kind = 'sale' for update;
      if not v_cancel then
        if v_sale.id is null and i.enabled and (v_gate = 'live' or (v_gate = 'test' and v_test))
           and (v_newly_paid or (v_desk_pay and v_newly_accepted and not v_test)) then
          insert into public.order_receipts(tenant_id, order_id, provider, kind, test_mode, payment_method)
          values (new.tenant_id, new.id, i.provider, 'sale', v_test, new.payment_method);
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.sale', 'order', new.id, '{}'::jsonb, false);
        elsif v_sale.id is not null and v_newly_paid and v_sale.status in ('pending','parked','sending','unknown') then
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.sale', 'order', new.id, '{}'::jsonb, false);
        end if;
      elsif v_sale.id is not null and v_sale.status not in ('skipped','discarded') then
        insert into public.order_receipts(tenant_id, order_id, provider, kind, test_mode, payment_method, company_id)
        values (new.tenant_id, new.id, i.provider, 'cancellation', v_sale.test_mode, v_sale.payment_method, v_sale.company_id)
        on conflict (tenant_id, order_id, provider, kind) do nothing;
        if found then
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.cancel', 'order', new.id, '{}'::jsonb, false);
        end if;
      end if;
    exception when others then
      perform public.log_integration_event(new.tenant_id, i.provider, 'receipt.queue', 'failed', 'order', new.id, 'queue_failed',
        'Der Beleg dieser Bestellung konnte nicht vorgemerkt werden. Bitte die Bestellung prüfen.', jsonb_build_object('sqlstate', sqlstate));
    end;
  end loop;
  return null;
end $$;
revoke all on function public.queue_order_receipts() from public, anon, authenticated;

-- Job context for HelloCash receipt handlers; labels use order_number (docs/ORDER_NUMBERS.md, docs/BELEGE_KASSE.md).
create or replace function public.order_receipt_job_context_v1(p_tenant_id uuid, p_provider text, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_sale public.order_receipts%rowtype; v_cancel public.order_receipts%rowtype; v_items jsonb; v_articles jsonb; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then return jsonb_build_object('order', null); end if;
  select * into v_sale from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'sale';
  select * into v_cancel from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'cancellation';
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'name', i.product_name, 'quantity', i.quantity,
      'unitPriceCents', i.unit_price_cents, 'lineTotalCents', i.line_total_cents, 'taxRate', i.tax_rate,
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
      'discountCents', o.discount_cents, 'createdAt', o.created_at),
    'items', v_items, 'vat', public.order_vat_breakdown(o.id), 'articles', v_articles,
    'sale', public.order_receipt_json(v_sale), 'cancellation', public.order_receipt_json(v_cancel),
    'companyId', public.receipt_company(p_tenant_id, p_provider),
    'testMode', (select coalesce((t.configuration ->> 'test_mode')::boolean, true) from public.tenant_integrations t
      where t.tenant_id = p_tenant_id and t.provider = p_provider));
end $$;
revoke all on function public.order_receipt_job_context_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.order_receipt_job_context_v1(uuid, text, uuid) to service_role;

-- Paid counter/phone cancel: same owner/admin rule as cancel_counter_order_v1, for direct orders UPDATE too.
create or replace function public.guard_order_role_update() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_role public.user_role; v_changed text[];
begin
  if current_user not in ('anon','authenticated') then return new; end if;
  v_role := public.tenant_member_role(old.tenant_id);
  if v_role is null then return new; end if;
  v_changed := public.changed_columns(to_jsonb(old), to_jsonb(new));
  if v_changed && array['subtotal_cents','delivery_fee_cents','discount_cents','total_cents'] then
    raise exception 'order amounts are fixed when the order is placed' using errcode = '42501';
  end if;
  if v_role = 'kitchen' and not v_changed <@ array['status','estimated_ready_at','updated_at'] then
    raise exception 'kitchen may only change order status and ETA' using errcode = '42501';
  end if;
  if v_role = 'driver' and (not v_changed <@ array['status','updated_at']
      or (new.status is distinct from old.status
          and not ((old.status = 'ready' and new.status = 'picked_up') or (old.status = 'picked_up' and new.status = 'delivered')))) then
    raise exception 'driver may only mark a delivery as picked up or delivered' using errcode = '42501';
  end if;
  if new.status = 'cancelled' and old.status is distinct from 'cancelled'
     and old.channel in ('counter', 'phone') and old.payment_status = 'paid'
     and v_role not in ('owner', 'admin') then
    raise exception 'Only owners and admins may cancel a paid counter order' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_role_update() from public, anon, authenticated;
