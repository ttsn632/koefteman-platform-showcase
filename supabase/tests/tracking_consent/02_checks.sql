-- Tracking consent sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- T-01 grants: the shop configuration for anyone, the decision and the purge for the service role only, the helper for
-- neither anon nor members, both tables for no API role.
do $$ declare f text; r text; t text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  assert has_function_privilege(r,'public.get_shop_tracking_config_v1(uuid)','execute'),r||' may not read the shop configuration';
  assert r='service_role' or not has_function_privilege(r,'public.shop_tracking_channels(uuid)','execute'),r||' may execute shop_tracking_channels';
  foreach t in array array['public.tracking_consent_texts','public.tracking_consent_events'] loop
   assert not has_table_privilege(r,t,'select') and not has_table_privilege(r,t,'insert') and not has_table_privilege(r,t,'update')
    and not has_table_privilege(r,t,'delete'),r||' reaches '||t;
  end loop;
 end loop;
 foreach f in array array['public.record_tracking_consent_v1(uuid,uuid,jsonb,text,text,text)','public.purge_tracking_consent_v1()'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 assert tc.run('anon',null,'select public.record_tracking_consent_v1(''cc000000-0000-4000-8000-000000000001'',gen_random_uuid(),''{"meta":true}'',''tc-2026-11-04'',''shop_banner'')::text')='ERR:42501','anon records';
 assert tc.run('authenticated','cc000000-0000-4000-8001-000000000001','select count(*)::text from public.tracking_consent_events')='ERR:42501','owner reads the log';
 raise notice 'PASS T-01 grants: configuration public, decision and purge service role only, helper and tables closed';
end $$;

-- T-02 configuration: only channels that are on with browser events and a pixel ID, Meta before TikTok (Google Ads
-- without browser events not either); the text with the restaurant's name and the current version; no banner without a
-- channel or for a suspended restaurant; never a token.
do $$ declare v jsonb; begin
 v := tc.config('cc000000-0000-4000-8000-000000000001');
 assert (v->>'enabled')::boolean and v->>'textVersion'='tc-2026-11-04' and v->>'currency'='EUR',v::text;
 assert v->'channels'='[{"provider":"meta","pixelId":"123456789012345"}]'::jsonb,'channels '||(v->'channels')::text;
 assert jsonb_array_length(v->'vendors')=1 and v->'vendors'->0->>'provider'='meta' and v->'vendors'->0->>'name'='Meta (Facebook, Instagram)'
  and v->'vendors'->0->>'company' like 'Meta Platforms Ireland%','vendors '||(v->'vendors')::text;
 assert v->>'text' like 'Consent Test One möchte mit deiner Einwilligung%' and v->>'text' not like '%{name}%' and v->>'text' like '%Cookie-Einstellungen%'
  and v->>'text' like '%Meta speichert Cookies%' and v->>'text' like '%passende Werbung zeigen%'
  and v->>'text' not like '%TikTok%' and v->>'text' not like '%Google Ads%' and v->>'text' not like '%{vendors}%',v->>'text';
 assert v::text not like '%token%' and v::text not like '%AW-123456789%' and v::text not like '%CABCDEF%','config leaks '||v::text;
 assert tc.config('cc000000-0000-4000-8000-000000000001','authenticated')=v,'authenticated sees the same';
 assert tc.config('cc000000-0000-4000-8000-000000000002')='{"enabled":false}'::jsonb,'tenant without channel';
 assert tc.config('cc000000-0000-4000-8000-000000000003')='{"enabled":false}'::jsonb,'suspended tenant';
 assert tc.config('cc000000-0000-4000-8000-0000000000ff')='{"enabled":false}'::jsonb,'unknown tenant';
 -- TikTok with browser events on joins, after Meta.
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''tiktok'',p_browser=>true');
 v := tc.config('cc000000-0000-4000-8000-000000000001');
 assert (select string_agg(c->>'provider',',') from jsonb_array_elements(v->'channels') c)='meta,tiktok',v::text;
 assert (select string_agg(c->>'provider',',') from jsonb_array_elements(v->'vendors') c)='meta,tiktok',v::text;
 -- A channel switched off leaves the banner (back to Meta only for the checks below).
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''tiktok'',p_enabled=>false');
 assert tc.config('cc000000-0000-4000-8000-000000000001')->'channels'='[{"provider":"meta","pixelId":"123456789012345"}]'::jsonb,'tiktok off';
 raise notice 'PASS T-02 configuration lists only active browser channels (not Google Ads without browser events), names the restaurant, hides tokens, Meta-only text omits TikTok and Google Ads, is off without channel or when suspended';
end $$;

-- T-03 decisions: grant, the same choice again (grant), deny of another browser, change, withdraw; network HMAC, never the
-- address; nothing personal.
do $$ declare a uuid := 'cc000000-0000-4000-8002-00000000000a'; b uuid := 'cc000000-0000-4000-8002-00000000000b'; v jsonb; begin
 v := tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":true}');
 assert v->>'status'='recorded' and v->>'action'='grant' and v->>'recordedAt' is not null,v::text;
 assert tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":true}',p_source=>'shop_settings')->>'action'='grant','same choice again';
 assert tc.record('cc000000-0000-4000-8000-000000000001',b,'{"meta":false}')->>'action'='deny','first deny';
 assert tc.record('cc000000-0000-4000-8000-000000000001',b,'{"meta":false}')->>'action'='deny','deny again';
 assert tc.record('cc000000-0000-4000-8000-000000000001',b,'{"meta":true}',p_source=>'shop_settings')->>'action'='grant','grant after deny';
 assert tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":false}',p_source=>'shop_settings')->>'action'='withdraw','withdraw';
 assert (select count(*) from public.tracking_consent_events where consent_id=a)=3 and (select count(*) from public.tracking_consent_events where consent_id=b)=3,'log rows';
 assert not exists(select 1 from public.tracking_consent_events where network_hash is null),'network HMAC missing';
 assert (select count(distinct network_hash) from public.tracking_consent_events)=1,'same network, same HMAC';
 assert not exists(select 1 from public.tracking_consent_events e where row_to_json(e)::text like '%198.51.100%'),'plain IP stored';
 assert (select array_agg(source order by created_at) from public.tracking_consent_events where consent_id=a)='{shop_banner,shop_settings,shop_settings}','sources';
 -- Without an address (local development) the decision is still recorded, without HMAC.
 v := tc.record('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8002-00000000000c','{"meta":true}',p_ip=>null);
 assert v->>'status'='recorded' and (select network_hash is null from public.tracking_consent_events where consent_id='cc000000-0000-4000-8002-00000000000c'),v::text;
 -- The same consent ID on another restaurant is its own log; the HMAC differs per restaurant.
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''tiktok'',p_enabled=>true');
 v := tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":true,"tiktok":true}');
 assert v->>'action'='grant','grant after withdraw';
 v := tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":true,"tiktok":false}');
 assert v->>'action'='change','change '||v::text;
 assert (select marketing from public.tracking_consent_events where consent_id=a order by created_at desc limit 1)='{"meta":true,"tiktok":false}'::jsonb,'choice stored';
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''tiktok'',p_enabled=>false');
 raise notice 'PASS T-03 grant, deny, change and withdraw per consent ID; network HMAC only, never the address';
end $$;

-- T-04 refusals: a source the shop does not use, malformed choices, another text version, a vendor that is not on, a
-- suspended or unknown restaurant, a restaurant without channel. Nothing is written.
do $$ declare n bigint := (select count(*) from public.tracking_consent_events); x uuid := gen_random_uuid(); begin
 assert tc.run('service_role',null,format('select public.record_tracking_consent_v1(%L,%L,''{"meta":true}'',''tc-2026-11-04'',''admin_ui'')::text',
  'cc000000-0000-4000-8000-000000000001',x))='ERR:22023','source';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{}')->>'status'='invalid','empty choice';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'[]')->>'status'='invalid','array';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"meta":"yes"}')->>'status'='invalid','not boolean';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"meta":true,"pinterest":true}')->>'status'='invalid','unknown vendor';
 assert tc.run('service_role',null,format('select public.record_tracking_consent_v1(%L,null,''{"meta":true}'',''tc-2026-11-04'',''shop_banner'')::text',
  'cc000000-0000-4000-8000-000000000001'))::jsonb->>'status'='invalid','no consent ID';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"meta":true}','tc-2025-01-01')->>'status'='outdated_consent','old version';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"meta":true}',null)->>'status'='outdated_consent','no version';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"meta":true,"tiktok":true}')->>'status'='outdated_consent','tiktok is off';
 assert tc.record('cc000000-0000-4000-8000-000000000001',x,'{"google_ads":true}')->>'status'='outdated_consent','google ads without browser events not offered';
 assert tc.record('cc000000-0000-4000-8000-000000000003',x,'{"meta":true}')->>'status'='disabled','suspended';
 assert tc.record('cc000000-0000-4000-8000-0000000000ff',x,'{"meta":true}')->>'status'='disabled','unknown restaurant';
 assert tc.record('cc000000-0000-4000-8000-000000000002',x,'{"meta":false}')->>'status'='disabled','no channel';
 assert (select count(*) from public.tracking_consent_events)=n,'a refusal wrote';
 raise notice 'PASS T-04 bad source, malformed choice, outdated text, vendor not on, suspended/unknown restaurant and no channel are refused without a row';
end $$;

-- T-05 a withdrawal is never lost: after the restaurant switched Meta off, a browser that had consented still records
-- its withdrawal (and may not grant again); a browser that never decided gets nothing recorded.
do $$ declare a uuid := 'cc000000-0000-4000-8002-00000000000b'; v jsonb; begin
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''meta'',p_enabled=>false');
 assert tc.config('cc000000-0000-4000-8000-000000000001')='{"enabled":false}'::jsonb,'no banner while every channel is off';
 assert tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":true}')->>'status'='outdated_consent','grant while off';
 v := tc.record('cc000000-0000-4000-8000-000000000001',a,'{"meta":false}',p_source=>'shop_settings');
 assert v->>'status'='recorded' and v->>'action'='withdraw',v::text;
 assert tc.record('cc000000-0000-4000-8000-000000000001',gen_random_uuid(),'{"meta":false}')->>'status'='disabled','new browser while off';
 perform tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''meta'',p_enabled=>true');
 raise notice 'PASS T-05 a withdrawal is recorded after the channel was switched off; a grant is not';
end $$;

-- T-06 ordering: decisions within one transaction keep their order (clock_timestamp), and the action always follows the
-- latest decision before it.
do $$ declare a uuid := gen_random_uuid(); r jsonb; actions text[] := '{}'; begin
 foreach r in array array['{"meta":true}','{"meta":false}','{"meta":false}','{"meta":true}','{"meta":true}']::jsonb[] loop
  actions := actions || (public.record_tracking_consent_v1('cc000000-0000-4000-8000-000000000001',a,r,'tc-2026-11-04','shop_settings','203.0.113.9')->>'action');
 end loop;
 assert actions='{grant,withdraw,deny,grant,grant}',actions::text;
 assert (select array_agg(action order by created_at, id) from public.tracking_consent_events where consent_id=a)=actions,'log order';
 assert (select count(distinct created_at) from public.tracking_consent_events where consent_id=a)=5,'timestamps not distinct within one transaction';
 raise notice 'PASS T-06 decisions in one transaction keep their order; each action follows the latest decision';
end $$;

-- T-07 rate limit: 30 decisions per network in 10 minutes, then rate_limited with a wait; another network goes on.
do $$ declare v jsonb; i integer; begin
 for i in 1..30 loop
  v := tc.record('cc000000-0000-4000-8000-000000000001',gen_random_uuid(),'{"meta":false}',p_ip=>'192.0.2.50');
  assert v->>'status'='recorded','hit '||i||' '||v::text;
 end loop;
 v := tc.record('cc000000-0000-4000-8000-000000000001',gen_random_uuid(),'{"meta":false}',p_ip=>'192.0.2.50');
 assert v->>'status'='rate_limited' and (v->>'retryAfterSeconds')::integer>0,v::text;
 assert tc.record('cc000000-0000-4000-8000-000000000001',gen_random_uuid(),'{"meta":false}',p_ip=>'192.0.2.51')->>'status'='recorded','other network';
 raise notice 'PASS T-07 30 decisions per network in 10 minutes, then rate_limited';
end $$;

-- T-07b the action check keeps every earlier action (print_poll of the Epson print polling, with its rule rows) next
-- to tracking_consent.
do $$ declare a text; begin
 assert exists(select 1 from public.rate_limit_rules where action='print_poll'),'print_poll rule rows lost';
 foreach a in array array['order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote',
  'coupon_attempt','phone_code_send','newsletter_subscribe','print_poll','tracking_consent'] loop
  begin
   insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values (null, a, 'ip', 1, 61);
   delete from public.rate_limit_rules where action=a and window_seconds=61;
  exception when check_violation then raise exception 'action % refused by rate_limit_rules_action_check', a; end;
 end loop;
 begin
  insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values (null, 'unknown_action', 'ip', 1, 61);
  raise exception 'unknown action accepted';
 exception when check_violation then null; end;
 raise notice 'PASS T-07b rate limit action check keeps print_poll and adds tracking_consent';
end $$;

-- T-08 retention: a consent ID's whole log goes 3 years after its last decision; a consent ID with a newer decision keeps
-- its older rows; the texts stay.
do $$ declare old_id uuid := gen_random_uuid(); mixed uuid := gen_random_uuid(); v jsonb; begin
 perform tc.record('cc000000-0000-4000-8000-000000000001',old_id,'{"meta":true}');
 perform tc.record('cc000000-0000-4000-8000-000000000001',old_id,'{"meta":false}');
 perform tc.record('cc000000-0000-4000-8000-000000000001',mixed,'{"meta":true}');
 perform tc.record('cc000000-0000-4000-8000-000000000001',mixed,'{"meta":false}');
 update public.tracking_consent_events set created_at=created_at-interval '3 years 1 day' where consent_id=old_id;
 update public.tracking_consent_events set created_at=created_at-interval '3 years 1 day'
  where id=(select id from public.tracking_consent_events where consent_id=mixed order by created_at limit 1);
 v := tc.run('service_role',null,'select public.purge_tracking_consent_v1()::text',true)::jsonb;
 assert (v->>'events')::integer=2,v::text;
 assert not exists(select 1 from public.tracking_consent_events where consent_id=old_id),'old log kept';
 assert (select count(*) from public.tracking_consent_events where consent_id=mixed)=2,'a log with a recent decision was cut';
 assert (tc.run('service_role',null,'select public.purge_tracking_consent_v1()::text',true)::jsonb->>'events')::integer=0,'second purge';
 assert exists(select 1 from public.tracking_consent_texts where version='tc-2026-11-04' and is_current),'text gone';
 raise notice 'PASS T-08 a consent log is deleted 3 years after its last decision, not earlier';
end $$;

-- T-09 one current text; deleting a restaurant removes its log.
do $$ begin
 begin
  insert into public.tracking_consent_texts(version,text,vendors,is_current) values ('tc-2099-01-01',repeat('x',60),'{}',true);
  raise exception 'second current text accepted';
 exception when unique_violation then null; end;
 assert exists(select 1 from public.tracking_consent_events where tenant_id='cc000000-0000-4000-8000-000000000001'),'no rows to cascade';
 delete from public.tenants where id='cc000000-0000-4000-8000-000000000001';
 assert not exists(select 1 from public.tracking_consent_events where tenant_id='cc000000-0000-4000-8000-000000000001'),'log survived the restaurant';
 raise notice 'PASS T-09 only one current banner text; a deleted restaurant takes its consent log with it';
end $$;
