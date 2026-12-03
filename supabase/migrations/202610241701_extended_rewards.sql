-- Extended rewards (plan E3, docs/GUTHABEN_PUNKTE.md, docs/AKTIONEN_COUPONS.md): the customer credit account, the
-- points ledger (prepared only) and promotion priorities. The price run uses the credit as its step 9 and the priorities
-- in 202610241703_price_run_rewards.sql; the menu price modes are 202610241702_menu_price_modes.sql.
-- * customer_credit_entries: the credit account of a customer account, one row per movement. grant (credit given,
--   e.g. as goodwill or a later referral reward), adjustment (a correction in either direction) and redemption (what an
--   order paid with credit, written by the order RPC only). The balance is the sum of the rows; a redemption counts
--   while its order is neither cancelled nor refunded, so a cancelled (also an expired unpaid) or refunded order gives
--   the credit back. A failed payment keeps it reserved: apply_checkout_event_v2 can still confirm it late, and credit
--   must never be spendable twice. Written by the service role only (no member or customer write path yet); owners,
--   admins and staff read the rows of their tenant, a customer the rows of their own account, all columns but the
--   internal note.
-- * customer_point_entries: the points ledger, prepared for a later points programme. Nothing earns or spends points
--   yet and the price run ignores the table.
-- * promotions.priority (0 to 100, default 0): the order in which automatic promotions are checked and stacked, and the
--   tie-break between equal choices (202610241703); the shop shows the offers by it (get_storefront_promotions_v1). It
--   never makes a smaller discount win over a larger one. Set with the promotion by save_promotion_v1 (audited);
--   get_promotions_v1 shows it.
-- * get_customer_credit_v1(tenant): the credit balances of the tenant's customer accounts, read-only, for the admin.

-- ---------------------------------------------------------------------------------------------
-- Credit account
-- ---------------------------------------------------------------------------------------------
create table public.customer_credit_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null,
  kind text not null check (kind in ('grant', 'redemption', 'adjustment')),
  amount_cents integer not null check (amount_cents <> 0 and amount_cents between -10000000 and 10000000),
  order_id uuid,
  -- Redemption only: the part of the credit that paid the delivery fee, and [{"orderItemId", "discountCents"}], the
  -- order items it reduced and by how much (as promotion_redemptions.allocations).
  delivery_cents integer not null default 0 check (delivery_cents >= 0),
  allocations jsonb not null default '[]'::jsonb check (jsonb_typeof(allocations) = 'array'),
  note text check (note is null or length(btrim(note)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint customer_credit_entries_order_check check ((kind = 'redemption') = (order_id is not null)),
  constraint customer_credit_entries_sign_check check ((kind <> 'redemption' or amount_cents < 0) and (kind <> 'grant' or amount_cents > 0)),
  constraint customer_credit_entries_delivery_check check (kind = 'redemption' or (delivery_cents = 0 and allocations = '[]'::jsonb)),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index customer_credit_entries_customer_idx on public.customer_credit_entries(tenant_id, customer_id);
create unique index customer_credit_entries_order_key on public.customer_credit_entries(order_id) where kind = 'redemption';
comment on table public.customer_credit_entries is
  'Credit account of a customer account: grant, adjustment, and redemption (what an order paid with credit, step 9 of price_cart). Balance = sum of the rows; a redemption counts while its order is neither cancelled nor refunded (a failed payment keeps it reserved).';
comment on column public.customer_credit_entries.amount_cents is 'Positive: credit added; negative: credit used or taken off.';
comment on column public.customer_credit_entries.note is 'Internal reason of a grant or adjustment, never shown to the customer.';

alter table public.customer_credit_entries enable row level security;
revoke all on public.customer_credit_entries from public, anon, authenticated;
grant select (id, tenant_id, customer_id, kind, amount_cents, order_id, delivery_cents, allocations, created_at)
  on public.customer_credit_entries to authenticated;
grant select, insert, update, delete on public.customer_credit_entries to service_role;
create policy customer_credit_entries_member_select on public.customer_credit_entries for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff}'));
create policy customer_credit_entries_own_select on public.customer_credit_entries for select to authenticated
  using (exists (select 1 from public.customers c where c.id = customer_id and c.tenant_id = customer_credit_entries.tenant_id
    and c.auth_user_id = auth.uid()));

-- The credit a customer account has now: the sum of its rows, a redemption only while its order counts (neither
-- cancelled nor refunded; a failed payment can still be confirmed late, so it keeps the credit reserved until the
-- order is cancelled or expires). May be below 0 after an adjustment; the price run then uses none.
create function public.customer_credit_balance(p_tenant_id uuid, p_customer_id uuid) returns integer
language sql stable set search_path = public, pg_temp as $$
  select coalesce(sum(e.amount_cents), 0)::integer
  from public.customer_credit_entries e
  left join public.orders o on o.id = e.order_id and o.tenant_id = e.tenant_id
  where e.tenant_id = p_tenant_id and e.customer_id = p_customer_id
    and (e.kind <> 'redemption' or (o.status <> 'cancelled' and o.payment_status <> 'refunded'))
$$;
revoke all on function public.customer_credit_balance(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- get_customer_credit_v1(tenant): owners and admins. {"totalCents": the credit all accounts hold (balances above 0),
-- "accounts": [{"customerId", "name", "balanceCents", "entries", "lastEntryAt"}]}: every account with a balance other
-- than 0, the largest first, at most 200. Read-only: credit is given by the service role (and later by referrals).
-- ---------------------------------------------------------------------------------------------
create function public.get_customer_credit_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return (with balances as (
      select c.id, c.name, public.customer_credit_balance(p_tenant_id, c.id) balance, count(e.id) entries, max(e.created_at) last_entry
      from public.customers c join public.customer_credit_entries e on e.tenant_id = c.tenant_id and e.customer_id = c.id
      where c.tenant_id = p_tenant_id group by c.id, c.name)
    select jsonb_build_object('totalCents', coalesce((select sum(balance) from balances where balance > 0), 0),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('customerId', b.id, 'name', b.name, 'balanceCents', b.balance,
          'entries', b.entries, 'lastEntryAt', b.last_entry) order by b.balance desc, b.last_entry desc, b.id)
        from (select * from balances where balance <> 0 order by balance desc, last_entry desc, id limit 200) b), '[]'::jsonb)));
end $$;
revoke all on function public.get_customer_credit_v1(uuid) from public, anon;
grant execute on function public.get_customer_credit_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Points ledger (prepared): nothing earns, spends or shows points yet; the price run ignores this table.
-- ---------------------------------------------------------------------------------------------
create table public.customer_point_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null,
  kind text not null check (kind in ('earn', 'redeem', 'adjustment', 'expiry')),
  points integer not null check (points <> 0 and points between -10000000 and 10000000),
  order_id uuid,
  note text check (note is null or length(btrim(note)) between 1 and 200),
  created_at timestamptz not null default now(),
  constraint customer_point_entries_sign_check check ((kind <> 'earn' or points > 0) and (kind not in ('redeem', 'expiry') or points < 0)),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete set null (order_id)
);
create index customer_point_entries_customer_idx on public.customer_point_entries(tenant_id, customer_id);
comment on table public.customer_point_entries is
  'Points ledger of a customer account, prepared for a points programme (plan E3): earn, redeem, adjustment, expiry. Not used by the price run yet.';

alter table public.customer_point_entries enable row level security;
revoke all on public.customer_point_entries from public, anon, authenticated;
grant select (id, tenant_id, customer_id, kind, points, order_id, created_at) on public.customer_point_entries to authenticated;
grant select, insert, update, delete on public.customer_point_entries to service_role;
create policy customer_point_entries_member_select on public.customer_point_entries for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff}'));
create policy customer_point_entries_own_select on public.customer_point_entries for select to authenticated
  using (exists (select 1 from public.customers c where c.id = customer_id and c.tenant_id = customer_point_entries.tenant_id
    and c.auth_user_id = auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Promotion priorities
-- ---------------------------------------------------------------------------------------------
alter table public.promotions add column priority smallint not null default 0 check (priority between 0 and 100);
comment on column public.promotions.priority is
  '0 to 100, higher first: automatic promotions are checked and stacked in this order and an equal discount goes to the higher one (price_cart); the shop lists offers by it. Never beats a larger discount.';

-- The audit and admin state of a promotion (202610241301) with "priority".
create or replace function public.promotion_snapshot(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'publicLabel', p.public_label, 'trigger', p.trigger, 'type', p.type,
    'percent', p.percent, 'amountCents', p.amount_cents, 'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at,
    'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types), 'audience', p.audience, 'newCustomerDays', p.new_customer_days,
    'bundleRule', p.bundle_rule, 'isCombinable', p.is_combinable, 'usageLimitTotal', p.usage_limit_total,
    'usageLimitPerCustomer', p.usage_limit_per_customer, 'isActive', p.is_active, 'priority', p.priority, 'buyQuantity', p.buy_quantity,
    'getQuantity', p.get_quantity, 'rewardPercent', p.reward_percent, 'repeatable', p.repeatable,
    'targets', coalesce((select jsonb_agg(jsonb_build_object('productId', t.product_id, 'categoryId', t.category_id, 'exclude', t.exclude, 'role', t.role)
      order by t.role, t.exclude, t.product_id nulls last, t.category_id) from public.promotion_targets t
      where t.tenant_id = p.tenant_id and t.promotion_id = p.id), '[]'::jsonb))
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.promotion_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- save_promotion_v1 (202610241301) with "priority": optional, a whole number from 0 to 100; absent or null keeps the
-- promotion's priority (0 for a new one), so a get_promotions_v1 row saves back unchanged and older clients reset
-- nothing. Audited with the rest of the promotion (promotion_snapshot carries it). Unchanged otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_promotion_v1(p_tenant_id uuid, p_promotion jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_promotion; v_id uuid; v_name text; v_label text; v_trigger text; v_type text;
  v_percent numeric; v_amount numeric; v_min numeric; v_starts timestamptz; v_ends timestamptz; v_order_types text[];
  v_audience text; v_days numeric; v_bundle text; v_total numeric; v_customer numeric; v_targets jsonb := '[]'::jsonb;
  t jsonb; v_product uuid; v_category uuid; v_before jsonb; v_after jsonb; v_buy numeric; v_get numeric; v_reward numeric;
  v_repeatable boolean; v_target_role text; v_bxgy boolean; v_priority numeric;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('id','name','publicLabel','trigger','type','percent','amountCents',
       'minOrderCents','startsAt','endsAt','orderTypes','audience','newCustomerDays','bundleRule','isCombinable','usageLimitTotal',
       'usageLimitPerCustomer','isActive','targets','buyQuantity','getQuantity','rewardPercent','repeatable','priority'))
     or coalesce(jsonb_typeof(j -> 'id'), 'null') not in ('null','string')
     or jsonb_typeof(j -> 'name') is distinct from 'string' or jsonb_typeof(j -> 'publicLabel') is distinct from 'string'
     or jsonb_typeof(j -> 'trigger') is distinct from 'string' or jsonb_typeof(j -> 'type') is distinct from 'string'
     or coalesce(jsonb_typeof(j -> 'percent'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'amountCents'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'minOrderCents'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'startsAt'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(j -> 'endsAt'), 'null') not in ('null','string')
     or jsonb_typeof(j -> 'orderTypes') is distinct from 'array'
     or jsonb_typeof(j -> 'audience') is distinct from 'string'
     or coalesce(jsonb_typeof(j -> 'newCustomerDays'), 'null') not in ('null','number')
     or jsonb_typeof(j -> 'bundleRule') is distinct from 'string'
     or jsonb_typeof(j -> 'isCombinable') is distinct from 'boolean'
     or coalesce(jsonb_typeof(j -> 'usageLimitTotal'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'usageLimitPerCustomer'), 'null') not in ('null','number')
     or jsonb_typeof(j -> 'isActive') is distinct from 'boolean'
     or coalesce(jsonb_typeof(j -> 'targets'), 'null') not in ('null','array')
     or coalesce(jsonb_typeof(j -> 'priority'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'buyQuantity'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'getQuantity'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'rewardPercent'), 'null') not in ('null','number')
     or coalesce(jsonb_typeof(j -> 'repeatable'), 'null') not in ('null','boolean') then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(j -> 'orderTypes') o where jsonb_typeof(o) <> 'string')
     or jsonb_array_length(coalesce(j -> 'targets', '[]'::jsonb)) > 100 then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  begin
    v_id := (j ->> 'id')::uuid;
    v_starts := (j ->> 'startsAt')::timestamptz;
    v_ends := (j ->> 'endsAt')::timestamptz;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception 'invalid promotion' using errcode = '22023';
  end;
  v_name := btrim(j ->> 'name');
  v_label := btrim(j ->> 'publicLabel');
  v_trigger := j ->> 'trigger';
  v_type := j ->> 'type';
  v_percent := (j ->> 'percent')::numeric;
  v_amount := (j ->> 'amountCents')::numeric;
  v_min := coalesce((j ->> 'minOrderCents')::numeric, 0);
  v_audience := j ->> 'audience';
  v_days := (j ->> 'newCustomerDays')::numeric;
  v_bundle := j ->> 'bundleRule';
  v_total := (j ->> 'usageLimitTotal')::numeric;
  v_customer := (j ->> 'usageLimitPerCustomer')::numeric;
  v_priority := (j ->> 'priority')::numeric;
  v_buy := (j ->> 'buyQuantity')::numeric;
  v_get := (j ->> 'getQuantity')::numeric;
  v_reward := (j ->> 'rewardPercent')::numeric;
  v_repeatable := coalesce((j ->> 'repeatable')::boolean, false);
  v_bxgy := v_type in ('buy_x_get_y', 'free_product');
  select coalesce(array_agg(o order by array_position(array['pickup','delivery'], o)), '{}') into v_order_types
  from (select distinct value o from jsonb_array_elements_text(j -> 'orderTypes')) x;
  if length(v_name) not between 1 and 120 or length(v_label) not between 1 and 80
     or v_trigger not in ('automatic','coupon') or v_type not in ('percent_off','amount_off','free_delivery','buy_x_get_y','free_product')
     or (v_bxgy and (v_percent is not null or v_amount is not null or v_get is null or v_get <> trunc(v_get) or v_get not between 1 and 99
       or v_reward is null or v_reward <= 0 or v_reward > 100 or v_reward <> round(v_reward, 2)))
     or (v_type = 'buy_x_get_y' and (v_buy is null or v_buy <> trunc(v_buy) or v_buy not between 1 and 99))
     or (v_type = 'free_product' and (v_buy is not null or v_repeatable))
     or (not v_bxgy and (v_buy is not null or v_get is not null or v_reward is not null or v_repeatable))
     or (v_type = 'percent_off' and (v_percent is null or v_percent <= 0 or v_percent > 100 or v_percent <> round(v_percent, 2) or v_amount is not null))
     or (v_type = 'amount_off' and (v_amount is null or v_amount <> trunc(v_amount) or v_amount not between 1 and 10000000 or v_percent is not null))
     or (v_type = 'free_delivery' and (v_percent is not null or v_amount is not null))
     or v_min <> trunc(v_min) or v_min not between 0 and 10000000
     or (v_starts is not null and v_ends is not null and v_starts >= v_ends)
     or cardinality(v_order_types) = 0 or not (v_order_types <@ array['pickup','delivery'])
     or (v_type = 'free_delivery' and not ('delivery' = any(v_order_types)))
     or v_audience not in ('all','new_customers')
     or (v_days is not null and (v_audience <> 'new_customers' or v_days <> trunc(v_days) or v_days not between 1 and 3650))
     or v_bundle not in ('exclude','include','only')
     or (v_total is not null and (v_total <> trunc(v_total) or v_total not between 1 and 10000000))
     or (v_customer is not null and (v_customer <> trunc(v_customer) or v_customer not between 1 and 10000))
     or (v_priority is not null and (v_priority <> trunc(v_priority) or v_priority not between 0 and 100))
     or (v_type = 'free_delivery' and jsonb_array_length(coalesce(j -> 'targets', '[]'::jsonb)) > 0) then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  -- Filters: one product or one category each, each at most once per role; reward rows (the reward choice group) only
  -- for buy_x_get_y and free_product.
  for t in select value from jsonb_array_elements(coalesce(j -> 'targets', '[]'::jsonb)) loop
    if jsonb_typeof(t) <> 'object' or exists (select 1 from jsonb_object_keys(t) k where k not in ('productId','categoryId','exclude','role'))
       or coalesce(jsonb_typeof(t -> 'role'), 'null') not in ('null','string')
       or coalesce(jsonb_typeof(t -> 'productId'), 'null') not in ('null','string')
       or coalesce(jsonb_typeof(t -> 'categoryId'), 'null') not in ('null','string')
       or jsonb_typeof(t -> 'exclude') is distinct from 'boolean' then
      raise exception 'invalid promotion' using errcode = '22023';
    end if;
    begin
      v_product := (t ->> 'productId')::uuid;
      v_category := (t ->> 'categoryId')::uuid;
    exception when invalid_text_representation then
      raise exception 'invalid promotion' using errcode = '22023';
    end;
    v_target_role := coalesce(t ->> 'role', 'qualifier');
    if num_nonnulls(v_product, v_category) <> 1 or v_target_role not in ('qualifier','reward') or (v_target_role = 'reward' and not v_bxgy)
       or exists (select 1 from jsonb_array_elements(v_targets) e where e ->> 'productId' is not distinct from v_product::text
         and e ->> 'categoryId' is not distinct from v_category::text and e ->> 'role' = v_target_role) then
      raise exception 'invalid promotion' using errcode = '22023';
    end if;
    if v_product is not null and not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_product) then
      raise exception 'unknown product' using errcode = '22023';
    end if;
    if v_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_category) then
      raise exception 'unknown category' using errcode = '22023';
    end if;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object('productId', v_product, 'categoryId', v_category, 'exclude', t -> 'exclude', 'role', v_target_role));
  end loop;

  -- Serializes the promotion writes of a tenant (promotion limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    perform 1 from public.promotions where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
    if v_trigger <> 'coupon' and exists (select 1 from public.coupon_codes where tenant_id = p_tenant_id and promotion_id = v_id) then
      raise exception 'promotion has codes' using errcode = '22023';
    end if;
    v_before := public.promotion_snapshot(v_id);
    update public.promotions set name = v_name, public_label = v_label, trigger = v_trigger, type = v_type, percent = v_percent,
      amount_cents = v_amount, min_order_cents = v_min, starts_at = v_starts, ends_at = v_ends, order_types = v_order_types,
      audience = v_audience, new_customer_days = v_days, bundle_rule = v_bundle, is_combinable = (j ->> 'isCombinable')::boolean,
      usage_limit_total = v_total, usage_limit_per_customer = v_customer, is_active = (j ->> 'isActive')::boolean,
      buy_quantity = v_buy, get_quantity = v_get, reward_percent = v_reward, repeatable = v_repeatable, priority = coalesce(v_priority, priority)
    where id = v_id;
    delete from public.promotion_targets where tenant_id = p_tenant_id and promotion_id = v_id;
  else
    if (select count(*) from public.promotions where tenant_id = p_tenant_id) >= 200 then
      raise exception 'too many promotions' using errcode = '23514';
    end if;
    insert into public.promotions(tenant_id, name, public_label, trigger, type, percent, amount_cents, min_order_cents, starts_at, ends_at,
      order_types, audience, new_customer_days, bundle_rule, is_combinable, usage_limit_total, usage_limit_per_customer, is_active,
      buy_quantity, get_quantity, reward_percent, repeatable, priority)
    values (p_tenant_id, v_name, v_label, v_trigger, v_type, v_percent, v_amount, v_min, v_starts, v_ends, v_order_types, v_audience,
      v_days, v_bundle, (j ->> 'isCombinable')::boolean, v_total, v_customer, (j ->> 'isActive')::boolean, v_buy, v_get, v_reward, v_repeatable, coalesce(v_priority, 0))
    returning id into v_id;
  end if;
  insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id, exclude, role)
  select p_tenant_id, v_id, (e ->> 'productId')::uuid, (e ->> 'categoryId')::uuid, (e ->> 'exclude')::boolean, e ->> 'role'
  from jsonb_array_elements(v_targets) e;
  v_after := public.promotion_snapshot(v_id);
  if v_after is distinct from v_before then
    update public.promotions set updated_at = now() where id = v_id and v_before is not null;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'promotion.created' else 'promotion.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_promotions_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_promotion_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_promotion_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The shop's offers (202610241301), the highest priority first, then as before (the soonest end, then the oldest).
-- Everything else unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_storefront_promotions_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('now', now(), 'promotions', coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'label', p.public_label, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents,
      'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at, 'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types),
      'newCustomersOnly', p.audience = 'new_customers', 'bundleRule', p.bundle_rule, 'buyQuantity', p.buy_quantity,
      'getQuantity', p.get_quantity, 'rewardPercent', p.reward_percent, 'repeatable', p.repeatable,
      'includes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'qualifier' and not t.exclude), '[]'::jsonb),
      'excludes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'qualifier' and t.exclude), '[]'::jsonb),
      'rewards', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.role = 'reward' and not t.exclude), '[]'::jsonb))
    order by p.priority desc, p.ends_at nulls last, p.created_at, p.id), '[]'::jsonb))
  from public.promotions p
  join public.tenants tn on tn.id = p.tenant_id and tn.is_active
  where p.tenant_id = p_tenant_id and p.is_active and p.trigger = 'automatic'
    and (p.starts_at is null or p.starts_at <= now()) and (p.ends_at is null or p.ends_at > now())
    and (p.usage_limit_total is null or (select count(*) from public.promotion_redemptions r
      join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
      where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled'
        and o.payment_status not in ('refunded', 'failed')) < p.usage_limit_total)
$$;
