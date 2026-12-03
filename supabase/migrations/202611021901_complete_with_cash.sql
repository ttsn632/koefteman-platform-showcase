-- "Bar kassiert? Ja" (Operations.tsx): a cash order whose payment is still open is handed over (pickup: ready ->
-- picked_up) or delivered (delivery: picked_up -> delivered) and its cash payment confirmed in one step.
-- Kitchen and drivers finish these orders on their boards but may not confirm payments otherwise
-- (guard_order_role_update stays unchanged); this RPC is the only place they may, and only for that step.
-- The payment is confirmed with the same column update as "Barzahlung bestätigen" (payment_status, updated_at), then
-- the status is set, so orders_queue_receipts and orders_queue_server_print fire exactly as on the two separate updates.
create function public.complete_with_cash_v1(p_order_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role; v_prev public.order_status; v_next public.order_status; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then
    raise exception 'Invalid source' using errcode = '22023';
  end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select * into v from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select tu.role into v_role from public.tenant_users tu where tu.tenant_id = v.tenant_id and tu.user_id = auth.uid();
  if v_role is null or not (v_role in ('owner', 'admin', 'staff', 'cashier', 'kitchen')
                            or (v_role = 'driver' and v.order_type = 'delivery')) then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.assert_tenant_writable(v.tenant_id);
  v_next := case when v.order_type = 'pickup' and v.status = 'ready' then 'picked_up'
                 when v.order_type = 'delivery' and v.status = 'picked_up' then 'delivered' end;
  if v.payment_method <> 'cash' or v.payment_status <> 'pending' or v_next is null then
    raise exception 'Only an open cash payment can be confirmed when the order is handed over or delivered'
      using errcode = '55000';
  end if;
  v_prev := v.status;
  update public.orders set payment_status = 'paid', updated_at = now() where id = v.id;
  update public.orders set status = v_next, updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (v.tenant_id, auth.uid(), v_role, p_source, 'order.cash_completed', v.id::text,
    jsonb_build_object('status', v_prev, 'paymentStatus', 'pending'),
    jsonb_build_object('status', v.status, 'paymentStatus', v.payment_status));
  return jsonb_build_object('orderId', v.id, 'status', v.status, 'paymentStatus', v.payment_status);
end $$;
revoke all on function public.complete_with_cash_v1(uuid, text) from public, anon;
grant execute on function public.complete_with_cash_v1(uuid, text) to authenticated;
comment on function public.complete_with_cash_v1(uuid, text) is
  'Bar kassiert: confirms the open cash payment and hands over (pickup) or delivers (delivery) the order in one step. Owners, admins, staff, cashiers and kitchen; drivers for deliveries.';
