-- Google Analytics, banner categories and AI refusal sequential SQL checks (Werbe-Tracking step 5). Each block raises
-- on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- N-01 grants unchanged: the shop configuration for anyone, the consent log for the service role only, set for members.
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  assert has_function_privilege(r,'public.get_shop_tracking_config_v1(uuid)','execute'),r||' may not read the shop configuration';
  assert r='service_role' or not has_function_privilege(r,'public.record_tracking_consent_v1(uuid,uuid,jsonb,text,text,text)','execute'),r||' records consent';
 end loop;
 assert not has_function_privilege('anon','public.set_ad_channel_v1(uuid,text,text,boolean,boolean,boolean,boolean,boolean,text,text,text)','execute'),'anon sets channels';
 assert not has_table_privilege('anon','public.tracking_consent_texts','select') and not has_table_privilege('authenticated','public.tracking_consent_events','select'),'log readable';
 raise notice 'PASS N-01 grants: configuration public, log closed, channels for members only';
end $$;

-- N-02 the owner sets up Google Analytics (measurement ID G-…); it has no label, server events, test mode or token.
do $$ declare v jsonb; begin
 v := gan.set(gan.u('91'),',''google_analytics'',p_pixel_id=>'' G-ABC123DEF4 '',p_enabled=>true,p_source=>''admin_ui''')::jsonb;
 assert v->>'status'='connected' and v->>'pixelId'='G-ABC123DEF4' and not (v->>'serverEvents')::boolean
  and not (v->>'supportsToken')::boolean and not (v->>'supportsTestCode')::boolean,v::text;
 assert exists(select 1 from public.tenant_admin_audit_events where action='ad_channel.updated' and target='google_analytics' and source='admin_ui'
  and actor_role='owner' and next->>'pixelId'='G-ABC123DEF4'),'not audited';
 assert gan.set(gan.u('91'),',''google_analytics'',p_pixel_id=>''g-abc123def4'',p_source=>''admin_ui''')='ERR:22023','lower case ID';
 assert gan.set(gan.u('91'),',''google_analytics'',p_pixel_id=>''AW-123456789'',p_source=>''admin_ui''')='ERR:22023','Ads ID as measurement ID';
 assert gan.set(gan.u('91'),',''google_analytics'',p_server=>true,p_source=>''admin_ui''')='ERR:22023','server events';
 assert gan.set(gan.u('91'),',''google_analytics'',p_test_mode=>true,p_test_event_code=>''TEST12345'',p_source=>''admin_ui''')='ERR:22023','test mode';
 assert gan.set(gan.u('91'),',''google_analytics'',p_conversion_label=>''AbC-dEf_12'',p_source=>''admin_ui''')='ERR:22023','label';
 v := gan.run('authenticated',gan.u('93'),format('select public.get_ad_channels_v1(%L,''ai'')::text',gan.t('a')))::jsonb;
 assert (select string_agg(c->>'provider',',') from jsonb_array_elements(v->'channels') c)='meta,tiktok,google_ads,google_analytics',v::text;
 assert v->'channels'->3->>'pixelId'='G-ABC123DEF4','the AI reads the channel';
 raise notice 'PASS N-02 owner sets up Google Analytics; wrong IDs, server events, test mode and a label are refused; the AI may read it';
end $$;

-- N-03 role checks: only owners and admins set a channel, and never a caller that declares itself as AI (any channel).
do $$ declare p text; n integer; begin
 select count(*) into n from public.tenant_admin_audit_events;
 foreach p in array array['meta','tiktok','google_ads','google_analytics'] loop
  assert gan.set(gan.u('93'),format(',%L,p_browser=>false,p_source=>''ai''',p))='ERR:42501','ai sets '||p;
  assert gan.set(gan.u('91'),format(',%L,p_browser=>false,p_source=>''ai''',p))='ERR:42501','owner as ai sets '||p;
  assert gan.set(gan.u('92'),format(',%L,p_browser=>false,p_source=>''admin_ui''',p))='ERR:42501','staff sets '||p;
  assert gan.run('anon',null,format('select public.set_ad_channel_v1(%L,%L,p_browser=>false)::text',gan.t('a'),p),true)='ERR:42501','anon sets '||p;
  assert gan.set(gan.u('91'),format(',%L,p_browser=>false,p_source=>''admin_ui''',p),gan.t('b'))='ERR:42501','foreign owner sets '||p;
 end loop;
 assert (select count(*) from public.tenant_admin_audit_events)=n,'a refused change was audited';
 assert (select (configuration->>'browser_events')::boolean from public.tenant_integrations where tenant_id=gan.t('a') and provider='google_analytics'),'refused change applied';
 -- An admin through the admin UI may.
 assert gan.set(gan.u('93'),',''google_analytics'',p_browser=>true,p_source=>''admin_ui''') not like 'ERR:%','admin';
 raise notice 'PASS N-03 the AI, staff, anon and a foreign owner cannot set any channel; owner and admin can';
end $$;

-- N-04 shop configuration: Google Analytics last, in the category "statistics", the short first layer and the
-- versioned text with its paragraph; not offered with browser events off; Google Analytics alone shows the banner.
do $$ declare v jsonb; begin
 v := gan.config();
 assert v->>'textVersion'='tc-2026-11-04' and v->>'summary'='Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.',v::text;
 assert v->'channels'='[{"provider":"meta","pixelId":"123456789012345"},{"provider":"google_analytics","pixelId":"G-ABC123DEF4"}]'::jsonb,(v->'channels')::text;
 assert (select string_agg((c->>'provider')||':'||(c->>'category'),',') from jsonb_array_elements(v->'vendors') c)='meta:marketing,google_analytics:statistics',(v->'vendors')::text;
 assert v->>'text' like 'Statistik A möchte mit deiner Einwilligung die Pixel und Tags%' and v->>'text' like '%Meta speichert Cookies%'
  and v->>'text' like '%Google Analytics speichert Cookies%' and v->>'text' like '%Google-Signale und Daten für personalisierte Werbung sind dabei ausgeschaltet%'
  and v->>'text' not like '%TikTok%' and v->>'text' not like '%Google Ads%' and v->>'text' not like '%{vendors}%',v->>'text';
 assert v::text not like '%token%','config leaks '||v::text;
 perform gan.set(gan.u('91'),',''google_analytics'',p_browser=>false,p_source=>''admin_ui''');
 assert gan.config()->'channels'='[{"provider":"meta","pixelId":"123456789012345"}]'::jsonb,'browser events off';
 perform gan.set(gan.u('91'),',''google_analytics'',p_browser=>true,p_source=>''admin_ui''');
 perform gan.set(gan.u('91'),',''meta'',p_enabled=>false,p_source=>''admin_ui''');
 v := gan.config();
 assert v->'channels'='[{"provider":"google_analytics","pixelId":"G-ABC123DEF4"}]'::jsonb and v->>'text' not like '%Meta%','google analytics alone '||v::text;
 perform gan.set(gan.u('91'),',''meta'',p_enabled=>true,p_source=>''admin_ui''');
 assert gan.config(gan.t('b'))='{"enabled":false}'::jsonb,'no channel: no banner';
 raise notice 'PASS N-04 configuration: Google Analytics as statistics, short text and versioned paragraphs; no channel, no banner';
end $$;

-- N-05 consent log: a choice for Google Analytics is recorded; another text version, an unknown vendor or a grant for a
-- channel that is off is refused; a withdrawal is still recorded after it was switched off. No IP is stored.
do $$ declare v jsonb; begin
 v := gan.record(gan.k('01'),'{"meta":false,"google_analytics":true}');
 assert v->>'status'='recorded' and v->>'action'='grant',v::text;
 assert (select marketing from public.tracking_consent_events where consent_id=gan.k('01'))='{"meta":false,"google_analytics":true}'::jsonb,'choice stored';
 assert (select network_hash is not null and text_version='tc-2026-11-04' from public.tracking_consent_events where consent_id=gan.k('01')),'hash/version';
 assert gan.record(gen_random_uuid(),'{"google_analytics":true}','tc-2026-10-30')->>'status'='outdated_consent','old text version accepted';
 assert gan.record(gen_random_uuid(),'{"google_analytics":true}','tc-2099-01-01')->>'status'='outdated_consent','unknown text version accepted';
 assert gan.record(gen_random_uuid(),'{"matomo":true}')->>'status'='invalid','unknown vendor';
 assert gan.record(gen_random_uuid(),'{"google_analytics":"yes"}')->>'status'='invalid','not a boolean';
 perform gan.set(gan.u('91'),',''google_analytics'',p_enabled=>false,p_source=>''admin_ui''');
 assert gan.record(gen_random_uuid(),'{"google_analytics":true}')->>'status'='outdated_consent','grant while off';
 assert gan.record(gan.k('01'),'{"meta":false,"google_analytics":false}')->>'action'='withdraw','withdrawal while off';
 perform gan.set(gan.u('91'),',''google_analytics'',p_enabled=>true,p_source=>''admin_ui''');
 raise notice 'PASS N-05 consent log takes Google Analytics; wrong text version, unknown vendors and grants for a switched-off channel are refused';
end $$;

-- N-06 orders: Google Analytics has no server events, so an order never gets an order_ad_events row for it.
do $$ declare o uuid; begin
 perform gan.record(gan.k('02'),'{"meta":false,"google_analytics":true}');
 o := gan.place(gan.k('02'));
 assert exists(select 1 from public.orders where id=o) and not exists(select 1 from public.order_ad_events where order_id=o),'event for a statistics-only consent';
 perform gan.record(gan.k('03'),'{"meta":true,"google_analytics":true}');
 o := gan.place(gan.k('03'));
 assert (select string_agg(provider,',') from public.order_ad_events where order_id=o)='meta','only Meta gets a server event';
 raise notice 'PASS N-06 orders write no server event for Google Analytics; Meta as before';
end $$;

-- N-07 statistics count the visitors who allowed Google Analytics per vendor, but not as "Werbung erlaubt" (any);
-- owners and admins only.
do $$ declare v jsonb; today date := (now() at time zone 'Europe/Berlin')::date; q text; begin
 q := format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''admin_ui'')::text',gan.t('a'),today-29,today);
 v := gan.run('authenticated',gan.u('91'),q)::jsonb;
 -- k01 withdrew, k02 Google Analytics only, k03 Meta and Google Analytics.
 assert (v->>'visitors')::integer=3 and v->'allowed'='{"any":1,"meta":1,"tiktok":0,"google_ads":0,"google_analytics":2}'::jsonb,v::text;
 assert gan.run('authenticated',gan.u('92'),q)='ERR:42501','staff reads the statistics';
 raise notice 'PASS N-07 statistics count the visitors who allowed Google Analytics, only Meta counts as advertising';
end $$;

-- N-08 "Werbung erlaubt" counts advertising only: 10 visitors, 4 allow only Google Analytics, 6 reject everything ->
-- allowed.any = 0 (0 %), allowed.google_analytics = 4.
do $$ declare v jsonb; today date := (now() at time zone 'Europe/Berlin')::date; begin
 insert into auth.users(id,email,created_at) values (gan.u('94'),'owner-b-gan@example.invalid',now());
 insert into public.tenant_users(tenant_id,user_id,role) values (gan.t('b'),gan.u('94'),'owner');
 insert into public.tracking_consent_events(tenant_id,consent_id,action,marketing,text_version,source)
 select gan.t('b'),gen_random_uuid(),case when i<=4 then 'grant' else 'deny' end,
  jsonb_build_object('meta',false,'tiktok',false,'google_ads',false,'google_analytics',i<=4),'tc-2026-11-04','shop_banner'
 from generate_series(1,10) i;
 v := gan.run('authenticated',gan.u('94'),format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''admin_ui'')::text',gan.t('b'),today-29,today))::jsonb;
 assert (v->>'visitors')::integer=10 and v->'allowed'='{"any":0,"meta":0,"tiktok":0,"google_ads":0,"google_analytics":4}'::jsonb,v::text;
 raise notice 'PASS N-08 visitors who allow only Google Analytics do not count as "Werbung erlaubt"';
end $$;
