-- Role model A: a suspended tenant is read-only (DEV-004 F-07). RLS enforces this through can_write_tenant,
-- but these two security-definer write RPCs checked only the caller's role. Both are unchanged except that
-- the caller's membership now counts only for an active tenant.

create or replace function public.set_order_acceptance_v1(
  p_tenant_id uuid, p_mode text, p_paused_until timestamptz default null,
  p_note text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_prev public.tenant_order_acceptance%rowtype;
  v_prev_mode text := 'open'; v_until timestamptz; v_note text := nullif(btrim(coalesce(p_note,'')),''); begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = v_uid;
  if v_role is null or v_role not in ('owner','admin','staff') then
    raise exception 'Not allowed to change order acceptance for this tenant' using errcode = '42501';
  end if;
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if char_length(v_note) > 500 then raise exception 'Note is too long' using errcode = '22023'; end if;
  if p_mode = 'paused' then
    if p_paused_until is null or p_paused_until <= now() then raise exception 'Pause end must be in the future' using errcode = '22023'; end if;
    if p_paused_until > now() + interval '7 days' then raise exception 'Pause end must be within 7 days' using errcode = '22023'; end if;
    v_until := p_paused_until;
  elsif p_mode in ('open','closed_today') then
    if p_paused_until is not null then raise exception 'Pause end is only allowed for mode paused' using errcode = '22023'; end if;
    if p_mode = 'closed_today' then v_until := public.tenant_closed_today_until(p_tenant_id, now()); end if;
  else
    raise exception 'Invalid order acceptance mode' using errcode = '22023';
  end if;

  -- Serialize concurrent changes per tenant so each audit row records the state it replaced.
  perform pg_advisory_xact_lock(hashtextextended('tenant_order_acceptance:' || p_tenant_id::text, 0));
  select * into v_prev from public.tenant_order_acceptance where tenant_id = p_tenant_id;
  if found and v_prev.mode <> 'open' and v_prev.paused_until > now() then v_prev_mode := v_prev.mode; end if;

  insert into public.tenant_order_acceptance(tenant_id, mode, paused_until, note, updated_by, updated_at)
  values (p_tenant_id, p_mode, v_until, v_note, v_uid, now())
  on conflict (tenant_id) do update set mode = excluded.mode, paused_until = excluded.paused_until,
    note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  insert into public.tenant_order_acceptance_events(tenant_id, actor_user_id, actor_role, source,
    previous_mode, previous_paused_until, mode, paused_until, note)
  values (p_tenant_id, v_uid, v_role, p_source, v_prev_mode,
    case when v_prev_mode <> 'open' then v_prev.paused_until end, p_mode, v_until, v_note);
  return public.get_order_acceptance_status_v1(p_tenant_id, now());
end $$;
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
 if v_role not in ('owner','admin','staff') then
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

-- The same rule for the e-mail/notification (D1) and kitchen-alert (D2) write RPCs. Their role helpers also
-- serve the read RPCs, which a suspended tenant keeps, so each write RPC checks the tenant status itself
-- right after the role check. Bodies are unchanged otherwise.
create function public.assert_tenant_writable(p_tenant_id uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then
    raise exception 'tenant is suspended: read-only' using errcode = '42501';
  end if;
end $$;
revoke all on function public.assert_tenant_writable(uuid) from public, anon, authenticated;

create or replace function public.set_kitchen_alert_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_new jsonb; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin']::public.user_role[]);
 perform public.assert_tenant_writable(p_tenant_id);
 perform public.kitchen_alert_check_source(p_source);
 perform public.kitchen_alert_check_patch(p_settings, false);
 insert into public.tenant_kitchen_alert_settings(tenant_id) values(p_tenant_id) on conflict do nothing;
 select to_jsonb(s)-'tenant_id'-'updated_at'-'updated_by' into v_old from public.tenant_kitchen_alert_settings s where tenant_id=p_tenant_id for update;
 update public.tenant_kitchen_alert_settings set
  sound_enabled=case when p_settings ? 'soundEnabled' then (p_settings->>'soundEnabled')::boolean else sound_enabled end,
  order_types=case when p_settings ? 'orderTypes' then public.kitchen_alert_order_types(p_settings->'orderTypes') else order_types end,
  repeat_interval_seconds=case when p_settings ? 'repeatIntervalSeconds' then (p_settings->>'repeatIntervalSeconds')::integer else repeat_interval_seconds end,
  volume_percent=case when p_settings ? 'volumePercent' then (p_settings->>'volumePercent')::integer else volume_percent end,
  updated_at=now(), updated_by=auth.uid()
 where tenant_id=p_tenant_id
 returning to_jsonb(tenant_kitchen_alert_settings)-'tenant_id'-'updated_at'-'updated_by' into v_new;
 insert into public.kitchen_alert_settings_audit(tenant_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,'tenant_settings_updated',auth.uid(),v_role,p_source,v_old,v_new);
 return public.get_kitchen_alert_settings_v1(p_tenant_id);
end $$;

create or replace function public.set_kitchen_alert_device_settings_v1(p_tenant_id uuid, p_device_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_new jsonb; v_created_by uuid; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','kitchen']::public.user_role[]);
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
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','kitchen']::public.user_role[]);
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

create or replace function public.set_tenant_notification_settings_v1(p_tenant_id uuid,p_settings jsonb,p_channel text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_tpl jsonb; v_key text; v_email_re text := '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$';
 v_sender_email text; v_reply text; v_restaurant text; v_tz text; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
 perform public.assert_tenant_writable(p_tenant_id);
 if p_settings is null or jsonb_typeof(p_settings)<>'object' then raise exception 'settings must be an object' using errcode='22023'; end if;
 if exists(select 1 from jsonb_object_keys(p_settings) k where k not in
   ('senderName','senderEmail','replyToEmail','brandName','restaurantEmail','timezone','templates')) then
  raise exception 'unknown settings key' using errcode='22023';
 end if;
 v_sender_email := nullif(btrim(p_settings->>'senderEmail'),'');
 v_reply := nullif(btrim(p_settings->>'replyToEmail'),'');
 v_restaurant := nullif(btrim(p_settings->>'restaurantEmail'),'');
 if v_sender_email !~ v_email_re or v_reply !~ v_email_re or v_restaurant !~ v_email_re then
  raise exception 'invalid e-mail address' using errcode='22023';
 end if;
 if v_sender_email is not null and not exists(select 1 from public.tenant_email_settings s
   where s.tenant_id=p_tenant_id and s.domain_status='verified' and lower(s.email_domain)=lower(split_part(v_sender_email,'@',2))) then
  raise exception 'sender address must be on the verified tenant e-mail domain' using errcode='22023';
 end if;
 v_tz := nullif(btrim(p_settings->>'timezone'),'');
 if p_settings ? 'timezone' and (v_tz is null or not exists(select 1 from pg_timezone_names where name=v_tz)) then
  raise exception 'invalid timezone' using errcode='22023';
 end if;
 v_before := public.notification_settings_snapshot(p_tenant_id);

 insert into public.tenant_email_settings(tenant_id) values(p_tenant_id) on conflict (tenant_id) do nothing;
 update public.tenant_email_settings set
  sender_name=case when p_settings ? 'senderName' then nullif(btrim(p_settings->>'senderName'),'') else sender_name end,
  sender_email=case when p_settings ? 'senderEmail' then v_sender_email else sender_email end,
  reply_to_email=case when p_settings ? 'replyToEmail' then v_reply else reply_to_email end,
  brand_name=case when p_settings ? 'brandName' then nullif(btrim(p_settings->>'brandName'),'') else brand_name end,
  primary_email=case when p_settings ? 'restaurantEmail' then v_restaurant else primary_email end,
  updated_at=now()
 where tenant_id=p_tenant_id;
 if v_tz is not null then update public.tenants set timezone=v_tz,updated_at=now() where id=p_tenant_id; end if;

 if p_settings ? 'templates' then
  if jsonb_typeof(p_settings->'templates')<>'array' then raise exception 'templates must be an array' using errcode='22023'; end if;
  for v_tpl in select * from jsonb_array_elements(p_settings->'templates') loop
   v_key := v_tpl->>'key';
   if not exists(select 1 from public.notification_template_defaults where template_key=v_key) then
    raise exception 'unknown template %',coalesce(v_key,'null') using errcode='22023';
   end if;
   if not public.notification_placeholders_valid(v_tpl->>'subject') or not public.notification_placeholders_valid(v_tpl->>'body') then
    raise exception 'unknown placeholder in template %',v_key using errcode='22023';
   end if;
   if (v_tpl->>'enabled')::boolean is false and exists(select 1 from public.notification_template_defaults
     where template_key=v_key and is_mandatory) then
    raise exception 'template % cannot be disabled',v_key using errcode='22023';
   end if;
   insert into public.tenant_notification_templates(tenant_id,template_key,subject,body,is_enabled,updated_at,updated_by)
   values(p_tenant_id,v_key,nullif(btrim(v_tpl->>'subject'),''),nullif(btrim(v_tpl->>'body'),''),
    coalesce((v_tpl->>'enabled')::boolean,true),now(),auth.uid())
   on conflict (tenant_id,template_key) do update set
    subject=case when v_tpl ? 'subject' then excluded.subject else tenant_notification_templates.subject end,
    body=case when v_tpl ? 'body' then excluded.body else tenant_notification_templates.body end,
    is_enabled=case when v_tpl ? 'enabled' then excluded.is_enabled else tenant_notification_templates.is_enabled end,
    updated_at=now(),updated_by=auth.uid();
  end loop;
 end if;

 v_after := public.notification_settings_snapshot(p_tenant_id);
 insert into public.tenant_notification_audit_events(tenant_id,actor_user_id,actor_role,channel,action,target,details)
 values(p_tenant_id,auth.uid(),v_role,p_channel,'notification_settings.update','tenant_email_settings',
  jsonb_build_object('before',v_before-'templates'-'tenantName','after',v_after-'templates'-'tenantName',
   'templates',coalesce((select jsonb_agg(t->>'key') from jsonb_array_elements(case when jsonb_typeof(p_settings->'templates')='array' then p_settings->'templates' else '[]'::jsonb end) t),'[]'::jsonb)));
 return v_after;
end $$;

create or replace function public.retry_order_notification_v1(p_tenant_id uuid,p_outbox_id uuid,p_channel text default 'api')
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v public.order_notification_outbox%rowtype; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin','staff']::public.user_role[],p_channel);
 perform public.assert_tenant_writable(p_tenant_id);
 select * into v from public.order_notification_outbox where id=p_outbox_id and tenant_id=p_tenant_id for update;
 if not found or v.processed_at is not null then return false; end if;
 update public.order_notification_outbox set failed_at=null,attempts=0,dispatch_count=0,next_attempt_at=now(),
  last_attempt_at=null where id=v.id;
 insert into public.tenant_notification_audit_events(tenant_id,actor_user_id,actor_role,channel,action,target,details)
 values(p_tenant_id,auth.uid(),v_role,p_channel,'order_notification.retry',v.id::text,
  jsonb_build_object('orderId',v.order_id,'event',v.event,'attempts',v.attempts,'lastError',v.last_error,'failedAt',v.failed_at));
 return true;
end $$;
