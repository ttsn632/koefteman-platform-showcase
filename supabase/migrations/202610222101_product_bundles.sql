-- Menus / combos, core (docs/MENUES.md): a menu ("Köfte Menü") is a normal product with slots ("Hauptgericht",
-- "Beilage", "Getränk", "Extras"). The slots are option groups of kind 'bundle_slot', so they reuse the one selection
-- engine (202610221201): required, min/max, "N inklusive", source category, surcharge per option, repeats, sold out.
-- Every slot option is a real product; the product chosen in a slot keeps its own option groups
-- (menu -> slot -> product -> option groups -> options).
-- * product_bundles: marks a product as a menu and holds its pricing mode (MVP: fixed menu price plus surcharges).
-- * product_option_groups.kind: 'options' (all groups so far) or 'bundle_slot'. A menu offers only its slots, any other
--   product only its option groups. In a slot an option costs its surcharge (price_override_cents, none = included)
--   and must be a product that is not itself a menu.
-- * menu_selection(menu, selection): the one check and price of a menu choice, pure. Cases:
--   supabase/tests/product_bundles/cases.json (the shop's copy of the rule comes with the shop menu dialog, A4).
-- * bundle_shares(price, parts): the share of the menu price per chosen product by the single selling price method
--   (BFH, captain decision A4; a pick's surcharge stays with it), whole cents by largest remainder. Stored per component as included_cents, so the VAT
--   per rate is right for a menu with a drink at 19 %.
-- * Order RPC: a menu line sends its slot choice as option_ids and the options of each chosen product as
--   component_options (one list per entry of option_ids). Stored as today in order_items.options: per component
--   product_id and included_cents, its options follow it with parent_id (decision E1, no snapshot layer).
-- * order_vat_breakdown: components count with their share at their own rate. Allergens: a menu needs no declaration
--   of its own, its components and options need theirs. Loyalty: components earn no stamps (decision A3), unchanged
--   because stamps count order_items.product_id.

alter table public.product_option_groups
  add column kind text not null default 'options'
    constraint product_option_groups_kind_check check (kind in ('options', 'bundle_slot'));
comment on column public.product_option_groups.kind is
  'options: offered with ordinary products. bundle_slot: a slot of a menu (product_bundles); its options are products, priced by their surcharge.';

create table public.product_bundles (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid primary key,
  pricing_mode text not null default 'fixed_plus_surcharges'
    constraint product_bundles_pricing_mode_check check (pricing_mode in ('fixed_plus_surcharges')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_bundles_tenant_product_key unique (tenant_id, product_id),
  constraint product_bundles_product_same_tenant_fk foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete cascade
);
comment on table public.product_bundles is
  'A product that is a menu / combo. Its slots are its option groups of kind bundle_slot (docs/MENUES.md).';
comment on column public.product_bundles.pricing_mode is
  'fixed_plus_surcharges: the product''s price is the menu price; slot surcharges and the chosen products'' options add to it.';
create trigger product_bundles_updated_at before update on public.product_bundles
  for each row execute function public.set_updated_at();

-- Catalog data: members read every menu, the shop reads the menus of an active tenant's listed products. Writes come
-- with the menu editor's audited RPC (A3); until then only migrations and the service role write.
alter table public.product_bundles enable row level security;
revoke all on public.product_bundles from public, anon, authenticated, service_role;
grant select on public.product_bundles to anon, authenticated;
grant select, insert, update, delete on public.product_bundles to service_role;
create policy product_bundles_member_select on public.product_bundles for select to authenticated
  using (public.is_tenant_member(tenant_id));
create policy product_bundles_public_storefront on public.product_bundles for select to anon, authenticated
  using (exists (select 1 from public.products p join public.tenants t on t.id = p.tenant_id and t.is_active
    where p.id = product_bundles.product_id and p.tenant_id = product_bundles.tenant_id and p.is_available));

-- ---------------------------------------------------------------------------------------------
-- A product's option config (202610221202) with the group kind: a menu gets its slots, every other product its option
-- groups. In a slot an option is a product that is not sold out and not a menu, and costs its surcharge
-- (price_override_cents, none = included in the menu price); its tax rate is the product's.
-- ---------------------------------------------------------------------------------------------
create or replace function public.product_option_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with product as (
    select p.tax_rate, case when exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)
      then 'bundle_slot' else 'options' end group_kind
    from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id),
  groups as (
    select g.*, row_number() over (order by gp.sort_order, g.sort_order, g.name, g.id) pos
    from public.product_option_group_products gp
    join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.is_active
    where gp.tenant_id = p_tenant_id and gp.product_id = p_product_id and g.kind = (select group_kind from product)),
  items as (
    select i.*, g.pos group_pos, g.kind group_kind, g.charge_additional_from_product, lp.name product_name, lp.description product_description,
      nullif(btrim(coalesce(lp.image_url, '')), '') product_image, lp.tax_rate product_tax_rate,
      coalesce(lp.selling_price_gross_cents, lp.price_cents) product_price
    from public.product_option_group_items i
    join groups g on g.id = i.group_id
    left join public.products lp on lp.id = i.linked_product_id and lp.tenant_id = i.tenant_id
    where i.tenant_id = p_tenant_id and i.is_active and not coalesce(lp.is_sold_out, false)
      and (g.kind = 'options' or (lp.id is not null
        and not exists (select 1 from public.product_bundles b where b.tenant_id = lp.tenant_id and b.product_id = lp.id))))
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description, 'kind', g.kind,
        'minSelections', g.min_selections, 'maxSelections', g.max_selections, 'isRequired', g.is_required,
        'freeSelectionCount', g.free_selection_count, 'showImages', g.show_images, 'showDescriptions', g.show_descriptions)
      order by g.pos) from groups g), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'groupId', i.group_id,
        'name', coalesce(i.product_name, i.name), 'description', i.product_description, 'imageUrl', i.product_image,
        'linkedProductId', i.linked_product_id,
        'chargeCents', case when not i.charge_additional_from_product then 0
          when i.group_kind = 'bundle_slot' then coalesce(i.price_override_cents, 0)
          else coalesce(i.price_override_cents, case when i.linked_product_id is null then i.price_delta_cents
            else coalesce(i.product_price, i.price_delta_cents) end) end,
        'taxRate', coalesce(i.product_tax_rate, (select tax_rate from product)),
        'maxQuantity', i.max_quantity, 'defaultSelected', i.default_selected)
      order by i.group_pos, i.sort_order, coalesce(i.product_name, i.name), i.id) from items i), '[]'::jsonb))
  where exists (select 1 from product)
$$;
revoke all on function public.product_option_config(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A menu's config (the input of menu_selection), null when the product is not a menu of the tenant:
-- {"pricingMode", "priceCents" (the menu price), "taxRate", "slots": the menu's option config, "products": {"<id>":
-- {"priceCents" (single selling price), "taxRate", "options": the product's option config}} for every product a slot
-- offers}.
-- ---------------------------------------------------------------------------------------------
create function public.product_menu_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with menu as (
    select b.pricing_mode, coalesce(p.selling_price_gross_cents, p.price_cents) price, p.tax_rate,
      public.product_option_config(p_tenant_id, p_product_id) slots
    from public.product_bundles b join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id)
  select jsonb_build_object('pricingMode', m.pricing_mode, 'priceCents', m.price, 'taxRate', m.tax_rate, 'slots', m.slots,
    'products', coalesce((select jsonb_object_agg(cp.id, jsonb_build_object('priceCents', coalesce(cp.selling_price_gross_cents, cp.price_cents),
        'taxRate', cp.tax_rate, 'options', public.product_option_config(p_tenant_id, cp.id)))
      from public.products cp
      where cp.tenant_id = p_tenant_id
        and cp.id in (select (i ->> 'linkedProductId')::uuid from jsonb_array_elements(m.slots -> 'items') i)), '{}'::jsonb))
  from menu m
$$;
revoke all on function public.product_menu_config(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The share of a menu price per part, pure. p_parts: [{"weightCents", "rate"}, ...] in order; returns the shares in
-- cents in the same order, summing to p_price_cents.
-- 1. Each part gets price * weight / sum of weights, rounded down to a cent.
-- 2. The cents left go one each to the parts with the largest remainder (ties: the higher rate, then the earlier part).
-- 3. Without any weight (only free products) the whole price goes to the first part with the highest rate.
-- ---------------------------------------------------------------------------------------------
create function public.bundle_shares(p_price_cents integer, p_parts jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with parts as (
    select n pos, greatest(coalesce((e ->> 'weightCents')::bigint, 0), 0) w, coalesce((e ->> 'rate')::numeric, 0) rate
    from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) with ordinality x(e, n)),
  totals as (select coalesce(sum(w), 0)::bigint total, (select pos from parts order by rate desc, pos limit 1) top from parts),
  shared as (
    select p.pos, p.rate,
      case when t.total > 0 then (p_price_cents::bigint * p.w) / t.total when p.pos = t.top then p_price_cents::bigint else 0 end base,
      case when t.total > 0 then (p_price_cents::bigint * p.w) % t.total else 0 end remainder
    from parts p cross join totals t),
  ranked as (
    select s.*, row_number() over (order by s.remainder desc, s.rate desc, s.pos) place, p_price_cents - sum(s.base) over () leftover
    from shared s)
  select coalesce(jsonb_agg(base + case when place <= leftover then 1 else 0 end order by pos), '[]'::jsonb) from ranked
$$;
revoke all on function public.bundle_shares(integer, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The check and price of a menu choice, pure. p_menu: as product_menu_config; p_selection: {"optionIds": the chosen
-- slot options in the order they were chosen, an id once per unit, "componentOptions": one list of option ids per
-- entry of optionIds (the options of the product chosen there), or null / absent when no product gets options}.
-- 1. The slots: option_selection(slots, optionIds); its error is the answer.
-- 2. componentOptions is null or a list of lists (or nulls) as long as optionIds, else {"ok": false, "error":
--    "component_mismatch"}.
-- 3. Per unit in the order option_selection returns them (slot order, then selection order): its product's options
--    by option_selection(product options, the unit's list); an error is the answer, with "componentIndex" (the unit's
--    position in optionIds, from 0).
-- 4. The menu price is shared over the units by bundle_shares (rate: the product's tax rate; weight: its single
--    selling price minus what the unit costs on top of the menu, at least 0, so a surcharge such as "Salat +1 €"
--    is not paid twice and an extra at its full price takes no share).
-- Returns {"ok": true, "chargeCents": slot surcharges plus the products' option charges, "options": per unit
-- {"id", "name", "groupId", "chargeCents", "taxRate", "productId", "includedCents"} followed by its options, each
-- {"id", "name", "groupId", "chargeCents", "taxRate", "parentId" (the unit's id)}}.
-- ---------------------------------------------------------------------------------------------
create function public.menu_selection(p_menu jsonb, p_selection jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_ids jsonb := p_selection -> 'optionIds'; v_lists jsonb := p_selection -> 'componentOptions'; v_slots jsonb;
  v_units jsonb := '[]'::jsonb; v_unit record; v_product jsonb; v_chosen jsonb; v_shares jsonb; v_options jsonb := '[]'::jsonb;
  v_charge integer; v_index integer := 0;
begin
  v_slots := public.option_selection(p_menu -> 'slots', v_ids);
  if not (v_slots ->> 'ok')::boolean then return v_slots; end if;
  if coalesce(jsonb_typeof(v_lists), 'null') = 'null' then
    v_lists := (select coalesce(jsonb_agg('[]'::jsonb), '[]'::jsonb) from jsonb_array_elements(v_ids));
  end if;
  if jsonb_typeof(v_lists) <> 'array' or jsonb_array_length(v_lists) <> jsonb_array_length(v_ids)
     or exists (select 1 from jsonb_array_elements(v_lists) l where jsonb_typeof(l) not in ('array', 'null')) then
    return jsonb_build_object('ok', false, 'error', 'component_mismatch');
  end if;
  v_charge := (v_slots ->> 'chargeCents')::integer;
  -- The n-th unit of an option in option_selection's answer is its n-th occurrence in optionIds.
  for v_unit in
    with chosen as (
      select s #>> '{}' id, (n - 1)::integer idx, row_number() over (partition by s #>> '{}' order by n) occurrence
      from jsonb_array_elements(v_ids) with ordinality x(s, n)),
    priced as (
      select o, n pos, row_number() over (partition by o ->> 'id' order by n) occurrence
      from jsonb_array_elements(v_slots -> 'options') with ordinality x(o, n))
    select p.o slot, c.idx,
      (select i ->> 'linkedProductId' from jsonb_array_elements(p_menu -> 'slots' -> 'items') i where i ->> 'id' = p.o ->> 'id' limit 1) product_id
    from priced p join chosen c on c.id = p.o ->> 'id' and c.occurrence = p.occurrence
    order by p.pos
  loop
    v_product := p_menu -> 'products' -> v_unit.product_id;
    if v_unit.product_id is null or v_product is null then
      return jsonb_build_object('ok', false, 'error', 'unknown_option', 'itemId', v_unit.slot -> 'id');
    end if;
    v_chosen := public.option_selection(coalesce(v_product -> 'options', '{}'::jsonb),
      case when jsonb_typeof(v_lists -> v_unit.idx) = 'array' then v_lists -> v_unit.idx else '[]'::jsonb end);
    if not (v_chosen ->> 'ok')::boolean then return v_chosen || jsonb_build_object('componentIndex', v_unit.idx); end if;
    v_charge := v_charge + (v_chosen ->> 'chargeCents')::integer;
    v_units := v_units || jsonb_build_array(jsonb_build_object('slot', v_unit.slot, 'productId', v_unit.product_id,
      'weightCents', greatest(coalesce((v_product ->> 'priceCents')::integer, 0) - (v_unit.slot ->> 'chargeCents')::integer, 0),
      'rate', v_product -> 'taxRate', 'options', v_chosen -> 'options'));
  end loop;
  v_shares := public.bundle_shares(coalesce((p_menu ->> 'priceCents')::integer, 0), v_units);
  for v_unit in select u, (n - 1)::integer idx from jsonb_array_elements(v_units) with ordinality x(u, n) order by n loop
    v_options := v_options || jsonb_build_array((v_unit.u -> 'slot') || jsonb_build_object('productId', v_unit.u -> 'productId',
      'includedCents', v_shares -> v_unit.idx))
      || coalesce((select jsonb_agg(o || jsonb_build_object('parentId', v_unit.u -> 'slot' -> 'id') order by n)
        from jsonb_array_elements(v_unit.u -> 'options') with ordinality y(o, n)), '[]'::jsonb);
  end loop;
  return jsonb_build_object('ok', true, 'chargeCents', v_charge, 'options', v_options);
end $$;
revoke all on function public.menu_selection(jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- VAT of a placed order (202610201501): a component's share of the menu price (included_cents) counts at the
-- component's rate like its surcharge, and the line's own part is what is left. Lines without included_cents count as
-- before.
-- ---------------------------------------------------------------------------------------------
create or replace function public.order_vat_breakdown(p_order_id uuid) returns jsonb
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
      * coalesce((select sum(coalesce((x ->> 'price_delta_cents')::integer, 0) + coalesce((x ->> 'included_cents')::integer, 0))
        from jsonb_array_elements(it.options) x), 0)) part
    from items it
    union all
    select jsonb_build_object('rate', coalesce((x ->> 'tax_rate')::numeric, it.tax_rate),
      'grossCents', it.quantity * (coalesce((x ->> 'price_delta_cents')::integer, 0) + coalesce((x ->> 'included_cents')::integer, 0)))
    from items it cross join lateral jsonb_array_elements(it.options) x) parts;
  v_result := public.vat_breakdown(v_parts, o.delivery_fee_cents);
  if v_result is null or (v_result ->> 'grossCents')::bigint <> o.total_cents then return null; end if;
  return v_result;
end $$;
revoke all on function public.order_vat_breakdown(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC: unchanged from 202610221202 (sold out) except menu lines. A menu line is checked and priced by
-- menu_selection on the menu's config (the menu price is 0 for a loyalty reward); its options snapshot carries per
-- component product_id and included_cents, the component's options follow it with parent_id. component_options on a
-- line that is not a menu is refused. The grants revoked by 202610100199 are kept by CREATE OR REPLACE.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_priced jsonb; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
 v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[]:='{}'; v_item_id uuid;
 v_menu jsonb; v_components jsonb;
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
  v_menu:=public.product_menu_config(p_tenant_id,v_product.id);
  v_components:=v_line->'component_options';
  if v_menu is null then
   if coalesce(jsonb_typeof(v_components),'null')<>'null' and v_components<>'[]'::jsonb then raise exception 'Invalid product option' using hint='option_component_mismatch'; end if;
   v_priced:=public.option_selection(public.product_option_config(p_tenant_id,v_product.id),to_jsonb(v_option_ids));
  else
   -- The ids of each component's options in their canonical form, like option_ids.
   if jsonb_typeof(v_components)='array' then
    begin
     select coalesce(jsonb_agg(case when jsonb_typeof(c)='array' then (select coalesce(jsonb_agg(to_jsonb((e #>> '{}')::uuid) order by m),'[]'::jsonb) from jsonb_array_elements(c) with ordinality y(e,m)) else c end order by n),'[]'::jsonb) into v_components from jsonb_array_elements(v_components) with ordinality x(c,n);
    exception when invalid_text_representation then raise exception 'Invalid product option' using hint='option_unknown';
    end;
   end if;
   v_priced:=public.menu_selection(jsonb_set(v_menu,'{priceCents}',to_jsonb(v_product.unit_price)),jsonb_build_object('optionIds',to_jsonb(v_option_ids),'componentOptions',v_components));
  end if;
  if v_priced->>'error'='unknown_option' then raise exception 'Invalid product option' using hint='option_unknown'; end if;
  if v_priced->>'error'='component_mismatch' then raise exception 'Invalid product option' using hint='option_component_mismatch'; end if;
  if not (v_priced->>'ok')::boolean then raise exception 'Product option requirements are not satisfied' using hint='option_'||(v_priced->>'error'); end if;
  v_option_total:=(v_priced->>'chargeCents')::integer;
  select coalesce(jsonb_agg(jsonb_build_object('id',x->'id','name',x->'name','group_id',x->'groupId','price_delta_cents',x->'chargeCents','tax_rate',x->'taxRate')||jsonb_strip_nulls(jsonb_build_object('product_id',x->'productId','included_cents',x->'includedCents','parent_id',x->'parentId')) order by n),'[]'::jsonb) into v_options_snapshot from jsonb_array_elements(v_priced->'options') with ordinality o(x,n);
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
-- Public order RPC: unchanged from 202610201501 (VAT display) except that a menu product needs no allergen
-- declaration of its own; its components and their options are checked as options (each is an option item whose
-- product carries the declaration).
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
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = oi.product_id)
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

-- E-mail payload: unchanged from 202610201501 (VAT display) except that each item carries its options, so the e-mail
-- lists a menu's components under it.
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
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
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
