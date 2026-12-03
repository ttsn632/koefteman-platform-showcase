-- Platform tenant readiness (superadmin ship D): SQL checks. Each block raises on failure and prints PASS on success.
-- Blocks keep their effects and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- D-00 grants: the RPC is for signed-in users (it checks the gate itself), never for anon.
do $$ begin
  assert not has_function_privilege('anon','public.platform_tenant_readiness_v1(uuid)','execute'),'anon may execute the readiness';
  assert has_function_privilege('authenticated','public.platform_tenant_readiness_v1(uuid)','execute'),'authenticated may not execute the readiness';
  assert (select prosecdef from pg_proc where oid = 'public.platform_tenant_readiness_v1(uuid)'::regprocedure), 'not security definer';
  assert (select provolatile from pg_proc where oid = 'public.platform_tenant_readiness_v1(uuid)'::regprocedure) = 'v', 'must be volatile (it audits)';
  raise notice 'PASS D-00 grants: readiness for signed-in users only, security definer';
end $$;

-- D-01 the gate: anon, a plain user and a business owner (any level), and the platform admin at aal1, without an aal
-- claim or with an unknown one are refused with 42501; none of them leaves an audit row.
do $$ declare a text; begin
  assert rd.step('anon',null,$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'anon read readiness';
  foreach a in array array['aal1','aal2'] loop
    assert rd.step('plain',a,$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'plain user read readiness at '||a;
    assert rd.step('owner_r',a,$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'owner read readiness of own business at '||a;
  end loop;
  assert rd.step('super','aal1',$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'admin at aal1 read readiness';
  assert rd.step('super',null,$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'admin without aal read readiness';
  assert rd.step('super','aal3',$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-00000000000a')::text$q$) = 'ERR:42501', 'unknown aal accepted';
  assert not exists (select 1 from public.platform_audit_events where action = 'platform.tenant_readiness_read'), 'refused call left an audit row';
  raise notice 'PASS D-01 gate: only a platform admin at aal2; refusals (42501) leave no audit row';
end $$;

-- D-02 an unknown business: P0002, no audit row.
do $$ begin
  assert rd.step('super','aal2',$q$select public.platform_tenant_readiness_v1('f6000000-0000-4000-8000-0000000000ff')::text$q$) = 'ERR:P0002', 'unknown business';
  assert not exists (select 1 from public.platform_audit_events where action = 'platform.tenant_readiness_read'), 'unknown business audited';
  raise notice 'PASS D-02 unknown business refused with P0002, not audited';
end $$;

-- D-03 the platform admin (member of no business) reads a ready business: every required item done; the audit row
-- names the business and the counts; the platform admin did not become a member.
do $$ declare r jsonb; begin
  r := rd.ready('f6000000-0000-4000-8000-00000000000a');
  assert r->>'tenantId' = 'f6000000-0000-4000-8000-00000000000a' and r->>'name' = 'RD Ready' and (r->>'isActive')::boolean, 'header '||r;
  assert (select array_agg(i->>'id' order by o) from jsonb_array_elements(r->'items') with ordinality x(i,o))
    = array['owner','logo','icon','domain','legal','hours','payment','pos','email','usta'], 'item order '||r;
  assert (r->>'done')::int = 9 and (r->>'total')::int = 9, 'counts '||r;
  assert exists (select 1 from public.platform_audit_events where action = 'platform.tenant_readiness_read' and source = 'admin_ui'
    and actor = 'f6000000-0000-4000-8000-000000000601'
    and next = '{"tenantId":"f6000000-0000-4000-8000-00000000000a","done":9,"total":9}'::jsonb), 'read not audited';
  assert not exists (select 1 from public.tenant_users where user_id = 'f6000000-0000-4000-8000-000000000601'), 'admin became a member';
  raise notice 'PASS D-03 ready business: 9 of 9, audited with source admin_ui, no membership';
end $$;

-- D-04 each item of the ready business.
do $$ declare r jsonb := rd.ready('f6000000-0000-4000-8000-00000000000a'); begin
  assert rd.item(r,'owner') = '{"id":"owner","done":true,"state":"accepted","required":true}', 'owner '||rd.item(r,'owner');
  assert rd.item(r,'logo') = '{"id":"logo","done":true,"state":"set","required":true}', 'logo '||rd.item(r,'logo');
  assert rd.item(r,'icon') = '{"id":"icon","done":true,"state":"set","required":true}', 'icon '||rd.item(r,'icon');
  assert rd.item(r,'domain') = '{"id":"domain","done":true,"state":"set","domain":"bestellen.rd-ready.example","required":true}', 'domain '||rd.item(r,'domain');
  assert rd.item(r,'legal') = '{"id":"legal","done":true,"state":"manual","required":true}', 'legal '||rd.item(r,'legal');
  assert rd.item(r,'hours') = '{"id":"hours","done":true,"state":"open","openDays":5,"required":true}', 'hours '||rd.item(r,'hours');
  assert rd.item(r,'payment') = '{"id":"payment","done":true,"state":"connected","required":true,
    "providers":{"stripe":"connected","paypal":"not_connected","sumup":"not_connected"}}', 'payment '||rd.item(r,'payment');
  assert rd.item(r,'pos') = '{"id":"pos","done":true,"state":"connected","required":true}', 'pos '||rd.item(r,'pos');
  assert rd.item(r,'email') = '{"id":"email","done":true,"state":"verified","required":true}', 'email '||rd.item(r,'email');
  assert rd.item(r,'usta') = '{"id":"usta","done":true,"state":"on","required":false,"workersOn":2,"workersTotal":10,"superagentAreas":2,"kitchenAgent":"on"}', 'usta '||rd.item(r,'usta');
  raise notice 'PASS D-04 ready business: owner, logo, icon, domain, legal, hours, payment, pos, email and usta each reported';
end $$;

-- D-05 a brand-new business without any settings rows: everything open, owner invitation pending, Usta off with all
-- workers off, the kitchen agent off (no switch row) and only IT released to the superagent.
do $$ declare r jsonb := rd.ready('f6000000-0000-4000-8000-00000000000b'); begin
  assert (r->>'done')::int = 0 and (r->>'total')::int = 9, 'counts '||r;
  assert rd.item(r,'owner')->>'state' = 'pending' and not (rd.item(r,'owner')->>'done')::boolean, 'owner '||rd.item(r,'owner');
  assert rd.item(r,'logo')->>'state' = 'missing' and rd.item(r,'icon')->>'state' = 'missing', 'logo/icon';
  assert rd.item(r,'domain') = '{"id":"domain","done":false,"state":"missing","domain":null,"required":true}', 'domain '||rd.item(r,'domain');
  assert rd.item(r,'legal') = '{"id":"legal","done":false,"state":"none","required":true}', 'legal '||rd.item(r,'legal');
  assert rd.item(r,'hours') = '{"id":"hours","done":false,"state":"closed","openDays":0,"required":true}', 'hours '||rd.item(r,'hours');
  assert rd.item(r,'payment') = '{"id":"payment","done":false,"state":"missing","required":true,
    "providers":{"stripe":"not_connected","paypal":"not_connected","sumup":"not_connected"}}', 'payment '||rd.item(r,'payment');
  assert rd.item(r,'pos') = '{"id":"pos","done":false,"state":"not_connected","required":true}', 'pos '||rd.item(r,'pos');
  assert rd.item(r,'email') = '{"id":"email","done":false,"state":"not_configured","required":true}', 'email '||rd.item(r,'email');
  assert rd.item(r,'usta') = '{"id":"usta","done":false,"state":"off","required":false,"workersOn":0,"workersTotal":10,"superagentAreas":1,"kitchenAgent":"off"}', 'usta '||rd.item(r,'usta');
  raise notice 'PASS D-05 new business: 0 of 9, owner invitation pending, Usta, workers and kitchen agent off, superagent only IT';
end $$;

-- D-06 mixed states: expired owner invitation, logo by URL, every day closed, legal 'none', SumUp counts as payment,
-- a HelloCash error, a pending sender domain; a suspended business is still reported.
do $$ declare r jsonb := rd.ready('f6000000-0000-4000-8000-00000000000e'); begin
  assert not (r->>'isActive')::boolean, 'isActive';
  assert rd.item(r,'owner')->>'state' = 'expired', 'owner '||rd.item(r,'owner');
  assert (rd.item(r,'logo')->>'done')::boolean and not (rd.item(r,'icon')->>'done')::boolean, 'logo by url / icon';
  assert rd.item(r,'hours')->>'state' = 'closed' and rd.item(r,'legal')->>'state' = 'none', 'hours/legal';
  assert (rd.item(r,'payment')->>'done')::boolean and rd.item(r,'payment')->'providers'->>'sumup' = 'connected', 'payment '||rd.item(r,'payment');
  assert rd.item(r,'pos') = '{"id":"pos","done":false,"state":"error","required":true}', 'pos '||rd.item(r,'pos');
  assert rd.item(r,'email') = '{"id":"email","done":false,"state":"pending","required":true}', 'email '||rd.item(r,'email');
  assert (r->>'done')::int = 2 and (r->>'total')::int = 9, 'counts '||r;
  raise notice 'PASS D-06 mixed business: expired invitation, logo URL, SumUp payment, HelloCash error, pending sender';
end $$;

-- D-07 only states, never secrets: no account ids, provider ids, token hints, errors, e-mail addresses or worker names.
do $$ declare t text; begin
  t := rd.ready('f6000000-0000-4000-8000-00000000000a')::text || rd.ready('f6000000-0000-4000-8000-00000000000b')::text
    || rd.ready('f6000000-0000-4000-8000-00000000000e')::text;
  assert t !~ 'SECRET' and t !~ 'abcd' and t !~ 'token_invalid' and t !~ '@' and t !~ 'f1\.png' and t !~ 'example\.invalid/logo'
    and t !~ 'Marketing' and t !~ 'Rechnungswesen', 'readiness leaks '||t;
  raise notice 'PASS D-07 readiness returns states only (no ids, tokens, errors, addresses, logo paths or worker names)';
end $$;

-- D-08 read-only: a read changes nothing in the business (only the platform audit gets a row per call).
do $$ declare before text; after text; n bigint; begin
  select md5(string_agg(x, '|' order by x)) into before from (
    select row(t.*)::text x from public.tenants t union all select row(i.*)::text from public.tenant_integrations i
    union all select row(e.*)::text from public.tenant_email_settings e union all select row(a.*)::text from public.tenant_agents a
    union all select row(v.*)::text from public.tenant_invitations v) s;
  select count(*) into n from public.platform_audit_events where action = 'platform.tenant_readiness_read';
  perform rd.ready('f6000000-0000-4000-8000-00000000000b');
  select md5(string_agg(x, '|' order by x)) into after from (
    select row(t.*)::text x from public.tenants t union all select row(i.*)::text from public.tenant_integrations i
    union all select row(e.*)::text from public.tenant_email_settings e union all select row(a.*)::text from public.tenant_agents a
    union all select row(v.*)::text from public.tenant_invitations v) s;
  assert before = after, 'a read changed business data';
  assert (select count(*) from public.platform_audit_events where action = 'platform.tenant_readiness_read') = n + 1, 'one audit row per read';
  raise notice 'PASS D-08 read-only: business data unchanged, one audit row per read';
end $$;

-- D-09 the checkout rule: Stripe or PayPal 'connected' without a bound payee account is not a payment the shop offers.
do $$ declare r jsonb; begin
  insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
   ('f6000000-0000-4000-8000-00000000000b','stripe','connected',null),
   ('f6000000-0000-4000-8000-00000000000b','paypal','connected',null);
  r := rd.ready('f6000000-0000-4000-8000-00000000000b');
  assert rd.item(r,'payment') = '{"id":"payment","done":false,"state":"missing","required":true,
    "providers":{"stripe":"pending","paypal":"pending","sumup":"not_connected"}}', 'payment '||rd.item(r,'payment');
  update public.tenant_integrations set external_account_id = 'acct_SECRET_ACCOUNT_N'
  where tenant_id = 'f6000000-0000-4000-8000-00000000000b' and provider = 'stripe';
  r := rd.ready('f6000000-0000-4000-8000-00000000000b');
  assert rd.item(r,'payment') = '{"id":"payment","done":true,"state":"connected","required":true,
    "providers":{"stripe":"connected","paypal":"pending","sumup":"not_connected"}}', 'payment '||rd.item(r,'payment');
  assert r::text !~ 'SECRET', 'readiness leaks the account id';
  raise notice 'PASS D-09 Stripe/PayPal connected without payee account: pending, payment not done; with account: done';
end $$;
