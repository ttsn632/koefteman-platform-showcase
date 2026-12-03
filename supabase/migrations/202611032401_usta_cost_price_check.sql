-- Usta in Sortiment checks the price when the purchase price changes (docs/USTA_SORTIMENT.md "Preis prüfen, wenn sich
-- der Einkaufspreis ändert"). Owner's word of 04.11.2026: "ich finde man sollte es dort auch manuell eingeben können
-- und der agent soll es dann immer checken und änderungen vorschlagen dürfen, aufgrund der änderung würde sich ja dann
-- der preis ändern". When a product's purchase price (EK, products.purchase_price_net_cents) is set or changed, the
-- database computes the price of the tenant's formula (Sortiment -> Kalkulation) and, when it differs from today's gross
-- price, files ONE open Usta proposal "EK von X auf Y -> neuer Preis Z (bisher W)". Nothing changes by itself: the
-- price changes only with "Annehmen" (accept_agent_proposal_v1, unchanged), "Ablehnen" closes it. Pure calculation, no
-- model call, no AI cost.
-- * usta_formula_price(cost, tax, factor, fee): the formula of packages/agents/src/priceFormula.ts (suggestPrice) in
--   SQL, step for step: cost x factor, + fee %, + VAT, each step rounded half up to whole cents, then up to the next
--   ,00 / ,50 / ,90. Factor and fee as priceFormulaFrom (out of range = default 3 / 7). Internal.
-- * The cost is the gross EK (owner's word of 04.11.2026: the supplier bills gross and a gross EK goes into the formula
--   as given): products.purchase_price_gross_cents (new here), the gross the person typed in the product form or gave
--   Usta, stored next to the net one; only when none is stored (an EK given net) the net EK x (1 + the product's VAT),
--   rounded half up (2,00 EUR net at 7 % -> 2,14 EUR). The product's VAT rate is the one stored with it (rules: food
--   7 %, drinks 19 %, milk drinks with at least 75 % milk 7 %); only 7 or 19 are priced.
-- * The proposal is an ordinary product.update {priceCents} of the area sortiment (before {priceCents, name}): the
--   accept chain, its stale check (price changed by hand since), the role matrix (owner/admin) and the audit are those
--   of every other proposal. payload.costChange carries the numbers the card shows (the EK before and after, net and
--   gross, the calculation; the card writes the sentence); the model never sees it (usta_sortiment_read_v1 lines name
--   the price only).
-- * Each change of the EK closes the product's open EK proposal (stale, reason cost_changed) before it checks again,
--   so there is at most one per product and never one against an older EK.
-- * No proposal when Usta is off for the restaurant or the area Sortiment is off or released to nobody, for an
--   archived product, a menu (bundle), a product with its own food cost (the Kalkulation prices that, not the EK), a
--   VAT rate other than 7 / 19, a formula price outside 0,01-1.000 EUR, or an open proposal that already offers that
--   price. A failure here never blocks saving the product (warning only).
-- * An EK that comes with accepting an Usta proposal (koefteman.agent_accept, product.create / product.update with
--   costCents) is checked too: a draft row priced by the formula has that price already (or offers it as the optional
--   "Preise nach Formel übernehmen", the open proposal above), a row with a stated price gets the proposal. The EK
--   before is the proposal's (before.costCents / costGrossCents, none for a new product); while the row's gross is not
--   yet the proposal's (accept_agent_proposal_v1 of 202611032402 writes it after the steps), only the old proposal is
--   closed and the check waits for that write.
-- * Known gap: a "Fester Preis" (fixed price) row of a menu import is not recorded on the product, so a later EK change
--   of such a product gets a proposal too; "Ablehnen" keeps the fixed price.
-- An Usta proposal carries the gross EK to products.purchase_price_gross_cents on accept (202611032402).

-- ---------------------------------------------------------------------------------------------
-- The gross EK as entered
-- ---------------------------------------------------------------------------------------------
-- Internal like purchase_price_net_cents (202610101703): written by the product form and the accept of an Usta proposal
-- (table grants insert/update of authenticated, RLS of products), never readable through the Data API select (no column
-- grant), read by members through product_internal_fields_v1. Null: the EK was given net (or none is set).
alter table public.products add column purchase_price_gross_cents integer
  check (purchase_price_gross_cents is null or purchase_price_gross_cents >= 0);
comment on column public.products.purchase_price_gross_cents is
  'Internal: the purchase price (EK) gross as entered, cents; null when it was given net. purchase_price_net_cents holds the net one.';

drop function public.product_internal_fields_v1(uuid);
create function public.product_internal_fields_v1(p_tenant_id uuid)
returns table(product_id uuid,purchase_price_net_cents integer,stock_quantity numeric,minimum_stock numeric,sku text,ean text,purchase_price_gross_cents integer)
language sql stable security definer set search_path=public,pg_temp as $$
 select p.id,p.purchase_price_net_cents,p.stock_quantity,p.minimum_stock,p.sku,p.ean,p.purchase_price_gross_cents
 from public.products p
 where p.tenant_id=p_tenant_id and public.is_tenant_member(p_tenant_id)
 order by p.id
$$;
revoke all on function public.product_internal_fields_v1(uuid) from public,anon,authenticated;
grant execute on function public.product_internal_fields_v1(uuid) to authenticated;
comment on function public.product_internal_fields_v1(uuid) is
 'Internal product fields (purchase price net and gross as entered, stock, SKU, EAN) for members of the tenant only.';

-- ---------------------------------------------------------------------------------------------
-- The formula (packages/agents/src/priceFormula.ts) in SQL
-- ---------------------------------------------------------------------------------------------
-- a x b / d for non-negative integers, rounded half up (priceFormula.ts mulDiv).
create function public.usta_mul_div(a bigint, b bigint, d bigint) returns bigint
language sql immutable set search_path = public, pg_temp as $$ select (a * b * 2 + d) / (2 * d) $$;
revoke all on function public.usta_mul_div(bigint, bigint, bigint) from public, anon, authenticated, service_role;

-- The next nice price at or above cents: ending ,00 / ,50 / ,90 (priceFormula.ts roundNice).
create function public.usta_round_nice(c bigint) returns bigint
language sql immutable set search_path = public, pg_temp as $$
  select case when c % 100 = 0 then c when c % 100 <= 50 then c - c % 100 + 50 when c % 100 <= 90 then c - c % 100 + 90
    else c - c % 100 + 100 end $$;
revoke all on function public.usta_round_nice(bigint) from public, anon, authenticated, service_role;

-- {afterFactorCents, afterFeeCents, grossCents, priceCents, factor, feePercent, taxRate} for a cost in cents and the
-- product's VAT rate (7 or 19); null when unusable (priceFormula.ts suggestPrice).
create function public.usta_formula_price(p_cost_cents bigint, p_tax_rate numeric, p_factor numeric, p_fee_percent numeric) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_factor numeric := coalesce(p_factor, 3); v_fee numeric := coalesce(p_fee_percent, 7); v_a bigint; v_b bigint; v_g bigint; begin
  if p_cost_cents is null or p_cost_cents <= 0 or p_tax_rate is null or p_tax_rate not in (7, 19) then return null; end if;
  if round(v_factor * 100) not between 100 and 2000 then v_factor := 3; end if;
  if round(v_fee * 100) not between 0 and 3000 then v_fee := 7; end if;
  v_factor := round(v_factor * 100) / 100; v_fee := round(v_fee * 100) / 100;
  v_a := public.usta_mul_div(p_cost_cents, round(v_factor * 100)::bigint, 100);
  v_b := public.usta_mul_div(v_a, 10000 + round(v_fee * 100)::bigint, 10000);
  v_g := public.usta_mul_div(v_b, 100 + p_tax_rate::bigint, 100);
  return jsonb_build_object('afterFactorCents', v_a, 'afterFeeCents', v_b, 'grossCents', v_g, 'priceCents', public.usta_round_nice(v_g),
    'factor', v_factor, 'feePercent', v_fee, 'taxRate', p_tax_rate::integer);
end $$;
revoke all on function public.usta_formula_price(bigint, numeric, numeric, numeric) from public, anon, authenticated, service_role;

-- Cents as the admin writes them: "1.234,50 €" (sortimentAgentModel.ts euro).
create function public.usta_euro(p_cents bigint) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_cents < 0 then '-' else '' end
    || regexp_replace((abs(p_cents) / 100)::text, '(\d)(?=(\d{3})+$)', '\1.', 'g')
    || ',' || lpad((abs(p_cents) % 100)::text, 2, '0') || ' €' $$;
revoke all on function public.usta_euro(bigint) from public, anon, authenticated, service_role;

-- A factor or percent as the formula line writes it: "3", "2,5", "7,25" (priceFormula.ts number).
create function public.usta_number(p numeric) returns text
language sql immutable set search_path = public, pg_temp as $$
  select replace(trim(trailing '.' from trim(trailing '0' from round(p, 2)::text)), '.', ',') $$;
revoke all on function public.usta_number(numeric) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The check on every change of the purchase price
-- ---------------------------------------------------------------------------------------------
-- Whether Usta may propose in Sortiment for the restaurant at all: Usta on, the restaurant active, the area on and
-- released to at least one role with 'propose' in the matrix (owner, admin). Internal.
create function public.usta_sortiment_proposes(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenant_kitchen_agent_settings k
    join public.tenants t on t.id = k.tenant_id
    join public.tenant_usta_areas a on a.tenant_id = k.tenant_id and a.area = 'sortiment'
    where k.tenant_id = p_tenant_id and k.enabled and t.is_active and a.enabled
      and exists (select 1 from public.usta_role_matrix m where m.area = 'sortiment' and m.access = 'propose'
        and (a.released_roles is null or m.role = any(a.released_roles)))) $$;
revoke all on function public.usta_sortiment_proposes(uuid) from public, anon, authenticated, service_role;

-- AFTER INSERT / UPDATE OF purchase_price_net_cents, purchase_price_gross_cents (when one is set or changed): closes the product's open EK proposal
-- and files a new one when the formula price differs from today's price (see the head of this file).
create function public.usta_cost_price_check() returns trigger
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
      || ' + ' || (f->>'taxRate') || ' % MwSt. = ' || public.usta_euro((f->>'grossCents')::bigint) || ' → ' || public.usta_euro(v_new);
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

create trigger products_usta_cost_price_insert after insert on public.products
  for each row when (new.purchase_price_net_cents is not null)
  execute function public.usta_cost_price_check();
create trigger products_usta_cost_price_update after update of purchase_price_net_cents, purchase_price_gross_cents on public.products
  for each row when (old.purchase_price_net_cents is distinct from new.purchase_price_net_cents
    or old.purchase_price_gross_cents is distinct from new.purchase_price_gross_cents)
  execute function public.usta_cost_price_check();

comment on function public.usta_cost_price_check() is
  'Usta Sortiment: on a set or changed purchase price, one open product.update price proposal (payload.costChange) when the tenant''s formula price from the gross EK (as entered, else from the net one) differs from today''s price; never changes a price.';
