-- Variable costs per product and the calculation (docs/KALKULATION.md), stage 1 of the loyalty programme, PR 1 of 5: a
-- free reward costs its variable cost, not 0 € and not its selling price, so the platform needs that cost per product.
-- * products.food_cost_net_cents (Wareneinsatz netto je Einheit; null = the purchase price purchase_price_net_cents) and
--   products.packaging_cost_net_cents (Verpackung netto je Einheit; null = none). For a menu, food cost null = the sum of
--   its standard components, and its packaging is the menu packaging that comes on top of theirs (the admin computes
--   that, src/calculationModel.ts).
-- * Internal like the purchase price (DEV-004 F-06, 202610101703): not in the products column grant, so anon and members
--   cannot select them. product_cost_fields_v1 returns them, but only to owners and admins of the tenant: staff, cashier,
--   kitchen and driver get no rows (product_internal_fields_v1 stays as it is and does not return them).
-- * Written only by set_product_costs_v1 (owners and admins of an active tenant, audited as product.costs_updated); a
--   direct insert or update of the two columns through the API is refused (guard_product_cost_columns). No other
--   trigger of products reacts to them, so HelloCash and the shop see no change.
-- * tenant_calculation_settings: the average payment fee (% of the gross price over all payment methods, cash = 0) and
--   the target contribution margin (% of the net price) the calculation view uses. Owners and admins read the row;
--   set_calculation_settings_v1 writes it, audited as calculation.settings_updated.
-- No loyalty share yet (PR 5); nothing in the shop, the price run or the order RPCs changes.

alter table public.products
  add column food_cost_net_cents integer
    constraint products_food_cost_net_cents_check check (food_cost_net_cents between 0 and 1000000),
  add column packaging_cost_net_cents integer
    constraint products_packaging_cost_net_cents_check check (packaging_cost_net_cents between 0 and 1000000);
comment on column public.products.food_cost_net_cents is
  'Internal: food cost (Wareneinsatz) per unit, net cents. Null = purchase_price_net_cents; for a menu null = the sum of its standard components. Read with product_cost_fields_v1, written with set_product_costs_v1.';
comment on column public.products.packaging_cost_net_cents is
  'Internal: packaging per unit, net cents. Null = none; for a menu the menu packaging on top of its components''. Read with product_cost_fields_v1, written with set_product_costs_v1.';

-- The two columns change only through set_product_costs_v1 (SECURITY DEFINER, so current_user is its owner there).
create function public.guard_product_cost_columns() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.food_cost_net_cents is not null or new.packaging_cost_net_cents is not null))
    or (tg_op = 'UPDATE' and (new.food_cost_net_cents is distinct from old.food_cost_net_cents
                              or new.packaging_cost_net_cents is distinct from old.packaging_cost_net_cents))) then
    raise exception 'product costs are written with set_product_costs_v1' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_product_cost_columns() from public, anon, authenticated;
create trigger products_cost_columns_guard before insert or update on public.products
  for each row execute function public.guard_product_cost_columns();

-- The cost fields of a tenant's products, for its owners and admins only (no rows for any other caller).
create function public.product_cost_fields_v1(p_tenant_id uuid)
returns table(product_id uuid, food_cost_net_cents integer, packaging_cost_net_cents integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select p.id, p.food_cost_net_cents, p.packaging_cost_net_cents
  from public.products p
  where p.tenant_id = p_tenant_id and public.has_tenant_role(p_tenant_id, '{owner,admin}')
  order by p.id
$$;
revoke all on function public.product_cost_fields_v1(uuid) from public, anon, authenticated;
grant execute on function public.product_cost_fields_v1(uuid) to authenticated;
comment on function public.product_cost_fields_v1(uuid) is
  'Internal product costs (food cost, packaging; net cents) for owners and admins of the tenant only.';

-- ---------------------------------------------------------------------------------------------
-- set_product_costs_v1(tenant, product, costs, source): owners and admins of an active tenant (tenant_manager_role).
-- p_costs: {"foodCostNetCents", "packagingCostNetCents"}, each a whole number of cents from 0 to 1000000 or null
-- (empty); both keys are required. Audited as product.costs_updated (both values before and after); no change writes
-- nothing. Refusals: 'invalid product costs' (22023), 'product not found' (P0002), role 42501.
-- Returns {"productId", "foodCostNetCents", "packagingCostNetCents"}.
-- ---------------------------------------------------------------------------------------------
create function public.set_product_costs_v1(p_tenant_id uuid, p_product_id uuid, p_costs jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_food numeric; v_packaging numeric; p public.products;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_costs is null or jsonb_typeof(p_costs) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_costs) k) is distinct from array['foodCostNetCents', 'packagingCostNetCents']
     or jsonb_typeof(p_costs -> 'foodCostNetCents') not in ('null', 'number')
     or jsonb_typeof(p_costs -> 'packagingCostNetCents') not in ('null', 'number') then
    raise exception 'invalid product costs' using errcode = '22023';
  end if;
  v_food := (p_costs ->> 'foodCostNetCents')::numeric;
  v_packaging := (p_costs ->> 'packagingCostNetCents')::numeric;
  if v_food <> trunc(v_food) or v_food not between 0 and 1000000
     or v_packaging <> trunc(v_packaging) or v_packaging not between 0 and 1000000 then
    raise exception 'invalid product costs' using errcode = '22023';
  end if;
  select * into p from public.products where tenant_id = p_tenant_id and id = p_product_id for update;
  if not found then raise exception 'product not found' using errcode = 'P0002'; end if;
  if p.food_cost_net_cents is distinct from v_food or p.packaging_cost_net_cents is distinct from v_packaging then
    update public.products set food_cost_net_cents = v_food, packaging_cost_net_cents = v_packaging
    where tenant_id = p_tenant_id and id = p_product_id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'product.costs_updated', p_product_id::text,
      jsonb_build_object('foodCostNetCents', p.food_cost_net_cents, 'packagingCostNetCents', p.packaging_cost_net_cents),
      jsonb_build_object('foodCostNetCents', v_food::integer, 'packagingCostNetCents', v_packaging::integer));
  end if;
  return jsonb_build_object('productId', p_product_id, 'foodCostNetCents', v_food::integer, 'packagingCostNetCents', v_packaging::integer);
end $$;
revoke all on function public.set_product_costs_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_product_costs_v1(uuid, uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Calculation settings per tenant. No row = payment fee 0 %, no target margin.
-- ---------------------------------------------------------------------------------------------
create table public.tenant_calculation_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  payment_fee_percent numeric(5,2) not null default 0
    constraint tenant_calculation_settings_payment_fee_check check (payment_fee_percent between 0 and 20),
  target_margin_percent numeric(5,2)
    constraint tenant_calculation_settings_target_margin_check check (target_margin_percent between 0 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
comment on table public.tenant_calculation_settings is
  'Calculation view (Sortiment → Kalkulation): average payment fee and target contribution margin. Written by set_calculation_settings_v1.';
comment on column public.tenant_calculation_settings.payment_fee_percent is
  'Average payment fee in % of the gross price over all payment methods (cash counts 0); a cost without VAT.';
comment on column public.tenant_calculation_settings.target_margin_percent is
  'Target contribution margin I in % of the net selling price; null = none.';
alter table public.tenant_calculation_settings enable row level security;
revoke all on public.tenant_calculation_settings from public, anon, authenticated, service_role;
grant select on public.tenant_calculation_settings to authenticated;
grant select, insert, update, delete on public.tenant_calculation_settings to service_role;
create policy tenant_calculation_settings_select_manager on public.tenant_calculation_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- set_calculation_settings_v1(tenant, settings, source): owners and admins of an active tenant.
-- p_settings: {"paymentFeePercent": 0 to 20, "targetMarginPercent": 0 to 100 or null}, at most two decimals, both keys
-- required. Audited as calculation.settings_updated; no change writes nothing. Refusals: 'invalid calculation settings'
-- (22023), role 42501. Returns {"paymentFeePercent", "targetMarginPercent"}.
-- ---------------------------------------------------------------------------------------------
create function public.set_calculation_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_fee numeric; v_target numeric; s public.tenant_calculation_settings;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_settings) k) is distinct from array['paymentFeePercent', 'targetMarginPercent']
     or jsonb_typeof(p_settings -> 'paymentFeePercent') <> 'number'
     or jsonb_typeof(p_settings -> 'targetMarginPercent') not in ('null', 'number') then
    raise exception 'invalid calculation settings' using errcode = '22023';
  end if;
  v_fee := (p_settings ->> 'paymentFeePercent')::numeric;
  v_target := (p_settings ->> 'targetMarginPercent')::numeric;
  if v_fee <> round(v_fee, 2) or v_fee not between 0 and 20 or v_target <> round(v_target, 2) or v_target not between 0 and 100 then
    raise exception 'invalid calculation settings' using errcode = '22023';
  end if;
  select * into s from public.tenant_calculation_settings where tenant_id = p_tenant_id for update;
  if coalesce(s.payment_fee_percent, 0) is distinct from v_fee or s.target_margin_percent is distinct from v_target then
    insert into public.tenant_calculation_settings(tenant_id, payment_fee_percent, target_margin_percent, updated_at, updated_by)
    values (p_tenant_id, v_fee, v_target, now(), auth.uid())
    on conflict (tenant_id) do update set payment_fee_percent = excluded.payment_fee_percent,
      target_margin_percent = excluded.target_margin_percent, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'calculation.settings_updated', p_tenant_id::text,
      jsonb_build_object('paymentFeePercent', coalesce(s.payment_fee_percent, 0), 'targetMarginPercent', s.target_margin_percent),
      jsonb_build_object('paymentFeePercent', v_fee, 'targetMarginPercent', v_target));
  end if;
  return jsonb_build_object('paymentFeePercent', v_fee, 'targetMarginPercent', v_target);
end $$;
revoke all on function public.set_calculation_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_calculation_settings_v1(uuid, jsonb, text) to authenticated;
