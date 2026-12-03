-- Loyalty status (202610192131): the reward and qualifying products also carry their category name and gross price,
-- so the shop can tell products with the same name apart in the stamp-card rule (docs/TREUEPROGRAMM.md). Same
-- signature, grants and counting; only the product objects gain categoryName and priceCents. No data changes.
create or replace function public.get_loyalty_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is not null then
    select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  return jsonb_build_object('signedIn', auth.uid() is not null, 'cards', coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'stampsRequired', c.stamps_required,
        'stamps', s.stamps,
        'rewardAvailable', s.stamps >= c.stamps_required and rp.is_available,
        'rewardProduct', jsonb_build_object('id', rp.id, 'name', rp.name, 'available', rp.is_available,
          'categoryName', rc.name, 'priceCents', coalesce(rp.selling_price_gross_cents, rp.price_cents)),
        'qualifyingProducts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name,
            'categoryName', pc.name, 'priceCents', coalesce(p.selling_price_gross_cents, p.price_cents)) order by p.sort_order, p.name), '[]'::jsonb)
          from public.loyalty_stamp_card_products cp join public.products p on p.id = cp.product_id and p.tenant_id = cp.tenant_id
          left join public.categories pc on pc.id = p.category_id and pc.tenant_id = p.tenant_id
          where cp.card_id = c.id))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c
    join public.tenants t on t.id = c.tenant_id and t.is_active
    join public.products rp on rp.id = c.reward_product_id and rp.tenant_id = c.tenant_id
    left join public.categories rc on rc.id = rp.category_id and rc.tenant_id = rp.tenant_id
    cross join lateral (select case when v_customer is null then 0
      else greatest(public.loyalty_card_stamps(c, v_customer), 0) end as stamps) s
    where c.tenant_id = p_tenant_id and c.is_active), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_status_v1(uuid) from public;
grant execute on function public.get_loyalty_status_v1(uuid) to anon, authenticated;
