-- Ad channel sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- A-01 grants: member RPCs for signed-in members only, token RPCs for the service role only, no API role on the helper.
do $$ declare f text; begin
 foreach f in array array['public.get_ad_channels_v1(uuid,text)',
  'public.set_ad_channel_v1(uuid,text,text,boolean,boolean,boolean,boolean,boolean,text,text,text)','public.clear_ad_channel_token_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 foreach f in array array['public.save_ad_channel_token_v1(uuid,uuid,text,text,boolean,text)','public.ad_channel_token_v1(uuid,text)',
  'public.record_ad_channel_test_v1(uuid,uuid,text,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 assert not has_function_privilege('anon','public.ad_channel_json(uuid,text)','execute')
  and not has_function_privilege('authenticated','public.ad_channel_json(uuid,text)','execute'),'API role may execute ad_channel_json';
 raise notice 'PASS A-01 grants: member RPCs authenticated only, token and test RPCs service role only';
end $$;

-- A-02 reading: owners and admins see the four channels (switched off, advanced matching on, no token); everyone else is refused.
do $$ declare v jsonb; u uuid; begin
 v := ad.member('ad000000-0000-4000-8001-000000000001','get_ad_channels_v1',',''admin_ui''')::jsonb;
 assert (select string_agg(c->>'provider',',') from jsonb_array_elements(v->'channels') c)='meta,tiktok,google_ads,google_analytics',v::text;
 assert (select bool_and(c->>'status'='not_connected' and not (c->>'enabled')::boolean and (c->>'advancedMatching')::boolean
  and not (c->>'tokenStored')::boolean and not (c->>'testMode')::boolean) from jsonb_array_elements(v->'channels') c),v::text;
 assert (v->'channels'->2->>'serverEvents')::boolean=false and (v->'channels'->2->>'supportsToken')::boolean=false,'google ads offers no server events';
 assert (v->>'canEdit')::boolean,'owner can edit';
 assert ad.member('ad000000-0000-4000-8001-000000000002','get_ad_channels_v1',',''ai''') not like 'ERR:%','admin via ai';
 foreach u in array array['ad000000-0000-4000-8001-000000000003','ad000000-0000-4000-8001-000000000004','ad000000-0000-4000-8001-000000000005']::uuid[] loop
  assert ad.member(u,'get_ad_channels_v1',',''admin_ui''')='ERR:42501','read by '||u;
 end loop;
 assert ad.run('anon',null,'select public.get_ad_channels_v1(''ad000000-0000-4000-8000-000000000001'',''api'')::text')='ERR:42501','anon';
 assert ad.member('ad000000-0000-4000-8001-000000000001','get_ad_channels_v1',',''browser''')='ERR:22023','undeclared source';
 assert not exists(select 1 from public.tenant_integrations where tenant_id='ad000000-0000-4000-8000-000000000001'),'reading wrote rows';
 raise notice 'PASS A-02 owner/admin read four channels (off, advanced matching on, no token); staff, kitchen, a foreign owner, anon and a bad source are refused';
end $$;

-- A-03 an owner sets up Meta and switches it on; the change is audited with its source, a repeat is not.
do $$ declare v jsonb; begin
 v := ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',
  ',p_provider=>''meta'',p_pixel_id=>'' 123456789012345 '',p_enabled=>true,p_source=>''admin_ui''')::jsonb;
 assert v->>'status'='connected' and v->>'pixelId'='123456789012345' and (v->>'browserEvents')::boolean and (v->>'serverEvents')::boolean
  and (v->>'advancedMatching')::boolean and not (v->>'testMode')::boolean,v::text;
 assert (select count(*) from public.tenant_admin_audit_events where action='ad_channel.updated' and target='meta' and source='admin_ui'
  and next->>'pixelId'='123456789012345' and previous->>'status'='not_connected' and actor_role='owner')=1,'not audited';
 perform ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',',p_provider=>''meta'',p_pixel_id=>''123456789012345'',p_enabled=>true,p_source=>''admin_ui''');
 assert (select count(*) from public.tenant_admin_audit_events where action='ad_channel.updated')=1,'an unchanged save was audited';
 -- The AI may not change a channel (step 5: the owner decides which tracker runs), not even one switch.
 assert ad.member('ad000000-0000-4000-8001-000000000002','set_ad_channel_v1',',p_provider=>''meta'',p_advanced_matching=>false,p_source=>''ai''')='ERR:42501','ai changed a channel';
 assert not exists(select 1 from public.tenant_admin_audit_events where source='ai' and action='ad_channel.updated'),'ai change audited';
 -- Partial update by an admin through the API: only advanced matching off; the rest stays.
 v := ad.member('ad000000-0000-4000-8001-000000000002','set_ad_channel_v1',',p_provider=>''meta'',p_advanced_matching=>false,p_source=>''api''')::jsonb;
 assert v->>'status'='connected' and v->>'pixelId'='123456789012345' and not (v->>'advancedMatching')::boolean,v::text;
 assert exists(select 1 from public.tenant_admin_audit_events where action='ad_channel.updated' and source='api' and actor_role='admin'
  and (previous->>'advancedMatching')::boolean and not (next->>'advancedMatching')::boolean),'api change not audited';
 -- Test mode with its code, then off again; the code stays stored.
 v := ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',',p_provider=>''meta'',p_test_mode=>true,p_test_event_code=>''TEST12345'',p_source=>''api''')::jsonb;
 assert (v->>'testMode')::boolean and v->>'testEventCode'='TEST12345',v::text;
 raise notice 'PASS A-03 owner switches Meta on, a repeat is not audited, the AI may not change it, an admin changes one switch via the API (audited), test mode keeps its code';
end $$;

-- A-04 the rules of a channel: valid IDs, on only with an ID, test mode only with a code, Google Ads without server events or test code.
do $$ declare o uuid := 'ad000000-0000-4000-8001-000000000001'; v jsonb; begin
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''meta'',p_pixel_id=>''not-a-pixel'',p_source=>''api''')='ERR:22023','meta pixel format';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''tiktok'',p_enabled=>true,p_source=>''api''')='ERR:22023','on without pixel';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''tiktok'',p_pixel_id=>''CABCDEFGHIJ1234567890'',p_test_mode=>true,p_source=>''api''')='ERR:22023','test mode without code';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''tiktok'',p_pixel_id=>''CABCDEFGHIJ1234567890'',p_test_event_code=>''bad code!'',p_source=>''api''')='ERR:22023','test code format';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''google_ads'',p_pixel_id=>''AW-123456789'',p_server=>true,p_source=>''api''')='ERR:22023','google server events';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''google_ads'',p_pixel_id=>''AW-123456789'',p_test_event_code=>''TEST1234'',p_source=>''api''')='ERR:22023','google test code';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''google_ads'',p_pixel_id=>''AW-123456789'',p_enabled=>true,p_source=>''api''')='ERR:22023','google on without label';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''google_ads'',p_pixel_id=>''123456789'',p_source=>''api''')='ERR:22023','google id without AW-';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''meta'',p_conversion_label=>''abcDEF123'',p_source=>''api''')='ERR:22023','label is google only';
 assert ad.member(o,'set_ad_channel_v1',',p_provider=>''stripe'',p_source=>''api''')='ERR:22023','not an ad channel';
 -- A pixel without "on" is stored switched off; Google Ads with ID and label goes on.
 v := ad.member(o,'set_ad_channel_v1',',p_provider=>''tiktok'',p_pixel_id=>''CABCDEFGHIJ1234567890'',p_source=>''api''')::jsonb;
 assert v->>'status'='disabled' and not (v->>'enabled')::boolean,v::text;
 v := ad.member(o,'set_ad_channel_v1',',p_provider=>''google_ads'',p_pixel_id=>''AW-123456789'',p_conversion_label=>''abcDEF123_x'',p_enabled=>true,p_source=>''api''')::jsonb;
 assert v->>'status'='connected' and v->>'conversionLabel'='abcDEF123_x' and not (v->>'serverEvents')::boolean,v::text;
 assert (select external_account_id is null from public.tenant_integrations where provider='google_ads'),'an ad channel binds no account';
 raise notice 'PASS A-04 IDs and codes validated per channel; on needs the ID (and the Google label); Google Ads has no server events or test code';
end $$;

-- A-05 only owners and admins of an active restaurant change channels; a suspended restaurant reads only.
do $$ declare u uuid; v jsonb; begin
 foreach u in array array['ad000000-0000-4000-8001-000000000003','ad000000-0000-4000-8001-000000000004','ad000000-0000-4000-8001-000000000005']::uuid[] loop
  assert ad.member(u,'set_ad_channel_v1',',p_provider=>''meta'',p_enabled=>false,p_source=>''admin_ui''')='ERR:42501','set by '||u;
  assert ad.member(u,'clear_ad_channel_token_v1',',''meta'',''admin_ui''')='ERR:42501','clear by '||u;
 end loop;
 assert ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',',p_provider=>''meta'',p_enabled=>false,p_source=>''browser''')='ERR:22023','bad source';
 assert (select status from public.tenant_integrations where tenant_id='ad000000-0000-4000-8000-000000000001' and provider='meta')='connected','a refused call changed meta';
 v := ad.run('authenticated','ad000000-0000-4000-8001-000000000006','select public.get_ad_channels_v1(''ad000000-0000-4000-8000-000000000003'',''admin_ui'')::text')::jsonb;
 assert not (v->>'canEdit')::boolean and jsonb_array_length(v->'channels')=4,'suspended read '||v::text;
 assert ad.run('authenticated','ad000000-0000-4000-8001-000000000006',
  'select public.set_ad_channel_v1(''ad000000-0000-4000-8000-000000000003'',''meta'',''123456789012345'',p_source=>''admin_ui'')::text')='ERR:42501','suspended write';
 raise notice 'PASS A-05 staff, kitchen and a foreign owner cannot change channels or tokens; a suspended restaurant reads only';
end $$;

-- A-06 tokens: stored in Vault only, never returned, never audited in plain text; replaced in place; the AI cannot set one.
do $$ declare v jsonb; r text; q text; u uuid; begin
 v := ad.save_token('ad000000-0000-4000-8001-000000000001','meta','EAAmetaToken0123456789abcdefABCDEF')::jsonb;
 assert (v->>'tokenStored')::boolean and v->>'tokenVerifiedAt' is not null,v::text;
 assert position('EAAmetaToken' in v::text)=0,'token returned';
 assert (select count(*) from vault.decrypted_secrets where decrypted_secret='EAAmetaToken0123456789abcdefABCDEF')=1,'token not in Vault';
 assert not exists(select 1 from public.tenant_integrations i where position('EAAmetaToken' in row_to_json(i)::text)>0),'token in tenant_integrations';
 assert not exists(select 1 from public.tenant_admin_audit_events a where position('EAAmetaToken' in row_to_json(a)::text)>0),'token in the audit trail';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.credentials_saved' and target='meta' and source='admin_ui'),'save not audited';
 r := ad.member('ad000000-0000-4000-8001-000000000001','get_ad_channels_v1',',''admin_ui''');
 assert position('EAAmetaToken' in r)=0 and (r::jsonb->'channels'->0->>'tokenStored')::boolean,'get: '||r;
 -- The AI may not store a token; staff and a foreign owner neither. Nothing changes.
 assert ad.save_token('ad000000-0000-4000-8001-000000000001','meta','EAAaiToken0123456789abcdefABCDEFGH','ai')='ERR:42501','ai token';
 assert ad.save_token('ad000000-0000-4000-8001-000000000003','meta','EAAstaffToken0123456789abcdefABCDE')='ERR:42501','staff token';
 assert ad.save_token('ad000000-0000-4000-8001-000000000005','meta','EAAforeignToken0123456789abcdefABC')='ERR:42501','foreign token';
 assert ad.save_token('ad000000-0000-4000-8001-000000000001','google_ads','EAAgoogleToken0123456789abcdefABCD')='ERR:22023','google token';
 assert ad.save_token('ad000000-0000-4000-8001-000000000001','meta','short')='ERR:22023','malformed token';
 -- An admin replaces it in place.
 perform ad.save_token('ad000000-0000-4000-8001-000000000002','meta','EAAmetaReplaced0123456789abcdefABCD');
 assert (select count(*) from vault.secrets where name like 'meta_access_token:%')=1,'replacing created a second secret';
 assert ad.run('service_role',null,'select public.ad_channel_token_v1(''ad000000-0000-4000-8000-000000000001'',''meta'')->>''token''')='EAAmetaReplaced0123456789abcdefABCD','worker reads the token';
 assert ad.run('service_role',null,'select public.ad_channel_token_v1(''ad000000-0000-4000-8000-000000000001'',''meta'')->>''testEventCode''')='TEST12345','worker reads the test code';
 -- No browser-side role reads it: not anon, not owner, admin or staff.
 foreach q in array array['select count(*)::text from public.tenant_integration_secrets','select count(*)::text from vault.decrypted_secrets',
  'select public.ad_channel_token_v1(''ad000000-0000-4000-8000-000000000001'',''meta'')::text'] loop
  assert ad.run('anon',null,q) like 'ERR:%','anon: '||q;
  foreach u in array array['ad000000-0000-4000-8001-000000000001','ad000000-0000-4000-8001-000000000002','ad000000-0000-4000-8001-000000000003']::uuid[] loop
   assert ad.run('authenticated',u,q) like 'ERR:%','member '||u||': '||q;
  end loop;
 end loop;
 raise notice 'PASS A-06 token only in Vault (not returned, not in rows or audit), replaced in place; AI, staff, a foreign owner and Google Ads are refused';
end $$;

-- A-07 test results are recorded and audited; token_invalid drops token_verified_at; a suspended restaurant gives the Worker no token.
do $$ declare v jsonb; begin
 -- After A-06 Meta is verified; token_invalid must clear that stamp (pixel_unknown/rejected must not).
 assert (select configuration->>'token_verified_at' is not null from public.tenant_integrations
  where tenant_id='ad000000-0000-4000-8000-000000000001' and provider='meta'),'fixture expected verified meta after A-06';
 v := ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',''token_invalid'',''ai'')::text',true)::jsonb;
 assert v->>'lastError'='token_invalid' and not (v->>'lastTestOk')::boolean and v->>'tokenVerifiedAt' is null,v::text;
 -- Re-verify, then pixel_unknown keeps the stamp (token itself was not rejected).
 v := ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',null,''admin_ui'')::text',true)::jsonb;
 assert v->>'lastError' is null and (v->>'lastTestOk')::boolean and v->>'tokenVerifiedAt' is not null,v::text;
 v := ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',''pixel_unknown'',''admin_ui'')::text',true)::jsonb;
 assert v->>'lastError'='pixel_unknown' and not (v->>'lastTestOk')::boolean and v->>'tokenVerifiedAt' is not null,v::text;
 -- Final success so A-08 still starts from a verified Meta with a last test.
 v := ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',null,''admin_ui'')::text',true)::jsonb;
 assert v->>'lastError' is null and (v->>'lastTestOk')::boolean and v->>'lastTestAt' is not null and v->>'tokenVerifiedAt' is not null,v::text;
 assert (select count(*) from public.tenant_admin_audit_events where action='ad_channel.test_sent' and target='meta')=4,'tests not audited';
 assert ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000003'',''ad000000-0000-4000-8000-000000000001'',''meta'',null,''admin_ui'')::text')='ERR:42501','staff test';
 assert ad.run('service_role',null,'select public.record_ad_channel_test_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',''whatever'',''admin_ui'')::text')='ERR:22023','unknown result';
 -- Suspended: a token stored while active is not handed out.
 update public.tenants set is_active=true where id='ad000000-0000-4000-8000-000000000003';
 perform ad.run('service_role',null,'select public.save_ad_channel_token_v1(''ad000000-0000-4000-8001-000000000006'',''ad000000-0000-4000-8000-000000000003'',''tiktok'',''tiktokToken0123456789abcdef'',false,''admin_ui'')::text',true);
 update public.tenants set is_active=false where id='ad000000-0000-4000-8000-000000000003';
 assert ad.run('service_role',null,'select coalesce(public.ad_channel_token_v1(''ad000000-0000-4000-8000-000000000003'',''tiktok'')::text,''none'')')='none','suspended token';
 raise notice 'PASS A-07 test results recorded and audited; token_invalid drops token_verified_at; staff refused; suspended gives no token';
end $$;

-- A-08 changing the pixel ID drops token_verified_at and last_test_*; the AI may remove a token; clearing the ID switches off.
do $$ declare v jsonb; begin
 -- After A-07 Meta is verified with a last test; a new pixel ID makes both stale (token stays stored).
 assert (select configuration->>'token_verified_at' is not null and configuration->>'last_test_at' is not null
  from public.tenant_integrations where tenant_id='ad000000-0000-4000-8000-000000000001' and provider='meta'),
  'fixture expected verified meta after A-07';
 v := ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',
  ',p_provider=>''meta'',p_pixel_id=>''999999999999999'',p_source=>''admin_ui''')::jsonb;
 assert v->>'pixelId'='999999999999999' and v->>'tokenVerifiedAt' is null and v->>'lastTestAt' is null
  and v->>'lastTestOk' is null and (v->>'tokenStored')::boolean and v->>'status'='connected',v::text;
 -- Clearing the ID also drops verification (re-verify first so the clear path is covered).
 perform ad.run('service_role',null,'select public.save_ad_channel_token_v1(''ad000000-0000-4000-8001-000000000001'',''ad000000-0000-4000-8000-000000000001'',''meta'',''EAAmetaReplaced0123456789abcdefABCD'',true,''admin_ui'')::text',true);
 assert (select configuration->>'token_verified_at' is not null from public.tenant_integrations
  where tenant_id='ad000000-0000-4000-8000-000000000001' and provider='meta'),'re-verify before clear';
 v := ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',',p_provider=>''meta'',p_pixel_id=>'''',p_source=>''admin_ui''')::jsonb;
 assert v->>'status'='not_connected' and v->>'pixelId' is null and not (v->>'enabled')::boolean
  and v->>'tokenVerifiedAt' is null and v->>'lastTestAt' is null,v::text;
 -- Restore a connected Meta so the clear-token path below still has a channel, then the AI removes the token.
 perform ad.member('ad000000-0000-4000-8001-000000000001','set_ad_channel_v1',
  ',p_provider=>''meta'',p_pixel_id=>''123456789012345'',p_enabled=>true,p_source=>''admin_ui''');
 v := ad.member('ad000000-0000-4000-8001-000000000002','clear_ad_channel_token_v1',',''meta'',''ai''')::jsonb;
 assert not (v->>'tokenStored')::boolean and v->>'tokenVerifiedAt' is null and v->>'status'='connected',v::text;
 assert not exists(select 1 from vault.secrets where name like 'meta_access_token:%'),'Vault secret left behind';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.credentials_cleared' and target='meta' and source='ai'),'clear not audited';
 perform ad.member('ad000000-0000-4000-8001-000000000002','clear_ad_channel_token_v1',',''meta'',''ai''');
 assert (select count(*) from public.tenant_admin_audit_events where action='integration.credentials_cleared')=1,'clearing nothing was audited';
 raise notice 'PASS A-08 pixel change drops token_verified_at; the AI removes a token (audited, Vault emptied); clearing the ID switches off';
end $$;
