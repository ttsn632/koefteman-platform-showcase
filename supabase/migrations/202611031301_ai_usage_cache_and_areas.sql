-- Usta's AI cost, complete and by area (docs/KI_VERBRAUCH.md, docs/KUECHEN_AGENT.md "Kosten"). Owner's word of
-- 03.11.2026: a correct 1 EUR daily budget for Usta and a correct cost display; cache writes and reads counted at their
-- prices, and Usta's usage separable by area (Bestellungen / Sortiment / Import).
--
-- * ai_price_table gains cache_write_eur_per_mtok and cache_read_eur_per_mtok (EUR per 1 million cached input tokens).
--   NULL means derived from the input price: a 5-minute cache write at 1.25x, a cache read at 0.1x (the standard
--   multipliers of the Anthropic price list). List prices of https://platform.claude.com/docs/en/about-claude/pricing,
--   read 03.11.2026 (USD taken 1:1 as EUR, like 202611011501), 5-minute cache writes and cache hits:
--     Claude Haiku 5.5   0.125 / 0.01  (prompts up to 100,000 tokens; Usta's prompts are far below)
--     Claude Sonnet 5.5  2.50  / 0.10  (cache hits at 0.05x the input price)
--     Claude Opus 5.5    5     / 0.20  (cache hits at 0.05x the input price)
-- * ai_usage_events gains cache_write_tokens and cache_read_tokens (0 for every earlier row: until now the Worker folded
--   them into input_tokens, weighted 1.25 / 0.1 at the input price, so earlier costs stay as they were).
-- * New features for Usta's three areas: 'agent.orders' (questions in the orders), 'agent.sortiment' (questions and
--   menus as text in Sortiment), 'agent.import' (a menu from a photo, PDF or Word file). 'agent' stays valid for the
--   rows recorded before this split.
-- * record_ai_usage_v1 takes the cache tokens (p_cache_write_tokens, p_cache_read_tokens, default 0) and prices them
--   from the table; the old six-argument call keeps working (same names, defaults at the end).
-- * kitchen_agent_budget_day (and so kitchen_agent_budget_allows_v1, Usta's 1 EUR day) sums every Usta feature:
--   'agent' and 'agent.*', so orders, Sortiment and the import share the one daily budget.
-- * get_ai_usage_month_v1 lists cacheWriteTokens and cacheReadTokens per feature.
-- * set_ai_price_v1 takes the two cache prices (optional; NULL in a new row = derived from the input price; omitted on an
--   existing row, the stored cache price is kept, only an explicit value changes it).
-- Explicit grants on every replaced function (docs/DATA_API_GRANTS.md).

alter table public.ai_price_table
  add column cache_write_eur_per_mtok numeric(12,4) check (cache_write_eur_per_mtok >= 0),
  add column cache_read_eur_per_mtok numeric(12,4) check (cache_read_eur_per_mtok >= 0);
comment on column public.ai_price_table.cache_write_eur_per_mtok is
  'EUR per 1 million cache-write input tokens; NULL: 1.25 x input_eur_per_mtok.';
comment on column public.ai_price_table.cache_read_eur_per_mtok is
  'EUR per 1 million cache-read input tokens; NULL: 0.1 x input_eur_per_mtok.';

insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, cache_write_eur_per_mtok, cache_read_eur_per_mtok, updated_by) values
  ('anthropic:claude-haiku-5-5', 0.10, 0.50, 0.125, 0.01, 'migration 202611031301'),
  ('anthropic:claude-sonnet-5-5', 2, 10, 2.50, 0.10, 'migration 202611031301'),
  ('anthropic:claude-opus-5-5', 4, 20, 5, 0.20, 'migration 202611031301')
on conflict (model) do update set cache_write_eur_per_mtok = excluded.cache_write_eur_per_mtok,
  cache_read_eur_per_mtok = excluded.cache_read_eur_per_mtok, updated_at = now(), updated_by = excluded.updated_by;

alter table public.ai_usage_events
  add column cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  add column cache_read_tokens integer not null default 0 check (cache_read_tokens >= 0);
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import'));

-- The price of one call in EUR: input, output, cache writes and cache reads at the row's prices.
create function public.ai_call_cost_eur(p_price public.ai_price_table, p_input integer, p_output integer, p_cache_write integer,
  p_cache_read integer) returns numeric language sql immutable set search_path = public, pg_temp as $$
  select (p_input::numeric * p_price.input_eur_per_mtok + p_output::numeric * p_price.output_eur_per_mtok
    + p_cache_write::numeric * coalesce(p_price.cache_write_eur_per_mtok, p_price.input_eur_per_mtok * 1.25)
    + p_cache_read::numeric * coalesce(p_price.cache_read_eur_per_mtok, p_price.input_eur_per_mtok * 0.1)) / 1000000
$$;
revoke all on function public.ai_call_cost_eur(public.ai_price_table, integer, integer, integer, integer) from public, anon, authenticated;

-- As in 202611021401, with the cache tokens and Usta's areas.
drop function public.record_ai_usage_v1(uuid, text, text, integer, integer, text);
create function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import') then
    raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature';
  end if;
  if p_model is null or p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$' then
    raise exception 'Invalid model' using errcode = '22023', hint = 'invalid_model';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or coalesce(p_output_tokens, 0) < 0
     or coalesce(p_cache_write_tokens, 0) < 0 or coalesce(p_cache_read_tokens, 0) < 0 then
    raise exception 'Invalid token count' using errcode = '22023', hint = 'invalid_tokens';
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'Invalid request id' using errcode = '22023', hint = 'invalid_request_id';
  end if;
  select * into v_price from public.ai_price_table where model = p_model;
  if v_price.model is null then select * into v_price from public.ai_price_table where model = '*'; end if;
  if v_price.model is null then raise exception 'No price for this model' using errcode = 'P0002', hint = 'no_price'; end if;
  v_cost := public.ai_call_cost_eur(v_price, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0));
  insert into public.ai_usage_events(tenant_id, feature, model, priced_as, input_tokens, output_tokens, cache_write_tokens,
    cache_read_tokens, cost_eur, request_id)
  values (p_tenant_id, p_feature, p_model, v_price.model, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0), v_cost, p_request_id)
  on conflict (tenant_id, request_id) do nothing returning id into v_id;
  s := public.ai_budget_state(p_tenant_id);
  return jsonb_build_object('recorded', v_id is not null, 'costEur', case when v_id is null then 0 else round(v_cost, 6) end,
    'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'paused', s->'paused');
end $$;
revoke all on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) from public, anon, authenticated;
grant execute on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) to service_role;

-- As in 202611022001: Usta's spend of the restaurant's current day, now of every Usta feature ('agent' recorded before
-- the split, and 'agent.orders', 'agent.sortiment', 'agent.import').
create or replace function public.kitchen_agent_budget_day(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_to timestamptz; v_used numeric; v_budget numeric; begin
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  if v_tz is null then return null; end if;
  v_from := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_to := (date_trunc('day', now() at time zone v_tz) + interval '1 day') at time zone v_tz;
  select coalesce(sum(cost_eur), 0) into v_used from public.ai_usage_events
    where tenant_id = p_tenant_id and (feature = 'agent' or feature like 'agent.%') and occurred_at >= v_from and occurred_at < v_to;
  select daily_budget_eur into v_budget from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id;
  v_budget := coalesce(v_budget, 1.00);
  return jsonb_build_object('day', to_char(v_from at time zone v_tz, 'YYYY-MM-DD'), 'usedTodayEur', round(v_used, 2),
    'dailyBudgetEur', round(v_budget, 2), 'resetsAt', v_to);
end $$;
revoke all on function public.kitchen_agent_budget_day(uuid) from public, anon, authenticated;

-- As in 202611011501, with the cache tokens per feature.
create or replace function public.get_ai_usage_month_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s jsonb; m record; begin
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may see the AI usage' using errcode = '42501';
  end if;
  s := public.ai_budget_state(p_tenant_id);
  select * into m from public.ai_budget_month(p_tenant_id);
  return (s - 'active') || jsonb_build_object(
    'canChangeBudget', public.has_tenant_role(p_tenant_id, '{owner}'),
    'byFeature', coalesce((select jsonb_agg(jsonb_build_object('feature', feature, 'calls', calls, 'inputTokens', input_tokens,
        'outputTokens', output_tokens, 'cacheWriteTokens', cache_write_tokens, 'cacheReadTokens', cache_read_tokens,
        'costEur', round(cost, 2)) order by feature)
      from (select feature, count(*) calls, sum(input_tokens) input_tokens, sum(output_tokens) output_tokens,
              sum(cache_write_tokens) cache_write_tokens, sum(cache_read_tokens) cache_read_tokens, sum(cost_eur) cost
            from public.ai_usage_events where tenant_id = p_tenant_id and occurred_at >= m.month_start and occurred_at < m.month_end
            group by feature) f), '[]'::jsonb));
end $$;
revoke all on function public.get_ai_usage_month_v1(uuid) from public, anon;
grant execute on function public.get_ai_usage_month_v1(uuid) to authenticated;

-- As in 202611011501, with the two cache prices (NULL in a new row: derived from the input price; omitted on an existing
-- row: the stored cache price is kept, only an explicit value changes it). Audited with all four prices.
drop function public.set_ai_price_v1(text, numeric, numeric, text, text);
create function public.set_ai_price_v1(p_model text, p_input_eur_per_mtok numeric, p_output_eur_per_mtok numeric,
  p_source text default 'sql', p_actor text default null, p_cache_write_eur_per_mtok numeric default null,
  p_cache_read_eur_per_mtok numeric default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_before jsonb; v_after jsonb; v_actor text := left(nullif(btrim(p_actor), ''), 80); begin
  if p_source is null or p_source not in ('sql','api','ai') then raise exception 'invalid source' using errcode = '22023'; end if;
  if p_model is null or (p_model <> '*' and p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$') then
    raise exception 'invalid model' using errcode = '22023';
  end if;
  if p_input_eur_per_mtok is null or p_output_eur_per_mtok is null or p_input_eur_per_mtok < 0 or p_output_eur_per_mtok < 0
     or p_input_eur_per_mtok > 10000 or p_output_eur_per_mtok > 10000
     or p_cache_write_eur_per_mtok < 0 or p_cache_write_eur_per_mtok > 10000
     or p_cache_read_eur_per_mtok < 0 or p_cache_read_eur_per_mtok > 10000 then
    raise exception 'invalid price' using errcode = '22023';
  end if;
  select jsonb_build_object('inputEurPerMTok', input_eur_per_mtok, 'outputEurPerMTok', output_eur_per_mtok,
      'cacheWriteEurPerMTok', cache_write_eur_per_mtok, 'cacheReadEurPerMTok', cache_read_eur_per_mtok) into v_before
    from public.ai_price_table where model = p_model for update;
  insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, cache_write_eur_per_mtok, cache_read_eur_per_mtok,
    updated_at, updated_by)
  values (p_model, p_input_eur_per_mtok, p_output_eur_per_mtok, p_cache_write_eur_per_mtok, p_cache_read_eur_per_mtok, now(), v_actor)
  on conflict (model) do update set input_eur_per_mtok = excluded.input_eur_per_mtok, output_eur_per_mtok = excluded.output_eur_per_mtok,
    cache_write_eur_per_mtok = coalesce(excluded.cache_write_eur_per_mtok, ai_price_table.cache_write_eur_per_mtok),
    cache_read_eur_per_mtok = coalesce(excluded.cache_read_eur_per_mtok, ai_price_table.cache_read_eur_per_mtok),
    updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  select jsonb_build_object('inputEurPerMTok', input_eur_per_mtok, 'outputEurPerMTok', output_eur_per_mtok,
      'cacheWriteEurPerMTok', cache_write_eur_per_mtok, 'cacheReadEurPerMTok', cache_read_eur_per_mtok) into v_after
    from public.ai_price_table where model = p_model;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (v_actor, p_source, 'ai_price.updated', case when v_before is null then null else v_before || jsonb_build_object('model', p_model) end,
    v_after || jsonb_build_object('model', p_model));
  return v_after || jsonb_build_object('model', p_model);
end $$;
revoke all on function public.set_ai_price_v1(text, numeric, numeric, text, text, numeric, numeric) from public, anon, authenticated;
grant execute on function public.set_ai_price_v1(text, numeric, numeric, text, text, numeric, numeric) to service_role;
