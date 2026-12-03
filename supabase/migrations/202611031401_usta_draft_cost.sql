-- Usta in Sortiment: the net purchase price (EK) and the description of a menu draft are kept (docs/USTA_SORTIMENT.md
-- "Speisekarte als Tabelle"). The owner's case of 03.11.2026: a table "Kategorie | Produkt | Erklärung für den Kunden |
-- KV" became 37 products with the formula price, but without their description and without their EK, so the
-- Kalkulation showed "Kosten fehlen" everywhere. Now:
-- * product.create may carry costCents (net cents, 1–100.000) and accept writes it to products.purchase_price_net_cents,
--   the field of the product editor's "Einkaufspreis (netto)" that the Kalkulation and usta_price_basis_v1 read when no
--   own food cost is set;
-- * product.update may change costCents (before: the current purchase price; a changed purchase price makes the
--   proposal "Nicht mehr aktuell" on accept, as for the other fields), so pasting the table again completes existing
--   products (description and EK) instead of creating them twice.
-- The checks of 202611030401 stay as they are under their own name (agent_product_fields_checked); the new
-- agent_product_proposal_checked takes costCents out, checks the rest there, and adds it back. No table changes.

alter function public.agent_product_proposal_checked(uuid, jsonb, text[], text[], uuid[]) rename to agent_product_fields_checked;
revoke all on function public.agent_product_fields_checked(uuid, jsonb, text[], text[], uuid[]) from public, anon, authenticated;

create function public.agent_product_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_cost integer; v_out jsonb;
  prod public.products; v_hint text; begin
  if k = 'product.create' and jsonb_typeof(p) = 'object' and p ? 'costCents' then
    v_cost := public.agent_price(p->'costCents', false);
    v_out := public.agent_product_fields_checked(p_tenant_id, jsonb_set(p_proposal, '{payload}', p - 'costCents'), p_categories, p_products, p_restored);
    return jsonb_set(v_out, '{payload,costCents}', to_jsonb(v_cost));
  end if;
  if k = 'product.update' and jsonb_typeof(p) = 'object' and jsonb_typeof(p->'changes') = 'object' and p->'changes' ? 'costCents' then
    v_cost := public.agent_price(p->'changes'->'costCents', false);
    select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
    if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
    -- The other changes as before; "nothing changes" there is fine when the cost does.
    if (p->'changes') - 'costCents' <> '{}'::jsonb then
      begin
        v_out := public.agent_product_fields_checked(p_tenant_id, jsonb_set(p_proposal, '{payload,changes}', (p->'changes') - 'costCents'),
          p_categories, p_products, p_restored);
      exception when sqlstate '22023' then
        get stacked diagnostics v_hint = pg_exception_hint;
        if v_hint is distinct from 'no_change' then raise; end if;
      end;
    end if;
    if v_cost is not distinct from prod.purchase_price_net_cents then
      if v_out is null then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
      return v_out;
    end if;
    if v_out is null then
      if prod.archived_at is not null then raise exception 'Archived' using errcode = '22023', hint = 'product_archived'; end if;
      v_out := jsonb_build_object('kind', k, 'target', prod.id, 'before', jsonb_build_object('name', prod.name),
        'payload', jsonb_build_object('productId', prod.id, 'changes', '{}'::jsonb));
    end if;
    return jsonb_set(jsonb_set(v_out, '{payload,changes,costCents}', to_jsonb(v_cost)),
      '{before,costCents}', coalesce(to_jsonb(prod.purchase_price_net_cents), 'null'::jsonb));
  end if;
  return public.agent_product_fields_checked(p_tenant_id, p_proposal, p_categories, p_products, p_restored);
end $$;
revoke all on function public.agent_product_proposal_checked(uuid, jsonb, text[], text[], uuid[]) from public, anon, authenticated;

-- "Annehmen" (202611030901) with costCents: a new product gets it as its purchase price, a change writes it like the
-- editor. SECURITY INVOKER as before: every catalog write runs as the caller.
create or replace function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null,
  p_category_choice jsonb default null) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_id uuid; v_cat uuid; v_missing boolean; v_name text; v_slug text; v_tax numeric; v_price integer; v_sort integer;
  cur record; v_stale text; v_prev jsonb; v_next jsonb; v_offered uuid[]; v_n text; v_item jsonb; v_items jsonb := '[]'::jsonb; v_created uuid[] := '{}';
  v_pid uuid; v_group jsonb; v_ids uuid[]; v_res jsonb; v_max integer; v_sizes boolean; kat record; v_listed uuid[]; v_order uuid[]; v_target uuid; v_mode text;
  v_cost integer; begin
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
      -- The net purchase price (costCents) goes where the editor's "Einkaufspreis (netto)" goes.
      insert into public.products(tenant_id, name, slug, description, category_id, price_cents, selling_price_gross_cents,
        selling_price_net_cents, tax_rate, is_available, image_alt, sort_order, purchase_price_net_cents)
      values (p_tenant_id, v_name, v_slug, p->>'description', v_cat, v_price, v_price, round(v_price / (1 + v_tax / 100)), v_tax,
        coalesce((p->>'isAvailable')::boolean, true), v_name, v_sort, (p->>'costCents')::integer)
      returning id into v_id;
      return public.agent_proposal_settle(p_tenant_id, p_proposal_id, 'accepted', v_id::text, null,
        jsonb_build_object('name', v_name, 'priceCents', v_price, 'taxRate', v_tax, 'isAvailable', coalesce((p->>'isAvailable')::boolean, true))
          || case when v_cat is not null then jsonb_build_object('categoryId', v_cat) else '{}'::jsonb end
          || case when p ? 'costCents' then jsonb_build_object('costCents', (p->>'costCents')::integer) else '{}'::jsonb end,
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
    -- The purchase price is internal (not readable by the caller, 202610101703): read through the members' function.
    if b ? 'costCents' then
      select f.purchase_price_net_cents into v_cost from public.product_internal_fields_v1(p_tenant_id) f where f.product_id = (o->>'targetId')::uuid;
    end if;
    select x.id, x.name, x.description, x.is_available, x.tax_rate, x.category_id, x.archived_at is not null as archived,
        coalesce(x.selling_price_gross_cents, x.price_cents) as gross into cur
      from public.products x where x.id = (o->>'targetId')::uuid and x.tenant_id = p_tenant_id for update;
    if cur.id is null then
      v_stale := 'product_missing';
    elsif (b ? 'priceCents' and (b->>'priceCents')::integer <> cur.gross)
       or (b ? 'description' and (b->>'description') is distinct from cur.description)
       or (b ? 'isAvailable' and (b->>'isAvailable')::boolean <> cur.is_available)
       or (b ? 'categoryId' and (b->>'categoryId')::uuid is distinct from cur.category_id)
       or (b ? 'costCents' and (b->>'costCents')::integer is distinct from v_cost)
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
      -- As the editor's "Einkaufspreis (netto)" (written on its own: the caller may write the column, not read it).
      if v_next ? 'costCents' then
        update public.products set purchase_price_net_cents = (v_next->>'costCents')::integer where id = cur.id and tenant_id = p_tenant_id;
      end if;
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
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product; p_category_choice: move or archive the products of a category to delete; costCents: the net purchase price, stored as purchase_price_net_cents.';
