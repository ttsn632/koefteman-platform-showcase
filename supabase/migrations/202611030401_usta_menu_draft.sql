-- Usta im Sortiment, S2: Speisekarte aus Text als Entwurf, und ein echtes Archivieren (docs/USTA_SORTIMENT.md).
-- Owner's word of 02.11.2026: "es gibt eine komplett neue speisekarte … ich will sie aber über usta anlegen"; the 41
-- hidden old products are to be cleaned up by "archivieren". Builds on 202611022101 (S1, proposal core).
--
-- * Archive: products.archived_at / archived_by. An archived product is out of the shop and nowhere orderable: it is
--   held at is_available = false and is_sold_out = true (constraint products_archived_hidden), so every existing guard
--   of the shop, the option groups, the menus, the order RPC and the loyalty rewards keeps it out without a change of
--   theirs. The admin's product list hides it unless the filter "Archiviert" is chosen. Nothing is deleted.
--   Archive and restore only through set_products_archived_v1 (owners and admins of an active restaurant, as the
--   signed-in person, audited 'product.archived' / 'product.restored' with the channel); a direct Data API write of
--   archived_at is refused (trigger products_archive_guard), and while archived the two switches cannot be changed.
--   Restore brings the product back hidden ("nicht im Shop", not sold out); the person switches it on by hand.
--   HelloCash: archiving changes no field the push receives, so nothing is pushed; hellocash_article_job_context_v1
--   reports isArchived and the runner never sets an archived product's article active nor creates one for it (an
--   archived product is treated like a hidden one; the reactivation guard of 202611030101 never sees a push to active).
--   Product audit (202611030102): set_products_archived_v1 states its channel for the trigger (koefteman.audit_source)
--   and audit_product_availability leaves out the switch rows of an archive or restore, which the RPC audits itself as
--   product.archived / product.restored with the previous switches; accept_agent_proposal_v1 states 'ai', so the
--   trigger rows of an accepted proposal (e.g. "Im Shop") carry source ai.
-- * Proposals: two new kinds, and wider payloads for the draft of a whole menu from the person's text:
--   - product.create: taxUnclear (VAT open: accept needs the person's choice of 7 or 19, p_tax_rate) and taxNote;
--     p_tax_rate also overrides a suggested rate.
--   - product.update: besides price and description also categoryId / categoryName (move), isAvailable (in the shop)
--     and restore (an archived product of the same name comes back); used when the new menu names an existing product.
--   - option_group.create: an option group (sizes, extras) with its options, offered at existing products (productIds)
--     or products of the same batch (productNames). On accept every option is an existing product of that name or a
--     new product "nur als Option" (is_available false), and the group is saved with save_option_group_v1 (source ai).
--     sizes: true (the sizes of one product): taxed at that product's rate (never a suggested one); an option reuses
--     only an option-only product of the same name and rate, else the proposal is stale (option_name_taken); the draft
--     names a size per product ("Cola groß", else "Cola groß (Größe)") when the bare name is not free at that rate. productIds may name an archived product whose restore the same batch proposes.
--   - product.archive: "alte Produkte archivieren" for the products of one old category that the new menu does not
--     name; accepted through set_products_archived_v1 (source ai).
--   At most 250 proposals per answer (a whole menu). accept_agent_proposal_v1 gains p_tax_rate (default null).
-- * Allergen and additive information is never part of a proposal; a new product is "Allergene offen" until the person
--   fills in its declaration (the go-live check keeps it from being ordered).
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Archive
-- ---------------------------------------------------------------------------------------------
alter table public.products
  add column archived_at timestamptz,
  add column archived_by uuid references auth.users(id) on delete set null,
  add constraint products_archived_hidden check (archived_at is null or (not is_available and is_sold_out));
comment on column public.products.archived_at is
  'Archived (gone from the product list and the shop, restorable). Written by set_products_archived_v1 only.';
comment on column public.products.archived_by is 'Who archived the product (set_products_archived_v1).';
create index idx_products_archived on public.products(tenant_id) where archived_at is not null;
grant select (archived_at, archived_by) on public.products to authenticated;

-- The Data API cannot archive or restore by writing the columns (only the audited RPC, which runs as its owner), and
-- the switches of an archived product stay off until it is restored.
create function public.guard_product_archive() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon','authenticated')
     and ((tg_op = 'INSERT' and new.archived_at is not null)
       or (tg_op = 'UPDATE' and (new.archived_at is distinct from old.archived_at or new.archived_by is distinct from old.archived_by))) then
    raise exception 'Archive and restore with set_products_archived_v1' using errcode = '42501', hint = 'archive_via_rpc';
  end if;
  if tg_op = 'UPDATE' and old.archived_at is not null and new.archived_at is not null and (new.is_available or not new.is_sold_out) then
    raise exception 'Das Produkt ist archiviert. Bitte zuerst wiederherstellen.' using errcode = '55000', hint = 'product_archived';
  end if;
  return new;
end $$;
revoke all on function public.guard_product_archive() from public, anon, authenticated;
create trigger products_archive_guard before insert or update on public.products
  for each row execute function public.guard_product_archive();

-- "Archivieren" / "Wiederherstellen" (Sortiment → Produkte, and an accepted proposal of Usta with p_source 'ai'):
-- owners and admins of an active restaurant, as the signed-in person. Products already in the wanted state are left
-- as they are. Archive: out of the shop, nowhere orderable, archived_at/by set. Restore: archived_at cleared, the
-- product comes back hidden and not sold out. One audit row per changed product ('product.archived' /
-- 'product.restored', previous {name, is_available, is_sold_out}, next {archived, is_available, is_sold_out} with
-- "batch" when several and "proposalId" when it runs inside the accept of a proposal). Answer {archived, changed,
-- productIds (the changed ones)}.
create function public.set_products_archived_v1(p_tenant_id uuid, p_product_ids uuid[], p_archived boolean, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_ids uuid[]; v_prev jsonb; v_count integer; v_open text; v_proposal text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_archived is null or p_product_ids is null or cardinality(p_product_ids) not between 1 and 500
     or array_position(p_product_ids, null) is not null then
    raise exception 'Invalid products' using errcode = '22023', hint = 'invalid_products';
  end if;
  v_ids := (select array_agg(distinct x) from unnest(p_product_ids) x);
  perform 1 from public.products where tenant_id = p_tenant_id and id = any(v_ids) order by id for update;
  if (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_ids)) <> cardinality(v_ids) then
    raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'is_available', x.is_available, 'is_sold_out', x.is_sold_out)
      order by x.sort_order, x.name), '[]'::jsonb), count(*)
    into v_prev, v_count
    from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids) and (x.archived_at is null) = p_archived;
  if v_count > 0 then
    -- The channel for the product audit trigger (202611030102), for this statement only.
    v_open := current_setting('koefteman.audit_source', true);
    perform set_config('koefteman.audit_source', p_source, true);
    update public.products set
      archived_at = case when p_archived then now() end,
      archived_by = case when p_archived then auth.uid() end,
      is_available = false,
      is_sold_out = p_archived
    where tenant_id = p_tenant_id and id in (select (e->>'id')::uuid from jsonb_array_elements(v_prev) e);
    perform set_config('koefteman.audit_source', coalesce(v_open, ''), true);
    v_open := coalesce(current_setting('koefteman.agent_proposal_open', true), '');
    if p_source = 'ai' and v_open like '%:' || auth.uid()::text then v_proposal := split_part(v_open, ':', 1); end if;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    select p_tenant_id, auth.uid(), v_role, p_source, case when p_archived then 'product.archived' else 'product.restored' end, e->>'id',
      e - 'id', jsonb_build_object('archived', p_archived, 'is_available', false, 'is_sold_out', p_archived)
        || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
        || case when v_proposal is not null then jsonb_build_object('proposalId', v_proposal) else '{}'::jsonb end
    from jsonb_array_elements(v_prev) e;
  end if;
  return jsonb_build_object('archived', p_archived, 'changed', v_count,
    'productIds', coalesce((select jsonb_agg(e->'id') from jsonb_array_elements(v_prev) e), '[]'::jsonb));
end $$;
revoke all on function public.set_products_archived_v1(uuid, uuid[], boolean, text) from public, anon;
grant execute on function public.set_products_archived_v1(uuid, uuid[], boolean, text) to authenticated;
comment on function public.set_products_archived_v1(uuid, uuid[], boolean, text) is
  'Archive or restore products (owners and admins, audited). Archived: out of the shop and nowhere orderable; never deleted.';

-- The product audit trigger (202611030102) unchanged except: rows whose archive state changed are left out, because
-- set_products_archived_v1 audits an archive or restore itself (product.archived / product.restored).
create or replace function public.audit_product_availability() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor uuid := auth.uid(); v_source text := public.catalog_audit_source(); v_count integer; begin
  select count(*) into v_count from new_rows n join old_rows o on o.id = n.id
  where (o.is_available is distinct from n.is_available or o.is_sold_out is distinct from n.is_sold_out)
    and o.archived_at is not distinct from n.archived_at;
  if v_count = 0 then return null; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  select n.tenant_id, v_actor,
    (select tu.role from public.tenant_users tu where tu.tenant_id = n.tenant_id and tu.user_id = v_actor),
    v_source, 'product.availability_changed', n.id::text,
    jsonb_build_object('name', o.name, 'is_available', o.is_available, 'is_sold_out', o.is_sold_out),
    jsonb_build_object('is_available', n.is_available, 'is_sold_out', n.is_sold_out)
      || case when v_count > 1 then jsonb_build_object('batch', v_count) else '{}'::jsonb end
  from new_rows n join old_rows o on o.id = n.id
  where (o.is_available is distinct from n.is_available or o.is_sold_out is distinct from n.is_sold_out)
    and o.archived_at is not distinct from n.archived_at
    and exists (select 1 from public.tenants t where t.id = n.tenant_id);
  return null;
end $$;
revoke all on function public.audit_product_availability() from public, anon, authenticated, service_role;

-- HelloCash runner context (202610222301) plus isArchived: an archived product's article is never set active and
-- never created (packages/integrations/src/hellocashSync.ts).
create or replace function public.hellocash_article_job_context_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'product', (select jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id, 'sku', p.sku, 'ean', p.ean, 'unit', p.unit,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id),
      'isArchived', p.archived_at is not null)
    from public.products p where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'category', (select jsonb_build_object('id', c.id, 'name', c.name) from public.products p join public.categories c on c.id = p.category_id
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'categoryExternalId', (select cm.external_id from public.products p join public.category_external_mappings cm
    on cm.tenant_id = p.tenant_id and cm.category_id = p.category_id and cm.provider = 'hellocash' where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'mapping', (select jsonb_build_object('externalId', m.external_id, 'syncStatus', m.sync_status, 'metadata', m.metadata)
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p_product_id and m.provider = 'hellocash'),
  'categoryJobOpen', exists (select 1 from public.products p join public.integration_jobs j on j.tenant_id = p.tenant_id and j.provider = 'hellocash'
    and j.kind = 'category.create' and j.subject_id = p.category_id and j.status in ('pending','running')
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'linkedExternalIds', coalesce((select jsonb_agg(m.external_id) from public.product_external_mappings m
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.product_id <> p_product_id and m.external_id is not null), '[]'::jsonb));
$$;
revoke all on function public.hellocash_article_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_article_job_context_v1(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Proposals: new kinds
-- ---------------------------------------------------------------------------------------------
alter table public.agent_proposals drop constraint agent_proposals_kind_check;
alter table public.agent_proposals add constraint agent_proposals_kind_check
  check (kind in ('category.create','product.create','product.update','product.listing','option_group.create','product.archive'));

-- A trimmed single-spaced name of 1..max characters, or null.
create function public.agent_clean_name(p_value text, p_max integer) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when length(v) between 1 and p_max and public.agent_slugify(v) is not null then v end
  from (select btrim(regexp_replace(coalesce(p_value, ''), '\s+', ' ', 'g')) v) s $$;
revoke all on function public.agent_clean_name(text, integer) from public, anon, authenticated;

-- A price in cents within 0 (allowed only when p_zero) or 1 .. 100000, or raises invalid_price.
create function public.agent_price(p_value jsonb, p_zero boolean) returns integer
language plpgsql immutable set search_path = public, pg_temp as $$
declare v bigint; v_min integer := 1; begin
  if p_zero then v_min := 0; end if;
  if jsonb_typeof(p_value) is distinct from 'number' or (p_value #>> '{}') !~ '^[0-9]{1,7}$' then
    raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price';
  end if;
  v := (p_value #>> '{}')::bigint;
  if v > 100000 or v < v_min then raise exception 'Invalid price' using errcode = '22023', hint = 'invalid_price'; end if;
  return v::integer;
end $$;
revoke all on function public.agent_price(jsonb, boolean) from public, anon, authenticated;

-- One proposal checked against the catalog of p_tenant_id (202611022101 plus the kinds and fields above); returns the
-- row to store (kind, target, payload, before) or raises 22023 with a hint. p_categories: names of the categories
-- proposed earlier in the same batch, p_products: names of the products proposed for creation earlier in it (lower
-- case), p_restored: archived products whose restore is proposed earlier in it (an option group may be offered there).
drop function public.agent_proposal_checked(uuid, jsonb, text[]);
create function public.agent_proposal_checked(p_tenant_id uuid, p_proposal jsonb, p_categories text[], p_products text[] default '{}',
  p_restored uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare k text := p_proposal->>'kind'; p jsonb := coalesce(p_proposal->'payload', '{}'::jsonb); v_name text; v_desc text; v_note text;
  v_price integer; v_tax numeric; v_cat uuid; v_catref text; prod public.products; v_changes jsonb := '{}'::jsonb; v_before jsonb := '{}'::jsonb;
  v_key text; v_items jsonb := '[]'::jsonb; v_item jsonb; v_ids uuid[]; v_names text[]; v_max integer; v_required boolean; begin
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'Invalid payload' using errcode = '22023', hint = 'invalid_proposal'; end if;
  if k = 'category.create' then
    v_name := public.agent_clean_name(p->>'name', 60);
    if v_name is null then raise exception 'Invalid category name' using errcode = '22023', hint = 'invalid_proposal'; end if;
    if exists (select 1 from public.categories c where c.tenant_id = p_tenant_id and (lower(c.name) = lower(v_name) or c.slug = public.agent_slugify(v_name))) then
      raise exception 'Category exists' using errcode = '22023', hint = 'category_exists';
    end if;
    return jsonb_build_object('kind', k, 'target', null, 'before', null, 'payload', jsonb_build_object('name', v_name));
  elsif k = 'product.create' then
    v_name := public.agent_clean_name(p->>'name', 120);
    v_desc := nullif(btrim(coalesce(p->>'description', '')), '');
    v_note := nullif(btrim(regexp_replace(coalesce(p->>'taxNote', ''), '\s+', ' ', 'g')), '');
    if v_name is null then raise exception 'Invalid product name' using errcode = '22023', hint = 'invalid_proposal'; end if;
    v_price := public.agent_price(p->'priceCents', false);
    if coalesce(jsonb_typeof(p->'taxUnclear'), 'boolean') <> 'boolean' then raise exception 'Invalid VAT' using errcode = '22023', hint = 'invalid_tax'; end if;
    if coalesce((p->>'taxUnclear')::boolean, false) then
      if p ? 'taxRate' and jsonb_typeof(p->'taxRate') is distinct from 'null' then raise exception 'Invalid VAT' using errcode = '22023', hint = 'invalid_tax'; end if;
      v_tax := null;
    else
      v_tax := coalesce((p->>'taxRate')::numeric, 19);
      if v_tax not in (7, 19) then raise exception 'Invalid VAT rate' using errcode = '22023', hint = 'invalid_tax'; end if;
    end if;
    if v_desc is not null and (length(v_desc) > 500 or public.agent_text_has_claim(v_desc)) then
      raise exception 'Invalid description' using errcode = '22023', hint = 'invalid_description';
    end if;
    if v_note is not null and (length(v_note) > 160 or public.agent_text_has_claim(v_note)) then v_note := null; end if;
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
      'name', v_name, 'priceCents', v_price, 'taxRate', v_tax, 'taxUnclear', case when v_tax is null then true end, 'taxNote', v_note,
      'description', v_desc, 'categoryId', v_cat, 'categoryName', v_catref,
      'isAvailable', coalesce((p->>'isAvailable')::boolean, true))));
  elsif k in ('product.update', 'product.listing') then
    select * into prod from public.products x where x.id = (p->>'productId')::uuid and x.tenant_id = p_tenant_id;
    if prod.id is null then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product'; end if;
    if k = 'product.listing' then
      if jsonb_typeof(p->'isAvailable') is distinct from 'boolean' then raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal'; end if;
      if prod.archived_at is not null then raise exception 'Archived' using errcode = '22023', hint = 'product_archived'; end if;
      if (p->>'isAvailable')::boolean = prod.is_available then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
      return jsonb_build_object('kind', k, 'target', prod.id, 'before', jsonb_build_object('isAvailable', prod.is_available, 'name', prod.name),
        'payload', jsonb_build_object('productId', prod.id, 'isAvailable', (p->>'isAvailable')::boolean));
    end if;
    if jsonb_typeof(coalesce(p->'changes', '{}'::jsonb)) is distinct from 'object' then raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal'; end if;
    for v_key in select jsonb_object_keys(coalesce(p->'changes', '{}'::jsonb)) loop
      if v_key not in ('priceCents', 'description', 'categoryId', 'categoryName', 'isAvailable', 'restore') then
        raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal';
      end if;
    end loop;
    if p->'changes' ? 'priceCents' then
      v_price := public.agent_price(p->'changes'->'priceCents', false);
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
    if p->'changes' ? 'categoryId' and p->'changes' ? 'categoryName' then
      raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    if p->'changes' ? 'categoryId' then
      v_cat := (p->'changes'->>'categoryId')::uuid;
      if v_cat is null or not exists (select 1 from public.categories c where c.id = v_cat and c.tenant_id = p_tenant_id) then
        raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category';
      end if;
      if v_cat is distinct from prod.category_id then
        v_changes := v_changes || jsonb_build_object('categoryId', v_cat);
        v_before := v_before || jsonb_build_object('categoryId', prod.category_id);
      end if;
    elsif p->'changes' ? 'categoryName' then
      v_catref := btrim(regexp_replace(coalesce(p->'changes'->>'categoryName', ''), '\s+', ' ', 'g'));
      if not lower(v_catref) = any(coalesce(p_categories, '{}')) then
        raise exception 'Unknown category' using errcode = '22023', hint = 'unknown_category';
      end if;
      v_changes := v_changes || jsonb_build_object('categoryName', v_catref);
      v_before := v_before || jsonb_build_object('categoryId', prod.category_id);
    end if;
    if p->'changes' ? 'restore' then
      if p->'changes'->'restore' <> 'true'::jsonb or prod.archived_at is null then
        raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal';
      end if;
      v_changes := v_changes || jsonb_build_object('restore', true);
      v_before := v_before || jsonb_build_object('archived', true);
    elsif prod.archived_at is not null then
      raise exception 'Archived' using errcode = '22023', hint = 'product_archived';
    end if;
    if p->'changes' ? 'isAvailable' then
      if jsonb_typeof(p->'changes'->'isAvailable') is distinct from 'boolean' then raise exception 'Invalid change' using errcode = '22023', hint = 'invalid_proposal'; end if;
      if (p->'changes'->>'isAvailable')::boolean is distinct from prod.is_available or v_changes ? 'restore' then
        v_changes := v_changes || jsonb_build_object('isAvailable', (p->'changes'->>'isAvailable')::boolean);
        v_before := v_before || jsonb_build_object('isAvailable', prod.is_available);
      end if;
    end if;
    if v_changes = '{}'::jsonb then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    return jsonb_build_object('kind', k, 'target', prod.id, 'before', v_before || jsonb_build_object('name', prod.name),
      'payload', jsonb_build_object('productId', prod.id, 'changes', v_changes));
  elsif k = 'option_group.create' then
    v_name := public.agent_clean_name(p->>'name', 80);
    if v_name is null then raise exception 'Invalid option group' using errcode = '22023', hint = 'invalid_proposal'; end if;
    if jsonb_typeof(p->'isRequired') is distinct from 'boolean' or coalesce(jsonb_typeof(p->'maxSelections'), 'null') not in ('null', 'number')
       or jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') not between 1 and 30
       or coalesce(jsonb_typeof(p->'productIds'), 'array') <> 'array' or coalesce(jsonb_typeof(p->'productNames'), 'array') <> 'array'
       or coalesce(jsonb_typeof(p->'taxRate'), 'null') not in ('null', 'number') or coalesce(jsonb_typeof(p->'sizes'), 'boolean') <> 'boolean' then
      raise exception 'Invalid option group' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    v_required := (p->>'isRequired')::boolean;
    v_max := (p->>'maxSelections')::integer;
    if v_max is not null and v_max not between 1 and 20 then raise exception 'Invalid option group' using errcode = '22023', hint = 'invalid_proposal'; end if;
    v_tax := (p->>'taxRate')::numeric;
    if v_tax is not null and v_tax not in (7, 19) then raise exception 'Invalid VAT rate' using errcode = '22023', hint = 'invalid_tax'; end if;
    if exists (select 1 from public.product_option_groups g where g.tenant_id = p_tenant_id and g.kind = 'options' and lower(g.name) = lower(v_name)) then
      raise exception 'Option group exists' using errcode = '22023', hint = 'option_group_exists';
    end if;
    for v_item in select value from jsonb_array_elements(p->'items') loop
      if jsonb_typeof(v_item) is distinct from 'object' then raise exception 'Invalid option' using errcode = '22023', hint = 'invalid_proposal'; end if;
      v_names := coalesce(v_names, '{}');
      v_catref := public.agent_clean_name(v_item->>'name', 120);
      if v_catref is null or lower(v_catref) = any(v_names) then raise exception 'Invalid option' using errcode = '22023', hint = 'invalid_proposal'; end if;
      v_names := v_names || lower(v_catref);
      v_items := v_items || jsonb_build_array(jsonb_build_object('name', v_catref, 'priceCents', public.agent_price(v_item->'priceCents', true)));
    end loop;
    if v_required and v_max is not null and v_max < 1 then raise exception 'Invalid option group' using errcode = '22023', hint = 'invalid_proposal'; end if;
    begin
      v_ids := (select coalesce(array_agg(distinct x::uuid), '{}') from jsonb_array_elements_text(coalesce(p->'productIds', '[]'::jsonb)) x);
    exception when invalid_text_representation then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
    end;
    if (select count(*) from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids)
        and (x.archived_at is null or x.id = any(coalesce(p_restored, '{}')))) <> cardinality(v_ids) then
      raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
    end if;
    v_names := (select coalesce(array_agg(distinct public.agent_clean_name(x, 120)), '{}') from jsonb_array_elements_text(coalesce(p->'productNames', '[]'::jsonb)) x);
    if array_position(v_names, null) is not null or exists (select 1 from unnest(v_names) n where not lower(n) = any(coalesce(p_products, '{}'))) then
      raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
    end if;
    if cardinality(v_ids) + cardinality(v_names) = 0 then raise exception 'Invalid option group' using errcode = '22023', hint = 'invalid_proposal'; end if;
    return jsonb_build_object('kind', k, 'target', null, 'before', null, 'payload', jsonb_strip_nulls(jsonb_build_object(
      'name', v_name, 'isRequired', v_required, 'maxSelections', v_max, 'items', v_items, 'taxRate', v_tax,
      'sizes', case when (p->>'sizes')::boolean then true end, 'productIds', to_jsonb(v_ids), 'productNames', to_jsonb(v_names))));
  elsif k = 'product.archive' then
    if jsonb_typeof(p->'productIds') is distinct from 'array' or jsonb_array_length(p->'productIds') not between 1 and 300 then
      raise exception 'Invalid archive' using errcode = '22023', hint = 'invalid_proposal';
    end if;
    begin
      v_ids := (select array_agg(distinct x::uuid) from jsonb_array_elements_text(p->'productIds') x);
    exception when invalid_text_representation then raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
    end;
    if (select count(*) from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids)) <> cardinality(v_ids) then
      raise exception 'Unknown product' using errcode = '22023', hint = 'unknown_product';
    end if;
    v_ids := (select array_agg(x.id order by x.sort_order, x.name) from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids) and x.archived_at is null);
    if v_ids is null then raise exception 'Nothing changes' using errcode = '22023', hint = 'no_change'; end if;
    v_catref := nullif(btrim(regexp_replace(coalesce(p->>'categoryName', ''), '\s+', ' ', 'g')), '');
    return jsonb_build_object('kind', k, 'target', null,
      'before', jsonb_build_object('products', (select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'isAvailable', x.is_available) order by x.sort_order, x.name)
        from public.products x where x.tenant_id = p_tenant_id and x.id = any(v_ids))),
      'payload', jsonb_strip_nulls(jsonb_build_object('productIds', to_jsonb(v_ids), 'categoryName', left(v_catref, 60))));
  end if;
  raise exception 'Unknown kind' using errcode = '22023', hint = 'invalid_proposal';
end $$;
revoke all on function public.agent_proposal_checked(uuid, jsonb, text[], text[], uuid[]) from public, anon, authenticated;

-- The Worker stores the proposals of one answer (202611022101): now up to 250 (the draft of a whole menu), with the
-- product names of the batch for option groups (and the archived products it restores), and no product both changed
-- and archived in one batch.
create or replace function public.record_agent_proposals_v1(p_tenant_id uuid, p_requested_by uuid, p_area text, p_proposals jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_batch uuid := gen_random_uuid(); v_out jsonb := '[]'::jsonb; v_dropped jsonb := '[]'::jsonb;
  v_cats text[] := '{}'; v_prods text[] := '{}'; v_restored uuid[] := '{}'; v_item jsonb; v_checked jsonb; v_row public.agent_proposals;
  v_i integer := 0; v_hint text; begin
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
      v_checked := public.agent_proposal_checked(p_tenant_id, v_item, v_cats, v_prods, v_restored);
      if v_checked->>'kind' = 'category.create' then
        if lower(v_checked->'payload'->>'name') = any(v_cats) then raise exception 'Duplicate' using errcode = '22023', hint = 'duplicate'; end if;
        v_cats := v_cats || lower(v_checked->'payload'->>'name');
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

-- Closes an opened proposal (202611022101). The changes of option_group.create and product.archive are audited by
-- the paths they run through (save_option_group_v1, set_products_archived_v1, both with source ai); their proposal gets
-- one row 'agent_proposal.accepted' naming what was created or archived.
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
        when 'product.update' then 'product.updated' when 'product.listing' then 'product.listing_changed' else 'agent_proposal.accepted' end,
      p_target, p_previous, coalesce(p_next, '{}'::jsonb) || jsonb_build_object('proposalId', v.id)
        || case when v.kind in ('option_group.create', 'product.archive') then jsonb_build_object('kind', v.kind) else '{}'::jsonb end);
  end if;
  return jsonb_build_object('proposalId', v.id, 'status', v.status, 'changed', v.status = 'accepted', 'result', v.result);
end $$;
revoke all on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.agent_proposal_settle(uuid, uuid, text, text, jsonb, jsonb, jsonb) to authenticated;

-- The category a proposal names: its categoryId if it still exists, else the category of that name proposed in the
-- same batch once accepted, else a category of that name the restaurant has by now. Null (no category asked for) or
-- raises category_pending. Runs as the caller.
create function public.agent_proposal_category(p_tenant_id uuid, p_batch uuid, p_category_id text, p_category_name text, out v_cat uuid, out v_missing boolean)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  v_missing := false;
  if p_category_id is not null then
    select c.id into v_cat from public.categories c where c.id = p_category_id::uuid and c.tenant_id = p_tenant_id;
    v_missing := v_cat is null;
  elsif p_category_name is not null then
    select c.id into v_cat from public.agent_proposals a join public.categories c on c.id = (a.result->>'categoryId')::uuid and c.tenant_id = p_tenant_id
      where a.tenant_id = p_tenant_id and a.batch_id = p_batch and a.kind = 'category.create'
        and lower(a.payload->>'name') = lower(p_category_name) and a.status = 'accepted';
    if v_cat is null then
      select c.id into v_cat from public.categories c
        where c.tenant_id = p_tenant_id and (lower(c.name) = lower(p_category_name) or c.slug = public.agent_slugify(p_category_name))
        order by lower(c.name) = lower(p_category_name) desc, c.sort_order, c.id limit 1;
    end if;
    if v_cat is null then raise exception 'Accept the category first' using errcode = '22023', hint = 'category_pending'; end if;
  end if;
end $$;
revoke all on function public.agent_proposal_category(uuid, uuid, text, text) from public, anon;
grant execute on function public.agent_proposal_category(uuid, uuid, text, text) to authenticated;

-- "Annehmen" (202611022101) with the new kinds and p_tax_rate: the person's choice of the VAT rate (7 or 19) for a
-- new product; required when its rate is open (taxUnclear), else it overrides the suggestion. SECURITY INVOKER: every
-- catalog write runs as the caller, as by hand.
drop function public.accept_agent_proposal_v1(uuid, uuid);
create function public.accept_agent_proposal_v1(p_tenant_id uuid, p_proposal_id uuid, p_tax_rate numeric default null) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare o jsonb; p jsonb; b jsonb; v_id uuid; v_cat uuid; v_missing boolean; v_name text; v_slug text; v_tax numeric; v_price integer; v_sort integer;
  cur record; v_stale text; v_prev jsonb; v_next jsonb; v_offered uuid[]; v_n text; v_item jsonb; v_items jsonb := '[]'::jsonb; v_created uuid[] := '{}';
  v_pid uuid; v_group jsonb; v_ids uuid[]; v_res jsonb; v_max integer; v_sizes boolean; begin
  if p_tax_rate is not null and p_tax_rate not in (7, 19) then
    raise exception 'VAT rate must be 7 or 19' using errcode = '22023', hint = 'invalid_tax';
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
  elsif o->>'kind' = 'product.create' then
    v_name := p->>'name'; v_slug := public.agent_slugify(v_name);
    select c.v_cat, c.v_missing into v_cat, v_missing
      from public.agent_proposal_category(p_tenant_id, (o->>'batchId')::uuid, p->>'categoryId', p->>'categoryName') c;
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
        select c.v_cat into v_cat from public.agent_proposal_category(p_tenant_id, (o->>'batchId')::uuid, null, v_next->>'categoryName') c;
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
revoke all on function public.accept_agent_proposal_v1(uuid, uuid, numeric) from public, anon;
grant execute on function public.accept_agent_proposal_v1(uuid, uuid, numeric) to authenticated;
comment on function public.accept_agent_proposal_v1(uuid, uuid, numeric) is
  'Accept a proposal of Usta: runs the catalog change as the caller (same policies, triggers and RPCs as by hand), audited with source ai; p_tax_rate: the person''s VAT choice for a new product.';

-- The agent's read model (202611022101) plus whether a product is archived or an active option of a group, and the
-- names of the option groups.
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
        'isAvailable', x.is_available, 'isSoldOut', x.is_sold_out, 'isArchived', x.archived_at is not null,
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
