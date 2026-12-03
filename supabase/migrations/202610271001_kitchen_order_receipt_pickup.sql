-- Kitchen at the desk needs order_receipt_v1 to wait for / reprint Theke and pickup
-- PassPRNT jobs (same path as staff). Delivery receipts stay driver/owner/admin/staff only.

create or replace function public.order_receipt_v1(p_tenant_id uuid, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if not (public.has_tenant_role(p_tenant_id, '{owner,admin,staff}')
     or (public.has_tenant_role(p_tenant_id, '{driver}') and o.order_type = 'delivery')
     or (public.has_tenant_role(p_tenant_id, '{kitchen}') and o.order_type = 'pickup')) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', exists (select 1 from public.tenant_integrations t where t.tenant_id = p_tenant_id and public.receipt_provider_supported(t.provider)
      and t.configuration ->> 'receipts_enabled' = 'true'),
    'receipts', coalesce((select jsonb_agg(public.order_receipt_json(r) order by r.kind desc, r.created_at)
      from public.order_receipts r where r.tenant_id = p_tenant_id and r.order_id = p_order_id), '[]'::jsonb));
end $$;
revoke all on function public.order_receipt_v1(uuid, uuid) from public, anon;
grant execute on function public.order_receipt_v1(uuid, uuid) to authenticated;
comment on function public.order_receipt_v1(uuid, uuid) is
  'Receipts of one order for handover/print: owners, admins and staff for every order; drivers for deliveries; kitchen for pickup/Theke only.';
