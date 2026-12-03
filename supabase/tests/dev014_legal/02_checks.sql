-- DEV-014 legal texts sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- L-01 grants: tables are not readable by clients; the shop calls only the public read; the provider
-- functions are service role only; members call the admin RPCs; helpers are not callable.
do $$ declare f text; t text; begin
 foreach t in array array['public.tenant_legal_settings','public.tenant_legal_texts'] loop
  assert not has_table_privilege('anon',t,'select') and not has_table_privilege('authenticated',t,'select'),'clients may read '||t;
  assert not has_table_privilege('authenticated',t,'insert') and not has_table_privilege('authenticated',t,'update'),'clients may write '||t;
 end loop;
 assert has_function_privilege('anon','public.get_public_legal_text_v1(uuid,text)','execute'),'shop cannot read texts';
 foreach f in array array['public.check_legal_provider_token_v1(text,text)','public.receive_legal_provider_text_v1(text,text,text,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'clients may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.get_tenant_legal_settings_v1(uuid)','public.set_tenant_legal_provider_v1(uuid,text,text)',
  'public.save_tenant_legal_text_v1(uuid,text,text,text,text)','public.create_legal_provider_token_v1(uuid,text,text)',
  'public.revoke_legal_provider_token_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 foreach f in array array['public.legal_settings_snapshot(uuid)','public.legal_audit(uuid,uuid,public.user_role,text,text,text,jsonb,jsonb)'] loop
  assert not has_function_privilege('authenticated',f,'execute') and not has_function_privilege('anon',f,'execute'),'clients may execute helper '||f;
 end loop;
 raise notice 'PASS L-01 grants: tables only through the RPCs, provider functions service role only';
end $$;

-- L-02 a new restaurant has no source and misses all four texts; the shop gets null (placeholder).
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001');
 assert v->>'provider'='none' and v->'missing'='["impressum","datenschutz","agb","widerruf"]'::jsonb and v->>'goLiveReady'='false'
  and v#>>'{itrk,paired}'='false' and v->'texts'='[]'::jsonb,v::text;
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb') is null,'text without configuration';
 raise notice 'PASS L-02 nothing configured: all texts missing, not ready for go-live, shop shows the placeholder';
end $$;
reset role;

-- L-03 only owners and admins of the restaurant read or change the settings.
do $$ declare u uuid; begin
 foreach u in array array['d1400000-0000-4000-8000-0000000000a2','d1400000-0000-4000-8000-0000000000a3','d1400000-0000-4000-8000-0000000000b1']::uuid[] loop
  perform public.dev014_test_as(u);
  perform public.dev014_test_fails($q$select public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001')$q$,'42501');
  perform public.dev014_test_fails($q$select public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','manual','api')$q$,'42501');
  perform public.dev014_test_fails($q$select public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb','AGB','<p>x</p>','api')$q$,'42501');
  perform public.dev014_test_fails($q$select public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','itrk','admin_ui')$q$,'42501');
  reset role;
 end loop;
 raise notice 'PASS L-03 staff, kitchen and other restaurants'' admins can neither read nor change the legal settings';
end $$;
set role anon;
select public.dev014_test_fails($$select public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001')$$,'42501') \g /dev/null
reset role;

-- L-04 manual source: four pasted texts make the shop ready; invalid input is rejected.
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; t text; begin
 perform public.dev014_test_fails($q$select public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','erecht24','api')$q$,'22023');
 perform public.dev014_test_fails($q$select public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','manual','browser')$q$,'22023');
 perform public.dev014_test_fails($q$select public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001','versand','Versand','<p>x</p>','api')$q$,'22023');
 perform public.dev014_test_fails($q$select public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb','  ','<p>x</p>','api')$q$,'22023');
 v := public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','manual','admin_ui');
 assert v->>'provider'='manual' and v->>'goLiveReady'='false',v::text;
 foreach t in array array['impressum','datenschutz','agb'] loop
  v := public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001',t,'  Titel '||t||' ','<p>Text '||t||'</p>','api');
 end loop;
 assert v->'missing'='["widerruf"]'::jsonb and v->>'goLiveReady'='false',v::text;
 v := public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001','widerruf','Widerrufsbelehrung','<p>Widerruf</p>','ai');
 assert v->'missing'='[]'::jsonb and v->>'goLiveReady'='true' and jsonb_array_length(v->'texts')=4,v::text;
 assert not (v::text like '%<p>%'),'settings carry metadata only';
 assert v#>>'{texts,0,characters}' is not null,v::text;
 raise notice 'PASS L-04 manual texts: validated, four texts make the shop ready for go-live, settings carry no text bodies';
end $$;
reset role;
set role anon;
do $$ declare v jsonb; begin
 v := public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb');
 assert v->>'title'='Titel agb' and v->>'html'='<p>Text agb</p>' and v->>'type'='agb' and v ? 'updatedAt',coalesce(v::text,'null');
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000002','agb') is null,'other restaurant has no text';
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','versand') is null,'unknown type';
 raise notice 'PASS L-05 the shop reads the chosen source''s text of its own restaurant only';
end $$;
reset role;

-- L-06 audit: who changed what through which channel; texts only by length and SHA-256.
do $$ declare a record; begin
 select * into strict a from public.tenant_admin_audit_events where action='legal.provider_changed';
 assert a.tenant_id='d1400000-0000-4000-8000-000000000001' and a.actor_user_id='d1400000-0000-4000-8000-0000000000a1'
  and a.actor_role='owner' and a.source='admin_ui' and a.previous='{"provider":"none"}' and a.next='{"provider":"manual"}',row_to_json(a)::text;
 select * into strict a from public.tenant_admin_audit_events where action='legal.text_saved' and target='manual:widerruf';
 assert a.source='ai' and a.next->>'characters'='15' and a.next->>'sha256'=encode(extensions.digest('<p>Widerruf</p>','sha256'),'hex')
  and not (a.next ? 'html'),row_to_json(a)::text;
 assert (select count(*) from public.tenant_admin_audit_events where action like 'legal.%')=5,'denied and invalid calls are not audited';
 raise notice 'PASS L-06 changes audited with actor, role, channel and text hash, without the text';
end $$;

-- L-07 IT-Recht Kanzlei token: shown once, stored as hash only, never created for an AI caller.
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 perform public.dev014_test_fails($q$select public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','itrk','ai')$q$,'42501');
 perform public.dev014_test_fails($q$select public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','erecht24','admin_ui')$q$,'22023');
 v := public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','itrk','admin_ui');
 assert v->>'token' ~ '^[0-9a-f]{64}$',v::text;
 assert v#>>'{settings,itrk,paired}'='true' and v#>>'{settings,itrk,tokenHint}'=right(v->>'token',4),v::text;
 perform set_config('dev014.token1',v->>'token',false);
 v := public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001');
 assert not (v::text like '%'||current_setting('dev014.token1')||'%'),'token readable again';
 -- Switching to the provider shows its texts only: none yet, the pasted texts stay stored.
 v := public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','itrk','api');
 assert v->'missing'='["impressum","datenschutz","agb","widerruf"]'::jsonb and v->>'goLiveReady'='false' and jsonb_array_length(v->'texts')=4,v::text;
 raise notice 'PASS L-07 token created once in the admin UI (not for AI), only its hint is readable afterwards';
end $$;
reset role;
do $$ begin
 assert (select itrk_token_hash=extensions.digest(current_setting('dev014.token1'),'sha256') from public.tenant_legal_settings
  where tenant_id='d1400000-0000-4000-8000-000000000001'),'hash stored';
 assert not exists(select 1 from public.tenant_legal_settings s where row_to_json(s)::text like '%'||current_setting('dev014.token1')||'%'),'plaintext stored';
 assert not exists(select 1 from public.tenant_admin_audit_events e where row_to_json(e)::text like '%'||current_setting('dev014.token1')||'%'),'plaintext audited';
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb') is null,'provider source without texts shows the placeholder';
 raise notice 'PASS L-08 the plaintext token is in no table and no audit row';
end $$;

-- L-09 provider pushes (service role): the token selects the restaurant; unknown tokens store nothing.
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000b1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000002','itrk','api');
 perform set_config('dev014.token2',v->>'token',false);
end $$;
reset role;
set role service_role;
do $$ declare t text; begin
 assert public.check_legal_provider_token_v1('itrk',current_setting('dev014.token1'))='ok';
 assert public.check_legal_provider_token_v1('itrk',repeat('0',64))='unauthorized';
 assert public.check_legal_provider_token_v1('itrk','not-a-token')='unauthorized';
 assert public.check_legal_provider_token_v1('erecht24',current_setting('dev014.token1'))='unauthorized';
 assert public.receive_legal_provider_text_v1('itrk',repeat('0',64),'agb','AGB','<p>x</p>')='unauthorized';
 perform public.dev014_test_fails(format('select public.receive_legal_provider_text_v1(%L,%L,%L,%L,%L)','itrk',current_setting('dev014.token1'),'versand','V','<p>x</p>'),'22023');
 perform public.dev014_test_fails(format('select public.receive_legal_provider_text_v1(%L,%L,%L,%L,%L)','itrk',current_setting('dev014.token1'),'agb','AGB','  '),'22023');
 foreach t in array array['impressum','datenschutz','agb','widerruf'] loop
  assert public.receive_legal_provider_text_v1('itrk',current_setting('dev014.token1'),t,'ITRK '||t,'<p>itrk '||t||'</p>')='stored';
 end loop;
 assert public.receive_legal_provider_text_v1('itrk',current_setting('dev014.token1'),'agb','ITRK AGB v2','<p>itrk agb v2</p>')='stored';
 assert public.receive_legal_provider_text_v1('itrk',current_setting('dev014.token2'),'agb','Zwei AGB','<p>zwei</p>')='stored';
 raise notice 'PASS L-09 pushes stored for the token''s restaurant; unknown tokens and invalid texts are refused';
end $$;
reset role;
do $$ declare v jsonb; begin
 v := public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb');
 assert v->>'title'='ITRK AGB v2' and v->>'html'='<p>itrk agb v2</p>',v::text;
 assert (select count(*) from public.tenant_legal_texts where tenant_id='d1400000-0000-4000-8000-000000000001' and source='itrk')=4,'latest version replaces';
 assert (select count(*) from public.tenant_legal_texts where tenant_id='d1400000-0000-4000-8000-000000000002')=1,'second restaurant isolated';
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000002','agb') is null,'second restaurant has not chosen the provider yet';
 assert (select count(*) from public.tenant_admin_audit_events where action='legal.text_received' and actor_user_id is null and source='api'
  and tenant_id='d1400000-0000-4000-8000-000000000001')=5,'pushes audited';
 raise notice 'PASS L-10 the shop shows the newest pushed version; restaurants stay isolated; every push is audited';
end $$;
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001');
 assert v->>'goLiveReady'='true' and v->'missing'='[]'::jsonb and jsonb_array_length(v->'texts')=8,v::text;
 raise notice 'PASS L-11 provider texts make the shop ready; pasted texts remain stored';
end $$;

-- L-12 rotating replaces the token at once; disconnecting (also by an AI caller) stops pushes, texts stay.
do $$ declare v jsonb; begin
 v := public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','itrk','admin_ui');
 perform set_config('dev014.token3',v->>'token',false);
 perform public.dev014_test_fails($q$select public.revoke_legal_provider_token_v1('d1400000-0000-4000-8000-000000000002','itrk','ai')$q$,'42501');
end $$;
reset role;
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000b1') \g /dev/null
do $$ declare v jsonb; begin
 v := public.revoke_legal_provider_token_v1('d1400000-0000-4000-8000-000000000002','itrk','ai');
 assert v#>>'{itrk,paired}'='false' and jsonb_array_length(v->'texts')=1,v::text;
end $$;
reset role;
set role service_role;
do $$ begin
 assert public.check_legal_provider_token_v1('itrk',current_setting('dev014.token1'))='unauthorized','old token still works';
 assert public.check_legal_provider_token_v1('itrk',current_setting('dev014.token3'))='ok';
 assert public.check_legal_provider_token_v1('itrk',current_setting('dev014.token2'))='unauthorized','revoked token still works';
 raise notice 'PASS L-12 a new token replaces the old one immediately; disconnecting stops pushes and keeps the texts';
end $$;
reset role;

-- L-13 suspended restaurant: settings stay readable, nothing can be changed, pushes are refused, the shop shows nothing.
update public.tenants set is_active=false where id='d1400000-0000-4000-8000-000000000001';
select public.dev014_test_as('d1400000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ begin
 assert public.get_tenant_legal_settings_v1('d1400000-0000-4000-8000-000000000001')->>'provider'='itrk';
 perform public.dev014_test_fails($q$select public.set_tenant_legal_provider_v1('d1400000-0000-4000-8000-000000000001','manual','admin_ui')$q$,'42501');
 perform public.dev014_test_fails($q$select public.save_tenant_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb','AGB','<p>x</p>','admin_ui')$q$,'42501');
 perform public.dev014_test_fails($q$select public.create_legal_provider_token_v1('d1400000-0000-4000-8000-000000000001','itrk','admin_ui')$q$,'42501');
end $$;
reset role;
set role service_role;
do $$ begin
 assert public.check_legal_provider_token_v1('itrk',current_setting('dev014.token3'))='suspended';
 assert public.receive_legal_provider_text_v1('itrk',current_setting('dev014.token3'),'agb','AGB neu','<p>neu</p>')='suspended';
end $$;
reset role;
set role anon;
do $$ begin
 assert public.get_public_legal_text_v1('d1400000-0000-4000-8000-000000000001','agb') is null,'suspended restaurant shows texts';
end $$;
reset role;
do $$ begin
 assert (select title from public.tenant_legal_texts where tenant_id='d1400000-0000-4000-8000-000000000001' and source='itrk' and text_type='agb')='ITRK AGB v2';
 raise notice 'PASS L-13 suspended restaurant: read-only, pushes refused, shop shows no texts';
end $$;
