-- The menu offer with the products' required options (docs/MENUES.md "Günstigste Auswahl"): a menu card showed the
-- menu price plus slot surcharges only, but a product in the menu whose option group needs a choice that costs extra
-- (e.g. "Sauce" with Mindestens 1, Inklusive 0, +0,50 €) cannot be ordered at that price: the order RPC refuses the
-- choice without it (option_too_few). Example "Köfte XXL" with two Köfte Classic: shown 12,00 €, cheapest order 13,00 €.
-- * cheapest_required_options(config): the cheapest options a product's option config needs (each group's minimum,
--   the inklusive units on the dearest of them), priced by option_selection.
-- * menu_offer: per slot it takes the options whose surcharge plus required options cost least, gives each chosen
--   product its cheapest required options ("componentOptions") and prices the choice with menu_selection, the rule
--   price_cart (quote_cart_v1, the order RPC) prices a menu line with. Price and single prices both carry the
--   products' option charges (they cost the same in the menu and on their own), so "Du sparst" is unchanged.
--   Which groups a product has inside a menu is product_menu_config's: menu_offer reads the config's "products".

-- ---------------------------------------------------------------------------------------------
-- The cheapest choice that satisfies a product's option config, pure. p_config: as product_option_config. Per group in
-- config order the units it needs at least (option_selection's minimum): the options with the lowest charge, then in
-- config order, each as often as it may be chosen; within the group the dearest first, so the group's inklusive units
-- (freeSelectionCount, the first units in selection order) are the dearest and the rest cost least. Returns
-- {"optionIds", "chargeCents"} ({"optionIds": [], "chargeCents": 0} without required groups), or null when that
-- choice does not pass option_selection (a group without enough options, a minimum above its maximum).
-- ---------------------------------------------------------------------------------------------
create function public.cheapest_required_options(p_config jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with grp as (
    select g ->> 'id' id, n pos,
      case when coalesce((g ->> 'isRequired')::boolean, false) then greatest(1, coalesce((g ->> 'minSelections')::integer, 0))
        else coalesce((g ->> 'minSelections')::integer, 0) end min_units
    from jsonb_array_elements(coalesce(p_config -> 'groups', '[]'::jsonb)) with ordinality x(g, n)),
  units as (
    select g.pos group_pos, i ->> 'id' id, coalesce((i ->> 'chargeCents')::integer, 0) charge, m item_pos,
      row_number() over (partition by g.id order by coalesce((i ->> 'chargeCents')::integer, 0), m, k) unit_in_group, g.min_units
    from grp g
    join jsonb_array_elements(coalesce(p_config -> 'items', '[]'::jsonb)) with ordinality y(i, m) on i ->> 'groupId' = g.id
    cross join generate_series(1, coalesce((i ->> 'maxQuantity')::integer, 1)) k
    where g.min_units > 0),
  chosen as (
    select coalesce(jsonb_agg(to_jsonb(id) order by group_pos, charge desc, item_pos), '[]'::jsonb) ids
    from units where unit_in_group <= min_units),
  priced as (select ids, public.option_selection(coalesce(p_config, '{}'::jsonb), ids) sel from chosen)
  select case when (sel ->> 'ok')::boolean then jsonb_build_object('optionIds', ids, 'chargeCents', (sel ->> 'chargeCents')::integer) end
  from priced
$$;
revoke all on function public.cheapest_required_options(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The offer of a menu (202610222341), pure. p_menu: as product_menu_config; p_lead_item_id: an option of the menu's
-- first slot, or null. Per slot in config order it takes the units the slot needs at least (a required slot one, and
-- with a lead the first slot at least one): the lead first, then the slot's options whose product can be ordered with
-- its options (cheapest_required_options is not null), ordered by surcharge plus the product's required options, the
-- product's single price plus them and config order, each as often as it may be chosen. Each unit gets its product's
-- cheapest required options. Returns null when that choice does not pass menu_selection (a slot without enough options,
-- a lead that is not an option of the first slot or whose product's options cannot be satisfied), else
-- {"priceCents": menu price plus menu_selection's charges, "singleCents": the chosen products' single prices plus
-- their option charges, "savingsCents", "optionIds", "componentOptions" (one list per entry of optionIds)}.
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
  v_price := coalesce((p_menu ->> 'priceCents')::integer, 0) + (v_selection ->> 'chargeCents')::integer;
  return jsonb_build_object('priceCents', v_price, 'singleCents', v_single, 'savingsCents', v_single - v_price, 'optionIds', v_ids,
    'componentOptions', v_components);
end $$;
revoke all on function public.menu_offer(jsonb, text) from public, anon, authenticated;
