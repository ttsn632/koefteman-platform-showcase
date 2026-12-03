-- "Kassenlade öffnen" on the Theke (docs/THEKE.md): the cash drawer of the mPOP opens without a sale, an order, a
-- HelloCash receipt or a print. The admin app sends PassPRNT a drawer-only call; nothing is printed or booked. Every
-- opening is recorded in tenant_admin_audit_events (who, when) through log_cash_drawer_open_v1, which the Theke calls
-- right before it opens the drawer.
--
-- * log_cash_drawer_open_v1(tenant, source): the caller must be owner, admin, staff or cashier of an active restaurant
--   (kitchen and driver may not open the drawer); otherwise 42501 and nothing is written. Writes one audit row:
--   action 'cash_drawer.opened', target 'cash_drawer', actor = auth.uid() and the caller's role, no previous/next.
-- * No new table or column; the audit table and its select policy (owners and admins) stay as they are.
create function public.log_cash_drawer_open_v1(p_tenant_id uuid, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_at timestamptz; begin
  if p_source is null or p_source not in ('admin_ui','api') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if v_role is null or v_role not in ('owner','admin','staff','cashier') then
    raise exception 'Only owners, admins, staff and the cashier may open the cash drawer' using errcode = '42501';
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'cash_drawer.opened', 'cash_drawer', null, null)
  returning id, created_at into v_id, v_at;
  return jsonb_build_object('id', v_id, 'createdAt', v_at);
end $$;
revoke all on function public.log_cash_drawer_open_v1(uuid, text) from public, anon;
grant execute on function public.log_cash_drawer_open_v1(uuid, text) to authenticated;
comment on function public.log_cash_drawer_open_v1(uuid, text) is
  'Theke "Kassenlade öffnen": records who opened the cash drawer without a sale (tenant_admin_audit_events). Owner, admin, staff, cashier.';
