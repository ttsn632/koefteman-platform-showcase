-- Allergens and additives (LMIV): declared per product and per option item, shown in the shop before purchase.
-- Prepared migration ONLY. Never apply to production without review.
-- The 14 allergens of LMIV Annex II are law and the same for every tenant (platform reference data).
-- The declarable additives (Zusatzstoffe) and their menu numbers are tenant data, seeded from platform defaults.
-- A product or option item has a declaration only once someone confirmed its allergens and additives; an empty
-- allergen list is a valid declaration ("none of the 14"). No declaration means the information is missing: the
-- shop says so and the admin go-live checklist lists the item. An option item linked to a catalog product uses
-- that product's declaration.
-- Writes go through the role-checked, audited RPCs below only (owner/admin of an active tenant, audited in
-- tenant_admin_audit_events). The admin UI, API and AI clients call the same RPCs; the shop reads
-- get_storefront_food_info_v1.

-- ---------------------------------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------------------------------
create table public.food_allergens (
  code text primary key,
  label text not null unique,
  name text not null,
  description text not null,
  sort_order integer not null unique
);
alter table public.food_allergens enable row level security;
revoke all on public.food_allergens from public, anon, authenticated;
grant select on public.food_allergens to anon, authenticated;
create policy food_allergens_read on public.food_allergens for select to anon, authenticated using (true);
comment on table public.food_allergens is
  'The 14 allergens of LMIV (EU 1169/2011) Annex II. label is the short code shown on menus.';
insert into public.food_allergens(code, label, name, description, sort_order) values
  ('gluten', 'A', 'Glutenhaltiges Getreide', 'Weizen (wie Dinkel und Khorasan-Weizen), Roggen, Gerste, Hafer sowie daraus hergestellte Erzeugnisse', 1),
  ('crustaceans', 'B', 'Krebstiere', 'Krebstiere und daraus hergestellte Erzeugnisse', 2),
  ('eggs', 'C', 'Eier', 'Eier und daraus hergestellte Erzeugnisse', 3),
  ('fish', 'D', 'Fisch', 'Fisch und daraus hergestellte Erzeugnisse', 4),
  ('peanuts', 'E', 'Erdnüsse', 'Erdnüsse und daraus hergestellte Erzeugnisse', 5),
  ('soy', 'F', 'Soja', 'Sojabohnen und daraus hergestellte Erzeugnisse', 6),
  ('milk', 'G', 'Milch', 'Milch und daraus hergestellte Erzeugnisse (einschließlich Laktose)', 7),
  ('nuts', 'H', 'Schalenfrüchte', 'Mandeln, Haselnüsse, Walnüsse, Kaschunüsse, Pecannüsse, Paranüsse, Pistazien, Macadamianüsse sowie daraus hergestellte Erzeugnisse', 8),
  ('celery', 'L', 'Sellerie', 'Sellerie und daraus hergestellte Erzeugnisse', 9),
  ('mustard', 'M', 'Senf', 'Senf und daraus hergestellte Erzeugnisse', 10),
  ('sesame', 'N', 'Sesamsamen', 'Sesamsamen und daraus hergestellte Erzeugnisse', 11),
  ('sulphites', 'O', 'Schwefeldioxid und Sulphite', 'Schwefeldioxid und Sulphite in einer Konzentration von mehr als 10 mg/kg oder 10 mg/l', 12),
  ('lupin', 'P', 'Lupinen', 'Lupinen und daraus hergestellte Erzeugnisse', 13),
  ('molluscs', 'R', 'Weichtiere', 'Weichtiere wie Schnecken, Muscheln und Tintenfische sowie daraus hergestellte Erzeugnisse', 14);

-- The allergen codes of food_allergens. A check constraint cannot read a table; the list is fixed by law.
create function public.food_allergen_codes_valid(p_codes text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_codes is not null and array_position(p_codes, null) is null
     and p_codes <@ array['gluten','crustaceans','eggs','fish','peanuts','soy','milk','nuts','celery','mustard',
       'sesame','sulphites','lupin','molluscs']::text[]
     and cardinality(p_codes) = (select count(distinct c) from unnest(p_codes) c);
$$;
revoke all on function public.food_allergen_codes_valid(text[]) from public, anon, authenticated;

-- Platform defaults every tenant starts with (ZZulV/LMIV labelling); each tenant edits its own copy.
create table public.food_additive_defaults (
  code text primary key,
  name text not null,
  sort_order integer not null
);
alter table public.food_additive_defaults enable row level security;
revoke all on public.food_additive_defaults from public, anon, authenticated;
insert into public.food_additive_defaults(code, name, sort_order) values
  ('1', 'mit Farbstoff', 1),
  ('2', 'mit Konservierungsstoff', 2),
  ('3', 'mit Antioxidationsmittel', 3),
  ('4', 'mit Geschmacksverstärker', 4),
  ('5', 'geschwefelt', 5),
  ('6', 'geschwärzt', 6),
  ('7', 'gewachst', 7),
  ('8', 'mit Phosphat', 8),
  ('9', 'mit Süßungsmittel', 9),
  ('10', 'enthält eine Phenylalaninquelle', 10),
  ('11', 'koffeinhaltig', 11),
  ('12', 'chininhaltig', 12);

create table public.tenant_additives (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null check (code ~ '^[1-9][0-9]{0,2}$'),
  name text not null check (btrim(name) <> '' and length(name) <= 120),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code),
  unique (tenant_id, id)
);
comment on table public.tenant_additives is
  'Declarable additives of a tenant with their menu number (code). Inactive ones are no longer offered for new declarations.';

create function public.seed_tenant_additives() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.tenant_additives(tenant_id, code, name, sort_order)
  select new.id, d.code, d.name, d.sort_order from public.food_additive_defaults d
  on conflict (tenant_id, code) do nothing;
  return new;
end $$;
revoke all on function public.seed_tenant_additives() from public, anon, authenticated;
create trigger tenants_seed_additives after insert on public.tenants
  for each row execute function public.seed_tenant_additives();
insert into public.tenant_additives(tenant_id, code, name, sort_order)
select t.id, d.code, d.name, d.sort_order from public.tenants t cross join public.food_additive_defaults d
on conflict (tenant_id, code) do nothing;

-- ---------------------------------------------------------------------------------------------
-- Declarations
-- ---------------------------------------------------------------------------------------------
create table public.food_declarations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid unique,
  option_item_id uuid unique,
  allergens text[] not null default '{}' check (public.food_allergen_codes_valid(allergens)),
  declared_at timestamptz not null default now(),
  declared_by uuid references auth.users(id) on delete set null,
  constraint food_declarations_subject_check check (num_nonnulls(product_id, option_item_id) = 1),
  constraint food_declarations_product_fk foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete cascade,
  constraint food_declarations_option_item_fk foreign key (tenant_id, option_item_id)
    references public.product_option_group_items(tenant_id, id) on delete cascade,
  unique (tenant_id, id)
);
create index idx_food_declarations_tenant on public.food_declarations(tenant_id);

-- The additive key is checked at commit, so deleting a tenant (which cascades to both sides) works, while
-- deleting an additive that is still declared fails.
create table public.food_declaration_additives (
  tenant_id uuid not null,
  declaration_id uuid not null,
  additive_id uuid not null,
  primary key (declaration_id, additive_id),
  foreign key (tenant_id, declaration_id) references public.food_declarations(tenant_id, id) on delete cascade,
  foreign key (tenant_id, additive_id) references public.tenant_additives(tenant_id, id) deferrable initially deferred
);
create index idx_food_declaration_additives_additive on public.food_declaration_additives(tenant_id, additive_id);

-- Members read their tenant's rows; nobody writes them except the RPCs below.
do $$ declare t text; begin
  foreach t in array array['tenant_additives','food_declarations','food_declaration_additives'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_tenant_member(tenant_id))', t || '_member_select', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Read helpers (not callable by API roles)
-- ---------------------------------------------------------------------------------------------
create function public.food_allergen_legend() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label, 'name', name, 'description', description)
    order by sort_order), '[]'::jsonb) from public.food_allergens;
$$;

-- {allergens, additives (codes), declaredAt} or null when there is no declaration.
create function public.food_declaration_json(p_declaration_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'allergens', to_jsonb(d.allergens),
    'additives', (select coalesce(jsonb_agg(a.code order by a.sort_order, a.code::integer), '[]'::jsonb)
      from public.food_declaration_additives x join public.tenant_additives a on a.id = x.additive_id
      where x.declaration_id = d.id),
    'declaredAt', d.declared_at)
  from public.food_declarations d where d.id = p_declaration_id;
$$;

-- Declaration of an option item as the shop applies it: a linked item uses its product's declaration.
create function public.food_option_item_declaration_id(p_item_id uuid) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select case when i.linked_product_id is not null
    then (select d.id from public.food_declarations d where d.product_id = i.linked_product_id)
    else (select d.id from public.food_declarations d where d.option_item_id = i.id) end
  from public.product_option_group_items i where i.id = p_item_id;
$$;

create function public.food_tenant_additives_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'sortOrder', a.sort_order,
      'active', a.is_active,
      'inUse', exists (select 1 from public.food_declaration_additives x where x.additive_id = a.id))
    order by a.sort_order, a.code::integer), '[]'::jsonb)
  from public.tenant_additives a where a.tenant_id = p_tenant_id;
$$;

-- Validates and stores one declaration. p_declaration null removes it (information missing again).
-- Otherwise it must be {allergens: [code], additives: [code]}: allergen codes from food_allergens, additive codes
-- from the tenant's list. Returns the stored declaration as food_declaration_json.
create function public.food_write_declaration(p_tenant_id uuid, p_product_id uuid, p_item_id uuid, p_declaration jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_allergens text[]; v_codes text[]; v_additives uuid[]; v_id uuid; v_unknown text;
begin
  if p_declaration is null or jsonb_typeof(p_declaration) = 'null' then
    delete from public.food_declarations where tenant_id = p_tenant_id
      and (product_id = p_product_id or option_item_id = p_item_id);
    return null;
  end if;
  if jsonb_typeof(p_declaration) <> 'object' then raise exception 'declaration must be an object or null' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_object_keys(p_declaration) k where k not in ('allergens','additives')) then
    raise exception 'unknown declaration key (allowed: allergens, additives)' using errcode = '22023';
  end if;
  if jsonb_typeof(p_declaration -> 'allergens') is distinct from 'array' or jsonb_typeof(p_declaration -> 'additives') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_declaration -> 'allergens') e where jsonb_typeof(e) <> 'string')
     or exists (select 1 from jsonb_array_elements(p_declaration -> 'additives') e where jsonb_typeof(e) <> 'string') then
    raise exception 'allergens and additives must both be arrays of codes' using errcode = '22023';
  end if;

  select string_agg(c, ', ') into v_unknown from jsonb_array_elements_text(p_declaration -> 'allergens') c
    where not exists (select 1 from public.food_allergens a where a.code = c);
  if v_unknown is not null then raise exception 'unknown allergen code: %', v_unknown using errcode = '22023'; end if;
  select coalesce(array_agg(a.code order by a.sort_order), '{}') into v_allergens from public.food_allergens a
    where a.code in (select jsonb_array_elements_text(p_declaration -> 'allergens'));

  select coalesce(array_agg(distinct c), '{}') into v_codes from jsonb_array_elements_text(p_declaration -> 'additives') c;
  select string_agg(c, ', ') into v_unknown from unnest(v_codes) c
    where not exists (select 1 from public.tenant_additives a where a.tenant_id = p_tenant_id and a.code = c);
  if v_unknown is not null then raise exception 'unknown additive code: %', v_unknown using errcode = '22023'; end if;
  select coalesce(array_agg(a.id), '{}') into v_additives from public.tenant_additives a
    where a.tenant_id = p_tenant_id and a.code = any(v_codes);

  if p_product_id is not null then
    insert into public.food_declarations(tenant_id, product_id, allergens, declared_at, declared_by)
    values (p_tenant_id, p_product_id, v_allergens, now(), auth.uid())
    on conflict (product_id) do update set allergens = excluded.allergens, declared_at = now(), declared_by = auth.uid()
    returning id into v_id;
  else
    insert into public.food_declarations(tenant_id, option_item_id, allergens, declared_at, declared_by)
    values (p_tenant_id, p_item_id, v_allergens, now(), auth.uid())
    on conflict (option_item_id) do update set allergens = excluded.allergens, declared_at = now(), declared_by = auth.uid()
    returning id into v_id;
  end if;
  delete from public.food_declaration_additives where declaration_id = v_id and additive_id <> all(v_additives);
  insert into public.food_declaration_additives(tenant_id, declaration_id, additive_id)
  select p_tenant_id, v_id, unnest(v_additives) on conflict do nothing;
  return public.food_declaration_json(v_id);
end $$;

revoke all on function public.food_allergen_legend() from public, anon, authenticated;
revoke all on function public.food_declaration_json(uuid) from public, anon, authenticated;
revoke all on function public.food_option_item_declaration_id(uuid) from public, anon, authenticated;
revoke all on function public.food_tenant_additives_json(uuid) from public, anon, authenticated;
revoke all on function public.food_write_declaration(uuid, uuid, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- RPCs (admin UI, API and AI use the same ones)
-- ---------------------------------------------------------------------------------------------
-- Everything the admin needs: legend, the tenant's additives, every product and option item with its declaration,
-- the go-live counts (available products and active option items without a declaration) and whether the caller
-- may edit. Any member reads; suspended tenants stay readable.
create function public.get_food_info_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if public.tenant_member_role(p_tenant_id) is null then
    raise exception 'not allowed for this tenant' using errcode = '42501';
  end if;
  return (
    with product_rows as (
      select p.id, p.name, p.is_available, p.sort_order, public.food_declaration_json(d.id) as declaration
      from public.products p left join public.food_declarations d on d.product_id = p.id
      where p.tenant_id = p_tenant_id),
    item_rows as (
      select i.id, i.group_id, g.name as group_name, coalesce(lp.name, i.name) as name, i.is_active and g.is_active as is_active,
        i.linked_product_id, g.sort_order as group_sort, i.sort_order,
        public.food_declaration_json(public.food_option_item_declaration_id(i.id)) as declaration
      from public.product_option_group_items i
      join public.product_option_groups g on g.id = i.group_id
      left join public.products lp on lp.id = i.linked_product_id
      where i.tenant_id = p_tenant_id)
    select jsonb_build_object(
      'allergens', public.food_allergen_legend(),
      'additives', public.food_tenant_additives_json(p_tenant_id),
      'products', (select coalesce(jsonb_agg(jsonb_build_object('productId', id, 'name', name, 'isAvailable', is_available,
        'declaration', declaration) order by sort_order, name), '[]'::jsonb) from product_rows),
      'optionItems', (select coalesce(jsonb_agg(jsonb_build_object('itemId', id, 'groupId', group_id, 'groupName', group_name,
        'name', name, 'isActive', is_active, 'linkedProductId', linked_product_id, 'declaration', declaration)
        order by group_sort, group_name, sort_order, name), '[]'::jsonb) from item_rows),
      'missing', jsonb_build_object(
        'products', (select count(*) from product_rows where is_available and declaration is null),
        'optionItems', (select count(*) from item_rows where is_active and declaration is null)),
      'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}')));
end $$;
revoke all on function public.get_food_info_v1(uuid) from public, anon;
grant execute on function public.get_food_info_v1(uuid) to authenticated;

-- Sets (or with p_declaration null removes) the declaration of a product. p_declaration:
-- {"allergens": ["gluten","milk"], "additives": ["1","2"]}; both keys required, [] means none.
create function public.set_product_food_info_v1(p_tenant_id uuid, p_product_id uuid, p_declaration jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev jsonb; v_next jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.products where id = p_product_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'unknown product' using errcode = '22023'; end if;
  v_prev := public.food_declaration_json((select id from public.food_declarations where product_id = p_product_id));
  v_next := public.food_write_declaration(p_tenant_id, p_product_id, null, p_declaration);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_next is null then 'food_info.product_cleared' else 'food_info.product_declared' end,
    p_product_id::text, v_prev - 'declaredAt', v_next - 'declaredAt');
  return jsonb_build_object('productId', p_product_id, 'declaration', v_next);
end $$;
revoke all on function public.set_product_food_info_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_product_food_info_v1(uuid, uuid, jsonb, text) to authenticated;

-- Same for an option item that is not linked to a product (a linked item uses the product's declaration).
create function public.set_option_item_food_info_v1(p_tenant_id uuid, p_item_id uuid, p_declaration jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_linked uuid; v_prev jsonb; v_next jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select linked_product_id into v_linked from public.product_option_group_items where id = p_item_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'unknown option item' using errcode = '22023'; end if;
  if v_linked is not null then
    raise exception 'option item uses the declaration of its linked product %', v_linked using errcode = '22023';
  end if;
  v_prev := public.food_declaration_json((select id from public.food_declarations where option_item_id = p_item_id));
  v_next := public.food_write_declaration(p_tenant_id, null, p_item_id, p_declaration);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_next is null then 'food_info.option_item_cleared' else 'food_info.option_item_declared' end,
    p_item_id::text, v_prev - 'declaredAt', v_next - 'declaredAt');
  return jsonb_build_object('itemId', p_item_id, 'declaration', v_next);
end $$;
revoke all on function public.set_option_item_food_info_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_option_item_food_info_v1(uuid, uuid, jsonb, text) to authenticated;

-- Edits the tenant's additive list. p_changes: [{code, name?, active?, sortOrder?, remove?}]; a new code needs a
-- name. remove deletes an additive that no declaration uses (otherwise deactivate it). Returns the new list.
create function public.set_tenant_additives_v1(p_tenant_id uuid, p_changes jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev jsonb; v_next jsonb; v_change jsonb; v_code text; v_name text; v_id uuid;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_changes is null or jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) = 0 then
    raise exception 'changes must be a non-empty array' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_prev := public.food_tenant_additives_json(p_tenant_id);
  for v_change in select * from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(v_change) <> 'object' or exists (select 1 from jsonb_object_keys(v_change) k
        where k not in ('code','name','active','sortOrder','remove')) then
      raise exception 'each change must be an object with code, name, active, sortOrder or remove' using errcode = '22023';
    end if;
    v_code := btrim(v_change ->> 'code');
    if v_code is null or v_code !~ '^[1-9][0-9]{0,2}$' then
      raise exception 'additive code must be a number from 1 to 999' using errcode = '22023';
    end if;
    if (v_change ? 'active' and jsonb_typeof(v_change -> 'active') <> 'boolean')
       or (v_change ? 'remove' and jsonb_typeof(v_change -> 'remove') <> 'boolean')
       or (v_change ? 'sortOrder' and jsonb_typeof(v_change -> 'sortOrder') <> 'number')
       or (v_change ? 'name' and jsonb_typeof(v_change -> 'name') <> 'string') then
      raise exception 'invalid value types for additive %', v_code using errcode = '22023';
    end if;
    select id into v_id from public.tenant_additives where tenant_id = p_tenant_id and code = v_code;
    if (v_change ->> 'remove')::boolean then
      if v_id is null then raise exception 'unknown additive %', v_code using errcode = '22023'; end if;
      if exists (select 1 from public.food_declaration_additives where additive_id = v_id) then
        raise exception 'additive % is still declared on products or options; deactivate it instead', v_code using errcode = '23503';
      end if;
      delete from public.tenant_additives where id = v_id;
      continue;
    end if;
    v_name := btrim(v_change ->> 'name');
    if v_change ? 'name' and (v_name = '' or length(v_name) > 120) then
      raise exception 'additive name must be 1 to 120 characters' using errcode = '22023';
    end if;
    if v_id is null then
      if v_name is null then raise exception 'new additive % needs a name', v_code using errcode = '22023'; end if;
      insert into public.tenant_additives(tenant_id, code, name, sort_order, is_active)
      values (p_tenant_id, v_code, v_name, coalesce((v_change ->> 'sortOrder')::integer, v_code::integer),
        coalesce((v_change ->> 'active')::boolean, true));
    else
      update public.tenant_additives set
        name = coalesce(v_name, name),
        sort_order = coalesce((v_change ->> 'sortOrder')::integer, sort_order),
        is_active = coalesce((v_change ->> 'active')::boolean, is_active),
        updated_at = now()
      where id = v_id;
    end if;
  end loop;
  v_next := public.food_tenant_additives_json(p_tenant_id);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'food_info.additives_updated', 'tenant_additives',
    jsonb_build_object('additives', v_prev), jsonb_build_object('additives', v_next));
  return v_next;
end $$;
revoke all on function public.set_tenant_additives_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_tenant_additives_v1(uuid, jsonb, text) to authenticated;

-- Public shop: legend, the additives in use or offered, and the declarations of available products and of
-- active option items, keyed by id. A product or item missing from the maps has no declaration.
-- null for an unknown or suspended tenant.
create function public.get_storefront_food_info_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'allergens', public.food_allergen_legend(),
    'additives', (select coalesce(jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name)
        order by a.sort_order, a.code::integer), '[]'::jsonb)
      from public.tenant_additives a where a.tenant_id = t.id
        and (a.is_active or exists (select 1 from public.food_declaration_additives x where x.additive_id = a.id))),
    'products', (select coalesce(jsonb_object_agg(p.id, public.food_declaration_json(d.id) - 'declaredAt'), '{}'::jsonb)
      from public.products p join public.food_declarations d on d.product_id = p.id
      where p.tenant_id = t.id and p.is_available),
    'optionItems', (select coalesce(jsonb_object_agg(x.id, public.food_declaration_json(x.declaration_id) - 'declaredAt'), '{}'::jsonb)
      from (select i.id, public.food_option_item_declaration_id(i.id) as declaration_id
        from public.product_option_group_items i join public.product_option_groups g on g.id = i.group_id
        where i.tenant_id = t.id and i.is_active and g.is_active) x
      where x.declaration_id is not null))
  from public.tenants t where t.id = p_tenant_id and t.is_active;
$$;
revoke all on function public.get_storefront_food_info_v1(uuid) from public;
grant execute on function public.get_storefront_food_info_v1(uuid) to anon, authenticated;
