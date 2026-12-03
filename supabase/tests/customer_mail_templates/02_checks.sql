-- Customer mail templates (202611011731): SQL checks. Each block raises on failure and prints PASS on success. Blocks keep
-- their effects and build on each other.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- C-00 grants and RLS: the template tables stay closed to the API (RLS on, no privileges for anon/authenticated); the
-- editor RPCs are for signed-in users, the helpers internal, the payload for the service role only; anon reaches nothing.
do $$ declare f text; p text; begin
  foreach f in array array['public.get_customer_mail_templates_v1(uuid,text)','public.set_customer_mail_template_v1(uuid,text,jsonb,text)',
    'public.begin_customer_mail_test_v1(uuid,text,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.customer_mail_template_json(uuid,text)','public.customer_mail_business_json(uuid)','public.notification_placeholders_valid(text)'] loop
    assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'helper exposed: '||f;
  end loop;
  assert not has_function_privilege('authenticated','public.get_order_notification_payload_v1(uuid,uuid)','execute'),'payload for members';
  assert has_function_privilege('service_role','public.get_order_notification_payload_v1(uuid,uuid)','execute'),'payload for the function';
  foreach p in array array['select','insert','update','delete'] loop
    assert not has_table_privilege('anon','public.tenant_notification_templates',p) and not has_table_privilege('authenticated','public.tenant_notification_templates',p),
      'API may '||p||' tenant_notification_templates';
    assert not has_table_privilege('authenticated','public.notification_template_defaults',p),'API may '||p||' notification_template_defaults';
  end loop;
  assert (select relrowsecurity from pg_class where oid='public.tenant_notification_templates'::regclass),'RLS off';
  raise notice 'PASS C-00 template tables closed to the API (RLS on), RPCs for members, helpers and payload not exposed';
end $$;

-- C-01 the eight templates with the v2 rule: only the two order-received confirmations are mandatory; defaults are the
-- texts of before (nothing changes until a tenant edits), since 202611012301 with the German placeholders of the
-- editor; the confirmations show the summary by default.
do $$ declare v jsonb; begin
  v := cm.step('owner_a','select public.get_customer_mail_templates_v1(''c5000000-0000-4000-8000-00000000000a'',''admin_ui'')::text')::jsonb;
  assert jsonb_array_length(v->'templates')=8,'eight templates '||v::text;
  assert (select string_agg(e->>'key',',' order by e->>'key') from jsonb_array_elements(v->'templates') e where (e->>'mandatory')::boolean)='order_paid,order_placed','mandatory';
  assert (select bool_and((e->>'enabled')::boolean and e->>'subject' is null and e->>'body' is null and e->>'accent' is null) from jsonb_array_elements(v->'templates') e),'all default and on';
  assert (select string_agg(e->>'key',',' order by e->>'key') from jsonb_array_elements(v->'templates') e where (e->>'defaultShowSummary')::boolean)='order_paid,order_placed','summary defaults';
  assert not exists(select 1 from public.notification_template_defaults where subject||body ~ '\{\{(customer_name|brand_name|order_number|ready_time|order_items|order_total|order_vat)\}\}'),'original placeholder left in a default';
  assert (select e->>'defaultBody' like 'Hallo {{vorname}},%Deine Bestellung bei {{betrieb}} wurde angenommen.%' from jsonb_array_elements(v->'templates') e where e->>'key'='order_confirmed'),'default text unchanged';
  assert v->'business'->>'brandName'='CM Grill A' and v->'business'->>'logoUrl'='https://grill-a.invalid/logo.png' and v->'business'->>'address'='Hauptstr. 1, 97070 Würzburg','business '||(v->'business')::text;
  raise notice 'PASS C-01 eight templates, only the order-received confirmations mandatory, defaults unchanged';
end $$;

-- C-02 an owner/admin edits one template: partial update, German placeholders, palette accent, summary switch, audit.
do $$ declare v jsonb; begin
  v := cm.set('owner_a','c5000000-0000-4000-8000-00000000000a','order_ready_pickup','{"subject":"Abholbereit: {{bestellnummer}}","body":"Hallo {{vorname}},\n\nbis gleich bei {{betrieb}} um {{uhrzeit}}!","accent":"kupfer","showSummary":true}')::jsonb;
  assert v->>'subject'='Abholbereit: {{bestellnummer}}' and v->>'accent'='kupfer' and (v->>'showSummary')::boolean and (v->>'enabled')::boolean,'stored '||v::text;
  v := cm.set('admin_a','c5000000-0000-4000-8000-00000000000a','order_ready_pickup','{"enabled":false}','api')::jsonb;
  assert not (v->>'enabled')::boolean and v->>'subject'='Abholbereit: {{bestellnummer}}' and v->>'accent'='kupfer','switch keeps the texts '||v::text;
  v := cm.set('owner_a','c5000000-0000-4000-8000-00000000000a','order_confirmed','{"enabled":false}','ai_agent')::jsonb;
  assert not (v->>'enabled')::boolean,'"Bestellung angenommen" can be switched off now';
  v := cm.set('owner_a','c5000000-0000-4000-8000-00000000000a','order_ready_pickup','{"subject":"","accent":null}')::jsonb;
  assert v->>'subject' is null and v->>'accent' is null and v->>'body' like 'Hallo {{vorname}}%','clearing returns to the default';
  assert (select count(*) from public.tenant_notification_audit_events where tenant_id='c5000000-0000-4000-8000-00000000000a' and action='customer_mail_template.update')=4,'audited';
  assert (select count(*) from public.tenant_notification_audit_events where tenant_id='c5000000-0000-4000-8000-00000000000a' and action='customer_mail_template.update'
    and channel='ai_agent' and target='order_confirmed' and actor_user_id=cm.uid('owner_a') and actor_role='owner'
    and (details->'before'->>'enabled')::boolean and not (details->'after'->>'enabled')::boolean)=1,'audit before/after with channel';
  assert (select updated_by from public.tenant_notification_templates where tenant_id='c5000000-0000-4000-8000-00000000000a' and template_key='order_ready_pickup')=cm.uid('owner_a'),'updated_by';
  raise notice 'PASS C-02 owner/admin edit one template partially; German placeholders, palette accent and summary stored; audited';
end $$;

-- C-03 refused: mandatory switched off, unknown placeholders, HTML-ish or foreign style values, unknown keys or
-- templates, line breaks in the subject, other roles, other tenants, a suspended tenant, a bad channel.
do $$ declare a constant text := 'c5000000-0000-4000-8000-00000000000a'; r text; begin
  assert cm.set('owner_a',a,'order_placed','{"enabled":false}')='ERR:22023','mandatory cash';
  assert cm.set('owner_a',a,'order_paid','{"enabled":false}')='ERR:22023','mandatory online';
  assert cm.set('owner_a',a,'order_paid','{"body":"Hallo {{customer_email}}"}')='ERR:22023','unknown placeholder';
  assert cm.set('owner_a',a,'order_paid','{"accent":"#ff0000"}')='ERR:22023','accent outside the palette';
  assert cm.set('owner_a',a,'order_paid','{"html":"<b>x</b>"}')='ERR:22023','free HTML key';
  assert cm.set('owner_a',a,'order_paid','{"enabled":"no"}')='ERR:22023','enabled not boolean';
  assert cm.set('owner_a',a,'order_paid','{"subject":"A\nBcc: x"}')='ERR:22023','line break in the subject';
  assert cm.set('owner_a',a,'newsletter','{"subject":"x"}')='ERR:22023','unknown template';
  assert cm.set('owner_a',a,'order_paid','{"subject":"x"}','browser')='ERR:22023','unknown channel';
  assert cm.set('staff_a',a,'order_paid','{"subject":"x"}')='ERR:42501','staff';
  assert cm.set('owner_b',a,'order_paid','{"subject":"x"}')='ERR:42501','other tenant';
  assert cm.set('owner_s','c5000000-0000-4000-8000-000000000005','order_paid','{"subject":"x"}')='ERR:42501','suspended tenant';
  assert cm.step('anon',format('select public.get_customer_mail_templates_v1(%L)::text',a))='ERR:42501','anon';
  assert cm.step('staff_a',format('select public.get_customer_mail_templates_v1(%L)::text',a))='ERR:42501','staff reads';
  assert cm.step('owner_b',format('select public.get_customer_mail_templates_v1(%L)::text',a))='ERR:42501','other tenant reads';
  -- RLS: no direct access through the table for members of the tenant.
  r := cm.step('owner_a','select count(*)::text from public.tenant_notification_templates');
  assert r='ERR:42501','owner reads the table directly: '||r;
  r := cm.step('owner_a',format('insert into public.tenant_notification_templates(tenant_id,template_key,is_enabled) values(%L,''order_paid'',false) returning 1',a));
  assert r='ERR:42501','owner writes the table directly: '||r;
  assert (select count(*) from public.tenant_notification_audit_events where tenant_id=a::uuid and action='customer_mail_template.update')=4,'refused calls not audited';
  raise notice 'PASS C-03 mandatory stay on; unknown placeholders, foreign style values, HTML, other roles/tenants and direct table access refused';
end $$;

-- C-04 test mail: the recipient is always the caller's own login address; owners/admins of an active tenant only;
-- at most 5 per person and tenant in 10 minutes; audited without the address.
do $$ declare a constant text := 'c5000000-0000-4000-8000-00000000000a'; v jsonb; i int; begin
  v := cm.test_mail('owner_a',a)::jsonb;
  assert v->>'to'='owner-a@example.invalid','to the caller '||v::text;
  assert v->'business'->>'brandName'='CM Grill A' and v->'email' ? 'senderEmail','render data';
  assert (cm.test_mail('admin_a',a)::jsonb)->>'to'='admin-a@example.invalid','admin gets it at their own address';
  assert cm.test_mail('staff_a',a)='ERR:42501','staff';
  assert cm.test_mail('owner_b',a)='ERR:42501','other tenant';
  assert cm.test_mail('owner_s','c5000000-0000-4000-8000-000000000005')='ERR:42501','suspended';
  assert cm.test_mail('nomail',a)='ERR:22023:no_login_email','no login address';
  assert cm.test_mail('owner_a',a,'newsletter')='ERR:22023','unknown template';
  for i in 1..4 loop assert (cm.test_mail('owner_a',a)::jsonb)->>'to'='owner-a@example.invalid'; end loop;
  assert cm.test_mail('owner_a',a)='ERR:P0001:test_mail_limit','sixth test mail in 10 minutes';
  assert (cm.test_mail('admin_a',a)::jsonb)->>'to'='admin-a@example.invalid','the limit is per person';
  assert (select count(*) from public.tenant_notification_audit_events where tenant_id=a::uuid and action='customer_mail.test' and actor_user_id=cm.uid('owner_a'))=5,'audited';
  assert not exists(select 1 from public.tenant_notification_audit_events where action='customer_mail.test' and details::text like '%@%'),'no address in the audit';
  raise notice 'PASS C-04 test mail only to the caller''s own login address, managers of an active tenant, limited and audited';
end $$;

-- C-05 the function's payload carries accent, summary switch and logo; a disabled optional template stays disabled,
-- a mandatory one is always on.
do $$ declare a constant uuid := 'c5000000-0000-4000-8000-00000000000a'; o uuid; n public.order_notification_outbox; v jsonb; begin
  perform cm.set('owner_a',a::text,'order_placed','{"accent":"indigo","subject":"Danke {{vorname}}!"}');
  insert into public.orders(tenant_id,customer_name,customer_email,customer_phone,payment_method,order_type,subtotal_cents,total_cents)
   values(a,'Lena Beispiel','lena@example.invalid','+490000','cash','pickup',1200,1200) returning id into o;
  insert into public.order_items(tenant_id,order_id,product_name,unit_price_cents,quantity,line_total_cents) values(a,o,'Köfte',600,2,1200);
  select * into n from public.order_notification_outbox where order_id=o and event='order_placed';
  assert n.id is not null,'outbox row';
  v := public.get_order_notification_payload_v1(n.id,n.dispatch_token);
  assert v->'template'->>'accent'='indigo' and (v->'template'->>'showSummary')::boolean and (v->'template'->>'enabled')::boolean,'template '||(v->'template')::text;
  assert v->'template'->>'subject'='Danke {{vorname}}!','tenant subject';
  assert v->'tenant'->>'logoUrl'='https://grill-a.invalid/logo.png','logo';
  raise notice 'PASS C-05 payload with accent, summary switch and logo for the designed mail';
end $$;

-- C-06 Bewertung & Social Media (202611131301): the four links are tenant data, written by owners/admins through
-- set_tenant_notification_settings_v1 (partial, trimmed, https only, audited), read back in the settings, the editor's
-- business details and the function's payload (tenant.links); empty clears; nothing else accepted.
do $$ declare a constant text := 'c5000000-0000-4000-8000-00000000000a'; o uuid; n public.order_notification_outbox; v jsonb;
  set_links text := 'select public.set_tenant_notification_settings_v1(%L,%L::jsonb,''admin_ui'')::text'; begin
  v := cm.step('owner_a',format('select public.get_tenant_notification_settings_v1(%L)::text',a))::jsonb;
  assert v ? 'googleReviewUrl' and v->>'googleReviewUrl' is null and v->>'instagramUrl' is null,'empty at first '||v::text;
  v := cm.step('owner_a',format(set_links,a,'{"googleReviewUrl":" https://g.page/r/grill-a/review ","instagramUrl":"https://www.instagram.com/grill_a/"}'))::jsonb;
  assert v->>'googleReviewUrl'='https://g.page/r/grill-a/review' and v->>'instagramUrl'='https://www.instagram.com/grill_a/' and v->>'tiktokUrl' is null,'stored trimmed '||v::text;
  v := cm.step('admin_a',format(set_links,a,'{"tiktokUrl":"https://www.tiktok.com/@grill_a","googleProfileUrl":"https://maps.app.goo.gl/grillA?g=1&h=2"}'))::jsonb;
  assert v->>'googleReviewUrl'='https://g.page/r/grill-a/review' and v->>'tiktokUrl'='https://www.tiktok.com/@grill_a','partial update keeps the others';
  v := cm.step('owner_a',format(set_links,a,'{"instagramUrl":""}'))::jsonb;
  assert v->>'instagramUrl' is null and v->>'tiktokUrl' is not null,'empty clears one link';
  v := cm.step('owner_a',format(set_links,a,'{"instagramUrl":"https://www.instagram.com/grill_a/"}'))::jsonb;
  -- Refused: not https, script, quotes or spaces, too long, not a string, other roles/tenants, suspended, direct writes.
  assert cm.step('owner_a',format(set_links,a,'{"googleReviewUrl":"http://g.page/r/x"}'))='ERR:22023','http';
  assert cm.step('owner_a',format(set_links,a,'{"googleReviewUrl":"javascript:alert(1)"}'))='ERR:22023','javascript';
  assert cm.step('owner_a',format(set_links,a,'{"instagramUrl":"https://x.invalid/\"><script>"}'))='ERR:22023','quote';
  assert cm.step('owner_a',format(set_links,a,'{"tiktokUrl":"https://x.invalid/a b"}'))='ERR:22023','space';
  assert cm.step('owner_a',format(set_links,a,jsonb_build_object('tiktokUrl','https://x.invalid/'||repeat('a',500))))='ERR:22023','too long';
  assert cm.step('owner_a',format(set_links,a,'{"tiktokUrl":42}'))='ERR:22023','not a string';
  assert cm.step('owner_a',format(set_links,a,'{"facebookUrl":"https://facebook.com/x"}'))='ERR:22023','unknown key';
  assert cm.step('staff_a',format(set_links,a,'{"tiktokUrl":"https://www.tiktok.com/@evil"}'))='ERR:42501','staff';
  assert cm.step('owner_b',format(set_links,a,'{"tiktokUrl":"https://www.tiktok.com/@evil"}'))='ERR:42501','other tenant';
  assert cm.step('owner_s',format(set_links,'c5000000-0000-4000-8000-000000000005','{"tiktokUrl":"https://www.tiktok.com/@s"}'))='ERR:42501','suspended';
  assert cm.step('owner_a',format('update public.tenant_email_settings set tiktok_url=''https://www.tiktok.com/@evil'' where tenant_id=%L returning 1',a))='ERR:42501','direct write';
  begin update public.tenant_email_settings set google_review_url='http://g.page/x' where tenant_id=a::uuid; raise exception 'check'; exception when check_violation then null; end;
  assert (select google_review_url='https://g.page/r/grill-a/review' and tiktok_url='https://www.tiktok.com/@grill_a' from public.tenant_email_settings where tenant_id=a::uuid),'refused calls change nothing';
  assert (select count(*) from public.tenant_notification_audit_events where tenant_id=a::uuid and action='notification_settings.update'
    and details->'after' ? 'googleReviewUrl')=4,'audited with before/after';
  -- The editor preview / test mail and the real mail get the same links.
  v := cm.step('owner_a',format('select public.get_customer_mail_templates_v1(%L,''admin_ui'')::text',a))::jsonb;
  assert v->'business'->'links'='{"googleReview":"https://g.page/r/grill-a/review","googleProfile":"https://maps.app.goo.gl/grillA?g=1&h=2","instagram":"https://www.instagram.com/grill_a/","tiktok":"https://www.tiktok.com/@grill_a"}'::jsonb,
    'business links '||(v->'business'->'links')::text;
  insert into public.orders(tenant_id,customer_name,customer_email,customer_phone,payment_method,order_type,subtotal_cents,total_cents)
   values(a::uuid,'Lena Beispiel','lena@example.invalid','+490000','cash','pickup',1200,1200) returning id into o;
  select * into n from public.order_notification_outbox where order_id=o and event='order_placed';
  v := public.get_order_notification_payload_v1(n.id,n.dispatch_token);
  assert v->'tenant'->'links'->>'googleReview'='https://g.page/r/grill-a/review' and v->'tenant'->'links'->>'tiktok'='https://www.tiktok.com/@grill_a','payload '||(v->'tenant')::text;
  v := cm.step('owner_b',format('select public.get_customer_mail_templates_v1(%L,''admin_ui'')::text','c5000000-0000-4000-8000-00000000000b'))::jsonb;
  assert v->'business'->'links'='{"googleReview":null,"googleProfile":null,"instagram":null,"tiktok":null}'::jsonb,'a tenant without settings row: all null '||(v->'business')::text;
  assert not has_function_privilege('authenticated','public.customer_mail_links_json(public.tenant_email_settings)','execute'),'helper exposed';
  raise notice 'PASS C-06 review/social links: owners/admins set them (https only, partial, audited); preview, test mail and payload carry them';
end $$;
