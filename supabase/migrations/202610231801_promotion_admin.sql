-- Admin for promotions and coupons (plan B3, docs/AKTIONEN_COUPONS.md): Marketing -> Aktionen / Coupons. Owners and
-- admins create, edit, switch on and off and delete promotions (202610231501) and their coupon codes, and see the
-- uses. No new tables and no change to the price run: these RPCs are the only write path for members, the tables
-- stay read-only for them (RLS) and written by the service role otherwise.
-- * get_promotions_v1(tenant): every promotion with its filters, codes and uses (counting uses as in cart_promotions).
-- * save_promotion_v1(tenant, promotion, source): create or change a promotion with its filters (replaced as a set).
-- * set_promotion_active_v1(tenant, promotion, active, source): switch a promotion on or off.
-- * delete_promotion_v1(tenant, promotion, source): only an unused promotion (orders keep what they got).
-- * save_coupon_code_v1 / delete_coupon_code_v1: the codes of a coupon promotion.
-- * list_promotion_redemptions_v1(tenant, promotion, limit, offset): the usage list, newest first.
-- Every change is audited in tenant_admin_audit_events (promotion.created|updated|deleted,
-- coupon_code.created|updated|deleted); a save without a change writes nothing. The admin, an API client and an AI use
-- the same calls.

-- ---------------------------------------------------------------------------------------------
-- Snapshots as the audit trail and the admin show them.
-- ---------------------------------------------------------------------------------------------
create function public.promotion_snapshot(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', p.name, 'publicLabel', p.public_label, 'trigger', p.trigger, 'type', p.type,
    'percent', p.percent, 'amountCents', p.amount_cents, 'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at,
    'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types), 'audience', p.audience, 'newCustomerDays', p.new_customer_days,
    'bundleRule', p.bundle_rule, 'isCombinable', p.is_combinable, 'usageLimitTotal', p.usage_limit_total,
    'usageLimitPerCustomer', p.usage_limit_per_customer, 'isActive', p.is_active,
    'targets', coalesce((select jsonb_agg(jsonb_build_object('productId', t.product_id, 'categoryId', t.category_id, 'exclude', t.exclude)
      order by t.exclude, t.product_id nulls last, t.category_id) from public.promotion_targets t
      where t.tenant_id = p.tenant_id and t.promotion_id = p.id), '[]'::jsonb))
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.promotion_snapshot(uuid) from public, anon, authenticated;

create function public.coupon_code_snapshot(p_code_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('promotionId', c.promotion_id, 'code', c.code, 'maxUses', c.max_uses, 'isActive', c.is_active)
  from public.coupon_codes c where c.id = p_code_id
$$;
revoke all on function public.coupon_code_snapshot(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- get_promotions_v1(tenant): {"canEdit", "promotions": [snapshot + {"id", "createdAt", "updatedAt", "uses",
-- "discountCents", "deletable", "codes": [{"id", "code", "maxUses", "isActive", "uses", "deletable", "createdAt"}]}]},
-- newest first. uses and discountCents (goods and delivery) count the redemptions whose order is neither cancelled nor
-- refunded and whose payment has not failed, the same uses the limits count. deletable is true while no redemption
-- row exists at all (any order status), the rule delete_promotion_v1 / delete_coupon_code_v1 apply.
-- ---------------------------------------------------------------------------------------------
create function public.get_promotions_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'promotions', coalesce((
      select jsonb_agg(public.promotion_snapshot(p.id) || jsonb_build_object('id', p.id, 'createdAt', p.created_at,
          'updatedAt', p.updated_at, 'uses', u.uses, 'discountCents', u.discount_cents,
          'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = p.tenant_id and r.promotion_id = p.id),
          'codes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'maxUses', c.max_uses,
              'isActive', c.is_active, 'createdAt', c.created_at,
              'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id),
              'uses', (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
                where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
            order by c.created_at, c.code) from public.coupon_codes c where c.tenant_id = p.tenant_id and c.promotion_id = p.id), '[]'::jsonb))
        order by p.created_at desc, p.id)
      from public.promotions p
      cross join lateral (select count(*) uses, coalesce(sum(r.discount_cents + r.delivery_discount_cents), 0) discount_cents
        from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
        where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) u
      where p.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.get_promotions_v1(uuid) from public, anon;
grant execute on function public.get_promotions_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- save_promotion_v1(tenant, promotion, source). p_promotion: {"id" (null = new), "name", "publicLabel", "trigger"
-- (automatic | coupon), "type" (percent_off | amount_off | free_delivery), "percent", "amountCents", "minOrderCents",
-- "startsAt", "endsAt" (ISO time or null), "orderTypes" (pickup, delivery), "audience" (all | new_customers),
-- "newCustomerDays", "bundleRule" (exclude | include | only), "isCombinable", "usageLimitTotal", "usageLimitPerCustomer",
-- "isActive", "targets": [{"productId" or "categoryId", "exclude"}] (at most 100; none = every line; a menu is a
-- product)}. Rules of the promotions table, plus: free delivery needs delivery among the order types and has no
-- filters; a coupon promotion with codes stays a coupon. At most 200 promotions per tenant.
-- Refusals: 'invalid promotion', 'unknown product', 'unknown category', 'promotion has codes' (22023), 'too many
-- promotions' (23514), 'promotion not found' (P0002), role 42501. Returns get_promotions_v1 || {"savedId"}.
-- ---------------------------------------------------------------------------------------------
create function public.save_promotion_v1(p_tenant_id uuid, p_promotion jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_promotion; v_id uuid; v_name text; v_label text; v_trigger text; v_type text;
  v_percent numeric; v_amount numeric; v_min numeric; v_starts timestamptz; v_ends timestamptz; v_order_types text[];
  v_audience text; v_days numeric; v_bundle text; v_total numeric; v_customer numeric; v_targets jsonb := '[]'::jsonb;
  t jsonb; v_product uuid; v_category uuid; v_before jsonb; v_after jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('id','name','publicLabel','trigger','type','percent','amountCents',
       'minOrderCents','startsAt','endsAt','orderTypes','audience','newCustomerDays','bundleRule','isCombinable','usageLimitTotal',
       'usageLimitPerCustomer','isActive','targets'))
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
     or coalesce(jsonb_typeof(j -> 'targets'), 'null') not in ('null','array') then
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
  select coalesce(array_agg(o order by array_position(array['pickup','delivery'], o)), '{}') into v_order_types
  from (select distinct value o from jsonb_array_elements_text(j -> 'orderTypes')) x;
  if length(v_name) not between 1 and 120 or length(v_label) not between 1 and 80
     or v_trigger not in ('automatic','coupon') or v_type not in ('percent_off','amount_off','free_delivery')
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
     or (v_type = 'free_delivery' and jsonb_array_length(coalesce(j -> 'targets', '[]'::jsonb)) > 0) then
    raise exception 'invalid promotion' using errcode = '22023';
  end if;
  -- Filters: one product or one category each, each at most once.
  for t in select value from jsonb_array_elements(coalesce(j -> 'targets', '[]'::jsonb)) loop
    if jsonb_typeof(t) <> 'object' or exists (select 1 from jsonb_object_keys(t) k where k not in ('productId','categoryId','exclude'))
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
    if num_nonnulls(v_product, v_category) <> 1
       or exists (select 1 from jsonb_array_elements(v_targets) e where e ->> 'productId' is not distinct from v_product::text
         and e ->> 'categoryId' is not distinct from v_category::text) then
      raise exception 'invalid promotion' using errcode = '22023';
    end if;
    if v_product is not null and not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_product) then
      raise exception 'unknown product' using errcode = '22023';
    end if;
    if v_category is not null and not exists (select 1 from public.categories where tenant_id = p_tenant_id and id = v_category) then
      raise exception 'unknown category' using errcode = '22023';
    end if;
    v_targets := v_targets || jsonb_build_array(jsonb_build_object('productId', v_product, 'categoryId', v_category, 'exclude', t -> 'exclude'));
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
      usage_limit_total = v_total, usage_limit_per_customer = v_customer, is_active = (j ->> 'isActive')::boolean
    where id = v_id;
    delete from public.promotion_targets where tenant_id = p_tenant_id and promotion_id = v_id;
  else
    if (select count(*) from public.promotions where tenant_id = p_tenant_id) >= 200 then
      raise exception 'too many promotions' using errcode = '23514';
    end if;
    insert into public.promotions(tenant_id, name, public_label, trigger, type, percent, amount_cents, min_order_cents, starts_at, ends_at,
      order_types, audience, new_customer_days, bundle_rule, is_combinable, usage_limit_total, usage_limit_per_customer, is_active)
    values (p_tenant_id, v_name, v_label, v_trigger, v_type, v_percent, v_amount, v_min, v_starts, v_ends, v_order_types, v_audience,
      v_days, v_bundle, (j ->> 'isCombinable')::boolean, v_total, v_customer, (j ->> 'isActive')::boolean)
    returning id into v_id;
  end if;
  insert into public.promotion_targets(tenant_id, promotion_id, product_id, category_id, exclude)
  select p_tenant_id, v_id, (e ->> 'productId')::uuid, (e ->> 'categoryId')::uuid, (e ->> 'exclude')::boolean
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

-- Switches a promotion on or off (a coupon promotion with all its codes). Returns get_promotions_v1.
create function public.set_promotion_active_v1(p_tenant_id uuid, p_promotion_id uuid, p_active boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_active is null then raise exception 'invalid promotion' using errcode = '22023'; end if;
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  v_before := public.promotion_snapshot(p_promotion_id);
  if (v_before ->> 'isActive')::boolean is distinct from p_active then
    update public.promotions set is_active = p_active, updated_at = now() where id = p_promotion_id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'promotion.updated', p_promotion_id::text, v_before, public.promotion_snapshot(p_promotion_id));
  end if;
  return public.get_promotions_v1(p_tenant_id);
end $$;
revoke all on function public.set_promotion_active_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.set_promotion_active_v1(uuid, uuid, boolean, text) to authenticated;

-- Removes a promotion that no order used, with its filters and codes. A used one stays (orders keep their label and
-- amounts; switch it off instead): 'promotion in use' (23503). Returns get_promotions_v1.
create function public.delete_promotion_v1(p_tenant_id uuid, p_promotion_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and promotion_id = p_promotion_id) then
    raise exception 'promotion in use' using errcode = '23503';
  end if;
  v_before := public.promotion_snapshot(p_promotion_id) || jsonb_build_object('codes', coalesce((select jsonb_agg(code order by code)
    from public.coupon_codes where tenant_id = p_tenant_id and promotion_id = p_promotion_id), '[]'::jsonb));
  delete from public.promotions where id = p_promotion_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'promotion.deleted', p_promotion_id::text, v_before, null);
  return public.get_promotions_v1(p_tenant_id);
end $$;
revoke all on function public.delete_promotion_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_promotion_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- save_coupon_code_v1(tenant, code, source). p_code: {"id" (null = new), "promotionId" (required for a new code; a
-- code stays with its promotion), "code" (stored upper case without spaces: 3 to 40 of A-Z, 0-9, _ and -, starting with
-- a letter or digit), "maxUses" (null = no limit of its own), "isActive"}. A used code keeps its text. At most 1000
-- codes per tenant. Refusals: 'invalid coupon code', 'not a coupon promotion' (22023), 'coupon code taken' (23505),
-- 'coupon code in use' (23503), 'too many coupon codes' (23514), 'promotion not found', 'coupon code not found'
-- (P0002), role 42501. Returns get_promotions_v1 || {"savedId"}.
-- ---------------------------------------------------------------------------------------------
create function public.save_coupon_code_v1(p_tenant_id uuid, p_code jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_promotion uuid; v_code text; v_max numeric; v_before jsonb; v_after jsonb; v_row public.coupon_codes;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_code is null or jsonb_typeof(p_code) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_code) k where k not in ('id','promotionId','code','maxUses','isActive'))
     or coalesce(jsonb_typeof(p_code -> 'id'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_code -> 'promotionId'), 'null') not in ('null','string')
     or jsonb_typeof(p_code -> 'code') is distinct from 'string'
     or coalesce(jsonb_typeof(p_code -> 'maxUses'), 'null') not in ('null','number')
     or jsonb_typeof(p_code -> 'isActive') is distinct from 'boolean' then
    raise exception 'invalid coupon code' using errcode = '22023';
  end if;
  begin
    v_id := (p_code ->> 'id')::uuid;
    v_promotion := (p_code ->> 'promotionId')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid coupon code' using errcode = '22023';
  end;
  v_code := public.normalize_coupon_code(p_code ->> 'code');
  v_max := (p_code ->> 'maxUses')::numeric;
  if v_code is null or v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'
     or (v_max is not null and (v_max <> trunc(v_max) or v_max not between 1 and 10000000))
     or (v_id is null and v_promotion is null) then
    raise exception 'invalid coupon code' using errcode = '22023';
  end if;
  -- Serializes the code writes of a tenant (code limit, unique codes).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    select * into v_row from public.coupon_codes where id = v_id and tenant_id = p_tenant_id for update;
    if v_row.id is null or (v_promotion is not null and v_promotion <> v_row.promotion_id) then
      raise exception 'coupon code not found' using errcode = 'P0002';
    end if;
    v_promotion := v_row.promotion_id;
  end if;
  perform 1 from public.promotions where id = v_promotion and tenant_id = p_tenant_id;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.promotions where id = v_promotion and tenant_id = p_tenant_id and trigger = 'coupon') then
    raise exception 'not a coupon promotion' using errcode = '22023';
  end if;
  if exists (select 1 from public.coupon_codes where tenant_id = p_tenant_id and code = v_code and id is distinct from v_id) then
    raise exception 'coupon code taken' using errcode = '23505';
  end if;
  if v_id is not null then
    if v_code <> v_row.code and exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and coupon_code_id = v_id) then
      raise exception 'coupon code in use' using errcode = '23503';
    end if;
    v_before := public.coupon_code_snapshot(v_id);
    update public.coupon_codes set code = v_code, max_uses = v_max, is_active = (p_code ->> 'isActive')::boolean where id = v_id;
  else
    if (select count(*) from public.coupon_codes where tenant_id = p_tenant_id) >= 1000 then
      raise exception 'too many coupon codes' using errcode = '23514';
    end if;
    insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses, is_active)
    values (p_tenant_id, v_promotion, v_code, v_max, (p_code ->> 'isActive')::boolean)
    returning id into v_id;
  end if;
  v_after := public.coupon_code_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'coupon_code.created' else 'coupon_code.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_promotions_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_coupon_code_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_coupon_code_v1(uuid, jsonb, text) to authenticated;

-- Removes a code no order used; a used one stays (switch it off instead): 'coupon code in use' (23503). Returns
-- get_promotions_v1.
create function public.delete_coupon_code_v1(p_tenant_id uuid, p_code_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.coupon_codes where id = p_code_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'coupon code not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and coupon_code_id = p_code_id) then
    raise exception 'coupon code in use' using errcode = '23503';
  end if;
  v_before := public.coupon_code_snapshot(p_code_id);
  delete from public.coupon_codes where id = p_code_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'coupon_code.deleted', p_code_id::text, v_before, null);
  return public.get_promotions_v1(p_tenant_id);
end $$;
revoke all on function public.delete_coupon_code_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_coupon_code_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- list_promotion_redemptions_v1(tenant, promotion or null for all, limit 1..200, offset): the usage list, newest
-- first: {"redemptions": [{"id", "createdAt", "promotionId", "label", "code", "source", "type", "discountCents",
-- "deliveryDiscountCents", "orderId", "orderNumber", "orderType", "orderStatus", "paymentStatus", "orderTotalCents",
-- "counts" (the use counts for the limits: order neither cancelled nor refunded, payment not failed)}], "hasMore"}.
-- Label, code and type as the order got them. No customer data; the order opens in the admin's order view.
-- ---------------------------------------------------------------------------------------------
create function public.list_promotion_redemptions_v1(p_tenant_id uuid, p_promotion_id uuid default null, p_limit integer default 50,
  p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rows jsonb;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.row order by x.n), '[]'::jsonb) into v_rows from (
    select row_number() over (order by r.created_at desc, r.id) n, jsonb_build_object('id', r.id, 'createdAt', r.created_at,
      'promotionId', r.promotion_id, 'label', r.label, 'code', r.code, 'source', r.source, 'type', r.promotion_type,
      'discountCents', r.discount_cents, 'deliveryDiscountCents', r.delivery_discount_cents, 'orderId', o.id,
      'orderNumber', o.order_number, 'orderType', o.order_type, 'orderStatus', o.status, 'paymentStatus', o.payment_status,
      'orderTotalCents', o.total_cents, 'counts', o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) row
    from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id and (p_promotion_id is null or r.promotion_id = p_promotion_id)
    order by r.created_at desc, r.id limit p_limit + 1 offset p_offset) x;
  return jsonb_build_object('redemptions', coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(v_rows) with ordinality e(value, n)
      where n <= p_limit), '[]'::jsonb),
    'hasMore', jsonb_array_length(v_rows) > p_limit);
end $$;
revoke all on function public.list_promotion_redemptions_v1(uuid, uuid, integer, integer) from public, anon;
grant execute on function public.list_promotion_redemptions_v1(uuid, uuid, integer, integer) to authenticated;
