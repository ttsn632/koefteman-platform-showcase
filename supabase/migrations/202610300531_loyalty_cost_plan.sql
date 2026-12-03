-- Cost preview of the stamp cards (docs/TREUEPROGRAMM.md, docs/KALKULATION.md), stage 1 of the loyalty programme, PR 3
-- of 5: the admin shows per card what a counted unit costs (reward at its variable cost x q / stamps) and per month,
-- and warns when all cards together exceed the cost budget. The month needs two plan values the owner enters; they are
-- also the plan for the monthly actual-vs-plan check (PR 5):
-- * loyalty_stamp_cards.planned_units_per_month: counted units (pieces or orders) per month expected from customer
--   accounts; null = no plan. Members read it with the card (it is a forecast, not a cost); the shop never gets it.
-- * loyalty_settings.planned_net_revenue_cents: net sales of all channels per month; null = no plan. Owners and admins.
-- save_loyalty_card_v1 and save_loyalty_settings_v1 take them as optional keys (a missing key keeps the value, so older
-- clients keep working); both are in the audit snapshots. Nothing else changes.

alter table public.loyalty_stamp_cards
  add column planned_units_per_month integer
    constraint loyalty_stamp_cards_planned_units_per_month_check check (planned_units_per_month between 0 and 1000000);
comment on column public.loyalty_stamp_cards.planned_units_per_month is
  'Plan: counted units (pieces or orders) per month from customer accounts, for the cost preview; null = no plan.';
alter table public.loyalty_settings
  add column planned_net_revenue_cents integer
    constraint loyalty_settings_planned_net_revenue_cents_check check (planned_net_revenue_cents between 0 and 1000000000);
comment on column public.loyalty_settings.planned_net_revenue_cents is
  'Plan: net sales of all channels per month (cents), the base of the cost budget; null = no plan.';

create or replace function public.loyalty_card_snapshot(p_card_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', c.name, 'description', c.description, 'countUnit', c.count_unit, 'stampsRequired', c.stamps_required,
    'rewardProductId', c.reward_product_id,
    'rewardChoiceProductIds', (select coalesce(jsonb_agg(cr.product_id order by cr.product_id), '[]'::jsonb)
      from public.loyalty_stamp_card_rewards cr where cr.card_id = c.id),
    'allProducts', c.all_products,
    'qualifyingProductIds', (select coalesce(jsonb_agg(cp.product_id order by cp.product_id), '[]'::jsonb)
      from public.loyalty_stamp_card_products cp where cp.card_id = c.id),
    'qualifyingCategories', (select coalesce(jsonb_agg(jsonb_build_object('categoryId', cc.category_id, 'exclude', cc.exclude)
        order by cc.category_id), '[]'::jsonb)
      from public.loyalty_stamp_card_categories cc where cc.card_id = c.id),
    'orderTypes', to_jsonb(c.order_types), 'paymentMethods', to_jsonb(c.payment_methods), 'minOrderCents', c.min_order_cents,
    'oneOrderPerDay', c.one_order_per_day, 'timeFrom', to_char(c.time_from, 'HH24:MI'), 'timeUntil', to_char(c.time_until, 'HH24:MI'),
    'plannedUnitsPerMonth', c.planned_units_per_month, 'isActive', c.is_active)
  from public.loyalty_stamp_cards c where c.id = p_card_id
$$;
revoke all on function public.loyalty_card_snapshot(uuid) from public, anon, authenticated;

create or replace function public.loyalty_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('plannedRedemptionRate', coalesce(s.planned_redemption_rate, 0.80),
    'costBudgetPercent', coalesce(s.cost_budget_percent, 2.00), 'termsText', s.terms_text,
    'plannedNetRevenueCents', s.planned_net_revenue_cents)
  from (select 1) x left join public.loyalty_settings s on s.tenant_id = p_tenant_id
$$;
revoke all on function public.loyalty_settings_snapshot(uuid) from public, anon, authenticated;

-- p_card: {"id": uuid|null, "name": text, "stampsRequired": 2..100, "rewardProductId": uuid,
-- "qualifyingProductIds": [uuid, ...] (0 to 50), "isActive": boolean} as before, plus the optional keys
-- "description": text (up to 200) | null, "countUnit": "item" | "order", "allProducts": boolean,
-- "qualifyingCategories": [{"categoryId": uuid, "exclude": boolean}, ...] (up to 50, each category once),
-- "rewardChoiceProductIds": [uuid, ...] (up to 20 further reward products), "orderTypes": ["pickup", "delivery"] | null,
-- "paymentMethods": ["cash", "stripe", "paypal"] | null, "minOrderCents": 0..100000 | null, "oneOrderPerDay": boolean,
-- "timeFrom" / "timeUntil": "HH:MM" | null (from before until), "plannedUnitsPerMonth": 0..1000000 | null (plan for the
-- cost preview). A missing optional key keeps the card's value (a new card: item, no filters, no plan), so an older
-- client keeps what it does not know. A card needs a qualifying product, an included
-- category or allProducts (then no products and no included categories). Without id a new card is created; with id
-- that card is replaced. Cards are disabled, never deleted, so their rewards stay explainable. At most 10 active cards.
create or replace function public.save_loyalty_card_v1(p_tenant_id uuid, p_card jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_required integer; v_reward uuid; v_products uuid[]; v_active boolean;
  v_old public.loyalty_stamp_cards; v_unit text; v_all boolean; v_order_types text[]; v_methods public.payment_method[];
  v_min integer; v_plan integer; v_per_day boolean; v_from time; v_until time; v_description text;
  v_categories jsonb; v_category_ids uuid[]; v_choices uuid[]; v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_card is null or jsonb_typeof(p_card) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_card) k
       where k not in ('id','name','stampsRequired','rewardProductId','qualifyingProductIds','isActive','description','countUnit',
         'allProducts','qualifyingCategories','rewardChoiceProductIds','orderTypes','paymentMethods','minOrderCents','oneOrderPerDay',
         'timeFrom','timeUntil','plannedUnitsPerMonth'))
     or jsonb_typeof(p_card -> 'name') is distinct from 'string'
     or jsonb_typeof(p_card -> 'stampsRequired') is distinct from 'number' or (p_card ->> 'stampsRequired') !~ '^\d{1,3}$'
     or jsonb_typeof(p_card -> 'rewardProductId') is distinct from 'string'
     or jsonb_typeof(p_card -> 'qualifyingProductIds') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_card -> 'qualifyingProductIds') x where jsonb_typeof(x) <> 'string')
     or jsonb_typeof(p_card -> 'isActive') is distinct from 'boolean'
     or coalesce(jsonb_typeof(p_card -> 'id'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_card -> 'description'), 'null') not in ('null','string')
     or (p_card ? 'countUnit' and coalesce(p_card ->> 'countUnit', '') not in ('item','order'))
     or (p_card ? 'allProducts' and jsonb_typeof(p_card -> 'allProducts') <> 'boolean')
     or (p_card ? 'oneOrderPerDay' and jsonb_typeof(p_card -> 'oneOrderPerDay') <> 'boolean')
     or coalesce(jsonb_typeof(p_card -> 'minOrderCents'), 'null') not in ('null','number')
     or (jsonb_typeof(p_card -> 'minOrderCents') = 'number' and (p_card ->> 'minOrderCents') !~ '^\d{1,6}$')
     or coalesce(jsonb_typeof(p_card -> 'plannedUnitsPerMonth'), 'null') not in ('null','number')
     or (jsonb_typeof(p_card -> 'plannedUnitsPerMonth') = 'number' and (p_card ->> 'plannedUnitsPerMonth') !~ '^\d{1,7}$')
     or coalesce(jsonb_typeof(p_card -> 'timeFrom'), 'null') not in ('null','string')
     or coalesce(p_card ->> 'timeFrom', '00:00') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or coalesce(jsonb_typeof(p_card -> 'timeUntil'), 'null') not in ('null','string')
     or coalesce(p_card ->> 'timeUntil', '00:00') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or coalesce(jsonb_typeof(p_card -> 'orderTypes'), 'null') not in ('null','array')
     or (jsonb_typeof(p_card -> 'orderTypes') = 'array' and (jsonb_array_length(p_card -> 'orderTypes') = 0
       or exists (select 1 from jsonb_array_elements(p_card -> 'orderTypes') x
         where jsonb_typeof(x) <> 'string' or x #>> '{}' not in ('pickup','delivery'))))
     or coalesce(jsonb_typeof(p_card -> 'paymentMethods'), 'null') not in ('null','array')
     or (jsonb_typeof(p_card -> 'paymentMethods') = 'array' and (jsonb_array_length(p_card -> 'paymentMethods') = 0
       or exists (select 1 from jsonb_array_elements(p_card -> 'paymentMethods') x
         where jsonb_typeof(x) <> 'string' or x #>> '{}' not in ('cash','stripe','paypal'))))
     or (p_card ? 'qualifyingCategories' and jsonb_typeof(p_card -> 'qualifyingCategories') <> 'array')
     or (jsonb_typeof(p_card -> 'qualifyingCategories') = 'array' and exists (select 1 from jsonb_array_elements(p_card -> 'qualifyingCategories') x
       where case when jsonb_typeof(x) <> 'object' then true
         else exists (select 1 from jsonb_object_keys(x) k where k not in ('categoryId','exclude'))
           or jsonb_typeof(x -> 'categoryId') is distinct from 'string' or jsonb_typeof(x -> 'exclude') is distinct from 'boolean' end))
     or (p_card ? 'rewardChoiceProductIds' and jsonb_typeof(p_card -> 'rewardChoiceProductIds') <> 'array')
     or (jsonb_typeof(p_card -> 'rewardChoiceProductIds') = 'array'
       and exists (select 1 from jsonb_array_elements(p_card -> 'rewardChoiceProductIds') x where jsonb_typeof(x) <> 'string')) then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  begin
    v_id := (p_card ->> 'id')::uuid;
    v_reward := (p_card ->> 'rewardProductId')::uuid;
    select coalesce(array_agg(distinct x::uuid), '{}') into v_products from jsonb_array_elements_text(p_card -> 'qualifyingProductIds') x;
    if jsonb_typeof(p_card -> 'qualifyingCategories') = 'array' then
      select coalesce(jsonb_agg(jsonb_build_object('categoryId', (x ->> 'categoryId')::uuid, 'exclude', (x ->> 'exclude')::boolean)), '[]'::jsonb)
      into v_categories from jsonb_array_elements(p_card -> 'qualifyingCategories') x;
    end if;
    if jsonb_typeof(p_card -> 'rewardChoiceProductIds') = 'array' then
      select coalesce(array_agg(distinct x::uuid), '{}') into v_choices from jsonb_array_elements_text(p_card -> 'rewardChoiceProductIds') x;
    end if;
  exception when invalid_text_representation then
    raise exception 'invalid stamp card' using errcode = '22023';
  end;
  -- Serializes the card writes of a tenant (active-card limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    select * into v_old from public.loyalty_stamp_cards where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'stamp card not found' using errcode = 'P0002'; end if;
    if v_categories is null then
      select coalesce(jsonb_agg(jsonb_build_object('categoryId', cc.category_id, 'exclude', cc.exclude)), '[]'::jsonb) into v_categories
      from public.loyalty_stamp_card_categories cc where cc.card_id = v_id;
    end if;
    if v_choices is null then
      select coalesce(array_agg(cr.product_id), '{}') into v_choices from public.loyalty_stamp_card_rewards cr where cr.card_id = v_id;
    end if;
  end if;
  v_categories := coalesce(v_categories, '[]'::jsonb);
  select coalesce(array_agg((x ->> 'categoryId')::uuid), '{}') into v_category_ids from jsonb_array_elements(v_categories) x;
  v_choices := array(select x from unnest(coalesce(v_choices, '{}')) x where x <> v_reward);
  v_name := btrim(p_card ->> 'name');
  v_required := (p_card ->> 'stampsRequired')::integer;
  v_active := (p_card ->> 'isActive')::boolean;
  v_description := case when p_card ? 'description' then nullif(btrim(p_card ->> 'description'), '') else v_old.description end;
  v_unit := case when p_card ? 'countUnit' then p_card ->> 'countUnit' else coalesce(v_old.count_unit, 'item') end;
  v_all := case when p_card ? 'allProducts' then (p_card ->> 'allProducts')::boolean else coalesce(v_old.all_products, false) end;
  v_order_types := case when p_card ? 'orderTypes' then (select array_agg(distinct x order by x) from jsonb_array_elements_text(
      case when jsonb_typeof(p_card -> 'orderTypes') = 'array' then p_card -> 'orderTypes' else '[]'::jsonb end) x)
    else v_old.order_types end;
  v_methods := case when p_card ? 'paymentMethods' then (select array_agg(distinct x::public.payment_method order by x::public.payment_method)
      from jsonb_array_elements_text(case when jsonb_typeof(p_card -> 'paymentMethods') = 'array' then p_card -> 'paymentMethods' else '[]'::jsonb end) x)
    else v_old.payment_methods end;
  v_min := case when p_card ? 'minOrderCents' then (p_card ->> 'minOrderCents')::integer else v_old.min_order_cents end;
  v_plan := case when p_card ? 'plannedUnitsPerMonth' then (p_card ->> 'plannedUnitsPerMonth')::integer else v_old.planned_units_per_month end;
  v_per_day := case when p_card ? 'oneOrderPerDay' then (p_card ->> 'oneOrderPerDay')::boolean else coalesce(v_old.one_order_per_day, false) end;
  v_from := case when p_card ? 'timeFrom' then (p_card ->> 'timeFrom')::time else v_old.time_from end;
  v_until := case when p_card ? 'timeUntil' then (p_card ->> 'timeUntil')::time else v_old.time_until end;
  if length(v_name) not between 1 and 80 or v_required not between 2 and 100
     or cardinality(v_products) > 50 or jsonb_array_length(v_categories) > 50 or cardinality(v_choices) > 20
     or cardinality(v_category_ids) <> (select count(distinct x) from unnest(v_category_ids) x)
     or (v_all and (cardinality(v_products) > 0 or exists (select 1 from jsonb_array_elements(v_categories) x where not (x ->> 'exclude')::boolean)))
     or (not v_all and cardinality(v_products) = 0 and not exists (select 1 from jsonb_array_elements(v_categories) x where not (x ->> 'exclude')::boolean))
     or length(v_description) > 200 or v_min not between 0 and 100000 or v_plan not between 0 and 1000000 or v_from >= v_until then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_reward)
     or (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_products || v_choices))
       <> cardinality(array(select distinct x from unnest(v_products || v_choices) x)) then
    raise exception 'unknown product' using errcode = '22023';
  end if;
  if (select count(*) from public.categories where tenant_id = p_tenant_id and id = any(v_category_ids)) <> cardinality(v_category_ids) then
    raise exception 'unknown category' using errcode = '22023';
  end if;
  if v_id is not null then
    v_before := public.loyalty_card_snapshot(v_id);
    update public.loyalty_stamp_cards set name = v_name, stamps_required = v_required, reward_product_id = v_reward,
      is_active = v_active, description = v_description, count_unit = v_unit, all_products = v_all, order_types = v_order_types,
      payment_methods = v_methods, min_order_cents = v_min, one_order_per_day = v_per_day, time_from = v_from, time_until = v_until,
      planned_units_per_month = v_plan, updated_at = now() where id = v_id;
    delete from public.loyalty_stamp_card_products where card_id = v_id and product_id <> all(v_products);
    delete from public.loyalty_stamp_card_categories where card_id = v_id and category_id <> all(v_category_ids);
    delete from public.loyalty_stamp_card_rewards where card_id = v_id and product_id <> all(v_choices);
  else
    insert into public.loyalty_stamp_cards(tenant_id, name, stamps_required, reward_product_id, is_active, description, count_unit,
      all_products, order_types, payment_methods, min_order_cents, one_order_per_day, time_from, time_until, planned_units_per_month)
    values (p_tenant_id, v_name, v_required, v_reward, v_active, v_description, v_unit, v_all, v_order_types, v_methods, v_min,
      v_per_day, v_from, v_until, v_plan)
    returning id into v_id;
  end if;
  insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id)
  select p_tenant_id, v_id, unnest(v_products) on conflict do nothing;
  insert into public.loyalty_stamp_card_categories(tenant_id, card_id, category_id, exclude)
  select p_tenant_id, v_id, (x ->> 'categoryId')::uuid, (x ->> 'exclude')::boolean from jsonb_array_elements(v_categories) x
  on conflict (card_id, category_id) do update set exclude = excluded.exclude;
  insert into public.loyalty_stamp_card_rewards(tenant_id, card_id, product_id)
  select p_tenant_id, v_id, unnest(v_choices) on conflict do nothing;
  if (select count(*) from public.loyalty_stamp_cards where tenant_id = p_tenant_id and is_active) > 10 then
    raise exception 'too many active stamp cards' using errcode = '23514';
  end if;
  v_after := public.loyalty_card_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'loyalty_card.created' else 'loyalty_card.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_loyalty_cards_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_loyalty_card_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_loyalty_card_v1(uuid, jsonb, text) to authenticated;

-- p_settings: {"plannedRedemptionRate": 0.10 to 1.00, "costBudgetPercent": 0 to 20, "termsText": text (up to 5000) | null},
-- at most two decimals, all three keys required, plus the optional "plannedNetRevenueCents": 0..1000000000 | null (a missing
-- key keeps the value). Owners and admins of an active tenant; audited as loyalty_settings.updated,
-- no change writes nothing. Refusals: 'invalid loyalty settings' (22023), role 42501. Returns get_loyalty_cards_v1.
create or replace function public.save_loyalty_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_rate numeric; v_budget numeric; v_terms text; v_revenue integer; v_before jsonb; v_after jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_settings) k where k <> 'plannedNetRevenueCents')
       is distinct from array['costBudgetPercent', 'plannedRedemptionRate', 'termsText']
     or coalesce(jsonb_typeof(p_settings -> 'plannedNetRevenueCents'), 'null') not in ('null', 'number')
     or (jsonb_typeof(p_settings -> 'plannedNetRevenueCents') = 'number' and (p_settings ->> 'plannedNetRevenueCents') !~ '^\d{1,10}$')
     or jsonb_typeof(p_settings -> 'plannedRedemptionRate') <> 'number'
     or jsonb_typeof(p_settings -> 'costBudgetPercent') <> 'number'
     or jsonb_typeof(p_settings -> 'termsText') not in ('null', 'string') then
    raise exception 'invalid loyalty settings' using errcode = '22023';
  end if;
  v_rate := (p_settings ->> 'plannedRedemptionRate')::numeric;
  v_budget := (p_settings ->> 'costBudgetPercent')::numeric;
  v_terms := nullif(btrim(p_settings ->> 'termsText'), '');
  if v_rate <> round(v_rate, 2) or v_rate not between 0.10 and 1.00 or v_budget <> round(v_budget, 2) or v_budget not between 0 and 20
     or length(v_terms) > 5000 or (p_settings ->> 'plannedNetRevenueCents')::bigint > 1000000000 then
    raise exception 'invalid loyalty settings' using errcode = '22023';
  end if;
  perform 1 from public.loyalty_settings where tenant_id = p_tenant_id for update;
  v_revenue := case when p_settings ? 'plannedNetRevenueCents' then (p_settings ->> 'plannedNetRevenueCents')::integer
    else (select s.planned_net_revenue_cents from public.loyalty_settings s where s.tenant_id = p_tenant_id) end;
  v_before := public.loyalty_settings_snapshot(p_tenant_id);
  insert into public.loyalty_settings(tenant_id, planned_redemption_rate, cost_budget_percent, terms_text, planned_net_revenue_cents,
    updated_at, updated_by)
  values (p_tenant_id, v_rate, v_budget, v_terms, v_revenue, now(), auth.uid())
  on conflict (tenant_id) do update set planned_redemption_rate = excluded.planned_redemption_rate,
    cost_budget_percent = excluded.cost_budget_percent, terms_text = excluded.terms_text,
    planned_net_revenue_cents = excluded.planned_net_revenue_cents,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  where (loyalty_settings.planned_redemption_rate, loyalty_settings.cost_budget_percent, loyalty_settings.terms_text,
      loyalty_settings.planned_net_revenue_cents)
    is distinct from (excluded.planned_redemption_rate, excluded.cost_budget_percent, excluded.terms_text, excluded.planned_net_revenue_cents);
  v_after := public.loyalty_settings_snapshot(p_tenant_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'loyalty_settings.updated', p_tenant_id::text, v_before, v_after);
  end if;
  return public.get_loyalty_cards_v1(p_tenant_id);
end $$;
revoke all on function public.save_loyalty_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_loyalty_settings_v1(uuid, jsonb, text) to authenticated;
