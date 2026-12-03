-- Google Ads conversion and consent mode sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- G-01 grants unchanged: the shop configuration for anyone, the channel helper for the service role only.
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  assert has_function_privilege(r,'public.get_shop_tracking_config_v1(uuid)','execute'),r||' may not read the shop configuration';
  assert r='service_role' or not has_function_privilege(r,'public.shop_tracking_channels(uuid)','execute'),r||' may execute shop_tracking_channels';
 end loop;
 assert has_function_privilege('authenticated','public.get_tracking_consent_stats_v1(uuid,date,date,text)','execute'),'members may not read the statistics';
 assert not has_function_privilege('anon','public.get_tracking_consent_stats_v1(uuid,date,date,text)','execute'),'anon reads the statistics';
 raise notice 'PASS G-01 grants: configuration public, channel helper closed, statistics for members';
end $$;

-- G-02 banner text tc-2026-11-04 (Meta+Google fixture): Meta keeps pages/products/cart and matching ads; Google Ads only
-- the purchase conversion from the browser (no page/product/cart, no personalised ads), e-mail/phone as hash; inactive
-- TikTok is not described; Google's purpose names consent mode and enhanced conversions; a decision on the wording of
-- step 3 is refused.
do $$ declare v jsonb; purpose text; begin
 assert (select string_agg(version,',') from public.tracking_consent_texts where is_current)='tc-2026-11-04','current version';
 v := ga.config(ga.t('a'));
 assert v->>'textVersion'='tc-2026-11-04' and v->>'text' like 'Google A möchte%'
  and v->>'text' like '%Meta speichert Cookies%' and v->>'text' like '%passende Werbung zeigen%'
  and v->>'text' like '%meldet nur den Kauf aus deinem Browser%' and v->>'text' like '%keine Seiten-, Produkt- oder Warenkorb-Ereignisse%'
  and v->>'text' like '%keine Daten für personalisierte Werbung%' and v->>'text' like '%als Hash%'
  and v->>'text' like '%Cookie-Einstellungen%' and v->>'text' not like '%TikTok%' and v->>'text' not like '%{vendors}%',v->>'text';
 select x->>'purpose' into purpose from jsonb_array_elements(v->'vendors') x where x->>'provider'='google_ads';
 assert purpose like '%Consent Mode und erweiterten Conversions%' and purpose like '%nur Kauf-Conversion%'
  and purpose like '%keine personalisierte Werbung%',purpose;
 assert ga.record(gen_random_uuid(),'{"google_ads":true}','tc-2026-10-29')->>'status'='outdated_consent','wording of step 3 accepted';
 raise notice 'PASS G-02 the banner text includes only active Meta and Google paragraphs; older wordings are outdated';
end $$;

-- G-03 configuration: Google Ads after Meta with conversion ID, label and enhanced conversions (advanced matching);
-- not offered without browser events, switched off or without the label; never a token.
do $$ declare v jsonb; begin
 v := ga.config(ga.t('a'));
 assert v->'channels'='[{"provider":"meta","pixelId":"123456789012345"},{"provider":"google_ads","pixelId":"AW-123456789","conversionLabel":"AbC-dEf_12","enhancedConversions":true}]'::jsonb,(v->'channels')::text;
 assert (select string_agg(c->>'provider',',') from jsonb_array_elements(v->'vendors') c)='meta,google_ads',(v->'vendors')::text;
 assert v::text not like '%token%','config leaks '||v::text;
 assert ga.config(ga.t('a'),'authenticated')=v,'authenticated sees the same';
 perform ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_advanced_matching=>false');
 assert ga.config(ga.t('a'))->'channels'->1->'enhancedConversions'='false'::jsonb,'enhanced conversions follow advanced matching';
 perform ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_browser=>false');
 assert ga.config(ga.t('a'))->'channels'='[{"provider":"meta","pixelId":"123456789012345"}]'::jsonb,'browser events off';
 perform ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_browser=>true,p_advanced_matching=>true');
 -- Google Ads alone: the banner shows with Google only, and the text describes only Google Ads.
 perform ga.channel(ga.t('a'),ga.u('91'),',''meta'',p_enabled=>false');
 v := ga.config(ga.t('a'));
 assert v->'channels'='[{"provider":"google_ads","pixelId":"AW-123456789","conversionLabel":"AbC-dEf_12","enhancedConversions":true}]'::jsonb,'google only';
 assert v->>'text' like '%Google Ads speichert Cookies%' and v->>'text' like '%meldet nur den Kauf aus deinem Browser%'
  and v->>'text' not like '%Meta speichert%' and v->>'text' not like '%TikTok%' and v->>'text' not like '%passende Werbung%'
  and v->>'text' not like '%{vendors}%',v->>'text';
 perform ga.channel(ga.t('a'),ga.u('91'),',''meta'',p_enabled=>true');
 assert ga.config(ga.t('b'))='{"enabled":false}'::jsonb,'switched off';
 -- A channel row that is on without its label (written around set_ad_channel_v1) is not offered either.
 update public.tenant_integrations set status='connected', configuration=configuration-'conversion_label' where tenant_id=ga.t('b') and provider='google_ads';
 assert ga.config(ga.t('b'))='{"enabled":false}'::jsonb,'no label';
 raise notice 'PASS G-03 configuration offers Google Ads with ID, label and enhanced conversions; Google-only text omits Meta and TikTok';
end $$;

-- G-04 decisions: a grant for Google Ads is recorded while it is offered, refused when it is not.
do $$ declare v jsonb; begin
 v := ga.record(ga.k('01'),'{"meta":false,"google_ads":true}');
 assert v->>'status'='recorded' and v->>'action'='grant',v::text;
 assert (select marketing from public.tracking_consent_events where consent_id=ga.k('01'))='{"meta":false,"google_ads":true}'::jsonb,'choice stored';
 perform ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_enabled=>false');
 assert ga.record(gen_random_uuid(),'{"google_ads":true}')->>'status'='outdated_consent','grant while off';
 assert ga.record(ga.k('01'),'{"meta":false,"google_ads":false}')->>'action'='withdraw','withdrawal while off';
 perform ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_enabled=>true');
 raise notice 'PASS G-04 Google Ads can be granted while offered; a withdrawal is recorded after it was switched off';
end $$;

-- G-05 orders: Google Ads has no server events, so an order never gets an order_ad_events row for it; the Meta row
-- follows its own consent as before, and the order goes through.
do $$ declare o uuid; begin
 perform ga.record(ga.k('02'),'{"meta":false,"google_ads":true}');
 o := ga.place(ga.k('02'));
 assert not exists(select 1 from public.order_ad_events where order_id=o),'event for a Google-only consent';
 assert exists(select 1 from public.orders where id=o),'order missing';
 perform ga.record(ga.k('03'),'{"meta":true,"google_ads":true}');
 o := ga.place(ga.k('03'));
 assert (select string_agg(provider,',') from public.order_ad_events where order_id=o)='meta','only Meta gets a server event';
 raise notice 'PASS G-05 orders write no server event for Google Ads; Meta as before';
end $$;

-- G-06 statistics: visitors who allowed Google Ads are counted; no purchase row for Google Ads; owners/admins only.
do $$ declare v jsonb; today date := (now() at time zone 'Europe/Berlin')::date; q text; begin
 q := format('select public.get_tracking_consent_stats_v1(%L,%L,%L,''admin_ui'')::text',ga.t('a'),today-29,today);
 v := ga.run('authenticated',ga.u('91'),q)::jsonb;
 -- k01 withdrew, k02 Google only, k03 Meta and Google.
 assert (v->>'visitors')::integer=3 and v->'allowed'='{"any":2,"meta":1,"tiktok":0,"google_ads":2,"google_analytics":0}'::jsonb,v::text;
 assert (select string_agg(p->>'provider',',') from jsonb_array_elements(v->'purchases') p)='meta',v::text;
 assert ga.run('authenticated',ga.u('92'),q)='ERR:42501','staff reads the statistics';
 assert ga.run('anon',null,q)='ERR:42501','anon';
 raise notice 'PASS G-06 statistics count the visitors who allowed Google Ads; no server purchase events for it';
end $$;
