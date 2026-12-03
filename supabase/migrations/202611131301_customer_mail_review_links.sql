-- Bewertung & Social Media in the last customer mails (docs/ORDER_NOTIFICATIONS.md "Bewertung & Social Media").
-- Prepared migration ONLY. Never apply to production without review.
--
-- The "Geliefert" mail (delivered) and the "Abholbereit" mail (order_ready_pickup) show a block "Hat's geschmeckt?"
-- with a button to the restaurant's Google review page and links to its Google profile, Instagram and TikTok. The four
-- addresses are tenant data, edited in admin (Benachrichtigungen → Absender) through set_tenant_notification_settings_v1
-- like the other mail settings; the mail skeleton (supabase/functions/_shared/customer-mail.ts) renders the block.
-- Every address is optional and https only; an empty one is not shown, and without any the block is left out.
--
-- This migration adds only the four nullable columns and passes them through the existing functions:
--   * notification_settings_snapshot / set_tenant_notification_settings_v1: read and write (partial update, audited)
--   * customer_mail_business_json: the editor preview and the test mail
--   * get_order_notification_payload_v1: the real mails (tenant.links)

alter table public.tenant_email_settings
  add column google_review_url text,
  add column google_profile_url text,
  add column instagram_url text,
  add column tiktok_url text,
  add constraint tenant_email_settings_google_review_url_check check (google_review_url is null or (google_review_url ~ '^https://[^\s"''<>\\]+$' and length(google_review_url)<=500)),
  add constraint tenant_email_settings_google_profile_url_check check (google_profile_url is null or (google_profile_url ~ '^https://[^\s"''<>\\]+$' and length(google_profile_url)<=500)),
  add constraint tenant_email_settings_instagram_url_check check (instagram_url is null or (instagram_url ~ '^https://[^\s"''<>\\]+$' and length(instagram_url)<=500)),
  add constraint tenant_email_settings_tiktok_url_check check (tiktok_url is null or (tiktok_url ~ '^https://[^\s"''<>\\]+$' and length(tiktok_url)<=500));
comment on column public.tenant_email_settings.google_review_url is
  'Google review page (button "Auf Google bewerten" in the Geliefert/Abholbereit mails). https only; NULL: no button.';
comment on column public.tenant_email_settings.google_profile_url is 'Google Business profile, linked in the Geliefert/Abholbereit mails. https only.';
comment on column public.tenant_email_settings.instagram_url is 'Instagram profile, linked in the Geliefert/Abholbereit mails. https only.';
comment on column public.tenant_email_settings.tiktok_url is 'TikTok profile, linked in the Geliefert/Abholbereit mails. https only.';

-- The four links as the mail skeleton reads them (MailLinks); null values stay null.
create function public.customer_mail_links_json(s public.tenant_email_settings) returns jsonb
language sql immutable set search_path=public,pg_temp as $$
 select jsonb_build_object('googleReview',s.google_review_url,'googleProfile',s.google_profile_url,'instagram',s.instagram_url,'tiktok',s.tiktok_url) $$;
revoke all on function public.customer_mail_links_json(public.tenant_email_settings) from public,anon,authenticated;

create or replace function public.notification_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object(
  'senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
  'brandName',s.brand_name,'restaurantEmail',s.primary_email,'timezone',t.timezone,
  'tenantName',t.name,'emailDomain',s.email_domain,'domainStatus',coalesce(s.domain_status,'not_configured'),
  'googleReviewUrl',s.google_review_url,'googleProfileUrl',s.google_profile_url,'instagramUrl',s.instagram_url,'tiktokUrl',s.tiktok_url,
  'templates',(select coalesce(jsonb_agg(jsonb_build_object('key',d.template_key,
     'subject',x.subject,'body',x.body,'enabled',d.is_mandatory or coalesce(x.is_enabled,true),'mandatory',d.is_mandatory,
     'defaultSubject',d.subject,'defaultBody',d.body) order by d.template_key),'[]'::jsonb)
   from public.notification_template_defaults d
   left join public.tenant_notification_templates x on x.tenant_id=t.id and x.template_key=d.template_key))
 from public.tenants t left join public.tenant_email_settings s on s.tenant_id=t.id
 where t.id=p_tenant_id $$;
revoke all on function public.notification_settings_snapshot(uuid) from public,anon,authenticated;

-- 202610101903 plus the keys googleReviewUrl, googleProfileUrl, instagramUrl, tiktokUrl: an https address (at most 500
-- characters, no spaces, quotes or angle brackets), or empty/null to remove it.

create or replace function public.set_tenant_notification_settings_v1(p_tenant_id uuid,p_settings jsonb,p_channel text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_tpl jsonb; v_key text; v_email_re text := '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$';
 v_sender_email text; v_reply text; v_restaurant text; v_tz text; v_link text;
 v_links constant text[] := array['googleReviewUrl','googleProfileUrl','instagramUrl','tiktokUrl']; begin
 v_role := public.notification_actor_role(p_tenant_id,array['owner','admin']::public.user_role[],p_channel);
 perform public.assert_tenant_writable(p_tenant_id);
 if p_settings is null or jsonb_typeof(p_settings)<>'object' then raise exception 'settings must be an object' using errcode='22023'; end if;
 if exists(select 1 from jsonb_object_keys(p_settings) k where k not in
   ('senderName','senderEmail','replyToEmail','brandName','restaurantEmail','timezone','templates',
    'googleReviewUrl','googleProfileUrl','instagramUrl','tiktokUrl')) then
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
 foreach v_link in array v_links loop
  if p_settings ? v_link and (jsonb_typeof(p_settings->v_link) not in ('string','null')
    or nullif(btrim(p_settings->>v_link),'') !~ '^https://[^\s"''<>\\]+$' or length(btrim(p_settings->>v_link))>500) then
   raise exception 'invalid link address' using errcode='22023';
  end if;
 end loop;
 v_before := public.notification_settings_snapshot(p_tenant_id);

 insert into public.tenant_email_settings(tenant_id) values(p_tenant_id) on conflict (tenant_id) do nothing;
 update public.tenant_email_settings set
  sender_name=case when p_settings ? 'senderName' then nullif(btrim(p_settings->>'senderName'),'') else sender_name end,
  sender_email=case when p_settings ? 'senderEmail' then v_sender_email else sender_email end,
  reply_to_email=case when p_settings ? 'replyToEmail' then v_reply else reply_to_email end,
  brand_name=case when p_settings ? 'brandName' then nullif(btrim(p_settings->>'brandName'),'') else brand_name end,
  primary_email=case when p_settings ? 'restaurantEmail' then v_restaurant else primary_email end,
  google_review_url=case when p_settings ? 'googleReviewUrl' then nullif(btrim(p_settings->>'googleReviewUrl'),'') else google_review_url end,
  google_profile_url=case when p_settings ? 'googleProfileUrl' then nullif(btrim(p_settings->>'googleProfileUrl'),'') else google_profile_url end,
  instagram_url=case when p_settings ? 'instagramUrl' then nullif(btrim(p_settings->>'instagramUrl'),'') else instagram_url end,
  tiktok_url=case when p_settings ? 'tiktokUrl' then nullif(btrim(p_settings->>'tiktokUrl'),'') else tiktok_url end,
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

-- 202611011731 plus the links: the editor preview and the test mail show the block as the real mail does.
create or replace function public.customer_mail_business_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('name',t.name,'brandName',coalesce(s.brand_name,t.name),'currency',t.currency,'timezone',t.timezone,
  'phone',t.phone,'email',t.email,'logoUrl',t.logo_url,
  'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),''),
  'links',public.customer_mail_links_json(s))
 from public.tenants t left join public.tenant_email_settings s on s.tenant_id=t.id
 where t.id=p_tenant_id $$;
revoke all on function public.customer_mail_business_json(uuid) from public,anon,authenticated;

-- 202611032301 plus tenant.links.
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
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,'depositCents',i.deposit_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'depositCents',o.deposit_cents,'discounts',public.order_discounts(o.id),
   'vatBreakdown',public.order_vat_breakdown(o.id),'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,'logoUrl',t.logo_url,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),''),
   'links',public.customer_mail_links_json(s)),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;
revoke all on function public.get_order_notification_payload_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_order_notification_payload_v1(uuid,uuid) to service_role;
