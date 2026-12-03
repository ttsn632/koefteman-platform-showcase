-- AI usage metering: SQL checks. Each block raises on failure and prints PASS on success. Blocks keep their effects
-- and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- U-00 grants: guard, recorder and price setter are service-role only; usage read and budget change are for signed-in
-- users (the RPCs check the role); helpers are internal; no table is writable through the API; anon reaches nothing.
do $$ declare f text; p text; t text; begin
  foreach f in array array['public.ai_budget_allows_v1(uuid)','public.record_ai_usage_v1(uuid,text,text,integer,integer,text,integer,integer)',
    'public.set_ai_price_v1(text,numeric,numeric,text,text,numeric,numeric)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
    assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
  end loop;
  foreach f in array array['public.get_ai_usage_month_v1(uuid)','public.set_ai_budget_v1(uuid,numeric,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  foreach f in array array['public.ai_default_budget_eur()','public.ai_budget_month(uuid,timestamptz)','public.ai_budget_state(uuid)',
    'public.ai_call_cost_eur(public.ai_price_table,integer,integer,integer,integer)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  foreach t in array array['public.ai_usage_events','public.ai_price_table','public.tenant_ai_budgets'] loop
    assert (select relrowsecurity from pg_class where oid = t::regclass), 'RLS off on '||t;
    foreach p in array array['select','insert','update','delete','truncate'] loop
      assert not has_table_privilege('anon',t,p),'anon may '||p||' '||t;
    end loop;
    foreach p in array array['insert','update','delete','truncate'] loop
      assert not has_table_privilege('authenticated',t,p),'authenticated may '||p||' '||t;
      assert not has_table_privilege('service_role',t,p),'service_role may '||p||' '||t||' (only through the RPCs)';
    end loop;
  end loop;
  assert not has_table_privilege('authenticated','public.ai_price_table','select'),'authenticated may read the price table';
  raise notice 'PASS U-00 grants: service-only guard, recorder and prices; member RPCs; no API writes; nothing for anon';
end $$;

-- U-01 defaults: the seeded prices, 30 EUR per month, nothing used; owners and admins read their month, staff and other
-- restaurants do not.
do $$ declare v jsonb; a constant text := 'e3000000-0000-4000-8000-00000000000a'; begin
  assert (select input_eur_per_mtok = 0.15 and output_eur_per_mtok = 0 from public.ai_price_table where model = 'vertex:gemini-embedding-001'), 'embedding price';
  assert (select input_eur_per_mtok = 5 and output_eur_per_mtok = 25 from public.ai_price_table where model = '*'), 'fallback price';
  assert public.ai_default_budget_eur() = 30, 'default budget';
  v := au.month('owner_a', a)::jsonb;
  assert (v->>'usedEur')::numeric = 0 and (v->>'budgetEur')::numeric = 30 and not (v->>'paused')::boolean
    and (v->>'remainingEur')::numeric = 30 and v->'byFeature' = '[]'::jsonb and (v->>'canChangeBudget')::boolean
    and v->>'month' = to_char(now() at time zone 'Europe/Berlin', 'YYYY-MM') and not v ? 'active', 'owner month ' || v;
  v := au.month('admin_a', a)::jsonb;
  assert (v->>'budgetEur')::numeric = 30 and not (v->>'canChangeBudget')::boolean, 'admin month ' || v;
  assert au.month('kitchen_a', a) = 'ERR:42501', 'kitchen read the AI usage';
  assert au.month('owner_b', a) = 'ERR:42501', 'another restaurant read the AI usage';
  assert au.month('anon', a) = 'ERR:42501', 'anon read the AI usage';
  v := au.allows(a);
  assert (v->>'allowed')::boolean and v->>'reason' is null and (v->>'budgetEur')::numeric = 30, 'guard ' || v;
  raise notice 'PASS U-01 prices seeded, 30 EUR default, owners/admins read the month, staff and others do not';
end $$;

-- U-02 recording: priced from the model's row, else '*'; a repeated request id is stored once; invalid input refused;
-- only the service role records.
do $$ declare v jsonb; a constant text := 'e3000000-0000-4000-8000-00000000000a'; begin
  v := au.record(a, 'embedding', 'vertex:gemini-embedding-001', 1000000)::jsonb;
  assert (v->>'recorded')::boolean and (v->>'costEur')::numeric = 0.15 and (v->>'usedEur')::numeric = 0.15, 'embedding ' || v;
  v := au.record(a, 'chat', 'vertex:claude-test-model', 1000000, 200000, 'chat:r1')::jsonb;
  assert (v->>'recorded')::boolean and (v->>'costEur')::numeric = 10 and (v->>'usedEur')::numeric = 10.15 and not (v->>'paused')::boolean, 'chat ' || v;
  assert (select priced_as from public.ai_usage_events where request_id = 'chat:r1') = '*', 'unpriced model not priced with *';
  v := au.record(a, 'chat', 'vertex:claude-test-model', 1000000, 200000, 'chat:r1')::jsonb;
  assert not (v->>'recorded')::boolean and (v->>'costEur')::numeric = 0 and (v->>'usedEur')::numeric = 10.15, 'duplicate request ' || v;
  assert au.record(a, 'image', 'vertex:x', 1) = 'ERR:22023:invalid_feature', 'unknown feature';
  assert au.record(a, 'chat', 'gpt', 1) = 'ERR:22023:invalid_model', 'model without provider prefix';
  assert au.record(a, 'chat', 'vertex:x', -1) = 'ERR:22023:invalid_tokens', 'negative tokens';
  assert au.record(a, 'chat', 'vertex:x', null) = 'ERR:22023:invalid_tokens', 'null tokens';
  assert au.record(a, 'chat', 'vertex:x', 1, -5) = 'ERR:22023:invalid_tokens', 'negative output tokens';
  assert au.record(a, 'chat', 'vertex:x', 1, 0, 'a b') = 'ERR:22023:invalid_request_id', 'request id with a blank';
  assert au.record(a, 'chat', 'vertex:x', 1, 0, null, 'owner_a') = 'ERR:42501', 'an owner recorded usage';
  assert au.record(a, 'chat', 'vertex:x', 1, 0, null, 'anon') = 'ERR:42501', 'anon recorded usage';
  assert au.step('service', format('insert into public.ai_usage_events(tenant_id,feature,model,priced_as,input_tokens,output_tokens,cost_eur) values (%L,''chat'',''vertex:x'',''*'',0,0,0) returning id::text', a)) = 'ERR:42501',
    'service role inserted directly';
  assert (select count(*) from public.ai_usage_events) = 2, 'refused calls stored something';
  raise notice 'PASS U-02 calls priced per model (fallback *), idempotent per request id, invalid input refused, service only';
end $$;

-- U-03 RLS: owners and admins see their restaurant's events, staff and other restaurants nothing.
do $$ declare b constant text := 'e3000000-0000-4000-8000-00000000000b'; begin
  perform au.record(b, 'embedding', 'vertex:gemini-embedding-001', 2000);
  assert au.step('owner_a', 'select count(*)::text from public.ai_usage_events') = '2', 'owner A';
  assert au.step('admin_a', 'select count(*)::text from public.ai_usage_events') = '2', 'admin A';
  assert au.step('kitchen_a', 'select count(*)::text from public.ai_usage_events') = '0', 'kitchen A sees usage';
  assert au.step('owner_b', 'select string_agg(distinct tenant_id::text, '','') from public.ai_usage_events') = b, 'owner B';
  assert au.step('anon', 'select count(*)::text from public.ai_usage_events') = 'ERR:42501', 'anon reads usage';
  raise notice 'PASS U-03 usage rows readable by owners/admins of their own restaurant only';
end $$;

-- U-04 the pause at 100 %: "12 von 30 €", then 30 of 30 pauses (guard refuses with a clear German reason); a call that
-- already happened is still recorded; other restaurants are unaffected.
do $$ declare v jsonb; a constant text := 'e3000000-0000-4000-8000-00000000000a'; b constant text := 'e3000000-0000-4000-8000-00000000000b'; begin
  perform au.record(a, 'chat', 'vertex:claude-test-model', 370000);
  v := au.month('owner_a', a)::jsonb;
  assert (v->>'usedEur')::numeric = 12 and (v->>'budgetEur')::numeric = 30 and (v->>'remainingEur')::numeric = 18 and not (v->>'paused')::boolean, '12 of 30 ' || v;
  assert v->'byFeature' = '[{"calls": 2, "costEur": 11.85, "feature": "chat", "inputTokens": 1370000, "outputTokens": 200000, "cacheReadTokens": 0, "cacheWriteTokens": 0},
    {"calls": 1, "costEur": 0.15, "feature": "embedding", "inputTokens": 1000000, "outputTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0}]'::jsonb, 'by feature ' || (v->'byFeature');
  assert (au.allows(a)->>'allowed')::boolean, 'refused below the budget';
  v := au.record(a, 'chat', 'vertex:claude-test-model', 0, 720000)::jsonb;
  assert (v->>'usedEur')::numeric = 30 and (v->>'paused')::boolean, 'at 100 % ' || v;
  v := au.allows(a);
  assert not (v->>'allowed')::boolean and v->>'reason' = 'budget_exhausted' and (v->>'usedEur')::numeric = 30
    and v->>'message' like 'Das KI-Budget für diesen Monat ist aufgebraucht (30.00 von 30.00 €)%' and v ? 'resetsAt', 'guard at 100 % ' || v;
  v := au.record(a, 'embedding', 'vertex:gemini-embedding-001', 1000)::jsonb;
  assert (v->>'recorded')::boolean and (v->>'paused')::boolean, 'paid call past the budget not recorded ' || v;
  assert (au.month('owner_a', a)::jsonb->>'paused')::boolean, 'month not paused';
  v := au.allows(b);
  assert (v->>'allowed')::boolean and (v->>'usedEur')::numeric = 0, 'restaurant B paused too ' || v;
  raise notice 'PASS U-04 12 of 30 EUR shown; at 100 %% the guard refuses with a clear reason; others unaffected';
end $$;

-- U-05 the budget month follows the restaurant's timezone: last month's usage does not count, this month's does.
do $$ declare m record; v jsonb; a constant uuid := 'e3000000-0000-4000-8000-00000000000a'; b constant uuid := 'e3000000-0000-4000-8000-00000000000b'; begin
  select * into m from public.ai_budget_month(a, '2026-11-30 23:30:00+00');
  assert m.month_start = '2026-12-01 00:00:00+01' and m.month_end = '2027-01-01 00:00:00+01' and m.tz = 'Europe/Berlin', 'Berlin month ' || m::text;
  update public.tenants set timezone = 'Asia/Tokyo' where id = b;
  select * into m from public.ai_budget_month(b, '2026-11-30 16:00:00+00');
  assert m.month_start = '2026-11-30 15:00:00+00' and m.tz = 'Asia/Tokyo', 'Tokyo month ' || m::text;
  update public.tenants set timezone = 'Europe/Berlin' where id = b;
  select * into m from public.ai_budget_month(b);
  insert into public.ai_usage_events(tenant_id, occurred_at, feature, model, priced_as, input_tokens, output_tokens, cost_eur) values
    (b, m.month_start - interval '1 second', 'chat', 'vertex:claude-test-model', '*', 1, 0, 100),
    (b, m.month_start, 'chat', 'vertex:claude-test-model', '*', 1, 0, 1);
  v := au.allows(b::text);
  assert (v->>'allowed')::boolean and (v->>'usedEur')::numeric = 1 and (v->>'resetsAt')::timestamptz = m.month_end, 'month boundary ' || v;
  raise notice 'PASS U-05 the budget month is the restaurant''s calendar month in its timezone';
end $$;

-- U-06 the budget: only owners of an active restaurant change it (0..10000 EUR, cents); raising lifts the pause at once;
-- every change is audited, an unchanged value is not.
do $$ declare v jsonb; a constant text := 'e3000000-0000-4000-8000-00000000000a'; s constant text := 'e3000000-0000-4000-8000-000000000005'; begin
  assert au.set_budget('admin_a', a, 50) = 'ERR:42501:owner_role', 'admin changed the budget';
  assert au.set_budget('kitchen_a', a, 50) = 'ERR:42501', 'kitchen changed the budget';
  assert au.set_budget('owner_b', a, 50) = 'ERR:42501', 'another owner changed the budget';
  assert au.set_budget('anon', a, 50) = 'ERR:42501', 'anon changed the budget';
  assert au.set_budget('owner_s', s, 50) = 'ERR:42501', 'suspended restaurant changed the budget';
  assert au.set_budget('owner_a', a, 50, 'browser') = 'ERR:22023', 'unknown source';
  assert au.set_budget('owner_a', a, -1) = 'ERR:22023:invalid_budget', 'negative budget';
  assert au.set_budget('owner_a', a, 10000.01) = 'ERR:22023:invalid_budget', 'budget too high';
  assert au.set_budget('owner_a', a, 12.345) = 'ERR:22023:invalid_budget', 'fractions of a cent';
  assert au.set_budget('owner_a', a, null) = 'ERR:22023:invalid_budget', 'null budget';
  assert not exists (select 1 from public.tenant_ai_budgets), 'refused calls stored a budget';
  v := au.set_budget('owner_a', a, 50)::jsonb;
  assert (v->>'budgetEur')::numeric = 50 and not (v->>'paused')::boolean and (v->>'usedEur')::numeric = 30, 'raised ' || v;
  assert (au.allows(a)->>'allowed')::boolean, 'pause not lifted by a raised budget';
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a::uuid and action = 'ai.budget_changed'
    and actor_user_id = au.uid('owner_a') and actor_role = 'owner' and source = 'admin_ui'
    and (previous->>'monthlyBudgetEur')::numeric = 30 and (next->>'monthlyBudgetEur')::numeric = 50) = 1, 'raise not audited';
  perform au.set_budget('owner_a', a, 50.00);
  assert (select count(*) from public.tenant_admin_audit_events where action = 'ai.budget_changed') = 1, 'unchanged budget audited';
  assert au.step('admin_a', 'select monthly_budget_eur::text from public.tenant_ai_budgets') = '50.00', 'admin cannot read the budget row';
  assert au.step('kitchen_a', 'select count(*)::text from public.tenant_ai_budgets') = '0', 'kitchen reads the budget row';
  v := au.set_budget('owner_a', a, 0, 'ai')::jsonb;
  assert (v->>'paused')::boolean and not (au.allows(a)->>'allowed')::boolean, 'budget 0 does not pause';
  perform au.set_budget('owner_a', a, 50);
  assert (select count(*) from public.tenant_admin_audit_events where action = 'ai.budget_changed') = 3, 'changes not all audited';
  raise notice 'PASS U-06 owners only set the budget (audited); raising it lifts the pause, 0 pauses';
end $$;

-- U-07 prices: the platform sets them (audited); new calls use the new price, stored calls keep theirs. Suspended and
-- unknown restaurants: the guard refuses with its reason; owners of a suspended restaurant still read their month.
do $$ declare v jsonb; v_sum numeric; a constant text := 'e3000000-0000-4000-8000-00000000000a'; s constant text := 'e3000000-0000-4000-8000-000000000005';
  x constant text := 'e3000000-0000-4000-8000-0000000000ff'; begin
  select sum(cost_eur) into v_sum from public.ai_usage_events;
  v := au.step('service', 'select public.set_ai_price_v1(''vertex:claude-test-model'', 3, 15, ''sql'', ''ops'')::text')::jsonb;
  assert v = '{"model": "vertex:claude-test-model", "inputEurPerMTok": 3.0000, "outputEurPerMTok": 15.0000, "cacheReadEurPerMTok": null, "cacheWriteEurPerMTok": null}'::jsonb, 'price ' || v;
  assert (select count(*) from public.platform_audit_events where action = 'ai_price.updated' and actor = 'ops' and source = 'sql'
    and previous is null and next->>'model' = 'vertex:claude-test-model') = 1, 'price not audited';
  assert au.step('service', 'select public.set_ai_price_v1(''vertex:x'', -1, 0)::text') = 'ERR:22023', 'negative price';
  assert au.step('service', 'select public.set_ai_price_v1(''bad model'', 1, 1)::text') = 'ERR:22023', 'invalid model';
  assert au.step('owner_a', 'select public.set_ai_price_v1(''vertex:x'', 0, 0)::text') = 'ERR:42501', 'an owner set a price';
  assert (select sum(cost_eur) from public.ai_usage_events) = v_sum, 'stored costs changed with the price';
  v := au.record(a, 'chat', 'vertex:claude-test-model', 1000000)::jsonb;
  assert (v->>'costEur')::numeric = 3 and (select priced_as from public.ai_usage_events order by id desc limit 1) = 'vertex:claude-test-model', 'new price ' || v;
  v := au.allows(s);
  assert not (v->>'allowed')::boolean and v->>'reason' = 'tenant_suspended', 'suspended ' || v;
  v := au.allows(x);
  assert not (v->>'allowed')::boolean and v->>'reason' = 'unknown_tenant', 'unknown ' || v;
  assert au.record(x, 'chat', 'vertex:x', 1) = 'ERR:P0002:unknown_tenant', 'usage recorded for an unknown restaurant';
  assert (au.month('owner_s', s)::jsonb->>'budgetEur')::numeric = 30, 'suspended owner cannot read the month';
  raise notice 'PASS U-07 platform sets prices (audited, stored costs kept); suspended/unknown restaurants refused';
end $$;

-- U-08 receipts (202611012201): the receipt reading records feature 'receipt' with an Anthropic model, priced from its
-- own row; it appears in the month view; the feature list still refuses anything else.
do $$ declare v jsonb; b constant text := 'e3000000-0000-4000-8000-00000000000b'; begin
  assert (select input_eur_per_mtok = 2 and output_eur_per_mtok = 10 from public.ai_price_table where model = 'anthropic:claude-sonnet-5-5'), 'sonnet price';
  assert (select input_eur_per_mtok = 4 and output_eur_per_mtok = 20 from public.ai_price_table where model = 'anthropic:claude-opus-5-5'), 'opus price';
  v := au.record(b, 'receipt', 'anthropic:claude-sonnet-5-5', 1000000, 100000, 'job-1:1')::jsonb;
  assert (v->>'recorded')::boolean and (v->>'costEur')::numeric = 3, 'receipt ' || v;
  assert (select priced_as from public.ai_usage_events where request_id = 'job-1:1') = 'anthropic:claude-sonnet-5-5', 'receipt not priced from its row';
  v := au.record(b, 'receipt', 'anthropic:claude-sonnet-5-5', 1000000, 100000, 'job-1:1')::jsonb;
  assert not (v->>'recorded')::boolean, 'repeated receipt attempt stored twice';
  v := au.month('owner_b', b)::jsonb;
  assert v->'byFeature' @> '[{"feature":"receipt","calls":1,"costEur":3}]'::jsonb, 'month view ' || v;
  assert au.record(b, 'image', 'anthropic:x', 1) = 'ERR:22023:invalid_feature', 'unknown feature';
  assert pg_get_constraintdef((select oid from pg_constraint where conname = 'ai_usage_events_feature_check'))
    = 'CHECK ((feature = ANY (ARRAY[''embedding''::text, ''chat''::text, ''receipt''::text, ''agent''::text, ''agent.orders''::text, ''agent.sortiment''::text, ''agent.import''::text, ''banner.photo''::text, ''agent.belege''::text, ''agent.hours''::text, ''agent.stats''::text, ''agent.staff''::text, ''agent.haccp''::text, ''agent.promotions''::text, ''agent.loyalty''::text, ''agent.delivery''::text, ''agent.mail''::text])))',
    'feature check (agent: 202611021401, Usta''s areas: 202611031301, banner image: 202611032601, Belege: 202612022101, Öffnungszeiten and Statistiken: 202612022301, Arbeitszeiten and HACCP: 202612030101, Angebote/Rabatte, Treueprogramm and Liefergebiet: 202612030201, E-Mails: 202612030231)';
  raise notice 'PASS U-08 receipts metered with feature receipt, priced per Anthropic model, shown in the month view';
end $$;

-- U-09 cache tokens and Usta's areas (202611031301): cache writes and reads are stored and priced from the model's row
-- (Haiku 5.5 0.125 / 0.01, Sonnet 5.5 2.50 / 0.10 EUR per 1 million), else derived from the input price (1.25x / 0.1x);
-- the month view lists them per feature, Usta's three areas separately; old six-argument calls still work.
do $$ declare v jsonb; b constant text := 'e3000000-0000-4000-8000-00000000000b'; begin
  assert (select cache_write_eur_per_mtok = 0.125 and cache_read_eur_per_mtok = 0.01 from public.ai_price_table where model = 'anthropic:claude-haiku-5-5'), 'haiku cache prices';
  assert (select cache_write_eur_per_mtok = 2.5 and cache_read_eur_per_mtok = 0.1 from public.ai_price_table where model = 'anthropic:claude-sonnet-5-5'), 'sonnet cache prices';
  assert (select cache_write_eur_per_mtok = 5 and cache_read_eur_per_mtok = 0.2 from public.ai_price_table where model = 'anthropic:claude-opus-5-5'), 'opus cache prices';
  -- Haiku: 1M input 0.10 + 1M output 0.50 + 2M cache write 0.25 + 10M cache read 0.10 = 0.95 EUR.
  v := au.step('service', format('select public.record_ai_usage_v1(%L, ''agent.orders'', ''anthropic:claude-haiku-5-5'', 1000000, 1000000, ''u9-1'', 2000000, 10000000)::text', b))::jsonb;
  assert (v->>'recorded')::boolean and (v->>'costEur')::numeric = 0.95, 'haiku with cache ' || v;
  assert (select cache_write_tokens = 2000000 and cache_read_tokens = 10000000 and input_tokens = 1000000 from public.ai_usage_events where request_id = 'u9-1'), 'cache tokens stored';
  -- Sonnet import: 1M cache write 2.50 + 1M cache read 0.10 = 2.60 EUR (a read at 0.05x, not 0.1x).
  v := au.step('service', format('select public.record_ai_usage_v1(%L, ''agent.import'', ''anthropic:claude-sonnet-5-5'', 0, 0, ''u9-2'', 1000000, 1000000)::text', b))::jsonb;
  assert (v->>'costEur')::numeric = 2.6, 'sonnet with cache ' || v;
  -- No cache prices in the row ('*', 5 EUR input): 1M write 6.25 + 1M read 0.50.
  v := au.step('service', format('select public.record_ai_usage_v1(%L, ''agent.sortiment'', ''vertex:unpriced-model'', 0, 0, ''u9-3'', 1000000, 1000000)::text', b))::jsonb;
  assert (v->>'costEur')::numeric = 6.75, 'derived cache prices ' || v;
  assert au.step('service', format('select public.record_ai_usage_v1(%L, ''agent.orders'', ''vertex:x'', 1, 0, null, -1, 0)::text', b)) = 'ERR:22023:invalid_tokens', 'negative cache writes';
  assert au.step('service', format('select public.record_ai_usage_v1(%L, ''agent.orders'', ''vertex:x'', 1, 0, null, 0, -1)::text', b)) = 'ERR:22023:invalid_tokens', 'negative cache reads';
  assert au.record(b, 'agent.other', 'vertex:x', 1) = 'ERR:22023:invalid_feature', 'unknown Usta area';
  v := au.month('owner_b', b)::jsonb;
  assert v->'byFeature' @> '[{"feature":"agent.orders","calls":1,"cacheWriteTokens":2000000,"cacheReadTokens":10000000,"costEur":0.95},
    {"feature":"agent.import","calls":1,"costEur":2.6},{"feature":"agent.sortiment","calls":1,"costEur":6.75}]'::jsonb, 'areas in the month view ' || v;
  v := au.step('service', 'select public.set_ai_price_v1(''vertex:cache-model'', 1, 2, ''sql'', ''ops'', 0.5, 0.05)::text')::jsonb;
  assert (v->>'cacheWriteEurPerMTok')::numeric = 0.5 and (v->>'cacheReadEurPerMTok')::numeric = 0.05, 'cache prices set ' || v;
  assert au.step('service', 'select public.set_ai_price_v1(''vertex:cache-model'', 1, 2, ''sql'', ''ops'', -1)::text') = 'ERR:22023', 'negative cache price';
  v := au.step('service', 'select public.set_ai_price_v1(''anthropic:claude-sonnet-5-5'', 2, 10, ''sql'', ''ops'')::text')::jsonb;
  assert (v->>'inputEurPerMTok')::numeric = 2 and (v->>'cacheWriteEurPerMTok')::numeric = 2.5 and (v->>'cacheReadEurPerMTok')::numeric = 0.1, 'omitted cache prices kept ' || v;
  assert (select input_eur_per_mtok = 2 and cache_write_eur_per_mtok = 2.5 and cache_read_eur_per_mtok = 0.1 from public.ai_price_table where model = 'anthropic:claude-sonnet-5-5'), 'sonnet cache prices kept';
  v := au.step('service', 'select public.set_ai_price_v1(''anthropic:claude-sonnet-5-5'', 2, 10, ''sql'', ''ops'', 3, 0.2)::text')::jsonb;
  assert (v->>'cacheWriteEurPerMTok')::numeric = 3 and (v->>'cacheReadEurPerMTok')::numeric = 0.2, 'explicit cache prices change ' || v;
  raise notice 'PASS U-09 cache writes/reads stored and priced per model (or derived); Usta''s areas shown separately';
end $$;
