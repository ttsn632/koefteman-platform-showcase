-- Role "Kasse" (cashier, enum value from 202610281101): the counter tablet that keeps Bestellungen open.
-- The cashier works the order desk like staff, without the back office:
--   orders and items read; accept, status, mark cash/card paid, decide payment alerts (orders_member_update and
--   guard_order_role_update apply the staff rules); Theke create and unpaid cancel (tenant_desk_role); receipts of
--   every order (order_receipt_v1); VAT breakdown; credit redemptions of orders; kitchen view; alarm devices.
--   Not: catalog writes or availability, customers, payments, order acceptance pause, notifications, settings,
--   integrations, finance, team. Every other policy and RPC names its roles explicitly and so leaves the cashier out.
-- Bodies below are the latest ones with 'cashier' added to the role lists; nothing else changes.

-- ---------------------------------------------------------------------------------------------
-- Orders and items (202610101901): read every order of the tenant, update as staff does.
-- ---------------------------------------------------------------------------------------------
drop policy orders_member_select on public.orders;
create policy orders_member_select on public.orders for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,cashier,kitchen}')
         or (order_type = 'delivery' and public.has_tenant_role(tenant_id, '{driver}')));
drop policy orders_member_update on public.orders;
create policy orders_member_update on public.orders for update to authenticated
  using (public.can_write_tenant(tenant_id, '{owner,admin,staff,cashier,kitchen}')
         or (order_type = 'delivery' and public.can_write_tenant(tenant_id, '{driver}')))
  with check (public.can_write_tenant(tenant_id, '{owner,admin,staff,cashier,kitchen}')
         or (order_type = 'delivery' and public.can_write_tenant(tenant_id, '{driver}')));

drop policy order_items_member_select on public.order_items;
create policy order_items_member_select on public.order_items for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,cashier,kitchen}')
         or (public.has_tenant_role(tenant_id, '{driver}')
             and exists (select 1 from public.orders o where o.id = order_id and o.order_type = 'delivery')));

-- The order list shows credit paid towards an order; the cashier reads those redemption rows only, not the
-- customers' credit ledger (customer_credit_entries_member_select stays owner/admin/staff).
create policy customer_credit_entries_cashier_order_select on public.customer_credit_entries for select to authenticated
  using (kind = 'redemption' and order_id is not null and public.has_tenant_role(tenant_id, '{cashier}'));

-- ---------------------------------------------------------------------------------------------
-- Theke (202610261001): create counter/phone orders and cancel unpaid ones. Paid cancel and free lines stay
-- owner/admin only (cancel_counter_order_v1, create_counter_order_v1, guard_order_role_update).
-- ---------------------------------------------------------------------------------------------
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
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'cashier', 'kitchen') then
    raise exception 'Only owners, admins, staff, cashiers and kitchen of an active restaurant may do this' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function public.tenant_desk_role(uuid, uuid, text) from public, anon, authenticated;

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
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'cashier', 'kitchen') then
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

-- ---------------------------------------------------------------------------------------------
-- Receipts (202610271001) and VAT breakdown (202610201501): the cashier hands over and prints every order.
-- ---------------------------------------------------------------------------------------------
create or replace function public.order_receipt_v1(p_tenant_id uuid, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if not (public.has_tenant_role(p_tenant_id, '{owner,admin,staff,cashier}')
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
  'Receipts of one order for handover/print: owners, admins, staff and cashiers for every order; drivers for deliveries; kitchen for pickup/Theke only.';

create or replace function public.get_order_vat_breakdown_v1(p_tenant_id uuid, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.tenant_member_role(p_tenant_id); v_type text;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'cashier', 'driver') then
    raise exception 'not allowed for this tenant' using errcode = '42501';
  end if;
  select order_type into v_type from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found or (v_role = 'driver' and v_type <> 'delivery') then return null; end if;
  return public.order_vat_breakdown(p_order_id);
end $$;
revoke all on function public.get_order_vat_breakdown_v1(uuid, uuid) from public, anon;
grant execute on function public.get_order_vat_breakdown_v1(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Payment alerts (202610101903): the cashier takes the money, so it decides late payments like staff.
-- ---------------------------------------------------------------------------------------------
create or replace function public.acknowledge_payment_alert_v1(p_order_id uuid,p_decision text,p_note text default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role; v_alert text; begin
 if auth.uid() is null or p_decision is null or p_decision not in ('prepare','refund')
    or char_length(coalesce(p_note,''))>500 then return false; end if;
 select * into v from public.orders where id=p_order_id for update;
 if not found then return false; end if;
 select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id=tu.tenant_id and t.is_active
  where tu.tenant_id=v.tenant_id and tu.user_id=auth.uid();
 if v_role is null then return false; end if;
 if v_role not in ('owner','admin','staff','cashier') then
  raise exception 'role % may not decide payment alerts', v_role using errcode='42501';
 end if;
 v_alert := case when v.payment_on_cancelled_at is not null then 'payment_on_cancelled_order'
   when v.payment_late_confirmed_at is not null then 'payment_late_confirmed' end;
 if v_alert is null or v.payment_alert_acknowledged_at is not null
    or ((v_alert='payment_on_cancelled_order' or v.status='cancelled') and p_decision<>'refund') then return false; end if;
 update public.orders set payment_alert_acknowledged_at=now(),payment_alert_acknowledged_by=auth.uid(),
   payment_alert_decision=p_decision,updated_at=now() where id=v.id;
 insert into public.order_payment_alert_events(tenant_id,order_id,alert,action,actor,decision,note)
 values(v.tenant_id,v.id,v_alert,'acknowledged',auth.uid(),p_decision,nullif(btrim(p_note),''));
 return true;
end $$;

-- ---------------------------------------------------------------------------------------------
-- New-order alarm devices (202610101801, 202610101903): the counter tablet names and tunes its own device like
-- staff and kitchen do; tenant defaults stay owner/admin.
-- ---------------------------------------------------------------------------------------------
create or replace function public.kitchen_alert_can_edit_device(p_role public.user_role, p_created_by uuid)
returns boolean language sql stable set search_path=public,pg_temp as $$
 select p_role in ('owner','admin') or (p_role in ('staff','cashier','kitchen') and coalesce(p_created_by=auth.uid(),false)) $$;

create or replace function public.get_kitchen_alert_settings_v1(p_tenant_id uuid, p_device_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; s public.tenant_kitchen_alert_settings%rowtype; d public.tenant_kitchen_alert_devices%rowtype;
 v_tenant jsonb; v_device jsonb; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, enum_range(null::public.user_role));
 select * into s from public.tenant_kitchen_alert_settings where tenant_id=p_tenant_id;
 if not found then s.sound_enabled:=true; s.order_types:=array['pickup','delivery']; s.repeat_interval_seconds:=15; s.volume_percent:=80; end if;
 v_tenant := jsonb_build_object('soundEnabled',s.sound_enabled,'orderTypes',to_jsonb(s.order_types),
  'repeatIntervalSeconds',s.repeat_interval_seconds,'volumePercent',s.volume_percent,'updatedAt',s.updated_at);
 if p_device_id is not null then
  select * into d from public.tenant_kitchen_alert_devices where tenant_id=p_tenant_id and device_id=p_device_id;
  if found then
   v_device := jsonb_build_object('deviceId',d.device_id,'label',d.label,'soundEnabled',d.sound_enabled,'orderTypes',to_jsonb(d.order_types),
    'repeatIntervalSeconds',d.repeat_interval_seconds,'volumePercent',d.volume_percent,'updatedAt',d.updated_at,
    'canEdit',public.kitchen_alert_can_edit_device(v_role,d.created_by));
  end if;
 end if;
 return jsonb_build_object(
  'tenant',v_tenant,
  'device',v_device,
  'effective',jsonb_build_object(
   'soundEnabled',coalesce(d.sound_enabled,s.sound_enabled),
   'orderTypes',to_jsonb(coalesce(d.order_types,s.order_types)),
   'repeatIntervalSeconds',coalesce(d.repeat_interval_seconds,s.repeat_interval_seconds),
   'volumePercent',coalesce(d.volume_percent,s.volume_percent)),
  'devices',coalesce((select jsonb_agg(jsonb_build_object('deviceId',x.device_id,'label',x.label,'soundEnabled',x.sound_enabled,
    'orderTypes',to_jsonb(x.order_types),'repeatIntervalSeconds',x.repeat_interval_seconds,'volumePercent',x.volume_percent,
    'updatedAt',x.updated_at,'canEdit',public.kitchen_alert_can_edit_device(v_role,x.created_by)) order by x.label, x.device_id)
   from public.tenant_kitchen_alert_devices x where x.tenant_id=p_tenant_id),'[]'::jsonb),
  'canEditTenant',v_role in ('owner','admin'),
  'canEditDevice',v_role in ('owner','admin','staff','cashier','kitchen') and (v_device is null or public.kitchen_alert_can_edit_device(v_role,d.created_by)));
end $$;

create or replace function public.set_kitchen_alert_device_settings_v1(p_tenant_id uuid, p_device_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_new jsonb; v_created_by uuid; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','cashier','kitchen']::public.user_role[]);
 perform public.assert_tenant_writable(p_tenant_id);
 perform public.kitchen_alert_check_source(p_source);
 perform public.kitchen_alert_check_patch(p_settings, true);
 if p_device_id is null then raise exception 'device id is required' using errcode='22023'; end if;
 select to_jsonb(d)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by', d.created_by into v_old, v_created_by
  from public.tenant_kitchen_alert_devices d where tenant_id=p_tenant_id and device_id=p_device_id for update;
 if v_old is null then
  if not p_settings ? 'label' then raise exception 'a new device needs a label' using errcode='22023'; end if;
  insert into public.tenant_kitchen_alert_devices(tenant_id,device_id,label,created_by,updated_by) values(p_tenant_id,p_device_id,btrim(p_settings->>'label'),auth.uid(),auth.uid());
 elsif not public.kitchen_alert_can_edit_device(v_role,v_created_by) then
  raise exception 'role % may only change devices it created', v_role using errcode='42501';
 end if;
 update public.tenant_kitchen_alert_devices set
  label=case when p_settings ? 'label' then btrim(p_settings->>'label') else label end,
  sound_enabled=case when p_settings ? 'soundEnabled' then (p_settings->>'soundEnabled')::boolean else sound_enabled end,
  order_types=case when p_settings ? 'orderTypes' then public.kitchen_alert_order_types(p_settings->'orderTypes') else order_types end,
  repeat_interval_seconds=case when p_settings ? 'repeatIntervalSeconds' then (p_settings->>'repeatIntervalSeconds')::integer else repeat_interval_seconds end,
  volume_percent=case when p_settings ? 'volumePercent' then (p_settings->>'volumePercent')::integer else volume_percent end,
  updated_at=now(), updated_by=auth.uid()
 where tenant_id=p_tenant_id and device_id=p_device_id
 returning to_jsonb(tenant_kitchen_alert_devices)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by' into v_new;
 insert into public.kitchen_alert_settings_audit(tenant_id,device_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,p_device_id,'device_settings_updated',auth.uid(),v_role,p_source,v_old,v_new);
 return public.get_kitchen_alert_settings_v1(p_tenant_id,p_device_id);
end $$;

create or replace function public.remove_kitchen_alert_device_v1(p_tenant_id uuid, p_device_id uuid, p_source text default 'api')
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_created_by uuid; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','cashier','kitchen']::public.user_role[]);
 perform public.assert_tenant_writable(p_tenant_id);
 perform public.kitchen_alert_check_source(p_source);
 select to_jsonb(d)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by', d.created_by into v_old, v_created_by
  from public.tenant_kitchen_alert_devices d where tenant_id=p_tenant_id and device_id=p_device_id for update;
 if v_old is null then return false; end if;
 if not public.kitchen_alert_can_edit_device(v_role,v_created_by) then
  raise exception 'role % may only remove devices it created', v_role using errcode='42501';
 end if;
 delete from public.tenant_kitchen_alert_devices where tenant_id=p_tenant_id and device_id=p_device_id;
 insert into public.kitchen_alert_settings_audit(tenant_id,device_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,p_device_id,'device_removed',auth.uid(),v_role,p_source,v_old,null);
 return true;
end $$;
