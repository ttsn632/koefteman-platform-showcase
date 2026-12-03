-- Usta in Sortiment reads the Pfand (deposit, 202611032301; docs/USTA_SORTIMENT.md "Pfand"): a column "Pfand" of a
-- menu table (or a deposit the person names for one product) becomes part of the product's proposal, and accepting it
-- sets the product's deposit like the product editor's field "Pfand (€)":
-- * product.create may carry depositCents (cents, 1–10.000; 0 is left out): the new product gets it.
-- * product.update may change depositCents (0–10.000; 0 removes the deposit); before.depositCents is the product's
--   deposit when proposed, and a deposit changed since makes the proposal "Nicht mehr aktuell" on accept, as for the
--   other fields. A proposal may change only the deposit.
-- The deposit is never a price or a purchase price (EK): the price formula and the costs do not see it.
-- The checks and the accept that are current when this migration runs stay as they are under their own names
-- (agent_proposal_before_deposit_checked, agent_accept_proposal_before_deposit) with every gate they carry
-- (koefteman.agent_accept, the usta_area_role matrix and the owner-only delete in agent_proposal_open, allergens, cost
-- and formula bundle, description choice, "Bald verfügbar" of 202611032001, and in production also the gross EK of
-- 202611032402); the new outer functions take depositCents out, run them, and add it back. Order: production applies
-- this after 202611032401/2402/2501 (already live), so the deposit layer wraps 202611032402; a fresh database applies it
-- before them, and 202611032402 wraps the deposit layer under its own names (agent_proposal_description_checked,
-- agent_accept_proposal_description). Either way every layer runs once. usta_sortiment_read_v1 names each product's
-- deposit (only 202611032001 and this migration define it).
-- No table changes.

-- ---------------------------------------------------------------------------------------------
-- The read model (202611032001) with each product's depositCents.
-- ---------------------------------------------------------------------------------------------
create or replace function public.usta_sortiment_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); begin
  return jsonb_build_object(
    'role', v_role,
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'isActive', c.is_active) order by c.sort_order, c.name)
      from public.categories c where c.tenant_id = p_tenant_id), '[]'::jsonb),
    'productCount', (select count(*) from public.products x where x.tenant_id = p_tenant_id),
    'products', coalesce((select jsonb_agg(j order by a, s, n) from (
      select x.archived_at is not null a, x.sort_order s, x.name n, jsonb_build_object('id', x.id, 'name', x.name, 'slug', x.slug, 'categoryId', x.category_id,
        'priceCents', coalesce(x.selling_price_gross_cents, x.price_cents), 'taxRate', x.tax_rate, 'description', x.description,
        'isAvailable', x.is_available, 'isSoldOut', x.is_sold_out, 'isArchived', x.archived_at is not null, 'depositCents', x.deposit_cents,
        'comingSoon', public.product_is_coming_soon(x.tenant_id, x.coming_soon, x.available_from), 'availableFrom', x.available_from,
        'isOption', exists (select 1 from public.product_option_group_items i join public.product_option_groups g on g.id = i.group_id
          where i.tenant_id = x.tenant_id and i.linked_product_id = x.id and i.is_active and g.is_active and g.kind = 'options'),
        'isMenu', exists (select 1 from public.product_bundles pb where pb.tenant_id = x.tenant_id and pb.product_id = x.id),
        'foodInfo', exists (select 1 from public.food_declarations f where f.tenant_id = x.tenant_id and f.product_id = x.id)) j
      from public.products x where x.tenant_id = p_tenant_id order by x.archived_at is not null, x.sort_order, x.name limit 300) q), '[]'::jsonb),
    'optionGroups', coalesce((select jsonb_agg(g.name order by g.sort_order, g.name) from (select g.name, g.sort_order from public.product_option_groups g
      where g.tenant_id = p_tenant_id and g.kind = 'options' order by g.sort_order, g.name limit 100) g), '[]'::jsonb),
    'openProposals', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'targetId', a.target_id, 'payload', a.payload)
      order by a.created_at desc) from (select * from public.agent_proposals a where a.tenant_id = p_tenant_id and a.status = 'proposed'
        and a.expires_at > now() order by a.created_at desc limit 40) a), '[]'::jsonb));
end $$;
revoke all on function public.usta_sortiment_read_v1(uuid) from public, anon;
grant execute on function public.usta_sortiment_read_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The checks: depositCents out, the rest as before (202611032001), depositCents back in.
-- ---------------------------------------------------------------------------------------------
alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) rename to agent_proposal_before_deposit_checked;
revoke all on function public.agent_proposal_before_deposit_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- A deposit in cents (0–10.000, whole cents) or 22023 invalid_deposit.
create function public.agent_deposit(p_value jsonb) returns integer
language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if jsonb_typeof(p_value) is distinct from 'number' or (p_value #>> '{}') !~ '^[0-9]{1,5}$' or (p_value #>> '{}')::integer > 10000 then
    raise exception 'Invalid deposit' using errcode = '22023', hint = 'invalid_deposit';
  end if;
  return (p_value #>> '{}')::integer;
end $$;
revoke all on function public.agent_deposit(jsonb) from public, anon, authenticated;

create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_deposit integer; v_out jsonb;
  prod public.products; v_hint text; begin
  if k = 'product.create' and jsonb_typeof(p) = 'object' and p ? 'depositCents' then
    v_deposit := public.agent_deposit(p->'depositCents');
    v_out := public.agent_proposal_before_deposit_checked(p_tenant_id, jsonb_set(p_proposal, '{payload}', p - 'depositCents'),
      p_categories, p_products, p_restored, p_leaving);
    if v_deposit = 0 then return v_out; end if;
    return jsonb_set(v_out, '{payload,depositCents}', to_jsonb(v_deposit));
  end if;
  if k = 'product.update' and jsonb_typeof(p) = 'object' and jsonb_typeof(p->'changes') = 'object' and p->'changes' ? 'depositCents' then
    v_deposit := public.agent_deposit(p->'changes'->'depositCents');
    select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
    if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
    -- The other changes as before; "nothing changes" there is fine when the deposit does.
    if (p->'changes') - 'depositCents' <> '{}'::jsonb then
      begin
        v_out := public.agent_proposal_before_deposit_checked(p_tenant_id, jsonb_set(p_proposal, '{payload,changes}', (p->'changes') - 'depositCents'),
          p_categories, p_products, p_restored, p_leaving);
      exception when sqlstate '22023' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if v_hint is distinct from 'no_change' then raise; end if;
      end;
    end if;
    if v_deposit = prod.deposit_cents then
      if v_out is null then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
      return v_out;
    end if;
    if v_out is null then
      if prod.archived_at is not null then raise exception 'Archived' using errcode = '22023', hint = 'product_archived'; end if;
      v_out := jsonb_build_object('kind', k, 'target', prod.id, 'before', jsonb_build_object('name', prod.name),
        'payload', jsonb_build_object('productId', prod.id, 'changes', '{}'::jsonb));
    end if;
    return jsonb_set(jsonb_set(v_out, '{payload,changes,depositCents}', to_jsonb(v_deposit)),
      '{before,depositCents}', to_jsonb(prod.deposit_cents));
  end if;
  return public.agent_proposal_before_deposit_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored, p_leaving);
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Annehmen": as 202611032001, plus the deposit.
-- ---------------------------------------------------------------------------------------------
alter function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) rename to agent_accept_proposal_before_deposit;
comment on function public.agent_accept_proposal_before_deposit(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'The accept of 202611032001, run by accept_agent_proposal_v1 (which adds the deposit of 202611032302).';

-- SECURITY INVOKER as before: every catalog write runs as the caller (the deposit as the product editor writes it).
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null, p_allergen_choice jsonb default null, p_short_description boolean default false) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; v_deposit integer; v_res jsonb; v_cur integer; v_product uuid; begin
  perform set_config('koefteman.agent_accept', p_proposal_id::text, true);
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  p := o->'payload';
  v_deposit := case when o->>'kind' = 'product.create' then (p->>'depositCents')::integer
    when o->>'kind' = 'product.update' then (p->'changes'->>'depositCents')::integer end;
  if v_deposit is null then
    return public.agent_accept_proposal_before_deposit(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice, p_allergen_choice, p_short_description);
  end if;
  if o->>'kind' = 'product.update' then
    select x.deposit_cents into v_cur from public.products x where x.tenant_id = p_tenant_id and x.id = (o->>'targetId')::uuid for update;
    -- The deposit changed by hand since: the person decides again.
    if v_cur is not null and v_cur is distinct from (o->'before'->>'depositCents')::integer then
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', coalesce(o->>'targetId', ''), null, null,
        jsonb_build_object('reason', 'changed_since'));
    end if;
  end if;
  v_res := public.agent_accept_proposal_before_deposit(p_tenant_id, p_proposal_id, p_tax_rate, p_category_choice, p_allergen_choice, p_short_description);
  if v_res->>'status' = 'accepted' then
    v_product := case when o->>'kind' = 'product.create' then (v_res->'result'->>'productId')::uuid else (o->>'targetId')::uuid end;
    -- As the product editor's "Pfand (€)".
    update public.products set deposit_cents = v_deposit where tenant_id = p_tenant_id and id = v_product;
  end if;
  return v_res;
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb, jsonb, boolean) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; p_allergen_choice: {"include": [letters]} the uncertain allergens of a list line that count; p_short_description: take the description without the part that seems to carry allergen information (payload.allergenHint.short); product.coming_soon: the switch "Bald verfügbar" and its day; depositCents: the product''s Pfand (products.deposit_cents).';
