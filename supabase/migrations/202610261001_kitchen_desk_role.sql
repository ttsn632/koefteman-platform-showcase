-- Kitchen may operate the counter (Theke): same desk RPCs as staff for create and unpaid cancel.
-- Paid cancel and free lines stay owner/admin only (unchanged in create_counter_order_v1).

create or replace function public.tenant_desk_role(p_tenant_id uuid, p_actor uuid, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  if p_actor is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu
    join public.tenants t on t.id = tu.tenant_id and t.is_active
   where tu.tenant_id = p_tenant_id and tu.user_id = p_actor;
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'kitchen') then
    raise exception 'Only owners, admins, staff and kitchen of an active restaurant may do this' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function public.tenant_desk_role(uuid, uuid, text) from public, anon, authenticated;

-- Storno after payment: only owner/admin (desk staff and kitchen may cancel unpaid counter/phone only).
create or replace function public.cancel_counter_order_v1(p_order_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role;
  v_prev_status public.order_status; v_prev_payment public.payment_status; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  select * into v from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select role into v_role from public.tenant_users where tenant_id = v.tenant_id and user_id = auth.uid();
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'kitchen') then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.assert_tenant_writable(v.tenant_id);
  if v.channel not in ('counter', 'phone') then
    raise exception 'not a counter order' using errcode = '22023';
  end if;
  if v.status = 'cancelled' then
    return jsonb_build_object('orderId', v.id, 'status', v.status);
  end if;
  if v.payment_status = 'paid' and v_role not in ('owner', 'admin') then
    raise exception 'Only owners and admins may cancel a paid counter order' using errcode = '42501';
  end if;
  v_prev_status := v.status;
  v_prev_payment := v.payment_status;
  update public.orders set status = 'cancelled', updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (v.tenant_id, auth.uid(), v_role, p_source, 'order.counter_cancelled', v.id::text,
    jsonb_build_object('status', v_prev_status, 'paymentStatus', v_prev_payment),
    jsonb_build_object('status', 'cancelled', 'paymentStatus', v.payment_status));
  return jsonb_build_object('orderId', v.id, 'status', v.status);
end $$;
revoke all on function public.cancel_counter_order_v1(uuid, text) from public, anon;
grant execute on function public.cancel_counter_order_v1(uuid, text) to authenticated;
