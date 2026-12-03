-- VAT on the website (docs/MWST_AUSWEIS.md): prices stay gross; the shop, the order confirmation (page and e-mail)
-- and the admin order detail show the VAT contained per rate. No product rate is changed here.
-- * order_items.tax_rate: the product's rate when the order was placed, written by the order RPC. Each option in
--   order_items.options carries its own tax_rate: the linked product's rate for an option that is a product (a
--   topping, a sauce, a drink), otherwise the rate of the line's product. Lines placed before this migration keep
--   null: their rate was never recorded, so their order shows no breakdown instead of a guessed one.
-- * vat_breakdown(parts, delivery fee): the calculation, pure. The cart preview mirrors it in
--   packages/orders/src/vat.ts; both run the cases in supabase/tests/vat_display/cases.json.
-- * order_vat_breakdown(order): the breakdown of a placed order from its lines. Returned by the order RPC, the
--   confirmation RPC, the e-mail payload and get_order_vat_breakdown_v1 (admin).

alter table public.order_items add column tax_rate numeric(5,2) check (tax_rate >= 0 and tax_rate <= 100);
comment on column public.order_items.tax_rate is
  'VAT rate (percent) of the product when the order was placed; null for lines placed before it was recorded.';

-- The rate is fixed with the line. A member's own line (owners and admins may insert lines) takes the product's
-- current rate, whatever the request says; nobody changes it afterwards through the API.
create function public.guard_order_item_tax_rate() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    new.tax_rate := (select p.tax_rate from public.products p where p.id = new.product_id and p.tenant_id = new.tenant_id);
  elsif new.tax_rate is distinct from old.tax_rate then
    raise exception 'the tax rate of an order line cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_item_tax_rate() from public, anon, authenticated;
create trigger order_items_tax_rate_guard before insert or update on public.order_items
  for each row execute function public.guard_order_item_tax_rate();

-- ---------------------------------------------------------------------------------------------
-- The calculation. p_parts: [{"rate": 7, "grossCents": 1050}, ...], gross amounts in cents.
-- 1. Parts are summed per rate (a negative option surcharge reduces its rate's amount).
-- 2. The delivery fee follows the goods: it is split over the rates in proportion to their gross amounts, whole
--    cents by largest remainder (ties: the higher rate first). Without any goods amount (only free rewards) the
--    whole fee goes to the highest rate of the order.
-- 3. Per rate the VAT is taken out of the gross sum once: vat = gross * rate / (100 + rate), rounded half up to
--    a cent, computed in integers (rate in hundredths of a percent). net = gross - vat.
-- Returns {"rates": [{"rate", "grossCents", "netCents", "vatCents"}] by rate, "grossCents", "netCents",
-- "vatCents"}; rates whose amount is 0 are left out. null when a part has no valid rate or amount, a rate sums
-- below 0, or a delivery fee has no goods to follow.
-- ---------------------------------------------------------------------------------------------
create function public.vat_breakdown(p_parts jsonb, p_delivery_fee_cents integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_fee bigint := coalesce(p_delivery_fee_cents, 0); v_result jsonb;
begin
  if coalesce(jsonb_typeof(p_parts), '') <> 'array' or v_fee < 0 then return null; end if;
  if v_fee > 0 and jsonb_array_length(p_parts) = 0 then return null; end if;
  if exists (select 1 from jsonb_array_elements(p_parts) e
     where coalesce(jsonb_typeof(e -> 'rate'), '') <> 'number' or coalesce(jsonb_typeof(e -> 'grossCents'), '') <> 'number'
        or (e ->> 'rate')::numeric < 0 or (e ->> 'rate')::numeric > 100
        or (e ->> 'grossCents')::numeric <> trunc((e ->> 'grossCents')::numeric)) then
    return null;
  end if;
  if exists (select 1 from jsonb_array_elements(p_parts) e
     group by round((e ->> 'rate')::numeric * 100) having sum((e ->> 'grossCents')::numeric) < 0) then
    return null;
  end if;
  with groups as (
    select round((e ->> 'rate')::numeric * 100)::bigint bp, sum((e ->> 'grossCents')::numeric)::bigint gross
    from jsonb_array_elements(p_parts) e group by 1),
  totals as (select sum(gross)::bigint goods, max(bp) top from groups),
  shared as (
    select g.bp, g.gross,
      case when t.goods > 0 then (v_fee * g.gross) / t.goods when g.bp = t.top then v_fee else 0 end base,
      case when t.goods > 0 then (v_fee * g.gross) % t.goods else 0 end remainder
    from groups g cross join totals t),
  ranked as (
    select s.*, row_number() over (order by s.remainder desc, s.bp desc) pos, v_fee - (sum(s.base) over ())::bigint leftover
    from shared s),
  final as (select bp, gross + base + case when pos <= leftover then 1 else 0 end total from ranked),
  taxed as (select bp, total, (2 * total * bp + 10000 + bp) / (2 * (10000 + bp)) vat from final where total > 0)
  select jsonb_build_object(
    'rates', coalesce(jsonb_agg(jsonb_build_object('rate', trim_scale(bp / 100.0), 'grossCents', total,
      'netCents', total - vat, 'vatCents', vat) order by bp), '[]'::jsonb),
    'grossCents', coalesce(sum(total), 0)::bigint, 'netCents', coalesce(sum(total - vat), 0)::bigint,
    'vatCents', coalesce(sum(vat), 0)::bigint)
  into v_result from taxed;
  return v_result;
end $$;
revoke all on function public.vat_breakdown(jsonb, integer) from public, anon, authenticated;

-- A placed order: per line the product's part (line total without the option surcharges) at the line's rate and
-- each option surcharge at the option's rate, plus the order's delivery fee. null when a line has no recorded rate
-- or the result does not add up to exactly the order total.
create function public.order_vat_breakdown(p_order_id uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_parts jsonb; v_result jsonb;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return null; end if;
  if exists (select 1 from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id and i.tax_rate is null) then
    return null;
  end if;
  with items as (
    select i.tax_rate, i.quantity, i.line_total_cents,
      case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end options
    from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id)
  select coalesce(jsonb_agg(part), '[]'::jsonb) into v_parts from (
    select jsonb_build_object('rate', it.tax_rate, 'grossCents', it.line_total_cents - it.quantity
      * coalesce((select sum(coalesce((x ->> 'price_delta_cents')::integer, 0)) from jsonb_array_elements(it.options) x), 0)) part
    from items it
    union all
    select jsonb_build_object('rate', coalesce((x ->> 'tax_rate')::numeric, it.tax_rate),
      'grossCents', it.quantity * coalesce((x ->> 'price_delta_cents')::integer, 0))
    from items it cross join lateral jsonb_array_elements(it.options) x) parts;
  v_result := public.vat_breakdown(v_parts, o.delivery_fee_cents);
  if v_result is null or (v_result ->> 'grossCents')::bigint <> o.total_cents then return null; end if;
  return v_result;
end $$;
revoke all on function public.order_vat_breakdown(uuid) from public, anon, authenticated;

-- Admin order detail (and the API): the breakdown of one order for the members who see its prices. The kitchen
-- never sees prices; a driver sees delivery orders only (as the order_items policy).
create function public.get_order_vat_breakdown_v1(p_tenant_id uuid, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.tenant_member_role(p_tenant_id); v_type text;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'driver') then
    raise exception 'not allowed for this tenant' using errcode = '42501';
  end if;
  select order_type into v_type from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found or (v_role = 'driver' and v_type <> 'delivery') then return null; end if;
  return public.order_vat_breakdown(p_order_id);
end $$;
revoke all on function public.get_order_vat_breakdown_v1(uuid, uuid) from public, anon;
grant execute on function public.get_order_vat_breakdown_v1(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC: unchanged from 202610192131 (loyalty stamp cards) except that the line stores the product's
-- tax_rate and each option snapshot its tax_rate. The grants revoked by 202610100199 are kept by CREATE OR REPLACE.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_option_count integer; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
 v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[]:='{}'; v_item_id uuid;
begin
 if not exists(select 1 from tenants where id=p_tenant_id and is_active=true) then raise exception 'Restaurant is not available'; end if;
 if not public.tenant_is_open(p_tenant_id,now()) then raise exception 'Restaurant is currently closed'; end if;
 if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
 if p_order_type not in('pickup','delivery') then raise exception 'Invalid order type'; end if;
 if p_order_type='delivery' and (p_delivery_address is null or coalesce(p_delivery_address->>'address_line1','')='' or coalesce(p_delivery_address->>'postal_code','')='' or coalesce(p_delivery_address->>'city','')='') then raise exception 'Delivery address is required'; end if;
 if p_order_type='delivery' and p_payment_method='cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Cart is empty'; end if;
 if v_auth_user is not null then insert into customers(tenant_id,auth_user_id,name,email,phone,referral_code) values(p_tenant_id,v_auth_user,v_customer_name,v_customer_email,v_customer_phone,upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))) on conflict(tenant_id,auth_user_id) where auth_user_id is not null do update set name=excluded.name,email=excluded.email,phone=excluded.phone,updated_at=now() returning id into v_customer_id; end if;
 insert into orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,delivery_address,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,notes) values(p_tenant_id,v_customer_id,v_customer_name,v_customer_email,v_customer_phone,case when p_order_type='delivery' then p_delivery_address else null end,p_order_type,'new',p_payment_method,'pending',0,0,0,0,nullif(trim(coalesce(p_notes,'')),'')) returning id into v_order_id;
 for v_line in select value from jsonb_array_elements(p_items) loop
  v_quantity:=greatest(1,least(99,coalesce((v_line->>'quantity')::integer,1)));
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price,p.tax_rate into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true; if not found then raise exception 'A product is no longer available'; end if;
  v_card_id:=nullif(v_line->>'stamp_card_id','')::uuid;
  if v_card_id is not null then
   if v_customer_id is null then raise exception 'Loyalty rewards require a customer account' using errcode='22023',hint='loyalty_account_required'; end if;
   select c.* into v_card from loyalty_stamp_cards c where c.id=v_card_id and c.tenant_id=p_tenant_id and c.is_active and c.reward_product_id=v_product.id;
   if not found or coalesce((v_line->>'quantity')::integer,1)<>1 or v_card_id=any(v_redeemed) then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   -- Every redemption of this account waits here until the other order commits, then counts again.
   perform 1 from customers where id=v_customer_id for update;
   if public.loyalty_card_stamps(v_card,v_customer_id)<v_card.stamps_required then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   v_redeemed:=v_redeemed||v_card_id; v_product.unit_price:=0;
  end if;
  select coalesce(array_agg(value::uuid),array[]::uuid[]) into v_option_ids from jsonb_array_elements_text(coalesce(v_line->'option_ids','[]'::jsonb));
  select count(*),coalesce(sum(priced.charge_cents),0),coalesce(jsonb_agg(jsonb_build_object('id',priced.id,'name',priced.name,'group_id',priced.group_id,'price_delta_cents',priced.charge_cents,'tax_rate',priced.tax_rate) order by priced.group_sort,priced.selection_pos,priced.item_sort,priced.name),'[]'::jsonb) into v_option_count,v_option_total,v_options_snapshot from (select i.id,i.name,i.group_id,i.sort_order item_sort,g.sort_order group_sort,sel_id.selection_pos,case when sel.group_position<=coalesce(g.free_selection_count,0) then 0 when not coalesce(g.charge_additional_from_product,true) then 0 when i.linked_product_id is not null then coalesce(lp.selling_price_gross_cents,lp.price_cents,i.price_delta_cents) else i.price_delta_cents end charge_cents,case when i.linked_product_id is not null then coalesce(lp.tax_rate,v_product.tax_rate) else v_product.tax_rate end tax_rate from unnest(v_option_ids) with ordinality sel_id(id,selection_pos) join product_option_group_items i on i.id=sel_id.id and i.tenant_id=p_tenant_id and i.is_active=true join product_option_groups g on g.id=i.group_id and g.tenant_id=p_tenant_id and g.is_active=true join product_option_group_products gp on gp.group_id=g.id and gp.tenant_id=p_tenant_id and gp.product_id=v_product.id left join products lp on lp.id=i.linked_product_id and lp.tenant_id=p_tenant_id cross join lateral (select count(*)::integer group_position from unnest(v_option_ids) with ordinality prior(id,pos) join product_option_group_items pi on pi.id=prior.id where pi.group_id=i.group_id and prior.pos<=sel_id.selection_pos) sel) priced;
  if v_option_count<>coalesce(array_length(v_option_ids,1),0) then raise exception 'Invalid product option'; end if;
  if exists(select 1 from product_option_group_products gp join product_option_groups g on g.id=gp.group_id where gp.tenant_id=p_tenant_id and gp.product_id=v_product.id and g.is_active=true and ((select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))<case when g.is_required then greatest(1,g.min_selections) else g.min_selections end or (g.max_selections is not null and (select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))>g.max_selections))) then raise exception 'Product option requirements are not satisfied'; end if;
  v_unit_total:=v_product.unit_price+v_option_total; v_subtotal:=v_subtotal+(v_unit_total*v_quantity);
  insert into order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,preparation_note,tax_rate) values(p_tenant_id,v_order_id,v_product.id,v_product.name,v_unit_total,v_quantity,v_options_snapshot,v_unit_total*v_quantity,nullif(trim(coalesce(v_line->>'preparation_note','')),''),v_product.tax_rate) returning id into v_item_id;
  if v_card_id is not null then
   insert into loyalty_stamp_redemptions(tenant_id,card_id,customer_id,order_id,order_item_id,card_name,stamps_used) values(p_tenant_id,v_card.id,v_customer_id,v_order_id,v_item_id,v_card.name,v_card.stamps_required);
  end if;
 end loop;
 if p_order_type='delivery' then
  select * into v_delivery_settings from tenant_delivery_settings where tenant_id=p_tenant_id;
  if not found or not v_delivery_settings.is_enabled then raise exception 'Delivery is currently unavailable'; end if;
  v_postal_code:=public.normalize_postal_code(p_delivery_address->>'postal_code');
  select z.* into v_delivery_zone from tenant_delivery_zones z join tenant_delivery_zone_postal_codes zp on zp.zone_id=z.id and zp.tenant_id=z.tenant_id where z.tenant_id=p_tenant_id and z.is_active=true and public.normalize_postal_code(zp.postal_code)=v_postal_code limit 1;
  if not found then raise exception 'Delivery address is outside the delivery area'; end if;
  if v_subtotal<v_delivery_zone.minimum_order_cents then raise exception 'Minimum order value for delivery is not reached'; end if;
  v_delivery_fee:=v_delivery_zone.delivery_fee_cents;
 end if;
 if p_payment_method in ('stripe','paypal') and v_subtotal+v_delivery_fee<=0 then raise exception 'Online payment needs an order total above zero' using errcode='22023',hint='zero_total_online_payment'; end if;
 update orders set subtotal_cents=v_subtotal,delivery_fee_cents=v_delivery_fee,total_cents=v_subtotal+v_delivery_fee,updated_at=now() where id=v_order_id;
 return v_order_id;
end;$function$;

-- ---------------------------------------------------------------------------------------------
-- Public order RPC: unchanged from 202610191701 (abuse protection) except that the answer also carries the order
-- total and its VAT breakdown, so the shop's confirmation shows the server's numbers.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; v_total integer; v_wait integer; begin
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
  v_id := public.create_public_order_v1(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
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
  select public.customer_order_number(o), o.total_cents into v_number, v_total from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token,
    'totalCents',v_total,'vatBreakdown',public.order_vat_breakdown(v_id));
end $$;

-- Payment return page: unchanged from 202610171001 (order numbers) except deliveryFeeCents and vatBreakdown.
create or replace function public.get_public_order_confirmation_v1(p_order_id uuid,p_tenant_id uuid,p_token text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; v_currency text; v_items jsonb; v_retry boolean; begin
 if p_order_id is null or p_tenant_id is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
 if not exists(select 1 from public.checkout_capabilities c
   where c.order_id=p_order_id and c.tenant_id=p_tenant_id
     and c.token_hash=extensions.digest(p_token,'sha256') and c.created_at>now()-interval '24 hours') then
  return null;
 end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id;
 if not found then return null; end if;
 select currency into v_currency from public.tenants where id=o.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 -- The PayPal capture reservation was released without a capture: the guest may approve again.
 v_retry := o.payment_method='paypal' and o.payment_status='pending' and o.status<>'cancelled'
   and exists(select 1 from public.checkout_attempts a where a.order_id=o.id and a.tenant_id=o.tenant_id
     and a.provider='paypal' and a.status='ready' and a.capture_started_at is null and a.capture_released_at is not null);
 return jsonb_build_object('orderNumber',public.customer_order_number(o),
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'vatBreakdown',public.order_vat_breakdown(o.id),
  'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items,
  'paymentRetryPossible',v_retry,'paymentOpen',public.customer_payment_open(o));
end $$;

-- E-mail payload: unchanged from 202610171001 (order numbers) except deliveryFeeCents and vatBreakdown.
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
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'vatBreakdown',public.order_vat_breakdown(o.id),
   'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;

-- ---------------------------------------------------------------------------------------------
-- E-mail texts: {{order_vat}} lists the VAT contained per rate. The platform's confirmation texts show it under the
-- total; a confirmation text of a tenant without it gets it appended by the e-mail function.
-- ---------------------------------------------------------------------------------------------
create or replace function public.notification_placeholders_valid(p_text text) returns boolean
language sql immutable set search_path=public,pg_temp as $$
 select not exists(select 1 from regexp_matches(coalesce(p_text,''),'\{\{\s*([^}]*?)\s*\}\}','g') m
  where m[1] not in ('customer_name','brand_name','order_number','order_name','order_total','order_items',
   'order_vat','ready_time','restaurant_phone','restaurant_address')) $$;
revoke all on function public.notification_placeholders_valid(text) from public,anon,authenticated;

update public.notification_template_defaults
   set body = replace(body, E'Gesamt: {{order_total}}\n', E'Gesamt: {{order_total}}\n{{order_vat}}\n')
 where template_key in ('order_placed','order_paid') and body like E'%Gesamt: {{order_total}}\n%' and body not like '%{{order_vat}}%';
