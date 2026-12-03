-- Menu price modes (plan E3, docs/MENUES.md "Preis"): next to the fixed menu price ("fixed_plus_surcharges") a menu can
-- cost the sum of the chosen products' single prices minus a percentage ("sum_minus_percent") or minus a fixed amount
-- ("sum_minus_amount").
-- * product_bundles.pricing_percent / pricing_amount_cents: the value of the mode (percent off the sum, 0.01 to 100;
--   cents off the sum, 1 to 100000). The fixed mode has neither and keeps using the menu product's price.
-- * In both sum modes a slot product costs its single price inside the sum, so slot surcharges (price_override_cents)
--   do not apply: product_menu_config sends them as 0 and menu_selection ignores them. They stay stored, so switching
--   back to the fixed price restores them. Options of the chosen products cost what they cost, as before.
-- * menu_selection answers the menu price of the choice as "menuPriceCents": the fixed price, or the sum of the chosen
--   products' single prices minus round(sum * percent / 100) (half up) or minus the amount (never below 0). The price is
--   shared over the products by bundle_shares as before (weight: the single price). price_cart (202610241703) and
--   menu_offer price a menu line with it; the same rule is menuSelection in packages/orders/src/menus.ts.
-- * set_menu_pricing_v1(tenant, menu, pricing, source): owners and admins set the mode, audited as bundle.updated. In a
--   sum mode the menu product's own price is only the nominal price the admin and HelloCash show (the editor sends the
--   cheapest choice), never what an order costs.

alter table public.product_bundles drop constraint product_bundles_pricing_mode_check;
alter table public.product_bundles add constraint product_bundles_pricing_mode_check
  check (pricing_mode in ('fixed_plus_surcharges', 'sum_minus_percent', 'sum_minus_amount'));
alter table public.product_bundles add column pricing_percent numeric(5,2), add column pricing_amount_cents integer;
alter table public.product_bundles add constraint product_bundles_pricing_value_check check (
  (pricing_mode = 'fixed_plus_surcharges' and pricing_percent is null and pricing_amount_cents is null)
  or (pricing_mode = 'sum_minus_percent' and pricing_percent is not null and pricing_percent > 0 and pricing_percent <= 100 and pricing_amount_cents is null)
  or (pricing_mode = 'sum_minus_amount' and pricing_amount_cents is not null and pricing_amount_cents between 1 and 100000 and pricing_percent is null));
comment on column public.product_bundles.pricing_mode is
  'fixed_plus_surcharges: the product''s price is the menu price, slot surcharges and the chosen products'' options add to it. sum_minus_percent / sum_minus_amount: the chosen products'' single prices minus pricing_percent % / pricing_amount_cents (no slot surcharges), plus their options.';
comment on column public.product_bundles.pricing_percent is 'sum_minus_percent: percent off the sum of the chosen products'' single prices.';
comment on column public.product_bundles.pricing_amount_cents is 'sum_minus_amount: cents off the sum of the chosen products'' single prices (never below 0).';

-- ---------------------------------------------------------------------------------------------
-- A menu's config (202610240901) with "pricingPercent" and "pricingAmountCents"; in a sum mode the slots' options
-- cost 0 ("chargeCents"), as the products' single prices make the price. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.product_menu_config(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with menu as (
    select b.pricing_mode, b.pricing_percent, b.pricing_amount_cents, coalesce(p.selling_price_gross_cents, p.price_cents) price, p.tax_rate,
      public.product_option_config(p_tenant_id, p_product_id) slots
    from public.product_bundles b join public.products p on p.id = b.product_id and p.tenant_id = b.tenant_id
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id)
  select jsonb_build_object('pricingMode', m.pricing_mode, 'pricingPercent', m.pricing_percent, 'pricingAmountCents', m.pricing_amount_cents,
    'priceCents', m.price, 'taxRate', m.tax_rate,
    'slots', case when m.pricing_mode = 'fixed_plus_surcharges' or jsonb_typeof(m.slots -> 'items') <> 'array' then m.slots
      else jsonb_set(m.slots, '{items}', (select coalesce(jsonb_agg(i || '{"chargeCents": 0}'::jsonb order by n), '[]'::jsonb)
        from jsonb_array_elements(m.slots -> 'items') with ordinality x(i, n))) end,
    'products', coalesce((select jsonb_object_agg(cp.id, jsonb_build_object('priceCents', coalesce(cp.selling_price_gross_cents, cp.price_cents),
        'taxRate', cp.tax_rate, 'options', public.product_option_config(p_tenant_id, cp.id, true)))
      from public.products cp
      where cp.tenant_id = p_tenant_id
        and cp.id in (select (i ->> 'linkedProductId')::uuid from jsonb_array_elements(m.slots -> 'items') i)), '{}'::jsonb))
  from menu m
$$;
revoke all on function public.product_menu_config(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The check and price of a menu choice (202610222101), pure, with the price modes. Unchanged except:
-- * pricingMode sum_minus_percent / sum_minus_amount: the slots' options cost 0, and the menu price is the sum of the
--   chosen products' single prices ("priceCents" of p_menu.products) minus round(sum * pricingPercent / 100) or minus
--   pricingAmountCents, at least 0. Any other mode (fixed_plus_surcharges, or none): p_menu.priceCents.
-- * The answer carries "menuPriceCents", the price bundle_shares shares over the units.
-- ---------------------------------------------------------------------------------------------
create or replace function public.menu_selection(p_menu jsonb, p_selection jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_ids jsonb := p_selection -> 'optionIds'; v_lists jsonb := p_selection -> 'componentOptions'; v_slots jsonb;
  v_units jsonb := '[]'::jsonb; v_unit record; v_product jsonb; v_chosen jsonb; v_shares jsonb; v_options jsonb := '[]'::jsonb;
  v_charge integer; v_index integer := 0; v_mode text := coalesce(p_menu ->> 'pricingMode', 'fixed_plus_surcharges');
  v_menu jsonb := p_menu; v_sum integer := 0; v_price integer;
begin
  if v_mode in ('sum_minus_percent', 'sum_minus_amount') and jsonb_typeof(p_menu -> 'slots' -> 'items') = 'array' then
    v_menu := jsonb_set(p_menu, '{slots,items}', (select coalesce(jsonb_agg(i || '{"chargeCents": 0}'::jsonb order by n), '[]'::jsonb)
      from jsonb_array_elements(p_menu -> 'slots' -> 'items') with ordinality x(i, n)));
  end if;
  v_slots := public.option_selection(v_menu -> 'slots', v_ids);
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
      (select i ->> 'linkedProductId' from jsonb_array_elements(v_menu -> 'slots' -> 'items') i where i ->> 'id' = p.o ->> 'id' limit 1) product_id
    from priced p join chosen c on c.id = p.o ->> 'id' and c.occurrence = p.occurrence
    order by p.pos
  loop
    v_product := v_menu -> 'products' -> v_unit.product_id;
    if v_unit.product_id is null or v_product is null then
      return jsonb_build_object('ok', false, 'error', 'unknown_option', 'itemId', v_unit.slot -> 'id');
    end if;
    v_chosen := public.option_selection(coalesce(v_product -> 'options', '{}'::jsonb),
      case when jsonb_typeof(v_lists -> v_unit.idx) = 'array' then v_lists -> v_unit.idx else '[]'::jsonb end);
    if not (v_chosen ->> 'ok')::boolean then return v_chosen || jsonb_build_object('componentIndex', v_unit.idx); end if;
    v_charge := v_charge + (v_chosen ->> 'chargeCents')::integer;
    v_sum := v_sum + coalesce((v_product ->> 'priceCents')::integer, 0);
    v_units := v_units || jsonb_build_array(jsonb_build_object('slot', v_unit.slot, 'productId', v_unit.product_id,
      'weightCents', greatest(coalesce((v_product ->> 'priceCents')::integer, 0) - (v_unit.slot ->> 'chargeCents')::integer, 0),
      'rate', v_product -> 'taxRate', 'options', v_chosen -> 'options'));
  end loop;
  v_price := case v_mode
    when 'sum_minus_percent' then v_sum - round(v_sum * coalesce((p_menu ->> 'pricingPercent')::numeric, 0) / 100)::integer
    when 'sum_minus_amount' then greatest(v_sum - coalesce((p_menu ->> 'pricingAmountCents')::integer, 0), 0)
    else coalesce((p_menu ->> 'priceCents')::integer, 0) end;
  v_shares := public.bundle_shares(v_price, v_units);
  for v_unit in select u, (n - 1)::integer idx from jsonb_array_elements(v_units) with ordinality x(u, n) order by n loop
    v_options := v_options || jsonb_build_array((v_unit.u -> 'slot') || jsonb_build_object('productId', v_unit.u -> 'productId',
      'includedCents', v_shares -> v_unit.idx))
      || coalesce((select jsonb_agg(o || jsonb_build_object('parentId', v_unit.u -> 'slot' -> 'id') order by n)
        from jsonb_array_elements(v_unit.u -> 'options') with ordinality y(o, n)), '[]'::jsonb);
  end loop;
  return jsonb_build_object('ok', true, 'chargeCents', v_charge, 'menuPriceCents', v_price, 'options', v_options);
end $$;
revoke all on function public.menu_selection(jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The offer of a menu (202610241001): unchanged except that its price is menu_selection's menuPriceCents (the price of
-- the mode) plus its charges.
-- ---------------------------------------------------------------------------------------------
create or replace function public.menu_offer(p_menu jsonb, p_lead_item_id text default null) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_group record; v_item record; v_ids jsonb := '[]'::jsonb; v_need integer; v_take integer; v_components jsonb;
  v_selection jsonb; v_single integer := 0; v_price integer;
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
      select o.id, o.max_quantity
      from (select i ->> 'id' id, (i ->> 'maxQuantity')::integer max_quantity, (i ->> 'chargeCents')::integer charge, m,
          (p_menu -> 'products' -> (i ->> 'linkedProductId') ->> 'priceCents')::integer single,
          (public.cheapest_required_options(coalesce(p_menu -> 'products' -> (i ->> 'linkedProductId') -> 'options', '{}'::jsonb))
            ->> 'chargeCents')::integer options
        from jsonb_array_elements(p_menu -> 'slots' -> 'items') with ordinality y(i, m)
        where i ->> 'groupId' = v_group.g ->> 'id' and p_menu -> 'products' ? (i ->> 'linkedProductId')) o
      where o.options is not null
      order by o.charge + o.options, o.single + o.options, o.m
    loop
      exit when v_need <= 0;
      v_take := least(v_need, v_item.max_quantity - (select count(*) from jsonb_array_elements_text(v_ids) e where e = v_item.id)::integer);
      if v_take > 0 then
        v_ids := v_ids || (select jsonb_agg(to_jsonb(v_item.id)) from generate_series(1, v_take));
        v_need := v_need - v_take;
      end if;
    end loop;
  end loop;
  -- Per unit its product's cheapest required options (null: they cannot be satisfied).
  select coalesce(jsonb_agg(coalesce(public.cheapest_required_options(coalesce(p_menu -> 'products' -> (s.i ->> 'linkedProductId') -> 'options',
      '{}'::jsonb)) -> 'optionIds', 'null'::jsonb) order by n), '[]'::jsonb)
  into v_components
  from jsonb_array_elements_text(v_ids) with ordinality x(e, n)
  left join lateral (select i from jsonb_array_elements(p_menu -> 'slots' -> 'items') i where i ->> 'id' = e limit 1) s on true;
  if exists (select 1 from jsonb_array_elements(v_components) c where c = 'null'::jsonb) then return null; end if;
  v_selection := public.menu_selection(p_menu, jsonb_build_object('optionIds', v_ids, 'componentOptions', v_components));
  if not (v_selection ->> 'ok')::boolean then return null; end if;
  -- Single prices: the chosen products' prices plus their options' charges (the options with a parentId).
  select coalesce(sum((p_menu -> 'products' -> (i ->> 'linkedProductId') ->> 'priceCents')::integer), 0)::integer into v_single
  from jsonb_array_elements_text(v_ids) e
  join lateral (select i from jsonb_array_elements(p_menu -> 'slots' -> 'items') i where i ->> 'id' = e limit 1) s on true;
  v_single := v_single + (select coalesce(sum((o ->> 'chargeCents')::integer), 0)::integer
    from jsonb_array_elements(v_selection -> 'options') o where o ? 'parentId');
  v_price := (v_selection ->> 'menuPriceCents')::integer + (v_selection ->> 'chargeCents')::integer;
  return jsonb_build_object('priceCents', v_price, 'singleCents', v_single, 'savingsCents', v_single - v_price, 'optionIds', v_ids,
    'componentOptions', v_components);
end $$;
revoke all on function public.menu_offer(jsonb, text) from public, anon, authenticated;

-- The audit state of a menu (202610240901) with "pricingPercent" and "pricingAmountCents".
create or replace function public.product_bundle_snapshot(p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'description', p.description, 'imageUrl', p.image_url,
    'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents), 'taxRate', p.tax_rate, 'categoryId', p.category_id,
    'isAvailable', p.is_available, 'pricingMode', b.pricing_mode, 'pricingPercent', b.pricing_percent,
    'pricingAmountCents', b.pricing_amount_cents,
    'slots', coalesce((select jsonb_agg((public.option_group_snapshot(g.id) - 'productIds' - 'menuProductIds') || jsonb_build_object('id', g.id)
        order by gp.sort_order, g.sort_order, g.name, g.id)
      from public.product_option_group_products gp
      join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'bundle_slot'
      where gp.tenant_id = p.tenant_id and gp.product_id = p.id), '[]'::jsonb))
  from public.products p join public.product_bundles b on b.tenant_id = p.tenant_id and b.product_id = p.id
  where p.id = p_product_id
$$;
revoke all on function public.product_bundle_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- set_menu_pricing_v1(tenant, menu, pricing, source): owners and admins of an active tenant (tenant_manager_role).
-- p_pricing: {"mode": fixed_plus_surcharges | sum_minus_percent | sum_minus_amount, "percent" (sum_minus_percent: 0.01
-- to 100, at most two decimals), "amountCents" (sum_minus_amount: 1 to 100000)}; the value of another mode is null or
-- absent. Audited as bundle.updated (product_bundle_snapshot before and after); no change writes nothing.
-- Refusals: 'invalid menu pricing' (22023), 'menu not found' (P0002), role 42501.
-- Returns {"productId", "pricingMode", "pricingPercent", "pricingAmountCents"}.
-- ---------------------------------------------------------------------------------------------
create function public.set_menu_pricing_v1(p_tenant_id uuid, p_product_id uuid, p_pricing jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_mode text; v_percent numeric; v_amount numeric; v_before jsonb; v_after jsonb; b public.product_bundles;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_pricing is null or jsonb_typeof(p_pricing) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_pricing) k where k not in ('mode', 'percent', 'amountCents'))
     or jsonb_typeof(p_pricing -> 'mode') is distinct from 'string'
     or coalesce(jsonb_typeof(p_pricing -> 'percent'), 'null') not in ('null', 'number')
     or coalesce(jsonb_typeof(p_pricing -> 'amountCents'), 'null') not in ('null', 'number') then
    raise exception 'invalid menu pricing' using errcode = '22023';
  end if;
  v_mode := p_pricing ->> 'mode';
  v_percent := (p_pricing ->> 'percent')::numeric;
  v_amount := (p_pricing ->> 'amountCents')::numeric;
  if v_mode not in ('fixed_plus_surcharges', 'sum_minus_percent', 'sum_minus_amount')
     or (v_mode = 'fixed_plus_surcharges' and (v_percent is not null or v_amount is not null))
     or (v_mode = 'sum_minus_percent' and (v_percent is null or v_percent <= 0 or v_percent > 100 or v_percent <> round(v_percent, 2) or v_amount is not null))
     or (v_mode = 'sum_minus_amount' and (v_amount is null or v_amount <> trunc(v_amount) or v_amount not between 1 and 100000 or v_percent is not null)) then
    raise exception 'invalid menu pricing' using errcode = '22023';
  end if;
  select * into b from public.product_bundles where tenant_id = p_tenant_id and product_id = p_product_id for update;
  if not found then raise exception 'menu not found' using errcode = 'P0002'; end if;
  if b.pricing_mode is distinct from v_mode or b.pricing_percent is distinct from v_percent or b.pricing_amount_cents is distinct from v_amount then
    v_before := public.product_bundle_snapshot(p_product_id);
    update public.product_bundles set pricing_mode = v_mode, pricing_percent = v_percent, pricing_amount_cents = v_amount, updated_at = now()
    where tenant_id = p_tenant_id and product_id = p_product_id;
    v_after := public.product_bundle_snapshot(p_product_id);
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'bundle.updated', p_product_id::text, v_before, v_after);
  end if;
  return jsonb_build_object('productId', p_product_id, 'pricingMode', v_mode, 'pricingPercent', v_percent,
    'pricingAmountCents', v_amount::integer);
end $$;
revoke all on function public.set_menu_pricing_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_menu_pricing_v1(uuid, uuid, jsonb, text) to authenticated;
