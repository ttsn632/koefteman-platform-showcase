-- Receipt reading is metered like the Vertex AI calls (docs/BELEGE.md "KI-Verbrauch", docs/KI_VERBRAUCH.md): the admin
-- Worker asks ai_budget_allows_v1 before a receipt goes to Claude through the Anthropic API (the owner's exception for
-- receipts only, 01.11.2026) and records the billed tokens afterwards with feature 'receipt' and model
-- 'anthropic:<model id>'. This adds 'receipt' to the features and list prices for the receipt models; nothing else
-- changes (same RPC signature and grants).

alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check check (feature in ('embedding','chat','receipt'));

-- Anthropic list prices (USD per 1 million tokens) taken 1:1 as EUR, like 202611011501. Verify against the current
-- Anthropic price list before switching the receipt reading on; change them with set_ai_price_v1, never by hand.
insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, updated_by) values
  ('anthropic:claude-sonnet-5-5', 2, 10, 'migration 202611012201'),
  ('anthropic:claude-opus-5-5', 4, 20, 'migration 202611012201')
on conflict (model) do nothing;

-- As in 202611011501, with 'receipt' among the features.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt') then raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature'; end if;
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
