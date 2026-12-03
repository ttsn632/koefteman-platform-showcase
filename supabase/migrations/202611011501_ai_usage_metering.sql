-- AI usage metering per restaurant (docs/KI_VERBRAUCH.md), stage 1 of the AI cost control: every model call on Google
-- Vertex AI stores its tokens, priced in EUR from a platform price table, against a monthly budget per restaurant
-- (default 30 EUR). At 100 % the restaurant's AI pauses until the month ends (in the restaurant's timezone) or an owner
-- raises the budget. The pause is backend policy: callers ask ai_budget_allows_v1 BEFORE each model call.
--
--   ai_price_table      model -> EUR per 1 million input/output tokens; the row '*' prices any model without its own
--                       row (conservative), so an unknown model never runs for free. Platform only (service role).
--   tenant_ai_budgets   monthly budget per restaurant; no row means 30 EUR.
--   ai_usage_events     one row per model call: tokens, cost in EUR (priced when recorded), feature, request id.
--
-- Interfaces (p_source 'admin_ui' | 'api' | 'ai' for members, 'sql' | 'api' | 'ai' for the platform):
--   ai_budget_allows_v1     the guard before every model call (service role)
--   record_ai_usage_v1      store one call's tokens after it (service role); idempotent per request id
--   get_ai_usage_month_v1   owners/admins: used, budget, paused for the current month ("12 von 30 €")
--   set_ai_budget_v1        owners only: set the monthly budget; audited ('ai.budget_changed')
--   set_ai_price_v1         platform: set a model's price; audited in platform_audit_events

create table public.ai_price_table (
  model text primary key check (model = '*' or model ~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$'),
  input_eur_per_mtok numeric(12,4) not null check (input_eur_per_mtok >= 0),
  output_eur_per_mtok numeric(12,4) not null check (output_eur_per_mtok >= 0),
  updated_at timestamptz not null default now(),
  updated_by text
);
-- List prices (USD) taken 1:1 as EUR, so the conversion never makes a call look cheaper than it is. Verify against the
-- current Vertex AI price list before switching a model on; change them with set_ai_price_v1, never by hand.
insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, updated_by) values
  ('vertex:gemini-embedding-001', 0.15, 0, 'migration 202611011501'),
  ('*', 5, 25, 'migration 202611011501');
alter table public.ai_price_table enable row level security;
revoke all on table public.ai_price_table from public, anon, authenticated, service_role;
grant select on table public.ai_price_table to service_role;

create table public.tenant_ai_budgets (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  monthly_budget_eur numeric(10,2) not null check (monthly_budget_eur >= 0 and monthly_budget_eur <= 10000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_source text not null check (updated_source in ('admin_ui','api','ai'))
);
alter table public.tenant_ai_budgets enable row level security;
revoke all on table public.tenant_ai_budgets from public, anon, authenticated, service_role;
grant select on table public.tenant_ai_budgets to authenticated, service_role;
create policy tenant_ai_budgets_select_manager on public.tenant_ai_budgets for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

create table public.ai_usage_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  occurred_at timestamptz not null default now(),
  feature text not null check (feature in ('embedding','chat')),
  model text not null check (model ~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$'),
  -- The price row used ('*' when the model had none) and the cost at that price.
  priced_as text not null,
  input_tokens integer not null check (input_tokens >= 0),
  output_tokens integer not null check (output_tokens >= 0),
  cost_eur numeric(14,6) not null check (cost_eur >= 0),
  -- Caller's id for the call (a retried record is stored once); never content.
  request_id text check (request_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
  unique (tenant_id, request_id)
);
create index ai_usage_events_tenant_time_idx on public.ai_usage_events(tenant_id, occurred_at desc);
alter table public.ai_usage_events enable row level security;
-- Reading only (owners/admins of the restaurant); every row comes from record_ai_usage_v1.
revoke all on table public.ai_usage_events from public, anon, authenticated, service_role;
grant select on table public.ai_usage_events to authenticated, service_role;
create policy ai_usage_events_select_manager on public.ai_usage_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- Default monthly budget of a restaurant without its own row (owner decision 31.10.2026).
create function public.ai_default_budget_eur() returns numeric language sql immutable as $$ select 30.00::numeric $$;
revoke all on function public.ai_default_budget_eur() from public, anon, authenticated;

-- The restaurant's budget month at p_at in its timezone: {from, to} as timestamptz, null for an unknown restaurant.
create function public.ai_budget_month(p_tenant_id uuid, p_at timestamptz default now(), out month_start timestamptz,
  out month_end timestamptz, out tz text)
language sql stable security definer set search_path = public, pg_temp as $$
  select date_trunc('month', p_at at time zone z) at time zone z,
         (date_trunc('month', p_at at time zone z) + interval '1 month') at time zone z, z
  from (select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') z from public.tenants t where t.id = p_tenant_id) s;
$$;
revoke all on function public.ai_budget_month(uuid, timestamptz) from public, anon, authenticated;

-- Budget state of the current month: {"month" (YYYY-MM), "usedEur", "budgetEur", "remainingEur", "paused",
-- "resetsAt", "active"}; null for an unknown restaurant. Paused: used >= budget (a budget of 0 pauses at once).
create function public.ai_budget_state(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m record; v_used numeric; v_budget numeric; v_active boolean; begin
  select is_active into v_active from public.tenants where id = p_tenant_id;
  if v_active is null then return null; end if;
  select * into m from public.ai_budget_month(p_tenant_id);
  select coalesce(sum(cost_eur), 0) into v_used from public.ai_usage_events
    where tenant_id = p_tenant_id and occurred_at >= m.month_start and occurred_at < m.month_end;
  select monthly_budget_eur into v_budget from public.tenant_ai_budgets where tenant_id = p_tenant_id;
  v_budget := coalesce(v_budget, public.ai_default_budget_eur());
  return jsonb_build_object('month', to_char(m.month_start at time zone m.tz, 'YYYY-MM'),
    'usedEur', round(v_used, 2), 'budgetEur', round(v_budget, 2), 'remainingEur', round(greatest(v_budget - v_used, 0), 2),
    'paused', v_used >= v_budget, 'resetsAt', m.month_end, 'active', v_active);
end $$;
revoke all on function public.ai_budget_state(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The guard: callers ask this BEFORE every model call and call nothing when "allowed" is false.
-- {"allowed", "reason" (null | 'budget_exhausted' | 'tenant_suspended' | 'unknown_tenant'), "message" (German, for
-- the admin), "usedEur", "budgetEur", "resetsAt"}. Service role only.
-- ---------------------------------------------------------------------------------------------
create function public.ai_budget_allows_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s jsonb; begin
  s := public.ai_budget_state(p_tenant_id);
  if s is null then
    return jsonb_build_object('allowed', false, 'reason', 'unknown_tenant', 'message', 'Diesen Betrieb gibt es nicht.');
  end if;
  if not (s->>'active')::boolean then
    return jsonb_build_object('allowed', false, 'reason', 'tenant_suspended', 'message', 'Der Betrieb ist gesperrt; der KI-Agent ist pausiert.',
      'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'resetsAt', s->'resetsAt');
  end if;
  if (s->>'paused')::boolean then
    return jsonb_build_object('allowed', false, 'reason', 'budget_exhausted',
      'message', format('Das KI-Budget für diesen Monat ist aufgebraucht (%s von %s €). Der KI-Agent ist pausiert, bis der Monat endet oder der Inhaber das Budget erhöht.',
        to_char((s->>'usedEur')::numeric, 'FM999990.00'), to_char((s->>'budgetEur')::numeric, 'FM999990.00')),
      'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'resetsAt', s->'resetsAt');
  end if;
  return jsonb_build_object('allowed', true, 'reason', null, 'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'resetsAt', s->'resetsAt');
end $$;
revoke all on function public.ai_budget_allows_v1(uuid) from public, anon, authenticated;
grant execute on function public.ai_budget_allows_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Records one model call after it ran, priced from ai_price_table (the model's row, else '*'). A call that already
-- happened is always stored, even past the budget; the guard refuses the next one. A repeated p_request_id for the
-- same restaurant stores nothing ("recorded": false). Returns {"recorded", "costEur", "usedEur", "budgetEur", "paused"}.
-- Service role only.
-- ---------------------------------------------------------------------------------------------
create function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat') then raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature'; end if;
  if p_model is null or p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$' then
    raise exception 'Invalid model' using errcode = '22023', hint = 'invalid_model';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or coalesce(p_output_tokens, 0) < 0 then
    raise exception 'Invalid token count' using errcode = '22023', hint = 'invalid_tokens';
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'Invalid request id' using errcode = '22023', hint = 'invalid_request_id';
  end if;
  select * into v_price from public.ai_price_table where model = p_model;
  if v_price.model is null then select * into v_price from public.ai_price_table where model = '*'; end if;
  if v_price.model is null then raise exception 'No price for this model' using errcode = 'P0002', hint = 'no_price'; end if;
  v_cost := (p_input_tokens::numeric * v_price.input_eur_per_mtok + coalesce(p_output_tokens, 0)::numeric * v_price.output_eur_per_mtok) / 1000000;
  insert into public.ai_usage_events(tenant_id, feature, model, priced_as, input_tokens, output_tokens, cost_eur, request_id)
  values (p_tenant_id, p_feature, p_model, v_price.model, p_input_tokens, coalesce(p_output_tokens, 0), v_cost, p_request_id)
  on conflict (tenant_id, request_id) do nothing returning id into v_id;
  s := public.ai_budget_state(p_tenant_id);
  return jsonb_build_object('recorded', v_id is not null, 'costEur', case when v_id is null then 0 else round(v_cost, 6) end,
    'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'paused', s->'paused');
end $$;
revoke all on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text) from public, anon, authenticated;
grant execute on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Owners and admins (suspended restaurants included, like the other read gates): the current month for the agents
-- page ("12 von 30 €"). The state of ai_budget_state plus "byFeature": [{"feature", "calls", "inputTokens",
-- "outputTokens", "costEur"}] and "canChangeBudget" (the caller is an owner).
-- ---------------------------------------------------------------------------------------------
create function public.get_ai_usage_month_v1(p_tenant_id uuid) returns jsonb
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
        'outputTokens', output_tokens, 'costEur', round(cost, 2)) order by feature)
      from (select feature, count(*) calls, sum(input_tokens) input_tokens, sum(output_tokens) output_tokens, sum(cost_eur) cost
            from public.ai_usage_events where tenant_id = p_tenant_id and occurred_at >= m.month_start and occurred_at < m.month_end
            group by feature) f), '[]'::jsonb));
end $$;
revoke all on function public.get_ai_usage_month_v1(uuid) from public, anon;
grant execute on function public.get_ai_usage_month_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Owners only (of an active restaurant): set the monthly budget in EUR (0..10000, cent precision). Raising it above
-- this month's usage lifts the pause at once. Audited in tenant_admin_audit_events ('ai.budget_changed') when the
-- value changes. Returns get_ai_usage_month_v1.
-- ---------------------------------------------------------------------------------------------
create function public.set_ai_budget_v1(p_tenant_id uuid, p_budget_eur numeric, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev numeric; v_new numeric; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if v_role <> 'owner' then raise exception 'Only owners may change the AI budget' using errcode = '42501', hint = 'owner_role'; end if;
  if p_budget_eur is null or p_budget_eur < 0 or p_budget_eur > 10000 or p_budget_eur <> round(p_budget_eur, 2) then
    raise exception 'Invalid budget' using errcode = '22023', hint = 'invalid_budget';
  end if;
  v_new := round(p_budget_eur, 2);
  perform pg_advisory_xact_lock(hashtextextended('tenant_ai_budgets:' || p_tenant_id::text, 0));
  select monthly_budget_eur into v_prev from public.tenant_ai_budgets where tenant_id = p_tenant_id;
  insert into public.tenant_ai_budgets(tenant_id, monthly_budget_eur, updated_at, updated_by, updated_source)
  values (p_tenant_id, v_new, now(), auth.uid(), p_source)
  on conflict (tenant_id) do update set monthly_budget_eur = excluded.monthly_budget_eur, updated_at = excluded.updated_at,
    updated_by = excluded.updated_by, updated_source = excluded.updated_source;
  v_prev := coalesce(v_prev, public.ai_default_budget_eur());
  if v_prev <> v_new then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'ai.budget_changed', p_tenant_id::text,
      jsonb_build_object('monthlyBudgetEur', round(v_prev, 2)), jsonb_build_object('monthlyBudgetEur', v_new));
  end if;
  return public.get_ai_usage_month_v1(p_tenant_id);
end $$;
revoke all on function public.set_ai_budget_v1(uuid, numeric, text) from public, anon;
grant execute on function public.set_ai_budget_v1(uuid, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Platform: set the price of a model (or '*') in EUR per 1 million tokens. Applies to calls recorded from now on;
-- stored events keep their cost. Audited in platform_audit_events ('ai_price.updated'). Service role only.
-- ---------------------------------------------------------------------------------------------
create function public.set_ai_price_v1(p_model text, p_input_eur_per_mtok numeric, p_output_eur_per_mtok numeric,
  p_source text default 'sql', p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_before jsonb; v_after jsonb; v_actor text := left(nullif(btrim(p_actor), ''), 80); begin
  if p_source is null or p_source not in ('sql','api','ai') then raise exception 'invalid source' using errcode = '22023'; end if;
  if p_model is null or (p_model <> '*' and p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$') then
    raise exception 'invalid model' using errcode = '22023';
  end if;
  if p_input_eur_per_mtok is null or p_output_eur_per_mtok is null or p_input_eur_per_mtok < 0 or p_output_eur_per_mtok < 0
     or p_input_eur_per_mtok > 10000 or p_output_eur_per_mtok > 10000 then
    raise exception 'invalid price' using errcode = '22023';
  end if;
  select jsonb_build_object('inputEurPerMTok', input_eur_per_mtok, 'outputEurPerMTok', output_eur_per_mtok) into v_before
    from public.ai_price_table where model = p_model for update;
  insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, updated_at, updated_by)
  values (p_model, p_input_eur_per_mtok, p_output_eur_per_mtok, now(), v_actor)
  on conflict (model) do update set input_eur_per_mtok = excluded.input_eur_per_mtok, output_eur_per_mtok = excluded.output_eur_per_mtok,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  select jsonb_build_object('inputEurPerMTok', input_eur_per_mtok, 'outputEurPerMTok', output_eur_per_mtok) into v_after
    from public.ai_price_table where model = p_model;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (v_actor, p_source, 'ai_price.updated', case when v_before is null then null else v_before || jsonb_build_object('model', p_model) end,
    v_after || jsonb_build_object('model', p_model));
  return v_after || jsonb_build_object('model', p_model);
end $$;
revoke all on function public.set_ai_price_v1(text, numeric, numeric, text, text) from public, anon, authenticated;
grant execute on function public.set_ai_price_v1(text, numeric, numeric, text, text) to service_role;
