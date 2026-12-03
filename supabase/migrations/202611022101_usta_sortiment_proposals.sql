-- Usta im Sortiment und Vorschläge (docs/USTA_SORTIMENT.md). Owner's word of 02.11.2026: "es gibt eine komplett neue
-- speisekarte … ich will sie aber über usta anlegen". Slice S1: Usta answers in Sortiment (owners and admins only) and
-- proposes catalog changes; a proposal is stored and runs only on the signed-in person's click, through the same table
-- writes, policies and triggers as the manual editor, audited with source 'ai'. Nothing is ever deleted.
--
-- * tenant_kitchen_agent_settings.sortiment_released_roles: the release of the area Sortiment, separate from the
--   orders release (released_roles); only owner and admin can be released. The restaurant's switch (enabled), the
--   platform's model switch and the daily budget stay the same. Platform-managed: set_usta_sortiment_v1 (service role /
--   SQL editor), audited in platform_audit_events ('usta.sortiment_set'). Köfteman (slug koefteman) gets owner and
--   admin here only when its kitchen switch is on already; every other restaurant stays off.
-- * usta_sortiment_access_v1: what the admin and the Worker ask under the caller's JWT; usta_sortiment_role: the
--   internal gate (agent_off / role_not_released), checked again by every read and every accept.
-- * usta_sortiment_read_v1: the agent's read model of the catalog under the caller's JWT: categories (name, active)
--   and products (name, category, gross price, VAT rate, description, in the shop, sold out, menu, allergen info given
--   yes/no) plus the open proposals. Ids are for the Worker; they never reach the model.
-- * agent_proposals: one row per proposal (tenant, area, kind, target, payload, before-value snapshot, status
--   proposed/accepted/rejected/expired/stale, the agent, who asked, who decided, times, result). Members read nothing
--   but owners and admins of the restaurant (RLS); nobody writes through the Data API.
-- * record_agent_proposals_v1 (service role only: a person cannot forge an AI proposal): validates every proposal again
--   and takes the before-value from the database.
-- * accept_agent_proposal_v1 (SECURITY INVOKER, the caller's JWT): runs the change as the manual editor does, as the
--   caller (the products/categories policies, column grants and every trigger apply: HelloCash sync, menu-not-in-shop,
--   option sources, cost/image guards), refuses when the switch is off, the role not released, the proposal decided,
--   expired (7 days) or stale (the before-value changed), and audits it in tenant_admin_audit_events with source 'ai'.
--   Its bookkeeping helpers (agent_proposal_open / agent_proposal_settle) are SECURITY DEFINER; settle works only inside
--   the same transaction right after open of the same proposal, so it cannot be called on its own through the Data API.
-- * reject_agent_proposal_v1: changes nothing in the catalog; owners and admins, also with the agent off.
-- Kinds: category.create, product.create, product.update (price, description), product.listing (in the shop on/off, the
-- switch "Im Shop"). Nothing is ever deleted; a real "archivieren" (gone from the product list, restorable) comes with
-- its own archived state in a later slice. Allergen and additive information is never part of a proposal.
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Release of the area Sortiment (platform-managed)
-- ---------------------------------------------------------------------------------------------
alter table public.tenant_kitchen_agent_settings
  add column sortiment_released_roles public.user_role[] not null default '{}'
    check (sortiment_released_roles <@ '{owner,admin}'::public.user_role[]);
comment on column public.tenant_kitchen_agent_settings.sortiment_released_roles is
  'Roles Usta may answer and propose for in Sortiment (owner, admin only). Written by set_usta_sortiment_v1 only.';

-- The operator's release of Sortiment (service role or SQL editor). Keeps the switch, the orders roles and the budget as
-- they are (a restaurant without a row gets one, switched off). Audited in platform_audit_events.
create function public.set_usta_sortiment_v1(p_tenant_id uuid, p_released_roles public.user_role[], p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_kitchen_agent_settings; v_new public.tenant_kitchen_agent_settings; v_roles public.user_role[]; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if p_released_roles is null or array_position(p_released_roles, null) is not null
     or not (p_released_roles <@ '{owner,admin}'::public.user_role[]) then
    raise exception 'Only owner and admin can be released for Sortiment' using errcode = '22023', hint = 'invalid_settings';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  v_roles := (select coalesce(array_agg(distinct r order by r), '{}') from unnest(p_released_roles) r);
  select * into v_old from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id for update;
  insert into public.tenant_kitchen_agent_settings(tenant_id, sortiment_released_roles, updated_at, updated_by)
  values (p_tenant_id, v_roles, now(), trim(p_actor))
  on conflict (tenant_id) do update set sortiment_released_roles = excluded.sortiment_released_roles,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'usta.sortiment_set',
    case when v_old.tenant_id is null then null
      else jsonb_build_object('tenantId', p_tenant_id, 'sortimentReleasedRoles', to_jsonb(v_old.sortiment_released_roles)) end,
    jsonb_build_object('tenantId', p_tenant_id, 'sortimentReleasedRoles', to_jsonb(v_new.sortiment_released_roles)));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'sortimentReleasedRoles', to_jsonb(v_new.sortiment_released_roles));
end $$;
revoke all on function public.set_usta_sortiment_v1(uuid, public.user_role[], text) from public, anon, authenticated;
grant execute on function public.set_usta_sortiment_v1(uuid, public.user_role[], text) to service_role;

-- Köfteman: owner and admin, only when its kitchen switch is on already (the owner's go for Usta); audited like a call
-- of set_usta_sortiment_v1. Every other restaurant stays off.
do $$ declare r record; begin
  for r in select k.tenant_id from public.tenant_kitchen_agent_settings k join public.tenants t on t.id = k.tenant_id
           where t.slug = 'koefteman' and k.enabled loop
    perform public.set_usta_sortiment_v1(r.tenant_id, '{owner,admin}', 'migration 202611022101 (Inhaber, 02.11.2026)');
  end loop;
end $$;

-- The caller's view: enabled (switch on and restaurant active), released (owner or admin and released for Sortiment)
-- and the caller's role. A non-member gets role null and released false.
create function public.usta_sortiment_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (
    select coalesce((select k.enabled and t.is_active from public.tenant_kitchen_agent_settings k
                       join public.tenants t on t.id = k.tenant_id where k.tenant_id = p_tenant_id), false) as enabled,
           (select k.sortiment_released_roles from public.tenant_kitchen_agent_settings k where k.tenant_id = p_tenant_id) as roles,
           public.tenant_member_role(p_tenant_id) as role)
  select jsonb_build_object('enabled', s.enabled, 'role', s.role,
    'released', coalesce(s.enabled and s.role in ('owner','admin') and s.role = any(coalesce(s.roles, '{}'::public.user_role[])), false))
  from s $$;
revoke all on function public.usta_sortiment_access_v1(uuid) from public, anon;
grant execute on function public.usta_sortiment_access_v1(uuid) to authenticated;

-- The caller's role when Usta may act for them in Sortiment; otherwise insufficient_privilege with the hint agent_off or
-- role_not_released. Internal.
create function public.usta_sortiment_role(p_tenant_id uuid) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb := public.usta_sortiment_access_v1(p_tenant_id); begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501', hint = 'not_authenticated'; end if;
  if not coalesce((v->>'enabled')::boolean, false) then raise exception 'Usta is off for this restaurant' using errcode = '42501', hint = 'agent_off'; end if;
  if not coalesce((v->>'released')::boolean, false) then
    raise exception 'Usta is not released for this role in Sortiment' using errcode = '42501', hint = 'role_not_released';
  end if;
  return (v->>'role')::public.user_role;
end $$;
revoke all on function public.usta_sortiment_role(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Proposals
-- ---------------------------------------------------------------------------------------------
create table public.agent_proposals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  area text not null check (area in ('sortiment')),
  kind text not null check (kind in ('category.create','product.create','product.update','product.listing')),
  -- The product of product.update / product.listing; null for a create.
  target_id uuid,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  -- The values the proposal was made against (product.update / product.listing); accept refuses when they changed.
  before jsonb check (before is null or jsonb_typeof(before) = 'object'),
  -- One question's proposals share a batch ("Alle annehmen"); a product may name a category proposal of its batch.
  batch_id uuid not null,
  status text not null default 'proposed' check (status in ('proposed','accepted','rejected','expired','stale')),
  created_by_agent text not null default 'usta' check (created_by_agent = 'usta'),
  requested_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  decided_by uuid references auth.users(id) on delete set null,
  decided_role public.user_role,
  decided_at timestamptz,
  -- What accept did (e.g. the id of the created row) or why it did not (stale).
  result jsonb,
  constraint agent_proposals_decided check ((status = 'proposed') = (decided_at is null))
);
create index idx_agent_proposals_tenant_created on public.agent_proposals(tenant_id, created_at desc);
create index idx_agent_proposals_batch on public.agent_proposals(tenant_id, batch_id);
alter table public.agent_proposals enable row level security;
revoke all on table public.agent_proposals from public, anon, authenticated, service_role;
grant select on table public.agent_proposals to authenticated, service_role;
create policy agent_proposals_select_manager on public.agent_proposals for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.agent_proposals is
  'Proposals of Usta (area sortiment). Written only by record_agent_proposals_v1 (service role) and the accept/reject RPCs.';

-- Health, allergen and origin claims never come from the agent (LMIV: allergens belong in the declaration fields).
create function public.agent_text_has_claim(p_text text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_text, '') ~* '(allergen|gluten|laktose|lactose|vegan|vegetarisch|halal|koscher|gesund|\mbio|diät|diaet|kalori|zucker ?frei|nussfrei|ohne nüsse|zusatzstoff|konservierungsstoff|\me[- ]?[0-9]{3}\M)' $$;
revoke all on function public.agent_text_has_claim(text) from public, anon, authenticated;

create function public.agent_slugify(p_text text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(trim(both '-' from regexp_replace(lower(translate(coalesce(p_text, ''),
    'ÄÖÜäöüßÀÁÂÃÅàáâãåÈÉÊËèéêëÌÍÎÏìíîïÒÓÔÕòóôõÙÚÛùúûÇçÑñŞşĞğİı', 'AOUaousAAAAAaaaaaEEEEeeeeIIIIiiiiOOOOooooUUUuuuCcNnSsGgIi')), '[^a-z0-9]+', '-', 'g')), '') $$;
revoke all on function public.agent_slugify(text) from public, anon;
-- accept_agent_proposal_v1 runs as the caller and derives the slug as the editor does.
grant execute on function public.agent_slugify(text) to authenticated;

-- One proposal checked against the catalog of p_tenant_id; returns the row to store (kind, target, payload, before) or
-- raises 22023 with a hint. p_categories: names of the categories proposed earlier in the same batch (lower case).
create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[]) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_name text; v_desc text;
  v_price bigint; v_tax numeric; v_cat uuid; v_catref text; prod public.products; v_changes jsonb := '{}'::jsonb; v_before jsonb := '{}'::jsonb;
  v_key text; begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Invalid payload' using errcode = '22023', hint = 'invalid_proposal'; end if;
  if k = 'category.create' then
    v_name := btrim(regexp_replace(coalesce(p->>'name', ''), '\s+', ' ', 'g'));
    if length(v_name) not between 1 and 60 or public.agent_slugify(v_name) is null then
      raise exception 'Invalid category name' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    if exists (select 1 from public.categories c where c.tenant_id = p_tenant_id and (lower(c.name) = lower(v_name) or c.slug = public.agent_slugify(v_name))) then
      raise exception 'Category exists' using errcode = '22023', hint = 'category_exists';
    end if;
    return jsonb_build_object('kind', k, 'target', null, 'before', null, 'payload', jsonb_build_object('name', v_name));
  elsif k = 'product.create' then
    v_name := btrim(regexp_replace(coalesce(p->>'name', ''), '\s+', ' ', 'g'));
    v_desc := nullif(btrim(coalesce(p->>'description', '')), '');
    if length(v_name) not between 1 and 120 or public.agent_slugify(v_name) is null then
      raise exception 'Invalid product name' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    if jsonb_typeof(p->'priceCents') <> 'number' or (p->>'priceCents') !~ '^[0-9]+$' then
      raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price';
    end if;
    v_price := (p->>'priceCents')::bigint;
    if v_price < 1 or v_price > 100000 then raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price'; end if;
    v_tax := coalesce((p->>'taxRate')::numeric, 19);
    if v_tax not in (7, 19) then raise exception 'Invalid VAT rate' using errcode = '22023', hint = 'invalid_tax'; end if;
    if v_desc is not null and (length(v_desc) > 500 or public.agent_text_has_claim(v_desc)) then
      raise exception 'Invalid description' using errcode = '22023', hint = 'invalid_description';
    end if;
    if exists (select 1 from public.products x where x.tenant_id = p_tenant_id and (lower(x.name) = lower(v_name) or x.slug = public.agent_slugify(v_name))) then
      raise exception 'Product exists' using errcode = '22023', hint = 'product_exists';
    end if;
    if p ? 'categoryId' and p->>'categoryId' is not null then
      v_cat := (p->>'categoryId')::uuid;
      if not exists (select 1 from public.categories c where c.id = v_cat and c.tenant_id = p_tenant_id) then
        raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category';
      end if;
    elsif p ? 'categoryName' and p->>'categoryName' is not null then
      v_catref := btrim(regexp_replace(p->>'categoryName', '\s+', ' ', 'g'));
      if not lower(v_catref) = any(coalesce(p_categories, '{}')) then
        raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category';
      end if;
    end if;
    return jsonb_build_object('kind', k, 'target', null, 'before', null, 'payload', jsonb_strip_nulls(jsonb_build_object(
      'name', v_name, 'priceCents', v_price, 'taxRate', v_tax, 'description', v_desc, 'categoryId', v_cat, 'categoryName', v_catref,
      'isAvailable', coalesce((p->>'isAvailable')::boolean, true))));
  elsif k in ('product.update', 'product.listing') then
    select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
    if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
    if k = 'product.listing' then
      if jsonb_typeof(p->'isAvailable') <> 'boolean' then raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal'; end if;
      if (p->>'isAvailable')::boolean = prod.is_available then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
      return jsonb_build_object('kind', k, 'target', prod.id, 'before', jsonb_build_object('isAvailable', prod.is_available, 'name', prod.name),
        'payload', jsonb_build_object('productId', prod.id, 'isAvailable', (p->>'isAvailable')::boolean));
    end if;
    for v_key in select jsonb_object_keys(coalesce(p->'changes', '{}'::jsonb)) loop
      if v_key not in ('priceCents', 'description') then
        raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal';
      end if;
    end loop;
    if p->'changes' ? 'priceCents' then
      if jsonb_typeof(p->'changes'->'priceCents') <> 'number' or (p->'changes'->>'priceCents') !~ '^[0-9]+$' then
        raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price';
      end if;
      v_price := (p->'changes'->>'priceCents')::bigint;
      if v_price < 1 or v_price > 100000 then raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price'; end if;
      if v_price <> coalesce(prod.selling_price_gross_cents, prod.price_cents) then
        v_changes := v_changes || jsonb_build_object('priceCents', v_price);
        v_before := v_before || jsonb_build_object('priceCents', coalesce(prod.selling_price_gross_cents, prod.price_cents));
      end if;
    end if;
    if p->'changes' ? 'description' then
      v_desc := nullif(btrim(coalesce(p->'changes'->>'description', '')), '');
      if v_desc is not null and (length(v_desc) > 500 or public.agent_text_has_claim(v_desc)) then
        raise exception 'Invalid description' using errcode = '22023', hint = 'invalid_description';
      end if;
      if v_desc is distinct from prod.description then
        v_changes := v_changes || jsonb_build_object('description', v_desc);
        v_before := v_before || jsonb_build_object('description', prod.description);
      end if;
    end if;
    if v_changes = '{}'::jsonb then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    return jsonb_build_object('kind', k, 'target', prod.id, 'before', v_before || jsonb_build_object('name', prod.name),
      'payload', jsonb_build_object('productId', prod.id, 'changes', v_changes));
  end if;
  raise exception 'Unknown kind' using errcode = '22023', hint = 'invalid_proposal';
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[]) from public, anon, authenticated;

-- The Worker stores the proposals of one answer (service role only). p_requested_by: the person who asked; they must
-- still be owner or admin of the active restaurant and released for Sortiment. Every proposal is checked again; one
-- that fails is left out and named in "dropped" with its hint. Answer: {batchId, proposals: [{id, kind, payload, before,
-- status, createdAt, expiresAt}], dropped: [{index, hint}]}.
create function public.record_agent_proposals_v1(p_tenant_id uuid, p_requested_by uuid, p_area text, p_proposals jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_batch uuid := gen_random_uuid(); v_out jsonb := '[]'::jsonb; v_dropped jsonb := '[]'::jsonb;
  v_cats text[] := '{}'; v_item jsonb; v_checked jsonb; v_row public.agent_proposals; v_i integer := 0; v_hint text; begin
  if p_area is distinct from 'sortiment' then raise exception 'Unknown area' using errcode = '22023', hint = 'invalid_area'; end if;
  if jsonb_typeof(p_proposals) <> 'array' or jsonb_array_length(p_proposals) not between 1 and 40 then
    raise exception 'Between 1 and 40 proposals' using errcode = '22023', hint = 'invalid_proposals';
  end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id
    where tu.tenant_id = p_tenant_id and tu.user_id = p_requested_by and t.is_active;
  if v_role is null or v_role not in ('owner','admin') or not exists (select 1 from public.tenant_kitchen_agent_settings k
      where k.tenant_id = p_tenant_id and k.enabled and v_role = any(k.sortiment_released_roles)) then
    raise exception 'Usta is not released for this person in Sortiment' using errcode = '42501', hint = 'role_not_released';
  end if;
  for v_item in select value from jsonb_array_elements(p_proposals) loop
    v_i := v_i + 1;
    begin
      v_checked := public.agent_proposal_checked(p_tenant_id, v_item, v_cats);
      if v_checked->>'kind' = 'category.create' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' = 'product.create' and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'kind' = 'product.create' and lower(o->'payload'->>'name') = lower(v_checked->'payload'->>'name')) then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'target' is not null and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'targetId' = v_checked->>'target' and o->>'kind' = v_checked->>'kind') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      insert into public.agent_proposals(tenant_id, area, kind, target_id, payload, before, batch_id, requested_by)
      values (p_tenant_id, p_area, v_checked->>'kind', (v_checked->>'target')::uuid, v_checked->'payload', nullif(v_checked->'before', 'null'::jsonb), v_batch, p_requested_by)
      returning * into v_row;
      v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_row.id, 'kind', v_row.kind, 'targetId', v_row.target_id,
        'payload', v_row.payload, 'before', v_row.before, 'status', v_row.status, 'createdAt', v_row.created_at, 'expiresAt', v_row.expires_at));
    exception when sqlstate '22023' or sqlstate '22P02' or sqlstate '22003' then
      get stacked diagnostics v_hint = pg_exception_hint;
      v_dropped := v_dropped || jsonb_build_array(jsonb_build_object('index', v_i, 'hint', coalesce(nullif(v_hint, ''), 'invalid_proposal')));
    end;
  end loop;
  return jsonb_build_object('batchId', v_batch, 'proposals', v_out, 'dropped', v_dropped);
end $$;
revoke all on function public.record_agent_proposals_v1(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_agent_proposals_v1(uuid, uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Accept: bookkeeping (definer) around the change itself (invoker, as the caller)
-- ---------------------------------------------------------------------------------------------
-- Opens a proposal for accept: the caller is released (usta_sortiment_role), the proposal is the restaurant's and still
-- proposed; an expired one becomes 'expired'. Locks the row and marks it open for agent_proposal_settle in this
-- transaction. Returns the proposal, or {status, changed: false} when there is nothing to do.
create function public.agent_proposal_open(p_tenant_id uuid, p_proposal_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); v public.agent_proposals; begin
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

-- Closes an opened proposal: 'accepted' (with the audit entry of the change, source ai) or 'stale'. Only right after
-- agent_proposal_open of this proposal by this caller in the same transaction.
create function public.agent_proposal_settle(p_tenant_id uuid, p_proposal_id uuid, p_status text, p_target text,
  p_previous jsonb, p_next jsonb, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.agent_proposals; v_role public.user_role; begin
  if auth.uid() is null or coalesce(current_setting('koefteman.agent_proposal_open', true), '') <> p_proposal_id::text || ':' || auth.uid()::text then
    raise exception 'Proposal not opened' using errcode = '42501', hint = 'not_opened';
  end if;
  perform set_config('koefteman.agent_proposal_open', '', true);
  if p_status not in ('accepted', 'stale') then raise exception 'Invalid status' using errcode = '22023'; end if;
  v_role := public.tenant_member_role(p_tenant_id);
  update public.agent_proposals set status = p_status, decided_by = auth.uid(), decided_role = v_role, decided_at = now(), result = p_result
    where id = p_proposal_id and tenant_id = p_tenant_id and status = 'proposed' returning * into v;
  if v.id is null then raise exception 'Proposal not open' using errcode = '42501', hint = 'not_opened'; end if;
  if p_status = 'accepted' then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, 'ai',
      case v.kind when 'category.create' then 'category.created' when 'product.create' then 'product.created'
        when 'product.update' then 'product.updated' else 'product.listing_changed' end,
      p_target, p_previous, coalesce(p_next, '{}'::jsonb) || jsonb_build_object('proposalId', v.id));
  end if;
  return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', v.status = 'accepted', 'result', v.result);
end $$;
revoke all on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) to authenticated;

-- "Annehmen": the person's click. SECURITY INVOKER: the catalog change runs as the caller, exactly like the manual
-- editor (policies products_/categories_manager_*, column grants, triggers). Answer {proposalId, status, changed, result}:
-- status accepted (changed true), or stale / expired / accepted / rejected without a change.
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_id uuid; v_cat uuid; v_name text; v_slug text; v_tax numeric; v_price integer; v_sort integer;
  cur record; v_stale text; v_prev jsonb; v_next jsonb; begin
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  p := o->'payload'; b := o->'before';
  if o->>'kind' = 'category.create' then
    v_name := p->>'name'; v_slug := public.agent_slugify(v_name);
    if exists (select 1 from public.categories c where c.tenant_id = p_tenant_id and (lower(c.name) = lower(v_name) or c.slug = v_slug)) then
      v_stale := 'category_exists';
    else
      select count(*) into v_sort from public.categories c where c.tenant_id = p_tenant_id;
      insert into public.categories(tenant_id, name, slug, sort_order, is_active) values (p_tenant_id, v_name, v_slug, v_sort, true)
        returning id into v_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', v_id::text, null,
        jsonb_build_object('name', v_name), jsonb_build_object('categoryId', v_id));
    end if;
  elsif o->>'kind' = 'product.create' then
    v_name := p->>'name'; v_slug := public.agent_slugify(v_name);
    if p ? 'categoryId' then
      select c.id into v_cat from public.categories c where c.id = (p->>'categoryId')::uuid and c.tenant_id = p_tenant_id;
      if v_cat is null then v_stale := 'category_missing'; end if;
    elsif p ? 'categoryName' then
      -- The category proposed in the same batch once accepted ("Alle annehmen" does categories first); otherwise a
      -- category of that name the restaurant has by now (created by hand, or by another batch).
      select c.id into v_cat from public.agent_proposals a join public.categories c on c.id = (a.result->>'categoryId')::uuid and c.tenant_id = p_tenant_id
        where a.tenant_id = p_tenant_id and a.batch_id = (o->>'batchId')::uuid and a.kind = 'category.create'
          and lower(a.payload->>'name') = lower(p->>'categoryName') and a.status = 'accepted';
      if v_cat is null then
        select c.id into v_cat from public.categories c
          where c.tenant_id = p_tenant_id and (lower(c.name) = lower(p->>'categoryName') or c.slug = public.agent_slugify(p->>'categoryName'))
          order by lower(c.name) = lower(p->>'categoryName') desc, c.sort_order, c.id limit 1;
      end if;
      if v_cat is null then
        raise exception 'Accept the category first' using errcode = '22023', hint = 'category_pending';
      end if;
    end if;
    if v_stale is null and exists (select 1 from public.products x where x.tenant_id = p_tenant_id and (lower(x.name) = lower(v_name) or x.slug = v_slug)) then
      v_stale := 'product_exists';
    end if;
    if v_stale is null then
      v_tax := (p->>'taxRate')::numeric; v_price := (p->>'priceCents')::integer;
      select coalesce(max(x.sort_order) + 1, 0) into v_sort from public.products x where x.tenant_id = p_tenant_id;
      -- The fields the product editor writes for a new product (ProductCatalog.tsx saveProduct), nothing else.
      insert into public.products(tenant_id, name, slug, description, category_id, price_cents, selling_price_gross_cents,
        selling_price_net_cents, tax_rate, is_available, image_alt, sort_order)
      values (p_tenant_id, v_name, v_slug, p->>'description', v_cat, v_price, v_price, round(v_price / (1 + v_tax / 100)), v_tax,
        coalesce((p->>'isAvailable')::boolean, true), v_name, v_sort)
      returning id into v_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', v_id::text, null,
        jsonb_build_object('name', v_name, 'priceCents', v_price, 'taxRate', v_tax, 'isAvailable', coalesce((p->>'isAvailable')::boolean, true)),
        jsonb_build_object('productId', v_id));
    end if;
  else
    select x.id, x.name, x.description, x.is_available, x.tax_rate, coalesce(x.selling_price_gross_cents, x.price_cents) as gross into cur
      from public.products x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if cur.id is null then
      v_stale := 'product_missing';
    elsif (b ? 'priceCents' and (b->>'priceCents')::integer <> cur.gross)
       or (b ? 'description' and (b->>'description') is distinct from cur.description)
       or (b ? 'isAvailable' and (b->>'isAvailable')::boolean <> cur.is_available) then
      v_stale := 'changed_since';
    elsif o->>'kind' = 'product.listing' then
      -- As the switch "Im Shop" in the product table (ProductCatalog.tsx toggleStatus).
      update public.products set is_available = (p->>'isAvailable')::boolean where id = cur.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
        jsonb_build_object('isAvailable', cur.is_available, 'name', cur.name), jsonb_build_object('isAvailable', (p->>'isAvailable')::boolean, 'name', cur.name), null);
    else
      v_prev := b - 'name'; v_next := p->'changes';
      -- As the editor: gross is the price; net from the product's VAT rate.
      update public.products set
        price_cents = coalesce((v_next->>'priceCents')::integer, price_cents),
        selling_price_gross_cents = case when v_next ? 'priceCents' then (v_next->>'priceCents')::integer else selling_price_gross_cents end,
        selling_price_net_cents = case when v_next ? 'priceCents' then round((v_next->>'priceCents')::integer / (1 + cur.tax_rate / 100)) else selling_price_net_cents end,
        description = case when v_next ? 'description' then v_next->>'description' else description end
      where id = cur.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
        v_prev || jsonb_build_object('name', cur.name), v_next || jsonb_build_object('name', cur.name), null);
    end if;
  end if;
  return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', coalesce(o->>'targetId', ''), null, null,
    jsonb_build_object('reason', v_stale));
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies and triggers as the manual editor), audited with source ai; stale when the before-value changed.';

-- "Ablehnen": changes nothing in the catalog. Owners and admins of the restaurant, also when the agent is off.
create function public.reject_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.tenant_member_role(p_tenant_id); v public.agent_proposals; begin
  if auth.uid() is null or v_role is null or v_role not in ('owner','admin') then
    raise exception 'Only owners and admins decide proposals' using errcode = '42501', hint = 'forbidden';
  end if;
  select * into v from public.agent_proposals where id = p_proposal_id and tenant_id = p_tenant_id for update;
  if v.id is null then raise exception 'Proposal not found' using errcode = 'P0002', hint = 'proposal_not_found'; end if;
  if v.status <> 'proposed' then return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', false); end if;
  update public.agent_proposals set status = 'rejected', decided_by = auth.uid(), decided_role = v_role, decided_at = now()
    where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, 'ai', 'agent_proposal.rejected', coalesce(v.target_id::text, v.id::text), null,
    jsonb_build_object('proposalId', v.id, 'kind', v.kind));
  return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', true);
end $$;
revoke all on function public.reject_agent_proposal_v1(uuid, uuid) from public, anon;
grant execute on function public.reject_agent_proposal_v1(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The agent's read model of the catalog (caller's JWT; switch and release checked)
-- ---------------------------------------------------------------------------------------------
-- Categories and products with explicit columns only (no purchase price, stock, SKU/EAN, costs, media), at most 300
-- products, and the restaurant's open proposals (at most 40, newest first).
create function public.usta_sortiment_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.usta_sortiment_role(p_tenant_id); begin
  return jsonb_build_object(
    'role', v_role,
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'isActive', c.is_active) order by c.sort_order, c.name)
      from public.categories c where c.tenant_id = p_tenant_id), '[]'::jsonb),
    'productCount', (select count(*) from public.products x where x.tenant_id = p_tenant_id),
    'products', coalesce((select jsonb_agg(j order by s, n) from (
      select x.sort_order s, x.name n, jsonb_build_object('id', x.id, 'name', x.name, 'categoryId', x.category_id,
        'priceCents', coalesce(x.selling_price_gross_cents, x.price_cents), 'taxRate', x.tax_rate, 'description', x.description,
        'isAvailable', x.is_available, 'isSoldOut', x.is_sold_out,
        'isMenu', exists (select 1 from public.product_bundles pb where pb.tenant_id = x.tenant_id and pb.product_id = x.id),
        'foodInfo', exists (select 1 from public.food_declarations f where f.tenant_id = x.tenant_id and f.product_id = x.id)) j
      from public.products x where x.tenant_id = p_tenant_id order by x.sort_order, x.name limit 300) q), '[]'::jsonb),
    'openProposals', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'targetId', a.target_id, 'payload', a.payload)
      order by a.created_at desc) from (select * from public.agent_proposals a where a.tenant_id = p_tenant_id and a.status = 'proposed'
        and a.expires_at > now() order by a.created_at desc limit 40) a), '[]'::jsonb));
end $$;
revoke all on function public.usta_sortiment_read_v1(uuid) from public, anon;
grant execute on function public.usta_sortiment_read_v1(uuid) to authenticated;
