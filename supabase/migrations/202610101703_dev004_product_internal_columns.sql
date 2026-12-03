-- DEV-004 F-06: purchase price, stock levels, SKU and EAN are internal restaurant data.
-- products_public_storefront filters rows, not columns, so anon and every other tenant's staff could read
-- them. API roles now read only the columns below from products; tenant members read the internal ones
-- through product_internal_fields_v1 and keep writing them on products (UPDATE/INSERT are unchanged).
-- A column added to products later is not readable through the API until it is added here.
revoke select on public.products from anon, authenticated;
grant select (id,tenant_id,category_id,name,slug,description,price_cents,selling_price_net_cents,
 selling_price_gross_cents,tax_rate,unit,image_url,image_alt,is_available,sort_order,stock_management,
 allow_negative_stock,quick_edit,created_at,updated_at) on public.products to anon, authenticated;

create function public.product_internal_fields_v1(p_tenant_id uuid)
returns table(product_id uuid,purchase_price_net_cents integer,stock_quantity numeric,minimum_stock numeric,sku text,ean text)
language sql stable security definer set search_path=public,pg_temp as $$
 select p.id,p.purchase_price_net_cents,p.stock_quantity,p.minimum_stock,p.sku,p.ean
 from public.products p
 where p.tenant_id=p_tenant_id and public.is_tenant_member(p_tenant_id)
 order by p.id
$$;
revoke all on function public.product_internal_fields_v1(uuid) from public,anon,authenticated;
grant execute on function public.product_internal_fields_v1(uuid) to authenticated;
comment on function public.product_internal_fields_v1(uuid) is
 'Internal product fields (purchase price, stock, SKU, EAN) for members of the tenant only.';
