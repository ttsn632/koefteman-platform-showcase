-- Upselling (plan B7, docs/UPSELLING.md): at most one suggestion per step of the shop, from rules the restaurant keeps in
-- the admin (Marketing -> Upselling), with a switch for everything and one per rule, and the numbers per rule (shown,
-- accepted, extra revenue).
-- * Steps: 'product' (product window: "Zum Menü machen", the menu dialog of A4), 'add' (on adding a product: "Dazu ein
--   Ayran?"), 'cart' (in the cart), 'checkout' (before paying).
-- * upsell_settings: the restaurant's switch (no row = on). upsell_rules: the rules. upsell_impressions: one row per
--   suggestion the shop was given (shown) and whether it was taken (accepted, with the extra revenue).
-- * get_upsell_suggestion_v1(tenant, step, items, product): public, rate-limited like the quote (cart_quote). The first
--   matching rule whose suggestion can be offered wins: rules for the product before rules for its category before rules
--   for everything, then the oldest. Prices come from the server: price_cart for a product, the menu offer of
--   get_storefront_menus_v1 for a menu (what the "Zum Menü machen" box always showed). Records the impression.
-- * accept_upsell_suggestion_v1(tenant, impression, item): public. The shop reports the line it added for a suggestion;
--   the server prices it with price_cart (a menu minus its main dish with that dish's options) and records it once.
-- * get_upsell_rules_v1, save_upsell_rule_v1, delete_upsell_rule_v1, set_upsell_enabled_v1: owners and admins of an
--   active tenant, audited in tenant_admin_audit_events; the admin, an API client and an AI use the same calls.
-- * Every tenant gets the rule "Zum Menü machen" (product window, every product, best menu), so the box of A4 stays
--   on until the restaurant switches it off.

-- ---------------------------------------------------------------------------------------------
-- Tables. Written by the RPCs below only; owners and admins read their own rows.
-- ---------------------------------------------------------------------------------------------
create table public.upsell_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  is_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
comment on table public.upsell_settings is 'The restaurant''s switch for all upselling suggestions in the shop (no row = on).';

create table public.upsell_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  step text not null check (step in ('product','add','cart','checkout')),
  headline text check (headline is null or length(btrim(headline)) between 1 and 120),
  trigger_product_id uuid,
  trigger_category_id uuid,
  suggest_product_id uuid,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint upsell_rules_one_trigger check (trigger_product_id is null or trigger_category_id is null),
  -- The product window suggests a menu (null = the best menu for the product); the other steps a product.
  constraint upsell_rules_suggestion check (step = 'product' or suggest_product_id is not null),
  constraint upsell_rules_trigger_product_fk foreign key (tenant_id, trigger_product_id)
    references public.products(tenant_id, id) on delete cascade,
  constraint upsell_rules_trigger_category_fk foreign key (tenant_id, trigger_category_id)
    references public.categories(tenant_id, id) on delete cascade,
  constraint upsell_rules_suggest_product_fk foreign key (tenant_id, suggest_product_id)
    references public.products(tenant_id, id) on delete cascade
);
create index upsell_rules_tenant_step_idx on public.upsell_rules(tenant_id, step) where is_active;
comment on table public.upsell_rules is
  'Upselling rules: in step, when the trigger (a product, a category or anything) matches, suggest suggest_product_id.';

create table public.upsell_impressions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  rule_id uuid not null,
  step text not null check (step in ('product','add','cart','checkout')),
  product_id uuid not null,
  price_cents integer not null check (price_cents >= 0),
  shown_at timestamptz not null default now(),
  accepted_at timestamptz,
  extra_cents integer check (extra_cents >= 0),
  constraint upsell_impressions_accepted check ((accepted_at is null) = (extra_cents is null)),
  foreign key (tenant_id, rule_id) references public.upsell_rules(tenant_id, id) on delete cascade
);
create index upsell_impressions_rule_idx on public.upsell_impressions(tenant_id, rule_id);
comment on table public.upsell_impressions is
  'One suggestion the shop was given (price_cents: its server price then) and, once taken, the extra revenue (price_cart).';

alter table public.upsell_settings enable row level security;
alter table public.upsell_rules enable row level security;
alter table public.upsell_impressions enable row level security;
revoke all on table public.upsell_settings, public.upsell_rules, public.upsell_impressions from public, anon, authenticated;
grant select on table public.upsell_settings, public.upsell_rules, public.upsell_impressions to authenticated;
grant select, insert, update, delete on table public.upsell_settings, public.upsell_rules, public.upsell_impressions to service_role;
create policy upsell_settings_manager_select on public.upsell_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy upsell_rules_manager_select on public.upsell_rules for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy upsell_impressions_manager_select on public.upsell_impressions for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- The default rule "Zum Menü machen" for every tenant, existing and new.
-- ---------------------------------------------------------------------------------------------
create function public.seed_upsell_rules() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.upsell_rules(tenant_id, name, step) values (new.id, 'Zum Menü machen', 'product');
  return new;
end $$;
revoke all on function public.seed_upsell_rules() from public, anon, authenticated;
create trigger tenants_seed_upsell_rules after insert on public.tenants
  for each row execute function public.seed_upsell_rules();
insert into public.upsell_rules(tenant_id, name, step) select id, 'Zum Menü machen', 'product' from public.tenants;

-- ---------------------------------------------------------------------------------------------
-- What a suggestion offers, read-only; null when it cannot be offered now.
-- upsell_menu_offer(tenant, menu or null, product): the "Zum Menü machen" box of the product: the menu (or, without one,
-- every menu) of the shop that starts with the product, the one with the largest saving, then in menu order. Price and
-- saving are the menu's offer with this product as main dish (menu_offer, as on the menu card).
-- upsell_product_quote(tenant, product): price_cart's answer for one unit of the product; a product with required options
-- is priced with its preselected options ("needsOptions": true). Not ok with an option_% code: a required option group
-- has no valid preselection, so the product is never suggested (the admin shows that per rule).
-- upsell_product_offer(tenant, product, exclude): a product that is in the shop, not sold out, not a menu, has its
-- allergen declaration and is not in exclude (the cart and the product just added), at its gross price before
-- promotions (subtotalCents of upsell_product_quote); with required options it needs the product window (needsOptions).
-- ---------------------------------------------------------------------------------------------
create function public.upsell_menu_offer(p_tenant_id uuid, p_menu_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('kind', 'menu', 'productId', p.id, 'productName', p.name, 'imageUrl', p.image_url,
      'priceCents', (l -> 'offer' ->> 'priceCents')::integer, 'savingsCents', (l -> 'offer' ->> 'savingsCents')::integer,
      'needsOptions', true, 'leadItemId', l ->> 'itemId')
  from jsonb_array_elements(public.get_storefront_menus_v1(p_tenant_id)) with ordinality x(m, n)
  cross join lateral jsonb_array_elements(m -> 'leads') l
  join public.products p on p.tenant_id = p_tenant_id and p.id = (m ->> 'productId')::uuid
  where l ->> 'productId' = p_product_id::text and jsonb_typeof(l -> 'offer') = 'object'
    and (p_menu_id is null or p.id = p_menu_id)
  order by (l -> 'offer' ->> 'savingsCents')::integer desc, n
  limit 1
$$;
revoke all on function public.upsell_menu_offer(uuid, uuid, uuid) from public, anon, authenticated;

create function public.upsell_product_quote(p_tenant_id uuid, p_product_id uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare v_quote jsonb; v_defaults jsonb;
begin
  v_quote := public.price_cart(p_tenant_id, null, '{}'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', p_product_id, 'quantity', 1)));
  if (v_quote ->> 'ok')::boolean or coalesce(v_quote -> 'error' ->> 'code', '') not like 'option\_%' then return v_quote; end if;
  select coalesce(jsonb_agg(i.id order by gp.sort_order, g.sort_order, g.id, i.sort_order, i.id), '[]'::jsonb) into v_defaults
  from public.product_option_group_products gp
  join public.product_option_groups g on g.id = gp.group_id and g.tenant_id = gp.tenant_id and g.kind = 'options' and g.is_active
  join public.product_option_group_items i on i.group_id = g.id and i.tenant_id = g.tenant_id and i.is_active and i.default_selected
  where gp.tenant_id = p_tenant_id and gp.product_id = p_product_id;
  return public.price_cart(p_tenant_id, null, '{}'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', p_product_id, 'quantity', 1, 'option_ids', v_defaults)))
    || jsonb_build_object('needsOptions', true);
end $$;
revoke all on function public.upsell_product_quote(uuid, uuid) from public, anon, authenticated;

create function public.upsell_product_offer(p_tenant_id uuid, p_product_id uuid, p_exclude uuid[]) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare v_product record; v_quote jsonb;
begin
  if p_product_id = any(p_exclude) then return null; end if;
  select p.id, p.name, p.image_url into v_product from public.products p
  where p.tenant_id = p_tenant_id and p.id = p_product_id and p.is_available and not p.is_sold_out
    and not exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id)
    and exists (select 1 from public.food_declarations d where d.tenant_id = p.tenant_id and d.product_id = p.id);
  if not found then return null; end if;
  v_quote := public.upsell_product_quote(p_tenant_id, p_product_id);
  if not (v_quote ->> 'ok')::boolean then return null; end if;
  return jsonb_build_object('kind', 'product', 'productId', v_product.id, 'productName', v_product.name,
    'imageUrl', v_product.image_url, 'priceCents', (v_quote ->> 'subtotalCents')::integer,
    'needsOptions', coalesce((v_quote ->> 'needsOptions')::boolean, false));
end $$;
revoke all on function public.upsell_product_offer(uuid, uuid, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's suggestion for one step. p_items: the cart as the order sends it (product_id per line; at most 100 lines).
-- p_product_id: the product of the product window ('product') or the product just added ('add'); the cart steps match
-- their rules against every product in the cart and its category. Returns null (switched off, tenant not active,
-- nothing matches) or {"impressionId", "ruleId", "step", "headline", "kind" ('menu' | 'product'), "productId",
-- "productName", "imageUrl", "priceCents", "needsOptions" (accepting opens the product window or the menu dialog),
-- "savingsCents" and "leadItemId" (menu only: the main dish in the menu's first slot)}.
-- ---------------------------------------------------------------------------------------------
create function public.get_upsell_suggestion_v1(p_tenant_id uuid, p_step text, p_items jsonb default '[]'::jsonb,
  p_product_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_items jsonb := coalesce(nullif(p_items, 'null'::jsonb), '[]'::jsonb); v_cart uuid[];
  v_categories uuid[]; v_category uuid; v_rule record; v_offer jsonb; v_impression uuid;
begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'cart_quote', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many quotes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if p_step is null or p_step not in ('product','add','cart','checkout') then
    raise exception 'Invalid upsell step' using errcode = '22023', hint = 'upsell_step_invalid';
  end if;
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) > 100 then
    raise exception 'Invalid cart' using errcode = '22023', hint = 'upsell_cart_invalid';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active)
     or exists (select 1 from public.upsell_settings where tenant_id = p_tenant_id and not is_enabled) then
    return null;
  end if;
  select coalesce(array_agg(distinct (x ->> 'product_id')::uuid), '{}') into v_cart
  from jsonb_array_elements(v_items) x where jsonb_typeof(x) = 'object' and x ->> 'product_id' is not null;
  if p_step in ('product','add') then
    if p_product_id is null then return null; end if;
    select category_id into v_category from public.products where tenant_id = p_tenant_id and id = p_product_id;
    if not found then return null; end if;
  else
    if cardinality(v_cart) = 0 then return null; end if;
    select coalesce(array_agg(distinct category_id) filter (where category_id is not null), '{}') into v_categories
    from public.products where tenant_id = p_tenant_id and id = any(v_cart);
  end if;

  for v_rule in
    select r.id, r.headline, r.suggest_product_id from public.upsell_rules r
    where r.tenant_id = p_tenant_id and r.step = p_step and r.is_active
      and ((r.trigger_product_id is null and r.trigger_category_id is null)
        or (p_step in ('product','add') and (r.trigger_product_id = p_product_id or r.trigger_category_id = v_category))
        or (p_step in ('cart','checkout') and (r.trigger_product_id = any(v_cart) or r.trigger_category_id = any(v_categories))))
    order by case when r.trigger_product_id is not null then 0 when r.trigger_category_id is not null then 1 else 2 end,
      r.created_at, r.id
  loop
    v_offer := case when p_step = 'product' then public.upsell_menu_offer(p_tenant_id, v_rule.suggest_product_id, p_product_id)
      else public.upsell_product_offer(p_tenant_id, v_rule.suggest_product_id, v_cart || p_product_id) end;
    exit when v_offer is not null;
  end loop;
  if v_offer is null then return null; end if;

  insert into public.upsell_impressions(tenant_id, rule_id, step, product_id, price_cents)
  values (p_tenant_id, v_rule.id, p_step, (v_offer ->> 'productId')::uuid, (v_offer ->> 'priceCents')::integer)
  returning id into v_impression;
  return v_offer || jsonb_build_object('impressionId', v_impression, 'ruleId', v_rule.id, 'step', p_step,
    'headline', v_rule.headline);
end $$;
revoke all on function public.get_upsell_suggestion_v1(uuid, text, jsonb, uuid) from public;
grant execute on function public.get_upsell_suggestion_v1(uuid, text, jsonb, uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The shop took a suggestion: p_item is the line it added, as the order sends it (one unit; a menu with its slots and
-- the options of its products). Counts once per impression, within a day of being shown, when the line is the
-- suggested product and price_cart prices it. Extra revenue: the line's gross price before promotions; for a menu ("Zum Menü machen") the menu
-- minus its main dish with that dish's options (0 when the dish alone cannot be priced). Returns {"accepted": boolean}.
-- ---------------------------------------------------------------------------------------------
create function public.accept_upsell_suggestion_v1(p_tenant_id uuid, p_impression_id uuid, p_item jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_impression public.upsell_impressions; v_item jsonb; v_quote jsonb; v_base jsonb; v_extra integer;
  v_dish uuid;
begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'cart_quote', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many quotes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if p_item is null or jsonb_typeof(p_item) <> 'object' or jsonb_typeof(p_item -> 'product_id') is distinct from 'string' then
    raise exception 'Invalid upsell item' using errcode = '22023', hint = 'upsell_item_invalid';
  end if;
  select * into v_impression from public.upsell_impressions
  where id = p_impression_id and tenant_id = p_tenant_id for update;
  if not found or v_impression.accepted_at is not null or v_impression.shown_at < now() - interval '1 day'
     or lower(p_item ->> 'product_id') <> v_impression.product_id::text then
    return jsonb_build_object('accepted', false);
  end if;
  v_item := (p_item - 'stamp_card_id') || jsonb_build_object('quantity', 1);
  v_quote := public.price_cart(p_tenant_id, null, '{}'::jsonb, jsonb_build_array(v_item));
  if not (v_quote ->> 'ok')::boolean then return jsonb_build_object('accepted', false); end if;
  v_extra := (v_quote ->> 'subtotalCents')::integer;
  if v_impression.step = 'product' then
    select i.linked_product_id into v_dish from public.product_option_group_items i
    where i.tenant_id = p_tenant_id and i.id::text = lower(v_item -> 'option_ids' ->> 0);
    v_base := public.price_cart(p_tenant_id, null, '{}'::jsonb, jsonb_build_array(jsonb_build_object('product_id', v_dish,
      'quantity', 1, 'option_ids', coalesce(v_item -> 'component_options' -> 0, '[]'::jsonb))));
    v_extra := case when v_dish is not null and (v_base ->> 'ok')::boolean then v_extra - (v_base ->> 'subtotalCents')::integer else 0 end;
  end if;
  update public.upsell_impressions set accepted_at = now(), extra_cents = greatest(v_extra, 0) where id = v_impression.id;
  return jsonb_build_object('accepted', true);
end $$;
revoke all on function public.accept_upsell_suggestion_v1(uuid, uuid, jsonb) from public;
grant execute on function public.accept_upsell_suggestion_v1(uuid, uuid, jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin (Marketing -> Upselling), API and AI: owners and admins of the tenant.
-- upsell_rule_snapshot(rule): the rule as the audit trail and the admin show it.
-- get_upsell_rules_v1(tenant): {"canEdit", "isEnabled", "rules": [snapshot + {"id", "createdAt", "shown", "accepted",
-- "extraCents", "missingDefaults" (the suggested product has a required option group without a valid preselection, so
-- the shop never suggests it)}]} in step order, then as the shop tries them.
-- ---------------------------------------------------------------------------------------------
create function public.upsell_rule_snapshot(p_rule_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', r.name, 'step', r.step, 'headline', r.headline, 'triggerProductId', r.trigger_product_id,
    'triggerCategoryId', r.trigger_category_id, 'suggestProductId', r.suggest_product_id, 'isActive', r.is_active)
  from public.upsell_rules r where r.id = p_rule_id
$$;
revoke all on function public.upsell_rule_snapshot(uuid) from public, anon, authenticated;

create function public.get_upsell_rules_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'isEnabled', coalesce((select is_enabled from public.upsell_settings where tenant_id = p_tenant_id), true),
    'rules', coalesce((
      select jsonb_agg(public.upsell_rule_snapshot(r.id) || jsonb_build_object('id', r.id, 'createdAt', r.created_at,
          'shown', s.shown, 'accepted', s.accepted, 'extraCents', s.extra_cents,
          'missingDefaults', r.step <> 'product' and r.suggest_product_id is not null
            and coalesce(public.upsell_product_quote(r.tenant_id, r.suggest_product_id) -> 'error' ->> 'code', '') like 'option\_%')
        order by array_position(array['product','add','cart','checkout'], r.step),
          case when r.trigger_product_id is not null then 0 when r.trigger_category_id is not null then 1 else 2 end, r.created_at, r.id)
      from public.upsell_rules r
      cross join lateral (select count(*) shown, count(i.accepted_at) accepted, coalesce(sum(i.extra_cents), 0) extra_cents
        from public.upsell_impressions i where i.tenant_id = r.tenant_id and i.rule_id = r.id) s
      where r.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.get_upsell_rules_v1(uuid) from public, anon;
grant execute on function public.get_upsell_rules_v1(uuid) to authenticated;

-- p_rule: {"id" (null = new), "name", "step", "headline" (null = the shop's text), "triggerProductId",
-- "triggerCategoryId" (at most one; neither = every product), "suggestProductId", "isActive"}. Step 'product' suggests a
-- menu (null = the best menu for the product) for a product that is not a menu; the other steps suggest a product that
-- is not a menu and not the trigger product (a menu may trigger them). At most 50 rules per tenant. Refusals: 'invalid upsell rule',
-- 'unknown product', 'unknown category', 'not a menu', 'menu not allowed' (22023), 'too many upsell rules' (23514),
-- 'upsell rule not found' (P0002), role 42501. Returns get_upsell_rules_v1 || {"savedId"}.
create function public.save_upsell_rule_v1(p_tenant_id uuid, p_rule jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_step text; v_headline text; v_trigger_product uuid;
  v_trigger_category uuid; v_suggest uuid; v_active boolean; v_before jsonb; v_after jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_rule is null or jsonb_typeof(p_rule) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_rule) k
       where k not in ('id','name','step','headline','triggerProductId','triggerCategoryId','suggestProductId','isActive'))
     or coalesce(jsonb_typeof(p_rule -> 'id'), 'null') not in ('null','string')
     or jsonb_typeof(p_rule -> 'name') is distinct from 'string'
     or jsonb_typeof(p_rule -> 'step') is distinct from 'string'
     or coalesce(jsonb_typeof(p_rule -> 'headline'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_rule -> 'triggerProductId'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_rule -> 'triggerCategoryId'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_rule -> 'suggestProductId'), 'null') not in ('null','string')
     or jsonb_typeof(p_rule -> 'isActive') is distinct from 'boolean' then
    raise exception 'invalid upsell rule' using errcode = '22023';
  end if;
  begin
    v_id := (p_rule ->> 'id')::uuid;
    v_trigger_product := (p_rule ->> 'triggerProductId')::uuid;
    v_trigger_category := (p_rule ->> 'triggerCategoryId')::uuid;
    v_suggest := (p_rule ->> 'suggestProductId')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid upsell rule' using errcode = '22023';
  end;
  v_name := btrim(p_rule ->> 'name');
  v_step := p_rule ->> 'step';
  v_headline := nullif(btrim(coalesce(p_rule ->> 'headline', '')), '');
  v_active := (p_rule ->> 'isActive')::boolean;
  if length(v_name) not between 1 and 80 or v_step not in ('product','add','cart','checkout')
     or length(v_headline) > 120 or (v_trigger_product is not null and v_trigger_category is not null)
     or (v_step <> 'product' and v_suggest is null) or v_suggest = v_trigger_product then
    raise exception 'invalid upsell rule' using errcode = '22023';
  end if;
  if (v_trigger_product is not null and not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_trigger_product))
     or (v_suggest is not null and not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_suggest)) then
    raise exception 'unknown product' using errcode = '22023';
  end if;
  if v_trigger_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_trigger_category) then
    raise exception 'unknown category' using errcode = '22023';
  end if;
  if v_step = 'product' and v_suggest is not null
     and not exists (select 1 from public.product_bundles where tenant_id = p_tenant_id and product_id = v_suggest) then
    raise exception 'not a menu' using errcode = '22023';
  end if;
  if exists (select 1 from public.product_bundles where tenant_id = p_tenant_id
       and ((v_step = 'product' and product_id = v_trigger_product) or (v_step <> 'product' and product_id = v_suggest))) then
    raise exception 'menu not allowed' using errcode = '22023';
  end if;
  -- Serializes the rule writes of a tenant (rule limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    perform 1 from public.upsell_rules where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'upsell rule not found' using errcode = 'P0002'; end if;
    v_before := public.upsell_rule_snapshot(v_id);
    update public.upsell_rules set name = v_name, step = v_step, headline = v_headline, trigger_product_id = v_trigger_product,
      trigger_category_id = v_trigger_category, suggest_product_id = v_suggest, is_active = v_active, updated_at = now()
    where id = v_id;
  else
    if (select count(*) from public.upsell_rules where tenant_id = p_tenant_id) >= 50 then
      raise exception 'too many upsell rules' using errcode = '23514';
    end if;
    insert into public.upsell_rules(tenant_id, name, step, headline, trigger_product_id, trigger_category_id, suggest_product_id, is_active)
    values (p_tenant_id, v_name, v_step, v_headline, v_trigger_product, v_trigger_category, v_suggest, v_active)
    returning id into v_id;
  end if;
  v_after := public.upsell_rule_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'upsell_rule.created' else 'upsell_rule.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_upsell_rules_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_upsell_rule_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_upsell_rule_v1(uuid, jsonb, text) to authenticated;

-- Removes a rule with its numbers. Returns get_upsell_rules_v1.
create function public.delete_upsell_rule_v1(p_tenant_id uuid, p_rule_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.upsell_rules where id = p_rule_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'upsell rule not found' using errcode = 'P0002'; end if;
  v_before := public.upsell_rule_snapshot(p_rule_id);
  delete from public.upsell_rules where id = p_rule_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'upsell_rule.deleted', p_rule_id::text, v_before, null);
  return public.get_upsell_rules_v1(p_tenant_id);
end $$;
revoke all on function public.delete_upsell_rule_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_upsell_rule_v1(uuid, uuid, text) to authenticated;

-- The switch for all suggestions. Returns get_upsell_rules_v1.
create function public.set_upsell_enabled_v1(p_tenant_id uuid, p_enabled boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_enabled is null then raise exception 'invalid upsell setting' using errcode = '22023'; end if;
  select is_enabled into v_before from public.upsell_settings where tenant_id = p_tenant_id for update;
  v_before := coalesce(v_before, true);
  insert into public.upsell_settings(tenant_id, is_enabled) values (p_tenant_id, p_enabled)
  on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, updated_at = now();
  if v_before is distinct from p_enabled then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'upsell.updated', 'upsell',
      jsonb_build_object('isEnabled', v_before), jsonb_build_object('isEnabled', p_enabled));
  end if;
  return public.get_upsell_rules_v1(p_tenant_id);
end $$;
revoke all on function public.set_upsell_enabled_v1(uuid, boolean, text) from public, anon;
grant execute on function public.set_upsell_enabled_v1(uuid, boolean, text) to authenticated;
