-- Usta-Testküche: eval candidates (migration 202611031701). Each check raises on failure, NOTICE PASS otherwise.
do $$
declare v jsonb; v_text text; v_hash text; n integer;
  A uuid := 'ec000000-0000-4000-8000-00000000000a'; B uuid := 'ec000000-0000-4000-8000-00000000000b'; C uuid := 'ec000000-0000-4000-8000-00000000000c';
  ADMIN uuid := 'ec000000-0000-4000-8001-000000000001'; OWNER uuid := 'ec000000-0000-4000-8001-000000000002';
begin
  -- EC-01 the Worker (service role) records; nobody else may, and no role reads the table directly.
  v := ec.record(A);
  assert (v->>'recorded')::boolean, format('EC-01 record %s', v);
  assert ec.run('authenticated', OWNER, $q$select public.record_usta_eval_candidate_v1('ec000000-0000-4000-8000-00000000000a','sortiment','model_refused','',0,0,0,0,'x')::text$q$) like 'ERR:42501%', 'EC-01 authenticated may not record';
  assert ec.run('anon', null, $q$select public.record_usta_eval_candidate_v1('ec000000-0000-4000-8000-00000000000a','sortiment','model_refused','',0,0,0,0,'x')::text$q$) like 'ERR:42501%', 'EC-01 anon may not record';
  foreach v_text in array array['anon','authenticated','service_role'] loop
    assert ec.run(v_text, OWNER, 'select count(*)::text from public.usta_eval_candidates') like 'ERR:42501%', format('EC-01 %s reads the table', v_text);
    assert ec.run(v_text, OWNER, 'select salt from public.usta_eval_salt') like 'ERR:42501%', format('EC-01 %s reads the salt', v_text);
  end loop;
  raise notice 'PASS EC-01 only the service role records; no role reads the table or the salt';

  -- EC-02 the business is kept as a salted hash only.
  select tenant_hash into v_hash from public.usta_eval_candidates limit 1;
  assert v_hash ~ '^[0-9a-f]{64}$' and v_hash <> encode(sha256(convert_to(A::text, 'UTF8')), 'hex') and position(replace(A::text, '-', '') in v_hash) = 0, 'EC-02 hash';
  assert not exists (select 1 from public.usta_eval_candidates x where x::text like '%' || A::text || '%'), 'EC-02 no tenant id in a row';
  perform ec.record(A);
  assert (select count(distinct tenant_hash) from public.usta_eval_candidates) = 1, 'EC-02 one business, one hash';
  raise notice 'PASS EC-02 the business is stored only as a salted hash';

  -- EC-03 the switch: Usta off records nothing; collection off records nothing and deletes; on again records.
  assert ec.record(C)->>'reason' = 'off', 'EC-03 Usta off';
  perform ec.record(B); perform ec.record(B);
  assert (select count(*) from public.usta_eval_candidates) = 4, 'EC-03 four rows';
  v := ec.run('authenticated', ADMIN, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-00000000000b', false)::text$q$)::jsonb;
  assert (v->>'deleted')::int = 2, format('EC-03 off deletes %s', v);
  assert ec.record(B)->>'reason' = 'off', 'EC-03 off records nothing';
  assert (select count(*) from public.usta_eval_candidates) = 2, 'EC-03 the other business keeps its rows';
  assert exists (select 1 from public.platform_audit_events where action = 'platform.usta_eval_candidates_set' and next->>'tenantId' = B::text), 'EC-03 audited';
  assert ec.run('authenticated', OWNER, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-00000000000a', false)::text$q$) like 'ERR:42501%', 'EC-03 owners do not switch';
  assert ec.run('service_role', null, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-00000000000a', false)::text$q$) like 'ERR:%', 'EC-03 the service role does not switch';
  assert ec.run('authenticated', ADMIN, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-0000000000ff', false)::text$q$) like 'ERR:P0002%', 'EC-03 unknown business';
  perform ec.run('authenticated', ADMIN, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-00000000000b', true)::text$q$);
  assert (ec.record(B)->>'recorded')::boolean, 'EC-03 on again';
  raise notice 'PASS EC-03 off per business stops collecting and deletes that business''s candidates';

  -- EC-04 checks: history shape, text length, codes.
  assert ec.run('service_role', null, $q$select public.record_usta_eval_candidate_v1('ec000000-0000-4000-8000-00000000000a','sortiment','model_refused','',0,0,0,0,'x','[{"role":"system","content":"x"}]')::text$q$) like 'ERR:22023%', 'EC-04 history role';
  assert ec.run('service_role', null, $q$select public.record_usta_eval_candidate_v1('ec000000-0000-4000-8000-00000000000a','sortiment','model_refused','',0,0,0,0,'x','[{"role":"user","content":"x","name":"Lena"}]')::text$q$) like 'ERR:22023%', 'EC-04 history extra key';
  assert ec.record(A, 'Kein Code')->>'error' like 'ERR:23514%', 'EC-04 outcome is a code';
  assert ec.record(A, 'model_refused', repeat('x', 8001))->>'error' like 'ERR:23514%', 'EC-04 text length';
  raise notice 'PASS EC-04 history, outcome and length are checked';

  -- EC-05 retention: what has expired is deleted by the next record or console read.
  update public.usta_eval_candidates set expires_at = now() - interval '1 minute' where tenant_hash = public.usta_eval_tenant_hash(A);
  perform ec.record(B);
  assert not exists (select 1 from public.usta_eval_candidates where tenant_hash = public.usta_eval_tenant_hash(A)), 'EC-05 expired rows deleted';
  assert (select bool_and(expires_at between now() + interval '29 days 23 hours' and now() + interval '30 days 1 hour') from public.usta_eval_candidates), 'EC-05 30 days';
  raise notice 'PASS EC-05 30 days, then deleted';

  -- EC-06 at most 50 a business and day.
  delete from public.usta_eval_candidates;
  for n in 1..50 loop perform ec.record(A); end loop;
  assert ec.record(A)->>'reason' = 'limit', 'EC-06 limit';
  delete from public.usta_eval_candidates;
  raise notice 'PASS EC-06 at most 50 candidates a business and day';

  -- EC-07 the budget makes one candidate a business and day; other failures still count.
  assert (ec.record(A, 'budget_exhausted')->>'recorded')::boolean, 'EC-07 first budget';
  assert ec.record(A, 'daily_budget_exhausted')->>'reason' = 'duplicate', 'EC-07 second budget of the day';
  assert ec.record(A, 'budget_exhausted')->>'reason' = 'duplicate', 'EC-07 third budget of the day';
  assert (ec.record(B, 'daily_budget_exhausted')->>'recorded')::boolean, 'EC-07 another business';
  assert (ec.record(A, 'model_refused')->>'recorded')::boolean, 'EC-07 a failure besides the budget';
  update public.usta_eval_candidates set created_at = now() - interval '25 hours' where outcome = 'budget_exhausted';
  assert (ec.record(A, 'daily_budget_exhausted')->>'recorded')::boolean, 'EC-07 the next day';
  assert (select count(*) from public.usta_eval_candidates where outcome in ('budget_exhausted','daily_budget_exhausted')) = 3, 'EC-07 three budget rows';
  delete from public.usta_eval_candidates;
  raise notice 'PASS EC-07 the budget is kept once a business and day';

  -- EC-08 the console: platform admins at aal2 only; review and switch audited.
  perform ec.record(A, 'dropped');
  v_text := ec.run('authenticated', OWNER, $q$select public.platform_usta_eval_candidates_v1()::text$q$);
  assert v_text like 'ERR:42501%', format('EC-08 owner refused: %s', left(v_text, 200));
  assert ec.run('authenticated', ADMIN, $q$select public.platform_usta_eval_candidates_v1()::text$q$, 'aal1') like 'ERR:42501%', 'EC-08 aal1 refused';
  v := ec.run('authenticated', ADMIN, $q$select public.platform_usta_eval_candidates_v1()::text$q$)::jsonb;
  assert jsonb_array_length(v->'candidates') = 1 and v->'candidates'->0->>'outcome' = 'dropped', format('EC-08 list %s', v);
  assert not (v::text like '%tenant_hash%' or v::text like '%tenantHash%'), 'EC-08 no hash in the list';
  assert (v->'counts'->>'new')::int = 1, 'EC-08 counts';
  assert exists (select 1 from jsonb_array_elements(v->'tenants') t where t->>'id' = A::text and (t->>'collecting')::boolean)
     and exists (select 1 from jsonb_array_elements(v->'tenants') t where t->>'id' = C::text and not (t->>'collecting')::boolean), 'EC-08 tenants';
  v_text := v->'candidates'->0->>'id';
  v := ec.run('authenticated', ADMIN, format($q$select public.platform_review_usta_eval_candidate_v1(%L, 'promoted')::text$q$, v_text))::jsonb;
  assert v->>'status' = 'promoted' and (select reviewed_by from public.usta_eval_candidates where id = v_text::uuid) = ADMIN::text, 'EC-08 promoted';
  assert ec.run('authenticated', ADMIN, $q$select public.platform_review_usta_eval_candidate_v1('ec000000-0000-4000-8002-000000000001', 'promoted')::text$q$) like 'ERR:P0002%', 'EC-08 unknown candidate';
  assert ec.run('authenticated', OWNER, format($q$select public.platform_review_usta_eval_candidate_v1(%L, 'discarded')::text$q$, v_text)) like 'ERR:42501%', 'EC-08 owner may not review';
  v := ec.run('authenticated', ADMIN, $q$select public.platform_set_usta_eval_candidates_v1('ec000000-0000-4000-8000-00000000000a', false)::text$q$)::jsonb;
  assert (v->>'deleted')::int = 1 and not exists (select 1 from public.usta_eval_candidates), format('EC-08 console off deletes %s', v);
  assert (select count(*) from public.platform_audit_events where action in ('platform.usta_eval_candidates_listed','platform.usta_eval_candidate_reviewed','platform.usta_eval_candidates_set')) >= 3, 'EC-08 audited';
  raise notice 'PASS EC-08 the console lists, reviews and switches for platform admins at aal2, audited';
end $$;
