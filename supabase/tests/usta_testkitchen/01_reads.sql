-- The read models Usta calls, as the Testküche's owner (a synthetic user), one JSON document per line with a label.
insert into auth.users(id, email, created_at) values ('7e570000-0000-4000-8001-000000000001', 'owner@testkueche.example.com', now())
  on conflict do nothing;
insert into public.tenant_users(tenant_id, user_id, role) values ('7e570000-0000-4000-8000-000000000001', '7e570000-0000-4000-8001-000000000001', 'owner')
  on conflict do nothing;
select set_config('request.jwt.claim.sub', '7e570000-0000-4000-8001-000000000001', false);
select set_config('request.jwt.claims', '{"sub":"7e570000-0000-4000-8001-000000000001","role":"authenticated"}', false);
set role authenticated;
\o /dev/null
select 1;
\o
\pset tuples_only on
\pset format unaligned
select 'sortiment ' || public.usta_sortiment_read_v1('7e570000-0000-4000-8000-000000000001')::text;
select 'basis ' || public.usta_price_basis_v1('7e570000-0000-4000-8000-000000000001')::text;
-- Every order by the number the database gave it, at most 10 per read (as read_orders).
select 'numbers ' || public.kitchen_agent_orders_v1('7e570000-0000-4000-8000-000000000001', (select array_agg(n) from (select order_number n from public.orders
  where tenant_id = '7e570000-0000-4000-8000-000000000001' order by created_at limit 10) x), 30)::text;
select 'older ' || public.kitchen_agent_orders_v1('7e570000-0000-4000-8000-000000000001', (select array_agg(n) from (select order_number n from public.orders
  where tenant_id = '7e570000-0000-4000-8000-000000000001' order by created_at offset 10) x), 30)::text;
select 'day ' || public.kitchen_agent_orders_of_day_v1('7e570000-0000-4000-8000-000000000001', '2026-11-03', 30)::text;
select 'overview ' || public.kitchen_agent_day_overview_v1('7e570000-0000-4000-8000-000000000001', '2026-11-02')::text;
reset role;
-- The prices the eval runner shows its cost with (packages/agents/evals/prices.json), as the database holds them.
select 'prices ' || jsonb_object_agg(model, jsonb_build_object('input', input_eur_per_mtok, 'output', output_eur_per_mtok,
  'cacheWrite', cache_write_eur_per_mtok, 'cacheRead', cache_read_eur_per_mtok))::text
  from public.ai_price_table where model like 'anthropic:%' or model like 'vertex:claude-%';
