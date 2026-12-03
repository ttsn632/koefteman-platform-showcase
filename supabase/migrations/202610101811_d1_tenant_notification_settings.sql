-- D1: customer e-mail sender, brand and texts are tenant data, not code.
-- Prepared migration ONLY. Never apply to production without review.
-- The admin UI and any API client (including an AI agent acting for a tenant user) use the same
-- role-checked, audited RPCs below. Direct table writes by tenant members are revoked.

alter table public.tenant_email_settings
  add column sender_name text,
  add column sender_email text,
  add column brand_name text,
  add constraint tenant_email_settings_sender_name_check check (sender_name is null or (btrim(sender_name)<>'' and sender_name !~ '[<>"\r\n]' and length(sender_name)<=80)),
  add constraint tenant_email_settings_sender_email_check check (sender_email is null or sender_email ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  add constraint tenant_email_settings_brand_name_check check (brand_name is null or (btrim(brand_name)<>'' and length(brand_name)<=80));
comment on column public.tenant_email_settings.sender_email is
  'From address for customer order e-mails. Must be on the tenant''s own verified email_domain.';

-- Until now every tenant sent as Köfteman (tenant #1, the only production tenant). Keep exactly
-- that for tenants that exist today; it is now tenant data, editable in admin. The sender address
-- must be on the tenant's verified domain, so koefteman.de becomes their verified domain unless one
-- is already verified. Tenants created later start empty and fall back to their own name (brand)
-- and a platform sender, if configured.
insert into public.tenant_email_settings(tenant_id) select id from public.tenants on conflict (tenant_id) do nothing;
update public.tenant_email_settings set sender_name='Köfteman',brand_name='Köfteman';
update public.tenant_email_settings set sender_email='bestellung@koefteman.example',email_domain='koefteman.de',
 domain_status='verified',verified_at=coalesce(verified_at,now())
 where domain_status<>'verified' or email_domain is null;

drop policy if exists "Tenant members manage email settings" on public.tenant_email_settings;
revoke insert, update, delete on table public.tenant_email_settings from authenticated;

-- Platform defaults (German) with placeholders; a tenant override replaces subject and/or body.
-- Mandatory templates (the order confirmations) cannot be switched off by a tenant.
create table public.notification_template_defaults (
  template_key text primary key,
  subject text not null,
  body text not null,
  is_mandatory boolean not null default false
);
create table public.tenant_notification_templates (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  template_key text not null references public.notification_template_defaults(template_key),
  subject text check (subject is null or (btrim(subject)<>'' and length(subject)<=200)),
  body text check (body is null or (btrim(body)<>'' and length(body)<=5000)),
  is_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (tenant_id,template_key)
);
alter table public.notification_template_defaults enable row level security;
alter table public.tenant_notification_templates enable row level security;
revoke all on public.notification_template_defaults, public.tenant_notification_templates from public,anon,authenticated;

insert into public.notification_template_defaults(template_key,subject,body) values
 ('order_placed','Deine Bestellung ist eingegangen – #{{order_number}}',
  E'Hallo {{customer_name}},\n\nvielen Dank für deine Bestellung bei {{brand_name}}. Sie ist bei uns eingegangen. Du bezahlst bar bei Abholung bzw. Lieferung.\n\nBestellung #{{order_number}}\n{{order_items}}\nGesamt: {{order_total}}\n\nSobald wir deine Bestellung angenommen haben, bekommst du eine weitere E-Mail.\n\nViele Grüße\n{{brand_name}}'),
 ('order_paid','Deine Bestellung ist eingegangen – #{{order_number}}',
  E'Hallo {{customer_name}},\n\nvielen Dank für deine Bestellung bei {{brand_name}}. Deine Zahlung ist eingegangen und deine Bestellung liegt uns vor.\n\nBestellung #{{order_number}}\n{{order_items}}\nGesamt: {{order_total}}\n\nSobald wir deine Bestellung angenommen haben, bekommst du eine weitere E-Mail.\n\nViele Grüße\n{{brand_name}}'),
 ('order_confirmed','Deine Bestellung wurde angenommen',
  E'Hallo {{customer_name}},\n\nDeine Bestellung bei {{brand_name}} wurde angenommen.\n\nViele Grüße\n{{brand_name}}'),
 ('preparation_started','Deine Bestellung wird zubereitet – fertig ca. {{ready_time}} Uhr',
  E'Hallo {{customer_name}},\n\nDeine Bestellung wird jetzt zubereitet. Voraussichtlich ist sie um {{ready_time}} Uhr fertig.\n\nViele Grüße\n{{brand_name}}'),
 ('order_ready_pickup','Deine Bestellung ist abholbereit',
  E'Hallo {{customer_name}},\n\nDeine Bestellung ist fertig und kann jetzt bei {{brand_name}} abgeholt werden.\n\nViele Grüße\n{{brand_name}}'),
 ('order_ready_delivery','Deine Bestellung ist fertig',
  E'Hallo {{customer_name}},\n\nDeine Bestellung ist fertig und wartet auf die Lieferung.\n\nViele Grüße\n{{brand_name}}'),
 ('delivery_started','Deine Bestellung ist unterwegs',
  E'Hallo {{customer_name}},\n\nDeine Bestellung wurde dem Fahrer übergeben und ist jetzt auf dem Weg zu dir.\n\nViele Grüße\n{{brand_name}}'),
 ('delivered','Deine Bestellung wurde geliefert',
  E'Hallo {{customer_name}},\n\nDeine Bestellung wurde geliefert. Guten Appetit!\n\nViele Grüße\n{{brand_name}}');
update public.notification_template_defaults set is_mandatory=true where template_key in ('order_placed','order_paid','order_confirmed');

-- Who changed what, through which channel. Readable by tenant owners and admins.
create table public.tenant_notification_audit_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  actor_user_id uuid,
  actor_role public.user_role,
  channel text not null check (channel in ('admin_ui','api','ai_agent')),
  action text not null,
  target text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index tenant_notification_audit_events_tenant_idx on public.tenant_notification_audit_events(tenant_id,created_at desc);
alter table public.tenant_notification_audit_events enable row level security;
revoke all on public.tenant_notification_audit_events from public,anon,authenticated;
grant select on public.tenant_notification_audit_events to authenticated;
create policy tenant_notification_audit_events_read on public.tenant_notification_audit_events for select to authenticated
 using (exists(select 1 from public.tenant_users u where u.tenant_id=tenant_notification_audit_events.tenant_id
   and u.user_id=auth.uid() and u.role in ('owner','admin')));

-- Caller's role in the tenant, or an insufficient_privilege error. Also validates the channel.
create function public.notification_actor_role(p_tenant_id uuid,p_roles public.user_role[],p_channel text)
returns public.user_role language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v public.user_role; begin
 if p_channel is null or p_channel not in ('admin_ui','api','ai_agent') then
  raise exception 'invalid channel' using errcode='22023';
 end if;
 select role into v from public.tenant_users where tenant_id=p_tenant_id and user_id=auth.uid();
 if v is null or not v=any(p_roles) then
  raise exception 'not allowed for this tenant' using errcode='42501';
 end if;
 return v;
end $$;
revoke all on function public.notification_actor_role(uuid,public.user_role[],text) from public,anon,authenticated;

create function public.notification_placeholders_valid(p_text text) returns boolean
language sql immutable set search_path=public,pg_temp as $$
 select not exists(select 1 from regexp_matches(coalesce(p_text,''),'\{\{\s*([^}]*?)\s*\}\}','g') m
  where m[1] not in ('customer_name','brand_name','order_number','order_name','order_total','order_items',
   'ready_time','restaurant_phone','restaurant_address')) $$;
revoke all on function public.notification_placeholders_valid(text) from public,anon,authenticated;

create function public.notification_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object(
  'senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
  'brandName',s.brand_name,'restaurantEmail',s.primary_email,'timezone',t.timezone,
  'tenantName',t.name,'emailDomain',s.email_domain,'domainStatus',coalesce(s.domain_status,'not_configured'),
  'templates',(select coalesce(jsonb_agg(jsonb_build_object('key',d.template_key,
     'subject',x.subject,'body',x.body,'enabled',d.is_mandatory or coalesce(x.is_enabled,true),'mandatory',d.is_mandatory,
     'defaultSubject',d.subject,'defaultBody',d.body) order by d.template_key),'[]'::jsonb)
   from public.notification_template_defaults d
   left join public.tenant_notification_templates x on x.tenant_id=t.id and x.template_key=d.template_key))
 from public.tenants t left join public.tenant_email_settings s on s.tenant_id=t.id
 where t.id=p_tenant_id $$;
revoke all on function public.notification_settings_snapshot(uuid) from public,anon,authenticated;

create function public.get_tenant_notification_settings_v1(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 perform public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],'api');
 return public.notification_settings_snapshot(p_tenant_id);
end $$;
revoke all on function public.get_tenant_notification_settings_v1(uuid) from public,anon;
grant execute on function public.get_tenant_notification_settings_v1(uuid) to authenticated;

-- Partial update: only keys present in p_settings (and in each template entry) change.
-- Empty strings or null clear optional values; a cleared template subject/body uses the platform default.
-- senderEmail must be on the tenant's verified email_domain; mandatory templates cannot be disabled.
-- Keys: senderName, senderEmail, replyToEmail, brandName, restaurantEmail, timezone,
-- templates: [{key, subject?, body?, enabled?}]. timezone is the tenant timezone (also used for opening hours).
create function public.set_tenant_notification_settings_v1(p_tenant_id uuid,p_settings jsonb,p_channel text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_tpl jsonb; v_key text; v_email_re text := '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$';
 v_sender_email text; v_reply text; v_restaurant text; v_tz text; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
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
revoke all on function public.set_tenant_notification_settings_v1(uuid,jsonb,text) from public,anon;
grant execute on function public.set_tenant_notification_settings_v1(uuid,jsonb,text) to authenticated;

-- Notification log for the admin "Benachrichtigungen" view. Only the order number is shown,
-- never the recipient address. Filters: attention (not delivered yet), failed, all.
create function public.list_order_notifications_v1(p_tenant_id uuid,p_filter text default 'attention',p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_limit integer := least(greatest(coalesce(p_limit,50),1),200); v_result jsonb; begin
 perform public.notification_actor_role(p_tenant_id,array['owner','admin','staff']::public.user_role[],'api');
 if p_filter is null or p_filter not in ('attention','failed','all') then raise exception 'invalid filter' using errcode='22023'; end if;
 select coalesce(jsonb_agg(r order by r->>'createdAt' desc),'[]'::jsonb) into v_result from (
  select jsonb_build_object('id',n.id,'orderId',n.order_id,'orderNumber',upper(left(replace(n.order_id::text,'-',''),8)),
   'event',n.event,'state',case when n.processed_at is not null and n.last_error is null then 'sent'
     when n.processed_at is not null then 'skipped' when n.failed_at is not null then 'failed'
     when n.attempts>0 then 'retrying' else 'pending' end,
   'attempts',n.attempts,'lastError',n.last_error,'createdAt',n.created_at,'lastAttemptAt',n.last_attempt_at,
   'nextAttemptAt',n.next_attempt_at,'failedAt',n.failed_at,'processedAt',n.processed_at) r
  from public.order_notification_outbox n
  where n.tenant_id=p_tenant_id
    and (p_filter='all' or (p_filter='failed' and n.failed_at is not null)
      or (p_filter='attention' and n.processed_at is null))
  order by n.created_at desc limit v_limit) x;
 return v_result;
end $$;
revoke all on function public.list_order_notifications_v1(uuid,text,integer) from public,anon;
grant execute on function public.list_order_notifications_v1(uuid,text,integer) to authenticated;

-- Whether automatic sending (the sweeper) is running: active when it ran in the last 10 minutes.
-- Platform-wide state, read-only for tenant members; lastRunAt is null when it never ran.
create function public.get_order_notification_sweeper_status_v1(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_last timestamptz; begin
 perform public.notification_actor_role(p_tenant_id,array['owner','admin','staff']::public.user_role[],'api');
 select last_run_at into v_last from public.order_notification_sweeper_status where id;
 return jsonb_build_object('lastRunAt',v_last,'active',coalesce(v_last>now()-interval '10 minutes',false));
end $$;
revoke all on function public.get_order_notification_sweeper_status_v1(uuid) from public,anon;
grant execute on function public.get_order_notification_sweeper_status_v1(uuid) to authenticated;

-- Manual resend of an undelivered notification: resets the retry budget; the next sweeper run
-- dispatches it (only if the sweeper is enabled). A delivered or skipped notification is never sent again.
create function public.retry_order_notification_v1(p_tenant_id uuid,p_outbox_id uuid,p_channel text default 'api')
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v public.order_notification_outbox%rowtype; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin','staff']::public.user_role[],p_channel);
 select * into v from public.order_notification_outbox where id=p_outbox_id and tenant_id=p_tenant_id for update;
 if not found or v.processed_at is not null then return false; end if;
 update public.order_notification_outbox set failed_at=null,attempts=0,dispatch_count=0,next_attempt_at=now(),
  last_attempt_at=null where id=v.id;
 insert into public.tenant_notification_audit_events(tenant_id,actor_user_id,actor_role,channel,action,target,details)
 values(p_tenant_id,auth.uid(),v_role,p_channel,'order_notification.retry',v.id::text,
  jsonb_build_object('orderId',v.order_id,'event',v.event,'attempts',v.attempts,'lastError',v.last_error,'failedAt',v.failed_at));
 return true;
end $$;
revoke all on function public.retry_order_notification_v1(uuid,uuid,text) from public,anon;
grant execute on function public.retry_order_notification_v1(uuid,uuid,text) to authenticated;

-- Everything the order-notifications function needs for one claimed row, in one call.
create function public.get_order_notification_payload_v1(p_id uuid,p_dispatch_token uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n public.order_notification_outbox%rowtype; o public.orders%rowtype; t public.tenants%rowtype;
 s public.tenant_email_settings%rowtype; v_key text; v_template jsonb; v_items jsonb; begin
 select * into n from public.order_notification_outbox where id=p_id and dispatch_token=p_dispatch_token;
 if not found then return null; end if;
 select * into o from public.orders where id=n.order_id and tenant_id=n.tenant_id;
 if not found then return jsonb_build_object('event',n.event,'order',null); end if;
 select * into t from public.tenants where id=o.tenant_id;
 select * into s from public.tenant_email_settings where tenant_id=o.tenant_id;
 v_key := case when n.event='order_ready' then 'order_ready_'||o.order_type else n.event end;
 select jsonb_build_object('key',d.template_key,'subject',coalesce(x.subject,d.subject),'body',coalesce(x.body,d.body),
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',upper(left(replace(o.id::text,'-',''),8)),'orderName',o.friendly_name,
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;
revoke all on function public.get_order_notification_payload_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_order_notification_payload_v1(uuid,uuid) to service_role;
