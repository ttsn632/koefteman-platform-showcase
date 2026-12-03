-- Menus in the shop (docs/MENUES.md, PR A4): what the menu cards, the "Zum Menü machen" box and the menu dialog read.
-- * menu_offer(menu, lead): the price a menu card shows, pure: the cheapest choice of the menu (the fewest units each
--   slot needs, per slot the options with the lowest surcharge, then the lowest single price), its price (menu price
--   plus surcharges), the sum of the single prices of the chosen products and the difference ("Du sparst"). With a
--   lead option the first slot starts with it (the "Zum Menü machen" box of that product). Options of the chosen
--   products are left out: they cost the same in the menu and on their own.
-- * get_storefront_menus_v1(tenant): every menu of an active tenant that is in the shop and not sold out, with its
--   config (product_menu_config, the input of menu_selection, so the dialog checks and prices like the order RPC), its
--   offer and one offer per option of its first slot. The order RPC still prices every menu line itself.
-- * get_public_order_confirmation_v1: the items carry their options, so the payment return page lists a menu's
--   components under it like the checkout confirmation.

-- ---------------------------------------------------------------------------------------------
-- The offer of a menu, pure. p_menu: as product_menu_config; p_lead_item_id: an option of the menu's first slot, or
-- null. Per slot in config order it takes the units the slot needs at least (a required slot one, and with a lead the
-- first slot at least one): the lead first, then the slot's options ordered by surcharge, the product's single price
-- and config order, each as often as it may be chosen. Returns null when that choice does not pass option_selection
-- (a slot without enough options, a lead that is not an option of the first slot), else {"priceCents", "singleCents",
-- "savingsCents", "optionIds"}.
-- ---------------------------------------------------------------------------------------------
create function public.menu_offer(p_menu jsonb, p_lead_item_id text default null) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_group record; v_item record; v_ids jsonb := '[]'::jsonb; v_need integer; v_take integer; v_selection jsonb;
  v_single integer := 0; v_price integer;
begin
  if p_menu is null or jsonb_typeof(p_menu -> 'slots' -> 'groups') <> 'array' then return null; end if;
  if p_lead_item_id is not null and not exists (select 1 from jsonb_array_elements(p_menu -> 'slots' -> 'items') i
      where i ->> 'id' = p_lead_item_id and i ->> 'groupId' = p_menu -> 'slots' -> 'groups' -> 0 ->> 'id') then
    return null;
  end if;
  for v_group in select g, n from jsonb_array_elements(p_menu -> 'slots' -> 'groups') with ordinality x(g, n) order by n loop
    v_need := case when (v_group.g ->> 'isRequired')::boolean then greatest(1, (v_group.g ->> 'minSelections')::integer)
      else (v_group.g ->> 'minSelections')::integer end;
    if v_group.n = 1 and p_lead_item_id is not null then
      v_ids := v_ids || to_jsonb(p_lead_item_id);
      v_need := greatest(v_need, 1) - 1;
    end if;
    for v_item in
      select i ->> 'id' id, (i ->> 'maxQuantity')::integer max_quantity
      from jsonb_array_elements(p_menu -> 'slots' -> 'items') with ordinality y(i, m)
      where i ->> 'groupId' = v_group.g ->> 'id' and p_menu -> 'products' ? (i ->> 'linkedProductId')
      order by (i ->> 'chargeCents')::integer, (p_menu -> 'products' -> (i ->> 'linkedProductId') ->> 'priceCents')::integer, m
    loop
      exit when v_need <= 0;
      v_take := least(v_need, v_item.max_quantity - (select count(*) from jsonb_array_elements_text(v_ids) e where e = v_item.id)::integer);
      if v_take > 0 then
        v_ids := v_ids || (select jsonb_agg(to_jsonb(v_item.id)) from generate_series(1, v_take));
        v_need := v_need - v_take;
      end if;
    end loop;
  end loop;
  v_selection := public.option_selection(p_menu -> 'slots', v_ids);
  if not (v_selection ->> 'ok')::boolean then return null; end if;
  select coalesce(sum((p_menu -> 'products' -> (i ->> 'linkedProductId') ->> 'priceCents')::integer), 0)::integer into v_single
  from jsonb_array_elements_text(v_ids) e
  join lateral (select i from jsonb_array_elements(p_menu -> 'slots' -> 'items') i where i ->> 'id' = e limit 1) s on true;
  v_price := coalesce((p_menu ->> 'priceCents')::integer, 0) + (v_selection ->> 'chargeCents')::integer;
  return jsonb_build_object('priceCents', v_price, 'singleCents', v_single, 'savingsCents', v_single - v_price, 'optionIds', v_ids);
end $$;
revoke all on function public.menu_offer(jsonb, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's menus: [{"productId", "config": product_menu_config, "offer": menu_offer, "leads": [{"itemId",
-- "productId", "offer"}] per option of the first slot}], in the shop's product order. Only menus of an active tenant
-- that are in the shop and not sold out; the configs offer only products that are not sold out (product_option_config).
-- ---------------------------------------------------------------------------------------------
create function public.get_storefront_menus_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('productId', m.id, 'config', m.config, 'offer', public.menu_offer(m.config),
      'leads', coalesce((select jsonb_agg(jsonb_build_object('itemId', i ->> 'id', 'productId', i ->> 'linkedProductId',
          'offer', public.menu_offer(m.config, i ->> 'id')) order by n)
        from jsonb_array_elements(m.config -> 'slots' -> 'items') with ordinality x(i, n)
        where i ->> 'groupId' = m.config -> 'slots' -> 'groups' -> 0 ->> 'id'), '[]'::jsonb))
    order by m.sort_order, m.name, m.id), '[]'::jsonb)
  from (
    select p.id, p.sort_order, p.name, public.product_menu_config(b.tenant_id, b.product_id) config
    from public.product_bundles b
    join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id and p.is_available and not p.is_sold_out
    join public.tenants t on t.id = b.tenant_id and t.is_active
    where b.tenant_id = p_tenant_id) m
  where m.config is not null
$$;
revoke all on function public.get_storefront_menus_v1(uuid) from public, anon;
grant execute on function public.get_storefront_menus_v1(uuid) to anon, authenticated;

-- Payment return page: unchanged from 202610201501 (VAT display) except that each item carries its options.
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
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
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
