-- Marketing statistics referral funnel (plan E2 follow-up, docs/MARKETING_STATISTIKEN.md): extends
-- get_marketing_stats_v1 with a "referrals" key for the date range (claimed → qualified → rewarded) and reports
-- redemptions of personal referral reward codes (coupon_codes.is_referral_reward) with trigger "referral" in the
-- promotions list so Marketing → Statistiken can show them as Empfehlung. Referral reward codes stay out of the
-- coupons list and out of totals.couponUses (they belong to the funnel; couponUses ≡ sum of coupons[].uses).
-- No new tables; indexes support the range counts. Range and auth are unchanged (202610241601).

create index if not exists referrals_tenant_claimed_idx on public.referrals(tenant_id, claimed_at);
create index if not exists referrals_tenant_qualified_idx on public.referrals(tenant_id, qualified_at)
  where qualified_at is not null;
create index if not exists referral_reward_grants_tenant_created_idx
  on public.referral_reward_grants(tenant_id, created_at);

-- ---------------------------------------------------------------------------------------------
-- get_marketing_stats_v1(tenant, from, to): as in 202610241601, plus
--   "referrals": {"claimed", "pending", "qualified", "rewarded", "held", "rewardsRedeemed", "refused", "revoked",
--     "cancelled", "fraud"} (counts in the range; no names or contact data),
--   promotions[].trigger may be "referral" when the uses in the range are personal referral reward codes,
--   coupons and totals.couponUses omit is_referral_reward (rewardsRedeemed counts those uses).
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_marketing_stats_v1(p_tenant_id uuid, p_from date, p_to date) returns jsonb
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
    select r.promotion_id, r.coupon_code_id, r.order_id, r.source, r.discount_cents, r.delivery_discount_cents, c.total_cents,
      coalesce(k.is_referral_reward, false) as is_referral_reward
    from public.promotion_redemptions r
    join counted c on c.id = r.order_id
    left join public.coupon_codes k on k.tenant_id = p_tenant_id and k.id = r.coupon_code_id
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
        'uses', (select count(*) from uses), 'couponUses', (select count(*) from uses where source = 'coupon' and not is_referral_reward),
        'discountCents', (select coalesce(sum(discount_cents + delivery_discount_cents), 0) from uses),
        'deliveryDiscountCents', (select coalesce(sum(delivery_discount_cents), 0) from uses))
      from counted c left join discounted d on d.order_id = c.id),
    'promotions', coalesce((select jsonb_agg(jsonb_build_object('promotionId', p.id, 'name', p.name, 'publicLabel', p.public_label,
          'trigger', s.eff_trigger, 'type', p.type, 'isActive', p.is_active, 'uses', s.uses, 'revenueCents', s.revenue_cents,
          'discountCents', s.discount_cents, 'deliveryDiscountCents', s.delivery_discount_cents)
        order by s.uses desc, s.discount_cents desc, p.name, p.id, s.eff_trigger)
      from (select u.promotion_id,
          case when u.is_referral_reward then 'referral' else p.trigger end as eff_trigger,
          count(*) uses, sum(u.total_cents) revenue_cents,
          sum(u.discount_cents + u.delivery_discount_cents) discount_cents,
          sum(u.delivery_discount_cents) delivery_discount_cents
        from uses u
        join public.promotions p on p.tenant_id = p_tenant_id and p.id = u.promotion_id
        group by u.promotion_id, case when u.is_referral_reward then 'referral' else p.trigger end) s
      join public.promotions p on p.tenant_id = p_tenant_id and p.id = s.promotion_id), '[]'::jsonb),
    'coupons', coalesce((select jsonb_agg(jsonb_build_object('codeId', k.id, 'code', k.code, 'promotionId', p.id, 'promotionName', p.name,
          'uses', s.uses, 'revenueCents', s.revenue_cents, 'discountCents', s.discount_cents)
        order by s.uses desc, s.discount_cents desc, k.code)
      from (select coupon_code_id, count(*) uses, sum(total_cents) revenue_cents, sum(discount_cents + delivery_discount_cents) discount_cents
          from uses where coupon_code_id is not null and not is_referral_reward group by coupon_code_id) s
      join public.coupon_codes k on k.tenant_id = p_tenant_id and k.id = s.coupon_code_id
      join public.promotions p on p.tenant_id = p_tenant_id and p.id = k.promotion_id), '[]'::jsonb),
    'upselling', (select jsonb_build_object('shown', count(*), 'accepted', count(accepted_at), 'extraCents', coalesce(sum(extra_cents), 0),
        'rules', coalesce((select jsonb_agg(jsonb_build_object('ruleId', r.id, 'name', r.name, 'step', r.step, 'isActive', r.is_active,
              'shown', s.shown, 'accepted', s.accepted, 'extraCents', s.extra_cents)
            order by array_position(array['product','add','cart','checkout'], r.step), s.shown desc, r.name, r.id)
          from (select rule_id, count(*) shown, count(accepted_at) accepted, coalesce(sum(extra_cents), 0) extra_cents from shown group by rule_id) s
          join public.upsell_rules r on r.tenant_id = p_tenant_id and r.id = s.rule_id), '[]'::jsonb))
      from shown),
    'referrals', (select jsonb_build_object(
        'claimed', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.claimed_at >= v_start and r.claimed_at < v_end),
        'pending', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.claimed_at >= v_start and r.claimed_at < v_end and r.status = 'pending'),
        'qualified', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.qualified_at >= v_start and r.qualified_at < v_end),
        'rewarded', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.qualified_at >= v_start and r.qualified_at < v_end and r.status = 'rewarded'),
        'held', (select count(*) from public.referral_reward_grants g
          where g.tenant_id = p_tenant_id and g.created_at >= v_start and g.created_at < v_end and g.status = 'held'),
        'rewardsRedeemed', (select count(*) from uses where is_referral_reward),
        'refused', (select count(*) from public.referral_claim_refusals f
          where f.tenant_id = p_tenant_id and f.created_at >= v_start and f.created_at < v_end),
        'revoked', (select count(*) from public.referral_reward_grants g
          where g.tenant_id = p_tenant_id and g.revoked_at >= v_start and g.revoked_at < v_end),
        'cancelled', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.decided_at >= v_start and r.decided_at < v_end and r.decision = 'cancelled'),
        'fraud', (select count(*) from public.referrals r
          where r.tenant_id = p_tenant_id and r.decided_at >= v_start and r.decided_at < v_end and r.decision = 'fraud')))
  ) into v_result;
  return v_result;
end $$;
revoke all on function public.get_marketing_stats_v1(uuid, date, date) from public, anon;
grant execute on function public.get_marketing_stats_v1(uuid, date, date) to authenticated;
