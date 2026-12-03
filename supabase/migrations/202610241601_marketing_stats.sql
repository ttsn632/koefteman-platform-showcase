-- Marketing statistics (plan E2, docs/MARKETING_STATISTIKEN.md): Marketing -> Statistiken. One read-only RPC for owners
-- and admins with the numbers of a date range: revenue and discount per promotion, coupon redemptions per code and
-- upselling (shown, accepted, extra revenue). No new tables and no change to the price run.
-- * Range: p_from .. p_to, whole calendar days in the tenant's time zone (tenants.timezone), at most 366 days.
-- * An order counts like a use of a promotion (get_promotions_v1, the limits): created in the range, neither cancelled
--   nor refunded and its payment has not failed (a pending online payment still counts). The numbers per promotion are
--   therefore the uses the Aktionen / Coupons page shows, cut to the range.
-- * Revenue (Umsatz) is the order total after all discounts (orders.total_cents). An order with two promotions counts
--   for both of them; the totals count it once.
-- * Upselling counts the suggestions shown in the range and, of those, the ones taken with their extra revenue (the
--   numbers of get_upsell_rules_v1, cut to the range).
-- * No customer data. Buy-X-get-Y promotions (202610241301) are promotion rows like any other. Referral funnel and
--   couponUses vs referral rewards: 202610251001_marketing_stats_referrals.sql (docs/MARKETING_STATISTIKEN.md).

create index upsell_impressions_tenant_shown_idx on public.upsell_impressions(tenant_id, shown_at);

-- ---------------------------------------------------------------------------------------------
-- get_marketing_stats_v1(tenant, from, to): {"range": {"from", "to", "timeZone"},
--   "totals": {"orders", "revenueCents", "discountedOrders", "discountedRevenueCents", "uses", "couponUses",
--     "discountCents" (goods and delivery), "deliveryDiscountCents"},
--   "promotions": [{"promotionId", "name", "publicLabel", "trigger", "type", "isActive", "uses", "revenueCents",
--     "discountCents", "deliveryDiscountCents"}] (promotions used in the range, most uses first),
--   "coupons": [{"codeId", "code", "promotionId", "promotionName", "uses", "revenueCents", "discountCents"}] (codes used
--     in the range, most uses first),
--   "upselling": {"shown", "accepted", "extraCents", "rules": [{"ruleId", "name", "step", "isActive", "shown", "accepted",
--     "extraCents"}]} (rules shown in the range, in the order of the upselling page)}.
-- Refusals: 'invalid range' (22023: a date missing, from after to, more than 366 days), role 42501.
-- ---------------------------------------------------------------------------------------------
create function public.get_marketing_stats_v1(p_tenant_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_start timestamptz; v_end timestamptz; v_result jsonb;
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 365 then
    raise exception 'invalid range' using errcode = '22023';
  end if;
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;

  with counted as (
    select o.id, o.total_cents from public.orders o
    where o.tenant_id = p_tenant_id and o.created_at >= v_start and o.created_at < v_end
      and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
  ), uses as (
    select r.promotion_id, r.coupon_code_id, r.order_id, r.source, r.discount_cents, r.delivery_discount_cents, c.total_cents
    from public.promotion_redemptions r join counted c on c.id = r.order_id
    where r.tenant_id = p_tenant_id
  ), discounted as (
    select distinct order_id from uses
  ), shown as (
    select i.rule_id, i.accepted_at, i.extra_cents from public.upsell_impressions i
    where i.tenant_id = p_tenant_id and i.shown_at >= v_start and i.shown_at < v_end
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'timeZone', v_tz),
    'totals', (select jsonb_build_object('orders', count(*), 'revenueCents', coalesce(sum(c.total_cents), 0),
        'discountedOrders', count(*) filter (where d.order_id is not null),
        'discountedRevenueCents', coalesce(sum(c.total_cents) filter (where d.order_id is not null), 0),
        'uses', (select count(*) from uses), 'couponUses', (select count(*) from uses where source = 'coupon'),
        'discountCents', (select coalesce(sum(discount_cents + delivery_discount_cents), 0) from uses),
        'deliveryDiscountCents', (select coalesce(sum(delivery_discount_cents), 0) from uses))
      from counted c left join discounted d on d.order_id = c.id),
    'promotions', coalesce((select jsonb_agg(jsonb_build_object('promotionId', p.id, 'name', p.name, 'publicLabel', p.public_label,
          'trigger', p.trigger, 'type', p.type, 'isActive', p.is_active, 'uses', s.uses, 'revenueCents', s.revenue_cents,
          'discountCents', s.discount_cents, 'deliveryDiscountCents', s.delivery_discount_cents)
        order by s.uses desc, s.discount_cents desc, p.name, p.id)
      from (select promotion_id, count(*) uses, sum(total_cents) revenue_cents, sum(discount_cents + delivery_discount_cents) discount_cents,
          sum(delivery_discount_cents) delivery_discount_cents from uses group by promotion_id) s
      join public.promotions p on p.tenant_id = p_tenant_id and p.id = s.promotion_id), '[]'::jsonb),
    'coupons', coalesce((select jsonb_agg(jsonb_build_object('codeId', k.id, 'code', k.code, 'promotionId', p.id, 'promotionName', p.name,
          'uses', s.uses, 'revenueCents', s.revenue_cents, 'discountCents', s.discount_cents)
        order by s.uses desc, s.discount_cents desc, k.code)
      from (select coupon_code_id, count(*) uses, sum(total_cents) revenue_cents, sum(discount_cents + delivery_discount_cents) discount_cents
          from uses where coupon_code_id is not null group by coupon_code_id) s
      join public.coupon_codes k on k.tenant_id = p_tenant_id and k.id = s.coupon_code_id
      join public.promotions p on p.tenant_id = p_tenant_id and p.id = k.promotion_id), '[]'::jsonb),
    'upselling', (select jsonb_build_object('shown', count(*), 'accepted', count(accepted_at), 'extraCents', coalesce(sum(extra_cents), 0),
        'rules', coalesce((select jsonb_agg(jsonb_build_object('ruleId', r.id, 'name', r.name, 'step', r.step, 'isActive', r.is_active,
              'shown', s.shown, 'accepted', s.accepted, 'extraCents', s.extra_cents)
            order by array_position(array['product','add','cart','checkout'], r.step), s.shown desc, r.name, r.id)
          from (select rule_id, count(*) shown, count(accepted_at) accepted, coalesce(sum(extra_cents), 0) extra_cents from shown group by rule_id) s
          join public.upsell_rules r on r.tenant_id = p_tenant_id and r.id = s.rule_id), '[]'::jsonb))
      from shown)
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_marketing_stats_v1(uuid, date, date) from public, anon;
grant execute on function public.get_marketing_stats_v1(uuid, date, date) to authenticated;
