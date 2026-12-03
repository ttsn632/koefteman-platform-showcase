-- Server purchase events sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- O-01 grants: the table for no API role, the helpers for none, context and result for the service role only, the
-- statistics for members (owner/admin checked inside), the order RPC still for the shop.
do $$ declare r text; f text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  assert not has_table_privilege(r,'public.order_ad_events','select') and not has_table_privilege(r,'public.order_ad_events','insert')
   and not has_table_privilege(r,'public.order_ad_events','update') and not has_table_privilege(r,'public.order_ad_events','delete'),r||' reaches order_ad_events';
  foreach f in array array['public.record_order_ad_consent(uuid,uuid,jsonb)','public.queue_order_ad_purchase(public.orders)',
    'public.order_ad_purchase_due(public.orders)','public.order_ad_match_value(text,text)','public.queue_order_ad_events()'] loop
   assert not has_function_privilege(r,f,'execute'),r||' may execute '||f;
  end loop;
 end loop;
 foreach f in array array['public.order_ad_event_context_v1(uuid,text,uuid)','public.finish_order_ad_event_v1(uuid,text,uuid,text,text,boolean)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 assert has_function_privilege('authenticated','public.get_tracking_consent_stats_v1(uuid,date,date,text)','execute'),'members may not read the statistics';
 assert not has_function_privilege('anon','public.get_tracking_consent_stats_v1(uuid,date,date,text)','execute'),'anon reads the statistics';
 assert has_function_privilege('anon','public.create_public_order_secure_v2(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb,jsonb)','execute'),'the shop lost the order RPC';
 raise notice 'PASS O-01 grants: events table and helpers closed, context and result service role only, statistics for members';
end $$;

-- O-02 banner text: the current version (since step 4 tc-2026-11-04) names Meta and TikTok server events and hashed
-- e-mail/phone in their own paragraphs (Google Ads is not active here, so its paragraph is absent); everybody is asked
-- again; a decision on the old wording is refused.
do $$ declare v jsonb; begin
 assert (select string_agg(version,',') from public.tracking_consent_texts where is_current)='tc-2026-11-04','current version';
 v := public.get_shop_tracking_config_v1(oe.t('a'));
 assert v->>'textVersion'='tc-2026-11-04' and v->>'text' like 'Werbe A möchte%'
  and v->>'text' like '%unser Server den Kauf an Meta%' and v->>'text' like '%unser Server den Kauf an TikTok%'
  and v->>'text' like '%als verschlüsselter Prüfwert (Hash)%' and v->>'text' like '%Cookie-Einstellungen%'
  and v->>'text' not like '%Google Ads%' and v->>'text' not like '%{vendors}%',v->>'text';
 assert v->'vendors'->0->>'purpose' like '%Conversions API%' and v->'vendors'->1->>'purpose' like '%Events API%',(v->'vendors')::text;
 assert public.record_tracking_consent_v1(oe.t('a'),gen_random_uuid(),'{"meta":true}','tc-2026-10-28','shop_banner')->>'status'='outdated_consent','old wording accepted';
 raise notice 'PASS O-02 the banner text names only active Meta/TikTok server events and hashed contact data; the old wording is outdated';
end $$;

-- O-03 consent gate in create_public_order_secure_v2: an event only for a vendor the latest decision of this consent ID
-- at this restaurant allows, on the current wording, at most 12 months old, with the channel's server events on. The
-- match data holds only that vendor's IDs plus IP and user agent from the request headers; anything else is dropped.
do $$ declare o uuid; e public.order_ad_events; begin
 perform oe.decide(oe.k('01'),'{"meta":true,"tiktok":false}');
 o := oe.place();
 assert oe.events(o)='','order without consent has an event';
 o := oe.place(oe.consent(oe.k('01'),'{"fbp":"fb.1.1700000000000.1234567890","fbc":"fb.1.1700000000000.AbC_d-1","ttp":"tt-cookie","ttclid":"click1"}'),'cash',
  '{"cf-connecting-ip":"198.51.100.23","user-agent":"Mozilla/5.0 (Test)"}');
 assert oe.events(o)='meta:pending',oe.events(o);
 select * into e from public.order_ad_events where order_id=o;
 assert e.event_id=o and e.consent_id=oe.k('01') and e.tenant_id=oe.t('a') and e.queued_at is null and e.sent_at is null,'event row';
 assert e.match='{"ip":"198.51.100.23","userAgent":"Mozilla/5.0 (Test)","fbp":"fb.1.1700000000000.1234567890","fbc":"fb.1.1700000000000.AbC_d-1"}'::jsonb,e.match::text;
 assert e.consent_snapshot->>'textVersion'='tc-2026-11-04' and e.consent_snapshot->>'action'='grant'
  and e.consent_snapshot->'marketing'='{"meta":true,"tiktok":false}'::jsonb and e.consent_snapshot ? 'decidedAt',e.consent_snapshot::text;
 assert oe.jobs(o)='','queued before the purchase moment';
 -- Malformed IDs are dropped; without an API request there is no IP or user agent.
 o := oe.place(oe.consent(oe.k('01'),'{"fbp":"fb.1.x.<script>","fbc":12}'));
 assert oe.events(o)='meta:pending' and (select match from public.order_ad_events where order_id=o) is null,'malformed match kept';
 -- Both vendors: each gets only its own IDs.
 perform oe.decide(oe.k('02'),'{"meta":true,"tiktok":true}');
 o := oe.place(oe.consent(oe.k('02'),'{"fbp":"fb.1.1700000000000.42","ttp":"01HABCDEF_ttp","ttclid":"E.C.P.abc-123"}'),'cash',
  '{"cf-connecting-ip":"2001:db8::7","user-agent":"UA"}');
 assert oe.events(o)='meta:pending,tiktok:pending',oe.events(o);
 assert (select match from public.order_ad_events where order_id=o and provider='meta')='{"ip":"2001:db8::7","userAgent":"UA","fbp":"fb.1.1700000000000.42"}'::jsonb,'meta match';
 assert (select match from public.order_ad_events where order_id=o and provider='tiktok')='{"ip":"2001:db8::7","userAgent":"UA","ttp":"01HABCDEF_ttp","ttclid":"E.C.P.abc-123"}'::jsonb,'tiktok match';
 -- Refusals: withdrawn, denied, old wording, older than 12 months, another version from the shop, unknown, another
 -- restaurant's consent ID, malformed snapshots. The order itself goes through every time.
 perform oe.decide(oe.k('03'),'{"meta":true}',p_age=>interval '2 minutes'); perform oe.decide(oe.k('03'),'{"meta":false}',p_action=>'withdraw');
 assert oe.events(oe.place(oe.consent(oe.k('03'))))='','withdrawn consent';
 perform oe.decide(oe.k('04'),'{"meta":false,"tiktok":false}',p_action=>'deny');
 assert oe.events(oe.place(oe.consent(oe.k('04'))))='','denied consent';
 perform oe.decide(oe.k('05'),'{"meta":true}','tc-2026-10-28');
 assert oe.events(oe.place(oe.consent(oe.k('05'),'{}','tc-2026-10-28')))='','consent to the old wording';
 perform oe.decide(oe.k('06'),'{"meta":true}',p_age=>interval '13 months');
 assert oe.events(oe.place(oe.consent(oe.k('06'))))='','consent older than 12 months';
 assert oe.events(oe.place(oe.consent(oe.k('01'),'{}','tc-2026-10-28')))='','shop sent another version';
 assert oe.events(oe.place(oe.consent(gen_random_uuid())))='','unknown consent ID';
 perform oe.decide(oe.k('07'),'{"meta":true}',p_tenant=>oe.t('b'));
 assert oe.events(oe.place(oe.consent(oe.k('07'))))='','consent of another restaurant';
 assert oe.events(oe.place('"not an object"'::jsonb))='' and oe.events(oe.place('{"consentId":"x"}'))='','malformed snapshot';
 -- TikTok without server events: only Meta.
 perform oe.channel(oe.t('a'),oe.u('91'),',''tiktok'',p_server=>false');
 assert oe.events(oe.place(oe.consent(oe.k('02'))))='meta:pending','server events off still recorded';
 perform oe.channel(oe.t('a'),oe.u('91'),',''tiktok'',p_server=>true');
 raise notice 'PASS O-03 events only with a current, unrevoked consent per vendor and channel; match data per vendor; the order never fails';
end $$;

-- O-04 purchase moment: cash when the restaurant accepts, online when paid; queued once as a repeatable ads.purchase
-- job; cancelled, refunded or failed before that moment, or the channel switched off, sends nothing.
do $$ declare o uuid; s uuid; begin
 o := oe.place(oe.consent(oe.k('02')));
 update public.orders set payment_status='paid' where id=o;
 assert oe.events(o)='meta:pending,tiktok:pending','a cash order counted before it was accepted';
 update public.orders set status='confirmed' where id=o;
 assert oe.events(o)='meta:queued,tiktok:queued',oe.events(o);
 assert oe.jobs(o)='meta:ads.purchase:pending:true,tiktok:ads.purchase:pending:true',oe.jobs(o);
 assert (select bool_and(queued_at is not null) from public.order_ad_events where order_id=o),'queued_at';
 assert (select bool_and(subject_type='order') from public.integration_jobs where subject_id=o),'subject';
 update public.orders set status='ready' where id=o;
 assert (select count(*) from public.integration_jobs where subject_id=o)=2,'queued twice';
 s := oe.place(oe.consent(oe.k('01')),'stripe');
 -- Accepted while unpaid, as staff could before 202611111001 (such rows are still in the database).
 alter table public.orders disable trigger orders_unpaid_online_status_guard;
 update public.orders set status='confirmed' where id=s;
 alter table public.orders enable trigger orders_unpaid_online_status_guard;
 assert oe.events(s)='meta:pending','an online order counted before it was paid';
 update public.orders set payment_status='paid' where id=s;
 assert oe.events(s)='meta:queued' and oe.jobs(s)='meta:ads.purchase:pending:true',oe.events(s);
 o := oe.place(oe.consent(oe.k('02')));
 update public.orders set status='cancelled' where id=o;
 assert oe.events(o)='meta:skipped:cancelled,tiktok:skipped:cancelled' and oe.jobs(o)='',oe.events(o);
 assert not exists(select 1 from public.order_ad_events where order_id=o and match is not null),'match kept after cancellation';
 s := oe.place(oe.consent(oe.k('01')),'stripe');
 update public.orders set payment_status='failed' where id=s;
 assert oe.events(s)='meta:skipped:cancelled','failed payment';
 o := oe.place(oe.consent(oe.k('02')));
 perform oe.channel(oe.t('a'),oe.u('91'),',''tiktok'',p_enabled=>false');
 update public.orders set status='confirmed' where id=o;
 assert oe.events(o)='meta:queued,tiktok:skipped:channel_off' and oe.jobs(o)='meta:ads.purchase:pending:true',oe.events(o);
 perform oe.channel(oe.t('a'),oe.u('91'),',''tiktok'',p_enabled=>true');
 o := oe.place();
 update public.orders set status='confirmed' where id=o;
 assert oe.jobs(o)='','order without events queued';
 raise notice 'PASS O-04 cash counts when accepted, online when paid, queued once; cancelled or switched-off channels send nothing';
end $$;

-- O-05 job context: value = total after all discounts incl. delivery fee, product IDs and quantities (no names), the
-- hashes only with advanced matching, consent re-checked, the shop URL; null for an order without event. A guest order
-- (online, since guests may not pay cash) has no external ID.
do $$ declare o uuid; v jsonb; begin
 o := oe.place(oe.consent(oe.k('02'),'{"fbp":"fb.1.1700000000000.42"}'),'stripe',p_user=>null);
 update public.orders set status='confirmed', payment_status='paid' where id=o;
 v := oe.run('service_role',null,format('select public.order_ad_event_context_v1(%L,''meta'',%L)::text',oe.t('a'),o))::jsonb;
 assert v->'event'->>'status'='queued' and v->'event'->>'eventId'=o::text and (v->'event'->>'consentGranted')::boolean
  and v->'event'->'match'->>'fbp'='fb.1.1700000000000.42' and v->'event'->>'queuedAt' is not null,(v->'event')::text;
 assert (v->'order'->>'totalCents')::integer=(select total_cents from public.orders where id=o) and v->'order'->>'currency'='EUR'
  and v->'order'->>'status'='confirmed',(v->'order')::text;
 assert v->'order'->'contents'=jsonb_build_array(jsonb_build_object('id',oe.p('01'),'quantity',2,'priceCents',750),
  jsonb_build_object('id',oe.p('02'),'quantity',1,'priceCents',250)),(v->'order'->'contents')::text;
 assert v::text not like '%Köfte%' and v::text not like '%Gast@%' and v::text not like '%gast@%' and v::text not like '%5550000%','context leaks contact data or names';
 assert v->'user'->>'emailHash'=encode(extensions.digest('gast@example.invalid','sha256'),'hex'),'email hash';
 assert v->'user'->>'phoneHash'=encode(extensions.digest('491515550000','sha256'),'hex'),'phone hash';
 assert v->'user'->>'phoneE164Hash'=encode(extensions.digest('+491515550000','sha256'),'hex'),'phone E.164 hash';
 assert not (v->'user' ? 'externalIdHash'),'guest has an external ID';
 assert v->>'shopUrl'='https://bestellen.werbe-a.example/' and (v->'channel'->>'enabled')::boolean and (v->'channel'->>'serverEvents')::boolean,v::text;
 perform oe.channel(oe.t('a'),oe.u('91'),',''meta'',p_advanced_matching=>false');
 v := oe.run('service_role',null,format('select public.order_ad_event_context_v1(%L,''meta'',%L)::text',oe.t('a'),o))::jsonb;
 assert v->'user'='{}'::jsonb and not (v->'channel'->>'advancedMatching')::boolean,'hashes without advanced matching';
 perform oe.channel(oe.t('a'),oe.u('91'),',''meta'',p_advanced_matching=>true');
 perform oe.decide(oe.k('02'),'{"meta":false,"tiktok":true}',p_age=>interval '50 seconds',p_action=>'change');
 v := oe.run('service_role',null,format('select public.order_ad_event_context_v1(%L,''meta'',%L)::text',oe.t('a'),o))::jsonb;
 assert not (v->'event'->>'consentGranted')::boolean,'withdrawal before sending not seen';
 assert (oe.run('service_role',null,format('select public.order_ad_event_context_v1(%L,''tiktok'',%L)::text',oe.t('a'),o))::jsonb->'event'->>'consentGranted')::boolean,'tiktok still allowed';
 perform oe.decide(oe.k('02'),'{"meta":true,"tiktok":true}',p_age=>interval '40 seconds',p_action=>'change');
 assert oe.run('service_role',null,format('select public.order_ad_event_context_v1(%L,''meta'',%L)::text',oe.t('a'),gen_random_uuid()))::jsonb='{"event":null}'::jsonb,'unknown order';
 assert oe.run('authenticated',oe.u('91'),format('select public.order_ad_event_context_v1(%L,''meta'',%L)::text',oe.t('a'),o))='ERR:42501','owner reads the context';
 raise notice 'PASS O-05 context: final total, product IDs, hashes only with advanced matching, consent re-checked, nothing in clear';
end $$;

-- O-06 result: sent clears the match data and records test mode; a rejected token or unknown pixel shows on the channel
-- card (token_invalid drops the verification); the next sent event clears it; only a queued event is finished.
do $$ declare o uuid; o2 uuid; begin
 o := oe.place(oe.consent(oe.k('02'),'{"fbp":"fb.1.1700000000000.42","ttp":"ttp1"}'),'cash','{"cf-connecting-ip":"198.51.100.24","user-agent":"UA"}');
 update public.orders set status='confirmed' where id=o;
 assert oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''meta'',%L,''sent'',null,true)::text',oe.t('a'),o),true)='true','finish';
 assert (select status='sent' and test_event and sent_at is not null and match is null and error_code is null from public.order_ad_events where order_id=o and provider='meta'),'sent row';
 assert oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''meta'',%L,''failed'',''rejected'')::text',oe.t('a'),o),true)='false','finished twice';
 update public.tenant_integrations set configuration=configuration||'{"token_verified_at":"2026-10-29T08:00:00Z"}' where tenant_id=oe.t('a') and provider='tiktok';
 assert oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''tiktok'',%L,''failed'',''token_invalid'')::text',oe.t('a'),o),true)='true','failed';
 assert (select status='failed' and error_code='token_invalid' and match is null and not test_event from public.order_ad_events where order_id=o and provider='tiktok'),'failed row';
 assert (select last_error='token_invalid' and not configuration ? 'token_verified_at' from public.tenant_integrations where tenant_id=oe.t('a') and provider='tiktok'),'card error';
 o2 := oe.place(oe.consent(oe.k('02')));
 update public.orders set status='confirmed' where id=o2;
 perform oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''tiktok'',%L,''sent'')::text',oe.t('a'),o2),true);
 assert (select last_error is null from public.tenant_integrations where tenant_id=oe.t('a') and provider='tiktok'),'error kept after a sent event';
 perform oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''meta'',%L,''skipped'',''consent_withdrawn'')::text',oe.t('a'),o2),true);
 assert (select status='skipped' and error_code='consent_withdrawn' and sent_at is null from public.order_ad_events where order_id=o2 and provider='meta'),'skipped row';
 assert oe.run('service_role',null,format('select public.finish_order_ad_event_v1(%L,''meta'',%L,''queued'')::text',oe.t('a'),o2))='ERR:22023','invalid status';
 raise notice 'PASS O-06 result clears match data, records test mode, shows a rejected token on the card and clears it after success';
end $$;

-- O-07 retention: match data at the latest after 7 days; events not due or not sent within 7 days end as expired;
-- recent events and the consent purge stay as they are.
do $$ declare old_pending uuid; old_queued uuid; fresh uuid; v jsonb; begin
 old_pending := oe.place(oe.consent(oe.k('01'),'{"fbp":"fb.1.1700000000000.1"}'));
 old_queued := oe.place(oe.consent(oe.k('01'),'{"fbp":"fb.1.1700000000000.2"}'));
 update public.orders set status='confirmed' where id=old_queued;
 fresh := oe.place(oe.consent(oe.k('01'),'{"fbp":"fb.1.1700000000000.3"}'));
 update public.order_ad_events set created_at=now()-interval '8 days' where order_id in (old_pending,old_queued);
 v := oe.run('service_role',null,'select public.purge_tracking_consent_v1()::text',true)::jsonb;
 assert (v->>'matches')::integer>=2 and v ? 'events',v::text;
 assert oe.events(old_pending)='meta:skipped:expired' and oe.events(old_queued)='meta:skipped:expired',oe.events(old_pending)||' '||oe.events(old_queued);
 assert (select match is null from public.order_ad_events where order_id=old_pending) and (select match is null from public.order_ad_events where order_id=old_queued),'old match kept';
 assert oe.events(fresh)='meta:pending' and (select match->>'fbp' from public.order_ad_events where order_id=fresh)='fb.1.1700000000000.3','recent event touched';
 assert (oe.run('service_role',null,'select public.purge_tracking_consent_v1()::text',true)::jsonb->>'matches')::integer=0,'second purge';
 raise notice 'PASS O-07 match data is cleared after 7 days at the latest; events not sent within 7 days expire';
end $$;

-- O-08 statistics: owners and admins, aggregates of the range only; staff, other restaurants and anon get nothing.
do $$ declare v jsonb; m jsonb; today date := (now() at time zone 'Europe/Berlin')::date; q text; begin
 q := format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''admin_ui'')::text',oe.t('a'),today-29,today);
 v := oe.run('authenticated',oe.u('91'),q)::jsonb;
 assert (v->>'active')::boolean,v::text;
 -- k01..k06 decided at A in the range (k06 13 months ago is outside): grant k01, k02 (+2 changes), k03 grant+withdraw,
 -- k04 deny, k05 grant on the old wording.
 assert v->'decisions'='{"grant":4,"deny":1,"change":2,"withdraw":1}'::jsonb,(v->'decisions')::text;
 assert (v->>'visitors')::integer=5 and v->'allowed'='{"any":3,"meta":3,"tiktok":1,"google_ads":0,"google_analytics":0}'::jsonb,v::text;
 m := (select p from jsonb_array_elements(v->'purchases') p where p->>'provider'='meta');
 assert (m->>'sent')::integer=0 and (m->>'test')::integer=1 and (m->>'skipped')::integer>=4 and (m->>'waiting')::integer>=1,m::text;
 assert (select string_agg(p->>'provider',',') from jsonb_array_elements(v->'purchases') p)='meta,tiktok',v::text;
 assert v::text not like '%ad000000-0000-4000-8009%' and v::text not like '%198.51.100%','statistics name a person';
 assert oe.run('authenticated',oe.u('92'),q)='ERR:42501','staff reads the statistics';
 assert oe.run('authenticated',oe.u('94'),q)='ERR:42501','owner of another restaurant';
 assert oe.run('anon',null,q)='ERR:42501','anon';
 assert oe.run('authenticated',oe.u('91'),format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''admin_ui'')::text',oe.t('a'),today,today-1))='ERR:22023','range';
 assert oe.run('authenticated',oe.u('91'),replace(q,'admin_ui','web'))='ERR:22023','source';
 v := oe.run('authenticated',oe.u('94'),format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''ai'')::text',oe.t('b'),today-29,today))::jsonb;
 assert v->'purchases'='[]'::jsonb and (v->>'visitors')::integer=1,v::text;
 raise notice 'PASS O-08 statistics: decisions, share allowed and purchase events per channel, owners/admins only';
end $$;
