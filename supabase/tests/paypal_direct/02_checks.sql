-- PayPal direct-mode sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-01 grants: only the service role reaches the RPCs; no API role reads the secret references.
do $$ declare f text; begin
 foreach f in array array['public.save_paypal_direct_credentials_v1(uuid,uuid,text,text,text,text,text)',
  'public.clear_paypal_direct_credentials_v1(uuid,uuid,text)','public.paypal_direct_credentials_v1(uuid)','public.paypal_direct_ready_v1(uuid,text)','public.paypal_reference_tenant_v1(text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 assert not has_table_privilege('anon','public.tenant_integration_secrets','select') and not has_table_privilege('authenticated','public.tenant_integration_secrets','select'),
  'API role may read tenant_integration_secrets';
 raise notice 'PASS P-01 grants: RPCs service-role only, secret references closed to anon and authenticated';
end $$;

-- P-02 an owner's save stores the secret in Vault only and binds the app's client ID as connected account.
do $$ declare v text; begin
 v := pd.save('d8000000-0000-4000-8001-000000000001','d8000000-0000-4000-8000-000000000001','CLIENT_one_0123456789','SECRET_one_0123456789abcdef');
 assert v::jsonb->>'status'='connected',v;
 assert (select count(*) from vault.decrypted_secrets where decrypted_secret='SECRET_one_0123456789abcdef')=1,'secret not in Vault';
 assert not exists(select 1 from public.tenant_integrations i where position('SECRET_one' in row_to_json(i)::text)>0),'secret in tenant_integrations';
 assert not exists(select 1 from public.tenant_admin_audit_events a where position('SECRET_one' in row_to_json(a)::text)>0),'secret in the audit trail';
 assert (select external_account_id||'/'||status||'/'||(configuration->>'mode')||'/'||(configuration->>'environment') from public.tenant_integrations
  where tenant_id='d8000000-0000-4000-8000-000000000001' and provider='paypal')='CLIENT_one_0123456789/connected/direct/live','integration row';
 assert (select string_agg(action,',' order by action) from public.tenant_admin_audit_events where tenant_id='d8000000-0000-4000-8000-000000000001')
  ='integration.account_bound,integration.credentials_saved','audit trail';
 assert pd.run('service_role',null,'select public.paypal_direct_credentials_v1(''d8000000-0000-4000-8000-000000000001'')->>''clientSecret''')='SECRET_one_0123456789abcdef',
  'the ordering Worker reads the secret';
 assert pd.run('anon',null,'select public.get_checkout_payment_methods_v1(''d8000000-0000-4000-8000-000000000001'')->>''paypal''')='true','shop offers PayPal';
 assert pd.run('service_role',null,'select public.paypal_direct_ready_v1(''d8000000-0000-4000-8000-000000000001'',''live'')::text')='true','ready for live';
 assert pd.run('service_role',null,'select public.paypal_direct_ready_v1(''d8000000-0000-4000-8000-000000000001'',''sandbox'')::text')='false','not ready for sandbox';
 assert pd.run('service_role',null,'select coalesce(public.paypal_direct_ready_v1(''d8000000-0000-4000-8000-000000000002'',''live'')::text,''none'')')='none','tenant without direct mode';
 raise notice 'PASS P-02 owner save: secret only in Vault (not in integrations or audit), account bound, audited, ready only for its environment, shop offers PayPal';
end $$;

-- P-03 nobody but the service role, and no browser-side role, reads the secret: not anon, not a member, not the owner.
do $$ declare r text; u uuid; q text; begin
 foreach q in array array['select count(*)::text from public.tenant_integration_secrets',
  'select count(*)::text from vault.decrypted_secrets','select count(*)::text from vault.secrets',
  'select public.paypal_direct_credentials_v1(''d8000000-0000-4000-8000-000000000001'')::text'] loop
  assert pd.run('anon',null,q) like 'ERR:%','anon: '||q;
  foreach u in array array['d8000000-0000-4000-8001-000000000001','d8000000-0000-4000-8001-000000000002','d8000000-0000-4000-8001-000000000003']::uuid[] loop
   r := pd.run('authenticated',u,q);
   assert r like 'ERR:%','member '||u||' read: '||q||' = '||r;
  end loop;
 end loop;
 -- The owner sees the integration row (RLS owner/admin), and it carries no secret.
 r := pd.run('authenticated','d8000000-0000-4000-8001-000000000001','select string_agg(row_to_json(i)::text,'','') from public.tenant_integrations i');
 assert r like '%CLIENT_one_0123456789%' and r not like '%SECRET_one%','owner row '||r;
 assert pd.run('authenticated','d8000000-0000-4000-8001-000000000003','select count(*)::text from public.tenant_integrations')='0','staff sees integrations';
 raise notice 'PASS P-03 anon, owner, admin and staff cannot read the secret (table, Vault, RPC); the owner''s integration row has no secret';
end $$;

-- P-04 role check in the database: staff, a foreign owner and a bad source are refused; nothing changes.
do $$ begin
 assert pd.save('d8000000-0000-4000-8001-000000000003','d8000000-0000-4000-8000-000000000001','CLIENT_staff_0123456789','SECRET_staff_0123456789abcd')='ERR:42501','staff';
 assert pd.save('d8000000-0000-4000-8001-000000000004','d8000000-0000-4000-8000-000000000001','CLIENT_foreign_0123456789','SECRET_foreign_0123456789ab')='ERR:42501','foreign owner';
 assert pd.save('d8000000-0000-4000-8001-000000000001','d8000000-0000-4000-8000-000000000001','CLIENT_one_0123456789','SECRET_src_0123456789abcdef',true,'browser')='ERR:22023','source';
 assert pd.run('service_role',null,'select public.clear_paypal_direct_credentials_v1(''d8000000-0000-4000-8001-000000000003'',''d8000000-0000-4000-8000-000000000001'',''admin_ui'')::text',true)='ERR:42501','staff clear';
 assert pd.run('service_role',null,'select public.paypal_direct_credentials_v1(''d8000000-0000-4000-8000-000000000001'')->>''clientSecret''')='SECRET_one_0123456789abcdef','unchanged';
 assert (select count(*) from vault.secrets where name like 'paypal_client_secret:%')=1,'a refused save left a Vault secret';
 raise notice 'PASS P-04 staff, a foreign owner and an undeclared source are refused (42501/22023) and change nothing';
end $$;

-- P-05 an admin replaces the secret in place; one PayPal app cannot be bound to a second restaurant.
do $$ begin
 assert pd.save('d8000000-0000-4000-8001-000000000002','d8000000-0000-4000-8000-000000000001','CLIENT_one_0123456789','SECRET_two_0123456789abcdef')::jsonb->>'status'='connected','admin save';
 assert pd.run('service_role',null,'select public.paypal_direct_credentials_v1(''d8000000-0000-4000-8000-000000000001'')->>''clientSecret''')='SECRET_two_0123456789abcdef','replaced';
 assert (select count(*) from vault.secrets where name like 'paypal_client_secret:%')=1,'replacing created a second Vault secret';
 assert pd.save('d8000000-0000-4000-8001-000000000004','d8000000-0000-4000-8000-000000000002','CLIENT_one_0123456789','SECRET_dup_0123456789abcdef')='ERR:23505','same app twice';
 assert (select count(*) from vault.secrets where name like 'paypal_client_secret:%')=1,'a refused bind left a Vault secret';
 raise notice 'PASS P-05 the secret is replaced in place; an app bound to one restaurant cannot be bound to another (23505)';
end $$;

-- P-06 disconnect deletes the Vault secret, unbinds the account, is audited, and the shop stops offering PayPal.
do $$ begin
 assert pd.run('service_role',null,'select public.clear_paypal_direct_credentials_v1(''d8000000-0000-4000-8001-000000000001'',''d8000000-0000-4000-8000-000000000001'',''admin_ui'')->>''status''',true)='not_connected','clear';
 assert not exists(select 1 from vault.secrets where name like 'paypal_client_secret:%'),'Vault secret left behind';
 assert not exists(select 1 from public.tenant_integration_secrets),'reference left behind';
 assert pd.run('service_role',null,'select coalesce(public.paypal_direct_credentials_v1(''d8000000-0000-4000-8000-000000000001'')::text,''none'')')='none','credentials after clear';
 assert pd.run('anon',null,'select public.get_checkout_payment_methods_v1(''d8000000-0000-4000-8000-000000000001'')->>''paypal''')='false','shop still offers PayPal';
 assert pd.run('service_role',null,'select coalesce(public.paypal_direct_ready_v1(''d8000000-0000-4000-8000-000000000001'',''live'')::text,''none'')')='none','ready after clear';
 assert (select external_account_id is null and status='not_connected' and configuration='{}'::jsonb from public.tenant_integrations
  where tenant_id='d8000000-0000-4000-8000-000000000001' and provider='paypal'),'integration not reset';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.credentials_cleared' and previous->>'external_account_id'='CLIENT_one_0123456789'),'not audited';
 raise notice 'PASS P-06 disconnect deletes the Vault secret and the account binding, is audited, and the shop hides PayPal';
end $$;
