-- Kundendisplay, live mitschauen (docs/KUNDENDISPLAY.md "Live mitschauen"). Setzt 202611281301 und 202611291431 voraus.
-- Owner 30.11.2026: "können wir es so machen, dass der user jeden step live mitschaut und nicht das produkt erst sieht
-- wenn wir es ins warenkorb legen?"
--
-- While a product or menu is open in the Theke's configurator, the Theke sends it with its state as "building": the
-- product's id, name, picture (a public Storage object: bucket + path), base price, every choice so far with its
-- surcharge, the item's price so far, its Pfand and the step being chosen (a menu priced as the sum of its products:
-- no base line, the products' own prices and the menu's discount as choices). The display shows it on top of the cart as "Wird
-- zusammengestellt". customer_display_clean_state used to drop every field it did not know, so the block needs this
-- migration: the cleaning now keeps it, bounded like the rest (texts cut, whole cents, at most 40 choices, a picture
-- only from product-images or menu-banners in the business's own folder). Still never customer data: the block holds
-- catalogue data only (the sheet's kitchen note is not sent and has no field here). Same RPC, same rights; no new
-- table, no new grant.

-- The building block, cleaned; null when absent or without a name.
create function public.customer_display_clean_building(p jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_name text; v_step text; v_image jsonb; v_choices jsonb; v_out jsonb; begin
  if jsonb_typeof(p) is distinct from 'object' then return null; end if;
  v_name := public.customer_display_text(p -> 'name', 80);
  if v_name = '' then return null; end if;
  if p -> 'image' ->> 'bucket' in ('product-images', 'menu-banners') and jsonb_typeof(p -> 'image' -> 'path') = 'string'
     and (p -> 'image' ->> 'path') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,120}$' then
    v_image := jsonb_build_object('bucket', p -> 'image' ->> 'bucket', 'path', p -> 'image' ->> 'path');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'group', public.customer_display_text(c -> 'group', 60),
      'text', public.customer_display_text(c -> 'text', 120),
      'cents', public.customer_display_cents(c -> 'cents'))
      || case when c -> 'sub' = 'true'::jsonb then jsonb_build_object('sub', true) else '{}'::jsonb end
      order by n), '[]'::jsonb)
    into v_choices
    from jsonb_array_elements(case when jsonb_typeof(p -> 'choices') = 'array' then p -> 'choices' else '[]'::jsonb end)
         with ordinality as cc(c, n)
   where n <= 40 and jsonb_typeof(c) = 'object' and public.customer_display_text(c -> 'text', 120) <> '';
  v_step := public.customer_display_text(p -> 'step', 60);
  v_out := jsonb_build_object(
    'kind', case when p ->> 'kind' = 'menu' then 'menu' else 'product' end,
    'name', v_name,
    'baseCents', public.customer_display_cents(p -> 'baseCents'),
    'priceCents', public.customer_display_cents(p -> 'priceCents'),
    'choices', v_choices);
  if jsonb_typeof(p -> 'productId') = 'string'
     and (p ->> 'productId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_out := v_out || jsonb_build_object('productId', lower(p ->> 'productId'));
  end if;
  if v_image is not null then v_out := v_out || jsonb_build_object('image', v_image); end if;
  if v_step <> '' then v_out := v_out || jsonb_build_object('step', v_step); end if;
  -- The Pfand of one unit (only when positive) and, for a menu priced as the sum of its products, noBase (no base line;
  -- its choices carry the products' prices and a negative discount line, which customer_display_cents keeps).
  if public.customer_display_cents(p -> 'depositCents') > 0 then
    v_out := v_out || jsonb_build_object('depositCents', public.customer_display_cents(p -> 'depositCents'));
  end if;
  if p -> 'noBase' = 'true'::jsonb then v_out := v_out || jsonb_build_object('noBase', true); end if;
  return v_out;
end $$;
revoke all on function public.customer_display_clean_building(jsonb) from public, anon, authenticated;
grant execute on function public.customer_display_clean_building(jsonb) to service_role;

-- As 202611281301, plus the building block for cart, card and cash (not idle, not "Danke").
create or replace function public.customer_display_clean_state(p jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_phase text; v_items jsonb; v_number integer; v_building jsonb; begin
  v_phase := case when jsonb_typeof(p) = 'object' then p ->> 'phase' end;
  if v_phase is null or v_phase not in ('idle', 'cart', 'card', 'cash', 'thanks') then v_phase := 'idle'; end if;
  if v_phase = 'idle' then return jsonb_build_object('phase', 'idle'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', public.customer_display_text(e -> 'name', 80),
      'details', (select coalesce(jsonb_agg(public.customer_display_text(d, 120) order by dn), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(e -> 'details') = 'array' then e -> 'details' else '[]'::jsonb end)
                         with ordinality as dd(d, dn)
                   where dn <= 12 and jsonb_typeof(d) = 'string'),
      'quantity', least(greatest(public.customer_display_cents(e -> 'quantity'), 1), 99),
      'unitCents', public.customer_display_cents(e -> 'unitCents'),
      'lineCents', public.customer_display_cents(e -> 'lineCents')) order by n), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(case when jsonb_typeof(p -> 'items') = 'array' then p -> 'items' else '[]'::jsonb end)
         with ordinality as ee(e, n)
   where n <= 60 and jsonb_typeof(e) = 'object';
  v_number := public.customer_display_cents(p -> 'orderNumber');
  if v_phase in ('cart', 'card', 'cash') then v_building := public.customer_display_clean_building(p -> 'building'); end if;
  return jsonb_build_object('phase', v_phase, 'items', v_items,
    'totalCents', public.customer_display_cents(p -> 'totalCents'),
    'depositCents', public.customer_display_cents(p -> 'depositCents'))
    || case when v_phase = 'thanks' and v_number > 0 then jsonb_build_object('orderNumber', v_number) else '{}'::jsonb end
    || case when v_building is not null then jsonb_build_object('building', v_building) else '{}'::jsonb end;
end $$;

-- As 202611291431, plus: a building picture outside the business's own Storage folder is dropped.
create or replace function public.publish_customer_display_v1(p_tenant_id uuid, p_counter_key text, p_state jsonb, p_source text default 'admin_ui') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_state jsonb; v_order_id uuid; v_kept_order uuid; v_url text; begin
  perform public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_counter_key is null or p_counter_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid counter key' using errcode = '22023'; end if;
  if octet_length(coalesce(p_state, 'null'::jsonb)::text) > 65536 then raise exception 'state too large' using errcode = '22023'; end if;
  -- Cleaned first: whatever the client sends (an orderId, a receiptUrl, customer data) is dropped here.
  v_state := public.customer_display_clean_state(p_state);
  if v_state #>> '{building,image,path}' is not null and split_part(v_state #>> '{building,image,path}', '/', 1) <> p_tenant_id::text then
    v_state := v_state #- '{building,image}';
  end if;
  if v_state ->> 'phase' = 'thanks' and v_state ? 'orderNumber' and jsonb_typeof(p_state -> 'orderId') = 'string'
     and (p_state ->> 'orderId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_order_id := (p_state ->> 'orderId')::uuid;
    -- The same "Danke" again (heartbeat, a re-render): the same link, not a new one.
    select s.receipt_order_id, s.state ->> 'receiptUrl' into v_kept_order, v_url from public.customer_display_states s
     where s.tenant_id = p_tenant_id and s.counter_key = p_counter_key;
    if v_kept_order is distinct from v_order_id then v_url := null; end if;
    if v_url is null then v_url := public.customer_display_receipt_url(p_tenant_id, v_order_id, (v_state ->> 'orderNumber')::bigint); end if;
    if v_url is null then v_order_id := null; else v_state := v_state || jsonb_build_object('receiptUrl', v_url); end if;
  end if;
  insert into public.customer_display_states(tenant_id, counter_key, state, receipt_order_id, updated_at)
  values (p_tenant_id, p_counter_key, v_state, v_order_id, now())
  on conflict (tenant_id, counter_key) do update
    set state = excluded.state, receipt_order_id = excluded.receipt_order_id, updated_at = excluded.updated_at;
  return (select count(*) from public.customer_displays where tenant_id = p_tenant_id and counter_key = p_counter_key and revoked_at is null);
end $$;
revoke all on function public.publish_customer_display_v1(uuid, text, jsonb, text) from public, anon;
grant execute on function public.publish_customer_display_v1(uuid, text, jsonb, text) to authenticated;

comment on function public.customer_display_clean_state(jsonb) is
  'Keeps only phase, items (name, details, quantity, unit/line cents), totals, the order number on thanks and the product being configured (building: catalogue data only): never customer data.';
comment on function public.customer_display_clean_building(jsonb) is
  'Kundendisplay live mitschauen: the product or menu open at the Theke (name, picture of a public bucket, prices, choices, step), bounded; null without a name.';
