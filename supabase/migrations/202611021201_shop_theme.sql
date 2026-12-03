-- Superadmin stage 1, ship C (docs/SHOP_DESIGN.md): the shop design of each business, chosen from presets defined in
-- code. Prepared migration ONLY. Never apply to production without review.
--
--   tenants.shop_theme                   'papier' (Köfteman's look, the default for every business) or 'mint' (white,
--                                        rounded). The shop reads it with the public storefront row (tenants_public_
--                                        storefront) and sets <html data-shop-theme>; apps/ordering/src/themes/*.css.
--                                        No colour editor and no free values: a new preset is new code plus a new value
--                                        in the check below.
--   platform_set_tenant_shop_theme_v1    the only writer: a platform admin at aal2 (is_platform_admin, ship A), audited
--                                        in platform_audit_events (source admin_ui) with the previous and the new value.
--   platform_tenants_v1                  the console's business list now also names each business's shopTheme.
--
-- Owners and admins do not get the column: their UPDATE grant on tenants stays the column list of
-- 202610101901_admin_authz_role_model.sql, which does not include shop_theme.

alter table public.tenants
  add column shop_theme text not null default 'papier',
  add constraint tenants_shop_theme_check check (shop_theme in ('papier', 'mint'));
comment on column public.tenants.shop_theme is
  'Design preset of the shop (papier, mint), defined in apps/ordering/src/themes. Written by platform_set_tenant_shop_theme_v1 only.';

-- {"id", "shopTheme"}; 42501 unless a platform admin at aal2, 22023 for an unknown preset, P0002 for an unknown business.
-- Setting the current value again changes nothing and writes no audit row.
create function public.platform_set_tenant_shop_theme_v1(p_tenant_id uuid, p_theme text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v_previous text; begin
  if p_theme is null or p_theme not in ('papier', 'mint') then
    raise exception 'unknown shop theme' using errcode = '22023';
  end if;
  select shop_theme into v_previous from public.tenants where id = p_tenant_id for update;
  if not found then raise exception 'business not found' using errcode = 'P0002'; end if;
  if v_previous is distinct from p_theme then
    update public.tenants set shop_theme = p_theme, updated_at = now() where id = p_tenant_id;
    insert into public.platform_audit_events(actor, source, action, previous, next)
    values (v_actor, 'admin_ui', 'platform.tenant_shop_theme_set',
      jsonb_build_object('tenantId', p_tenant_id, 'shopTheme', v_previous),
      jsonb_build_object('tenantId', p_tenant_id, 'shopTheme', p_theme));
  end if;
  return jsonb_build_object('id', p_tenant_id, 'shopTheme', p_theme);
end $$;
revoke all on function public.platform_set_tenant_shop_theme_v1(uuid, text) from public, anon;
grant execute on function public.platform_set_tenant_shop_theme_v1(uuid, text) to authenticated;

-- The console's business list (ship A) with the shop design.
create or replace function public.platform_tenants_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v jsonb; begin
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug, 'domain', t.domain,
    'isActive', t.is_active, 'createdAt', t.created_at, 'shopTheme', t.shop_theme) order by lower(t.name), t.id), '[]'::jsonb) into v
  from public.tenants t;
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.tenants_listed', jsonb_build_object('count', jsonb_array_length(v)));
  return v;
end $$;
