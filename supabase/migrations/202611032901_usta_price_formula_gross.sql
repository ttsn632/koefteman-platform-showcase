-- Usta's price formula counted the VAT twice (owner's finding of 04.11.2026: the purchase price is gross, incl. VAT, and
-- the formula did EK brutto x 3 x 1,07 x (1 + VAT)). Owner's order: "nein ändere nur die formel alles andere mache ich".
-- Correct: selling price gross = EK brutto x factor x (1 + payment costs), rounded up as before to ,00 / ,50 / ,90
-- (= EK netto x factor x (1 + fee) x (1 + VAT)). The same formula as packages/agents/src/priceFormula.ts suggestPrice.
-- Only the arithmetic changes, nothing else:
-- * usta_formula_price(cost, tax, factor, fee): the cost is the gross EK; cost x factor, + fee %, each step rounded half
--   up to whole cents, then up to the next ,00 / ,50 / ,90; no VAT added. Same signature, same keys (grossCents is now
--   the price before rounding, = afterFeeCents); the VAT rate is still required (7 or 19), as before.
-- * usta_cost_price_check() (the price check when the EK changes, 202611032401): unchanged but for the calculation line,
--   which no longer shows a "+ VAT" step ("EK brutto 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €").
-- This migration changes no product and no price, files no proposal and recalculates nothing: open proposals stay as
-- they are; the new formula applies to the next change of an EK (supabase/tests/usta_cost_price, CP-00b).

-- {afterFactorCents, afterFeeCents, grossCents, priceCents, factor, feePercent, taxRate} for a gross cost in cents and the
-- product's VAT rate (7 or 19); null when unusable (priceFormula.ts suggestPrice with a gross cost).
create or replace function public.usta_formula_price(p_cost_cents bigint, p_tax_rate numeric, p_factor numeric, p_fee_percent numeric) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_factor numeric := coalesce(p_factor, 3); v_fee numeric := coalesce(p_fee_percent, 7); v_a bigint; v_b bigint; begin
  if p_cost_cents is null or p_cost_cents <= 0 or p_tax_rate is null or p_tax_rate not in (7, 19) then return null; end if;
  if round(v_factor * 100) not between 100 and 2000 then v_factor := 3; end if;
  if round(v_fee * 100) not between 0 and 3000 then v_fee := 7; end if;
  v_factor := round(v_factor * 100) / 100; v_fee := round(v_fee * 100) / 100;
  v_a := public.usta_mul_div(p_cost_cents, round(v_factor * 100)::bigint, 100);
  v_b := public.usta_mul_div(v_a, 10000 + round(v_fee * 100)::bigint, 10000);
  return jsonb_build_object('afterFactorCents', v_a, 'afterFeeCents', v_b, 'grossCents', v_b, 'priceCents', public.usta_round_nice(v_b),
    'factor', v_factor, 'feePercent', v_fee, 'taxRate', p_tax_rate::integer);
end $$;
revoke all on function public.usta_formula_price(bigint, numeric, numeric, numeric) from public, anon, authenticated, service_role;

-- AFTER INSERT / UPDATE OF purchase_price_net_cents, purchase_price_gross_cents (202611032401): as there, only the
-- calculation line without the VAT step.
create or replace function public.usta_cost_price_check() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old integer := case when tg_op = 'UPDATE' then old.purchase_price_net_cents end;
  v_old_tax numeric := case when tg_op = 'UPDATE' then old.tax_rate else new.tax_rate end;
  v_old_stored integer := case when tg_op = 'UPDATE' then old.purchase_price_gross_cents end;
  v_price integer := coalesce(new.selling_price_gross_cents, new.price_cents); v_cost bigint; v_old_gross bigint;
  v_factor numeric; v_fee numeric; f jsonb; v_new integer; v_line text; acc public.agent_proposals; c jsonb; begin
  begin
    update public.agent_proposals set status = 'stale', decided_at = now(), result = jsonb_build_object('reason', 'cost_changed')
      where tenant_id = new.tenant_id and target_id = new.id and kind = 'product.update' and status = 'proposed' and payload ? 'costChange';
    select * into acc from public.agent_proposals a
      where a.tenant_id = new.tenant_id and a.id = nullif(current_setting('koefteman.agent_accept', true), '')::uuid;
    c := case acc.kind when 'product.create' then acc.payload when 'product.update' then acc.payload->'changes' end;
    if c ? 'costCents' then
      if new.purchase_price_gross_cents is distinct from (c->>'costGrossCents')::integer then return null; end if;
      v_old := case when acc.kind = 'product.update' then (acc.before->>'costCents')::integer end;
      v_old_stored := case when acc.kind = 'product.update' then (acc.before->>'costGrossCents')::integer end;
    end if;
    if coalesce(new.purchase_price_net_cents, 0) <= 0 or new.archived_at is not null or new.food_cost_net_cents is not null
       or new.tax_rate not in (7, 19)
       or exists (select 1 from public.product_bundles b where b.tenant_id = new.tenant_id and b.product_id = new.id)
       or not public.usta_sortiment_proposes(new.tenant_id) then
      return null;
    end if;
    select s.price_factor, s.price_fee_percent into v_factor, v_fee from public.tenant_calculation_settings s where s.tenant_id = new.tenant_id;
    v_cost := coalesce(new.purchase_price_gross_cents, public.usta_mul_div(new.purchase_price_net_cents, 100 + new.tax_rate::bigint, 100));
    f := public.usta_formula_price(v_cost, new.tax_rate, v_factor, v_fee);
    v_new := (f->>'priceCents')::integer;
    if v_new is null or v_new not between 1 and 100000 or v_new = v_price then return null; end if;
    if exists (select 1 from public.agent_proposals a where a.tenant_id = new.tenant_id and a.target_id = new.id and a.status = 'proposed'
        and a.expires_at > now() and a.kind = 'product.update' and a.payload->'changes'->>'priceCents' = v_new::text) then
      return null;
    end if;
    if v_old is not null and v_old > 0 then
      v_old_gross := coalesce(v_old_stored, case when v_old_tax in (7, 19) then public.usta_mul_div(v_old, 100 + v_old_tax::bigint, 100) end);
    end if;
    v_line := 'EK brutto ' || public.usta_euro(v_cost) || ' × ' || public.usta_number((f->>'factor')::numeric) || ' = ' || public.usta_euro((f->>'afterFactorCents')::bigint)
      || case when (f->>'feePercent')::numeric <> 0 then ' + ' || public.usta_number((f->>'feePercent')::numeric) || ' % = ' || public.usta_euro((f->>'afterFeeCents')::bigint) else '' end
      || ' → ' || public.usta_euro(v_new);
    insert into public.agent_proposals(tenant_id, area, kind, target_id, payload, before, batch_id, requested_by)
    values (new.tenant_id, 'sortiment', 'product.update', new.id,
      jsonb_build_object('productId', new.id, 'changes', jsonb_build_object('priceCents', v_new),
        'costChange', jsonb_strip_nulls(jsonb_build_object('fromCents', v_old, 'toCents', new.purchase_price_net_cents,
          'fromGrossCents', v_old_gross, 'toGrossCents', v_cost, 'taxRate', new.tax_rate::integer,
          'factor', f->'factor', 'feePercent', f->'feePercent', 'calculation', v_line))),
      jsonb_build_object('priceCents', v_price, 'name', new.name), gen_random_uuid(),
      (select u.id from auth.users u where u.id = auth.uid()));
  exception when others then
    raise warning 'usta_cost_price_check: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end $$;
revoke all on function public.usta_cost_price_check() from public, anon, authenticated, service_role;

comment on column public.tenant_calculation_settings.price_factor is
  'Usta''s price formula: gross cost (a net cost made gross first) × this factor (default 3). Written by set_price_formula_v1.';
comment on column public.tenant_calculation_settings.price_fee_percent is
  'Usta''s price formula: payment costs in % added after the factor; no VAT is added afterwards (default 7). Written by set_price_formula_v1.';
