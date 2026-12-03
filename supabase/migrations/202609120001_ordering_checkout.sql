-- Ordering checkout foundation: customer accounts, order type and secure public order creation.
-- Prices and option surcharges are recalculated in Postgres. The storefront never supplies trusted totals.

alter table public.customers
  add column if not exists auth_user_id uuid references auth.users(id) on delete set null,
  add column if not exists referral_code text,
  add column if not exists referred_by_customer_id uuid references public.customers(id) on delete set null;

create unique index if not exists customers_tenant_auth_user_unique
  on public.customers(tenant_id, auth_user_id)
  where auth_user_id is not null;

create unique index if not exists customers_tenant_referral_code_unique
  on public.customers(tenant_id, referral_code)
  where referral_code is not null;

alter table public.orders
  add column if not exists order_type text not null default 'pickup'
    check (order_type in ('pickup', 'delivery'));

create or replace function public.create_public_order_v1(
  p_tenant_id uuid,
  p_customer jsonb,
  p_order_type text,
  p_payment_method public.payment_method,
  p_notes text,
  p_delivery_address jsonb,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_customer_id uuid;
  v_customer_name text := nullif(trim(coalesce(p_customer->>'name', '')), '');
  v_customer_email text := nullif(trim(coalesce(p_customer->>'email', '')), '');
  v_customer_phone text := nullif(trim(coalesce(p_customer->>'phone', '')), '');
  v_subtotal integer := 0;
  v_line jsonb;
  v_product record;
  v_quantity integer;
  v_option_ids uuid[];
  v_option_count integer;
  v_option_total integer;
  v_options_snapshot jsonb;
  v_unit_total integer;
  v_auth_user uuid := auth.uid();
begin
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active = true) then
    raise exception 'Restaurant is not available';
  end if;

  if v_customer_name is null or v_customer_email is null or v_customer_phone is null then
    raise exception 'Name, email and phone are required';
  end if;

  if p_order_type not in ('pickup', 'delivery') then
    raise exception 'Invalid order type';
  end if;

  if p_order_type = 'delivery' and (p_delivery_address is null or coalesce(p_delivery_address->>'address_line1', '') = '' or coalesce(p_delivery_address->>'postal_code', '') = '' or coalesce(p_delivery_address->>'city', '') = '') then
    raise exception 'Delivery address is required';
  end if;

  -- Cash on delivery is an account benefit. Pickup cash remains available to guests.
  if p_order_type = 'delivery' and p_payment_method = 'cash' and v_auth_user is null then
    raise exception 'Cash on delivery requires a customer account';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty';
  end if;

  if v_auth_user is not null then
    insert into public.customers (tenant_id, auth_user_id, name, email, phone, referral_code)
    values (
      p_tenant_id,
      v_auth_user,
      v_customer_name,
      v_customer_email,
      v_customer_phone,
      upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
    )
    on conflict (tenant_id, auth_user_id) where auth_user_id is not null
    do update set
      name = excluded.name,
      email = excluded.email,
      phone = excluded.phone,
      updated_at = now()
    returning id into v_customer_id;
  end if;

  insert into public.orders (
    tenant_id, customer_id, customer_name, customer_email, customer_phone,
    delivery_address, order_type, status, payment_method, payment_status,
    subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes
  ) values (
    p_tenant_id, v_customer_id, v_customer_name, v_customer_email, v_customer_phone,
    case when p_order_type = 'delivery' then p_delivery_address else null end,
    p_order_type, 'new', p_payment_method, 'pending', 0, 0, 0, 0,
    nullif(trim(coalesce(p_notes, '')), '')
  ) returning id into v_order_id;

  for v_line in select value from jsonb_array_elements(p_items)
  loop
    v_quantity := greatest(1, least(99, coalesce((v_line->>'quantity')::integer, 1)));

    select p.id, p.name, coalesce(p.selling_price_gross_cents, p.price_cents) as unit_price
      into v_product
    from public.products p
    where p.id = (v_line->>'product_id')::uuid
      and p.tenant_id = p_tenant_id
      and p.is_available = true;

    if not found then
      raise exception 'A product is no longer available';
    end if;

    select coalesce(array_agg(value::uuid), array[]::uuid[])
      into v_option_ids
    from jsonb_array_elements_text(coalesce(v_line->'option_ids', '[]'::jsonb));

    select count(*), coalesce(sum(i.price_delta_cents), 0),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id,
             'name', i.name,
             'group_id', i.group_id,
             'price_delta_cents', i.price_delta_cents
           ) order by g.sort_order, i.sort_order, i.name), '[]'::jsonb)
      into v_option_count, v_option_total, v_options_snapshot
    from public.product_option_group_items i
    join public.product_option_groups g on g.id = i.group_id and g.tenant_id = p_tenant_id and g.is_active = true
    join public.product_option_group_products gp on gp.group_id = g.id and gp.tenant_id = p_tenant_id and gp.product_id = v_product.id
    where i.tenant_id = p_tenant_id
      and i.is_active = true
      and i.id = any(v_option_ids);

    if v_option_count <> coalesce(array_length(v_option_ids, 1), 0) then
      raise exception 'Invalid product option';
    end if;

    -- Validate min/max per linked option group against the submitted selection.
    if exists (
      select 1
      from public.product_option_group_products gp
      join public.product_option_groups g on g.id = gp.group_id
      where gp.tenant_id = p_tenant_id
        and gp.product_id = v_product.id
        and g.is_active = true
        and (
          (select count(*) from public.product_option_group_items i where i.group_id = g.id and i.id = any(v_option_ids)) < case when g.is_required then greatest(1, g.min_selections) else g.min_selections end
          or
          (g.max_selections is not null and (select count(*) from public.product_option_group_items i where i.group_id = g.id and i.id = any(v_option_ids)) > g.max_selections)
        )
    ) then
      raise exception 'Product option requirements are not satisfied';
    end if;

    v_unit_total := v_product.unit_price + v_option_total;
    v_subtotal := v_subtotal + (v_unit_total * v_quantity);

    insert into public.order_items (
      tenant_id, order_id, product_id, product_name, unit_price_cents,
      quantity, options, line_total_cents
    ) values (
      p_tenant_id, v_order_id, v_product.id, v_product.name, v_unit_total,
      v_quantity, v_options_snapshot, v_unit_total * v_quantity
    );
  end loop;

  update public.orders
  set subtotal_cents = v_subtotal,
      total_cents = v_subtotal,
      updated_at = now()
  where id = v_order_id;

  return v_order_id;
exception
  when others then
    raise;
end;
$$;

grant execute on function public.create_public_order_v1(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb) to anon, authenticated;
