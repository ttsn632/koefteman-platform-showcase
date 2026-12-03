-- Usta in Sortiment: a gross EK the person gave Usta is kept with the product (docs/USTA_SORTIMENT.md "Einkaufspreis
-- brutto oder netto"). Owner's rule of 04.11.2026: supplier prices are gross and the formula runs on the gross EK. The
-- Worker's draft (packages/agents/src/menuDraft.ts) turns a gross EK into the net costCents; it now stores the gross one
-- next to it:
-- * product.create may carry payload.costGrossCents, product.update payload.changes.costGrossCents (cents, 1–100.000),
--   only together with costCents. A change keeps the EK when the net one or the gross one differs from the stored EK
--   (a product saved net before gets its gross), with before.costGrossCents (the stored gross): a gross changed by hand
--   since makes the proposal stale on accept, as a changed net EK does.
-- * usta_price_basis_v1 also returns the stored gross (costGrossCents) of a purchase price, so the draft proposes a
--   gross the product does not have yet.
-- * "Annehmen" writes products.purchase_price_gross_cents (202611032401) together with the net EK: the gross given, or
--   null when the EK came net, so a stored gross never belongs to an older net EK. The price check of 202611032401
--   then reads the gross as entered (no rounding back from the net one).
-- The checks and the accept of 202611031901 stay as they are under their own names (rename and wrap); the functions
-- here take costGrossCents out, run them, and add it back. Everything they check (koefteman.agent_accept, the role
-- matrix of 202611031801 with the owner-only delete, allergens, the cost and formula bundle, the description choice,
-- the stale check of costCents) is unchanged.

alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_description_checked;
revoke all on function public.agent_proposal_description_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); c jsonb; v_gross integer; v_out jsonb;
  v_hint text; prod public.products; begin
  c := case when k = 'product.create' and jsonb_typeof(p) = 'object' then p
    when k = 'product.update' and jsonb_typeof(p) = 'object' and jsonb_typeof(p->'changes') = 'object' then p->'changes' end;
  if c ? 'costGrossCents' then
    if not (c ? 'costCents') then
      raise exception 'A gross EK comes with its net one' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    v_gross := public.agent_price(c->'costGrossCents', false);
  end if;
  if k = 'product.create' and v_gross is not null then
    v_out := public.agent_proposal_description_checked(p_tenant_id, jsonb_set(p_proposal, '{payload}', p - 'costGrossCents'),
      p_categories, p_products, p_restored, p_leaving);
    return jsonb_set(v_out, '{payload,costGrossCents}', to_jsonb(v_gross));
  end if;
  if k <> 'product.update' or not (c ? 'costCents') then
    return public.agent_proposal_description_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
  end if;
  -- A change of the EK: the checks of 202611031401; a gross that differs from the stored one is a change even when the
  -- net EK stays. before.costGrossCents: the stored gross, for the stale check on accept.
  begin
    v_out := public.agent_proposal_description_checked(p_tenant_id, jsonb_set(p_proposal, '{payload,changes}', c - 'costGrossCents'),
      p_categories, p_products, p_restored, p_leaving);
  exception when sqlstate '22023' then
    get stacked diagnostics v_hint = pg_exception_hint;
    if v_hint is distinct from 'no_change' then raise; end if;
  end;
  select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
  if not coalesce((v_out #> '{payload,changes}') ? 'costCents', false) then
    if v_gross is null or v_gross is not distinct from prod.purchase_price_gross_cents then
      if v_out is null then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
      return v_out;
    end if;
    if v_out is null then
      if prod.archived_at is not null then raise exception 'Archived' using errcode = '22023', hint = 'product_archived'; end if;
      v_out := jsonb_build_object('kind', k, 'target', prod.id, 'before', jsonb_build_object('name', prod.name),
        'payload', jsonb_build_object('productId', prod.id, 'changes', '{}'::jsonb));
    end if;
    v_out := jsonb_set(jsonb_set(v_out, '{payload,changes,costCents}', to_jsonb(prod.purchase_price_net_cents)),
      '{before,costCents}', to_jsonb(prod.purchase_price_net_cents));
  end if;
  v_out := jsonb_set(v_out, '{before,costGrossCents}', coalesce(to_jsonb(prod.purchase_price_gross_cents), 'null'::jsonb));
  if v_gross is not null then v_out := jsonb_set(v_out, '{payload,changes,costGrossCents}', to_jsonb(v_gross)); end if;
  return v_out;
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

alter function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) rename to agent_accept_proposal_description;
comment on function public.agent_accept_proposal_description(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'The accept of 202611031901 and 202611032001 (coming soon), run by accept_agent_proposal_v1 (which adds the gross EK of 202611032402).';

-- "Annehmen": as 202611031901 and 202611032001 (coming soon); an accepted product.create / product.update with costCents also writes the gross EK
-- (costGrossCents, else null) as the product form does. SECURITY INVOKER as before: every catalog write runs as the caller.
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null, p_allergen_choice jsonb default null, p_short_description boolean default false) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_res jsonb; v public.agent_proposals; v_cost jsonb; v_gross integer; o jsonb; begin
  -- The stored gross EK changed since the proposal (the product form): stale, as 202611031401 does for the net EK.
  select * into v from public.agent_proposals a where a.id = p_proposal_id and a.tenant_id = p_tenant_id;
  if v.status = 'proposed' and v.kind = 'product.update' and v.before ? 'costGrossCents' then
    select f.purchase_price_gross_cents into v_gross from public.product_internal_fields_v1(p_tenant_id) f where f.product_id = v.target_id;
    if (v.before->>'costGrossCents')::integer is distinct from v_gross then
      perform set_config('koefteman.agent_accept', p_proposal_id::text, true);
      o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
      if o->>'status' <> 'open' then return o; end if;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', v.target_id::text, null, null, jsonb_build_object('reason', 'changed_since'));
    end if;
  end if;
  v_res := public.agent_accept_proposal_description(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice, p_allergen_choice, p_short_description);
  if v_res->>'status' = 'accepted' then
    select * into v from public.agent_proposals a where a.id = p_proposal_id and a.tenant_id = p_tenant_id;
    v_cost := case v.kind when 'product.create' then v.payload when 'product.update' then v.payload->'changes' end;
    if v_cost ? 'costCents' then
      update public.products set purchase_price_gross_cents = (v_cost->>'costGrossCents')::integer
        where tenant_id = p_tenant_id and id = case when v.kind = 'product.create' then (v.result->>'productId')::uuid else v.target_id end;
    end if;
  end if;
  return v_res;
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; p_allergen_choice: {"include": [letters]} the uncertain allergens of a list line that count; p_short_description: take the description without the part that seems to carry allergen information (payload.allergenHint.short); costCents / costGrossCents: the net EK and the gross one as given (null when given net).';

-- usta_price_basis_v1 of 202611030801 plus costGrossCents (the stored gross EK of a purchase price, else null).
create or replace function public.usta_price_basis_v1(p_tenant_id uuid) returns jsonb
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
        'source', case when p.food_cost_net_cents is not null then 'food' else 'purchase' end,
        'costGrossCents', case when p.food_cost_net_cents is null then p.purchase_price_gross_cents end) order by p.id)
      from public.products p
      where p.tenant_id = p_tenant_id and (p.food_cost_net_cents is not null or (p.purchase_price_net_cents is not null
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)))), '[]'::jsonb));
end $$;
revoke all on function public.usta_price_basis_v1(uuid) from public, anon, authenticated;
grant execute on function public.usta_price_basis_v1(uuid) to authenticated;
comment on function public.usta_price_basis_v1(uuid) is
  'Usta''s price formula and the net cost per product (food cost, else purchase price, with its stored gross) for owners and admins of the tenant only.';
