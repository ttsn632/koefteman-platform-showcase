-- Customer mails v2 (UX v2, admin "Benachrichtigungen" → "E-Mails an Kunden"; docs/ORDER_NOTIFICATIONS.md "Kunden-E-Mails").
-- Prepared migration ONLY. Never apply to production without review.
--
-- The eight customer templates of D1 (202610101811) stay where they are: platform defaults in
-- notification_template_defaults, the tenant's own version in tenant_notification_templates (subject, text, switch,
-- updated_at/updated_by, RLS on with every privilege revoked from anon/authenticated, writes only through audited RPCs).
-- This migration adds:
--   * style values per tenant template, from fixed lists only: the accent colour (palette key) and whether the
--     order summary block shows in a status mail. The e-mail function renders a fixed HTML skeleton (logo, font,
--     order number, imprint); a template never carries HTML. NULL keeps the platform default, so nothing changes for
--     a tenant until it edits a template.
--   * the v2 rule for mandatory mails: only the two "Bestellung eingegangen" confirmations (cash / paid online) are
--     always sent; "Bestellung angenommen" gets a switch like the other status mails (still on unless switched off).
--   * the German placeholders of the v2 editor ({{vorname}} {{bestellnummer}} {{uhrzeit}} {{betrieb}} and more) next to
--     the existing ones, which keep working. The default texts are unchanged.
--   * get/set RPCs per template for the editor and any API client or AI agent acting for an owner/admin
--     (p_channel 'admin_ui' | 'api' | 'ai_agent', audited before/after), and the test-mail RPC whose recipient is always
--     the caller's own login address.
--   * accent, summary switch and the public logo address in the payload of the order-notifications function.

alter table public.tenant_notification_templates
  add column accent text,
  add column show_summary boolean,
  add constraint tenant_notification_templates_accent_check check (accent is null or accent in ('rot','indigo','kupfer','wald','tinte'));
comment on column public.tenant_notification_templates.accent is
  'Accent colour of the designed mail, a key of the fixed palette (supabase/functions/_shared/customer-mail.ts ACCENTS). NULL: rot.';
comment on column public.tenant_notification_templates.show_summary is
  'Order summary block in a status mail. NULL: the template default. The confirmations always show it.';

alter table public.notification_template_defaults add column show_summary boolean not null default false;
update public.notification_template_defaults set show_summary = template_key in ('order_placed','order_paid');
update public.notification_template_defaults set is_mandatory = template_key in ('order_placed','order_paid');

create or replace function public.notification_placeholders_valid(p_text text) returns boolean
language sql immutable set search_path=public,pg_temp as $$
 select not exists(select 1 from regexp_matches(coalesce(p_text,''),'\{\{\s*([^}]*?)\s*\}\}','g') m
  where m[1] not in ('customer_name','brand_name','order_number','order_name','order_total','order_items',
   'order_vat','ready_time','restaurant_phone','restaurant_address',
   'vorname','name','bestellnummer','uhrzeit','betrieb','bestellung','summe','mwst','telefon','adresse')) $$;
revoke all on function public.notification_placeholders_valid(text) from public,anon,authenticated;

-- One template as the editor shows it: the effective texts, the tenant's own values and the defaults.
create function public.customer_mail_template_json(p_tenant_id uuid,p_key text) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('key',d.template_key,'mandatory',d.is_mandatory,
  'enabled',d.is_mandatory or coalesce(x.is_enabled,true),
  'subject',x.subject,'body',x.body,'defaultSubject',d.subject,'defaultBody',d.body,
  'accent',x.accent,'showSummary',x.show_summary,'defaultShowSummary',d.show_summary,
  'updatedAt',x.updated_at)
 from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=p_tenant_id and x.template_key=d.template_key
 where d.template_key=p_key $$;
revoke all on function public.customer_mail_template_json(uuid,text) from public,anon,authenticated;

-- The business details the designed mail shows (header, imprint); the same in the payload and the preview.
create function public.customer_mail_business_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('name',t.name,'brandName',coalesce(s.brand_name,t.name),'currency',t.currency,'timezone',t.timezone,
  'phone',t.phone,'email',t.email,'logoUrl',t.logo_url,
  'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),''))
 from public.tenants t left join public.tenant_email_settings s on s.tenant_id=t.id
 where t.id=p_tenant_id $$;
revoke all on function public.customer_mail_business_json(uuid) from public,anon,authenticated;

-- The editor: all eight templates and the business details for the preview. Owners and admins.
create function public.get_customer_mail_templates_v1(p_tenant_id uuid,p_channel text default 'api')
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 perform public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
 return jsonb_build_object('business',public.customer_mail_business_json(p_tenant_id),
  'templates',(select coalesce(jsonb_agg(public.customer_mail_template_json(p_tenant_id,d.template_key) order by d.template_key),'[]'::jsonb)
   from public.notification_template_defaults d));
end $$;
revoke all on function public.get_customer_mail_templates_v1(uuid,text) from public,anon;
grant execute on function public.get_customer_mail_templates_v1(uuid,text) to authenticated;

-- Partial update of one template: only the keys present change. subject/body: text with the allowed placeholders,
-- empty or null uses the platform default. enabled: false is refused for a mandatory template. accent: a palette key
-- or null. showSummary: boolean or null. Anything else (HTML, colours outside the palette, other keys) is refused.
create function public.set_customer_mail_template_v1(p_tenant_id uuid,p_key text,p_template jsonb,p_channel text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; d public.notification_template_defaults%rowtype;
 v_subject text; v_body text; v_accent text; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
 perform public.assert_tenant_writable(p_tenant_id);
 select * into d from public.notification_template_defaults where template_key=p_key;
 if not found then raise exception 'unknown template %',coalesce(p_key,'null') using errcode='22023'; end if;
 if p_template is null or jsonb_typeof(p_template)<>'object' then raise exception 'template must be an object' using errcode='22023'; end if;
 if exists(select 1 from jsonb_object_keys(p_template) k where k not in ('subject','body','enabled','accent','showSummary')) then
  raise exception 'unknown template key' using errcode='22023';
 end if;
 if (p_template ? 'subject' and jsonb_typeof(p_template->'subject') not in ('string','null'))
   or (p_template ? 'body' and jsonb_typeof(p_template->'body') not in ('string','null'))
   or (p_template ? 'accent' and jsonb_typeof(p_template->'accent') not in ('string','null'))
   or (p_template ? 'enabled' and jsonb_typeof(p_template->'enabled')<>'boolean')
   or (p_template ? 'showSummary' and jsonb_typeof(p_template->'showSummary') not in ('boolean','null')) then
  raise exception 'invalid template value' using errcode='22023';
 end if;
 v_subject := nullif(btrim(p_template->>'subject'),'');
 v_body := nullif(btrim(p_template->>'body'),'');
 v_accent := nullif(btrim(p_template->>'accent'),'');
 if v_subject ~ '[\r\n]' or length(v_subject)>200 or length(v_body)>5000 then
  raise exception 'template text too long or subject with a line break' using errcode='22023';
 end if;
 if not public.notification_placeholders_valid(v_subject) or not public.notification_placeholders_valid(v_body) then
  raise exception 'unknown placeholder in template %',p_key using errcode='22023';
 end if;
 if v_accent is not null and v_accent not in ('rot','indigo','kupfer','wald','tinte') then
  raise exception 'accent must be a palette colour' using errcode='22023';
 end if;
 if d.is_mandatory and (p_template->>'enabled')::boolean is false then
  raise exception 'template % cannot be disabled',p_key using errcode='22023';
 end if;
 v_before := public.customer_mail_template_json(p_tenant_id,p_key);
 insert into public.tenant_notification_templates(tenant_id,template_key,subject,body,is_enabled,accent,show_summary,updated_at,updated_by)
 values(p_tenant_id,p_key,v_subject,v_body,coalesce((p_template->>'enabled')::boolean,true),v_accent,(p_template->>'showSummary')::boolean,now(),auth.uid())
 on conflict (tenant_id,template_key) do update set
  subject=case when p_template ? 'subject' then excluded.subject else tenant_notification_templates.subject end,
  body=case when p_template ? 'body' then excluded.body else tenant_notification_templates.body end,
  is_enabled=case when p_template ? 'enabled' then excluded.is_enabled else tenant_notification_templates.is_enabled end,
  accent=case when p_template ? 'accent' then excluded.accent else tenant_notification_templates.accent end,
  show_summary=case when p_template ? 'showSummary' then excluded.show_summary else tenant_notification_templates.show_summary end,
  updated_at=now(),updated_by=auth.uid();
 v_after := public.customer_mail_template_json(p_tenant_id,p_key);
 insert into public.tenant_notification_audit_events(tenant_id,actor_user_id,actor_role,channel,action,target,details)
 values(p_tenant_id,auth.uid(),v_role,p_channel,'customer_mail_template.update',p_key,
  jsonb_build_object('before',v_before-'defaultSubject'-'defaultBody'-'updatedAt','after',v_after-'defaultSubject'-'defaultBody'-'updatedAt'));
 return v_after;
end $$;
revoke all on function public.set_customer_mail_template_v1(uuid,text,jsonb,text) from public,anon;
grant execute on function public.set_customer_mail_template_v1(uuid,text,jsonb,text) to authenticated;

-- Test mail ("Testmail an mich"): called by the admin Worker with the caller's own JWT. The recipient is the login
-- address of auth.uid(), never an address from the request, so a test mail can only reach the person who asked for it.
-- Owners and admins of an active tenant; at most 5 test mails per person and tenant in 10 minutes. Audited without
-- the address. Returns what the Worker needs to render and send with the tenant's sender.
create function public.begin_customer_mail_test_v1(p_tenant_id uuid,p_template_key text,p_channel text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_to text; s public.tenant_email_settings%rowtype; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
 perform public.assert_tenant_writable(p_tenant_id);
 if not exists(select 1 from public.notification_template_defaults where template_key=p_template_key) then
  raise exception 'unknown template %',coalesce(p_template_key,'null') using errcode='22023';
 end if;
 select email into v_to from auth.users where id=auth.uid();
 if v_to is null or v_to !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then
  raise exception 'no login e-mail address' using errcode='22023', hint='no_login_email';
 end if;
 if (select count(*) from public.tenant_notification_audit_events where tenant_id=p_tenant_id and actor_user_id=auth.uid()
   and action='customer_mail.test' and created_at>now()-interval '10 minutes')>=5 then
  raise exception 'too many test mails' using errcode='P0001', hint='test_mail_limit';
 end if;
 insert into public.tenant_notification_audit_events(tenant_id,actor_user_id,actor_role,channel,action,target,details)
 values(p_tenant_id,auth.uid(),v_role,p_channel,'customer_mail.test',p_template_key,'{}'::jsonb);
 select * into s from public.tenant_email_settings where tenant_id=p_tenant_id;
 return jsonb_build_object('to',v_to,'business',public.customer_mail_business_json(p_tenant_id),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'emailDomain',s.email_domain,'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;
revoke all on function public.begin_customer_mail_test_v1(uuid,text,text) from public,anon;
grant execute on function public.begin_customer_mail_test_v1(uuid,text,text) to authenticated;

-- The function's payload (last defined in 202610231501_promotions.sql), plus accent, summary switch and the logo.
create or replace function public.get_order_notification_payload_v1(p_id uuid,p_dispatch_token uuid)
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
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true),'accent',x.accent,'showSummary',coalesce(x.show_summary,d.show_summary))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'discounts',public.order_discounts(o.id),
   'vatBreakdown',public.order_vat_breakdown(o.id),'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,'logoUrl',t.logo_url,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;
revoke all on function public.get_order_notification_payload_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_order_notification_payload_v1(uuid,uuid) to service_role;
