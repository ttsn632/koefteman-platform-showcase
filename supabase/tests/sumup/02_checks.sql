-- SumUp Cloud API sequential SQL checks.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$ declare f text; begin
 foreach f in array array[
  'public.save_sumup_credentials_v1(uuid,uuid,text,text,text,text,boolean,text)',
  'public.clear_sumup_credentials_v1(uuid,uuid,text)',
  'public.save_sumup_reader_v1(uuid,uuid,text,text,text,boolean,text)',
  'public.sumup_credentials_v1(uuid)',
  'public.sumup_theke_status_v1(uuid)',
  'public.sumup_claim_checkout_v1(uuid,uuid,text,integer,text,text)',
  'public.sumup_bind_checkout_v1(uuid,text,text,text)',
  'public.sumup_checkout_by_idempotency_v1(uuid,text)',
  'public.sumup_checkout_by_client_tx_v1(text)',
  'public.sumup_set_checkout_status_v1(uuid,text,text,text)'
 ] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 assert not has_table_privilege('anon','public.sumup_reader_checkouts','select')
  and not has_table_privilege('authenticated','public.sumup_reader_checkouts','select')
  and not has_table_privilege('service_role','public.sumup_reader_checkouts','select'),
  'API role may read sumup_reader_checkouts';
 raise notice 'PASS S-01 grants: SumUp RPCs service-role only; checkout table closed';
end $$;

-- The SumUp migration runs after the ad channel migration: its provider checks must keep meta/tiktok/google_ads.
do $$ declare p text; begin
 foreach p in array array['stripe','paypal','hellocash','lexware_office','document_ai','meta','tiktok','google_ads','sumup'] loop
  insert into public.tenant_integrations(tenant_id,provider) values ('e8000000-0000-4000-8000-000000000002',p);
 end loop;
 begin
  insert into public.tenant_integrations(tenant_id,provider) values ('e8000000-0000-4000-8000-000000000002','unknown_provider');
  assert false,'unknown provider accepted';
 exception when check_violation then null;
 end;
 assert pg_get_constraintdef((select oid from pg_constraint where conname='tenant_integration_secrets_provider_check'))
  like all (array['%paypal%','%hellocash%','%meta%','%tiktok%','%sumup%']),'secret provider check lost a provider';
 delete from public.tenant_integrations where tenant_id='e8000000-0000-4000-8000-000000000002';
 raise notice 'PASS S-05 provider checks keep the ad channels and add sumup';
end $$;

do $$ declare v text; begin
 v := su.save('e8000000-0000-4000-8001-000000000001','e8000000-0000-4000-8000-000000000001');
 assert v::jsonb->>'status'='connected',v;
 assert (select count(*) from vault.decrypted_secrets where decrypted_secret like '%sup_sk_test_secret_value_abcdef12%')=1,'secret not in Vault';
 assert not exists(select 1 from public.tenant_integrations i where position('sup_sk_test' in row_to_json(i)::text)>0),'secret in integrations';
 assert not exists(select 1 from public.tenant_admin_audit_events a where position('sup_sk_test' in row_to_json(a)::text)>0),'secret in audit';
 assert (select public.sumup_theke_status_v1('e8000000-0000-4000-8000-000000000001')->>'readerReady')='false','reader not ready yet';
 assert v::jsonb->>'enabled'='false',v;
 assert su.run('service_role',null,'select public.save_sumup_reader_v1(''e8000000-0000-4000-8001-000000000001'',''e8000000-0000-4000-8000-000000000001'',''rdr_3MSAFM23CK82VSTT4BN6RWSQ65'',''Theke'',''solo'',null,''admin_ui'')->>''readerReady''',true)='false','pair alone keeps Cloud API off';
 assert (select public.sumup_theke_status_v1('e8000000-0000-4000-8000-000000000001')->>'readerReady')='false','theke not ready before the switch';
 assert (select public.sumup_theke_status_v1('e8000000-0000-4000-8000-000000000001')->>'enabled')='false','enabled defaults to false';
 assert (select public.sumup_credentials_v1('e8000000-0000-4000-8000-000000000001')->>'enabled')='false','credentials enabled defaults to false';
 assert su.run('service_role',null,'select public.save_sumup_reader_v1(''e8000000-0000-4000-8001-000000000001'',''e8000000-0000-4000-8000-000000000001'',''rdr_3MSAFM23CK82VSTT4BN6RWSQ65'',''Theke'',''solo'',true,''admin_ui'')->>''readerReady''',true)='true','switch on';
 assert (select public.sumup_theke_status_v1('e8000000-0000-4000-8000-000000000001')->>'readerReady')='true','theke ready';
 v := su.save('e8000000-0000-4000-8001-000000000001','e8000000-0000-4000-8000-000000000001');
 assert v::jsonb->>'enabled'='true' and v::jsonb->>'readerReady'='true','re-saving credentials keeps the switch: '||v;
 raise notice 'PASS S-02 save + pair: secret only in Vault, Cloud API off until switched on, readerReady after the switch';
end $$;

do $$ declare r text; begin
 assert su.save('e8000000-0000-4000-8001-000000000003','e8000000-0000-4000-8000-000000000001')='ERR:42501','staff save';
 r := su.run('service_role',null,format(
  'select public.sumup_claim_checkout_v1(%L,%L,%L,%s,%L,%L)::text',
  'e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000003',
  'bbbbbbbb-0000-4000-8000-0000000000b1',1500,'EUR','rdr_3MSAFM23CK82VSTT4BN6RWSQ65'),true);
 assert r::jsonb->>'status'='pending' and (r::jsonb->>'created')::boolean is true,r;
 r := su.run('service_role',null,format(
  'select public.sumup_claim_checkout_v1(%L,%L,%L,%s,%L,%L)::text',
  'e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000003',
  'bbbbbbbb-0000-4000-8000-0000000000b1',1500,'EUR','rdr_3MSAFM23CK82VSTT4BN6RWSQ65'),true);
 assert r::jsonb->>'created'='false',r;
 assert su.run('service_role',null,format(
  'select public.sumup_claim_checkout_v1(%L,%L,%L,%s,%L,%L)::text',
  'e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000003',
  'bbbbbbbb-0000-4000-8000-0000000000b1',999,'EUR','rdr_3MSAFM23CK82VSTT4BN6RWSQ65'),true)='ERR:22023','mismatch amount';
 assert su.run('service_role',null,format(
  'select public.sumup_bind_checkout_v1(%L,%L,%L,%L)->>%L',
  'e8000000-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-0000000000b1',
  'cccccccc-0000-4000-8000-0000000000c1','dddddddd-0000-4000-8000-0000000000d1','clientTransactionId'),true)
  ='cccccccc-0000-4000-8000-0000000000c1','bind';
 assert su.run('service_role',null,format(
  'select public.sumup_set_checkout_status_v1(%L,%L,%L,null)->>%L',
  'e8000000-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-0000000000b1','successful','status'),true)='successful';
 assert su.run('service_role',null,format(
  'select public.sumup_set_checkout_status_v1(%L,%L,%L,%L)->>%L',
  'e8000000-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-0000000000b1','failed','late','status'),true)='successful','sticky';
 raise notice 'PASS S-03 idempotent claim, bind, sticky successful';
end $$;

do $$ begin
 assert su.run('service_role',null,'select public.clear_sumup_credentials_v1(''e8000000-0000-4000-8001-000000000001'',''e8000000-0000-4000-8000-000000000001'',''admin_ui'')->>''connected''',true)='false';
 assert not exists(select 1 from vault.secrets where name like 'sumup_credentials:%'),'Vault left';
 assert (select public.sumup_theke_status_v1('e8000000-0000-4000-8000-000000000001')->>'readerReady')='false';
 raise notice 'PASS S-04 clear removes Vault secret and readerReady';
end $$;

-- Current SumUp key prefixes (sup_sk_ / sup_afk_) and the older formats save; malformed keys are refused.
-- Synthetic values only.
create function su.save_keys(p_api_key text, p_affiliate_key text) returns text language sql as $$
 select su.run('service_role', null, format('select public.save_sumup_credentials_v1(%L,%L,%L,%L,%L,%L,%L,%L)->>%L',
  'e8000000-0000-4000-8001-000000000004', 'e8000000-0000-4000-8000-000000000002', 'MTEST00A', p_api_key, p_affiliate_key,
  'de.koefteman.admin', null, 'admin_ui', 'status'), true) $$;
do $$ begin
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'sup_afk_TESTxxxxxxxx_xxxx-xxxxxxxxxxxx')='connected','prefixed keys';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', '00000000-0000-4000-8000-00000000a0f1')='connected','older affiliate key';
 assert su.save_keys('TESTxxxxxxxxxxxxxxxx.xx~xx+xx/xx=', 'sup_afk_TESTxxxxxxxxxxxx')='connected','older API key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'sup_afk_TEST xxxxxxxx')='ERR:22023','space in affiliate key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'sup_afk_TEST.xxxxxxxx')='ERR:22023','dot in prefixed affiliate key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'sup_afk_short')='ERR:22023','short affiliate key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'sup_afk_' || repeat('x', 121))='ERR:22023','long affiliate key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxxxx', 'TESTxxxx-not-hex')='ERR:22023','older affiliate key not hex';
 assert su.save_keys('sup_sk_TESTxxxxx', 'sup_afk_TESTxxxxxxxxxxxx')='ERR:22023','short API key';
 assert su.save_keys('sup_sk_TESTxxxxxxxxxxxxxxxxxxxxxx x', 'sup_afk_TESTxxxxxxxxxxxx')='ERR:22023','space in API key';
 perform su.run('service_role',null,'select public.clear_sumup_credentials_v1(''e8000000-0000-4000-8001-000000000004'',''e8000000-0000-4000-8000-000000000002'',''admin_ui'')::text',true);
 raise notice 'PASS S-06 sup_sk_/sup_afk_ keys and the older formats save, malformed keys are refused';
end $$;
