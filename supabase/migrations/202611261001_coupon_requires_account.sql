-- Coupons only with a customer account (owner 25.11.2026 on KOEFTE20: "code nur mit konto", docs/AKTIONEN_COUPONS.md).
-- A guest without an account could otherwise redeem a once-per-customer code a second time with another e-mail and
-- phone number; with an account the existing per-customer limit (account, e-mail, phone) keeps it to once per account.
-- * promotions.requires_account (default false, so every existing promotion behaves as before): only for coupon
--   promotions (check constraint). The price run gives such a coupon without a signed-in customer the existing reason
--   needs_account, checked where it was (after order_type, before needs_verified_phone); the order RPC already refuses
--   it as coupon_needs_account before any discount is written, for quote_cart_v1 and create_public_order_secure_v2
--   alike. Everything else about the coupon (limits, combinability, new customers) is unchanged.
-- * promotion_snapshot (202610241701) carries "requiresAccount", so get_promotions_v1 shows it and the audit records it.
-- * save_promotion_v1 (202610241701) takes the optional boolean key "requiresAccount": absent or null keeps the
--   promotion's setting (false for a new one), so a get_promotions_v1 row saves back unchanged and older clients reset
--   nothing; true for an automatic promotion is refused as invalid promotion, and switching a coupon to automatic
--   clears it. Unchanged otherwise.
-- * cart_promotions: the body of 202610241803 with only the needs_account condition extended.
-- No data is changed: no coupon (KOEFTE20 neither) requires an account until the owner switches it on in the admin.

alter table public.promotions add column requires_account boolean not null default false,
  add constraint promotions_requires_account_coupon check (not requires_account or trigger = 'coupon');
comment on column public.promotions.requires_account is
  'Coupon only with a signed-in customer account: a guest gets needs_account (quote) or coupon_needs_account (order). Coupon promotions only; default false.';

-- The audit and admin state of a promotion (202610241701) with "requiresAccount".
create or replace function public.promotion_snapshot(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'publicLabel', p.public_label, 'trigger', p.trigger, 'type', p.type,
    'percent', p.percent, 'amountCents', p.amount_cents, 'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at,
    'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types), 'audience', p.audience, 'newCustomerDays', p.new_customer_days,
    'bundleRule', p.bundle_rule, 'isCombinable', p.is_combinable, 'usageLimitTotal', p.usage_limit_total,
    'usageLimitPerCustomer', p.usage_limit_per_customer, 'isActive', p.is_active, 'priority', p.priority, 'buyQuantity', p.buy_quantity,
    'getQuantity', p.get_quantity, 'rewardPercent', p.reward_percent, 'repeatable', p.repeatable, 'requiresAccount', p.requires_account,
    'targets', coalesce((select jsonb_agg(jsonb_build_object('productId', t.product_id, 'categoryId', t.category_id, 'exclude', t.exclude, 'role', t.role)
      order by t.role, t.exclude, t.product_id nulls last, t.category_id) from public.promotion_targets t
      where t.tenant_id = p.tenant_id and t.promotion_id = p.id), '[]'::jsonb))
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.promotion_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- save_promotion_v1 (202610241701) with "requiresAccount" (see above).
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_promotion_v1(p_tenant_id uuid, p_promotion jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_promotion; v_id uuid; v_name text; v_label text; v_trigger text; v_type text;
  v_percent numeric; v_amount numeric; v_min numeric; v_starts timestamptz; v_ends timestamptz; v_order_types text[];
  v_audience text; v_days numeric; v_bundle text; v_total numeric; v_customer numeric; v_targets jsonb := '[]'::jsonb;
  t jsonb; v_product uuid; v_category uuid; v_before jsonb; v_after jsonb; v_buy numeric; v_get numeric; v_reward numeric;
  v_repeatable boolean; v_target_role text; v_bxgy boolean; v_priority numeric; v_requires boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('id','name','publicLabel','trigger','type','percent','amountCents',
       'minOrderCents','startsAt','endsAt','orderTypes','audience','newCustomerDays','bundleRule','isCombinable','usageLimitTotal',
       'usageLimitPerCustomer','isActive','targets','buyQuantity','getQuantity','rewardPercent','repeatable','priority','requiresAccount'))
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
     or coalesce(jsonb_typeof(j -> 'requiresAccount'), 'null') not in ('null','boolean')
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
  v_requires := (j ->> 'requiresAccount')::boolean;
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
     or (v_requires and v_trigger <> 'coupon')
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
      buy_quantity = v_buy, get_quantity = v_get, reward_percent = v_reward, repeatable = v_repeatable, priority = coalesce(v_priority, priority),
      requires_account = (v_trigger = 'coupon' and coalesce(v_requires, requires_account))
    where id = v_id;
    delete from public.promotion_targets where tenant_id = p_tenant_id and promotion_id = v_id;
  else
    if (select count(*) from public.promotions where tenant_id = p_tenant_id) >= 200 then
      raise exception 'too many promotions' using errcode = '23514';
    end if;
    insert into public.promotions(tenant_id, name, public_label, trigger, type, percent, amount_cents, min_order_cents, starts_at, ends_at,
      order_types, audience, new_customer_days, bundle_rule, is_combinable, usage_limit_total, usage_limit_per_customer, is_active,
      buy_quantity, get_quantity, reward_percent, repeatable, priority, requires_account)
    values (p_tenant_id, v_name, v_label, v_trigger, v_type, v_percent, v_amount, v_min, v_starts, v_ends, v_order_types, v_audience,
      v_days, v_bundle, (j ->> 'isCombinable')::boolean, v_total, v_customer, (j ->> 'isActive')::boolean, v_buy, v_get, v_reward, v_repeatable, coalesce(v_priority, 0),
      (v_trigger = 'coupon' and coalesce(v_requires, false)))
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
-- cart_promotions (202610241803) with needs_account also for a coupon that requires an account.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_promotions(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb, p_order_type text,
  p_coupon_code text, p_lines jsonb, p_subtotal_cents integer, p_delivery_fee_cents integer, p_reward_choices jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_customer public.customers; v_email text; v_phone text; v_order_id uuid; v_code text := public.normalize_coupon_code(p_coupon_code);
  v_code_row public.coupon_codes; v_coupon jsonb; p public.promotions; v_promotion_id uuid; v_source text; v_code_id uuid; v_created_at timestamptz;
  v_priority integer;
  v_n integer := jsonb_array_length(coalesce(p_lines, '[]'::jsonb)); v_totals integer[]; v_menu boolean[]; v_reward boolean[]; v_products uuid[];
  v_quantities integer[]; v_prices integer[]; v_reward_lines integer[]; v_choice uuid; v_units jsonb; v_rewards jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb; v_not_applied jsonb := '[]'::jsonb; v_c jsonb; v_reason text; v_missing integer; v_lines integer[];
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb; v_reward_reason text;
  v_verified text; v_phone_required boolean := public.phone_verification_required();
begin
  select coalesce(array_agg((l ->> 'lineTotalCents')::integer order by n), '{}'), coalesce(array_agg(coalesce((l ->> 'isMenu')::boolean, false) order by n), '{}'),
    coalesce(array_agg(coalesce((l ->> 'isReward')::boolean, false) order by n), '{}'), coalesce(array_agg((l ->> 'productId')::uuid order by n), '{}'),
    coalesce(array_agg(greatest(coalesce((l ->> 'quantity')::integer, 1), 1) order by n), '{}')
  into v_totals, v_menu, v_reward, v_products, v_quantities
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality x(l, n);
  select coalesce(array_agg(v_totals[k] / v_quantities[k] order by k), '{}') into v_prices from generate_series(1, v_n) k;
  if p_customer_id is not null then
    select * into v_customer from public.customers where id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  v_verified := public.normalize_contact_phone(v_customer.verified_phone);
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;
  -- One person, one new-customer benefit (docs/BETRUGSSIGNALE.md); phone confirmation is checked separately below.
  if p_customer_id is not null and exists (select 1 from public.promotions a where a.tenant_id = p_tenant_id and a.is_active and a.audience = 'new_customers') then
    v_reward_reason := public.cart_reward_reason(p_tenant_id, p_customer_id, p_buyer);
  end if;

  -- The coupon: an active code of an active coupon promotion of this tenant, else unknown.
  if v_code is not null then
    select c.* into v_code_row from public.coupon_codes c
    join public.promotions cp on cp.tenant_id = c.tenant_id and cp.id = c.promotion_id and cp.is_active
    where c.tenant_id = p_tenant_id and c.code = v_code and c.is_active;
    v_coupon := jsonb_build_object('code', v_code, 'applied', false, 'reason', case when v_code_row.id is null then 'unknown' end,
      'missingCents', null, 'label', null);
  end if;

  -- Every candidate checked in reason order: active automatic promotions in their time window by priority, then the
  -- coupon.
  for v_promotion_id, v_source, v_code_id, v_priority, v_created_at in
    select a.id, 'automatic', null::uuid, a.priority::integer, a.created_at from public.promotions a
    where a.tenant_id = p_tenant_id and a.is_active and a.trigger = 'automatic'
      and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    union all
    select v_code_row.promotion_id, 'coupon', v_code_row.id, null, null where v_code_row.id is not null
    order by 2, 4 desc, 5, 1
  loop
    select * into p from public.promotions where id = v_promotion_id and tenant_id = p_tenant_id;
    v_reason := null; v_missing := null; v_lines := '{}'; v_units := null; v_choice := null; v_reward_lines := '{}';
    if p.starts_at is not null and p.starts_at > now() then v_reason := 'not_started';
    elsif p.ends_at is not null and p.ends_at <= now() then v_reason := 'expired';
    elsif not (p_order_type = any(p.order_types)) then v_reason := 'order_type';
    elsif (p.audience = 'new_customers' or p.requires_account) and p_customer_id is null then v_reason := 'needs_account';
    elsif p.audience = 'new_customers' and v_phone_required and v_customer.verified_phone is null then v_reason := 'needs_verified_phone';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified)
          and not exists (select 1 from public.marketing_fraud_reviews r where r.tenant_id = p_tenant_id and r.customer_id = p_customer_id
            and r.status in ('open', 'approved') and o.id = any(r.held_order_ids)))) then v_reason := 'not_new_customer';
    elsif p.audience = 'new_customers' and v_reward_reason is not null then v_reason := v_reward_reason;
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null or v_verified is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified)) >= p.usage_limit_per_customer then
      v_reason := 'usage_limit_customer';
    else
      if p.type <> 'free_delivery' then
        select coalesce(array_agg(k - 1 order by k), '{}') into v_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_covers(p, v_products[k], v_menu[k]);
      end if;
      if p.type <> 'free_delivery' and cardinality(v_lines) = 0 then v_reason := 'no_eligible_items';
      elsif p_subtotal_cents < p.min_order_cents then v_reason := 'min_order'; v_missing := p.min_order_cents - p_subtotal_cents;
      elsif p.type = 'free_delivery' and p_delivery_fee_cents <= 0 then v_reason := 'no_delivery_fee';
      elsif p.type in ('buy_x_get_y', 'free_product') then
        -- The reward pieces: lines of the reward targets (no loyalty reward, not free already); the customer's choice
        -- counts for free_product only, and only when it is a reward product in the cart.
        select coalesce(array_agg(k - 1 order by k), '{}') into v_reward_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_targets_cover(p, v_products[k], v_menu[k], 'reward');
        if p.type = 'free_product' and jsonb_typeof(p_reward_choices -> p.id::text) = 'string' then
          select x.id into v_choice from public.products x
          where x.tenant_id = p_tenant_id and x.id = (p_reward_choices ->> p.id::text)::uuid
            and exists (select 1 from unnest(v_reward_lines) r where v_products[r + 1] = x.id);
        end if;
        v_units := public.promotion_reward_units(p.type, p.buy_quantity, p.get_quantity, p.repeatable, v_lines, v_reward_lines,
          v_prices, v_quantities, v_products, v_choice);
        v_reason := v_units ->> 'reason';
        -- listed: what rewards shows when the offer is not in the winning choice; in it, the hand-out decides (below).
        if v_reason is null or v_reason = 'reward_missing' then
          v_rewards := v_rewards || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
            'code', case when v_code_id is not null then v_code end, 'type', p.type, 'percent', p.reward_percent, 'quantity', p.get_quantity,
            'missingQuantity', (v_units ->> 'missingQuantity')::integer, 'chosenProductId', v_choice, 'applied', false,
            'products', public.promotion_reward_products(p), 'listed', p.type = 'free_product' or v_reason = 'reward_missing'));
        end if;
      end if;
    end if;
    v_c := jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label, 'code', case when v_code_id is not null then v_code end,
      'codeId', v_code_id, 'type', p.type, 'percent', coalesce(p.percent, p.reward_percent), 'amountCents', p.amount_cents, 'combinable', p.is_combinable,
      'lines', to_jsonb(v_lines), 'rewardUnits', coalesce((v_units ->> 'units')::integer, 0), 'rewardLines', coalesce(v_units -> 'lines', '[]'::jsonb),
      'buyQuantity', p.buy_quantity, 'getQuantity', p.get_quantity, 'repeatable', p.repeatable, 'rewardIndexes', to_jsonb(v_reward_lines), 'choice', v_choice);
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

  -- The choices: each non-combinable promotion alone, all combinable ones together (automatic ones first, then the
  -- coupon, as in the pipeline), and, when one of them is not combinable, all buy_x_get_y and free_product offers
  -- together: each offer is self-contained and applies whenever its own condition is met (promotion_hand_out). The one
  -- with the largest discount wins; on a tie the one with the coupon, then the one with the highest priority of its
  -- automatic promotions, then the earlier choice (the non-combinable buy_x_get_y and free_product offers alone come
  -- last, so on a tie the offers together win).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' not in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where (value ->> 'combinable')::boolean;
  if v_set is not null then v_options := v_options || jsonb_build_array(v_set); end if;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where value ->> 'type' in ('buy_x_get_y', 'free_product');
  if v_set is not null and exists (select 1 from jsonb_array_elements(v_set) c where not (c ->> 'combinable')::boolean) then
    v_options := v_options || jsonb_build_array(v_set);
  end if;
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  for v_set in select value from jsonb_array_elements(v_options) loop
    select coalesce(max(a.priority), -1) into v_priority from jsonb_array_elements(v_set) m
    join public.promotions a on a.tenant_id = p_tenant_id and a.id = (m ->> 'promotionId')::uuid
    where m ->> 'source' = 'automatic';
    v_set := public.promotion_hand_out(v_set, v_prices, v_quantities, v_products);
    v_result := public.cart_promotions_apply(v_set, v_totals, p_delivery_fee_cents) || jsonb_build_object('set', v_set, 'priority', v_priority);
    if v_best is null or (v_result ->> 'valueCents')::integer > (v_best ->> 'valueCents')::integer
       or ((v_result ->> 'valueCents')::integer = (v_best ->> 'valueCents')::integer
           and ((v_result ->> 'hasCoupon')::boolean and not (v_best ->> 'hasCoupon')::boolean
             or ((v_result ->> 'hasCoupon')::boolean = (v_best ->> 'hasCoupon')::boolean
               and (v_result ->> 'priority')::integer > (v_best ->> 'priority')::integer))) then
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
  -- The rewards: an offer of the winning choice as the hand-out left it (a buy_x_get_y that lost its reward piece to
  -- another offer asks for one more; a free product says how many are still missing); any other as on its own.
  select coalesce(jsonb_agg((r - 'listed') || jsonb_build_object('applied', exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d
      where d -> 'promotionId' = r -> 'promotionId'), 'missingQuantity', coalesce((h ->> 'missingQuantity')::integer, (r ->> 'missingQuantity')::integer))
    order by n) filter (where case when h is null then (r ->> 'listed')::boolean else r ->> 'type' = 'free_product' or h ->> 'reason' = 'reward_missing' end), '[]'::jsonb)
  into v_rewards from jsonb_array_elements(v_rewards) with ordinality x(r, n)
  left join lateral (select m -> 'handOut' h from jsonb_array_elements(coalesce(v_best -> 'set', '[]'::jsonb)) m
    where m -> 'promotionId' = r -> 'promotionId') y on true;

  select coalesce(jsonb_agg(to_jsonb(coalesce((v_best -> 'lineDiscounts' ->> (k - 1))::integer, 0)) order by k), '[]'::jsonb) into v_line_discounts
  from generate_series(1, v_n) k;
  return jsonb_build_object('discounts', v_best -> 'discounts', 'lineDiscounts', v_line_discounts,
    'discountCents', (select coalesce(sum(value::integer), 0) from jsonb_array_elements_text(v_line_discounts)),
    'deliveryDiscountCents', (v_best ->> 'deliveryDiscountCents')::integer, 'coupon', v_coupon, 'notApplied', v_not_applied,
    'rewards', v_rewards);
end $$;

revoke all on function public.cart_promotions(uuid, uuid, jsonb, text, text, jsonb, integer, integer, jsonb) from public, anon, authenticated;
