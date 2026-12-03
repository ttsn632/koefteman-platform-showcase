-- Multiple delivery zones with per-zone postal codes, delivery fee and minimum order value.
create table if not exists public.tenant_delivery_zones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0),
  minimum_order_cents integer not null default 0 check (minimum_order_cents >= 0),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, tenant_id)
);
create table if not exists public.tenant_delivery_zone_postal_codes (
  zone_id uuid not null,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  postal_code text not null check (length(trim(postal_code)) > 0),
  primary key (tenant_id, postal_code),
  foreign key (zone_id, tenant_id) references public.tenant_delivery_zones(id, tenant_id) on delete cascade
);
create index if not exists tenant_delivery_zones_tenant_sort_idx on public.tenant_delivery_zones(tenant_id, sort_order, created_at);
alter table public.tenant_delivery_zones enable row level security;
alter table public.tenant_delivery_zone_postal_codes enable row level security;
create policy "Public read active delivery zones" on public.tenant_delivery_zones for select using ((is_active and exists(select 1 from public.tenants t where t.id=tenant_id and t.is_active=true)) or public.is_tenant_member(tenant_id));
create policy "Tenant manage delivery zones" on public.tenant_delivery_zones for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
create policy "Public read active delivery zone postal codes" on public.tenant_delivery_zone_postal_codes for select using ((exists(select 1 from public.tenant_delivery_zones z join public.tenants t on t.id=z.tenant_id and t.is_active=true where z.id=zone_id and z.tenant_id=tenant_id and z.is_active=true)) or public.is_tenant_member(tenant_id));
create policy "Tenant manage delivery zone postal codes" on public.tenant_delivery_zone_postal_codes for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
grant select on public.tenant_delivery_zones, public.tenant_delivery_zone_postal_codes to anon;
grant select, insert, update, delete on public.tenant_delivery_zones, public.tenant_delivery_zone_postal_codes to authenticated;
do $migrate$
declare s record; z_id uuid;
begin
  for s in select * from public.tenant_delivery_settings where cardinality(postal_codes)>0 loop
    if not exists(select 1 from public.tenant_delivery_zones where tenant_id=s.tenant_id) then
      insert into public.tenant_delivery_zones(tenant_id,name,delivery_fee_cents,minimum_order_cents,sort_order,is_active)
      values(s.tenant_id,'Liefergebiet 1',s.delivery_fee_cents,s.minimum_order_cents,0,true) returning id into z_id;
      insert into public.tenant_delivery_zone_postal_codes(zone_id,tenant_id,postal_code)
      select z_id,s.tenant_id,trim(code) from unnest(s.postal_codes) code where trim(code)<>'' on conflict (tenant_id,postal_code) do nothing;
    end if;
  end loop;
end
$migrate$;

CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_option_count integer; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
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
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true; if not found then raise exception 'A product is no longer available'; end if;
  select coalesce(array_agg(value::uuid),array[]::uuid[]) into v_option_ids from jsonb_array_elements_text(coalesce(v_line->'option_ids','[]'::jsonb));
  select count(*),coalesce(sum(i.price_delta_cents),0),coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'group_id',i.group_id,'price_delta_cents',i.price_delta_cents) order by g.sort_order,i.sort_order,i.name),'[]'::jsonb) into v_option_count,v_option_total,v_options_snapshot from product_option_group_items i join product_option_groups g on g.id=i.group_id and g.tenant_id=p_tenant_id and g.is_active=true join product_option_group_products gp on gp.group_id=g.id and gp.tenant_id=p_tenant_id and gp.product_id=v_product.id where i.tenant_id=p_tenant_id and i.is_active=true and i.id=any(v_option_ids);
  if v_option_count<>coalesce(array_length(v_option_ids,1),0) then raise exception 'Invalid product option'; end if;
  if exists(select 1 from product_option_group_products gp join product_option_groups g on g.id=gp.group_id where gp.tenant_id=p_tenant_id and gp.product_id=v_product.id and g.is_active=true and ((select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))<case when g.is_required then greatest(1,g.min_selections) else g.min_selections end or (g.max_selections is not null and (select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))>g.max_selections))) then raise exception 'Product option requirements are not satisfied'; end if;
  v_unit_total:=v_product.unit_price+v_option_total; v_subtotal:=v_subtotal+(v_unit_total*v_quantity);
  insert into order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,preparation_note) values(p_tenant_id,v_order_id,v_product.id,v_product.name,v_unit_total,v_quantity,v_options_snapshot,v_unit_total*v_quantity,nullif(trim(coalesce(v_line->>'preparation_note','')),''));
 end loop;
 if p_order_type='delivery' then
  select * into v_delivery_settings from tenant_delivery_settings where tenant_id=p_tenant_id;
  if not found or not v_delivery_settings.is_enabled then raise exception 'Delivery is currently unavailable'; end if;
  v_postal_code:=trim(p_delivery_address->>'postal_code');
  select z.* into v_delivery_zone from tenant_delivery_zones z join tenant_delivery_zone_postal_codes zp on zp.zone_id=z.id and zp.tenant_id=z.tenant_id where z.tenant_id=p_tenant_id and z.is_active=true and zp.postal_code=v_postal_code limit 1;
  if not found then raise exception 'Delivery address is outside the delivery area'; end if;
  if v_subtotal<v_delivery_zone.minimum_order_cents then raise exception 'Minimum order value for delivery is not reached'; end if;
  v_delivery_fee:=v_delivery_zone.delivery_fee_cents;
 end if;
 update orders set subtotal_cents=v_subtotal,delivery_fee_cents=v_delivery_fee,total_cents=v_subtotal+v_delivery_fee,updated_at=now() where id=v_order_id;
 return v_order_id;
end;$function$;

grant execute on function public.create_public_order_v1(uuid, jsonb, text, public.payment_method, text, jsonb, jsonb) to anon, authenticated;
