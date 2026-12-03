-- Usta in Sortiment: "Preise nach Formel übernehmen" (docs/USTA_SORTIMENT.md "Bestehende Produkte ergänzen"). A table
-- pasted again for products that exist fills in description and EK and only the prices the table states; everything
-- the EK formula gives for such a product is ONE optional proposal, accepted or rejected as a whole in one transaction:
-- * product.update with changes.sizes {group, items: [{name, priceCents}]} (gross prices of the sizes, absolute): the
--   formula base price of a product whose size group the same draft creates against the kept price; on accept the
--   base price is set and the size surcharges of that group are recomputed against it, so each size keeps its price.
--   Waits for the size group (hint sizes_pending).
-- * option_group.create with basePriceCents (and baseFromFormula when that base comes from the formula): a size group
--   whose sizes come from the formula, created together with the base price it is computed against. A stated base the
--   main batch changes is accepted first (hint base_pending); a price changed by hand since makes it stale.
-- The checks and the accept of 202611031401 stay as they are under their own names; the functions here take the bundle
-- fields out, run them, and add the rest. No table changes.

alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_kinds_checked;
revoke all on function public.agent_proposal_kinds_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_out jsonb; v_sizes jsonb;
  v_items jsonb := '[]'::jsonb; v_item jsonb; v_name text; v_group text; v_base integer; prod public.products; begin
  if k = 'product.update' and jsonb_typeof(p) = 'object' and jsonb_typeof(p->'changes') = 'object' and p->'changes' ? 'sizes' then
    v_sizes := p->'changes'->'sizes';
    v_group := public.agent_clean_name(v_sizes->>'group', 80);
    if jsonb_typeof(v_sizes) is distinct from 'object' or v_group is null or not (p->'changes' ? 'priceCents')
       or jsonb_typeof(v_sizes->'items') is distinct from 'array' or jsonb_array_length(v_sizes->'items') not between 2 and 30 then
      raise exception 'Invalid sizes' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    for v_item in select value from jsonb_array_elements(v_sizes->'items') loop
      v_name := public.agent_clean_name(v_item->>'name', 120);
      if v_name is null then raise exception 'Invalid size' using errcode = '22023', hint = 'invalid_proposal'; end if;
      v_items := v_items || jsonb_build_array(jsonb_build_object('name', v_name, 'priceCents', public.agent_price(v_item->'priceCents', false)));
    end loop;
    v_out := public.agent_proposal_kinds_checked(p_tenant_id, jsonb_set(p_proposal, '{payload,changes}', (p->'changes') - 'sizes'),
      p_categories, p_products, p_restored, p_leaving);
    return jsonb_set(v_out, '{payload,changes,sizes}', jsonb_build_object('group', v_group, 'items', v_items));
  end if;
  if k = 'option_group.create' and jsonb_typeof(p) = 'object' and p ? 'basePriceCents' then
    v_base := public.agent_price(p->'basePriceCents', false);
    if jsonb_typeof(p->'productIds') is distinct from 'array' or jsonb_array_length(p->'productIds') <> 1 or p ? 'productNames' then
      raise exception 'A base price belongs to one product' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    v_out := public.agent_proposal_kinds_checked(p_tenant_id, jsonb_set(p_proposal, '{payload}', p - 'basePriceCents' - 'baseFromFormula'),
      p_categories, p_products, p_restored, p_leaving);
    select * into prod from public.products x where x.tenant_id = p_tenant_id and x.id = (v_out->'payload'->'productIds'->>0)::uuid;
    if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
    return jsonb_set(jsonb_set(v_out, '{payload}', (v_out->'payload') || jsonb_build_object('basePriceCents', v_base)
        || case when (p->>'baseFromFormula') = 'true' then jsonb_build_object('baseFromFormula', true) else '{}'::jsonb end),
      '{before}', jsonb_build_object('name', prod.name, 'priceCents', coalesce(prod.selling_price_gross_cents, prod.price_cents)));
  end if;
  return public.agent_proposal_kinds_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

alter function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) rename to agent_accept_proposal_steps;
comment on function public.agent_accept_proposal_steps(uuid, uuid, numeric, jsonb) is
  'The accept of 202611031401, run only by accept_agent_proposal_v1 (which adds the formula bundle of 202611031402).';

-- Opens a proposal for accept (202611022101), now only for accept_agent_proposal_v1: it marks the proposal it accepts
-- (koefteman.agent_accept). The steps run as the caller (SECURITY INVOKER), so the caller keeps EXECUTE on them; a
-- direct call is refused here, so a formula bundle is never accepted in pieces.
create or replace function public.agent_proposal_open(p_tenant_id uuid, p_proposal_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); v public.agent_proposals; begin
  if coalesce(current_setting('koefteman.agent_accept', true), '') <> p_proposal_id::text then
    raise exception 'Accept through accept_agent_proposal_v1' using errcode = '42501', hint = 'forbidden';
  end if;
  select * into v from public.agent_proposals where id = p_proposal_id and tenant_id = p_tenant_id for update;
  if v.id is null then raise exception 'Proposal not found' using errcode = 'P0002', hint = 'proposal_not_found'; end if;
  if v.status = 'proposed' and v.expires_at <= now() then
    update public.agent_proposals set status = 'expired', decided_at = now(), result = jsonb_build_object('reason', 'expired')
      where id = v.id returning * into v;
  end if;
  if v.status <> 'proposed' then
    return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', false, 'result', v.result);
  end if;
  perform set_config('koefteman.agent_proposal_open', v.id::text || ':' || auth.uid()::text, true);
  return jsonb_build_object('proposalId', v.id, 'status', 'open', 'role', v_role, 'kind', v.kind, 'targetId', v.target_id,
    'payload', v.payload, 'before', v.before, 'batchId', v.batch_id);
end $$;
revoke all on function public.agent_proposal_open(uuid, uuid) from public, anon;
grant execute on function public.agent_proposal_open(uuid, uuid) to authenticated;

-- "Annehmen": as 202611031401, a formula bundle as a whole. SECURITY INVOKER as before: every catalog write runs as the
-- caller.
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_res jsonb; v_cur integer; v_tax numeric; v_base integer; v_group uuid; v_item jsonb; begin
  perform set_config('koefteman.agent_accept', p_proposal_id::text, true);
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  p := o->'payload'; b := o->'before';
  if o->>'kind' = 'option_group.create' and p ? 'basePriceCents' then
    v_base := (p->>'basePriceCents')::integer;
    select coalesce(x.selling_price_gross_cents, x.price_cents), x.tax_rate into v_cur, v_tax from public.products x
      where x.tenant_id = p_tenant_id and x.id = (p->'productIds'->>0)::uuid for update;
    if v_cur is not null and v_cur <> v_base then
      if v_cur is distinct from (b->>'priceCents')::integer then
        return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', '', null, null, jsonb_build_object('reason', 'changed_since'));
      end if;
      if (p->>'baseFromFormula') is distinct from 'true' then
        raise exception 'Accept the product first' using errcode = '22023', hint = 'base_pending';
      end if;
    end if;
    v_res := public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
    if v_res->>'status' = 'accepted' and v_cur <> v_base then
      -- As the editor: gross is the price; net from the product's VAT rate.
      update public.products set price_cents = v_base, selling_price_gross_cents = v_base, selling_price_net_cents = round(v_base / (1 + v_tax / 100))
        where tenant_id = p_tenant_id and id = (p->'productIds'->>0)::uuid;
    end if;
    return v_res;
  end if;
  if o->>'kind' = 'product.update' and p->'changes' ? 'sizes' then
    select g.id into v_group from public.product_option_groups g
      join public.product_option_group_products gp on gp.group_id = g.id and gp.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.kind = 'options' and lower(g.name) = lower(p->'changes'->'sizes'->>'group')
        and gp.product_id = (o->>'targetId')::uuid limit 1;
    if v_group is null then raise exception 'Accept the sizes first' using errcode = '22023', hint = 'sizes_pending'; end if;
    v_res := public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
    if v_res->>'status' = 'accepted' then
      v_base := (p->'changes'->>'priceCents')::integer;
      for v_item in select value from jsonb_array_elements(p->'changes'->'sizes'->'items') loop
        update public.product_option_group_items i set price_override_cents = greatest((v_item->>'priceCents')::integer - v_base, 0)
          from public.products x
          where i.tenant_id = p_tenant_id and i.group_id = v_group and x.tenant_id = p_tenant_id and x.id = i.linked_product_id
            and lower(x.name) = lower(v_item->>'name');
      end loop;
    end if;
    return v_res;
  end if;
  return public.agent_accept_proposal_steps(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice);
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; costCents: the net purchase price; a formula bundle (changes.sizes, basePriceCents) as a whole.';
