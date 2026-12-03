-- Usta's price formula (docs/USTA_SORTIMENT.md "Preis aus dem Einkaufspreis"). Owner's word of 03.11.2026: "nimm bitte 7%
-- als gebühr": Usta suggests a gross price as net cost × factor (default 3) + payment costs (default 7 %) + VAT of the
-- product, rounded up to the next ,00 / ,50 / ,90 (packages/agents/src/priceFormula.ts). Only a suggestion: the person
-- accepts each proposal by click (accept_agent_proposal_v1, unchanged).
-- * tenant_calculation_settings.price_factor (1 to 20, default 3) and price_fee_percent (0 to 30 %, default 7): the
--   formula per tenant; no row = the defaults. Separate from payment_fee_percent (the average payment fee the
--   calculation view takes off the gross price for DB I), which stays as it is.
-- * set_price_formula_v1(tenant, {"priceFactor", "priceFeePercent"}, source): owners and admins of an active tenant,
--   audited as calculation.price_formula_updated; no change writes nothing.
-- * usta_price_basis_v1(tenant): the formula and the net cost per product (food cost, empty = purchase price) for the
--   admin Worker under the caller's JWT, owners and admins only. The costs never reach the model: the Worker tells it
--   only whether a product has a cost and computes the price itself.

alter table public.tenant_calculation_settings
  add column price_factor numeric(5,2) not null default 3
    constraint tenant_calculation_settings_price_factor_check check (price_factor between 1 and 20),
  add column price_fee_percent numeric(5,2) not null default 7
    constraint tenant_calculation_settings_price_fee_check check (price_fee_percent between 0 and 30);
comment on column public.tenant_calculation_settings.price_factor is
  'Usta''s price formula: net cost × this factor (default 3). Written by set_price_formula_v1.';
comment on column public.tenant_calculation_settings.price_fee_percent is
  'Usta''s price formula: payment costs in % added after the factor, before VAT (default 7). Written by set_price_formula_v1.';

-- ---------------------------------------------------------------------------------------------
-- set_price_formula_v1(tenant, settings, source): owners and admins of an active tenant (tenant_manager_role).
-- p_settings: {"priceFactor": 1 to 20, "priceFeePercent": 0 to 30}, at most two decimals, both keys required.
-- Audited as calculation.price_formula_updated; no change writes nothing. Refusals: 'invalid price formula' (22023),
-- role 42501. Returns {"priceFactor", "priceFeePercent"}.
-- ---------------------------------------------------------------------------------------------
create function public.set_price_formula_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_factor numeric; v_fee numeric; s public.tenant_calculation_settings;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_settings) k) is distinct from array['priceFactor', 'priceFeePercent']
     or jsonb_typeof(p_settings -> 'priceFactor') <> 'number' or jsonb_typeof(p_settings -> 'priceFeePercent') <> 'number' then
    raise exception 'invalid price formula' using errcode = '22023';
  end if;
  v_factor := (p_settings ->> 'priceFactor')::numeric;
  v_fee := (p_settings ->> 'priceFeePercent')::numeric;
  if v_factor <> round(v_factor, 2) or v_factor not between 1 and 20 or v_fee <> round(v_fee, 2) or v_fee not between 0 and 30 then
    raise exception 'invalid price formula' using errcode = '22023';
  end if;
  select * into s from public.tenant_calculation_settings where tenant_id = p_tenant_id for update;
  if coalesce(s.price_factor, 3) is distinct from v_factor or coalesce(s.price_fee_percent, 7) is distinct from v_fee then
    insert into public.tenant_calculation_settings(tenant_id, price_factor, price_fee_percent, updated_at, updated_by)
    values (p_tenant_id, v_factor, v_fee, now(), auth.uid())
    on conflict (tenant_id) do update set price_factor = excluded.price_factor, price_fee_percent = excluded.price_fee_percent,
      updated_at = excluded.updated_at, updated_by = excluded.updated_by;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'calculation.price_formula_updated', p_tenant_id::text,
      jsonb_build_object('priceFactor', coalesce(s.price_factor, 3), 'priceFeePercent', coalesce(s.price_fee_percent, 7)),
      jsonb_build_object('priceFactor', v_factor, 'priceFeePercent', v_fee));
  end if;
  return jsonb_build_object('priceFactor', v_factor, 'priceFeePercent', v_fee);
end $$;
revoke all on function public.set_price_formula_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_price_formula_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- usta_price_basis_v1(tenant): for owners and admins of the tenant only (anyone else: 42501). Returns
-- {"priceFactor", "priceFeePercent", "costs": [{"productId", "costNetCents", "source": "food" | "purchase"}]}: the
-- formula (defaults 3 and 7 without a row) and, per product with a cost, the net cost the calculation view uses
-- (food cost, empty = purchase price; a menu counts only with its own food cost). Packaging is not part of it.
-- ---------------------------------------------------------------------------------------------
create function public.usta_price_basis_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Owners and admins only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'priceFactor', coalesce((select s.price_factor from public.tenant_calculation_settings s where s.tenant_id = p_tenant_id), 3),
    'priceFeePercent', coalesce((select s.price_fee_percent from public.tenant_calculation_settings s where s.tenant_id = p_tenant_id), 7),
    'costs', coalesce((select jsonb_agg(jsonb_build_object('productId', p.id,
        'costNetCents', coalesce(p.food_cost_net_cents, p.purchase_price_net_cents),
        'source', case when p.food_cost_net_cents is not null then 'food' else 'purchase' end) order by p.id)
      from public.products p
      where p.tenant_id = p_tenant_id and (p.food_cost_net_cents is not null or (p.purchase_price_net_cents is not null
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)))), '[]'::jsonb));
end $$;
revoke all on function public.usta_price_basis_v1(uuid) from public, anon, authenticated;
grant execute on function public.usta_price_basis_v1(uuid) to authenticated;
comment on function public.usta_price_basis_v1(uuid) is
  'Usta''s price formula and the net cost per product (food cost, else purchase price) for owners and admins of the tenant only.';
