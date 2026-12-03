-- Zutaten (docs/ZUTATEN.md), step 1: the list of a business's ingredients (not its products) with what the supplier
-- sells and what it costs gross, so the owner can enter the purchase prices once by hand. Steps 2 and 3 (a recipe per
-- product, the cost of goods computed from it, price proposals) are not built: no link to products, no recipe tables,
-- and nothing of products, their purchase price (EK), the price formula or Usta changes.
--
-- public.ingredients, one row per ingredient of a business:
--   name               1-120 characters, trimmed, single spaces, NFC; unique per business ignoring case
--                      (index ingredients_tenant_name_key), so "Tomate" and "tomate" cannot both exist.
--   purchase_unit      what the supplier sells it in: kg | g | l | ml | piece (Stück) | pack (Packung).
--   purchase_quantity  how many of that unit one purchase is, > 0 and at most 100000, up to three decimals
--                      (e.g. 10 kg, 0,5 l, 50 Stück, 1 Packung).
--   gross_price_cents  what that purchase costs gross (with VAT) from the supplier, 0 to 10000000 cents; null = not
--                      entered yet (the list from the menu is created first, the prices follow).
--   supplier           optional, 1-120 characters (trimmed, NFC) or null.
-- Owners and admins of the business read the rows (RLS); staff, cashier, kitchen, driver, other businesses and guests
-- get none. Only the RPCs below write them (members have no insert, update or delete on the table).
--
-- * save_ingredient_v1(tenant, ingredient id or null, ingredient, source): creates (id null) or changes one ingredient.
--   p_ingredient: {"name", "purchaseUnit", "purchaseQuantity", "grossPriceCents" (whole cents or null), "supplier"
--   (string or null)}, all five keys required. Refusals: 'invalid ingredient' (22023, hint invalid_ingredient), a name
--   the business already has (23505, hint duplicate_name), unknown id (P0002, hint not_found). Saving the same values
--   again changes nothing. Audited as ingredient.created / ingredient.updated.
-- * delete_ingredient_v1(tenant, ingredient id, source): deletes one; unknown id P0002 (hint not_found). Audited as
--   ingredient.deleted.
-- Both: owners and admins of an active business (tenant_manager_role, else 42501). The owner types the prices, so a
-- caller that declares p_source 'ai' (Usta) is refused (42501, hint ai_not_allowed); p_source is self-declared audit
-- metadata, the refusal stops a well-behaved AI client and is not an enforced boundary. Explicit grants on the new
-- table and functions (docs/DATA_API_GRANTS.md). No seed: the first list comes from the menu only after the owner has
-- checked it.

create table public.ingredients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null
    constraint ingredients_name_check check (name = btrim(name) and name !~ '\s{2}' and char_length(name) between 1 and 120
      and name is nfc normalized),
  purchase_unit text not null
    constraint ingredients_purchase_unit_check check (purchase_unit in ('kg', 'g', 'l', 'ml', 'piece', 'pack')),
  purchase_quantity numeric(10,3) not null
    constraint ingredients_purchase_quantity_check check (purchase_quantity > 0 and purchase_quantity <= 100000),
  gross_price_cents integer
    constraint ingredients_gross_price_cents_check check (gross_price_cents between 0 and 10000000),
  supplier text
    constraint ingredients_supplier_check check (supplier is null or (supplier = btrim(supplier) and char_length(supplier) between 1 and 120
      and supplier is nfc normalized)),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index ingredients_tenant_name_key on public.ingredients(tenant_id, lower(name));
comment on table public.ingredients is
  'Zutaten (docs/ZUTATEN.md): ingredients of a business with purchase unit, quantity, gross price and supplier. Owners and admins only; written by save_ingredient_v1 / delete_ingredient_v1.';
comment on column public.ingredients.purchase_unit is 'kg | g | l | ml | piece | pack: what the supplier sells it in.';
comment on column public.ingredients.purchase_quantity is 'How many purchase units one purchase is (e.g. 10 kg, 50 pieces).';
comment on column public.ingredients.gross_price_cents is 'Gross (with VAT) price of one purchase from the supplier, cents; null = not entered yet.';
alter table public.ingredients enable row level security;
revoke all on table public.ingredients from public, anon, authenticated, service_role;
grant select on table public.ingredients to authenticated;
grant select on table public.ingredients to service_role;
create policy ingredients_manager_read on public.ingredients for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

create function public.ingredient_json(i public.ingredients) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'purchaseUnit', i.purchase_unit, 'purchaseQuantity', i.purchase_quantity,
    'grossPriceCents', i.gross_price_cents, 'supplier', i.supplier, 'createdAt', i.created_at, 'updatedAt', i.updated_at)
$$;
revoke all on function public.ingredient_json(public.ingredients) from public, anon, authenticated;

-- The audited values of an ingredient (no timestamps).
create function public.ingredient_audit_json(i public.ingredients) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when i.id is null then null else jsonb_build_object('name', i.name, 'purchaseUnit', i.purchase_unit,
    'purchaseQuantity', i.purchase_quantity, 'grossPriceCents', i.gross_price_cents, 'supplier', i.supplier) end
$$;
revoke all on function public.ingredient_audit_json(public.ingredients) from public, anon, authenticated;

-- Owners and admins of an active business, never Usta; returns the caller's role.
create function public.ingredient_writer_role(p_tenant_id uuid, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_source = 'ai' then
    raise exception 'Purchase prices are entered by the owner, not by Usta' using errcode = '42501', hint = 'ai_not_allowed';
  end if;
  return v_role;
end $$;
revoke all on function public.ingredient_writer_role(uuid, text) from public, anon, authenticated;

create function public.save_ingredient_v1(p_tenant_id uuid, p_ingredient_id uuid, p_ingredient jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_name text; v_unit text; v_quantity numeric; v_price numeric; v_supplier text;
  v_prev public.ingredients; v_row public.ingredients; begin
  v_role := public.ingredient_writer_role(p_tenant_id, p_source);
  if p_ingredient is null or jsonb_typeof(p_ingredient) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_ingredient) k)
        is distinct from array['grossPriceCents', 'name', 'purchaseQuantity', 'purchaseUnit', 'supplier']
     or jsonb_typeof(p_ingredient -> 'name') <> 'string'
     or jsonb_typeof(p_ingredient -> 'purchaseUnit') <> 'string'
     or jsonb_typeof(p_ingredient -> 'purchaseQuantity') <> 'number'
     or jsonb_typeof(p_ingredient -> 'grossPriceCents') not in ('null', 'number')
     or jsonb_typeof(p_ingredient -> 'supplier') not in ('null', 'string') then
    raise exception 'invalid ingredient' using errcode = '22023', hint = 'invalid_ingredient';
  end if;
  v_name := btrim(regexp_replace(normalize(p_ingredient ->> 'name', nfc), '\s+', ' ', 'g'));
  v_unit := p_ingredient ->> 'purchaseUnit';
  v_quantity := (p_ingredient ->> 'purchaseQuantity')::numeric;
  v_price := (p_ingredient ->> 'grossPriceCents')::numeric;
  v_supplier := nullif(btrim(regexp_replace(normalize(coalesce(p_ingredient ->> 'supplier', ''), nfc), '\s+', ' ', 'g')), '');
  if char_length(v_name) not between 1 and 120 or v_unit not in ('kg', 'g', 'l', 'ml', 'piece', 'pack')
     or v_quantity <= 0 or v_quantity > 100000 or v_quantity <> round(v_quantity, 3)
     or v_price <> trunc(v_price) or v_price not between 0 and 10000000
     or char_length(v_supplier) > 120 then
    raise exception 'invalid ingredient' using errcode = '22023', hint = 'invalid_ingredient';
  end if;

  if p_ingredient_id is not null then
    select * into v_prev from public.ingredients where tenant_id = p_tenant_id and id = p_ingredient_id for update;
    if not found then raise exception 'ingredient not found' using errcode = 'P0002', hint = 'not_found'; end if;
    if v_prev.name = v_name and v_prev.purchase_unit = v_unit and v_prev.purchase_quantity = v_quantity
       and v_prev.gross_price_cents is not distinct from v_price and v_prev.supplier is not distinct from v_supplier then
      return public.ingredient_json(v_prev);
    end if;
  end if;
  if exists (select 1 from public.ingredients where tenant_id = p_tenant_id and lower(name) = lower(v_name)
             and id is distinct from p_ingredient_id) then
    raise exception 'The business already has an ingredient of this name' using errcode = '23505', hint = 'duplicate_name';
  end if;
  begin
    if p_ingredient_id is null then
      insert into public.ingredients(tenant_id, name, purchase_unit, purchase_quantity, gross_price_cents, supplier, created_by, updated_by)
      values (p_tenant_id, v_name, v_unit, v_quantity, v_price, v_supplier, auth.uid(), auth.uid())
      returning * into v_row;
    else
      update public.ingredients set name = v_name, purchase_unit = v_unit, purchase_quantity = v_quantity, gross_price_cents = v_price,
        supplier = v_supplier, updated_by = auth.uid(), updated_at = now()
      where tenant_id = p_tenant_id and id = p_ingredient_id
      returning * into v_row;
    end if;
  exception when unique_violation then
    raise exception 'The business already has an ingredient of this name' using errcode = '23505', hint = 'duplicate_name';
  end;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when p_ingredient_id is null then 'ingredient.created' else 'ingredient.updated' end, v_row.id::text,
    public.ingredient_audit_json(v_prev), public.ingredient_audit_json(v_row));
  return public.ingredient_json(v_row);
end $$;
revoke all on function public.save_ingredient_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.save_ingredient_v1(uuid, uuid, jsonb, text) to authenticated;

create function public.delete_ingredient_v1(p_tenant_id uuid, p_ingredient_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.ingredients; begin
  v_role := public.ingredient_writer_role(p_tenant_id, p_source);
  delete from public.ingredients where tenant_id = p_tenant_id and id = p_ingredient_id returning * into v_prev;
  if v_prev.id is null then raise exception 'ingredient not found' using errcode = 'P0002', hint = 'not_found'; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'ingredient.deleted', v_prev.id::text, public.ingredient_audit_json(v_prev), null);
  return jsonb_build_object('id', v_prev.id, 'deleted', true);
end $$;
revoke all on function public.delete_ingredient_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_ingredient_v1(uuid, uuid, text) to authenticated;
