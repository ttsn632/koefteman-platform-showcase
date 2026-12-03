-- Usta on Claude on Vertex AI in the EU (docs/KUECHEN_AGENT.md "Schalter"): the owner's word of 18.11.2026, "kannst du
-- usta umstellen?", Claude Haiku 5.5 on Vertex AI in the EU multi-region `eu` instead of the Anthropic API. The Worker
-- bills a call on Vertex as 'vertex:<model>' (packages/agents/src/vertex.ts); without its own row it would be priced with
-- the '*' row (5 / 25 EUR per 1 million tokens, 50x the real price) and Usta's 1 EUR day would end after a few questions.
-- * ai_price_table gains the two models of the agents on Vertex: claude-haiku-5-5 (AGENT_AI_MODEL, Usta's questions) and
--   claude-sonnet-5-5 (AGENT_IMPORT_MODEL, a menu from a photo or PDF). Google's price list for partner models,
--   https://cloud.google.com/model-garden/partner-models/pricing, tab "EU Multi-Region (EU)", read 18.11.2026 (USD
--   taken 1:1 as EUR, like 202611011501), per 1 million tokens, prompts up to 100,000 tokens (Usta's are far below):
--     Claude Haiku 5.5   input 0.11, output 0.55, 5-minute cache write 0.1375, cache hit 0.011
--     Claude Sonnet 5.5  input 2.20, output 11,   5-minute cache write 2.75,   cache hit 0.11
--   The EU multi-region costs 10 % more than Google's global endpoint (and the Anthropic API rows of 202611031301);
--   only `eu` keeps the processing inside the EU, so only its price is recorded.
-- * The Wissenskern's chat (docs/WISSENSKERN.md) bills 'vertex:<KNOWLEDGE_CHAT_MODEL>' in the same EU multi-region; with
--   claude-sonnet-5-5 it is priced with its own row from now on instead of '*'.
-- * Nothing else changes: the 'anthropic:…' rows stay for the switch back (AGENT_AI_PROVIDER=anthropic), and the budget
--   functions, the daily budget and the per-restaurant switches are untouched.
-- Change a price later with set_ai_price_v1, never by hand.
insert into public.ai_price_table(model, input_eur_per_mtok, output_eur_per_mtok, cache_write_eur_per_mtok, cache_read_eur_per_mtok, updated_by) values
  ('vertex:claude-haiku-5-5', 0.11, 0.55, 0.1375, 0.011, 'migration 202611182001'),
  ('vertex:claude-sonnet-5-5', 2.20, 11, 2.75, 0.11, 'migration 202611182001')
on conflict (model) do update set input_eur_per_mtok = excluded.input_eur_per_mtok, output_eur_per_mtok = excluded.output_eur_per_mtok,
  cache_write_eur_per_mtok = excluded.cache_write_eur_per_mtok, cache_read_eur_per_mtok = excluded.cache_read_eur_per_mtok,
  updated_at = now(), updated_by = excluded.updated_by;
