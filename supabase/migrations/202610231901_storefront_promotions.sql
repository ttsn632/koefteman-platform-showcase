-- Offers in the shop (plan B4, docs/AKTIONEN_COUPONS.md "Angebote im Shop (B4)"): the carousel on the start page, the page
-- "Angebote" and the countdown of time-limited offers read the restaurant's running automatic promotions here.
-- * get_storefront_promotions_v1(tenant): public, read-only. Only automatic promotions (a coupon stays secret until its
--   code is entered) of an active tenant that are active, inside their time window and whose total usage limit is not
--   used up (counted as in cart_promotions). Never the internal name, codes, limits or redemptions.
-- * The shop shows these rules as the restaurant set them (label, value, minimum order, end); what a cart gets, and
--   the gap to the next minimum ("Noch 3,50 € bis ..."), comes from quote_cart_v1 (notApplied, reason min_order).
-- * now: the server's time, so the countdown does not depend on the device's clock.

-- ---------------------------------------------------------------------------------------------
-- {"now", "promotions": [{"id", "label", "type", "percent", "amountCents", "minOrderCents", "startsAt", "endsAt",
--   "orderTypes", "newCustomersOnly", "bundleRule", "includes": [{"kind" (category | product), "name"}],
--   "excludes": [...]}]}, the soonest end first, then the oldest. includes empty: every product (menus per bundleRule).
-- ---------------------------------------------------------------------------------------------
create function public.get_storefront_promotions_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('now', now(), 'promotions', coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'label', p.public_label, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents,
      'minOrderCents', p.min_order_cents, 'startsAt', p.starts_at, 'endsAt', p.ends_at, 'orderTypes', to_jsonb(p.order_types),
      'newCustomersOnly', p.audience = 'new_customers', 'bundleRule', p.bundle_rule,
      'includes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and not t.exclude), '[]'::jsonb),
      'excludes', coalesce((select jsonb_agg(jsonb_build_object('kind', case when t.product_id is null then 'category' else 'product' end,
          'name', coalesce(pr.name, c.name)) order by coalesce(pr.name, c.name))
        from public.promotion_targets t
        left join public.products pr on pr.tenant_id = t.tenant_id and pr.id = t.product_id
        left join public.categories c on c.tenant_id = t.tenant_id and c.id = t.category_id
        where t.tenant_id = p.tenant_id and t.promotion_id = p.id and t.exclude), '[]'::jsonb))
    order by p.ends_at nulls last, p.created_at, p.id), '[]'::jsonb))
  from public.promotions p
  join public.tenants tn on tn.id = p.tenant_id and tn.is_active
  where p.tenant_id = p_tenant_id and p.is_active and p.trigger = 'automatic'
    and (p.starts_at is null or p.starts_at <= now()) and (p.ends_at is null or p.ends_at > now())
    and (p.usage_limit_total is null or (select count(*) from public.promotion_redemptions r
      join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
      where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled'
        and o.payment_status not in ('refunded', 'failed')) < p.usage_limit_total)
$$;
comment on function public.get_storefront_promotions_v1(uuid) is
  'The shop''s offers: running automatic promotions of an active tenant (no coupons, no internal name, no limits).';
revoke all on function public.get_storefront_promotions_v1(uuid) from public, anon, authenticated;
grant execute on function public.get_storefront_promotions_v1(uuid) to anon, authenticated, service_role;
