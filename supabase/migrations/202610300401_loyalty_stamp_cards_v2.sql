-- Stamp card 2.0 (docs/TREUEPROGRAMM.md), stage 1 of the loyalty programme, PR 2 of 5: a card counts pieces or orders,
-- with filters, and every redemption keeps the variable cost of its reward.
-- * loyalty_stamp_cards gains count_unit ('item': each qualifying piece is a stamp, as before; 'order': each counted
--   order with at least one qualifying piece is one stamp), all_products (every product qualifies), order_types and
--   payment_methods (null = all), min_order_cents (goods value before discounts, orders.subtotal_cents),
--   one_order_per_day (calendar day in the tenant's time zone), a time window time_from / time_until (the local order
--   time in the tenant's time zone; from inclusive, until exclusive, so "until 11:00" counts 10:59 and not 11:00) and a
--   description. The defaults keep every existing card as it is.
-- * loyalty_stamp_card_categories: categories (with their subcategories) whose products qualify, or with exclude never
--   qualify; an exclusion wins, as with promotion_targets. A category a card names cannot be deleted.
-- * loyalty_stamp_card_rewards: further products the customer may choose as the reward instead of reward_product_id.
--   Like reward_product_id, such a product cannot be deleted.
-- * loyalty_stamp_redemptions.reward_cost_cents: the variable cost of the reward (food cost + packaging, net, PR 1)
--   when it was redeemed, for the cost report (PR 5). Internal like the product costs: not in the column grant.
-- * loyalty_settings: the planned redemption rate q (default 0.80), the cost budget (% of net sales) and the terms text
--   per tenant, written by save_loyalty_settings_v1.
-- * Only orders the customer places on the website with a customer account count (channel online); counter and phone
--   orders never count, whatever the card says. A reward is redeemed only by such an order (price_cart refuses a reward
--   without a customer account, and the counter prices without one).
-- * At most 10 active cards (was 5).
-- The reward stays the 0 € line of the one price run; receipts and VAT do not change.

-- ---------------------------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------------------------
alter table public.loyalty_stamp_cards
  add column count_unit text not null default 'item'
    constraint loyalty_stamp_cards_count_unit_check check (count_unit in ('item', 'order')),
  add column all_products boolean not null default false,
  add column order_types text[]
    constraint loyalty_stamp_cards_order_types_check
    check (order_types is null or (cardinality(order_types) between 1 and 2 and order_types <@ array['pickup', 'delivery']::text[])),
  add column payment_methods public.payment_method[]
    constraint loyalty_stamp_cards_payment_methods_check
    check (payment_methods is null or (cardinality(payment_methods) between 1 and 3
      and payment_methods <@ array['cash', 'stripe', 'paypal']::public.payment_method[])),
  add column min_order_cents integer
    constraint loyalty_stamp_cards_min_order_cents_check check (min_order_cents between 0 and 100000),
  add column one_order_per_day boolean not null default false,
  add column time_from time,
  add column time_until time,
  add column description text
    constraint loyalty_stamp_cards_description_check check (description is null or length(btrim(description)) between 1 and 200),
  add constraint loyalty_stamp_cards_time_window_check check (time_from is null or time_until is null or time_from < time_until);
comment on column public.loyalty_stamp_cards.count_unit is
  'item: each qualifying piece of a counted order is a stamp; order: each counted order with at least one qualifying piece is one stamp.';
comment on column public.loyalty_stamp_cards.all_products is 'Every product qualifies (except the excluded categories).';
comment on column public.loyalty_stamp_cards.order_types is 'Order types that count (pickup, delivery); null = both.';
comment on column public.loyalty_stamp_cards.payment_methods is 'Payment methods that count (cash, stripe, paypal); null = all.';
comment on column public.loyalty_stamp_cards.min_order_cents is 'Minimum goods value of a counted order (subtotal before discounts); null = none.';
comment on column public.loyalty_stamp_cards.one_order_per_day is
  'At most one counted order per calendar day in the tenant''s time zone (the first by order time).';
comment on column public.loyalty_stamp_cards.time_from is 'Orders count from this local order time (tenant time zone, inclusive); null = from midnight.';
comment on column public.loyalty_stamp_cards.time_until is 'Orders count before this local order time (tenant time zone, exclusive); null = until midnight.';

create table public.loyalty_stamp_card_categories (
  tenant_id uuid not null,
  card_id uuid not null,
  category_id uuid not null,
  exclude boolean not null default false,
  primary key (card_id, category_id),
  foreign key (tenant_id, card_id) references public.loyalty_stamp_cards(tenant_id, id) on delete cascade,
  -- Deleting a category would silently change what a card counts; the card names another category first.
  foreign key (tenant_id, category_id) references public.categories(tenant_id, id)
);
create index loyalty_stamp_card_categories_category_idx on public.loyalty_stamp_card_categories(tenant_id, category_id);
comment on table public.loyalty_stamp_card_categories is
  'Categories (with subcategories) whose products earn stamps on the card; exclude = never (wins over every inclusion).';

create table public.loyalty_stamp_card_rewards (
  tenant_id uuid not null,
  card_id uuid not null,
  product_id uuid not null,
  primary key (card_id, product_id),
  foreign key (tenant_id, card_id) references public.loyalty_stamp_cards(tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references public.products(tenant_id, id)
);
create index loyalty_stamp_card_rewards_product_idx on public.loyalty_stamp_card_rewards(tenant_id, product_id);
comment on table public.loyalty_stamp_card_rewards is
  'Further products the customer may choose as the card''s reward instead of reward_product_id.';

alter table public.loyalty_stamp_redemptions
  add column reward_cost_cents integer constraint loyalty_stamp_redemptions_reward_cost_cents_check check (reward_cost_cents >= 0);
comment on column public.loyalty_stamp_redemptions.reward_cost_cents is
  'Internal: variable cost of the reward when redeemed (food cost + packaging, net cents); null = a cost was missing.';

create table public.loyalty_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  planned_redemption_rate numeric(3,2) not null default 0.80
    constraint loyalty_settings_planned_redemption_rate_check check (planned_redemption_rate between 0.10 and 1.00),
  cost_budget_percent numeric(4,2) not null default 2.00
    constraint loyalty_settings_cost_budget_percent_check check (cost_budget_percent between 0 and 20),
  terms_text text constraint loyalty_settings_terms_text_check check (terms_text is null or length(btrim(terms_text)) between 1 and 5000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
comment on table public.loyalty_settings is
  'Loyalty programme per tenant: planned redemption rate q for the calculation, cost budget (% of net sales) and terms. Written by save_loyalty_settings_v1.';

-- Written by the RPCs only. Members read cards and their categories and rewards; owners and admins read the settings.
alter table public.loyalty_stamp_card_categories enable row level security;
alter table public.loyalty_stamp_card_rewards enable row level security;
alter table public.loyalty_settings enable row level security;
revoke all on public.loyalty_stamp_card_categories, public.loyalty_stamp_card_rewards, public.loyalty_settings
  from public, anon, authenticated, service_role;
grant select on public.loyalty_stamp_card_categories, public.loyalty_stamp_card_rewards, public.loyalty_settings to authenticated;
grant select, insert, update, delete on public.loyalty_stamp_card_categories, public.loyalty_stamp_card_rewards, public.loyalty_settings
  to service_role;
create policy loyalty_stamp_card_categories_member_select on public.loyalty_stamp_card_categories for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy loyalty_stamp_card_rewards_member_select on public.loyalty_stamp_card_rewards for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy loyalty_settings_manager_select on public.loyalty_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- Whoever sees an order sees which of its items are rewards, but not what a reward cost.
revoke select on public.loyalty_stamp_redemptions from authenticated;
grant select (id, tenant_id, card_id, customer_id, order_id, order_item_id, card_name, stamps_used, created_at)
  on public.loyalty_stamp_redemptions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Reward cost
-- ---------------------------------------------------------------------------------------------
-- The variable cost of one reward line (net cents): food cost (the product's own value, else its purchase price; a
-- menu without its own value: the sum of its chosen products') plus packaging (the product's; a menu's on top of its
-- chosen products'). Paid options are charged to the customer and not included. Null when a food cost is missing.
create function public.loyalty_reward_cost_cents(p_tenant_id uuid, p_product_id uuid, p_options jsonb) returns integer
language sql stable set search_path = public, pg_temp as $$
  with item as (
    select p.food_cost_net_cents, p.purchase_price_net_cents, coalesce(p.packaging_cost_net_cents, 0) packaging,
      exists (select 1 from public.product_bundles b where b.tenant_id = p.tenant_id and b.product_id = p.id) is_menu
    from public.products p where p.tenant_id = p_tenant_id and p.id = p_product_id),
  parts as (
    select coalesce(cp.food_cost_net_cents, cp.purchase_price_net_cents) food, coalesce(cp.packaging_cost_net_cents, 0) packaging
    from jsonb_array_elements(case when jsonb_typeof(p_options) = 'array' then p_options else '[]'::jsonb end) o
    left join public.products cp on cp.tenant_id = p_tenant_id and cp.id = (o ->> 'product_id')::uuid
    where o ? 'product_id' and not o ? 'parent_id')
  select case
    when not i.is_menu then coalesce(i.food_cost_net_cents, i.purchase_price_net_cents) + i.packaging
    else coalesce(i.food_cost_net_cents,
        (select case when count(*) > 0 and bool_and(food is not null) then sum(food) end from parts)::integer)
      + i.packaging + (select coalesce(sum(packaging), 0) from parts)::integer end
  from item i
$$;
revoke all on function public.loyalty_reward_cost_cents(uuid, uuid, jsonb) from public, anon, authenticated;

-- Every redemption row gets the cost of its reward line. Only the order RPCs (SECURITY DEFINER) insert redemptions.
create function public.loyalty_redemption_cost() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.reward_cost_cents is null then
    select public.loyalty_reward_cost_cents(i.tenant_id, i.product_id, i.options) into new.reward_cost_cents
    from public.order_items i where i.id = new.order_item_id and i.tenant_id = new.tenant_id;
  end if;
  return new;
end $$;
revoke all on function public.loyalty_redemption_cost() from public, anon, authenticated;
create trigger loyalty_stamp_redemptions_cost before insert on public.loyalty_stamp_redemptions
  for each row execute function public.loyalty_redemption_cost();

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
-- Whether a piece of p_product_id qualifies on the card: every product, a product of the card or a product of an
-- included category (or a subcategory of it), and not of an excluded category.
create function public.loyalty_card_covers(p_card public.loyalty_stamp_cards, p_product_id uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  with path as (select public.product_category_path(p_card.tenant_id, p_product_id) categories)
  select (p_card.all_products
      or exists (select 1 from public.loyalty_stamp_card_products cp where cp.card_id = p_card.id and cp.product_id = p_product_id)
      or exists (select 1 from public.loyalty_stamp_card_categories cc cross join path
        where cc.card_id = p_card.id and not cc.exclude and cc.category_id = any(path.categories)))
    and not exists (select 1 from public.loyalty_stamp_card_categories cc cross join path
      where cc.card_id = p_card.id and cc.exclude and cc.category_id = any(path.categories))
$$;
revoke all on function public.loyalty_card_covers(public.loyalty_stamp_cards, uuid) from public, anon, authenticated;

-- The customer's stamps on the card. Counted orders: placed on the website with this customer account (channel online)
-- since the card exists, completed (pickup picked up, delivery delivered), not refunded, of the card's order types and
-- payment methods, with at least min_order_cents of goods, ordered inside the time window and with at least one
-- qualifying piece that is not a reward line; with one_order_per_day only the first of each local calendar day. Each
-- counted order earns its qualifying pieces (item) or one stamp (order). Minus the stamps of rewards whose order is
-- neither cancelled nor refunded; negative when an earning order was cancelled after its stamps were spent, and the
-- next stamps fill that gap first. Times and days are in the tenant's time zone.
create or replace function public.loyalty_card_stamps(p_card public.loyalty_stamp_cards, p_customer_id uuid) returns integer
language sql stable set search_path = public, pg_temp as $$
  with zone as (select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') tz from public.tenants t where t.id = p_card.tenant_id),
  earning as (
    select o.id, o.created_at at time zone zone.tz local_at,
      (select coalesce(sum(oi.quantity), 0) from public.order_items oi
        where oi.order_id = o.id and oi.tenant_id = o.tenant_id and oi.product_id is not null
          and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id)
          and public.loyalty_card_covers(p_card, oi.product_id)) pieces
    from public.orders o cross join zone
    where o.tenant_id = p_card.tenant_id and o.customer_id = p_customer_id and o.channel = 'online'
      and o.created_at >= p_card.created_at
      and (o.status = 'delivered' or (o.order_type = 'pickup' and o.status = 'picked_up'))
      and o.payment_status <> 'refunded'
      and (p_card.order_types is null or o.order_type = any(p_card.order_types))
      and (p_card.payment_methods is null or o.payment_method = any(p_card.payment_methods))
      and o.subtotal_cents >= coalesce(p_card.min_order_cents, 0)
      and (p_card.time_from is null or (o.created_at at time zone zone.tz)::time >= p_card.time_from)
      and (p_card.time_until is null or (o.created_at at time zone zone.tz)::time < p_card.time_until)),
  counted as (
    select pieces, row_number() over (partition by local_at::date order by local_at, id) day_rank from earning where pieces > 0)
  select (coalesce((select sum(case when p_card.count_unit = 'order' then 1 else pieces end) from counted
      where not p_card.one_order_per_day or day_rank = 1), 0)
    - coalesce((select sum(r.stamps_used)
      from public.loyalty_stamp_redemptions r
      join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
      where r.card_id = p_card.id and r.customer_id = p_customer_id
        and o.status <> 'cancelled' and o.payment_status <> 'refunded'), 0))::integer
$$;
revoke all on function public.loyalty_card_stamps(public.loyalty_stamp_cards, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop: the signed-in customer's cards
-- ---------------------------------------------------------------------------------------------
-- A product as the shop shows it on a card.
create function public.loyalty_card_product(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'available', (p.is_available and not p.is_sold_out),
    'categoryName', c.name, 'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents))
  from public.products p left join public.categories c on c.id = p.category_id and c.tenant_id = p.tenant_id
  where p.tenant_id = p_tenant_id and p.id = p_product_id
$$;
revoke all on function public.loyalty_card_product(uuid, uuid) from public, anon, authenticated;

-- The tenant's active cards with the caller's stamps (202610221202) and the card's rules: countUnit, allProducts,
-- orderTypes, paymentMethods, minOrderCents, oneOrderPerDay, timeFrom / timeUntil ("HH:MM", tenant time zone),
-- description, qualifyingCategories ([{id, name, exclude}]) and rewardProducts (the reward first, then the further
-- choices). rewardAvailable: enough stamps and at least one reward product can be ordered. termsText: the tenant's
-- terms of the programme. Without a session (or before the first order) the stamps are 0 and signedIn tells the shop to
-- invite the customer to an account. A suspended tenant has no cards.
create or replace function public.get_loyalty_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is not null then
    select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  return jsonb_build_object('signedIn', auth.uid() is not null,
    'termsText', (select s.terms_text from public.loyalty_settings s join public.tenants t on t.id = s.tenant_id and t.is_active
      where s.tenant_id = p_tenant_id),
    'cards', coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'description', c.description, 'stampsRequired', c.stamps_required,
        'stamps', s.stamps,
        'rewardAvailable', s.stamps >= c.stamps_required and exists (select 1 from jsonb_array_elements(rw.products) x where (x ->> 'available')::boolean),
        'rewardProduct', rw.products -> 0,
        'rewardProducts', rw.products,
        'countUnit', c.count_unit, 'allProducts', c.all_products, 'orderTypes', to_jsonb(c.order_types),
        'paymentMethods', to_jsonb(c.payment_methods), 'minOrderCents', c.min_order_cents, 'oneOrderPerDay', c.one_order_per_day,
        'timeFrom', to_char(c.time_from, 'HH24:MI'), 'timeUntil', to_char(c.time_until, 'HH24:MI'),
        'qualifyingProducts', (select coalesce(jsonb_agg(public.loyalty_card_product(c.tenant_id, p.id) order by p.sort_order, p.name), '[]'::jsonb)
          from public.loyalty_stamp_card_products cp join public.products p on p.id = cp.product_id and p.tenant_id = cp.tenant_id
          where cp.card_id = c.id),
        'qualifyingCategories', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'exclude', cc.exclude)
            order by cc.exclude, g.sort_order, g.name), '[]'::jsonb)
          from public.loyalty_stamp_card_categories cc join public.categories g on g.id = cc.category_id and g.tenant_id = cc.tenant_id
          where cc.card_id = c.id))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c
    join public.tenants t on t.id = c.tenant_id and t.is_active
    cross join lateral (select jsonb_build_array(public.loyalty_card_product(c.tenant_id, c.reward_product_id))
      || coalesce((select jsonb_agg(public.loyalty_card_product(c.tenant_id, p.id) order by p.sort_order, p.name)
        from public.loyalty_stamp_card_rewards cr join public.products p on p.id = cr.product_id and p.tenant_id = cr.tenant_id
        where cr.card_id = c.id and cr.product_id <> c.reward_product_id), '[]'::jsonb) products) rw
    cross join lateral (select case when v_customer is null then 0
      else greatest(public.loyalty_card_stamps(c, v_customer), 0) end as stamps) s
    where c.tenant_id = p_tenant_id and c.is_active), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_status_v1(uuid) from public;
grant execute on function public.get_loyalty_status_v1(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin: cards and settings (owners and admins; admin UI, API and AI use the same audited RPCs)
-- ---------------------------------------------------------------------------------------------
create or replace function public.loyalty_card_snapshot(p_card_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', c.name, 'description', c.description, 'countUnit', c.count_unit, 'stampsRequired', c.stamps_required,
    'rewardProductId', c.reward_product_id,
    'rewardChoiceProductIds', (select coalesce(jsonb_agg(cr.product_id order by cr.product_id), '[]'::jsonb)
      from public.loyalty_stamp_card_rewards cr where cr.card_id = c.id),
    'allProducts', c.all_products,
    'qualifyingProductIds', (select coalesce(jsonb_agg(cp.product_id order by cp.product_id), '[]'::jsonb)
      from public.loyalty_stamp_card_products cp where cp.card_id = c.id),
    'qualifyingCategories', (select coalesce(jsonb_agg(jsonb_build_object('categoryId', cc.category_id, 'exclude', cc.exclude)
        order by cc.category_id), '[]'::jsonb)
      from public.loyalty_stamp_card_categories cc where cc.card_id = c.id),
    'orderTypes', to_jsonb(c.order_types), 'paymentMethods', to_jsonb(c.payment_methods), 'minOrderCents', c.min_order_cents,
    'oneOrderPerDay', c.one_order_per_day, 'timeFrom', to_char(c.time_from, 'HH24:MI'), 'timeUntil', to_char(c.time_until, 'HH24:MI'),
    'isActive', c.is_active)
  from public.loyalty_stamp_cards c where c.id = p_card_id
$$;
revoke all on function public.loyalty_card_snapshot(uuid) from public, anon, authenticated;

create function public.loyalty_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('plannedRedemptionRate', coalesce(s.planned_redemption_rate, 0.80),
    'costBudgetPercent', coalesce(s.cost_budget_percent, 2.00), 'termsText', s.terms_text)
  from (select 1) x left join public.loyalty_settings s on s.tenant_id = p_tenant_id
$$;
revoke all on function public.loyalty_settings_snapshot(uuid) from public, anon, authenticated;

-- canEdit, the settings and all cards with their redeemed rewards (202610192131).
create or replace function public.get_loyalty_cards_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', public.loyalty_settings_snapshot(p_tenant_id), 'cards', coalesce((
    select jsonb_agg(public.loyalty_card_snapshot(c.id) || jsonb_build_object('id', c.id, 'createdAt', c.created_at,
        'redeemed', (select count(*) from public.loyalty_stamp_redemptions r join public.orders o on o.id = r.order_id
          where r.card_id = c.id and o.status <> 'cancelled' and o.payment_status <> 'refunded'))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c where c.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_cards_v1(uuid) from public, anon;
grant execute on function public.get_loyalty_cards_v1(uuid) to authenticated;

-- p_card: {"id": uuid|null, "name": text, "stampsRequired": 2..100, "rewardProductId": uuid,
-- "qualifyingProductIds": [uuid, ...] (0 to 50), "isActive": boolean} as before, plus the optional keys
-- "description": text (up to 200) | null, "countUnit": "item" | "order", "allProducts": boolean,
-- "qualifyingCategories": [{"categoryId": uuid, "exclude": boolean}, ...] (up to 50, each category once),
-- "rewardChoiceProductIds": [uuid, ...] (up to 20 further reward products), "orderTypes": ["pickup", "delivery"] | null,
-- "paymentMethods": ["cash", "stripe", "paypal"] | null, "minOrderCents": 0..100000 | null, "oneOrderPerDay": boolean,
-- "timeFrom" / "timeUntil": "HH:MM" | null (from before until). A missing optional key keeps the card's value (a new card:
-- item, no filters), so an older client keeps what it does not know. A card needs a qualifying product, an included
-- category or allProducts (then no products and no included categories). Without id a new card is created; with id
-- that card is replaced. Cards are disabled, never deleted, so their rewards stay explainable. At most 10 active cards.
create or replace function public.save_loyalty_card_v1(p_tenant_id uuid, p_card jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_required integer; v_reward uuid; v_products uuid[]; v_active boolean;
  v_old public.loyalty_stamp_cards; v_unit text; v_all boolean; v_order_types text[]; v_methods public.payment_method[];
  v_min integer; v_per_day boolean; v_from time; v_until time; v_description text;
  v_categories jsonb; v_category_ids uuid[]; v_choices uuid[]; v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_card is null or jsonb_typeof(p_card) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_card) k
       where k not in ('id','name','stampsRequired','rewardProductId','qualifyingProductIds','isActive','description','countUnit',
         'allProducts','qualifyingCategories','rewardChoiceProductIds','orderTypes','paymentMethods','minOrderCents','oneOrderPerDay',
         'timeFrom','timeUntil'))
     or jsonb_typeof(p_card -> 'name') is distinct from 'string'
     or jsonb_typeof(p_card -> 'stampsRequired') is distinct from 'number' or (p_card ->> 'stampsRequired') !~ '^\d{1,3}$'
     or jsonb_typeof(p_card -> 'rewardProductId') is distinct from 'string'
     or jsonb_typeof(p_card -> 'qualifyingProductIds') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_card -> 'qualifyingProductIds') x where jsonb_typeof(x) <> 'string')
     or jsonb_typeof(p_card -> 'isActive') is distinct from 'boolean'
     or coalesce(jsonb_typeof(p_card -> 'id'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_card -> 'description'), 'null') not in ('null','string')
     or (p_card ? 'countUnit' and coalesce(p_card ->> 'countUnit', '') not in ('item','order'))
     or (p_card ? 'allProducts' and jsonb_typeof(p_card -> 'allProducts') <> 'boolean')
     or (p_card ? 'oneOrderPerDay' and jsonb_typeof(p_card -> 'oneOrderPerDay') <> 'boolean')
     or coalesce(jsonb_typeof(p_card -> 'minOrderCents'), 'null') not in ('null','number')
     or (jsonb_typeof(p_card -> 'minOrderCents') = 'number' and (p_card ->> 'minOrderCents') !~ '^\d{1,6}$')
     or coalesce(jsonb_typeof(p_card -> 'timeFrom'), 'null') not in ('null','string')
     or coalesce(p_card ->> 'timeFrom', '00:00') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or coalesce(jsonb_typeof(p_card -> 'timeUntil'), 'null') not in ('null','string')
     or coalesce(p_card ->> 'timeUntil', '00:00') !~ '^([01]\d|2[0-3]):[0-5]\d$'
     or coalesce(jsonb_typeof(p_card -> 'orderTypes'), 'null') not in ('null','array')
     or (jsonb_typeof(p_card -> 'orderTypes') = 'array' and (jsonb_array_length(p_card -> 'orderTypes') = 0
       or exists (select 1 from jsonb_array_elements(p_card -> 'orderTypes') x
         where jsonb_typeof(x) <> 'string' or x #>> '{}' not in ('pickup','delivery'))))
     or coalesce(jsonb_typeof(p_card -> 'paymentMethods'), 'null') not in ('null','array')
     or (jsonb_typeof(p_card -> 'paymentMethods') = 'array' and (jsonb_array_length(p_card -> 'paymentMethods') = 0
       or exists (select 1 from jsonb_array_elements(p_card -> 'paymentMethods') x
         where jsonb_typeof(x) <> 'string' or x #>> '{}' not in ('cash','stripe','paypal'))))
     or (p_card ? 'qualifyingCategories' and jsonb_typeof(p_card -> 'qualifyingCategories') <> 'array')
     or (jsonb_typeof(p_card -> 'qualifyingCategories') = 'array' and exists (select 1 from jsonb_array_elements(p_card -> 'qualifyingCategories') x
       where case when jsonb_typeof(x) <> 'object' then true
         else exists (select 1 from jsonb_object_keys(x) k where k not in ('categoryId','exclude'))
           or jsonb_typeof(x -> 'categoryId') is distinct from 'string' or jsonb_typeof(x -> 'exclude') is distinct from 'boolean' end))
     or (p_card ? 'rewardChoiceProductIds' and jsonb_typeof(p_card -> 'rewardChoiceProductIds') <> 'array')
     or (jsonb_typeof(p_card -> 'rewardChoiceProductIds') = 'array'
       and exists (select 1 from jsonb_array_elements(p_card -> 'rewardChoiceProductIds') x where jsonb_typeof(x) <> 'string')) then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  begin
    v_id := (p_card ->> 'id')::uuid;
    v_reward := (p_card ->> 'rewardProductId')::uuid;
    select coalesce(array_agg(distinct x::uuid), '{}') into v_products from jsonb_array_elements_text(p_card -> 'qualifyingProductIds') x;
    if jsonb_typeof(p_card -> 'qualifyingCategories') = 'array' then
      select coalesce(jsonb_agg(jsonb_build_object('categoryId', (x ->> 'categoryId')::uuid, 'exclude', (x ->> 'exclude')::boolean)), '[]'::jsonb)
      into v_categories from jsonb_array_elements(p_card -> 'qualifyingCategories') x;
    end if;
    if jsonb_typeof(p_card -> 'rewardChoiceProductIds') = 'array' then
      select coalesce(array_agg(distinct x::uuid), '{}') into v_choices from jsonb_array_elements_text(p_card -> 'rewardChoiceProductIds') x;
    end if;
  exception when invalid_text_representation then
    raise exception 'invalid stamp card' using errcode = '22023';
  end;
  -- Serializes the card writes of a tenant (active-card limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    select * into v_old from public.loyalty_stamp_cards where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'stamp card not found' using errcode = 'P0002'; end if;
    if v_categories is null then
      select coalesce(jsonb_agg(jsonb_build_object('categoryId', cc.category_id, 'exclude', cc.exclude)), '[]'::jsonb) into v_categories
      from public.loyalty_stamp_card_categories cc where cc.card_id = v_id;
    end if;
    if v_choices is null then
      select coalesce(array_agg(cr.product_id), '{}') into v_choices from public.loyalty_stamp_card_rewards cr where cr.card_id = v_id;
    end if;
  end if;
  v_categories := coalesce(v_categories, '[]'::jsonb);
  select coalesce(array_agg((x ->> 'categoryId')::uuid), '{}') into v_category_ids from jsonb_array_elements(v_categories) x;
  v_choices := array(select x from unnest(coalesce(v_choices, '{}')) x where x <> v_reward);
  v_name := btrim(p_card ->> 'name');
  v_required := (p_card ->> 'stampsRequired')::integer;
  v_active := (p_card ->> 'isActive')::boolean;
  v_description := case when p_card ? 'description' then nullif(btrim(p_card ->> 'description'), '') else v_old.description end;
  v_unit := case when p_card ? 'countUnit' then p_card ->> 'countUnit' else coalesce(v_old.count_unit, 'item') end;
  v_all := case when p_card ? 'allProducts' then (p_card ->> 'allProducts')::boolean else coalesce(v_old.all_products, false) end;
  v_order_types := case when p_card ? 'orderTypes' then (select array_agg(distinct x order by x) from jsonb_array_elements_text(
      case when jsonb_typeof(p_card -> 'orderTypes') = 'array' then p_card -> 'orderTypes' else '[]'::jsonb end) x)
    else v_old.order_types end;
  v_methods := case when p_card ? 'paymentMethods' then (select array_agg(distinct x::public.payment_method order by x::public.payment_method)
      from jsonb_array_elements_text(case when jsonb_typeof(p_card -> 'paymentMethods') = 'array' then p_card -> 'paymentMethods' else '[]'::jsonb end) x)
    else v_old.payment_methods end;
  v_min := case when p_card ? 'minOrderCents' then (p_card ->> 'minOrderCents')::integer else v_old.min_order_cents end;
  v_per_day := case when p_card ? 'oneOrderPerDay' then (p_card ->> 'oneOrderPerDay')::boolean else coalesce(v_old.one_order_per_day, false) end;
  v_from := case when p_card ? 'timeFrom' then (p_card ->> 'timeFrom')::time else v_old.time_from end;
  v_until := case when p_card ? 'timeUntil' then (p_card ->> 'timeUntil')::time else v_old.time_until end;
  if length(v_name) not between 1 and 80 or v_required not between 2 and 100
     or cardinality(v_products) > 50 or jsonb_array_length(v_categories) > 50 or cardinality(v_choices) > 20
     or cardinality(v_category_ids) <> (select count(distinct x) from unnest(v_category_ids) x)
     or (v_all and (cardinality(v_products) > 0 or exists (select 1 from jsonb_array_elements(v_categories) x where not (x ->> 'exclude')::boolean)))
     or (not v_all and cardinality(v_products) = 0 and not exists (select 1 from jsonb_array_elements(v_categories) x where not (x ->> 'exclude')::boolean))
     or length(v_description) > 200 or v_min not between 0 and 100000 or v_from >= v_until then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_reward)
     or (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_products || v_choices))
       <> cardinality(array(select distinct x from unnest(v_products || v_choices) x)) then
    raise exception 'unknown product' using errcode = '22023';
  end if;
  if (select count(*) from public.categories where tenant_id = p_tenant_id and id = any(v_category_ids)) <> cardinality(v_category_ids) then
    raise exception 'unknown category' using errcode = '22023';
  end if;
  if v_id is not null then
    v_before := public.loyalty_card_snapshot(v_id);
    update public.loyalty_stamp_cards set name = v_name, stamps_required = v_required, reward_product_id = v_reward,
      is_active = v_active, description = v_description, count_unit = v_unit, all_products = v_all, order_types = v_order_types,
      payment_methods = v_methods, min_order_cents = v_min, one_order_per_day = v_per_day, time_from = v_from, time_until = v_until,
      updated_at = now() where id = v_id;
    delete from public.loyalty_stamp_card_products where card_id = v_id and product_id <> all(v_products);
    delete from public.loyalty_stamp_card_categories where card_id = v_id and category_id <> all(v_category_ids);
    delete from public.loyalty_stamp_card_rewards where card_id = v_id and product_id <> all(v_choices);
  else
    insert into public.loyalty_stamp_cards(tenant_id, name, stamps_required, reward_product_id, is_active, description, count_unit,
      all_products, order_types, payment_methods, min_order_cents, one_order_per_day, time_from, time_until)
    values (p_tenant_id, v_name, v_required, v_reward, v_active, v_description, v_unit, v_all, v_order_types, v_methods, v_min,
      v_per_day, v_from, v_until)
    returning id into v_id;
  end if;
  insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id)
  select p_tenant_id, v_id, unnest(v_products) on conflict do nothing;
  insert into public.loyalty_stamp_card_categories(tenant_id, card_id, category_id, exclude)
  select p_tenant_id, v_id, (x ->> 'categoryId')::uuid, (x ->> 'exclude')::boolean from jsonb_array_elements(v_categories) x
  on conflict (card_id, category_id) do update set exclude = excluded.exclude;
  insert into public.loyalty_stamp_card_rewards(tenant_id, card_id, product_id)
  select p_tenant_id, v_id, unnest(v_choices) on conflict do nothing;
  if (select count(*) from public.loyalty_stamp_cards where tenant_id = p_tenant_id and is_active) > 10 then
    raise exception 'too many active stamp cards' using errcode = '23514';
  end if;
  v_after := public.loyalty_card_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'loyalty_card.created' else 'loyalty_card.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_loyalty_cards_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_loyalty_card_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_loyalty_card_v1(uuid, jsonb, text) to authenticated;

-- p_settings: {"plannedRedemptionRate": 0.10 to 1.00, "costBudgetPercent": 0 to 20, "termsText": text (up to 5000) | null},
-- at most two decimals, all keys required. Owners and admins of an active tenant; audited as loyalty_settings.updated,
-- no change writes nothing. Refusals: 'invalid loyalty settings' (22023), role 42501. Returns get_loyalty_cards_v1.
create function public.save_loyalty_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_rate numeric; v_budget numeric; v_terms text; v_before jsonb; v_after jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or (select array_agg(k order by k) from jsonb_object_keys(p_settings) k) is distinct from array['costBudgetPercent', 'plannedRedemptionRate', 'termsText']
     or jsonb_typeof(p_settings -> 'plannedRedemptionRate') <> 'number'
     or jsonb_typeof(p_settings -> 'costBudgetPercent') <> 'number'
     or jsonb_typeof(p_settings -> 'termsText') not in ('null', 'string') then
    raise exception 'invalid loyalty settings' using errcode = '22023';
  end if;
  v_rate := (p_settings ->> 'plannedRedemptionRate')::numeric;
  v_budget := (p_settings ->> 'costBudgetPercent')::numeric;
  v_terms := nullif(btrim(p_settings ->> 'termsText'), '');
  if v_rate <> round(v_rate, 2) or v_rate not between 0.10 and 1.00 or v_budget <> round(v_budget, 2) or v_budget not between 0 and 20
     or length(v_terms) > 5000 then
    raise exception 'invalid loyalty settings' using errcode = '22023';
  end if;
  perform 1 from public.loyalty_settings where tenant_id = p_tenant_id for update;
  v_before := public.loyalty_settings_snapshot(p_tenant_id);
  insert into public.loyalty_settings(tenant_id, planned_redemption_rate, cost_budget_percent, terms_text, updated_at, updated_by)
  values (p_tenant_id, v_rate, v_budget, v_terms, now(), auth.uid())
  on conflict (tenant_id) do update set planned_redemption_rate = excluded.planned_redemption_rate,
    cost_budget_percent = excluded.cost_budget_percent, terms_text = excluded.terms_text,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by
  where (loyalty_settings.planned_redemption_rate, loyalty_settings.cost_budget_percent, loyalty_settings.terms_text)
    is distinct from (excluded.planned_redemption_rate, excluded.cost_budget_percent, excluded.terms_text);
  v_after := public.loyalty_settings_snapshot(p_tenant_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'loyalty_settings.updated', p_tenant_id::text, v_before, v_after);
  end if;
  return public.get_loyalty_cards_v1(p_tenant_id);
end $$;
revoke all on function public.save_loyalty_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_loyalty_settings_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Price run (202610241703): a reward line may be the card's reward product or one of its further reward products.
-- Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.price_cart(p_tenant_id uuid, p_customer_id uuid, p_context jsonb, p_items jsonb, p_buyer jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_context jsonb := public.cart_context(p_context); v_order_type text; v_postal_code text;
  v_lines jsonb := '[]'::jsonb; v_line jsonb; v_index integer := -1; v_product record; v_quantity integer;
  v_option_ids uuid[]; v_priced jsonb; v_options_snapshot jsonb; v_unit_total integer; v_subtotal integer := 0;
  v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[] := '{}'; v_menu jsonb; v_components jsonb;
  v_delivery_settings record; v_delivery_zone record; v_delivery jsonb; v_delivery_fee integer := 0;
  v_discount integer := 0; v_delivery_discount integer := 0; v_total integer; v_vat jsonb;
  v_meta jsonb := '[]'::jsonb; v_promotions jsonb; v_discounts jsonb; v_balance integer; v_left integer[]; v_credit jsonb;
begin
  v_order_type := coalesce(v_context ->> 'orderType', 'pickup');
  if v_order_type not in ('pickup', 'delivery') then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'invalid_order_type', 'message', 'Invalid order type',
      'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
  end if;
  if coalesce(jsonb_typeof(p_items), '') <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'cart_empty', 'message', 'Cart is empty',
      'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
  end if;

  -- Steps 1-3: per line the product's price (0 for a loyalty reward), its options, a menu's price (by its price mode) with its slots and
  -- the options of its components.
  for v_line in select value from jsonb_array_elements(p_items) loop
    v_index := v_index + 1;
    v_quantity := greatest(1, least(99, coalesce((v_line ->> 'quantity')::integer, 1)));
    select p.id, p.name, coalesce(p.selling_price_gross_cents, p.price_cents) unit_price, p.tax_rate into v_product
    from public.products p
    where p.id = (v_line ->> 'product_id')::uuid and p.tenant_id = p_tenant_id and p.is_available = true and not p.is_sold_out;
    if not found then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'product_unavailable',
        'message', 'A product is no longer available', 'errcode', 'P0001', 'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_card_id := nullif(v_line ->> 'stamp_card_id', '')::uuid;
    if v_card_id is not null then
      if p_customer_id is null then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'loyalty_account_required',
          'message', 'Loyalty rewards require a customer account', 'hint', 'loyalty_account_required', 'errcode', '22023',
          'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
      end if;
      select c.* into v_card from public.loyalty_stamp_cards c
      where c.id = v_card_id and c.tenant_id = p_tenant_id and c.is_active
        and (c.reward_product_id = v_product.id or exists (select 1 from public.loyalty_stamp_card_rewards cr
          where cr.card_id = c.id and cr.tenant_id = c.tenant_id and cr.product_id = v_product.id));
      -- The order RPC locks the customer row before it calls this, so concurrent redemptions are counted here in turn.
      if not found or coalesce((v_line ->> 'quantity')::integer, 1) <> 1 or v_card_id = any(v_redeemed)
         or public.loyalty_card_stamps(v_card, p_customer_id) < v_card.stamps_required then
        return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'loyalty_reward_unavailable',
          'message', 'Loyalty reward not available', 'hint', 'loyalty_reward_unavailable', 'errcode', '22023',
          'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
      end if;
      v_redeemed := v_redeemed || v_card_id;
      v_product.unit_price := 0;
    end if;
    select coalesce(array_agg(value::uuid), array[]::uuid[]) into v_option_ids
    from jsonb_array_elements_text(coalesce(v_line -> 'option_ids', '[]'::jsonb));
    v_menu := public.product_menu_config(p_tenant_id, v_product.id);
    v_components := v_line -> 'component_options';
    if v_menu is null then
      if coalesce(jsonb_typeof(v_components), 'null') <> 'null' and v_components <> '[]'::jsonb then
        v_priced := jsonb_build_object('ok', false, 'error', 'component_mismatch');
      else
        v_priced := public.option_selection(public.product_option_config(p_tenant_id, v_product.id), to_jsonb(v_option_ids));
      end if;
    else
      -- The ids of each component's options in their canonical form, like option_ids.
      if jsonb_typeof(v_components) = 'array' then
        begin
          select coalesce(jsonb_agg(case when jsonb_typeof(c) = 'array' then (select coalesce(jsonb_agg(to_jsonb((e #>> '{}')::uuid) order by m), '[]'::jsonb)
              from jsonb_array_elements(c) with ordinality y(e, m)) else c end order by n), '[]'::jsonb)
          into v_components from jsonb_array_elements(v_components) with ordinality x(c, n);
        exception when invalid_text_representation then
          v_priced := jsonb_build_object('ok', false, 'error', 'unknown_option');
        end;
      end if;
      if v_priced is null then
        -- A loyalty reward waives the menu price in every mode: fixed at 0, so it costs only its options.
        v_menu := case when v_card_id is not null then v_menu || '{"pricingMode": "fixed_plus_surcharges", "priceCents": 0}'::jsonb
          else jsonb_set(v_menu, '{priceCents}', to_jsonb(v_product.unit_price)) end;
        v_priced := public.menu_selection(v_menu, jsonb_build_object('optionIds', to_jsonb(v_option_ids), 'componentOptions', v_components));
        if (v_priced ->> 'ok')::boolean then v_product.unit_price := (v_priced ->> 'menuPriceCents')::integer; end if;
      end if;
    end if;
    if not (v_priced ->> 'ok')::boolean then
      return jsonb_build_object('ok', false, 'error', case v_priced ->> 'error'
          when 'unknown_option' then jsonb_build_object('code', 'option_unknown', 'message', 'Invalid product option', 'hint', 'option_unknown')
          when 'component_mismatch' then jsonb_build_object('code', 'option_component_mismatch', 'message', 'Invalid product option', 'hint', 'option_component_mismatch')
          else jsonb_build_object('code', 'option_' || (v_priced ->> 'error'), 'message', 'Product option requirements are not satisfied',
            'hint', 'option_' || (v_priced ->> 'error')) end
        || jsonb_build_object('errcode', 'P0001', 'lineIndex', v_index), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x -> 'id', 'name', x -> 'name', 'group_id', x -> 'groupId', 'price_delta_cents', x -> 'chargeCents',
        'tax_rate', x -> 'taxRate') || jsonb_strip_nulls(jsonb_build_object('product_id', x -> 'productId', 'included_cents', x -> 'includedCents',
        'parent_id', x -> 'parentId')) order by n), '[]'::jsonb)
    into v_options_snapshot from jsonb_array_elements(v_priced -> 'options') with ordinality o(x, n);
    v_unit_total := v_product.unit_price + (v_priced ->> 'chargeCents')::integer;
    v_subtotal := v_subtotal + (v_unit_total * v_quantity);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('productId', v_product.id, 'productName', v_product.name,
      'quantity', v_quantity, 'unitPriceCents', v_unit_total, 'lineTotalCents', v_unit_total * v_quantity, 'discountCents', 0, 'taxRate', v_product.tax_rate,
      'options', v_options_snapshot, 'preparationNote', nullif(trim(coalesce(v_line ->> 'preparation_note', '')), ''),
      'stampCard', case when v_card_id is null then null
        else jsonb_build_object('id', v_card.id, 'name', v_card.name, 'stampsRequired', v_card.stamps_required) end));
    v_meta := v_meta || jsonb_build_array(jsonb_build_object('productId', v_product.id, 'lineTotalCents', v_unit_total * v_quantity,
      'quantity', v_quantity, 'isMenu', v_menu is not null, 'isReward', v_card_id is not null));
    v_priced := null;
  end loop;

  -- Step 7 (found first, applied in its place): delivery fee of the zone of the postal code; the zone's minimum order
  -- counts the goods (subtotal, before discounts).
  if v_order_type = 'delivery' then
    select * into v_delivery_settings from public.tenant_delivery_settings where tenant_id = p_tenant_id;
    if not found or not v_delivery_settings.is_enabled then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_unavailable',
        'message', 'Delivery is currently unavailable', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    -- The order RPC refuses an order without a postal code before pricing; a quote may come before the address.
    if v_context ->> 'postalCode' is null then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_address_required',
        'message', 'Delivery address is required', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_postal_code := public.normalize_postal_code(v_context ->> 'postalCode');
    select z.* into v_delivery_zone from public.tenant_delivery_zones z
    join public.tenant_delivery_zone_postal_codes zp on zp.zone_id = z.id and zp.tenant_id = z.tenant_id
    where z.tenant_id = p_tenant_id and z.is_active = true and public.normalize_postal_code(zp.postal_code) = v_postal_code limit 1;
    if not found then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_outside_area',
        'message', 'Delivery address is outside the delivery area', 'errcode', 'P0001'), 'lines', v_lines, 'subtotalCents', v_subtotal);
    end if;
    v_delivery := jsonb_build_object('zoneId', v_delivery_zone.id, 'zoneName', v_delivery_zone.name,
      'feeCents', v_delivery_zone.delivery_fee_cents, 'minimumOrderCents', v_delivery_zone.minimum_order_cents);
    if v_subtotal < v_delivery_zone.minimum_order_cents then
      return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'delivery_minimum_not_reached',
        'message', 'Minimum order value for delivery is not reached', 'errcode', 'P0001',
        'missingCents', v_delivery_zone.minimum_order_cents - v_subtotal), 'lines', v_lines, 'subtotalCents', v_subtotal,
        'delivery', v_delivery);
    end if;
    v_delivery_fee := v_delivery_zone.delivery_fee_cents;
  end if;

  -- Steps 4, 5 and 8: automatic promotions, the coupon (at most one code) and the delivery discount, with the
  -- combination rules and the customer's reward choices (cart_promotions). Step 6 (referral / partner benefit): Phase C.
  v_promotions := public.cart_promotions(p_tenant_id, p_customer_id, p_buyer, v_order_type, v_context ->> 'couponCode', v_meta, v_subtotal, v_delivery_fee,
    v_context -> 'rewardChoices');
  select coalesce(jsonb_agg(l || jsonb_build_object('discountCents', coalesce((v_promotions -> 'lineDiscounts' ->> (n - 1)::integer)::integer, 0)) order by n), '[]'::jsonb)
  into v_lines from jsonb_array_elements(v_lines) with ordinality x(l, n);
  v_discount := (v_promotions ->> 'discountCents')::integer;
  v_delivery_discount := (v_promotions ->> 'deliveryDiscountCents')::integer;
  v_discounts := (select coalesce(jsonb_agg(d - 'codeId'), '[]'::jsonb) from jsonb_array_elements(v_promotions -> 'discounts') d);

  -- Step 9: the credit of the customer account pays what is left of the lines and the delivery fee (cart_credit).
  if p_customer_id is not null then
    v_balance := greatest(public.customer_credit_balance(p_tenant_id, p_customer_id), 0);
    select coalesce(array_agg((l ->> 'lineTotalCents')::integer - (l ->> 'discountCents')::integer order by n), '{}') into v_left
    from jsonb_array_elements(v_lines) with ordinality x(l, n);
    v_credit := public.cart_credit(v_balance, v_left, v_delivery_fee - v_delivery_discount);
    if (v_credit ->> 'creditCents')::integer > 0 then
      select coalesce(jsonb_agg(l || jsonb_build_object('discountCents', (l ->> 'discountCents')::integer + (v_credit -> 'lineCredits' ->> (n - 1)::integer)::integer) order by n), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality x(l, n);
      v_discount := v_discount + (v_credit ->> 'creditCents')::integer - (v_credit ->> 'deliveryCreditCents')::integer;
      v_delivery_discount := v_delivery_discount + (v_credit ->> 'deliveryCreditCents')::integer;
      v_discounts := v_discounts || jsonb_build_array(jsonb_build_object('promotionId', null, 'source', 'credit', 'label', 'Guthaben', 'code', null,
        'type', 'credit', 'discountCents', (v_credit ->> 'creditCents')::integer - (v_credit ->> 'deliveryCreditCents')::integer,
        'deliveryDiscountCents', (v_credit ->> 'deliveryCreditCents')::integer, 'lines', v_credit -> 'lines'));
    end if;
  end if;

  -- Step 10: the total.
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee - v_delivery_discount);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', v_discounts,
    'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', v_promotions -> 'notApplied',
    'coupon', v_promotions -> 'coupon', 'rewards', v_promotions -> 'rewards',
    'credit', case when p_customer_id is not null then jsonb_build_object('balanceCents', v_balance, 'appliedCents', coalesce((v_credit ->> 'creditCents')::integer, 0)) end);
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;
