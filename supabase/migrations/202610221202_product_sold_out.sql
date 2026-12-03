-- Sold out ("Ausverkauft", docs/OPTION_RULES.md): a per-product switch, separate from is_available.
-- * is_available keeps meaning "listed on its own in the shop"; off = sold only as an option of other products (e.g. a
--   sauce), still offered and priced there.
-- * is_sold_out = true blocks the product everywhere: the shop's menu, every option group it is an option of
--   (product_option_config leaves it out, so get_product_options_v1 does not offer it and the order RPC refuses it as
--   an unknown option), a loyalty reward, and the order RPC for the product itself. Later menus use the same rule.
-- * Staff may switch it, as is_available (guard_staff_catalog_update); kitchen does not write products.
-- * The column is readable through the API: the products column grant list of 202610101703 gains is_sold_out.

alter table public.products add column is_sold_out boolean not null default false;
comment on column public.products.is_sold_out is
  'Sold out: not orderable anywhere, neither on its own nor as an option of another product. Staff may switch it.';
comment on column public.products.is_available is
  'Listed on its own in the shop. Off = sold only as an option of other products (still orderable there).';

revoke select on public.products from anon, authenticated;
grant select (id,tenant_id,category_id,name,slug,description,price_cents,selling_price_net_cents,
 selling_price_gross_cents,tax_rate,unit,image_url,image_alt,is_available,is_sold_out,sort_order,stock_management,
 allow_negative_stock,quick_edit,created_at,updated_at) on public.products to anon, authenticated;

drop trigger products_staff_update_guard on public.products;
create trigger products_staff_update_guard before update on public.products
  for each row execute function public.guard_staff_catalog_update('is_available', 'is_sold_out', 'updated_at');

-- A product's option config (202610221201) without the options whose product is sold out.
create or replace function public.product_option_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with product as (select p.tax_rate from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id),
  groups as (
    select g.*, row_number() over (order by gp.sort_order, g.sort_order, g.name, g.id) pos
    from public.product_option_group_products gp
    join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.is_active
    where gp.tenant_id = p_tenant_id and gp.product_id = p_product_id),
  items as (
    select i.*, g.pos group_pos, g.charge_additional_from_product, lp.name product_name, lp.description product_description,
      nullif(btrim(coalesce(lp.image_url, '')), '') product_image, lp.tax_rate product_tax_rate,
      coalesce(lp.selling_price_gross_cents, lp.price_cents) product_price
    from public.product_option_group_items i
    join groups g on g.id = i.group_id
    left join public.products lp on lp.id = i.linked_product_id and lp.tenant_id = i.tenant_id
    where i.tenant_id = p_tenant_id and i.is_active and not coalesce(lp.is_sold_out, false))
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description,
        'minSelections', g.min_selections, 'maxSelections', g.max_selections, 'isRequired', g.is_required,
        'freeSelectionCount', g.free_selection_count, 'showImages', g.show_images, 'showDescriptions', g.show_descriptions)
      order by g.pos) from groups g), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'groupId', i.group_id,
        'name', coalesce(i.product_name, i.name), 'description', i.product_description, 'imageUrl', i.product_image,
        'linkedProductId', i.linked_product_id,
        'chargeCents', case when not i.charge_additional_from_product then 0
          else coalesce(i.price_override_cents, case when i.linked_product_id is null then i.price_delta_cents
            else coalesce(i.product_price, i.price_delta_cents) end) end,
        'taxRate', coalesce(i.product_tax_rate, (select tax_rate from product)),
        'maxQuantity', i.max_quantity, 'defaultSelected', i.default_selected)
      order by i.group_pos, i.sort_order, coalesce(i.product_name, i.name), i.id) from items i), '[]'::jsonb))
  where exists (select 1 from product)
$$;
revoke all on function public.product_option_config(uuid, uuid) from public, anon, authenticated;

-- The shop's product dialog: nothing for a sold-out product.
create or replace function public.get_product_options_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select public.product_option_config(p_tenant_id, p_product_id)
  where exists (select 1 from public.products p join public.tenants t on t.id = p.tenant_id and t.is_active
    where p.id = p_product_id and p.tenant_id = p_tenant_id and p.is_available and not p.is_sold_out)
$$;
revoke all on function public.get_product_options_v1(uuid, uuid) from public, anon;
grant execute on function public.get_product_options_v1(uuid, uuid) to anon, authenticated;

-- Loyalty status (202610211000): a sold-out reward product is not available.
create or replace function public.get_loyalty_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is not null then
    select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  return jsonb_build_object('signedIn', auth.uid() is not null, 'cards', coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'stampsRequired', c.stamps_required,
        'stamps', s.stamps,
        'rewardAvailable', s.stamps >= c.stamps_required and (rp.is_available and not rp.is_sold_out),
        'rewardProduct', jsonb_build_object('id', rp.id, 'name', rp.name, 'available', (rp.is_available and not rp.is_sold_out),
          'categoryName', rc.name, 'priceCents', coalesce(rp.selling_price_gross_cents, rp.price_cents)),
        'qualifyingProducts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name,
            'categoryName', pc.name, 'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents)) order by p.sort_order, p.name), '[]'::jsonb)
          from public.loyalty_stamp_card_products cp join public.products p on p.id = cp.product_id and p.tenant_id = cp.tenant_id
          left join public.categories pc on pc.id = p.category_id and pc.tenant_id = p.tenant_id
          where cp.card_id = c.id))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c
    join public.tenants t on t.id = c.tenant_id and t.is_active
    join public.products rp on rp.id = c.reward_product_id and rp.tenant_id = c.tenant_id
    left join public.categories rc on rc.id = rp.category_id and rc.tenant_id = rp.tenant_id
    cross join lateral (select case when v_customer is null then 0
      else greatest(public.loyalty_card_stamps(c, v_customer), 0) end as stamps) s
    where c.tenant_id = p_tenant_id and c.is_active), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_status_v1(uuid) from public;
grant execute on function public.get_loyalty_status_v1(uuid) to anon, authenticated;

-- Order RPC: unchanged from 202610221201 except that a sold-out product is no longer available. The grants revoked
-- by 202610100199 are kept by CREATE OR REPLACE.
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_priced jsonb; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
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
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price,p.tax_rate into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true and not p.is_sold_out; if not found then raise exception 'A product is no longer available'; end if;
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
  v_priced:=public.option_selection(public.product_option_config(p_tenant_id,v_product.id),to_jsonb(v_option_ids));
  if v_priced->>'error'='unknown_option' then raise exception 'Invalid product option' using hint='option_unknown'; end if;
  if not (v_priced->>'ok')::boolean then raise exception 'Product option requirements are not satisfied' using hint='option_'||(v_priced->>'error'); end if;
  v_option_total:=(v_priced->>'chargeCents')::integer;
  select coalesce(jsonb_agg(jsonb_build_object('id',x->'id','name',x->'name','group_id',x->'groupId','price_delta_cents',x->'chargeCents','tax_rate',x->'taxRate') order by n),'[]'::jsonb) into v_options_snapshot from jsonb_array_elements(v_priced->'options') with ordinality o(x,n);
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
