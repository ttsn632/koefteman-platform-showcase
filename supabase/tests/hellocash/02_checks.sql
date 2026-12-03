-- HelloCash and integration outbox sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Ids: tenants cc..8000..01 (one), ..02 (two), ..03 (three); users cc..8001..01 owner one, ..02 admin one,
-- ..03 staff one, ..04 owner two, ..05 owner three; categories cc..8002..01 Köfte, ..02 Getränke; products
-- cc..8003..01 Köfte im Brot (Köfte), ..02 Ayran (Getränke), ..03 Pommes (no category), ..04 tenant two, ..05 three.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- H-01 grants: runner and Worker RPCs are service-role only, member RPCs authenticated only, no API role writes
-- the new tables or the product links, owners read them through RLS only.
do $$ declare f text; t text; begin
 foreach f in array array[
  'public.claim_integration_jobs_v1(text,integer,integer,uuid,text[])','public.finish_integration_job_v1(uuid,uuid,text,text,text,integer,jsonb)',
  'public.store_integration_remote_items_v1(uuid,uuid,text,jsonb,text)','public.save_hellocash_connection_v1(uuid,uuid,text,text,text,boolean,text[],text)',
  'public.clear_hellocash_connection_v1(uuid,uuid,text)','public.hellocash_token_v1(uuid,boolean)','public.record_hellocash_token_rejected_v1(uuid)',
  'public.link_hellocash_article_v1(uuid,uuid,uuid,text,text,jsonb,timestamptz,text,text,jsonb)','public.unlink_hellocash_article_v1(uuid,uuid,uuid,text)',
  'public.link_hellocash_category_v1(uuid,uuid,uuid,text,text,text)','public.hellocash_article_job_context_v1(uuid,uuid)',
  'public.record_hellocash_article_sync_v1(uuid,uuid,text,text,jsonb,timestamptz,jsonb,text,jsonb,boolean)','public.record_hellocash_category_v1(uuid,uuid,text,text)',
  'public.hellocash_mappings_due_v1(integer,integer,uuid)','public.hellocash_catalog_state_v1(uuid)','public.save_tenant_integration_v1(uuid,uuid,text,text,text,jsonb,text,text)',
  'public.start_hellocash_batch_v1(uuid,uuid,text,jsonb,jsonb,text)','public.hellocash_category_job_context_v1(uuid,uuid)',
  'public.hellocash_reconcile_due_v1(integer,integer,uuid)','public.hellocash_reconcile_state_v1(uuid)','public.record_hellocash_reconcile_v1(uuid,jsonb,jsonb,uuid[],jsonb)',
  'public.record_hellocash_reconcile_attempt_v1(uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.retry_integration_job_v1(uuid,uuid,text)','public.cancel_integration_job_v1(uuid,uuid,text)',
  'public.set_hellocash_test_mode_v1(uuid,boolean,text)','public.resolve_hellocash_deviation_v1(uuid,uuid,text,text)','public.hellocash_attention_v1(uuid)',
  'public.resolve_hellocash_deviations_v1(uuid,text,text)','public.integration_batch_v1(uuid,text,uuid)','public.hellocash_sync_status_v1(uuid)'] loop
  assert not has_function_privilege('anon',f,'execute') and has_function_privilege('authenticated',f,'execute'),'member RPC grants '||f;
 end loop;
 foreach f in array array['public.enqueue_integration_job(uuid,text,text,text,uuid,jsonb,boolean)',
  'public.log_integration_event(uuid,text,text,text,text,uuid,text,text,jsonb,uuid,uuid)','public.apply_hellocash_state_to_product(uuid,uuid,jsonb)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute')
   and not has_function_privilege('service_role',f,'execute'),'internal function callable '||f;
 end loop;
 foreach f in array array['public.queue_product_integration_sync()','public.queue_product_integration_removal()','public.integration_code(text)',
  'public.close_category_integration_jobs()'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'internal function callable by API role '||f;
 end loop;
 foreach t in array array['public.integration_jobs','public.integration_sync_events','public.integration_remote_items','public.category_external_mappings',
  'public.integration_batches'] loop
  assert not has_table_privilege('anon',t,'select,insert,update,delete,truncate'),'anon on '||t;
  assert has_table_privilege('authenticated',t,'select') and not has_table_privilege('authenticated',t,'insert,update,delete,truncate'),'authenticated on '||t;
  assert not has_table_privilege('service_role',t,'select,insert,update,delete,truncate'),'service_role table grant on '||t;
 end loop;
 assert not has_table_privilege('authenticated','public.product_external_mappings','insert,update,delete,truncate'),'members still write product links';
 assert has_table_privilege('authenticated','public.product_external_mappings','select'),'members lost read on product links';
 assert not has_table_privilege('anon','public.product_external_mappings','select,insert,update,delete'),'anon on product links';
 raise notice 'PASS H-01 grants: runner/Worker RPCs service-role only, member RPCs authenticated only, new tables read-only through RLS, product links written by RPCs only';
end $$;

-- H-02 an owner's connect keeps the token in Vault only, binds the company, starts in test mode, is audited.
do $$ declare v text; begin
 v := hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_one_0123456789.sig','4711');
 assert v::jsonb->>'status'='connected' and (v::jsonb->>'testMode')::boolean,v;
 assert (select count(*) from vault.decrypted_secrets where decrypted_secret like '%TOKEN_one_0123456789%')=1,'token not in Vault';
 assert not exists(select 1 from public.tenant_integrations i where position('TOKEN_one' in row_to_json(i)::text)>0),'token in tenant_integrations';
 assert not exists(select 1 from public.tenant_admin_audit_events a where position('TOKEN_one' in row_to_json(a)::text)>0),'token in the audit trail';
 assert not exists(select 1 from public.integration_sync_events e where position('TOKEN_one' in row_to_json(e)::text)>0),'token in the history';
 assert (select external_account_id||'/'||status||'/'||(configuration->>'test_mode')||'/'||(configuration->>'company_name') from public.tenant_integrations
  where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash')='4711/connected/true/Köfteman GmbH','integration row';
 assert (select string_agg(action,',' order by action) from public.tenant_admin_audit_events where tenant_id='cc000000-0000-4000-8000-000000000001')
  ='integration.account_bound,integration.credentials_saved','audit trail';
 assert hc.svc('select public.hellocash_token_v1(''cc000000-0000-4000-8000-000000000001'')->>''token''') like '%TOKEN_one_0123456789%','the Worker reads the token';
 raise notice 'PASS H-02 owner connect: token only in Vault (not in integrations, audit or history), company bound, test mode on, audited';
end $$;

-- H-03 nobody but the service role reads the token; staff, a foreign owner and a bad source cannot connect; bad input is refused.
do $$ declare q text; u uuid; begin
 foreach q in array array['select count(*)::text from public.tenant_integration_secrets','select count(*)::text from vault.decrypted_secrets',
  'select public.hellocash_token_v1(''cc000000-0000-4000-8000-000000000001'')::text'] loop
  assert hc.run('anon',null,q) like 'ERR:%','anon: '||q;
  foreach u in array array['cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8001-000000000003']::uuid[] loop
   assert hc.run('authenticated',u,q) like 'ERR:%','member '||u||': '||q;
  end loop;
 end loop;
 assert hc.connect('cc000000-0000-4000-8001-000000000003','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_staff_0123456789.sig','4711')='ERR:42501','staff';
 assert hc.connect('cc000000-0000-4000-8001-000000000004','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_foreign_0123456.sig','4711')='ERR:42501','foreign owner';
 assert hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_src_0123456789.sig','4711','browser')='ERR:22023','source';
 assert hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','short','4711')='ERR:22023','short token';
 assert hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN with space.sig','4711')='ERR:22023','token charset';
 assert hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_one_0123456789.sig','abc')='ERR:22023','company id';
 assert (select count(*) from vault.secrets where name like 'hellocash_api_token:%')=1,'a refused connect left a Vault secret';
 raise notice 'PASS H-03 anon, owner and staff cannot read the token; staff, foreign owner, bad source and malformed input are refused';
end $$;

-- H-04 one HelloCash company serves one restaurant; the test mode is switched by owners/admins only and audited.
do $$ begin
 assert hc.connect('cc000000-0000-4000-8001-000000000004','cc000000-0000-4000-8000-000000000002','eyJhbGciOiJIUzI1NiJ9.TOKEN_two_0123456789.sig','4711')='ERR:23505','same company twice';
 assert (select count(*) from vault.secrets where name like 'hellocash_api_token:%')=1,'a refused bind left a Vault secret';
 assert hc.member('cc000000-0000-4000-8001-000000000003','select public.set_hellocash_test_mode_v1(''cc000000-0000-4000-8000-000000000001'',false,''admin_ui'')::text')='ERR:42501','staff';
 assert hc.member('cc000000-0000-4000-8001-000000000004','select public.set_hellocash_test_mode_v1(''cc000000-0000-4000-8000-000000000002'',false,''admin_ui'')::text')='ERR:P0002','not connected';
 assert hc.member('cc000000-0000-4000-8001-000000000002','select public.set_hellocash_test_mode_v1(''cc000000-0000-4000-8000-000000000001'',false,''admin_ui'')->>''testMode''')='false','admin';
 assert (select configuration->>'test_mode' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash')='false','stored';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.test_mode_changed' and next->>'test_mode'='false'),'audited';
 -- Reconnecting keeps the chosen mode.
 perform hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_one_0123456789.sig','4711');
 assert (select configuration->>'test_mode' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash')='false','reconnect kept the mode';
 assert (select count(*) from vault.secrets where name like 'hellocash_api_token:%')=1,'reconnect created a second secret';
 perform hc.member('cc000000-0000-4000-8001-000000000001','select public.set_hellocash_test_mode_v1(''cc000000-0000-4000-8000-000000000001'',true,''admin_ui'')::text');
 raise notice 'PASS H-04 one company per restaurant (23505); test mode: staff refused, admin switches it (audited), a reconnect keeps it';
end $$;

-- H-05 linking: 'push' stores the baseline and queues one push; the same article cannot serve two products.
do $$ declare v text; begin
 v := hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000001','101','push');
 assert v::jsonb->>'syncStatus'='pending',v;
 assert (select metadata->'baseline'->>'takeAwayGrossCents' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='800','baseline';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','queued push';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.mapping_linked' and next->>'external_id'='101'),'audited';
 assert hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000002','101','push')='ERR:23505','article twice';
 assert hc.link('cc000000-0000-4000-8001-000000000003','cc000000-0000-4000-8003-000000000002','102','push')='ERR:42501','staff links';
 assert hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000004','102','push')='ERR:P0002','foreign product';
 assert hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000002','x1','push')='ERR:22023','external id';
 assert hc.member('cc000000-0000-4000-8001-000000000001',$q$insert into public.product_external_mappings(tenant_id,product_id,provider,external_id) values('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8003-000000000002','hellocash','999') returning 'ok'$q$) like 'ERR:42501%','owner writes a link around the RPC';
 raise notice 'PASS H-05 link with push: baseline stored, one push queued, audited; duplicate article, staff, foreign product, bad id and direct writes refused';
end $$;

-- H-06 catalog saves queue pushes without waiting: changes fold into the open job; availability and unlinked products queue nothing.
do $$ begin
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set price_cents=900, selling_price_gross_cents=900 where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 perform hc.member('cc000000-0000-4000-8001-000000000002','update public.products set name=''Köfte im Brot XL'' where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 assert (select count(*) from public.integration_jobs where subject_id='cc000000-0000-4000-8003-000000000001')=1,'edits did not fold into one job';
 perform hc.member('cc000000-0000-4000-8001-000000000003','update public.products set is_available=false where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set name=''Pommes groß'' where id=''cc000000-0000-4000-8003-000000000003'' returning ''ok''');
 assert (select count(*) from public.integration_jobs)=1,'availability or an unlinked product queued a job';
 assert (select is_available from public.products where id='cc000000-0000-4000-8003-000000000001')=false,'staff availability toggle still works';
 raise notice 'PASS H-06 product saves queue a push in the same transaction; repeated edits fold into one job; availability and unlinked products queue nothing';
end $$;

-- H-07 runner lifecycle: claim leases, retry backs off (30 s), deferred waits without counting, success finishes;
-- a lost lease is reported, max attempts end as failed, every step lands in the history.
do $$ declare j jsonb; v_id uuid; lease uuid; begin
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb;
 assert jsonb_array_length(j)=1 and j->0->>'kind'='article.push' and (j->0->>'attempts')::int=1,j::text;
 v_id := (j->0->>'id')::uuid; lease := (j->0->>'leaseToken')::uuid;
 assert hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)::text')='[]','claimed twice';
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'')',v_id,gen_random_uuid()))='lease_lost','foreign lease';
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''retry'',''unavailable'',''HelloCash ist gerade nicht erreichbar.'')',v_id,lease))='pending','retry';
 assert (select next_attempt_at = now() + interval '30 seconds' and attempts=1 and last_error_code='unavailable' from public.integration_jobs where id=v_id),'backoff';
 update public.integration_jobs set next_attempt_at=now() where id=v_id;
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb; lease := (j->0->>'leaseToken')::uuid;
 assert (j->0->>'attempts')::int=2,'second attempt';
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''deferred'',''rate_limited'',null,120)',v_id,lease))='pending','deferred';
 assert (select next_attempt_at = now() + interval '120 seconds' and attempts=1 from public.integration_jobs where id=v_id),'deferred is not an attempt';
 update public.integration_jobs set next_attempt_at=now() where id=v_id;
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb; lease := (j->0->>'leaseToken')::uuid;
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'',null,''An HelloCash übertragen.'',null,''{"fields":["name"]}'')',v_id,lease))='succeeded','success';
 assert (select status='succeeded' and completed_at is not null and last_error_code is null from public.integration_jobs where id=v_id),'finished';
 assert (select string_agg(outcome,',' order by created_at, id) from public.integration_sync_events where job_id=v_id)='retry,deferred,succeeded','history';
 -- max attempts
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set name=''Köfte im Brot'' where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 update public.integration_jobs set max_attempts=1 where status='pending';
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb;
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''retry'',''unavailable'')',j->0->>'id',j->0->>'leaseToken'))='failed','gave up';
 raise notice 'PASS H-07 claim leases once; retry backs off 30 s; deferred waits and is not counted; success, lost lease and max attempts behave; history complete';
end $$;

-- H-08 members retry or cancel a stopped job; staff cannot; only failed repeatable jobs are retried.
do $$ declare v_id uuid; begin
 select j.id into v_id from public.integration_jobs j where status='failed';
 assert hc.member('cc000000-0000-4000-8001-000000000003',format('select public.retry_integration_job_v1(''cc000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',v_id))='ERR:42501','staff retry';
 assert hc.member('cc000000-0000-4000-8001-000000000004',format('select public.retry_integration_job_v1(''cc000000-0000-4000-8000-000000000002'',%L,''admin_ui'')::text',v_id))='ERR:P0002','foreign retry';
 assert hc.member('cc000000-0000-4000-8001-000000000001',format('select public.retry_integration_job_v1(''cc000000-0000-4000-8000-000000000001'',%L,''admin_ui'')->>''status''',v_id))='pending','retry';
 assert (select attempts=0 and status='pending' from public.integration_jobs where id=v_id),'reset';
 assert hc.member('cc000000-0000-4000-8001-000000000001',format('select public.retry_integration_job_v1(''cc000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',v_id))='ERR:22023','retry a pending job';
 assert hc.member('cc000000-0000-4000-8001-000000000002',format('select public.cancel_integration_job_v1(''cc000000-0000-4000-8000-000000000001'',%L,''admin_ui'')->>''status''',v_id))='cancelled','cancel';
 assert exists(select 1 from public.integration_sync_events where job_id=v_id and error_code='cancelled_by_user' and actor_user_id='cc000000-0000-4000-8001-000000000002'),'cancel in history';
 raise notice 'PASS H-08 owners/admins retry a failed job and cancel jobs; staff and foreign owners cannot; a pending job is not retried';
end $$;

-- H-09 expired leases: a repeatable job runs again, a job that must not run twice ends as failed 'outcome_unknown';
-- a job whose newer sibling is open is superseded.
do $$ declare j jsonb; first uuid; begin
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','receipt.test','order',gen_random_uuid(),'{}',false);
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,10)')::jsonb;
 assert jsonb_array_length(j)=2,j::text;
 update public.integration_jobs set leased_until=now()-interval '1 second' where status='running';
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,10)')::jsonb;
 assert jsonb_array_length(j)=1 and j->0->>'kind'='article.push' and (j->0->>'attempts')::int=2,'repeatable job reclaimed: '||j::text;
 assert (select status||':'||last_error_code from public.integration_jobs where kind='receipt.test')='failed:outcome_unknown','unsafe job not repeated';
 first := (j->0->>'id')::uuid;
 -- While it runs, the product changes again: a newer job opens; the running one cannot reopen and is superseded.
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set name=''Köfte Brot'' where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''retry'',''unavailable'')',first,j->0->>'leaseToken'))='cancelled','superseded';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','newer job open';
 assert hc.member('cc000000-0000-4000-8001-000000000001',format('select public.retry_integration_job_v1(''cc000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',
  (select id from public.integration_jobs where kind='receipt.test')))='ERR:22023','unsafe job retried';
 raise notice 'PASS H-09 expired lease: repeatable job runs again, a must-not-repeat job fails as outcome_unknown and cannot be retried; superseded jobs close';
end $$;

-- H-10 deviation: recorded by the runner, the open push waits (held), further edits fold into it; staff cannot resolve;
-- 'pull' takes HelloCash's values without queueing a push back; an inactive article cannot be pulled; 'push' releases the job.
do $$ declare dev jsonb := '{"detectedAt":"2026-10-20T09:00:00Z","remoteUpdatedAt":"2026-10-20T08:30:00Z","fields":["name","takeAwayGrossCents"],
  "remote":{"name":"Köfte Brot (Kasse)","takeAwayGrossCents":950,"takeAwayTaxRate":7,"categoryId":"7","status":"active"}}'; begin
 assert hc.svc(format('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',''deviation'',null,null,%L)::text',dev))='true','record';
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='deviation','mapping';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:held','job held';
 assert exists(select 1 from public.integration_sync_events where kind='deviation.detected' and outcome='held'),'history';
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set price_cents=990, selling_price_gross_cents=990 where id=''cc000000-0000-4000-8003-000000000001'' returning ''ok''');
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:held','edit while held';
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='deviation','edit cleared the deviation';
 assert hc.svc('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''999'',''checked'')::text')='false','stale link';
 assert hc.member('cc000000-0000-4000-8001-000000000003','select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''pull'',''admin_ui'')::text')='ERR:42501','staff';
 -- The HelloCash category 7 is linked to our "Köfte" so a pull keeps it.
 perform hc.svc('select public.record_hellocash_category_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000001'',''7'',''Köfte'')');
 assert hc.member('cc000000-0000-4000-8001-000000000001','select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''pull'',''admin_ui'')->>''syncStatus''')='synced','pull';
 assert (select name||'/'||price_cents||'/'||selling_price_gross_cents||'/'||selling_price_net_cents||'/'||tax_rate::text||'/'||category_id from public.products where id='cc000000-0000-4000-8003-000000000001')
  ='Köfte Brot (Kasse)/950/950/888/7.00/cc000000-0000-4000-8002-000000000001','pulled values';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='','pull queued or kept a push';
 assert (select metadata->'baseline'->>'name' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='Köfte Brot (Kasse)','baseline after pull';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'resolution'='pull'),'audited';
 -- An article deactivated in HelloCash: pull refused, push accepted and the push queued again.
 perform hc.svc(format('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',''deviation'',null,null,%L)',
  jsonb_set(dev,'{remote,status}','"inactive"')));
 assert hc.member('cc000000-0000-4000-8001-000000000001','select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''pull'',''admin_ui'')::text')='ERR:22023','pull inactive';
 assert hc.member('cc000000-0000-4000-8001-000000000002','select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''push'',''admin_ui'')->>''syncStatus''')='pending','push';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','push queued';
 assert (select metadata->'baseline'->>'status' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='inactive','baseline accepted';
 assert hc.member('cc000000-0000-4000-8001-000000000001','select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''push'',''admin_ui'')::text')='ERR:P0002','nothing left to resolve';
 raise notice 'PASS H-10 deviation holds the push and survives edits; pull takes HelloCash''s values (no push back), refused for an inactive article; push releases the job';
end $$;

-- H-11 the runner's context and records: synced clears the deviation and stores the new baseline; error marks the link.
do $$ declare c jsonb; begin
 c := hc.svc('select public.hellocash_article_job_context_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'')')::jsonb;
 assert c->'product'->>'grossCents'='950' and c->'product'->>'sku'='K1' and c->>'categoryExternalId'='7' and c->'category'->>'name'='Köfte' and c->'mapping'->>'externalId'='101',c::text;
 assert hc.svc('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',''synced'',''{"name":"Köfte Brot (Kasse)","takeAwayGrossCents":950,"takeAwayTaxRate":7,"categoryId":"7","status":"active"}'',''2026-10-20T10:00:00Z'')::text')='true','synced';
 assert (select sync_status||'/'||(metadata->'baseline'->>'status')||'/'||(metadata->>'remoteUpdatedAt') from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')
  ='synced/active/2026-10-20T10:00:00+00:00','after synced';
 c := hc.svc('select public.hellocash_article_job_context_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000003'')')::jsonb;
 assert c->'mapping' = 'null'::jsonb and c->'category' = 'null'::jsonb,'unlinked product context';
 raise notice 'PASS H-11 job context (product, category, category link, mapping) and synced records';
end $$;

-- H-12 periodic check candidates: in sync, not checked recently, no open job, connected tenant; category flag.
do $$ declare d jsonb; begin
 update public.integration_jobs set status='cancelled' where status in ('pending','held');
 update public.product_external_mappings set metadata = metadata || '{"checkedAt":"2026-10-01T00:00:00Z"}';
 d := hc.svc('select public.hellocash_mappings_due_v1(20,900)')::jsonb;
 assert jsonb_array_length(d)=1 and d->0->>'externalId'='101' and (d->0->>'managesCategory')::boolean and d->0->'baseline'->>'name'='Köfte Brot (Kasse)',d::text;
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 assert hc.svc('select jsonb_array_length(public.hellocash_mappings_due_v1(20,900))::text')='0','an open job hides the link from the check';
 update public.integration_jobs set status='cancelled' where status='pending';
 assert hc.svc('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',''checked'')::text')='true','checked';
 assert hc.svc('select jsonb_array_length(public.hellocash_mappings_due_v1(20,900))::text')='0','checked just now';
 assert hc.svc('select jsonb_array_length(public.hellocash_mappings_due_v1(20,0))::text')='1','on demand';
 raise notice 'PASS H-12 due links for the periodic check: synced, not recently checked, no open job';
end $$;

-- H-12b the periodic check never records over a push: only while the link still holds the state it compared against
-- and no push for the product is open or running. The jobs of one product never run at the same time.
do $$ declare exp jsonb; j jsonb; dev jsonb := '{"detectedAt":"2026-10-20T13:00:00Z","remoteUpdatedAt":"2026-10-20T12:00:00Z","fields":["name"],
  "remote":{"name":"Unser eigener Push","takeAwayGrossCents":950,"takeAwayTaxRate":7,"categoryId":"7","status":"active"}}';
  rec text := 'select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',%L,%L,%L,%L,null,%L)::text';
begin
 update public.integration_jobs set status='cancelled' where status in ('pending','held','running');
 select jsonb_build_object('baseline', metadata->'baseline', 'remoteUpdatedAt', metadata->>'remoteUpdatedAt') into exp
 from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001';
 -- A push is open: the check's deviation is not recorded and does not hold the push.
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 assert hc.svc(format(rec,'deviation',null,null,dev,exp))='false','check recorded while a push is open';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','the check held the push';
 -- It runs: a change meanwhile opens a second job, which waits until the first is finished; the check still stays out.
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb;
 assert jsonb_array_length(j)=1,j::text;
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 assert hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)::text')='[]','two pushes of one product at the same time';
 assert hc.svc(format(rec,'checked',exp->'baseline','2026-10-20T08:00:00Z',null,exp))='false','check recorded while a push runs';
 -- The push records the state it wrote and finishes; the next one may run.
 assert hc.svc(format('select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000001'',''101'',''synced'',%L,''2026-10-20T12:00:00Z'')::text',
  dev->'remote'))='true','push recorded';
 perform hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'')',j->0->>'id',j->0->>'leaseToken'));
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb;
 assert jsonb_array_length(j)=1,'the second push waits forever: '||j::text;
 perform hc.svc(format('select public.finish_integration_job_v1(%L,%L,''skipped'')',j->0->>'id',j->0->>'leaseToken'));
 -- A check that read before the push and records after it compares against a state the link no longer holds.
 assert hc.svc(format(rec,'deviation',null,null,dev,exp))='false','stale check reported our own push as a deviation';
 assert hc.svc(format(rec,'checked',exp->'baseline','2026-10-20T08:00:00Z',null,exp))='false','stale check rolled the baseline back';
 assert (select sync_status||'/'||(metadata->'baseline'->>'name')||'/'||(metadata->>'remoteUpdatedAt') from public.product_external_mappings
  where product_id='cc000000-0000-4000-8003-000000000001')='synced/Unser eigener Push/2026-10-20T12:00:00+00:00','link after the push';
 -- A check against the current state is recorded.
 select jsonb_build_object('baseline', metadata->'baseline', 'remoteUpdatedAt', metadata->>'remoteUpdatedAt') into exp
 from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001';
 assert hc.svc(format(rec,'checked',exp->'baseline','2026-10-20T12:00:00Z',null,exp))='true','current check';
 raise notice 'PASS H-12b the periodic check only records against the state it read and never while a push is open or running; pushes of one product run one after the other';
end $$;

-- H-12c a failed push and a deviation raise the alarm for owners and admins (overview and integration card); a link
-- with HelloCash's state is refused for an article that is inactive there.
do $$ declare a jsonb; before jsonb; v_id uuid; begin
 before := hc.member('cc000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert before->>'tokenRejected'='false' and (before->>'heldJobs')::int=0 and (before->>'deviations')::int=0
  and (before->>'failedJobs')::int=(select count(*) from public.integration_jobs where tenant_id='cc000000-0000-4000-8000-000000000001' and status='failed'
   and kind not like 'receipt.%'),before::text;
 v_id := public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 update public.integration_jobs set status='failed', completed_at=now() where id=v_id;
 update public.product_external_mappings set sync_status='deviation' where product_id='cc000000-0000-4000-8003-000000000001';
 a := hc.member('cc000000-0000-4000-8001-000000000002','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert (a->>'failedJobs')::int=(before->>'failedJobs')::int+1 and (a->>'deviations')::int=1 and (a->>'heldJobs')::int=0,a::text;
 assert hc.member('cc000000-0000-4000-8001-000000000003','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')='ERR:42501','staff';
 assert hc.member('cc000000-0000-4000-8001-000000000004','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')='ERR:42501','foreign owner';
 update public.integration_jobs set status='cancelled' where id=v_id;
 update public.product_external_mappings set sync_status='synced' where product_id='cc000000-0000-4000-8003-000000000001';
 assert hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000002','102','pull',
  '{"name":"Ayran alt","takeAwayGrossCents":200,"takeAwayTaxRate":7,"categoryId":null,"status":"inactive"}')='ERR:22023','pulled an inactive article';
 assert not exists(select 1 from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002'),'link left behind';
 raise notice 'PASS H-12c the alarm counts failed jobs and deviations for owners/admins only; an inactive article cannot be linked with its state';
end $$;

-- H-12d a failed push stops counting once a later push of the product succeeded or the product is linked anew; a
-- failed job that must not run twice keeps counting until a human closes it.
do $$ declare f uuid; u uuid; j jsonb; before int; begin
 update public.integration_jobs set status='cancelled' where status in ('pending','held','running');
 f := public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 update public.integration_jobs set status='failed', completed_at=now() where id=f;
 u := public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001','{}',false);
 update public.integration_jobs set status='failed', last_error_code='outcome_unknown', completed_at=now() where id=u;
 before := (hc.member('cc000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')::jsonb->>'failedJobs')::int;
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)')::jsonb;
 assert jsonb_array_length(j)=1,j::text;
 assert hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'')',j->0->>'id',j->0->>'leaseToken'))='succeeded','finish';
 assert (select status||':'||last_error_code from public.integration_jobs where id=f)='cancelled:superseded','failed push still open after a successful one';
 assert (select status from public.integration_jobs where id=u)='failed','a must-not-repeat failure was closed';
 assert (hc.member('cc000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''cc000000-0000-4000-8000-000000000001'')::text')::jsonb->>'failedJobs')::int=before-1,'alarm still counts it';
 update public.integration_jobs set status='cancelled' where id=u;
 -- Linking a product anew (here with its state as is) closes its failed pushes too.
 f := public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000002');
 update public.integration_jobs set status='failed', completed_at=now() where id=f;
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000002','102','none');
 assert (select status from public.integration_jobs where id=f)='cancelled','failed push kept after a new link';
 perform hc.svc('select public.unlink_hellocash_article_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000002'',''admin_ui'')');
 raise notice 'PASS H-12d a successful push or a new link closes failed pushes of the product (alarm follows); a must-not-repeat failure stays';
end $$;

-- H-13 category links: a human link queues pushes for the linked products of that category; the runner keeps a human link.
do $$ declare v text; begin
 v := hc.svc('select public.link_hellocash_category_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000001'',''8'',''Köfte & Co'',''admin_ui'')->>''externalId''');
 assert v='8',v;
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','push for the category''s products';
 assert hc.svc('select public.record_hellocash_category_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000001'',''9'',''Other'')')='8','runner kept the human link';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.category_linked' and next->>'external_id'='8'),'audited';
 assert hc.svc('select public.link_hellocash_category_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000001'',null,null,''admin_ui'')::text')='ERR:22023','category unlinked';
 assert hc.svc('select public.link_hellocash_category_v1(''cc000000-0000-4000-8001-000000000003'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000002'',''10'',''x'',''admin_ui'')::text')='ERR:42501','staff';
 assert hc.svc('select public.link_hellocash_category_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8002-000000000002'',''8'',''x'',''admin_ui'')::text')='ERR:23505','one HelloCash category for two of ours';
 raise notice 'PASS H-13 category links queue pushes, are audited, cannot be shared; the runner keeps a human link';
end $$;

-- H-14 deleting a linked product queues the deactivation of its article and drops its pushes; linking that article to
-- another product cancels the deactivation.
do $$ begin
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000003','103','none');
 update public.integration_jobs set status='failed', completed_at=now()
 where id=public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000003');
 perform hc.member('cc000000-0000-4000-8001-000000000001','update public.products set name=''Pommes klein'' where id=''cc000000-0000-4000-8003-000000000003'' returning ''ok''');
 perform hc.member('cc000000-0000-4000-8001-000000000001','delete from public.products where id=''cc000000-0000-4000-8003-000000000003'' returning ''ok''');
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000003')='article.deactivate:pending','deactivation queued, push dropped';
 assert not exists(select 1 from public.integration_jobs where subject_id='cc000000-0000-4000-8003-000000000003' and status='failed'),'failed push of a deleted product';
 assert (select payload->>'externalId' from public.integration_jobs where kind='article.deactivate' and status='pending')='103','payload';
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000002','103','none');
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000003')='','deactivation of a relinked article';
 raise notice 'PASS H-14 a deleted linked product deactivates its article (job carries the id); relinking the article cancels that';
end $$;

-- H-15 unlink removes the link and its open jobs and is audited; the snapshot and catalog state for the matching screen.
do $$ declare s jsonb; begin
 perform hc.svc('select public.unlink_hellocash_article_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000002'',''admin_ui'')');
 assert not exists(select 1 from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002'),'link left';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.mapping_unlinked'),'audited';
 assert hc.svc('select public.store_integration_remote_items_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''hellocash'',''[{"type":"article","id":"101","data":{"name":"Köfte Brot","code":"K1"}},{"type":"article","id":"104","data":{"name":"Wasser"}},{"type":"category","id":"8","data":{"name":"Köfte"}}]'',''admin_ui'')->''counts''->>''article''')='2','store';
 assert hc.svc('select public.store_integration_remote_items_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''hellocash'',''[{"type":"article","id":"101","data":{"name":"Köfte Brot"}}]'',''admin_ui'')->''counts''->>''article''')='1','replaced';
 assert hc.svc('select public.store_integration_remote_items_v1(''cc000000-0000-4000-8001-000000000003'',''cc000000-0000-4000-8000-000000000001'',''hellocash'',''[]'',''admin_ui'')::text')='ERR:42501','staff import';
 assert hc.svc('select public.store_integration_remote_items_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''hellocash'',''[{"type":"x y","id":"1"}]'',''admin_ui'')::text')='ERR:22023','bad item';
 s := hc.svc('select public.hellocash_catalog_state_v1(''cc000000-0000-4000-8000-000000000001'')')::jsonb;
 assert jsonb_array_length(s->'products')=2 and jsonb_array_length(s->'remote')=1 and jsonb_array_length(s->'productMappings')=1 and jsonb_array_length(s->'categoryMappings')=1
  and s->>'importedAt' is not null,s::text;
 assert exists(select 1 from jsonb_array_elements(s->'products') p where p->>'ean'='0004001'),'internal fields for the matching';
 raise notice 'PASS H-15 unlink is audited and drops jobs; the snapshot is replaced per import (owner/admin only); catalog state carries what matching needs';
end $$;

-- H-16 owners and admins read jobs, history, snapshot and category links of their own restaurant only.
do $$ declare q text; begin
 foreach q in array array['select count(*)::text from public.integration_jobs','select count(*)::text from public.integration_sync_events',
  'select count(*)::text from public.integration_remote_items','select count(*)::text from public.category_external_mappings'] loop
  assert hc.run('authenticated','cc000000-0000-4000-8001-000000000001',q)::int>0,'owner: '||q;
  assert hc.run('authenticated','cc000000-0000-4000-8001-000000000003',q)='0','staff: '||q;
  assert hc.run('authenticated','cc000000-0000-4000-8001-000000000004',q)='0','foreign owner: '||q;
  assert hc.run('anon',null,q) like 'ERR:42501%','anon: '||q;
 end loop;
 assert hc.run('authenticated','cc000000-0000-4000-8001-000000000001','with x as (update public.integration_jobs set status=''succeeded'' returning 1) select count(*)::text from x') like 'ERR:42501%','owner writes a job';
 raise notice 'PASS H-16 jobs, history, snapshot and category links: owner/admin of the restaurant read, staff/foreign/anon see nothing, nobody writes';
end $$;

-- H-17 claim only serves connected, active restaurants; a rejected token pauses the restaurant until a new one is saved.
do $$ declare j jsonb; begin
 update public.integration_jobs set status='cancelled' where status in ('pending','held');
 perform hc.connect('cc000000-0000-4000-8001-000000000005','cc000000-0000-4000-8000-000000000003','eyJhbGciOiJIUzI1NiJ9.TOKEN_three_0123456789.sig','4713');
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000003','hellocash','article.push','product','cc000000-0000-4000-8003-000000000005');
 update public.tenants set is_active=false where id='cc000000-0000-4000-8000-000000000003';
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000002','hellocash','article.push','product','cc000000-0000-4000-8003-000000000004');
 assert hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,60)::text')='[]','suspended or unconnected restaurant claimed';
 assert hc.svc('select coalesce(public.hellocash_token_v1(''cc000000-0000-4000-8000-000000000003'')::text,''none'')')='none','token of a suspended restaurant';
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 perform hc.svc('select public.record_hellocash_token_rejected_v1(''cc000000-0000-4000-8000-000000000001'')');
 assert (select status||'/'||last_error from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash')='error/token_invalid','marked';
 assert hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,60)::text')='[]','claimed while the token is rejected';
 assert hc.svc('select coalesce(public.hellocash_token_v1(''cc000000-0000-4000-8000-000000000001'')::text,''none'')')='none','token served while rejected';
 assert hc.svc('select public.hellocash_token_v1(''cc000000-0000-4000-8000-000000000001'',true)->>''token''') like '%TOKEN_one%','check can test the stored token';
 perform hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_new_0123456789.sig','4711');
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,60)')::jsonb;
 assert jsonb_array_length(j)=1 and j->0->>'tenantId'='cc000000-0000-4000-8000-000000000001','resumed after a new token';
 perform hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'')',j->0->>'id',j->0->>'leaseToken'));
 raise notice 'PASS H-17 claims skip suspended and unconnected restaurants; a rejected token pauses jobs and the token until a new one is saved';
end $$;

-- H-18 disconnect deletes the token and keeps links and jobs; another company starts over (links, snapshot, jobs gone).
do $$ begin
 perform public.enqueue_integration_job('cc000000-0000-4000-8000-000000000001','hellocash','article.push','product','cc000000-0000-4000-8003-000000000001');
 assert hc.svc('select public.clear_hellocash_connection_v1(''cc000000-0000-4000-8001-000000000001'',''cc000000-0000-4000-8000-000000000001'',''admin_ui'')->>''status''')='not_connected','clear';
 assert not exists(select 1 from vault.secrets where name='hellocash_api_token:cc000000-0000-4000-8000-000000000001'),'secret left';
 assert exists(select 1 from public.product_external_mappings where tenant_id='cc000000-0000-4000-8000-000000000001'),'links dropped on disconnect';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','job dropped on disconnect';
 assert hc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,60)::text')='[]','claimed while disconnected';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.credentials_cleared' and target='hellocash'),'audited';
 perform hc.connect('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','eyJhbGciOiJIUzI1NiJ9.TOKEN_other_0123456789.sig','5000');
 assert not exists(select 1 from public.product_external_mappings where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash'),'links of the old company';
 assert not exists(select 1 from public.category_external_mappings where tenant_id='cc000000-0000-4000-8000-000000000001'),'category links of the old company';
 assert not exists(select 1 from public.integration_remote_items where tenant_id='cc000000-0000-4000-8000-000000000001'),'snapshot of the old company';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='','jobs of the old company';
 assert exists(select 1 from public.integration_sync_events where kind='connection.company_changed'),'history';
 raise notice 'PASS H-18 disconnect keeps links and jobs (they wait); a token of another company removes links, snapshot and jobs of the old one';
end $$;

-- H-20 bulk create: owners and admins start it for a connected restaurant only; one job per category and product
-- without a link, categories due first, the starter in the payload, one batch; a second start takes over the open
-- jobs instead of queueing them twice; audited and in the history.
do $$ declare v jsonb; b1 uuid; b2 uuid; j jsonb; begin
 assert hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000003','cc000000-0000-4000-8000-000000000001','create')::text$q$)='ERR:42501','staff starts';
 assert hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000004','cc000000-0000-4000-8000-000000000002','create')::text$q$)='ERR:P0002','not connected';
 assert hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','everything')::text$q$)='ERR:22023','kind';
 v := hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','create',null,null,'admin_ui')::text$q$)::jsonb;
 assert (v->>'categories')::int=2 and (v->>'products')::int=2,v::text;
 b1 := (v->>'batchId')::uuid;
 assert (select string_agg(kind||':'||status,',' order by kind) from public.integration_jobs where batch_id=b1)
  ='article.create:pending,article.create:pending,category.create:pending,category.create:pending','jobs';
 assert (select bool_and(payload->>'actorUserId'='cc000000-0000-4000-8001-000000000001' and payload->>'source'='admin_ui') from public.integration_jobs where batch_id=b1),'starter';
 assert (select max(next_attempt_at) from public.integration_jobs where batch_id=b1 and kind='category.create')
  < (select min(next_attempt_at) from public.integration_jobs where batch_id=b1 and kind='article.create'),'categories are due first';
 assert (select total from public.integration_batches where id=b1)=4,'total';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.bulk_started' and next->>'batch_id'=b1::text),'audited';
 assert exists(select 1 from public.integration_sync_events where kind='bulk.started' and message='Fehlende anlegen gestartet: Kategorien 2, Produkte 2.'),'history';
 b2 := (hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000002','cc000000-0000-4000-8000-000000000001','create')->>'batchId'$q$))::uuid;
 assert (select count(*) from public.integration_jobs where tenant_id='cc000000-0000-4000-8000-000000000001' and kind in ('category.create','article.create'))=4,'queued twice';
 assert (select count(*) from public.integration_jobs where batch_id=b2)=4 and not exists(select 1 from public.integration_jobs where batch_id=b1),'the new batch took them over';
 assert (select context->>'categoryJobOpen' from (select hc.svc($q$select public.hellocash_article_job_context_v1('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8003-000000000001')::text$q$)::jsonb context) c)='true','waits for its category';
 j := hc.svc('select public.claim_integration_jobs_v1(''hellocash'',2,60)')::jsonb;
 assert (select string_agg(e->>'kind',',') from jsonb_array_elements(j) e)='category.create,category.create','categories are claimed first: '||j::text;
 perform hc.svc(format('select public.finish_integration_job_v1(%L,%L,''succeeded'',null,''In HelloCash angelegt.'',null,''{"action":"created","externalId":"30"}'')',j->0->>'id',j->0->>'leaseToken'));
 perform hc.svc(format('select public.finish_integration_job_v1(%L,%L,''skipped'',null,''Mehrere.'',null,''{"action":"unclear"}'')',j->1->>'id',j->1->>'leaseToken'));
 raise notice 'PASS H-20 bulk create: owners/admins of a connected restaurant; one job per unlinked category and product, categories first, starter in the payload; a second start takes the jobs over; audited';
end $$;

-- H-21 the batch for owners and admins: one item per job with its status, last outcome, message and action.
do $$ declare v jsonb; begin
 v := hc.member('cc000000-0000-4000-8001-000000000002',$q$select public.integration_batch_v1('cc000000-0000-4000-8000-000000000001','hellocash')::text$q$)::jsonb;
 assert v->>'kind'='catalog.create' and jsonb_array_length(v->'items')=4,v::text;
 assert (select string_agg(coalesce(i->>'action','-')||'/'||coalesce(i->>'outcome','-')||'/'||(i->>'status'),',' order by i->>'action')
  from jsonb_array_elements(v->'items') i where i->>'kind'='category.create')='created/succeeded/succeeded,unclear/skipped/succeeded',v::text;
 assert hc.member('cc000000-0000-4000-8001-000000000003',$q$select public.integration_batch_v1('cc000000-0000-4000-8000-000000000001','hellocash')::text$q$)='ERR:42501','staff';
 assert hc.member('cc000000-0000-4000-8001-000000000004',$q$select public.integration_batch_v1('cc000000-0000-4000-8000-000000000001','hellocash')::text$q$)='ERR:42501','foreign owner';
 assert hc.member('cc000000-0000-4000-8001-000000000004',$q$select coalesce(public.integration_batch_v1('cc000000-0000-4000-8000-000000000002','hellocash')::text,'none')$q$)='none','no batch';
 assert hc.run('authenticated','cc000000-0000-4000-8001-000000000001','select count(*)::text from public.integration_batches')::int=2,'owner reads batches';
 assert hc.run('authenticated','cc000000-0000-4000-8001-000000000003','select count(*)::text from public.integration_batches')='0','staff reads batches';
 assert (select jsonb_array_length(hc.svc($q$select public.hellocash_catalog_state_v1('cc000000-0000-4000-8000-000000000001')->'bulkJobs'$q$)::jsonb))=2,'open bulk jobs on the matching screen';
 raise notice 'PASS H-21 batch progress: items with status, outcome, message and action for owners/admins of the restaurant only';
end $$;

-- H-22 a link of origin 'link' holds differing values for a human (deviation, nothing queued); it settles a failed
-- bulk job of the product; all deviations are resolved at once by owners and admins only.
do $$ declare v text; begin
 update public.integration_jobs set status='failed', last_error='x' where kind='article.create' and subject_id='cc000000-0000-4000-8003-000000000002';
 assert hc.svc($q$select public.link_hellocash_article_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8003-000000000002','301','A1',
  '{"name":"Ayran 0,3","takeAwayGrossCents":250,"takeAwayTaxRate":19,"categoryId":null,"status":"active"}','2026-10-20T08:00:00Z','review','admin_ui')::text$q$)='ERR:22023','review needs the deviation';
 v := hc.svc($q$select public.link_hellocash_article_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8003-000000000002','301','A1',
  '{"name":"Ayran 0,3","takeAwayGrossCents":250,"takeAwayTaxRate":19,"categoryId":null,"status":"active"}','2026-10-20T08:00:00Z','review','admin_ui',
  '{"detectedAt":"2026-10-20T09:00:00Z","remoteUpdatedAt":"2026-10-20T08:00:00Z","remote":{"name":"Ayran 0,3","takeAwayGrossCents":250,"takeAwayTaxRate":19,"categoryId":null,"status":"active"},"fields":["name"]}')::text$q$);
 assert v::jsonb->>'syncStatus'='deviation',v;
 assert (select metadata->'deviation'->>'origin' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002')='link','origin';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000002')='','nothing queued for a review link';
 assert (select status||'/'||last_error_code from public.integration_jobs where kind='article.create' and subject_id='cc000000-0000-4000-8003-000000000002')='cancelled/superseded','failed create settled';
 assert (hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.hellocash_attention_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb->>'deviations')::int=1,'alarm';
 assert hc.member('cc000000-0000-4000-8001-000000000003',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','push','admin_ui')::text$q$) like 'ERR:42501%','staff resolves';
 assert hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','sideways','admin_ui')::text$q$)='ERR:22023','resolution';
 update public.product_external_mappings set metadata=jsonb_set(metadata,'{deviation,remote,status}','"inactive"') where product_id='cc000000-0000-4000-8003-000000000002';
 v := hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','pull','admin_ui')::text$q$);
 assert v::jsonb->>'resolved'='0' and v::jsonb->>'skipped'='1',v;
 v := hc.member('cc000000-0000-4000-8001-000000000002',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','push','admin_ui')::text$q$);
 assert v::jsonb->>'resolved'='0' and v::jsonb->>'skipped'='1',v;
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002')='deviation','bulk push resolved an inactive article';
 update public.product_external_mappings set metadata=jsonb_set(metadata,'{deviation,remote,status}','"active"') where product_id='cc000000-0000-4000-8003-000000000002';
 v := hc.member('cc000000-0000-4000-8001-000000000002',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','push','admin_ui')::text$q$);
 assert v::jsonb->>'resolved'='1',v;
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002')='pending','pending';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000002')='article.push:pending','push queued';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'product_id'='cc000000-0000-4000-8003-000000000002'),'audited';
 raise notice 'PASS H-22 review links hold differing values for a human and settle a failed bulk job; all deviations resolved at once by owners/admins (push and pull skip inactive articles)';
end $$;

-- H-23 bulk link: same-named categories are linked at once, article number/EAN matches get a link job; products or
-- articles already linked, bad ids and name matches are not queued.
do $$ declare v jsonb; begin
 update public.integration_jobs set status='cancelled' where tenant_id='cc000000-0000-4000-8000-000000000001' and status in ('pending','held','failed');
 delete from public.category_external_mappings where tenant_id='cc000000-0000-4000-8000-000000000001';
 v := hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','link',
  '[{"productId":"cc000000-0000-4000-8003-000000000001","externalId":"303","reason":"sku"},{"productId":"cc000000-0000-4000-8003-000000000002","externalId":"304","reason":"ean"},
    {"productId":"cc000000-0000-4000-8003-000000000004","externalId":"305","reason":"sku"},{"productId":"x","externalId":"306","reason":"sku"}]',
  '[{"categoryId":"cc000000-0000-4000-8002-000000000002","externalId":"40","externalName":"Getränke"},{"categoryId":"cc000000-0000-4000-8002-000000000001","externalId":"40","externalName":"Getränke"}]','api')::text$q$)::jsonb;
 assert (v->>'products')::int=1 and (v->>'linkedCategories')::int=1 and (v->>'ignored')::int=3,v::text;
 assert hc.svc($q$select public.start_hellocash_batch_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','link',
  '[{"productId":"cc000000-0000-4000-8003-000000000001","externalId":"301","reason":"ean"},{"productId":"cc000000-0000-4000-8003-000000000002","externalId":"309","reason":"name"}]')->>'ignored'$q$)='1',
  'an article linked to another product';
 assert (select string_agg(kind||':'||(payload->>'externalId')||':'||(payload->>'reason'),',') from public.integration_jobs where batch_id=(v->>'batchId')::uuid)='article.link:303:sku','jobs';
 assert (select external_id from public.category_external_mappings where category_id='cc000000-0000-4000-8002-000000000002')='40','category linked';
 assert not exists(select 1 from public.category_external_mappings where category_id='cc000000-0000-4000-8002-000000000001'),'one HelloCash category for two of ours';
 raise notice 'PASS H-23 bulk link: same-named categories linked at once, article number/EAN matches queued; linked products and articles, bad ids and name matches are not';
end $$;

-- H-24 reconcile: due once per 15 minutes per connected restaurant; records the snapshot, marks a deleted article
-- once, queues a push for an unsent change only while no push is open or stopped, and stores when it ran.
do $$ declare v jsonb; s jsonb; begin
 update public.integration_jobs set status='cancelled' where tenant_id='cc000000-0000-4000-8000-000000000001' and status in ('pending','held','failed');
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000001','303','none');
 update public.product_external_mappings set sync_status='synced' where product_id='cc000000-0000-4000-8003-000000000002';
 assert hc.svc('select public.hellocash_reconcile_due_v1(5,900)::text')='["cc000000-0000-4000-8000-000000000001"]','due';
 s := hc.svc($q$select public.hellocash_reconcile_state_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb;
 assert jsonb_array_length(s)=2 and (select bool_and(not (e->>'pushOpen')::boolean and not (e->>'pushStopped')::boolean) from jsonb_array_elements(s) e),s::text;
 assert hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000001','{}')::text$q$)='ERR:22023','items';
 v := hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000001',
  '[{"type":"article","id":"303","data":{"name":"Pommes"}},{"type":"article","id":"999","data":{"name":"Kaffee"}}]',
  '[{"productId":"cc000000-0000-4000-8003-000000000002","externalId":"301"}]','{cc000000-0000-4000-8003-000000000001}',
  '{"articles":2,"linked":2,"missing":1,"deviations":0,"drift":1,"checked":0}')::text$q$)::jsonb;
 assert v->>'missingMarked'='1' and v->>'queued'='1',v::text;
 assert (select sync_status||'/'||last_error from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000002')
  ='error/Den verknüpften Artikel gibt es in HelloCash nicht mehr.','missing marked';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000001')='article.push:pending','drift queued';
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000001')='pending','drift pending';
 assert (select count(*) from public.integration_remote_items where tenant_id='cc000000-0000-4000-8000-000000000001')=2,'snapshot';
 assert (select configuration->'reconcile'->>'articles' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash')='2','stored';
 assert (select configuration->'reconcile'->>'at' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash') is not null,'time';
 assert hc.svc('select public.hellocash_reconcile_due_v1(5,900)::text')='[]','not due again within 15 minutes';
 assert (select count(*) from public.integration_sync_events where kind='catalog.reconcile')=1,'history entry';
 assert (select count(*) from public.integration_sync_events where kind='article.missing')=1,'missing event';
 v := hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000001','[]',
  '[{"productId":"cc000000-0000-4000-8003-000000000002","externalId":"301"}]','{cc000000-0000-4000-8003-000000000001}','{}')::text$q$)::jsonb;
 assert v->>'missingMarked'='0' and v->>'queued'='0',v::text;
 assert (select count(*) from public.integration_sync_events where kind='catalog.reconcile')=1,'a quiet reconcile writes no history';
 update public.integration_jobs set status='failed' where subject_id='cc000000-0000-4000-8003-000000000001' and status='pending';
 update public.product_external_mappings set sync_status='synced' where product_id='cc000000-0000-4000-8003-000000000001';
 assert (hc.svc($q$select public.hellocash_reconcile_state_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb -> 1 ->> 'pushStopped')='true','stopped';
 v := hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000001','[]','[]','{cc000000-0000-4000-8003-000000000001}','{}')::text$q$)::jsonb;
 assert v->>'queued'='0','queued over a failed push';
 assert hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000002','[]','[]','{}','{}')->>'recorded'$q$)='false','not connected';
 update public.tenant_integrations set configuration=jsonb_set(configuration,'{reconcile,attemptAt}',to_jsonb(now()-interval '1 hour'))
 where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash';
 s := (select configuration->'reconcile' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash');
 assert hc.svc('select public.hellocash_reconcile_due_v1(5,900)::text')='["cc000000-0000-4000-8000-000000000001"]','due after 15 minutes';
 assert hc.svc($q$select public.record_hellocash_reconcile_attempt_v1('cc000000-0000-4000-8000-000000000001','Bad code!')::text$q$)='ERR:22023','error code';
 assert hc.svc($q$select public.record_hellocash_reconcile_attempt_v1('cc000000-0000-4000-8000-000000000001','hellocash_forbidden')::text$q$)='true','attempt';
 assert hc.svc('select public.hellocash_reconcile_due_v1(5,900)::text')='[]','a failed attempt waits its 15 minutes';
 v := (select configuration->'reconcile' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash');
 assert v->>'error'='hellocash_forbidden' and v->>'at'=s->>'at' and (v->>'attemptAt')::timestamptz>(s->>'attemptAt')::timestamptz,'attempt stored, last success kept: '||v::text;
 assert hc.svc($q$select public.record_hellocash_reconcile_attempt_v1('cc000000-0000-4000-8000-000000000002','hellocash_forbidden')::text$q$)='false','not connected';
 perform hc.svc($q$select public.record_hellocash_reconcile_v1('cc000000-0000-4000-8000-000000000001','[]','[]','{}','{}')::text$q$);
 assert not (select configuration->'reconcile' ? 'error' from public.tenant_integrations where tenant_id='cc000000-0000-4000-8000-000000000001' and provider='hellocash'),'success clears the error';
 raise notice 'PASS H-24 reconcile: due every 15 minutes, also after a failed attempt; snapshot, deleted article marked once, unsent change queued unless a push is open or stopped, time and counts stored';
end $$;

-- H-25 the sync status for owners and admins: each linked product once (deviation, failed, pending, in sync), the
-- unlinked ones, the jobs and the last reconcile.
do $$ declare v jsonb; begin
 v := hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.hellocash_sync_status_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb;
 assert v->>'linked'='2' and v->>'failed'='2' and v->>'inSync'='0' and v->>'unlinkedProducts'='0' and v->>'unlinkedCategories'='1' and v->>'products'='2',v::text;
 assert v->'reconcile'->>'at' is not null,'last reconcile';
 update public.integration_jobs set status='cancelled' where subject_id='cc000000-0000-4000-8003-000000000001';
 v := hc.member('cc000000-0000-4000-8001-000000000002',$q$select public.hellocash_sync_status_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb;
 assert v->>'inSync'='1' and v->>'failed'='1',v::text;
 assert hc.member('cc000000-0000-4000-8001-000000000003',$q$select public.hellocash_sync_status_v1('cc000000-0000-4000-8000-000000000001')::text$q$)='ERR:42501','staff';
 assert hc.member('cc000000-0000-4000-8001-000000000004',$q$select public.hellocash_sync_status_v1('cc000000-0000-4000-8000-000000000001')::text$q$)='ERR:42501','foreign owner';
 raise notice 'PASS H-25 sync status: each linked product counted once, unlinked products and categories, last reconcile; owners/admins of the restaurant only';
end $$;

-- H-26 bulk jobs that no longer apply stop raising the alarm: a category linked by hand or by the runner closes its
-- failed 'category.create'; deleting a product or a category closes its open and failed bulk jobs.
do $$ declare v_failed int; begin
 update public.integration_jobs set status='cancelled' where tenant_id='cc000000-0000-4000-8000-000000000001' and status in ('pending','held','failed');
 insert into public.integration_jobs(tenant_id,provider,kind,subject_type,subject_id,status) values
  ('cc000000-0000-4000-8000-000000000001','hellocash','category.create','category','cc000000-0000-4000-8002-000000000001','failed'),
  ('cc000000-0000-4000-8000-000000000001','hellocash','category.create','category','cc000000-0000-4000-8002-000000000002','failed');
 assert (hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.hellocash_attention_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb->>'failedJobs')='2','alarm';
 perform hc.svc($q$select public.link_hellocash_category_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8002-000000000001','41','Köfte','admin_ui')$q$);
 assert not exists(select 1 from public.integration_jobs where kind='category.create' and subject_id='cc000000-0000-4000-8002-000000000001' and status='failed'),'human link closes it';
 delete from public.category_external_mappings where category_id='cc000000-0000-4000-8002-000000000002';
 perform hc.svc($q$select public.record_hellocash_category_v1('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8002-000000000002','42','Getränke')$q$);
 assert not exists(select 1 from public.integration_jobs where kind='category.create' and subject_id='cc000000-0000-4000-8002-000000000002' and status='failed'),'runner link closes it';
 insert into public.categories(id,tenant_id,name,slug) values ('cc000000-0000-4000-8002-000000000009','cc000000-0000-4000-8000-000000000001','Weg','weg');
 insert into public.products(id,tenant_id,name,slug,price_cents) values ('cc000000-0000-4000-8003-000000000009','cc000000-0000-4000-8000-000000000001','Weg','weg',100);
 insert into public.integration_jobs(tenant_id,provider,kind,subject_type,subject_id,status) values
  ('cc000000-0000-4000-8000-000000000001','hellocash','category.create','category','cc000000-0000-4000-8002-000000000009','failed'),
  ('cc000000-0000-4000-8000-000000000001','hellocash','article.create','product','cc000000-0000-4000-8003-000000000009','failed');
 perform hc.member('cc000000-0000-4000-8001-000000000001','delete from public.products where id=''cc000000-0000-4000-8003-000000000009'' returning ''ok''');
 perform hc.member('cc000000-0000-4000-8001-000000000001','delete from public.categories where id=''cc000000-0000-4000-8002-000000000009'' returning ''ok''');
 assert (select string_agg(kind||':'||status||':'||last_error_code,',' order by kind) from public.integration_jobs where subject_id in ('cc000000-0000-4000-8002-000000000009','cc000000-0000-4000-8003-000000000009'))
  ='article.create:cancelled:subject_deleted,category.create:cancelled:subject_deleted','deleted subjects';
 v_failed := (hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.hellocash_attention_v1('cc000000-0000-4000-8000-000000000001')::text$q$)::jsonb->>'failedJobs')::int;
 assert v_failed=0,'alarm left: '||v_failed;
 raise notice 'PASS H-26 a category link closes its failed bulk job; deleting a product or category closes its bulk jobs; the alarm clears';
end $$;

-- H-27 reactivation guard (202611030101): an article inactive in HelloCash goes active again only on an owner's or
-- admin's explicit decision, recorded as metadata.reactivate on the link and used up by the next recorded push or
-- deviation. Linking "unseren Stand übertragen" to an inactive article and "Unseren Stand übertragen" on an inactive
-- deviation set it (audited); an active article, a pull or a plain link never do.
do $$ declare
 rec text := 'select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000010'',''7301'',%L,%L,null,%L)::text';
 resolve text := 'select public.resolve_hellocash_deviation_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000010'',%L,''admin_ui'')->>''syncStatus''';
 inactive jsonb := '{"name":"Toast","takeAwayGrossCents":500,"takeAwayTaxRate":7,"categoryId":null,"status":"inactive"}';
 active jsonb := '{"name":"Toast","takeAwayGrossCents":500,"takeAwayTaxRate":7,"categoryId":null,"status":"active"}';
 dev jsonb; v text;
begin
 insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,tax_rate) values
  ('cc000000-0000-4000-8003-000000000010','cc000000-0000-4000-8000-000000000001','Toast','toast',500,500,7);
 -- A plain link and a link with our state to an active article: no approval.
 v := hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000010','7301','none',inactive);
 assert v not like 'ERR%','link: '||v;
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'plain link approved';
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000010','7301','push',active);
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'active push link approved';
 -- Linked with our state to an inactive article: approved; the recorded push uses it up.
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000010','7301','push',inactive);
 assert (select metadata->>'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010')='true','push link to inactive';
 assert hc.svc(format(rec,'synced',active,null))='true','record synced';
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'approval not used up';
 -- Deactivated in HelloCash: the runner's deviation (origin inactive); "Unseren Stand übertragen" approves, audited.
 dev := jsonb_build_object('detectedAt','2026-11-02T20:00:00Z','remoteUpdatedAt','2026-11-02T19:31:00Z','fields','["status"]'::jsonb,'remote',inactive,'origin','inactive');
 assert hc.svc(format(rec,'deviation',null,dev))='true','record deviation';
 assert hc.member('cc000000-0000-4000-8001-000000000002',format(resolve,'push'))='pending','resolve push';
 assert (select metadata->>'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010')='true','explicit decision approves';
 assert exists(select 1 from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'product_id'='cc000000-0000-4000-8003-000000000010'
  and next->>'resolution'='push' and next->>'reactivate'='true' and actor_user_id='cc000000-0000-4000-8001-000000000002' and actor_role='admin'),'decision audited';
 -- HelloCash changes it again before the push: the new deviation drops the approval; a human decides again.
 assert hc.svc(format(rec,'deviation',null,jsonb_set(dev,'{remoteUpdatedAt}','"2026-11-02T21:00:00Z"')))='true','second deviation';
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'stale approval kept';
 -- A deviation on an active article resolved with push: no approval needed, none recorded.
 assert hc.member('cc000000-0000-4000-8001-000000000002',format(resolve,'push'))='pending','push inactive again';
 assert hc.svc(format(rec,'synced',active,null))='true','synced';
 assert hc.svc(format(rec,'deviation',null,jsonb_set(jsonb_set(dev,'{remote}',active),'{fields}','["name"]')))='true','active deviation';
 assert hc.member('cc000000-0000-4000-8001-000000000001',format(resolve,'push'))='pending','resolve active';
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'approval for an active article';
 assert not exists(select 1 from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'product_id'='cc000000-0000-4000-8003-000000000010'
  and next->>'resolution'='push' and next ? 'reactivate' and actor_user_id='cc000000-0000-4000-8001-000000000001'),'audited a reactivation for an active article';
 raise notice 'PASS H-27 an inactive HelloCash article is approved for reactivation only by an explicit push decision (link or deviation), audited, used up by the next push or deviation';
end $$;

-- H-28 "Alle: unseren Stand übertragen" over mixed deviations: the active article is pushed, the article inactive in
-- HelloCash stays an open deviation without approval or push job and is counted as skipped (reactivating it stays a
-- decision per product).
do $$ declare
 rec text := 'select public.record_hellocash_article_sync_v1(''cc000000-0000-4000-8000-000000000001'',''cc000000-0000-4000-8003-000000000010'',''7301'',%L,%L,null,%L)::text';
 inactive jsonb := '{"name":"Toast","takeAwayGrossCents":500,"takeAwayTaxRate":7,"categoryId":null,"status":"inactive"}';
 active jsonb := '{"name":"Toast","takeAwayGrossCents":500,"takeAwayTaxRate":7,"categoryId":null,"status":"active"}';
 v jsonb; audits bigint;
begin
 insert into public.products(id,tenant_id,name,slug,price_cents,selling_price_gross_cents,tax_rate) values
  ('cc000000-0000-4000-8003-000000000011','cc000000-0000-4000-8000-000000000001','Simit','simit',300,300,7);
 assert hc.svc(format(rec,'synced',active,null))='true','synced';
 update public.integration_jobs set status='cancelled' where subject_id='cc000000-0000-4000-8003-000000000010' and status in ('pending','held');
 assert hc.svc(format(rec,'deviation',null,jsonb_build_object('detectedAt','2026-11-02T22:00:00Z','remoteUpdatedAt','2026-11-02T21:30:00Z',
  'fields','["status"]'::jsonb,'remote',inactive,'origin','inactive')))='true','inactive deviation';
 assert hc.svc($q$select public.link_hellocash_article_v1('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8003-000000000011','7302','S1',
  '{"name":"Simit (Kasse)","takeAwayGrossCents":300,"takeAwayTaxRate":7,"categoryId":null,"status":"active"}','2026-11-02T21:00:00Z','review','admin_ui',
  '{"detectedAt":"2026-11-02T22:00:00Z","remoteUpdatedAt":"2026-11-02T21:00:00Z","remote":{"name":"Simit (Kasse)","takeAwayGrossCents":300,"takeAwayTaxRate":7,"categoryId":null,"status":"active"},"fields":["name"]}')->>'syncStatus'$q$)='deviation','active deviation';
 assert (select count(*) from public.product_external_mappings where tenant_id='cc000000-0000-4000-8000-000000000001' and sync_status='deviation')=2,'two deviations';
 audits := (select count(*) from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'product_id'='cc000000-0000-4000-8003-000000000010');
 v := hc.member('cc000000-0000-4000-8001-000000000001',$q$select public.resolve_hellocash_deviations_v1('cc000000-0000-4000-8000-000000000001','push','admin_ui')::text$q$)::jsonb;
 assert v->>'resolved'='1' and v->>'skipped'='1',v::text;
 assert (select sync_status from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000011')='pending','active one resolved';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000011')='article.push:pending','active one pushed';
 assert (select sync_status||'/'||(metadata->'deviation'->'remote'->>'status') from public.product_external_mappings
  where product_id='cc000000-0000-4000-8003-000000000010')='deviation/inactive','inactive one resolved';
 assert not (select metadata ? 'reactivate' from public.product_external_mappings where product_id='cc000000-0000-4000-8003-000000000010'),'bulk approved a reactivation';
 assert hc.open_jobs('cc000000-0000-4000-8003-000000000010')='','push queued for the inactive one';
 assert (select count(*) from public.tenant_admin_audit_events where action='integration.deviation_resolved' and next->>'product_id'='cc000000-0000-4000-8003-000000000010')=audits,
  'bulk resolved the inactive one';
 raise notice 'PASS H-28 bulk push skips deviations of articles inactive in HelloCash (no resolve, no approval, counted as skipped) and pushes the others';
end $$;

-- H-19 deleting a whole restaurant with linked products works (nothing is queued for it).
do $$ begin
 perform hc.link('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8003-000000000001','201','push');
 delete from public.tenants where id='cc000000-0000-4000-8000-000000000001';
 assert not exists(select 1 from public.integration_jobs where tenant_id='cc000000-0000-4000-8000-000000000001'),'jobs left';
 raise notice 'PASS H-19 a restaurant with linked products can be deleted';
end $$;
