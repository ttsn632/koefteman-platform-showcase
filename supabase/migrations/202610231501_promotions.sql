-- Promotions and coupons (docs/AKTIONEN_COUPONS.md, plan B2): the discount steps of the one price run price_cart
-- (202610231002). No second price calculation: the quote and the order RPC both get their discounts from price_cart.
-- * promotions: one table for every discount rule. trigger tells an automatic promotion (no code) from a coupon (needs
--   a code from coupon_codes). Types: percent_off, amount_off, free_delivery. Rules: minimum order (goods before
--   discount), start/end, order types, new customers only (optionally within N days of the customer row), menu lines
--   (bundle_rule), combinable, total and per-customer usage limit, active.
-- * promotion_targets: product and category filters (a category includes its subcategories; a menu is a product);
--   exclude rows take products or categories out again.
-- * coupon_codes: codes of a coupon promotion, stored normalised (upper case, no spaces), unique per tenant, with an
--   optional limit of uses per code (e.g. a series of single-use codes).
-- * promotion_redemptions: what an order got, written by the order RPC only: promotion, code, label and type at order
--   time, goods and delivery discount, and which order items carry how much. A use counts while its order is neither
--   cancelled nor refunded and its payment has not failed, so a cancelled order or a declined card gives the use back;
--   a pending online payment still counts.
-- * order_items.discount_cents: the line's share of the discounts. The line keeps its gross price (line_total_cents);
--   orders.discount_cents is the sum of all discounts of the order (goods and delivery), so total_cents stays
--   subtotal_cents + delivery_fee_cents - discount_cents.
-- * VAT: a line's discount is split over the line's VAT rates (largest remainder, as menu shares), a delivery
--   discount reduces the delivery fee; cart_vat_breakdown and order_vat_breakdown add up to the total again.
-- * Combination rules (all in cart_promotions, nowhere else): at most one code per order; menu lines only for
--   bundle_rule include/only; reward lines (loyalty, 0 EUR) never; among the eligible promotions the best of "one
--   non-combinable promotion alone" and "all combinable promotions together" wins (ties: the one with the code); a
--   coupon is combined with automatic promotions only if all of them are combinable; no line below 0, no delivery
--   discount above the fee, the total never below 0; online payment of 0 EUR stays refused (order RPC).
-- * Limits are counted from redemptions; the order RPC locks the rows of the limited promotions (and of a code with a
--   limit) before it prices, so two concurrent orders cannot both take the last use.
-- * Writes: tables are written by the service role only until the admin RPCs (B3). Members (owner, admin, staff) read
--   promotions, targets and codes; whoever may read an order reads its redemptions.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  public_label text not null check (length(btrim(public_label)) between 1 and 80),
  trigger text not null check (trigger in ('automatic', 'coupon')),
  type text not null check (type in ('percent_off', 'amount_off', 'free_delivery')),
  percent numeric(5,2),
  amount_cents integer,
  min_order_cents integer not null default 0 check (min_order_cents between 0 and 10000000),
  starts_at timestamptz,
  ends_at timestamptz,
  order_types text[] not null default '{pickup,delivery}',
  audience text not null default 'all' check (audience in ('all', 'new_customers')),
  new_customer_days integer check (new_customer_days between 1 and 3650),
  bundle_rule text not null default 'exclude' check (bundle_rule in ('exclude', 'include', 'only')),
  is_combinable boolean not null default false,
  usage_limit_total integer check (usage_limit_total between 1 and 10000000),
  usage_limit_per_customer integer check (usage_limit_per_customer between 1 and 10000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, id, trigger),
  constraint promotions_value_check check (
    (type = 'percent_off' and percent > 0 and percent <= 100 and amount_cents is null)
    or (type = 'amount_off' and amount_cents between 1 and 10000000 and percent is null)
    or (type = 'free_delivery' and percent is null and amount_cents is null)),
  constraint promotions_window_check check (starts_at is null or ends_at is null or starts_at < ends_at),
  constraint promotions_order_types_check check (cardinality(order_types) > 0 and order_types <@ array['pickup', 'delivery']),
  constraint promotions_new_customer_audience_check check (new_customer_days is null or audience = 'new_customers')
);
create index promotions_tenant_active_idx on public.promotions(tenant_id, trigger) where is_active;
comment on table public.promotions is
  'Discount rules: automatic promotions (no code) and coupons (codes in coupon_codes). Applied by price_cart only.';
comment on column public.promotions.trigger is 'automatic: applies without a code; coupon: applies with one of its coupon_codes.';
comment on column public.promotions.public_label is 'Shown to the customer and stored on the order (promotion_redemptions.label).';
comment on column public.promotions.min_order_cents is 'Minimum goods value (subtotal before discounts).';
comment on column public.promotions.audience is 'new_customers: only a customer account without an earlier order (not cancelled, not refunded, payment not failed).';
comment on column public.promotions.new_customer_days is 'new_customers only: the customer row must be at most this many days old.';
comment on column public.promotions.bundle_rule is 'Menu lines: exclude (default), include (like any line), only (menu lines only).';
comment on column public.promotions.usage_limit_total is 'Uses of all customers together (orders neither cancelled nor refunded, payment not failed).';
comment on column public.promotions.usage_limit_per_customer is 'Uses per customer: same account, e-mail or phone number.';

create table public.promotion_targets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  promotion_id uuid not null,
  product_id uuid,
  category_id uuid,
  exclude boolean not null default false,
  constraint promotion_targets_one_check check (num_nonnulls(product_id, category_id) = 1),
  unique nulls not distinct (promotion_id, product_id, category_id),
  foreign key (tenant_id, promotion_id) references public.promotions(tenant_id, id) on delete cascade,
  -- A filtered product or category cannot be deleted while a promotion names it; otherwise a promotion "only on X"
  -- would silently become a promotion on everything.
  foreign key (tenant_id, product_id) references public.products(tenant_id, id),
  foreign key (tenant_id, category_id) references public.categories(tenant_id, id)
);
create index promotion_targets_promotion_idx on public.promotion_targets(tenant_id, promotion_id);
create index promotion_targets_product_idx on public.promotion_targets(tenant_id, product_id) where product_id is not null;
create index promotion_targets_category_idx on public.promotion_targets(tenant_id, category_id) where category_id is not null;
comment on table public.promotion_targets is
  'Product and category filters of a promotion. Without include rows every line qualifies; exclude rows remove products or categories (with subcategories).';

create table public.coupon_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  promotion_id uuid not null,
  -- Always 'coupon': with the foreign key below a code can only belong to a coupon promotion.
  promotion_trigger text not null default 'coupon' check (promotion_trigger = 'coupon'),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'),
  max_uses integer check (max_uses between 1 and 10000000),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code),
  foreign key (tenant_id, promotion_id, promotion_trigger) references public.promotions(tenant_id, id, trigger) on delete cascade
);
create index coupon_codes_promotion_idx on public.coupon_codes(tenant_id, promotion_id);
comment on table public.coupon_codes is
  'Codes of a coupon promotion, normalised (upper case, no spaces), unique per tenant; max_uses limits one code.';

create table public.promotion_redemptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  promotion_id uuid not null,
  coupon_code_id uuid,
  order_id uuid not null,
  customer_id uuid,
  source text not null check (source in ('automatic', 'coupon')),
  label text not null,
  code text,
  promotion_type text not null,
  discount_cents integer not null default 0 check (discount_cents >= 0),
  delivery_discount_cents integer not null default 0 check (delivery_discount_cents >= 0),
  -- [{"orderItemId", "discountCents"}]: the order items this promotion reduced and by how much.
  allocations jsonb not null default '[]'::jsonb check (jsonb_typeof(allocations) = 'array'),
  created_at timestamptz not null default now(),
  unique (order_id, promotion_id),
  constraint promotion_redemptions_code_check check ((source = 'coupon') = (coupon_code_id is not null) and (coupon_code_id is null) = (code is null)),
  foreign key (tenant_id, promotion_id) references public.promotions(tenant_id, id),
  foreign key (tenant_id, coupon_code_id) references public.coupon_codes(tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade,
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id)
);
create index promotion_redemptions_promotion_idx on public.promotion_redemptions(tenant_id, promotion_id);
create index promotion_redemptions_code_idx on public.promotion_redemptions(tenant_id, coupon_code_id) where coupon_code_id is not null;
create index promotion_redemptions_customer_idx on public.promotion_redemptions(tenant_id, customer_id) where customer_id is not null;
create index promotion_redemptions_order_idx on public.promotion_redemptions(tenant_id, order_id);
comment on table public.promotion_redemptions is
  'Discounts an order got (promotion, code, label and type at order time, amounts, order items). A use while the order is neither cancelled nor refunded and its payment has not failed.';

alter table public.promotions enable row level security;
alter table public.promotion_targets enable row level security;
alter table public.coupon_codes enable row level security;
alter table public.promotion_redemptions enable row level security;
revoke all on public.promotions, public.promotion_targets, public.coupon_codes, public.promotion_redemptions from public, anon, authenticated;
grant select on public.promotions, public.promotion_targets, public.coupon_codes, public.promotion_redemptions to authenticated;
grant select, insert, update, delete on public.promotions, public.promotion_targets, public.coupon_codes, public.promotion_redemptions to service_role;
create policy promotions_member_select on public.promotions for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff}'));
create policy promotion_targets_member_select on public.promotion_targets for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff}'));
create policy coupon_codes_member_select on public.coupon_codes for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff}'));
create policy promotion_redemptions_order_select on public.promotion_redemptions for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id and o.tenant_id = promotion_redemptions.tenant_id));

-- ---------------------------------------------------------------------------------------------
-- Discount per order line
-- ---------------------------------------------------------------------------------------------
alter table public.order_items add column discount_cents integer not null default 0;
alter table public.order_items add constraint order_items_discount_check
  check (discount_cents >= 0 and (discount_cents = 0 or discount_cents <= line_total_cents));
comment on column public.order_items.discount_cents is
  'The line''s share of the order''s discounts (promotion_redemptions); line_total_cents stays the price before them.';

-- Fixed with the line like its amounts: a member's own line (owners and admins may insert lines) has no discount, and
-- nobody changes it afterwards through the API.
create function public.guard_order_item_discount() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  if tg_op = 'INSERT' then
    new.discount_cents := 0;
  elsif new.discount_cents is distinct from old.discount_cents then
    raise exception 'the discount of an order line cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_item_discount() from public, anon, authenticated;
create trigger order_items_discount_guard before insert or update on public.order_items
  for each row execute function public.guard_order_item_discount();

-- ---------------------------------------------------------------------------------------------
-- Normalisation
-- ---------------------------------------------------------------------------------------------
-- A coupon code as stored: upper case without white space; null for an empty one.
create function public.normalize_coupon_code(p_code text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')), '')
$$;
revoke all on function public.normalize_coupon_code(text) from public, anon, authenticated;

-- Contact data compared across orders (new customers, uses per customer): the e-mail in lower case, the phone number
-- as digits with country code (+49 / 0049 / 0 at the start become 49). null for values too short to identify anyone.
create function public.normalize_contact_email(p_email text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when position('@' in e) > 1 then e end from (select lower(btrim(coalesce(p_email, ''))) e) x
$$;
revoke all on function public.normalize_contact_email(text) from public, anon, authenticated;
create function public.normalize_contact_phone(p_phone text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when length(n) >= 7 then n end from (
    select case when btrim(coalesce(p_phone, '')) like '+%' then d when d like '00%' then substr(d, 3)
      when d like '0%' then '49' || substr(d, 2) else d end n
    from (select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') d) x) y
$$;
revoke all on function public.normalize_contact_phone(text) from public, anon, authenticated;

-- An order's contact data in that form, kept by a trigger on every write (whoever writes, the keys follow the e-mail
-- and phone number) and indexed for the checks above. Columns rather than expression indexes: an expression index
-- would run the functions with the rights of every role that writes an order row.
alter table public.orders add column contact_email_key text, add column contact_phone_key text;
comment on column public.orders.contact_email_key is 'normalize_contact_email(customer_email), kept by orders_contact_keys.';
comment on column public.orders.contact_phone_key is 'normalize_contact_phone(customer_phone), kept by orders_contact_keys.';
create function public.set_order_contact_keys() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.contact_email_key := public.normalize_contact_email(new.customer_email);
  new.contact_phone_key := public.normalize_contact_phone(new.customer_phone);
  return new;
end $$;
revoke all on function public.set_order_contact_keys() from public, anon, authenticated;
-- Existing orders, without touching their updated_at.
alter table public.orders disable trigger trg_orders_updated_at;
update public.orders set contact_email_key = public.normalize_contact_email(customer_email),
  contact_phone_key = public.normalize_contact_phone(customer_phone);
alter table public.orders enable trigger trg_orders_updated_at;
create trigger orders_contact_keys before insert or update on public.orders
  for each row execute function public.set_order_contact_keys();
create index orders_tenant_contact_email_idx on public.orders(tenant_id, contact_email_key) where contact_email_key is not null;
create index orders_tenant_contact_phone_idx on public.orders(tenant_id, contact_phone_key) where contact_phone_key is not null;

-- ---------------------------------------------------------------------------------------------
-- Coupon guessing: failed codes per client network (rate_limit_hit), without counting a code that exists. The quote
-- and the order RPC refuse every coupon of a network that tried too many unknown codes.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt'));
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'coupon_attempt', 'ip', 20, 600),
  (null, 'coupon_attempt', 'ip', 100, 86400);

-- The seconds a caller still has to wait under the rules of (tenant, action, subject), without counting a hit: > 0
-- once a window already holds max_hits hits. Same buckets as rate_limit_hit; a refusal is recorded in
-- rate_limit_denials like one of rate_limit_hit, so the monitoring sees blocked coupon attempts.
create function public.rate_limit_wait(p_tenant_id uuid, p_action text, p_subject text, p_value text) returns integer
language plpgsql volatile set search_path = public, pg_temp as $$
declare r public.rate_limit_rules%rowtype; v_key bytea; v_start timestamptz; v_hits integer; v_wait integer := 0; begin
  if p_value is null or p_value = '' then return 0; end if;
  select hmac_key into v_key from public.rate_limit_secret;
  for r in select * from public.rate_limit_effective_rules(p_tenant_id, p_action, p_subject) loop
    v_start := to_timestamp(floor(extract(epoch from now()) / r.window_seconds) * r.window_seconds);
    select hits into v_hits from public.rate_limit_counters
    where bucket = extensions.hmac(convert_to(concat_ws('|', p_action, coalesce(p_tenant_id::text, '-'), p_subject,
        r.window_seconds::text, p_value), 'UTF8'), v_key, 'sha256') and window_start = v_start;
    if coalesce(v_hits, 0) >= r.max_hits then
      v_wait := greatest(v_wait, ceil(extract(epoch from (v_start + make_interval(secs => r.window_seconds) - now())))::integer, 1);
    end if;
  end loop;
  if v_wait > 0 then
    insert into public.rate_limit_denials(tenant_id, action, subject, hour, denied)
    values (p_tenant_id, p_action, p_subject, date_trunc('hour', now()), 1)
    on conflict (tenant_id, action, subject, hour) do update set denied = public.rate_limit_denials.denied + 1;
  end if;
  return v_wait;
end $$;
revoke all on function public.rate_limit_wait(uuid, text, text, text) from public, anon, authenticated;

-- Whether p_code (normalised) is an active code of an active coupon of the tenant: the codes a guess can find.
create function public.coupon_code_exists(p_tenant_id uuid, p_code text) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from public.coupon_codes c join public.promotions p on p.tenant_id = c.tenant_id and p.id = c.promotion_id
    where c.tenant_id = p_tenant_id and c.code = public.normalize_coupon_code(p_code) and c.is_active and p.is_active)
$$;
revoke all on function public.coupon_code_exists(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The context now knows couponCode: one code (string, at most 64 characters) or null, and expectedTotalCents: the
-- total the shop showed (whole cents, at least 0) or null; the order RPC refuses an order that would cost more
-- (price_changed), the quote ignores it. Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_context(p_context jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_key text;
begin
  if p_context is null or jsonb_typeof(p_context) = 'null' then return '{}'::jsonb; end if;
  if jsonb_typeof(p_context) <> 'object' then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  select k into v_key from jsonb_object_keys(p_context) k where k not in ('orderType', 'postalCode', 'couponCode', 'expectedTotalCents') order by k limit 1;
  if v_key is not null then
    raise exception 'Unknown cart context: %', v_key using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  if jsonb_typeof(p_context -> 'orderType') not in ('string', 'null')
     or jsonb_typeof(p_context -> 'postalCode') not in ('string', 'null')
     or jsonb_typeof(p_context -> 'couponCode') not in ('string', 'null')
     or length(p_context ->> 'couponCode') > 64
     or (case when jsonb_typeof(p_context -> 'expectedTotalCents') = 'number'
          then (p_context ->> 'expectedTotalCents')::numeric < 0 or (p_context ->> 'expectedTotalCents')::numeric % 1 <> 0
          else jsonb_typeof(p_context -> 'expectedTotalCents') <> 'null' end) then
    raise exception 'Invalid cart context' using errcode = '22023', hint = 'cart_context_invalid';
  end if;
  return p_context;
end $$;

-- ---------------------------------------------------------------------------------------------
-- VAT of priced lines with their discounts. p_lines: [{"taxRate", "quantity", "lineTotalCents", "discountCents"
-- (optional, 0), "options"}]; p_delivery_fee_cents: the fee the customer pays (after a delivery discount).
-- Per line the parts are summed per rate (product part at the line's rate, each surcharge and menu share at the
-- option's rate, as before); the line's discount is split over those rates in proportion to their amounts, whole cents
-- by largest remainder (ties: the higher rate), and taken off. Without discounts the result is the one of
-- 202610231002. null when a line has no rate.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_vat_breakdown(p_lines jsonb, p_delivery_fee_cents integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_line jsonb; v_parts jsonb := '[]'::jsonb; v_line_parts jsonb; v_discount integer; v_shares jsonb;
begin
  for v_line in select value from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) loop
    if v_line ->> 'taxRate' is null then return null; end if;
    with l as (
      select (v_line ->> 'taxRate')::numeric rate, (v_line ->> 'quantity')::integer quantity, (v_line ->> 'lineTotalCents')::integer line_total,
        case when jsonb_typeof(v_line -> 'options') = 'array' then v_line -> 'options' else '[]'::jsonb end options),
    parts as (
      select l.rate, l.line_total - l.quantity * coalesce((select sum(coalesce((x ->> 'price_delta_cents')::integer, 0)
          + coalesce((x ->> 'included_cents')::integer, 0)) from jsonb_array_elements(l.options) x), 0) gross
      from l
      union all
      select coalesce((x ->> 'tax_rate')::numeric, l.rate), l.quantity * (coalesce((x ->> 'price_delta_cents')::integer, 0)
        + coalesce((x ->> 'included_cents')::integer, 0))
      from l cross join lateral jsonb_array_elements(l.options) x),
    by_rate as (select rate, sum(gross)::bigint gross from parts group by rate)
    select jsonb_agg(jsonb_build_object('rate', rate, 'grossCents', gross) order by rate desc) into v_line_parts from by_rate;
    v_discount := coalesce((v_line ->> 'discountCents')::integer, 0);
    if v_discount > 0 then
      v_shares := public.bundle_shares(v_discount, (select jsonb_agg(jsonb_build_object('weightCents', e -> 'grossCents', 'rate', e -> 'rate') order by n)
        from jsonb_array_elements(v_line_parts) with ordinality x(e, n)));
      select jsonb_agg(jsonb_build_object('rate', e -> 'rate', 'grossCents', (e ->> 'grossCents')::bigint - (v_shares ->> (n - 1)::integer)::bigint) order by n)
      into v_line_parts from jsonb_array_elements(v_line_parts) with ordinality x(e, n);
    end if;
    v_parts := v_parts || v_line_parts;
  end loop;
  return public.vat_breakdown(v_parts, p_delivery_fee_cents);
end $$;

-- VAT of a placed order: its lines with their discounts, and the delivery fee less the delivery discount (the part of
-- orders.discount_cents that is not on a line). null when a line has no recorded rate or the result does not add up to
-- exactly the order total.
create or replace function public.order_vat_breakdown(p_order_id uuid) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_lines jsonb; v_line_discount integer; v_result jsonb;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('taxRate', i.tax_rate, 'quantity', i.quantity, 'lineTotalCents', i.line_total_cents,
      'discountCents', i.discount_cents, 'options', i.options)), '[]'::jsonb), coalesce(sum(i.discount_cents), 0)
  into v_lines, v_line_discount
  from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id;
  v_result := public.cart_vat_breakdown(v_lines, o.delivery_fee_cents - (o.discount_cents - v_line_discount));
  if v_result is null or (v_result ->> 'grossCents')::bigint <> o.total_cents then return null; end if;
  return v_result;
end $$;

-- The discounts an order got, as stored with it (promotion_redemptions): [{"label", "code", "discountCents" (goods and
-- delivery)}], automatic promotions before the coupon as in the price run. What the e-mail and the customer's order
-- list show above the total.
create function public.order_discounts(p_order_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('label', r.label, 'code', r.code, 'discountCents', r.discount_cents + r.delivery_discount_cents)
    order by r.source = 'coupon', r.label, r.id), '[]'::jsonb)
  from public.promotion_redemptions r where r.order_id = p_order_id
$$;
revoke all on function public.order_discounts(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Which promotion applies to which line
-- ---------------------------------------------------------------------------------------------
-- The product's category and all its parent categories (at most 20 levels; a cycle stops there).
create function public.product_category_path(p_tenant_id uuid, p_product_id uuid) returns uuid[]
language sql stable set search_path = public, pg_temp as $$
  with recursive path(id, depth) as (
    select p.category_id, 1 from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id and p.category_id is not null
    union all
    select c.parent_id, path.depth + 1 from path join public.categories c on c.id = path.id and c.tenant_id = p_tenant_id
    where c.parent_id is not null and path.depth < 20)
  select coalesce(array_agg(id), '{}') from path
$$;
revoke all on function public.product_category_path(uuid, uuid) from public, anon, authenticated;

-- Whether a line of p_product_id (a menu or not) counts for the promotion: menu lines by bundle_rule, then the
-- include filters (none: every product), then the exclude filters.
create function public.promotion_covers(p_promotion public.promotions, p_product_id uuid, p_is_menu boolean) returns boolean
language sql stable set search_path = public, pg_temp as $$
  with path as (select public.product_category_path(p_promotion.tenant_id, p_product_id) categories),
  targets as (
    select t.exclude, (t.product_id = p_product_id or t.category_id = any(path.categories)) hit
    from public.promotion_targets t cross join path
    where t.tenant_id = p_promotion.tenant_id and t.promotion_id = p_promotion.id)
  select case p_promotion.bundle_rule when 'exclude' then not p_is_menu when 'only' then p_is_menu else true end
    and (not exists (select 1 from targets where not exclude) or exists (select 1 from targets where not exclude and hit))
    and not exists (select 1 from targets where exclude and hit)
$$;
revoke all on function public.promotion_covers(public.promotions, uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Steps 4, 5 and 8 of price_cart: automatic promotions, the coupon and the delivery discount. Read-only; called by
-- price_cart only.
-- p_buyer: {"email", "phone", "orderId"} of the order being placed (the order RPC), or null (the quote: the customer
--   row's contact data, if any). p_lines: price_cart's lines with "isMenu" and "isReward". p_subtotal_cents: the goods
--   before discounts. p_delivery_fee_cents: the zone's fee (0 for pickup).
-- Answer: {"discounts": [{"promotionId", "source" (automatic | coupon), "label", "code", "type", "discountCents",
--   "deliveryDiscountCents", "lines": [{"index", "discountCents"}]}] in pipeline order, "lineDiscounts": [cents per
--   line], "discountCents", "deliveryDiscountCents", "coupon": null without a code, else {"code", "applied",
--   "reason", "missingCents", "label"}, "notApplied": [{"promotionId", "source", "label", "code", "reason",
--   "missingCents"}]}.
-- Reasons, checked in this order: unknown (no such active code of an active coupon), not_started, expired, order_type,
--   needs_account, not_new_customer, usage_limit (total or the code's), usage_limit_customer, no_eligible_items,
--   min_order (with missingCents), no_delivery_fee, not_combinable (another choice gives more), no_discount (nothing
--   left to take off).
-- Earlier orders and uses (new customers, per customer) are found by account and contact data. The order takes the
--   e-mail and phone it is placed with; the quote (p_buyer null) only the account's login e-mail (auth.users), never
--   the e-mail or phone of the customer row, which the customer edits without proof. So a quote never depends on
--   someone else's orders; the order RPC then refuses such a code (coupon_not_available).
-- ---------------------------------------------------------------------------------------------
create function public.cart_promotions(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb, p_order_type text,
  p_coupon_code text, p_lines jsonb, p_subtotal_cents integer, p_delivery_fee_cents integer) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_customer public.customers; v_email text; v_phone text; v_order_id uuid; v_code text := public.normalize_coupon_code(p_coupon_code);
  v_code_row public.coupon_codes; v_coupon jsonb; p public.promotions; v_promotion_id uuid; v_source text; v_code_id uuid; v_created_at timestamptz;
  v_n integer := jsonb_array_length(coalesce(p_lines, '[]'::jsonb)); v_totals integer[]; v_menu boolean[]; v_reward boolean[]; v_products uuid[];
  v_candidates jsonb := '[]'::jsonb; v_not_applied jsonb := '[]'::jsonb; v_c jsonb; v_reason text; v_missing integer; v_lines integer[];
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb;
begin
  select coalesce(array_agg((l ->> 'lineTotalCents')::integer order by n), '{}'), coalesce(array_agg(coalesce((l ->> 'isMenu')::boolean, false) order by n), '{}'),
    coalesce(array_agg(coalesce((l ->> 'isReward')::boolean, false) order by n), '{}'), coalesce(array_agg((l ->> 'productId')::uuid order by n), '{}')
  into v_totals, v_menu, v_reward, v_products
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality x(l, n);
  if p_customer_id is not null then
    select * into v_customer from public.customers where id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;

  -- The coupon: an active code of an active coupon promotion of this tenant, else unknown.
  if v_code is not null then
    select c.* into v_code_row from public.coupon_codes c
    join public.promotions cp on cp.tenant_id = c.tenant_id and cp.id = c.promotion_id and cp.is_active
    where c.tenant_id = p_tenant_id and c.code = v_code and c.is_active;
    v_coupon := jsonb_build_object('code', v_code, 'applied', false, 'reason', case when v_code_row.id is null then 'unknown' end,
      'missingCents', null, 'label', null);
  end if;

  -- Every candidate checked in reason order: active automatic promotions in their time window, then the coupon.
  for v_promotion_id, v_source, v_code_id, v_created_at in
    select a.id, 'automatic', null::uuid, a.created_at from public.promotions a
    where a.tenant_id = p_tenant_id and a.is_active and a.trigger = 'automatic'
      and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    union all
    select v_code_row.promotion_id, 'coupon', v_code_row.id, null where v_code_row.id is not null
    order by 2, 4, 1
  loop
    select * into p from public.promotions where id = v_promotion_id and tenant_id = p_tenant_id;
    v_reason := null; v_missing := null; v_lines := '{}';
    if p.starts_at is not null and p.starts_at > now() then v_reason := 'not_started';
    elsif p.ends_at is not null and p.ends_at <= now() then v_reason := 'expired';
    elsif not (p_order_type = any(p.order_types)) then v_reason := 'order_type';
    elsif p.audience = 'new_customers' and p_customer_id is null then v_reason := 'needs_account';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone))) then v_reason := 'not_new_customer';
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone)) >= p.usage_limit_per_customer then
      v_reason := 'usage_limit_customer';
    else
      if p.type <> 'free_delivery' then
        select coalesce(array_agg(k - 1 order by k), '{}') into v_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_covers(p, v_products[k], v_menu[k]);
      end if;
      if p.type <> 'free_delivery' and cardinality(v_lines) = 0 then v_reason := 'no_eligible_items';
      elsif p_subtotal_cents < p.min_order_cents then v_reason := 'min_order'; v_missing := p.min_order_cents - p_subtotal_cents;
      elsif p.type = 'free_delivery' and p_delivery_fee_cents <= 0 then v_reason := 'no_delivery_fee';
      end if;
    end if;
    v_c := jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label, 'code', case when v_code_id is not null then v_code end,
      'codeId', v_code_id, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents, 'combinable', p.is_combinable, 'lines', to_jsonb(v_lines));
    if v_reason is null then
      v_candidates := v_candidates || jsonb_build_array(v_c);
    else
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
        'code', v_c -> 'code', 'reason', v_reason, 'missingCents', v_missing));
    end if;
    if v_code_id is not null then
      v_coupon := v_coupon || jsonb_build_object('reason', v_reason, 'missingCents', v_missing, 'label', p.public_label);
    end if;
  end loop;

  -- The choices: each non-combinable promotion alone, and all combinable ones together (automatic ones first, then the
  -- coupon, as in the pipeline). The one with the largest discount wins; on a tie the one with the coupon, then the
  -- earlier choice.
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean then v_options := v_options || jsonb_build_array(jsonb_build_array(v_c)); end if;
  end loop;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where (value ->> 'combinable')::boolean;
  if v_set is not null then v_options := v_options || jsonb_build_array(v_set); end if;
  for v_set in select value from jsonb_array_elements(v_options) loop
    v_result := public.cart_promotions_apply(v_set, v_totals, p_delivery_fee_cents);
    if v_best is null or (v_result ->> 'valueCents')::integer > (v_best ->> 'valueCents')::integer
       or ((v_result ->> 'valueCents')::integer = (v_best ->> 'valueCents')::integer
           and (v_result ->> 'hasCoupon')::boolean and not (v_best ->> 'hasCoupon')::boolean) then
      v_best := v_result;
    end if;
  end loop;
  v_best := coalesce(v_best, public.cart_promotions_apply('[]'::jsonb, v_totals, p_delivery_fee_cents));

  -- Candidates outside the winning choice (not_combinable) or without effect in it (no_discount).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    v_reason := case
      when not exists (select 1 from jsonb_array_elements(v_best -> 'members') m where m = v_c -> 'promotionId') then 'not_combinable'
      when not exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d where d -> 'promotionId' = v_c -> 'promotionId') then 'no_discount' end;
    if v_reason is not null then
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', v_c -> 'promotionId', 'source', v_c -> 'source',
        'label', v_c -> 'label', 'code', v_c -> 'code', 'reason', v_reason, 'missingCents', null));
    end if;
    if v_c ->> 'source' = 'coupon' then
      v_coupon := v_coupon || jsonb_build_object('applied', v_reason is null, 'reason', v_reason);
    end if;
  end loop;

  select coalesce(jsonb_agg(to_jsonb(coalesce((v_best -> 'lineDiscounts' ->> (k - 1))::integer, 0)) order by k), '[]'::jsonb) into v_line_discounts
  from generate_series(1, v_n) k;
  return jsonb_build_object('discounts', v_best -> 'discounts', 'lineDiscounts', v_line_discounts,
    'discountCents', (select coalesce(sum(value::integer), 0) from jsonb_array_elements_text(v_line_discounts)),
    'deliveryDiscountCents', (v_best ->> 'deliveryDiscountCents')::integer, 'coupon', v_coupon, 'notApplied', v_not_applied);
end $$;

-- One choice applied in order on what is left: a percentage of the remaining amount of its lines (rounded half up),
-- or its amount up to that remainder, split over its lines in proportion to their remaining amounts (bundle_shares:
-- largest remainder, ties the earlier line); free delivery takes the remaining fee. A member that takes nothing off is
-- left out of "discounts". Answer: {"valueCents", "hasCoupon", "members": [promotion ids], "discounts", "lineDiscounts",
-- "deliveryDiscountCents"}.
create function public.cart_promotions_apply(p_set jsonb, p_totals integer[], p_delivery_fee_cents integer) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_left integer[] := coalesce(p_totals, '{}'); v_fee_left integer := greatest(coalesce(p_delivery_fee_cents, 0), 0);
  v_c jsonb; v_lines integer[]; v_base bigint; v_amount integer; v_shares jsonb; v_allocations jsonb; v_delivery integer;
  v_discounts jsonb := '[]'::jsonb; v_value integer := 0; v_delivery_total integer := 0; j integer; v_share integer;
begin
  for v_c in select value from jsonb_array_elements(coalesce(p_set, '[]'::jsonb)) loop
    v_amount := 0; v_delivery := 0; v_allocations := '[]'::jsonb;
    if v_c ->> 'type' = 'free_delivery' then
      v_delivery := v_fee_left; v_fee_left := 0;
    else
      select coalesce(array_agg(value::integer order by n), '{}') into v_lines from jsonb_array_elements_text(v_c -> 'lines') with ordinality x(value, n);
      select coalesce(sum(v_left[k + 1]), 0) into v_base from unnest(v_lines) k;
      v_amount := case when v_c ->> 'type' = 'percent_off' then round(v_base * (v_c ->> 'percent')::numeric / 100)::integer
        else least((v_c ->> 'amountCents')::bigint, v_base)::integer end;
      if v_amount > 0 then
        v_shares := public.bundle_shares(v_amount, (select jsonb_agg(jsonb_build_object('weightCents', v_left[k + 1], 'rate', 0) order by n)
          from unnest(v_lines) with ordinality u(k, n)));
        for j in 1 .. cardinality(v_lines) loop
          v_share := (v_shares ->> (j - 1))::integer;
          if v_share > 0 then
            v_left[v_lines[j] + 1] := v_left[v_lines[j] + 1] - v_share;
            v_allocations := v_allocations || jsonb_build_array(jsonb_build_object('index', v_lines[j], 'discountCents', v_share));
          end if;
        end loop;
      end if;
    end if;
    if v_amount > 0 or v_delivery > 0 then
      v_discounts := v_discounts || jsonb_build_array(jsonb_build_object('promotionId', v_c -> 'promotionId', 'source', v_c -> 'source',
        'label', v_c -> 'label', 'code', v_c -> 'code', 'codeId', v_c -> 'codeId', 'type', v_c -> 'type', 'discountCents', v_amount,
        'deliveryDiscountCents', v_delivery, 'lines', v_allocations));
      v_value := v_value + v_amount + v_delivery; v_delivery_total := v_delivery_total + v_delivery;
    end if;
  end loop;
  return jsonb_build_object('valueCents', v_value,
    'hasCoupon', exists (select 1 from jsonb_array_elements(v_discounts) d where d ->> 'source' = 'coupon'),
    'members', coalesce((select jsonb_agg(value -> 'promotionId') from jsonb_array_elements(coalesce(p_set, '[]'::jsonb))), '[]'::jsonb),
    'discounts', v_discounts,
    'lineDiscounts', (select coalesce(jsonb_agg(to_jsonb(coalesce(p_totals[k], 0) - coalesce(v_left[k], 0)) order by k), '[]'::jsonb)
      from generate_series(1, cardinality(coalesce(p_totals, '{}'))) k),
    'deliveryDiscountCents', v_delivery_total);
end $$;
revoke all on function public.cart_promotions_apply(jsonb, integer[], integer) from public, anon, authenticated;
revoke all on function public.cart_promotions(uuid, uuid, jsonb, text, text, jsonb, integer, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- price_cart with the discount steps. Steps 1-3 and 7 unchanged (202610231002). p_buyer (new, optional): the contact
-- data of the order being placed and its id, see cart_promotions. The delivery fee is found before the discounts
-- (the zone's minimum counts the goods before discounts) and the delivery discount comes after it.
-- Answer as before, plus per line "discountCents" (its share of the discounts; lineTotalCents stays the price before
-- them), "discounts", "discountCents" (goods), "deliveryDiscountCents", "notApplied" filled, and "coupon" (null
-- without a code). totalCents = subtotalCents - discountCents + deliveryFeeCents - deliveryDiscountCents.
-- ---------------------------------------------------------------------------------------------
drop function public.price_cart(uuid, uuid, jsonb, jsonb);
create function public.price_cart(p_tenant_id uuid, p_customer_id uuid, p_context jsonb, p_items jsonb, p_buyer jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_context jsonb := public.cart_context(p_context); v_order_type text; v_postal_code text;
  v_lines jsonb := '[]'::jsonb; v_line jsonb; v_index integer := -1; v_product record; v_quantity integer;
  v_option_ids uuid[]; v_priced jsonb; v_options_snapshot jsonb; v_unit_total integer; v_subtotal integer := 0;
  v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[] := '{}'; v_menu jsonb; v_components jsonb;
  v_delivery_settings record; v_delivery_zone record; v_delivery jsonb; v_delivery_fee integer := 0;
  v_discount integer := 0; v_delivery_discount integer := 0; v_total integer; v_vat jsonb;
  v_meta jsonb := '[]'::jsonb; v_promotions jsonb;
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

  -- Steps 1-3: per line the product's price (0 for a loyalty reward), its options, a menu's price with its slots and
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
      where c.id = v_card_id and c.tenant_id = p_tenant_id and c.is_active and c.reward_product_id = v_product.id;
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
        v_priced := public.menu_selection(jsonb_set(v_menu, '{priceCents}', to_jsonb(v_product.unit_price)),
          jsonb_build_object('optionIds', to_jsonb(v_option_ids), 'componentOptions', v_components));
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
      'isMenu', v_menu is not null, 'isReward', v_card_id is not null));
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
  -- combination rules (cart_promotions). Step 6 (referral / partner benefit): Phase C.
  v_promotions := public.cart_promotions(p_tenant_id, p_customer_id, p_buyer, v_order_type, v_context ->> 'couponCode', v_meta, v_subtotal, v_delivery_fee);
  select coalesce(jsonb_agg(l || jsonb_build_object('discountCents', coalesce((v_promotions -> 'lineDiscounts' ->> (n - 1)::integer)::integer, 0)) order by n), '[]'::jsonb)
  into v_lines from jsonb_array_elements(v_lines) with ordinality x(l, n);
  v_discount := (v_promotions ->> 'discountCents')::integer;
  v_delivery_discount := (v_promotions ->> 'deliveryDiscountCents')::integer;

  -- Step 9: the total.
  v_total := v_subtotal - v_discount + v_delivery_fee - v_delivery_discount;
  v_vat := public.cart_vat_breakdown(v_lines, v_delivery_fee - v_delivery_discount);
  if v_vat is not null and (v_vat ->> 'grossCents')::bigint <> v_total then v_vat := null; end if;
  return jsonb_build_object('ok', true, 'orderType', v_order_type, 'lines', v_lines, 'subtotalCents', v_subtotal,
    'discounts', (select coalesce(jsonb_agg(d - 'codeId'), '[]'::jsonb) from jsonb_array_elements(v_promotions -> 'discounts') d),
    'discountCents', v_discount, 'delivery', v_delivery, 'deliveryFeeCents', v_delivery_fee,
    'deliveryDiscountCents', v_delivery_discount, 'totalCents', v_total, 'vatBreakdown', v_vat, 'notApplied', v_promotions -> 'notApplied',
    'coupon', v_promotions -> 'coupon');
end $$;
revoke all on function public.price_cart(uuid, uuid, jsonb, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC with discounts (create_public_order_v2 of 202610231002). Before pricing it locks, in this order: the
-- customer row (loyalty reward), the limited promotions the order may use (active automatic ones and the coupon's;
-- limit or new customers), then a code with a use limit. Concurrent orders wait there and price after the other one
-- committed, so a limit is never exceeded. Then price_cart with the order's contact data; lines with their discount,
-- redemptions with label, code and order items. A code that does not apply refuses the order (22023, hint
-- coupon_<reason>) unless it only lost to a better promotion; the order then gets the better one. An order whose total
-- is higher than the expectedTotalCents the shop sent is refused (22023, hint price_changed, detail: the order's total
-- in cents, which the shop shows and sends again once the customer confirms it); without it, no check. not_new_customer and
-- usage_limit_customer are both raised as coupon_not_available: they compare the e-mail and phone the caller sends with
-- other orders, so the order RPC does not tell them apart (the quote names them; it only uses the caller's own account
-- and login e-mail).
-- orders.discount_cents: goods and delivery discount together.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_v2(p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb, p_context jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_order_id uuid; v_customer_id uuid; v_customer_name text := nullif(trim(coalesce(p_customer ->> 'name', '')), '');
  v_customer_email text := nullif(trim(coalesce(p_customer ->> 'email', '')), ''); v_customer_phone text := nullif(trim(coalesce(p_customer ->> 'phone', '')), '');
  v_auth_user uuid := auth.uid(); v_context jsonb; v_price jsonb; v_error jsonb; v_line jsonb; v_item_id uuid; v_item_ids uuid[] := '{}';
  v_code text; v_discount jsonb; v_reason text;
begin
  if not exists (select 1 from tenants where id = p_tenant_id and is_active = true) then raise exception 'Restaurant is not available'; end if;
  if not public.tenant_is_open(p_tenant_id, now()) then raise exception 'Restaurant is currently closed'; end if;
  if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
  if p_order_type not in ('pickup', 'delivery') then raise exception 'Invalid order type'; end if;
  if p_order_type = 'delivery' and (p_delivery_address is null or coalesce(p_delivery_address ->> 'address_line1', '') = ''
     or coalesce(p_delivery_address ->> 'postal_code', '') = '' or coalesce(p_delivery_address ->> 'city', '') = '') then
    raise exception 'Delivery address is required';
  end if;
  if p_order_type = 'delivery' and p_payment_method = 'cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Cart is empty'; end if;
  v_context := public.cart_context(p_context) || jsonb_build_object('orderType', p_order_type)
    || case when p_order_type = 'delivery' then jsonb_build_object('postalCode', p_delivery_address ->> 'postal_code') else '{}'::jsonb end;
  if p_order_type <> 'delivery' then v_context := v_context - 'postalCode'; end if;
  v_code := public.normalize_coupon_code(v_context ->> 'couponCode');
  if v_auth_user is not null then
    insert into customers(tenant_id, auth_user_id, name, email, phone, referral_code)
    values (p_tenant_id, v_auth_user, v_customer_name, v_customer_email, v_customer_phone, upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)))
    on conflict (tenant_id, auth_user_id) where auth_user_id is not null
    do update set name = excluded.name, email = excluded.email, phone = excluded.phone, updated_at = now()
    returning id into v_customer_id;
  end if;
  insert into orders(tenant_id, customer_id, customer_name, customer_email, customer_phone, delivery_address, order_type, status, payment_method,
    payment_status, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes)
  values (p_tenant_id, v_customer_id, v_customer_name, v_customer_email, v_customer_phone,
    case when p_order_type = 'delivery' then p_delivery_address else null end, p_order_type, 'new', p_payment_method, 'pending', 0, 0, 0, 0,
    nullif(trim(coalesce(p_notes, '')), ''))
  returning id into v_order_id;
  -- Every redemption of this account waits here until the other order commits; price_cart then counts again.
  if v_customer_id is not null and exists (select 1 from jsonb_array_elements(p_items) l where nullif(l ->> 'stamp_card_id', '') is not null) then
    perform 1 from customers where id = v_customer_id for update;
  end if;
  -- Every order that may use a limited promotion waits here for the others (always in id order, so no deadlock).
  perform 1 from promotions p
  where p.tenant_id = p_tenant_id and p.is_active
    and (p.usage_limit_total is not null or p.usage_limit_per_customer is not null or p.audience = 'new_customers')
    and (p.trigger = 'automatic' or (v_code is not null and p.id in (select c.promotion_id from coupon_codes c where c.tenant_id = p_tenant_id and c.code = v_code)))
  order by p.id for update;
  if v_code is not null then
    perform 1 from coupon_codes c where c.tenant_id = p_tenant_id and c.code = v_code and c.max_uses is not null for update;
  end if;
  v_price := public.price_cart(p_tenant_id, v_customer_id, v_context, p_items,
    jsonb_build_object('email', v_customer_email, 'phone', v_customer_phone, 'orderId', v_order_id));
  for v_line in select value from jsonb_array_elements(v_price -> 'lines') loop
    insert into order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, preparation_note, tax_rate, discount_cents)
    values (p_tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName', (v_line ->> 'unitPriceCents')::integer,
      (v_line ->> 'quantity')::integer, v_line -> 'options', (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
      (v_line ->> 'taxRate')::numeric, coalesce((v_line ->> 'discountCents')::integer, 0))
    returning id into v_item_id;
    v_item_ids := v_item_ids || v_item_id;
    if jsonb_typeof(v_line -> 'stampCard') = 'object' then
      insert into loyalty_stamp_redemptions(tenant_id, card_id, customer_id, order_id, order_item_id, card_name, stamps_used)
      values (p_tenant_id, (v_line -> 'stampCard' ->> 'id')::uuid, v_customer_id, v_order_id, v_item_id, v_line -> 'stampCard' ->> 'name',
        (v_line -> 'stampCard' ->> 'stampsRequired')::integer);
    end if;
  end loop;
  v_error := v_price -> 'error';
  if not (v_price ->> 'ok')::boolean then
    if v_error ->> 'hint' is null then
      raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode';
    end if;
    raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode', hint = v_error ->> 'hint';
  end if;
  v_reason := v_price -> 'coupon' ->> 'reason';
  if v_code is not null and v_reason is not null and v_reason <> 'not_combinable' then
    raise exception 'Coupon code does not apply' using errcode = '22023',
      hint = 'coupon_' || case when v_reason in ('not_new_customer', 'usage_limit_customer') then 'not_available' else v_reason end;
  end if;
  if (v_price ->> 'totalCents')::numeric > (v_context ->> 'expectedTotalCents')::numeric then
    raise exception 'The order total is higher than shown' using errcode = '22023', hint = 'price_changed', detail = v_price ->> 'totalCents';
  end if;
  if p_payment_method in ('stripe', 'paypal') and (v_price ->> 'totalCents')::integer <= 0 then
    raise exception 'Online payment needs an order total above zero' using errcode = '22023', hint = 'zero_total_online_payment';
  end if;
  for v_discount in select value from jsonb_array_elements(v_price -> 'discounts') loop
    insert into promotion_redemptions(tenant_id, promotion_id, coupon_code_id, order_id, customer_id, source, label, code, promotion_type,
      discount_cents, delivery_discount_cents, allocations)
    values (p_tenant_id, (v_discount ->> 'promotionId')::uuid,
      (select c.id from coupon_codes c where v_discount ->> 'source' = 'coupon' and c.tenant_id = p_tenant_id and c.code = v_discount ->> 'code'),
      v_order_id, v_customer_id, v_discount ->> 'source', v_discount ->> 'label', v_discount ->> 'code', v_discount ->> 'type',
      (v_discount ->> 'discountCents')::integer, (v_discount ->> 'deliveryDiscountCents')::integer,
      (select coalesce(jsonb_agg(jsonb_build_object('orderItemId', v_item_ids[(a ->> 'index')::integer + 1], 'discountCents', a -> 'discountCents')
        order by (a ->> 'index')::integer), '[]'::jsonb) from jsonb_array_elements(v_discount -> 'lines') a));
  end loop;
  update orders set subtotal_cents = (v_price ->> 'subtotalCents')::integer, delivery_fee_cents = (v_price ->> 'deliveryFeeCents')::integer,
    discount_cents = (v_price ->> 'discountCents')::integer + (v_price ->> 'deliveryDiscountCents')::integer,
    total_cents = (v_price ->> 'totalCents')::integer, updated_at = now()
  where id = v_order_id;
  return v_order_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Public order RPC (202610231002) with the coupon guard: a network that tried too many unknown codes gets the
-- rate_limited answer for every order with a code; an unknown code is counted and answered with HTTP 400 (like a
-- raised 22023, hint coupon_unknown) instead of raising, so the count is kept. Only in API requests; a direct call
-- (service role, SQL) gets the order RPC's error. The answer also carries the order's discountCents (goods and
-- delivery discount); create_public_order_secure_v1 still wraps v2 and answers the same.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_secure_v2(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb, p_context jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; v_total integer; v_fee integer; v_discount integer; v_wait integer; v_code text; begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'order_create', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many orders', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
    v_code := public.normalize_coupon_code(public.cart_context(p_context) ->> 'couponCode');
    if v_code is not null then
      v_wait := public.rate_limit_wait(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
      if v_wait > 0 then
        perform set_config('response.status', '429', true);
        perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
        return jsonb_build_object('code', 'rate_limited', 'message', 'too many coupon codes', 'hint', 'rate_limited',
          'details', null, 'retryAfterSeconds', v_wait);
      end if;
      if not public.coupon_code_exists(p_tenant_id, v_code) then
        perform public.rate_limit_hit(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
        perform set_config('response.status', '400', true);
        return jsonb_build_object('code', '22023', 'message', 'Coupon code does not apply', 'hint', 'coupon_unknown', 'details', null);
      end if;
    end if;
  end if;
  if p_payment_method in ('stripe','paypal') and not public.tenant_accepts_payment_method(p_tenant_id, p_payment_method) then
    raise exception 'payment method not available: %', p_payment_method using errcode = '22023';
  end if;
  v_id := public.create_public_order_v2(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items,p_context);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = oi.product_id)
    union all
    select o ->> 'name' from public.order_items oi cross join lateral jsonb_array_elements(oi.options) o
      where oi.order_id = v_id and public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;
  if p_payment_method in ('stripe','paypal') then
    v_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
    values(v_id,p_tenant_id,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
  end if;
  select public.customer_order_number(o), o.total_cents, o.delivery_fee_cents, o.discount_cents into v_number, v_total, v_fee, v_discount
  from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token,
    'totalCents',v_total,'deliveryFeeCents',v_fee,'discountCents',v_discount,'vatBreakdown',public.order_vat_breakdown(v_id));
end $$;

-- ---------------------------------------------------------------------------------------------
-- The shop's quote (202610231002) with the coupon guard: a network that tried too many unknown codes gets the
-- rate_limited answer (HTTP 429) for every quote with a code, and each quote whose code is unknown counts.
-- ---------------------------------------------------------------------------------------------
create or replace function public.quote_cart_v1(p_tenant_id uuid, p_context jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_context jsonb; v_customer_id uuid; v_code text; v_api boolean := public.rate_limit_request_headers() is not null; v_result jsonb; begin
  if v_api then
    v_wait := public.rate_limit_hit(p_tenant_id, 'cart_quote', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many quotes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  v_context := public.cart_context(p_context);
  v_code := public.normalize_coupon_code(v_context ->> 'couponCode');
  if v_api and v_code is not null then
    v_wait := public.rate_limit_wait(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many coupon codes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 100 then
    raise exception 'Cart is too large' using errcode = '22023', hint = 'cart_too_large';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'tenant_unavailable',
      'message', 'Restaurant is not available', 'errcode', 'P0001'), 'lines', '[]'::jsonb, 'subtotalCents', 0);
  end if;
  if auth.uid() is not null then
    select id into v_customer_id from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  v_result := public.price_cart(p_tenant_id, v_customer_id, v_context, p_items);
  if v_api and v_code is not null and v_result -> 'coupon' ->> 'reason' = 'unknown' then
    perform public.rate_limit_hit(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
  end if;
  return v_result;
end $$;

-- ---------------------------------------------------------------------------------------------
-- The discounts where an order is shown: the e-mail payload (202610222101) and the customer's order list
-- (202610192131) also carry order_discounts, one row per applied promotion or coupon above the total; the order list
-- also the delivery fee, so items, fee and discounts add up to the total.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_order_notification_payload_v1(p_id uuid,p_dispatch_token uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n public.order_notification_outbox%rowtype; o public.orders%rowtype; t public.tenants%rowtype;
 s public.tenant_email_settings%rowtype; v_key text; v_template jsonb; v_items jsonb; begin
 select * into n from public.order_notification_outbox where id=p_id and dispatch_token=p_dispatch_token;
 if not found then return null; end if;
 select * into o from public.orders where id=n.order_id and tenant_id=n.tenant_id;
 if not found then return jsonb_build_object('event',n.event,'order',null); end if;
 select * into t from public.tenants where id=o.tenant_id;
 select * into s from public.tenant_email_settings where tenant_id=o.tenant_id;
 v_key := case when n.event='order_ready' then 'order_ready_'||o.order_type else n.event end;
 select jsonb_build_object('key',d.template_key,'subject',coalesce(x.subject,d.subject),'body',coalesce(x.body,d.body),
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'discounts',public.order_discounts(o.id),
   'vatBreakdown',public.order_vat_breakdown(o.id),'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;

create or replace function public.list_customer_orders_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'order_number',public.customer_order_number(o),'status',o.status,
   'order_type',o.order_type,'total_cents',o.total_cents,'created_at',o.created_at,'estimated_ready_at',o.estimated_ready_at,
   'payment_method',o.payment_method,'payment_open',public.customer_payment_open(o),'delivery_fee_cents',o.delivery_fee_cents,
   'discounts',public.order_discounts(o.id),
   'order_items',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'order_id',i.order_id,
     'product_id',i.product_id,'product_name',i.product_name,'quantity',i.quantity,'options',i.options,'unit_price_cents',i.unit_price_cents,
     'line_total_cents',i.line_total_cents,'preparation_note',i.preparation_note,
     'loyalty_reward',(select r.card_name from public.loyalty_stamp_redemptions r where r.order_item_id=i.id)) order by i.created_at,i.id),'[]'::jsonb)
     from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id)) order by o.created_at desc, o.id),'[]'::jsonb)
 from public.orders o join public.customers c on c.id=o.customer_id and c.tenant_id=o.tenant_id
 where o.tenant_id=p_tenant_id and c.auth_user_id=auth.uid()
$$;
