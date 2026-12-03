-- Küchen-Agent (Usta): cheaper model and a daily budget (docs/KUECHEN_AGENT.md "Kosten", docs/KI_VERBRAUCH.md). Owner's
-- word of 02.11.2026 after a test that cost about 0.90 EUR for a few questions ("viel zu viel"): yes to a cheaper model
-- and yes to a daily budget of 1 EUR for the agent.
--
-- * ai_price_table gains 'anthropic:claude-haiku-5-5', the agent's model from now on (AGENT_AI_MODEL in
--   apps/admin/wrangler.jsonc); without it its calls would be priced with the '*' row (5 / 25 EUR per 1 million
--   tokens, 50x the real price). List price of https://platform.claude.com/docs/en/about-claude/pricing, read
--   02.11.2026: 0.10 USD input and 0.50 USD output per 1 million tokens for prompts up to 100,000 tokens (the agent's
--   prompts are far below; above, 0.50 / 2.50). USD taken 1:1 as EUR, like 202611011501. Cached input is reported by
--   the Worker already weighted to the base input price (cache write 1.25x, cache read 0.1x), so one input price fits.
-- * tenant_kitchen_agent_settings.daily_budget_eur: the agent's budget per day (the restaurant's calendar day in its
--   time zone), default 1.00 EUR, so the restaurant switched on today (Köfteman) gets the owner's 1 EUR without a
--   separate data change. Platform-managed like the switch: set_kitchen_agent_daily_budget_v1 (service role / SQL
--   editor), audited in platform_audit_events ('kitchen_agent.daily_budget_set').
-- * kitchen_agent_budget_allows_v1: the guard the Worker asks before every model call of the agent: first the
--   restaurant's monthly AI budget (ai_budget_allows_v1, unchanged), then the agent's spend of today (feature 'agent'
--   in ai_usage_events) against its daily budget. Refused with reason 'daily_budget_exhausted' and a German message
--   ("Tagesbudget erreicht …") until the day ends. A call that already ran is always recorded (record_ai_usage_v1);
--   the guard refuses the next one, so concurrent questions can overshoot by those calls.
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, updated_by) values
  ('anthropic:claude-haiku-5-5', 0.10, 0.50, 'migration 202611022001')
on conflict (model) do nothing;

alter table public.tenant_kitchen_agent_settings
  add column daily_budget_eur numeric(10,2) not null default 1.00 check (daily_budget_eur >= 0 and daily_budget_eur <= 1000);
comment on column public.tenant_kitchen_agent_settings.daily_budget_eur is
  'The kitchen agent''s AI budget per calendar day of the restaurant (EUR). Written by set_kitchen_agent_daily_budget_v1 only.';

-- The agent's spend of the restaurant's current day: {"day" (YYYY-MM-DD), "usedTodayEur", "dailyBudgetEur",
-- "resetsAt" (end of the day)}; null for an unknown restaurant. Internal.
create function public.kitchen_agent_budget_day(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_to timestamptz; v_used numeric; v_budget numeric; begin
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  if v_tz is null then return null; end if;
  v_from := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_to := (date_trunc('day', now() at time zone v_tz) + interval '1 day') at time zone v_tz;
  select coalesce(sum(cost_eur), 0) into v_used from public.ai_usage_events
    where tenant_id = p_tenant_id and feature = 'agent' and occurred_at >= v_from and occurred_at < v_to;
  select daily_budget_eur into v_budget from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id;
  v_budget := coalesce(v_budget, 1.00);
  return jsonb_build_object('day', to_char(v_from at time zone v_tz, 'YYYY-MM-DD'), 'usedTodayEur', round(v_used, 2),
    'dailyBudgetEur', round(v_budget, 2), 'resetsAt', v_to);
end $$;
revoke all on function public.kitchen_agent_budget_day(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The agent's guard: the Worker asks this BEFORE every model call of the agent and calls nothing when "allowed" is
-- false. The answer of ai_budget_allows_v1 plus "usedTodayEur" and "dailyBudgetEur"; when the month allows but the
-- day is used up: reason 'daily_budget_exhausted', message "Tagesbudget erreicht …", resetsAt the end of the day.
-- Service role only.
-- ---------------------------------------------------------------------------------------------
create function public.kitchen_agent_budget_allows_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m jsonb; d jsonb; begin
  m := public.ai_budget_allows_v1(p_tenant_id);
  if not coalesce((m->>'allowed')::boolean, false) then return m; end if;
  d := public.kitchen_agent_budget_day(p_tenant_id);
  if d is null then
    return jsonb_build_object('allowed', false, 'reason', 'unknown_tenant', 'message', 'Diesen Betrieb gibt es nicht.');
  end if;
  if (d->>'usedTodayEur')::numeric >= (d->>'dailyBudgetEur')::numeric then
    return jsonb_build_object('allowed', false, 'reason', 'daily_budget_exhausted',
      'message', format('Tagesbudget erreicht: Usta hat heute %s von %s € verbraucht und ist bis morgen pausiert.',
        to_char((d->>'usedTodayEur')::numeric, 'FM999990.00'), to_char((d->>'dailyBudgetEur')::numeric, 'FM999990.00')),
      'usedEur', m->'usedEur', 'budgetEur', m->'budgetEur', 'usedTodayEur', d->'usedTodayEur', 'dailyBudgetEur', d->'dailyBudgetEur',
      'resetsAt', d->'resetsAt');
  end if;
  return m || jsonb_build_object('usedTodayEur', d->'usedTodayEur', 'dailyBudgetEur', d->'dailyBudgetEur');
end $$;
revoke all on function public.kitchen_agent_budget_allows_v1(uuid) from public, anon, authenticated;
grant execute on function public.kitchen_agent_budget_allows_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The operator's setting (service role or SQL editor): the agent's daily budget of a restaurant in EUR (0..1000, cent
-- precision; 0 pauses the agent). Keeps the switch and the roles as they are (a restaurant without a row gets one,
-- switched off). Audited in platform_audit_events ('kitchen_agent.daily_budget_set') with the previous and new value.
-- ---------------------------------------------------------------------------------------------
create function public.set_kitchen_agent_daily_budget_v1(p_tenant_id uuid, p_daily_budget_eur numeric, p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old public.tenant_kitchen_agent_settings; v_new public.tenant_kitchen_agent_settings; begin
  if p_actor is null or length(trim(p_actor)) not between 1 and 120 then
    raise exception 'Actor required' using errcode = '22023', hint = 'invalid_actor';
  end if;
  if p_daily_budget_eur is null or p_daily_budget_eur < 0 or p_daily_budget_eur > 1000 or p_daily_budget_eur <> round(p_daily_budget_eur, 2) then
    raise exception 'Invalid daily budget' using errcode = '22023', hint = 'invalid_budget';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  select * into v_old from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id for update;
  insert into public.tenant_kitchen_agent_settings(tenant_id, daily_budget_eur, updated_at, updated_by)
  values (p_tenant_id, round(p_daily_budget_eur, 2), now(), trim(p_actor))
  on conflict (tenant_id) do update set daily_budget_eur = excluded.daily_budget_eur, updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into v_new;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (trim(p_actor), 'sql', 'kitchen_agent.daily_budget_set',
    case when v_old.tenant_id is null then null else jsonb_build_object('tenantId', p_tenant_id, 'dailyBudgetEur', v_old.daily_budget_eur) end,
    jsonb_build_object('tenantId', p_tenant_id, 'dailyBudgetEur', v_new.daily_budget_eur));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', v_new.enabled, 'releasedRoles', to_jsonb(v_new.released_roles),
    'dailyBudgetEur', v_new.daily_budget_eur);
end $$;
revoke all on function public.set_kitchen_agent_daily_budget_v1(uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.set_kitchen_agent_daily_budget_v1(uuid, numeric, text) to service_role;
