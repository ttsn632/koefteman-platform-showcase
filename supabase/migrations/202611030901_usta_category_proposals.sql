-- Usta im Sortiment: Kategorien umbenennen, sortieren, archivieren und löschen als Vorschlag (docs/USTA_SORTIMENT.md
-- "Kategorien"). Owner's word of 03.11.2026: everything via Usta; Usta answered "Kategorien umbenennen kann ich nicht.
-- Ändere K2, K3 und K4 selbst". Later the same day: "Bau es auch so, dass usta sie löschen darf, bzw. dass er
-- vorschlagen darf sie zu löschen. wir nehmen dann an oder lehnen ab". Builds on the proposal core of 202611022101 (S1)
-- and 202611030401 (S2): stored proposals, run only on the signed-in person's click, owners and admins released for
-- Sortiment, as the caller (SECURITY INVOKER: the categories/products policies, column grants and triggers apply, as
-- in Sortiment → Kategorien by hand), stale check against the before-value, audited with source 'ai'.
--
-- New kinds:
-- * category.rename {categoryId, name}: before {name}. Refused when another category has the name. The slug stays (it
--   is the category's stable key; the shop links categories by id), so links and the HelloCash mapping are untouched.
-- * category.reorder {categoryIds}: the complete new order of the restaurant's categories (the Worker completes a
--   partial order with the rest in their current order). before {categories: [{id, name}]} in the current order. On
--   accept sort_order becomes 0, 1, 2 … in that order; categories created since (e.g. by the same batch) follow in their
--   own order. Stale when one of them is gone or their order was changed meanwhile.
-- * category.archive {categoryId}: "archivieren" of a category reuses is_active = false (decision of this slice): the
--   storefront already hides inactive categories (policy categories_public_storefront, the shop's query), the manual
--   editor shows them as "Inaktiv" and brings them back with one click ("Aktiv"), and nothing is deleted. A second
--   archived state would only duplicate that switch. Only an empty category: refused (category_not_empty) while it
--   holds a product that is not archived, unless the same batch archives or moves that product first. before {name,
--   isActive}.
-- * category.delete {categoryId, moveToCategoryId?}: before is the whole category with every product in it (archived
--   ones too): {name, slug, sortOrder, isActive, parentId, products: [{id, name, archived}]}. When it holds products,
--   accept needs the person's choice (p_category_choice): {"products": "move", "categoryId": <another category>} moves
--   them all (as the product editor changes a category), {"products": "archive"} archives the ones not archived yet
--   (set_products_archived_v1, source ai) and then clears their category explicitly; only then the category is deleted
--   (the editor's "Löschen", categories_manager_delete). The products' foreign key never sets anything to null on this
--   path: a product still in the category stops the delete. Stale when a product came into the category that the card
--   did not list. Refused while it has subcategories (category_has_children) or a promotion or a stamp card names it
--   (category_in_use). The audit row keeps the before snapshot.
-- accept_agent_proposal_v1 gains p_category_choice (default null). Audit actions: category.renamed,
-- category.reordered, category.archived, category.deleted (tenant_admin_audit_events, source ai, with proposalId).
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

alter table public.agent_proposals drop constraint agent_proposals_kind_check;
alter table public.agent_proposals add constraint agent_proposals_kind_check
  check (kind in ('category.create','product.create','product.update','product.listing','option_group.create','product.archive',
    'category.rename','category.reorder','category.archive','category.delete'));

-- ---------------------------------------------------------------------------------------------
-- Checks of one proposal
-- ---------------------------------------------------------------------------------------------
-- The checks of 202611030401 stay as they are under their own name; agent_proposal_checked adds the category kinds.
alter function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[]) rename to agent_product_proposal_checked;
revoke all on function public.agent_product_proposal_checked(uuid, jsonb, text[], text[], uuid[]) from public, anon, authenticated;

-- A category of the restaurant by the id in the payload, or raises unknown_category.
create function public.agent_proposal_target_category(p_tenant_id uuid, p_id text) returns public.categories
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c public.categories; begin
  begin
    select * into c from public.categories x where x.tenant_id = p_tenant_id and x.id = p_id::uuid;
  exception when invalid_text_representation then c := null;
  end;
  if c.id is null then raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category'; end if;
  return c;
end $$;
revoke all on function public.agent_proposal_target_category(uuid, text) from public, anon, authenticated;

-- Whether a promotion or a stamp card names the category (their foreign keys stop a delete). Internal: the record
-- check (service role) uses it directly.
create function public.agent_category_used(p_tenant_id uuid, p_category_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.promotion_targets t where t.tenant_id = p_tenant_id and t.category_id = p_category_id)
    or exists (select 1 from public.loyalty_stamp_card_categories l where l.tenant_id = p_tenant_id and l.category_id = p_category_id) $$;
revoke all on function public.agent_category_used(uuid, uuid) from public, anon, authenticated;

-- The same for owners and admins of the restaurant (the accept runs as the caller and may not read those tables);
-- anyone else gets false.
create function public.agent_category_in_use(p_tenant_id uuid, p_category_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.has_tenant_role(p_tenant_id, '{owner,admin}') and public.agent_category_used(p_tenant_id, p_category_id) $$;
revoke all on function public.agent_category_in_use(uuid, uuid) from public, anon;
grant execute on function public.agent_category_in_use(uuid, uuid) to authenticated;

-- One proposal checked against the catalog of p_tenant_id (202611030401 plus the category kinds); returns the row to
-- store (kind, target, payload, before) or raises 22023 with a hint. p_leaving: products the same batch archives or
-- moves to another category before (they do not keep a category from being archived).
create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}', p_leaving uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); c public.categories; v_name text;
  v_ids uuid[]; v_current uuid[]; v_move uuid; begin
  if k not in ('category.rename', 'category.reorder', 'category.archive', 'category.delete') then
    return public.agent_product_proposal_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored);
  end if;
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'Invalid payload' using errcode = '22023', hint = 'invalid_proposal'; end if;
  if k = 'category.reorder' then
    if jsonb_typeof(p->'categoryIds') is distinct from 'array' or jsonb_array_length(p->'categoryIds') not between 1 and 300 then
      raise exception 'Invalid order' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    begin
      v_ids := (select array_agg(e::uuid order by o) from jsonb_array_elements_text(p->'categoryIds') with ordinality as t(e, o));
    exception when invalid_text_representation then raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category';
    end;
    if (select count(distinct x) from unnest(v_ids) x) <> cardinality(v_ids) then
      raise exception 'Invalid order' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    v_current := (select coalesce(array_agg(x.id order by x.sort_order, x.name, x.id), '{}') from public.categories x where x.tenant_id = p_tenant_id);
    if not (v_ids <@ v_current) then raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category'; end if;
    -- The complete order: every category of the restaurant once.
    if cardinality(v_ids) <> cardinality(v_current) then raise exception 'Incomplete order' using errcode = '22023', hint = 'invalid_proposal'; end if;
    if v_ids = v_current then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    return jsonb_build_object('kind', k, 'target', null,
      'before', jsonb_build_object('categories', (select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) order by x.sort_order, x.name, x.id)
        from public.categories x where x.tenant_id = p_tenant_id)),
      'payload', jsonb_build_object('categoryIds', to_jsonb(v_ids)));
  end if;
  c := public.agent_proposal_target_category(p_tenant_id, p->>'categoryId');
  if k = 'category.rename' then
    v_name := public.agent_clean_name(p->>'name', 60);
    if v_name is null then raise exception 'Invalid category name' using errcode = '22023', hint = 'invalid_proposal'; end if;
    if v_name = c.name then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    if lower(v_name) = any(coalesce(p_categories, '{}'))
       or exists (select 1 from public.categories x where x.tenant_id = p_tenant_id and x.id <> c.id and lower(x.name) = lower(v_name)) then
      raise exception 'Category exists' using errcode = '22023', hint = 'category_exists';
    end if;
    return jsonb_build_object('kind', k, 'target', c.id, 'before', jsonb_build_object('name', c.name),
      'payload', jsonb_build_object('categoryId', c.id, 'name', v_name));
  elsif k = 'category.archive' then
    if not c.is_active then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    if exists (select 1 from public.products x where x.tenant_id = p_tenant_id and x.category_id = c.id and x.archived_at is null
        and not x.id = any(coalesce(p_leaving, '{}'))) then
      raise exception 'Category not empty' using errcode = '22023', hint = 'category_not_empty';
    end if;
    return jsonb_build_object('kind', k, 'target', c.id, 'before', jsonb_build_object('name', c.name, 'isActive', true),
      'payload', jsonb_build_object('categoryId', c.id));
  end if;
  -- category.delete
  if exists (select 1 from public.categories x where x.tenant_id = p_tenant_id and x.parent_id = c.id) then
    raise exception 'Category has subcategories' using errcode = '22023', hint = 'category_has_children';
  end if;
  if public.agent_category_used(p_tenant_id, c.id) then
    raise exception 'Category in use' using errcode = '22023', hint = 'category_in_use';
  end if;
  if p ? 'moveToCategoryId' and jsonb_typeof(p->'moveToCategoryId') is distinct from 'null' then
    v_move := (public.agent_proposal_target_category(p_tenant_id, p->>'moveToCategoryId')).id;
    if v_move = c.id then raise exception 'Invalid move' using errcode = '22023', hint = 'invalid_proposal'; end if;
  end if;
  return jsonb_build_object('kind', k, 'target', c.id,
    'before', jsonb_build_object('name', c.name, 'slug', c.slug, 'sortOrder', c.sort_order, 'isActive', c.is_active, 'parentId', c.parent_id,
      'products', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'archived', x.archived_at is not null) order by x.sort_order, x.name, x.id)
        from public.products x where x.tenant_id = p_tenant_id and x.category_id = c.id), '[]'::jsonb)),
    'payload', jsonb_strip_nulls(jsonb_build_object('categoryId', c.id, 'moveToCategoryId', v_move)));
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[], uuid[]) from public, anon, authenticated;

-- The Worker stores the proposals of one answer (202611030401), now with the category kinds: one change per category
-- and batch (rename, archive or delete), one new order per batch, and the products the batch archives or moves before
-- an archive of their category.
create or replace function public.record_agent_proposals_v1(p_tenant_id uuid, p_requested_by uuid, p_area text, p_proposals jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_batch uuid := gen_random_uuid(); v_out jsonb := '[]'::jsonb; v_dropped jsonb := '[]'::jsonb;
  v_cats text[] := '{}'; v_prods text[] := '{}'; v_restored uuid[] := '{}'; v_leaving uuid[] := '{}'; v_item jsonb; v_checked jsonb;
  v_row public.agent_proposals; v_i integer := 0; v_hint text; begin
  if p_area is distinct from 'sortiment' then raise exception 'Unknown area' using errcode = '22023', hint = 'invalid_area'; end if;
  if jsonb_typeof(p_proposals) is distinct from 'array' or jsonb_array_length(p_proposals) not between 1 and 250 then
    raise exception 'Between 1 and 250 proposals' using errcode = '22023', hint = 'invalid_proposals';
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
      v_checked := public.agent_proposal_checked(p_tenant_id, v_item, v_cats, v_prods, v_restored, v_leaving);
      if v_checked->>'kind' = 'category.create' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' = 'category.rename' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' in ('category.rename', 'category.archive', 'category.delete') and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'kind' in ('category.rename', 'category.archive', 'category.delete') and o->>'targetId' = v_checked->>'target') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'category.reorder' and exists (select 1 from jsonb_array_elements(v_out) o where o->>'kind' = 'category.reorder') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.create' then
        if lower(v_checked->'payload'->>'name') = any(v_prods) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_prods := v_prods || lower(v_checked->'payload'->>'name');
      end if;
      if v_checked->>'kind' = 'option_group.create' and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'kind' = 'option_group.create' and lower(o->'payload'->>'name') = lower(v_checked->'payload'->>'name')) then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'target' is not null and exists (select 1 from jsonb_array_elements(v_out) o
          where o->>'targetId' = v_checked->>'target' and o->>'kind' = v_checked->>'kind') then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.archive' and exists (select 1 from jsonb_array_elements(v_out) o
          where (o->>'kind' in ('product.update', 'product.listing') and v_checked->'payload'->'productIds' ? (o->>'targetId'))
             or (o->>'kind' = 'product.archive' and o->'payload'->'productIds' ?| array(select jsonb_array_elements_text(v_checked->'payload'->'productIds'))))
      then
        raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate';
      end if;
      if v_checked->>'kind' = 'product.update' and v_checked->'payload'->'changes' ? 'restore' then
        v_restored := v_restored || (v_checked->>'target')::uuid;
      end if;
      if v_checked->>'kind' = 'product.archive' then
        v_leaving := v_leaving || array(select e::uuid from jsonb_array_elements_text(v_checked->'payload'->'productIds') e);
      end if;
      if v_checked->>'kind' = 'product.update' and (v_checked->'payload'->'changes' ? 'categoryId' or v_checked->'payload'->'changes' ? 'categoryName') then
        v_leaving := v_leaving || (v_checked->>'target')::uuid;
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

-- Closes an opened proposal (202611030401) with the audit actions of the category kinds.
create or replace function public.agent_proposal_settle(p_tenant_id uuid, p_proposal_id uuid, p_status text, p_target text,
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
        when 'product.update' then 'product.updated' when 'product.listing' then 'product.listing_changed'
        when 'category.rename' then 'category.renamed' when 'category.reorder' then 'category.reordered'
        when 'category.archive' then 'category.archived' when 'category.delete' then 'category.deleted'
        else 'agent_proposal.accepted' end,
      p_target, p_previous, coalesce(p_next, '{}'::jsonb) || jsonb_build_object('proposalId', v.id)
        || case when v.kind in ('option_group.create', 'product.archive') then jsonb_build_object('kind', v.kind) else '{}'::jsonb end);
  end if;
  return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', v.status = 'accepted', 'result', v.result);
end $$;
revoke all on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- "Annehmen" (202611030401) with the category kinds and p_category_choice (category.delete of a category with
-- products: {"products": "move", "categoryId": …} or {"products": "archive"}). SECURITY INVOKER: every catalog write
-- runs as the caller, as by hand.
-- ---------------------------------------------------------------------------------------------
drop function public.accept_agent_proposal_v1(uuid, uuid, numeric);
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_id uuid; v_cat uuid; v_missing boolean; v_name text; v_slug text; v_tax numeric; v_price integer; v_sort integer;
  cur record; v_stale text; v_prev jsonb; v_next jsonb; v_offered uuid[]; v_n text; v_item jsonb; v_items jsonb := '[]'::jsonb; v_created uuid[] := '{}';
  v_pid uuid; v_group jsonb; v_ids uuid[]; v_res jsonb; v_max integer; v_sizes boolean; kat record; v_listed uuid[]; v_order uuid[]; v_target uuid; v_mode text; begin
  if p_tax_rate is not null and p_tax_rate not in (7, 19) then
    raise exception 'VAT rate must be 7 or 19' using errcode = '22023', hint = 'invalid_tax';
  end if;
  if p_category_choice is not null and (jsonb_typeof(p_category_choice) is distinct from 'object'
      or coalesce(p_category_choice->>'products', '') not in ('move', 'archive')) then
    raise exception 'Invalid choice' using errcode = '22023', hint = 'invalid_choice';
  end if;
  o := public.agent_proposal_open(p_tenant_id, p_proposal_id);
  if o->>'status' <> 'open' then return o; end if;
  -- The product audit trigger (202611030102) records the catalog writes of this accept with source ai.
  perform set_config('koefteman.audit_source', 'ai', true);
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
  elsif o->>'kind' = 'category.rename' then
    select x.id, x.name into kat from public.categories x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if kat.id is null then v_stale := 'category_missing';
    elsif kat.name is distinct from b->>'name' then v_stale := 'changed_since';
    elsif exists (select 1 from public.categories x where x.tenant_id = p_tenant_id and x.id <> kat.id and lower(x.name) = lower(p->>'name')) then
      v_stale := 'category_exists';
    else
      -- As the category editor writes a category row (Sortiment → Kategorien); the slug stays.
      update public.categories set name = p->>'name' where id = kat.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', kat.id::text,
        jsonb_build_object('name', kat.name), jsonb_build_object('name', p->>'name'), null);
    end if;
  elsif o->>'kind' = 'category.reorder' then
    perform 1 from public.categories x where x.tenant_id = p_tenant_id order by x.id for update;
    v_listed := (select array_agg((e->>'id')::uuid order by i) from jsonb_array_elements(b->'categories') with ordinality as t(e, i));
    -- The categories the card listed, in their current order: still all there and still in the order the card showed.
    v_order := (select coalesce(array_agg(x.id order by x.sort_order, x.name, x.id), '{}') from public.categories x
      where x.tenant_id = p_tenant_id and x.id = any(v_listed));
    if v_order is distinct from v_listed then
      v_stale := case when cardinality(v_order) < cardinality(v_listed) then 'category_missing' else 'changed_since' end;
    else
      v_ids := (select array_agg(e::uuid order by i) from jsonb_array_elements_text(p->'categoryIds') with ordinality as t(e, i));
      -- Categories created since follow in their own order.
      v_ids := v_ids || (select coalesce(array_agg(x.id order by x.sort_order, x.name, x.id), '{}') from public.categories x
        where x.tenant_id = p_tenant_id and not x.id = any(v_ids));
      update public.categories x set sort_order = n.pos - 1
        from unnest(v_ids) with ordinality as n(id, pos)
        where x.tenant_id = p_tenant_id and x.id = n.id and x.sort_order is distinct from (n.pos - 1)::integer;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', '',
        jsonb_build_object('order', (select jsonb_agg(e->'name' order by i) from jsonb_array_elements(b->'categories') with ordinality as t(e, i))),
        jsonb_build_object('order', (select jsonb_agg(x.name order by n.pos) from unnest(v_ids) with ordinality as n(id, pos)
          join public.categories x on x.id = n.id and x.tenant_id = p_tenant_id)), null);
    end if;
  elsif o->>'kind' = 'category.archive' then
    select x.id, x.name, x.is_active into kat from public.categories x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if kat.id is null then v_stale := 'category_missing';
    elsif kat.name is distinct from b->>'name' or not kat.is_active then v_stale := 'changed_since';
    else
      v_n := (select string_agg(x.name, ', ' order by x.sort_order, x.name) from (select x.name, x.sort_order from public.products x
        where x.tenant_id = p_tenant_id and x.category_id = kat.id and x.archived_at is null order by x.sort_order, x.name limit 6) x);
      if v_n is not null then
        raise exception 'Noch Produkte in der Kategorie: %', v_n using errcode = '22023', hint = 'category_not_empty';
      end if;
      -- As the switch "Aktiv / Inaktiv" in Sortiment → Kategorien: out of the shop, restorable there with one click.
      update public.categories set is_active = false where id = kat.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', kat.id::text,
        jsonb_build_object('name', kat.name, 'isActive', true), jsonb_build_object('name', kat.name, 'isActive', false), null);
    end if;
  elsif o->>'kind' = 'category.delete' then
    select x.id, x.name into kat from public.categories x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if kat.id is not null then
      perform 1 from public.products x where x.tenant_id = p_tenant_id and x.category_id = kat.id order by x.id for update;
    end if;
    v_ids := (select coalesce(array_agg(x.id order by x.id), '{}') from public.products x where x.tenant_id = p_tenant_id and x.category_id = kat.id);
    if kat.id is null then v_stale := 'category_missing';
    elsif kat.name is distinct from b->>'name' then v_stale := 'changed_since';
    -- A product the card did not list came into the category: the person decides again.
    elsif exists (select 1 from unnest(v_ids) x where not (b->'products') @> jsonb_build_array(jsonb_build_object('id', x))) then
      v_stale := 'changed_since';
    else
      if exists (select 1 from public.categories x where x.tenant_id = p_tenant_id and x.parent_id = kat.id) then
        raise exception 'Category has subcategories' using errcode = '22023', hint = 'category_has_children';
      end if;
      if public.agent_category_in_use(p_tenant_id, kat.id) then
        raise exception 'Category in use' using errcode = '22023', hint = 'category_in_use';
      end if;
      if cardinality(v_ids) > 0 then
        v_mode := p_category_choice->>'products';
        if v_mode is null then
          raise exception 'Choose what happens to the products first' using errcode = '22023', hint = 'category_choice_open';
        elsif v_mode = 'move' then
          begin
            select x.id into v_target from public.categories x where x.tenant_id = p_tenant_id and x.id = (p_category_choice->>'categoryId')::uuid and x.id <> kat.id;
          exception when invalid_text_representation then v_target := null;
          end;
          if v_target is null then raise exception 'Choose another category' using errcode = '22023', hint = 'invalid_choice'; end if;
          -- As the product editor changes a product's category (HelloCash sync and every product trigger apply).
          update public.products set category_id = v_target where tenant_id = p_tenant_id and id = any(v_ids);
        else
          -- Archived as by hand ("Archivieren", source ai), then out of the category explicitly: restored later they
          -- come back "Ohne Kategorie".
          if exists (select 1 from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids) and x.archived_at is null) then
            perform public.set_products_archived_v1(p_tenant_id,
              array(select x.id from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids) and x.archived_at is null), true, 'ai');
          end if;
          update public.products set category_id = null where tenant_id = p_tenant_id and id = any(v_ids);
        end if;
      end if;
      -- Nothing may be left for the foreign key to change.
      if exists (select 1 from public.products x where x.tenant_id = p_tenant_id and x.category_id = kat.id) then
        raise exception 'Products still in the category' using errcode = '55000', hint = 'category_not_empty';
      end if;
      -- As "Löschen" in Sortiment → Kategorien.
      delete from public.categories where id = kat.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', kat.id::text, b,
        jsonb_build_object('deleted', true, 'productIds', to_jsonb(v_ids))
          || case when cardinality(v_ids) = 0 then '{}'::jsonb when v_mode = 'move' then jsonb_build_object('products', 'move', 'categoryId', v_target)
             else jsonb_build_object('products', 'archive') end,
        jsonb_build_object('productIds', to_jsonb(v_ids)) || case when v_target is not null then jsonb_build_object('movedTo', v_target) else '{}'::jsonb end);
    end if;
  elsif o->>'kind' = 'product.create' then
    v_name := p->>'name'; v_slug := public.agent_slugify(v_name);
    select c2.v_cat, c2.v_missing into v_cat, v_missing
      from public.agent_proposal_category(p_tenant_id, (o->>'batchId')::uuid, p->>'categoryId', p->>'categoryName') c2;
    if v_missing then v_stale := 'category_missing'; end if;
    if coalesce((p->>'taxUnclear')::boolean, false) and p_tax_rate is null then
      raise exception 'Choose the VAT rate first' using errcode = '22023', hint = 'tax_open';
    end if;
    if v_stale is null and exists (select 1 from public.products x where x.tenant_id = p_tenant_id and (lower(x.name) = lower(v_name) or x.slug = v_slug)) then
      v_stale := 'product_exists';
    end if;
    if v_stale is null then
      v_tax := coalesce(p_tax_rate, (p->>'taxRate')::numeric, 19); v_price := (p->>'priceCents')::integer;
      select coalesce(max(x.sort_order) + 1, 0) into v_sort from public.products x where x.tenant_id = p_tenant_id;
      -- The fields the product editor writes for a new product (ProductCatalog.tsx saveProduct), nothing else.
      insert into public.products(tenant_id, name, slug, description, category_id, price_cents, selling_price_gross_cents,
        selling_price_net_cents, tax_rate, is_available, image_alt, sort_order)
      values (p_tenant_id, v_name, v_slug, p->>'description', v_cat, v_price, v_price, round(v_price / (1 + v_tax / 100)), v_tax,
        coalesce((p->>'isAvailable')::boolean, true), v_name, v_sort)
      returning id into v_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', v_id::text, null,
        jsonb_build_object('name', v_name, 'priceCents', v_price, 'taxRate', v_tax, 'isAvailable', coalesce((p->>'isAvailable')::boolean, true))
          || case when v_cat is not null then jsonb_build_object('categoryId', v_cat) else '{}'::jsonb end,
        jsonb_build_object('productId', v_id, 'taxRate', v_tax));
    end if;
  elsif o->>'kind' = 'option_group.create' then
    -- The products it is offered at: the existing ones (an archived one once the batch's restore is accepted), and the
    -- batch's new ones once accepted (or created by hand).
    if exists (select 1 from public.agent_proposals a join public.products x on x.id = a.target_id and x.tenant_id = p_tenant_id
        where a.tenant_id = p_tenant_id and a.batch_id = (o->>'batchId')::uuid and a.kind = 'product.update' and a.status = 'proposed'
          and a.payload->'changes' ? 'restore' and x.archived_at is not null
          and p->'productIds' ? a.target_id::text) then
      raise exception 'Accept the products first' using errcode = '22023', hint = 'products_pending';
    end if;
    v_offered := (select coalesce(array_agg(x.id), '{}') from public.products x
      where x.tenant_id = p_tenant_id and x.archived_at is null and x.id in (select e::uuid from jsonb_array_elements_text(coalesce(p->'productIds', '[]'::jsonb)) e));
    for v_n in select jsonb_array_elements_text(coalesce(p->'productNames', '[]'::jsonb)) loop
      select x.id into v_pid from public.products x where x.tenant_id = p_tenant_id and x.archived_at is null and lower(x.name) = lower(v_n) limit 1;
      if v_pid is null then raise exception 'Accept the products first' using errcode = '22023', hint = 'products_pending'; end if;
      v_offered := v_offered || v_pid;
    end loop;
    -- New option products get the suggested rate, else the rate of the first product the group is offered at. Sizes
    -- always get the rate of their product and reuse only an option-only product (not in the shop, not archived) of
    -- the same name and that rate.
    v_sizes := coalesce((p->>'sizes')::boolean, false);
    v_tax := coalesce(case when not v_sizes then (p->>'taxRate')::numeric end,
      (select x.tax_rate from public.products x where x.id = v_offered[1]), 19);
    if cardinality(v_offered) = 0 then v_stale := 'product_missing';
    elsif exists (select 1 from public.product_option_groups g where g.tenant_id = p_tenant_id and g.kind = 'options' and lower(g.name) = lower(p->>'name')) then
      v_stale := 'option_group_exists';
    elsif exists (select 1 from jsonb_array_elements(p->'items') i join public.products x on x.tenant_id = p_tenant_id
        and (lower(x.name) = lower(i->>'name') or x.slug = public.agent_slugify(i->>'name')) where x.archived_at is not null) then
      v_stale := 'option_product_archived';
    elsif v_sizes and exists (select 1 from jsonb_array_elements(p->'items') i join public.products x on x.tenant_id = p_tenant_id
        and (lower(x.name) = lower(i->>'name') or x.slug = public.agent_slugify(i->>'name'))
        where not (lower(x.name) = lower(i->>'name') and x.tax_rate = v_tax and not x.is_available)) then
      v_stale := 'option_name_taken';
    end if;
    if v_stale is null then
      for v_item in select value from jsonb_array_elements(p->'items') loop
        v_pid := null;
        select x.id into v_pid from public.products x where x.tenant_id = p_tenant_id
          and (lower(x.name) = lower(v_item->>'name') or x.slug = public.agent_slugify(v_item->>'name'))
          order by lower(x.name) = lower(v_item->>'name') desc limit 1;
        if v_pid is null then
          v_price := (v_item->>'priceCents')::integer;
          select coalesce(max(x.sort_order) + 1, 0) into v_sort from public.products x where x.tenant_id = p_tenant_id;
          -- An option is a product (docs/OPTION_RULES.md): "nur als Option", not listed on its own.
          insert into public.products(tenant_id, name, slug, category_id, price_cents, selling_price_gross_cents,
            selling_price_net_cents, tax_rate, is_available, image_alt, sort_order)
          values (p_tenant_id, v_item->>'name', public.agent_slugify(v_item->>'name'), null, v_price, v_price,
            round(v_price / (1 + v_tax / 100)), v_tax, false, v_item->>'name', v_sort)
          returning id into v_pid;
          v_created := v_created || v_pid;
        end if;
        if not v_items @> jsonb_build_array(jsonb_build_object('productId', v_pid)) then
          v_items := v_items || jsonb_build_array(jsonb_build_object('productId', v_pid, 'priceOverrideCents', (v_item->>'priceCents')::integer,
            'maxQuantity', 1, 'defaultSelected', false, 'isActive', true));
        end if;
      end loop;
      v_max := (p->>'maxSelections')::integer;
      v_group := jsonb_build_object('name', p->>'name', 'description', null, 'isRequired', (p->>'isRequired')::boolean,
        'minSelections', case when (p->>'isRequired')::boolean then 1 else 0 end, 'maxSelections', v_max,
        'freeSelectionCount', 0, 'chargeAdditional', true, 'showImages', false, 'showDescriptions', false, 'isActive', true,
        'sourceCategoryId', null, 'items', v_items, 'productIds', to_jsonb(v_offered));
      v_res := public.save_option_group_v1(p_tenant_id, v_group, 'ai');
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', v_res->>'savedId', null,
        jsonb_build_object('name', p->>'name', 'optionGroupId', v_res->'savedId', 'createdProductIds', to_jsonb(v_created)),
        jsonb_build_object('optionGroupId', v_res->'savedId', 'createdProductIds', to_jsonb(v_created)));
    end if;
  elsif o->>'kind' = 'product.archive' then
    -- The listed products still there and not archived yet; the others are skipped.
    v_ids := (select array_agg(x.id) from public.products x where x.tenant_id = p_tenant_id and x.archived_at is null
      and x.id in (select e::uuid from jsonb_array_elements_text(p->'productIds') e));
    if v_ids is null then
      v_stale := 'nothing_to_archive';
    else
      v_res := public.set_products_archived_v1(p_tenant_id, v_ids, true, 'ai');
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', coalesce(p->>'categoryName', ''),
        jsonb_build_object('products', b->'products'), jsonb_build_object('archivedProductIds', v_res->'productIds'),
        jsonb_build_object('archivedProductIds', v_res->'productIds', 'skipped', jsonb_array_length(p->'productIds') - (v_res->>'changed')::integer));
    end if;
  else
    select x.id, x.name, x.description, x.is_available, x.tax_rate, x.category_id, x.archived_at is not null as archived,
        coalesce(x.selling_price_gross_cents, x.price_cents) as gross into cur
      from public.products x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if cur.id is null then
      v_stale := 'product_missing';
    elsif (b ? 'priceCents' and (b->>'priceCents')::integer <> cur.gross)
       or (b ? 'description' and (b->>'description') is distinct from cur.description)
       or (b ? 'isAvailable' and (b->>'isAvailable')::boolean <> cur.is_available)
       or (b ? 'categoryId' and (b->>'categoryId')::uuid is distinct from cur.category_id)
       or (b ? 'archived') <> cur.archived then
      v_stale := 'changed_since';
    elsif o->>'kind' = 'product.listing' then
      -- As the switch "Im Shop" in the product table (ProductCatalog.tsx toggleStatus).
      update public.products set is_available = (p->>'isAvailable')::boolean where id = cur.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
        jsonb_build_object('isAvailable', cur.is_available, 'name', cur.name), jsonb_build_object('isAvailable', (p->>'isAvailable')::boolean, 'name', cur.name), null);
    else
      v_next := p->'changes';
      if v_next ? 'categoryName' then
        select c2.v_cat into v_cat from public.agent_proposal_category(p_tenant_id, (o->>'batchId')::uuid, null, v_next->>'categoryName') c2;
        v_next := (v_next - 'categoryName') || jsonb_build_object('categoryId', v_cat);
      end if;
      -- An archived product of the same name comes back as by hand ("Wiederherstellen"), then gets the changes.
      if v_next ? 'restore' then perform public.set_products_archived_v1(p_tenant_id, array[cur.id], false, 'ai'); end if;
      v_prev := b - 'name';
      -- As the editor: gross is the price; net from the product's VAT rate.
      update public.products set
        price_cents = coalesce((v_next->>'priceCents')::integer, price_cents),
        selling_price_gross_cents = case when v_next ? 'priceCents' then (v_next->>'priceCents')::integer else selling_price_gross_cents end,
        selling_price_net_cents = case when v_next ? 'priceCents' then round((v_next->>'priceCents')::integer / (1 + cur.tax_rate / 100)) else selling_price_net_cents end,
        description = case when v_next ? 'description' then v_next->>'description' else description end,
        category_id = case when v_next ? 'categoryId' then (v_next->>'categoryId')::uuid else category_id end,
        is_available = case when v_next ? 'isAvailable' then (v_next->>'isAvailable')::boolean else is_available end
      where id = cur.id and tenant_id = p_tenant_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', cur.id::text,
        v_prev || jsonb_build_object('name', cur.name), v_next || jsonb_build_object('name', cur.name), null);
    end if;
  end if;
  return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'stale', coalesce(o->>'targetId', ''), null, null,
    jsonb_build_object('reason', v_stale));
end $$;
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric, jsonb) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete.';
