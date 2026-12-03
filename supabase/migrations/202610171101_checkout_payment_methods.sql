-- Checkout payment methods: the shop offers Stripe or PayPal only when the tenant has that provider
-- connected, and the order RPC refuses an online payment method the tenant cannot take. Before this, an
-- order with an unconnected provider was created and only the later checkout claim failed, so the customer
-- saw an error and an unpaid order was left behind.

-- A provider is usable when it is connected with a bound payee account, the same rule the checkout claim
-- (claim_checkout_attempt_v1) applies. Cash has no tenant switch yet; its delivery rule stays in
-- create_public_order_v1. Internal helper, not callable through the API.
create function public.tenant_accepts_payment_method(p_tenant_id uuid, p_method public.payment_method) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
select exists(select 1 from public.tenants t where t.id = p_tenant_id and t.is_active)
  and (p_method = 'cash' or exists(
    select 1 from public.tenant_integrations i
    where i.tenant_id = p_tenant_id and i.provider = p_method::text and i.status = 'connected' and i.external_account_id is not null));
$$;
revoke all on function public.tenant_accepts_payment_method(uuid,public.payment_method) from public, anon, authenticated;

-- Public storefront view: one boolean per payment method, null for an unknown or suspended tenant.
-- Exposes no account id, status detail or configuration.
create function public.get_checkout_payment_methods_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'cash', public.tenant_accepts_payment_method(t.id, 'cash'),
  'stripe', public.tenant_accepts_payment_method(t.id, 'stripe'),
  'paypal', public.tenant_accepts_payment_method(t.id, 'paypal'))
from public.tenants t
where t.id = p_tenant_id and t.is_active;
$$;
revoke all on function public.get_checkout_payment_methods_v1(uuid) from public;
grant execute on function public.get_checkout_payment_methods_v1(uuid) to anon, authenticated;

-- Same body as 202610171001 (order numbers) plus the payment method check before the order is created.
create or replace function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; begin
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
  select public.customer_order_number(o) into v_number from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token);
end $$;
