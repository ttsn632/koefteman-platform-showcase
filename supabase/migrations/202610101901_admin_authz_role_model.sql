-- Admin authorization: role model A (DEV-004 F-05/F-07, DEV-003 F-10).
-- Every member policy used to be `for all using (is_tenant_member(tenant_id))`, so kitchen and driver
-- accounts could change prices, delete orders, redirect the restaurant e-mail or rebind the payee, and
-- staff of a suspended tenant kept full write access. Policies are now per command:
--   owner, admin  everything (catalog, settings, integrations, e-mail settings, members, order deletion)
--   staff         orders (read, create, update), customers read, catalog availability
--   kitchen       own-tenant orders read, status and ETA
--   driver        delivery orders read, picked_up and delivered
--   suspended tenant (tenants.is_active = false): every role keeps read access, nothing can be written.
-- Members are only ever `authenticated`, so the new policies target that role and anon never evaluates
-- the helpers. Security-definer RPCs and the service role are not affected by RLS or by the guards below.

-- Caller's role in the tenant, regardless of tenant status; null for non-members.
create function public.tenant_member_role(p_tenant_id uuid) returns public.user_role
language sql stable security definer set search_path = public, pg_temp as $$
  select role from public.tenant_users where tenant_id = p_tenant_id and user_id = auth.uid();
$$;

-- Read gate: the caller holds one of p_roles in the tenant. Suspended tenants stay readable.
create function public.has_tenant_role(p_tenant_id uuid, p_roles public.user_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.tenant_member_role(p_tenant_id) = any(p_roles), false);
$$;

-- Write gate: the caller holds one of p_roles and the tenant is active (suspended tenants are read-only).
create function public.can_write_tenant(p_tenant_id uuid, p_roles public.user_role[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.has_tenant_role(p_tenant_id, p_roles)
     and exists (select 1 from public.tenants where id = p_tenant_id and is_active);
$$;

revoke all on function public.tenant_member_role(uuid) from public, anon;
revoke all on function public.has_tenant_role(uuid, public.user_role[]) from public, anon;
revoke all on function public.can_write_tenant(uuid, public.user_role[]) from public, anon;
grant execute on function public.tenant_member_role(uuid) to authenticated;
grant execute on function public.has_tenant_role(uuid, public.user_role[]) to authenticated;
grant execute on function public.can_write_tenant(uuid, public.user_role[]) to authenticated;

-- What the admin Worker and the admin UI ask before acting: who the caller is and which role they hold.
create function public.get_tenant_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'tenantId', p_tenant_id,
    'userId', auth.uid(),
    'role', public.tenant_member_role(p_tenant_id),
    'tenantActive', coalesce((select is_active from public.tenants where id = p_tenant_id), false));
$$;
revoke all on function public.get_tenant_access_v1(uuid) from public, anon;
grant execute on function public.get_tenant_access_v1(uuid) to authenticated;

-- Columns whose value differs between two row images. The column guards below run as the caller.
create function public.changed_columns(p_old jsonb, p_new jsonb) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(array_agg(n.key order by n.key), '{}') from jsonb_each(p_new) n where n.value is distinct from p_old -> n.key;
$$;
revoke all on function public.changed_columns(jsonb, jsonb) from public, anon;
grant execute on function public.changed_columns(jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tenant profile and membership
-- ---------------------------------------------------------------------------------------------
-- Owners and admins edit the restaurant profile. Slug, domain and suspension stay platform-managed.
create policy tenants_update_manager on public.tenants for update to authenticated
  using (public.can_write_tenant(id, '{owner,admin}')) with check (public.can_write_tenant(id, '{owner,admin}'));
revoke update on public.tenants from authenticated;
grant update (name, phone, email, address_line1, address_line2, postal_code, city, country_code, currency, timezone, updated_at)
  on public.tenants to authenticated;

-- Members see their own membership; owners and admins see the whole team. Writes go through the
-- member RPCs in 202610101902_admin_authz_integrations_members.sql only.
drop policy tenant_users_select_member on public.tenant_users;
create policy tenant_users_select_self_or_manager on public.tenant_users for select to authenticated
  using (user_id = auth.uid() or public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Catalog and restaurant settings: every member reads, owners and admins write.
-- ---------------------------------------------------------------------------------------------
drop policy categories_member_access on public.categories;
drop policy products_member_access on public.products;
drop policy product_options_member_access on public.product_options;
drop policy product_option_groups_member_access on public.product_option_groups;
drop policy product_option_group_items_member_access on public.product_option_group_items;
drop policy product_option_group_products_member_access on public.product_option_group_products;
drop policy product_external_mappings_member_access on public.product_external_mappings;
drop policy "Tenant members manage opening hours" on public.tenant_opening_hours;
drop policy "Tenant manage delivery settings" on public.tenant_delivery_settings;
drop policy "Tenant manage delivery zones" on public.tenant_delivery_zones;
drop policy "Tenant manage delivery zone postal codes" on public.tenant_delivery_zone_postal_codes;

do $$ declare t text; begin
  foreach t in array array['categories','products','product_options','product_option_groups','product_option_group_items',
    'product_option_group_products','product_external_mappings','tenant_opening_hours','tenant_delivery_settings',
    'tenant_delivery_zones','tenant_delivery_zone_postal_codes'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.is_tenant_member(tenant_id))', t || '_member_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_write_tenant(tenant_id, ''{owner,admin}''))', t || '_manager_insert', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_write_tenant(tenant_id, ''{owner,admin}''))', t || '_manager_delete', t);
    -- Staff may also update products and option items, limited to availability by the guard below.
    execute format('create policy %I on public.%I for update to authenticated using (public.can_write_tenant(tenant_id, %L)) with check (public.can_write_tenant(tenant_id, %L))',
      t || '_manager_update', t,
      case when t in ('products','product_option_group_items') then '{owner,admin,staff}' else '{owner,admin}' end,
      case when t in ('products','product_option_group_items') then '{owner,admin,staff}' else '{owner,admin}' end);
  end loop;
end $$;

-- Staff toggle availability ("ausverkauft") and nothing else on catalog rows. TG_ARGV lists the columns.
create function public.guard_staff_catalog_update() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon','authenticated') and public.tenant_member_role(old.tenant_id) = 'staff'
     and not public.changed_columns(to_jsonb(old), to_jsonb(new)) <@ tg_argv::text[] then
    raise exception 'staff may only change availability' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_staff_catalog_update() from public, anon, authenticated;
create trigger products_staff_update_guard before update on public.products
  for each row execute function public.guard_staff_catalog_update('is_available', 'updated_at');
create trigger product_option_group_items_staff_update_guard before update on public.product_option_group_items
  for each row execute function public.guard_staff_catalog_update('is_active');

-- ---------------------------------------------------------------------------------------------
-- Customers and payments: the order desk (owner, admin, staff) reads, owners and admins write.
-- Customers keep their own customers_self_* / customer_addresses_self_access policies.
-- ---------------------------------------------------------------------------------------------
drop policy customers_member_access on public.customers;
drop policy customer_addresses_member_access on public.customer_addresses;
drop policy payments_member_access on public.payments;

do $$ declare t text; begin
  foreach t in array array['customers','customer_addresses','payments'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.has_tenant_role(tenant_id, ''{owner,admin,staff}''))', t || '_desk_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.can_write_tenant(tenant_id, ''{owner,admin}''))', t || '_manager_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.can_write_tenant(tenant_id, ''{owner,admin}'')) with check (public.can_write_tenant(tenant_id, ''{owner,admin}''))', t || '_manager_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.can_write_tenant(tenant_id, ''{owner,admin}''))', t || '_manager_delete', t);
  end loop;
end $$;

-- Usage metering is billing data.
drop policy tenant_usage_events_select_member on public.tenant_usage_events;
create policy tenant_usage_events_select_manager on public.tenant_usage_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Orders by role. Drivers see delivery orders only; only owners and admins delete.
-- ---------------------------------------------------------------------------------------------
drop policy orders_member_access on public.orders;
create policy orders_member_select on public.orders for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}')
         or (order_type = 'delivery' and public.has_tenant_role(tenant_id, '{driver}')));
create policy orders_desk_insert on public.orders for insert to authenticated
  with check (public.can_write_tenant(tenant_id, '{owner,admin,staff}'));
create policy orders_member_update on public.orders for update to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin,staff,kitchen}')
         or (order_type = 'delivery' and public.can_write_tenant(tenant_id, '{driver}')))
  with check (public.can_write_tenant(tenant_id, '{owner,admin,staff,kitchen}')
         or (order_type = 'delivery' and public.can_write_tenant(tenant_id, '{driver}')));
create policy orders_manager_delete on public.orders for delete to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}'));

drop policy order_items_member_access on public.order_items;
create policy order_items_member_select on public.order_items for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}')
         or (public.has_tenant_role(tenant_id, '{driver}')
             and exists (select 1 from public.orders o where o.id = order_id and o.order_type = 'delivery')));
create policy order_items_manager_insert on public.order_items for insert to authenticated
  with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
create policy order_items_manager_update on public.order_items for update to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}')) with check (public.can_write_tenant(tenant_id, '{owner,admin}'));
create policy order_items_manager_delete on public.order_items for delete to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin}'));

-- Column rules the policies cannot express. Amounts are fixed when the order is placed (the checkout
-- claim charges total_cents, so no member may lower it before payment). Kitchen changes status and ETA
-- only; drivers move a ready delivery to picked_up and a picked_up one to delivered.
create function public.guard_order_role_update() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare v_role public.user_role; v_changed text[];
begin
  if current_user not in ('anon','authenticated') then return new; end if;
  v_role := public.tenant_member_role(old.tenant_id);
  if v_role is null then return new; end if;
  v_changed := public.changed_columns(to_jsonb(old), to_jsonb(new));
  if v_changed && array['subtotal_cents','delivery_fee_cents','discount_cents','total_cents'] then
    raise exception 'order amounts are fixed when the order is placed' using errcode = '42501';
  end if;
  if v_role = 'kitchen' and not v_changed <@ array['status','estimated_ready_at','updated_at'] then
    raise exception 'kitchen may only change order status and ETA' using errcode = '42501';
  end if;
  if v_role = 'driver' and (not v_changed <@ array['status','updated_at']
      or (new.status is distinct from old.status
          and not ((old.status = 'ready' and new.status = 'picked_up') or (old.status = 'picked_up' and new.status = 'delivered')))) then
    raise exception 'driver may only mark a delivery as picked up or delivered' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_role_update() from public, anon, authenticated;
create trigger orders_role_update_guard before update on public.orders
  for each row execute function public.guard_order_role_update();
