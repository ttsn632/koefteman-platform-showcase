-- DEV-017 sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- M-01 grants: Worker/operator RPCs are service-role only, tenant RPCs need a signed-in user, helpers and
-- tables are closed to every client role.
do $$ declare f text; t text; begin
 foreach f in array array['public.ops_platform_health_v1()','public.ops_status_v1()','public.get_platform_alert_settings_v1()',
  'public.set_platform_alert_settings_v1(jsonb,text,text)','public.request_ops_test_alert_v1(text,text)',
  'public.begin_ops_alert_run_v1(integer)','public.finish_ops_alert_run_v1(uuid,jsonb,jsonb,boolean,jsonb)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
 end loop;
 foreach f in array array['public.ops_health_v1(uuid)','public.get_tenant_alert_settings_v1(uuid)','public.set_tenant_alert_settings_v1(uuid,jsonb,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 foreach f in array array['public.ops_health_snapshot(uuid)','public.ops_alert_thresholds()','public.ops_alert_default_thresholds()',
  'public.ops_job_heartbeats()','public.platform_alert_settings_snapshot()'] loop
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
 end loop;
 foreach t in array array['public.platform_alert_settings','public.platform_audit_events','public.tenant_alert_settings',
  'public.ops_alert_runs','public.ops_alert_state'] loop
  assert (select relrowsecurity from pg_class where oid=t::regclass),'no RLS on '||t;
  assert not has_table_privilege('authenticated',t,'select') and not has_table_privilege('anon',t,'select'),'readable: '||t;
  assert not has_table_privilege('authenticated',t,'insert') and not has_table_privilege('authenticated',t,'update'),'writable: '||t;
 end loop;
 raise notice 'PASS M-01 grants: service-role RPCs, member RPCs, closed helpers and tables';
end $$;

-- M-02 the tenant snapshot counts exactly the rows that need a human, and none of the boundary rows.
do $$ declare h jsonb := public.ops_health_snapshot('d0170000-0000-4000-8000-00000000000a'); begin
 assert (h->>'checkoutStuck')::int=4,'checkoutStuck '||h;
 assert (h->>'checkoutNeedsReview')::int=1,'checkoutNeedsReview '||h;
 assert (h->>'paymentAlertsOpen')::int=2,'paymentAlertsOpen '||h;
 assert (h->>'outboxFailed')::int=1,'outboxFailed '||h;
 assert (h->>'outboxStuck')::int=1,'outboxStuck '||h;
 assert (h->>'ordersUnacknowledged')::int=2,'ordersUnacknowledged '||h;
 assert (h->>'reconciliationOverdue')::int=2,'reconciliationOverdue '||h;
 assert h->'outboxErrors'='{"resend_422":1,"resend_503":1}'::jsonb,'outboxErrors '||(h->'outboxErrors');
 assert h->>'lastReconciledAt' is not null,'lastReconciledAt';
 h := public.ops_health_snapshot('d0170000-0000-4000-8000-00000000000b');
 assert h-'outboxErrors'-'lastReconciledAt'='{"checkoutStuck":0,"checkoutNeedsReview":0,"paymentAlertsOpen":0,"outboxFailed":0,"outboxStuck":0,"ordersUnacknowledged":0,"reconciliationOverdue":0}'::jsonb,'tenant B '||h;
 raise notice 'PASS M-02 snapshot counts stuck/review/alerts/e-mails/orders/reconciliation and skips every boundary row';
end $$;

-- M-03 thresholds move the windows: with a 50-minute stuck window only the 1- and 2-hour attempts count.
do $$ declare h jsonb; begin
 perform public.set_platform_alert_settings_v1('{"thresholds":{"checkoutStuckMinutes":50,"ordersUnacknowledgedMinutes":40}}','sql','m17');
 h := public.ops_health_snapshot('d0170000-0000-4000-8000-00000000000a');
 assert (h->>'checkoutStuck')::int=3 and (h->>'ordersUnacknowledged')::int=0,'moved windows '||h;
 perform public.set_platform_alert_settings_v1('{"thresholds":{"checkoutStuckMinutes":null,"ordersUnacknowledgedMinutes":null}}','sql','m17');
 assert public.ops_alert_thresholds()=public.ops_alert_default_thresholds(),'null resets to the default';
 raise notice 'PASS M-03 thresholds are platform settings; null returns a threshold to its default';
end $$;

-- M-04 who may read a tenant's health: its owners and admins only.
do $$ declare r text; q text := 'select (public.ops_health_v1(''d0170000-0000-4000-8000-00000000000a'')->>''checkoutStuck'')'; begin
 assert m17.try('owner_a',q)='4','owner '||m17.try('owner_a',q);
 assert m17.try('admin_a',q)='4','admin';
 foreach r in array array['staff_a','kitchen_a','owner_b','stranger'] loop
  assert m17.try(r,q)='ERR:42501',r||' '||m17.try(r,q);
 end loop;
 assert m17.try('anon',q)='ERR:42501','anon '||m17.try('anon',q);
 assert m17.try('owner_a','select public.ops_health_v1(null)::text')='ERR:42501','null tenant';
 -- The suspended tenant stays readable for its owner.
 assert m17.try('owner_c','select (public.ops_health_v1(''d0170000-0000-4000-8000-00000000000c'')->>''outboxFailed'')')='1','suspended read';
 assert m17.try('owner_a','select public.ops_platform_health_v1()::text')='ERR:42501','member reads platform health';
 assert m17.try('owner_a','select public.ops_status_v1()::text')='ERR:42501','member reads status';
 raise notice 'PASS M-04 tenant health: owner/admin of the tenant only; platform views closed to members';
end $$;

-- M-05 platform view: every tenant with something to report (suspended included), nothing else.
do $$ declare p jsonb; begin
 p := m17.try('service','select public.ops_platform_health_v1()::text')::jsonb;
 assert (select array_agg(t->>'name' order by t->>'name') from jsonb_array_elements(p->'tenants') t)=array['M17 Alpha','M17 Gamma'],'tenants '||(p->'tenants');
 assert (p->'tenants'->1->>'isActive')::boolean=false,'suspended flag';
 assert p->'jobs' ? 'notificationSweeperLastRunAt' and p->'thresholds' ? 'repeatMinutes','jobs/thresholds';
 assert position('example.invalid' in p::text)=0,'customer data in platform health';
 raise notice 'PASS M-05 platform health lists tenants with open points (suspended included) and no customer data';
end $$;

-- M-06 platform alert settings: validated, audited, recipients only from configuration.
do $$ declare s jsonb; c text; begin
 s := m17.try('service','select public.ops_status_v1()::text')::jsonb;
 assert (s->>'alertRecipientsConfigured')::boolean=false,'no recipients before the seed';
 foreach c in array array[
  '{"recipients":["not-an-address"]}','{"recipients":"a@b.de"}','{"sender":"Alarm <a@b>"}','{"colour":"red"}',
  '{"thresholds":{"unknownKey":1}}','{"thresholds":{"repeatMinutes":0}}','{"thresholds":{"checkoutStuckCount":-1}}',
  '{"thresholds":{"checkoutStuckCount":1.5}}','{"thresholds":{"repeatMinutes":"60"}}','{"timezone":"Mars/Base"}'] loop
  assert m17.try('service',format('select public.set_platform_alert_settings_v1(%L,''api'',''m17'')::text',c))='ERR:22023','accepted '||c;
 end loop;
 assert m17.try('service','select public.set_platform_alert_settings_v1(''{}'',''web'')::text')='ERR:22023','bad source';
 s := public.set_platform_alert_settings_v1('{"recipients":["Ops@Example.test","ops@example.test","second@example.test"],
  "sender":"Plattform-Alarm <alarm@example.test>","thresholds":{"checkoutNeedsReviewCount":0}}','ai','m17-agent');
 assert s->'recipients'='["ops@example.test","second@example.test"]'::jsonb,'recipients normalized '||(s->'recipients');
 assert (s->'thresholds'->>'checkoutNeedsReviewCount')::int=0 and (s->'thresholds'->>'repeatMinutes')::int=60,'merged thresholds';
 assert exists(select 1 from public.platform_audit_events where source='ai' and actor='m17-agent' and action='platform_alert_settings.updated'
  and next->'recipients'='["ops@example.test","second@example.test"]'::jsonb and previous->'recipients'='[]'::jsonb),'audit row';
 s := m17.try('service','select public.ops_status_v1()::text')::jsonb;
 assert (s->>'alertRecipientsConfigured')::boolean,'configured after set';
 perform public.set_platform_alert_settings_v1('{"recipients":[],"thresholds":{"checkoutNeedsReviewCount":null}}','sql','m17');
 raise notice 'PASS M-06 platform alert settings are validated, normalized and audited';
end $$;

-- M-07 tenant alert e-mail: owner/admin of an active tenant, through the audited RPC, any channel.
do $$ declare q text := 'select public.set_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000a'',%L,%L)::text'; v text; r text; begin
 assert m17.try('owner_a','select public.get_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000a'')::text')::jsonb
  ='{"alertEmail":null,"alertDeliveryFailedAt":null,"canEdit":true}'::jsonb,'empty by default';
 v := m17.step('owner_a',format(q,'{"alertEmail":" Kueche@Example.test "}','admin_ui'));
 assert v::jsonb->>'alertEmail'='kueche@example.test','owner set '||v;
 assert exists(select 1 from public.tenant_admin_audit_events where tenant_id='d0170000-0000-4000-8000-00000000000a'
  and actor_user_id='d0170000-0000-4000-8000-0000000000a1' and actor_role='owner' and source='admin_ui' and action='alert_settings.updated'
  and target='ops_alerts' and previous='{"alert_email":null}'::jsonb and next='{"alert_email":"kueche@example.test"}'::jsonb),'audit';
 v := m17.step('admin_a',format(q,'{"alertEmail":"kueche@example.test"}','ai'));
 assert (select count(*) from public.tenant_admin_audit_events where action='alert_settings.updated')=1,'unchanged value is not audited again';
 foreach r in array array['staff_a','kitchen_a','owner_b','stranger','anon'] loop
  assert m17.try(r,format(q,'{"alertEmail":"evil@example.test"}','api')) in ('ERR:42501'),r||' '||m17.try(r,format(q,'{"alertEmail":"evil@example.test"}','api'));
 end loop;
 assert m17.try('owner_a',format(q,'{"alertEmail":"no-address"}','api'))='ERR:22023','invalid address';
 assert m17.try('owner_a',format(q,'{"sender":"x@example.test"}','api'))='ERR:22023','unknown key';
 assert m17.try('owner_a',format(q,'{"alertEmail":"a@example.test"}','browser'))='ERR:22023','unknown source';
 assert m17.try('owner_c','select public.set_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000c'',''{"alertEmail":"c@example.test"}'',''api'')::text')='ERR:42501','suspended write';
 assert m17.try('owner_c','select public.get_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000c'')::text')::jsonb
  ='{"alertEmail":null,"alertDeliveryFailedAt":null,"canEdit":false}'::jsonb,'suspended read';
 assert m17.try('staff_a','select public.get_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000a'')::text')='ERR:42501','staff read';
 assert (select alert_email from public.tenant_alert_settings where tenant_id='d0170000-0000-4000-8000-00000000000a')='kueche@example.test','value kept';
 raise notice 'PASS M-07 tenant alert e-mail: owner/admin of an active tenant, validated and audited per channel';
end $$;

-- M-08 alert run: one lease at a time, the payload holds what the Worker needs, finish stores the state.
do $$ declare r jsonb; v text; run uuid; t jsonb; begin
 perform public.set_platform_alert_settings_v1('{"recipients":["ops@example.test"],"sender":"Alarm <alarm@example.test>"}','sql','m17');
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 run := (r->>'runId')::uuid;
 assert run is not null and (r->>'testRequested')::boolean=false,'begin '||r;
 assert r->'settings'->'recipients'='["ops@example.test"]'::jsonb and r->'settings'->>'sender'='Alarm <alarm@example.test>','settings';
 assert (select array_agg(x->>'name' order by x->>'name') from jsonb_array_elements(r->'tenants') x)=array['M17 Alpha','M17 Gamma'],'tenants';
 select x into t from jsonb_array_elements(r->'tenants') x where x->>'name'='M17 Alpha';
 assert t->>'alertEmail'='kueche@example.test' and (t->'health'->>'checkoutStuck')::int=4 and not (t->'health' ? 'outboxErrors'),'tenant entry '||t;
 assert position('example.invalid' in r::text)=0,'customer data in run payload';
 assert m17.step('service','select public.begin_ops_alert_run_v1(240)::text') is null,'second run while the lease is held';
 assert m17.step('service',format('select public.finish_ops_alert_run_v1(%L,''[]'',''{}'')::text',gen_random_uuid()))='false','foreign run id';
 v := m17.step('service',format('select public.finish_ops_alert_run_v1(%L,%L,%L)::text',run,
  '[{"key":"p:d0170000-0000-4000-8000-00000000000a:checkoutstuck","lastValue":4,"firstSeenAt":"2026-10-15T10:00:00Z","lastSentAt":"2026-10-15T10:00:00Z","sentCount":1}]',
  '{"active":3,"mailsSent":1,"mailFailed":0,"note":"x","negative":-1}'));
 assert v='true','finish '||v;
 assert (select count(*) from public.ops_alert_state)=1 and (select sent_count from public.ops_alert_state)=1,'state stored';
 assert (select lease_until is null and last_finished_at is not null and last_summary='{"active":3,"mailsSent":1,"mailFailed":0}'::jsonb
  from public.ops_alert_runs),'lease released, summary keeps non-negative counts only: '||(select last_summary from public.ops_alert_runs);
 assert m17.step('service',format('select public.finish_ops_alert_run_v1(%L,''[]'',''{}'')::text',run))='false','finish twice';
 -- Next run sees the state; a requested test alert is handed over until it was sent.
 perform public.request_ops_test_alert_v1('sql','m17');
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 assert jsonb_array_length(r->'state')=1 and (r->>'testRequested')::boolean,'state and test flag '||r;
 v := m17.step('service',format('select public.finish_ops_alert_run_v1(%L,''[]'',''{"mailFailed":1}'',true)::text',r->>'runId'));
 assert v='true' and (select test_requested_at is null from public.ops_alert_runs) and not exists(select 1 from public.ops_alert_state),'cleared';
 assert (m17.try('service','select public.ops_status_v1()::text')::jsonb->>'opsAlertsMailFailed')::int=1,'status reports the failed mail';
 -- A lease left by a crashed run expires.
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 update public.ops_alert_runs set lease_until=now()-interval '1 second';
 assert m17.step('service','select public.begin_ops_alert_run_v1(240)::text') is not null,'expired lease is taken over';
 assert m17.step('service',format('select public.finish_ops_alert_run_v1(%L,''[]'',''{}'')::text',r->>'runId'))='false','stale run cannot finish';
 update public.ops_alert_runs set lease_until=null;
 raise notice 'PASS M-08 alert runs: single lease, complete payload without customer data, state and summary stored, test alert handed over';
end $$;

-- M-09 the operator seed file configures the platform recipient through the audited RPC.
\ir ../../seed/platform_alert_settings.sql
do $$ begin
 assert (select cardinality(recipients)=1 and sender is not null and updated_by='operator-seed' from public.platform_alert_settings),'seeded';
 assert exists(select 1 from public.platform_audit_events where actor='operator-seed'),'seed audited';
 raise notice 'PASS M-09 the operator seed sets one platform recipient and a sender, audited';
end $$;

-- M-10 a failed mail to a tenant's alert address: stored for that tenant only, handed to the next run for backoff,
-- shown to its owners and admins, never counted as platform health; delivery or a new address clears it.
do $$ declare r jsonb; t jsonb; a text := 'd0170000-0000-4000-8000-00000000000a'; ok text;
 q text := 'select public.get_tenant_alert_settings_v1(''d0170000-0000-4000-8000-00000000000a'')::text';
 fin text := 'select public.finish_ops_alert_run_v1(%L,''[]'',''{"mailFailed":0,"tenantMailFailed":1}'',false,%L)::text'; begin
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 select x into t from jsonb_array_elements(r->'tenants') x where x->>'tenantId'=a;
 assert (t->>'alertFailedCount')::int=0 and t->'alertFailedAt'='null'::jsonb,'fresh '||t;
 ok := m17.step('service',format(fin,r->>'runId',jsonb_build_array(
  jsonb_build_object('tenantId',a,'alertEmail','kueche@example.test','delivered',false),
  jsonb_build_object('tenantId','d0170000-0000-4000-8000-00000000000b','alertEmail','kueche@example.test','delivered',false))));
 assert ok='true','finish '||ok;
 assert (m17.try('service','select public.ops_status_v1()::text')::jsonb->>'opsAlertsMailFailed')::int=0,'tenant failure degrades health';
 assert (select delivery_failed_count=1 and delivery_failed_at is not null from public.tenant_alert_settings where tenant_id=a::uuid),'failure stored';
 assert not exists(select 1 from public.tenant_alert_settings where tenant_id='d0170000-0000-4000-8000-00000000000b'),'other tenant touched';
 assert m17.try('owner_a',q)::jsonb->>'alertDeliveryFailedAt' is not null,'owner sees the failure';
 assert m17.try('admin_a',q)::jsonb->>'alertDeliveryFailedAt' is not null,'admin sees the failure';
 assert m17.try('staff_a',q)='ERR:42501' and m17.try('owner_b',q)='ERR:42501','others read the status';
 -- The next run gets the failure count; a report for an address that changed meanwhile is ignored.
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 select x into t from jsonb_array_elements(r->'tenants') x where x->>'tenantId'=a;
 assert (t->>'alertFailedCount')::int=1 and t->>'alertFailedAt' is not null,'handed over '||t;
 perform m17.step('service',format(fin,r->>'runId',jsonb_build_array(jsonb_build_object('tenantId',a,'alertEmail','alt@example.test','delivered',true))));
 assert (select delivery_failed_count from public.tenant_alert_settings where tenant_id=a::uuid)=1,'stale address applied';
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 perform m17.step('service',format(fin,r->>'runId',jsonb_build_array(jsonb_build_object('tenantId',a,'alertEmail','kueche@example.test','delivered',false))));
 assert (select delivery_failed_count from public.tenant_alert_settings where tenant_id=a::uuid)=2,'second failure';
 r := m17.step('service','select public.begin_ops_alert_run_v1(240)::text')::jsonb;
 perform m17.step('service',format(fin,r->>'runId',jsonb_build_array(jsonb_build_object('tenantId',a,'alertEmail','kueche@example.test','delivered',true))));
 assert (select delivery_failed_count=0 and delivery_failed_at is null from public.tenant_alert_settings where tenant_id=a::uuid),'delivery clears';
 assert m17.try('owner_a',q)::jsonb->'alertDeliveryFailedAt'='null'::jsonb,'cleared for the owner';
 -- A new address starts clean.
 update public.tenant_alert_settings set delivery_failed_count=3, delivery_failed_at=now() where tenant_id=a::uuid;
 perform m17.step('owner_a',format('select public.set_tenant_alert_settings_v1(%L,''{"alertEmail":"neu@example.test"}'',''admin_ui'')::text',a));
 assert (select alert_email='neu@example.test' and delivery_failed_count=0 and delivery_failed_at is null from public.tenant_alert_settings where tenant_id=a::uuid),'new address resets';
 raise notice 'PASS M-10 tenant alert delivery failures are tenant-scoped, backed off, shown in admin and kept out of platform health';
end $$;
