-- Receipts with discounts (docs/BELEGE_KASSE.md "Belegzeilen"): the receipt job context gives each order line its share
-- of the order's discounts (order_items.discount_cents: promotions, coupons, customer credit), so the receipt core can
-- take it off the receipt lines per rate exactly as order_vat_breakdown does. Unchanged otherwise (202610251101).

create or replace function public.order_receipt_job_context_v1(p_tenant_id uuid, p_provider text, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_sale public.order_receipts%rowtype; v_cancel public.order_receipts%rowtype; v_items jsonb; v_articles jsonb; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then return jsonb_build_object('order', null); end if;
  select * into v_sale from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'sale';
  select * into v_cancel from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'cancellation';
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'name', i.product_name, 'quantity', i.quantity,
      'unitPriceCents', i.unit_price_cents, 'lineTotalCents', i.line_total_cents, 'discountCents', i.discount_cents, 'taxRate', i.tax_rate,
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
