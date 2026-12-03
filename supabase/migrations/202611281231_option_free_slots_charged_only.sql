-- "N inklusive" only for options that cost extra (captain decision 28.11.2026, A3): the rule "Petersilie,
-- Sumak-Zwiebel, Eisbergsalat, Tomate, Chili-Öl und 1 Soße gratis; jede weitere Zutat oder Soße +0,30 €" has Chili-Öl
-- as a 0-€ option in every sauce group with free_selection_count = 1. option_selection (202610221201) gave the free
-- units to the first N chosen units of a group, 0-€ options included, so Chili-Öl chosen first used up the free sauce
-- and the sauce after it cost +0,30 €; chosen the other way round it was free.
-- * option_selection: the first freeSelectionCount units of a group in selection order whose option costs extra
--   (chargeCents > 0) are free; a 0-€ option costs 0 and never uses a free unit. Otherwise unchanged (checks, errors,
--   order of the answer). Everything that prices options runs through it: price_cart (quote_cart_v1, the order RPCs,
--   create_counter_order_v1), menu_selection, cheapest_required_options, menu_offer.
-- * The shop and the Theke run the same rule (packages/orders/src/options.ts); both run the cases in
--   supabase/tests/option_groups/cases.json.
-- No data and no prices change.

comment on column public.product_option_groups.free_selection_count is
  'The first N chosen units of the group that cost extra (in the order the customer chose them) are free; 0-€ options never use one.';

-- ---------------------------------------------------------------------------------------------
-- The check and price of one selection, pure (as 202610221201 except rule 4).
-- p_config: {"groups": [{"id", "minSelections", "maxSelections" (null = no limit), "isRequired",
--   "freeSelectionCount"}, ...] in display order, "items": [{"id", "groupId", "name", "chargeCents", "taxRate",
--   "maxQuantity"}, ...]}; other keys are ignored. p_selection: the chosen option ids in the order they were chosen,
-- an id once per unit.
-- 1. Every id is an option of a group of the config, else {"ok": false, "error": "unknown_option", "itemId"}.
-- 2. No option more often than its maxQuantity, else "option_quantity" with "itemId".
-- 3. Per group, the units (repeats included) are at least minSelections (at least 1 when isRequired) and at most
--    maxSelections, else "too_few" / "too_many" with "groupId" (groups in config order).
-- 4. Per group, the first freeSelectionCount units in selection order whose option's chargeCents is above 0 cost 0,
--    every other unit its option's chargeCents (a 0-€ option 0, without using a free unit).
-- Returns {"ok": true, "chargeCents": sum, "options": [{"id", "name", "groupId", "chargeCents", "taxRate"}]}, one
-- entry per unit, by group (config order), then selection order.
-- ---------------------------------------------------------------------------------------------
create or replace function public.option_selection(p_config jsonb, p_selection jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  with grp as (
    select g ->> 'id' id, n pos, coalesce((g ->> 'freeSelectionCount')::integer, 0) free_units, (g ->> 'maxSelections')::integer max_units,
      case when coalesce((g ->> 'isRequired')::boolean, false) then greatest(1, coalesce((g ->> 'minSelections')::integer, 0))
        else coalesce((g ->> 'minSelections')::integer, 0) end min_units
    from jsonb_array_elements(coalesce(p_config -> 'groups', '[]'::jsonb)) with ordinality x(g, n)),
  itm as (
    select i ->> 'id' id, i ->> 'groupId' group_id, i item, coalesce((i ->> 'maxQuantity')::integer, 1) max_quantity
    from jsonb_array_elements(coalesce(p_config -> 'items', '[]'::jsonb)) i
    where exists (select 1 from jsonb_array_elements(coalesce(p_config -> 'groups', '[]'::jsonb)) g where g ->> 'id' = i ->> 'groupId')),
  units as (
    select case when jsonb_typeof(s) = 'string' then s #>> '{}' end id, n pos
    from jsonb_array_elements(case when jsonb_typeof(p_selection) = 'array' then p_selection else '[null]'::jsonb end) with ordinality x(s, n)),
  unknown as (
    select jsonb_build_object('ok', false, 'error', 'unknown_option', 'itemId', u.id) e
    from units u where not exists (select 1 from itm i where i.id = u.id) order by u.pos limit 1),
  repeated as (
    select jsonb_build_object('ok', false, 'error', 'option_quantity', 'itemId', i.id) e
    from itm i join units u on u.id = i.id
    group by i.id, i.max_quantity having count(*) > i.max_quantity order by min(u.pos) limit 1),
  bounds as (
    select jsonb_build_object('ok', false, 'error', case when c.units < g.min_units then 'too_few' else 'too_many' end, 'groupId', g.id) e
    from grp g cross join lateral (select count(*)::integer units from units u join itm i on i.id = u.id where i.group_id = g.id) c
    where c.units < g.min_units or (g.max_units is not null and c.units > g.max_units) order by g.pos limit 1),
  charged as (
    select u.pos, g.id group_id, g.pos group_pos, i.item, g.free_units, coalesce((i.item ->> 'chargeCents')::integer, 0) list_charge
    from units u join itm i on i.id = u.id join grp g on g.id = i.group_id),
  ranked as (
    select *, count(*) filter (where list_charge > 0) over (partition by group_id order by pos) charged_in_group
    from charged),
  priced as (
    select pos, group_pos, item, case when list_charge > 0 and charged_in_group <= free_units then 0 else list_charge end charge
    from ranked)
  select coalesce((select e from unknown), (select e from repeated), (select e from bounds),
    (select jsonb_build_object('ok', true, 'chargeCents', coalesce(sum(charge), 0),
      'options', coalesce(jsonb_agg(jsonb_build_object('id', item -> 'id', 'name', item -> 'name', 'groupId', item -> 'groupId',
        'chargeCents', charge, 'taxRate', coalesce(item -> 'taxRate', 'null'::jsonb)) order by group_pos, pos), '[]'::jsonb))
     from priced))
$$;
revoke all on function public.option_selection(jsonb, jsonb) from public, anon, authenticated;
