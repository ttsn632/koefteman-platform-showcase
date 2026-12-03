-- AI cost of the banner image (docs/KI_VERBRAUCH.md, docs/MENU_BANNER.md "KI-Bild"). Owner's decision of 04.11.2026 on the
-- banner plan: OpenAI draws only the image area of a menu banner from the restaurant's own product photos; the spend sits
-- inside the restaurant's monthly AI budget (30 EUR) with its own day cap of 3 EUR and at most 10 images per day, plus a
-- 20 USD budget the owner sets on the OpenAI project as the last fuse.
--
-- * ai_usage_events and record_ai_usage_v1 accept the feature 'banner.photo' (one row per OpenAI images/edits call).
--   record_ai_usage_v1 keeps its signature, grants and behaviour; only the list of features grows.
-- * ai_price_table gets the two image models of the banner (developers.openai.com/api/docs/pricing, read 04.11.2026; USD
--   taken 1:1 as EUR like 202611011501). Every input token is priced at the image-input rate (text input is cheaper, so a
--   call is never undercounted); no cache prices (the images API reports none):
--     openai:gpt-image-2.5-sunburst-2026-09-08   input 8, output 30 EUR per 1 million tokens (the pinned snapshot)
--     openai:gpt-image-1.5                        input 8, output 32 EUR per 1 million tokens (the documented fallback)
-- The day cap (3 EUR, 10 images) and the guard come with the table of the generated images in 202611032602.
-- Explicit grants on every new or replaced function (docs/DATA_API_GRANTS.md).

alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo'));

insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, updated_by) values
  ('openai:gpt-image-2.5-sunburst-2026-09-08', 8, 30, 'migration 202611032601'),
  ('openai:gpt-image-1.5', 8, 32, 'migration 202611032601')
on conflict (model) do update set input_eur_per_mtok = excluded.input_eur_per_mtok, output_eur_per_mtok = excluded.output_eur_per_mtok,
  updated_at = now(), updated_by = excluded.updated_by;

-- As in 202611031301, with the feature 'banner.photo'.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo') then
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
