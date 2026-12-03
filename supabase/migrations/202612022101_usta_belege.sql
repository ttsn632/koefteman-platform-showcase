-- Usta-Ausbau, Stufe 1: Belege im Chat (docs/USTA_BELEGE.md). Owner's words of 02.12.2026: "was kann denn usta alles?
-- ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc." A photo or PDF attached in Usta's chat (admin
-- and the app "Usta") becomes a Beleg exactly as an upload in Belege does (the Worker's upload path, register_accounting_
-- document_v1, the receipt AI behind DOCUMENT_AI_PROVIDER); Usta shows what was read on a card, and the owner or an
-- admin confirms it there (approve_accounting_document_v1 under their own login, source ai) or corrects it first
-- (update_accounting_document_v1). Nothing is sent to Lexware without a further click of that person. Questions about
-- receipts ("was hat Le Patron diesen Monat gekostet?") are answered from sums, never from documents.
--
-- * usta_areas + 'documents' (label Belege, after Statistiken); usta_role_matrix: owner and admin 'propose' (the card
--   is a proposal the person confirms), nobody else. Every restaurant gets its row switched OFF (also through the
--   existing trigger for new restaurants); switching stays set_usta_area_v1 on the owner's word. This migration
--   switches nothing on.
-- * usta_belege_access_v1(tenant): the caller's gate for the area (as usta_sortiment_access_v1), under the caller's JWT.
-- * usta_receipt_totals_v1(tenant, from, to, group_by, supplier, category): sums of the restaurant's receipts in a period
--   (count, gross, VAT, net; open/approved/sent counts), optionally grouped by supplier, category or month and narrowed
--   to one supplier or category. Only bookkeeping receipts (invoice, till receipt, credit note, open kind or none yet),
--   never letters, other documents, sensitive or rejected ones, never the Z-Berichte from HelloCash (income, not cost).
--   Never a file, a path, a text, an id or who uploaded it.
-- * usta_receipt_latest_v1(tenant, limit, supplier): the newest such receipts as lines (date, supplier, amounts,
--   category, kind, status), at most 20; no id, file name, path or text.
-- * ai_usage_events and record_ai_usage_v1 accept the feature 'agent.belege' (Usta's answers about receipts; signature,
--   grants and behaviour unchanged, only the list of features grows).
-- Both reads need 'read' in the area (usta_area_role: Usta on for the restaurant, area on, role released), run under the
-- caller's JWT and are read-only. Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- The area and its rows in the matrix
-- ---------------------------------------------------------------------------------------------
insert into public.usta_areas(area, label, sort_order) values ('documents', 'Belege', 8);
insert into public.usta_role_matrix(area, role, access) values ('documents', 'owner', 'propose'), ('documents', 'admin', 'propose');
-- Every restaurant: the new row, off (the trigger tenants_seed_usta_areas covers restaurants created later).
insert into public.tenant_usta_areas(tenant_id, area, updated_by)
select t.id, 'documents', 'migration 202612022101 (Belege, off)' from public.tenants t
on conflict (tenant_id, area) do nothing;

-- ---------------------------------------------------------------------------------------------
-- The caller's gate (Worker: status, upload and chat)
-- ---------------------------------------------------------------------------------------------
create function public.usta_belege_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'documents', auth.uid()) as v) s $$;
revoke all on function public.usta_belege_access_v1(uuid) from public, anon;
grant execute on function public.usta_belege_access_v1(uuid) to authenticated;
comment on function public.usta_belege_access_v1(uuid) is
  'Usta in Belege: whether it is on for the caller (Usta on, area documents on, role released). Read-only.';

-- ---------------------------------------------------------------------------------------------
-- Read-only sums for Usta's answers
-- ---------------------------------------------------------------------------------------------
-- The receipts Usta counts: bookkeeping receipts of the restaurant (kind invoice, receipt, credit note, open or none yet),
-- not rejected, not sensitive, not a Z-Bericht from HelloCash. Their day: the document date, else the day of upload
-- (Berlin). Internal.
create function public.usta_receipt_rows(p_tenant_id uuid) returns table(
  day date, dated boolean, supplier text, category text, document_type text, status text, total_cents bigint, vat_cents bigint, currency text, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(d.document_date, (d.created_at at time zone 'Europe/Berlin')::date), d.document_date is not null,
    d.supplier_name, d.category, d.document_type, d.status, d.total_cents, d.vat_cents, d.currency, d.created_at
  from public.accounting_documents d
  where d.tenant_id = p_tenant_id and d.status <> 'rejected' and not d.sensitive and d.source <> 'hellocash'
    and (d.document_type is null or d.document_type in ('invoice', 'receipt', 'credit_note', 'receipt_unspecified')) $$;
revoke all on function public.usta_receipt_rows(uuid) from public, anon, authenticated;

-- A name filter as a LIKE pattern: the text anywhere, case ignored, its own % and _ taken literally.
create function public.usta_receipt_pattern(p_text text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select '%' || replace(replace(replace(btrim(p_text), '\', '\\'), '%', '\%'), '_', '\_') || '%' $$;
revoke all on function public.usta_receipt_pattern(text) from public, anon, authenticated;

-- The receipts of a period (days, both included), narrowed to a supplier (name contains it) and a category (case
-- ignored). Internal.
create function public.usta_receipt_pick(p_tenant_id uuid, p_from date, p_to date, p_supplier text, p_category text) returns table(
  day date, dated boolean, supplier text, category text, status text, total_cents bigint, vat_cents bigint, currency text)
language sql stable security definer set search_path = public, pg_temp as $$
  select r.day, r.dated, r.supplier, r.category, r.status, r.total_cents, r.vat_cents, r.currency
  from public.usta_receipt_rows(p_tenant_id) r
  where r.day between p_from and p_to
    and (p_supplier is null or r.supplier ilike public.usta_receipt_pattern(p_supplier))
    and (p_category is null or lower(r.category) = lower(p_category)) $$;
revoke all on function public.usta_receipt_pick(uuid, date, date, text, text) from public, anon, authenticated;

-- Sums of the receipts from p_from to p_to (days, both included, at most 731 days): count, gross (totalCents), VAT,
-- net (gross minus VAT where both are known), how many are still to be checked, approved or sent, how many have no
-- amount or no document date; p_group_by none | supplier | category | month: the groups (supplier and category: the 15
-- largest by gross, the rest summed as "rest"; month: every month in order). p_supplier: only suppliers whose name
-- contains it; p_category: only this category (case ignored). Only EUR is summed; other currencies are counted.
create function public.usta_receipt_totals_v1(p_tenant_id uuid, p_from date, p_to date, p_group_by text default 'none',
  p_supplier text default null, p_category text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_supplier text := nullif(btrim(p_supplier), ''); v_category text := nullif(btrim(p_category), ''); v_result jsonb; v_groups jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'documents', 'read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then
    raise exception 'A period of at most two years is needed' using errcode = '22023', hint = 'invalid_period';
  end if;
  if coalesce(p_group_by, '') not in ('none', 'supplier', 'category', 'month') then
    raise exception 'Unknown grouping' using errcode = '22023', hint = 'invalid_group';
  end if;
  if length(v_supplier) > 200 or length(v_category) > 60 then
    raise exception 'Filter too long' using errcode = '22023', hint = 'invalid_filter';
  end if;
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'groupBy', p_group_by, 'supplier', v_supplier, 'category', v_category,
    'count', count(*),
    'totalCents', coalesce(sum(total_cents) filter (where currency = 'EUR'), 0),
    'vatCents', coalesce(sum(vat_cents) filter (where currency = 'EUR'), 0),
    'netCents', coalesce(sum(total_cents - vat_cents) filter (where currency = 'EUR' and total_cents is not null and vat_cents is not null), 0),
    'withoutAmount', count(*) filter (where total_cents is null),
    'withoutVat', count(*) filter (where total_cents is not null and vat_cents is null),
    'withoutDate', count(*) filter (where not dated),
    'otherCurrency', count(*) filter (where currency <> 'EUR'),
    'toCheck', count(*) filter (where status = 'review'),
    'approved', count(*) filter (where status = 'approved'),
    'sent', count(*) filter (where status = 'sent'),
    'suppliers', count(distinct lower(supplier)))
  into v_result from public.usta_receipt_pick(p_tenant_id, p_from, p_to, v_supplier, v_category);
  if p_group_by = 'month' then
    select coalesce(jsonb_agg(jsonb_build_object('key', m, 'count', n, 'totalCents', t, 'vatCents', v) order by m), '[]'::jsonb) into v_groups
    from (select to_char(day, 'YYYY-MM') m, count(*) n, coalesce(sum(total_cents) filter (where currency = 'EUR'), 0) t,
      coalesce(sum(vat_cents) filter (where currency = 'EUR'), 0) v
      from public.usta_receipt_pick(p_tenant_id, p_from, p_to, v_supplier, v_category) group by 1) g;
  elsif p_group_by in ('supplier', 'category') then
    with g as (
      select case when p_group_by = 'supplier' then coalesce(min(supplier), '(ohne Lieferant)') else coalesce(min(category), '(ohne Kategorie)') end as k,
        count(*) n, coalesce(sum(total_cents) filter (where currency = 'EUR'), 0) t, coalesce(sum(vat_cents) filter (where currency = 'EUR'), 0) v
      from public.usta_receipt_pick(p_tenant_id, p_from, p_to, v_supplier, v_category) group by lower(case when p_group_by = 'supplier' then supplier else category end)),
    ranked as (select g.*, row_number() over (order by t desc, k) as rn from g)
    select coalesce(jsonb_agg(jsonb_build_object('key', k, 'count', n, 'totalCents', t, 'vatCents', v) order by rn) filter (where rn <= 15), '[]'::jsonb)
      || case when count(*) filter (where rn > 15) > 0 then jsonb_build_array(jsonb_build_object('key', 'rest', 'groups', count(*) filter (where rn > 15),
        'count', sum(n) filter (where rn > 15), 'totalCents', sum(t) filter (where rn > 15), 'vatCents', sum(v) filter (where rn > 15))) else '[]'::jsonb end
    into v_groups from ranked;
  end if;
  return v_result || case when v_groups is null then '{}'::jsonb else jsonb_build_object('groups', v_groups) end;
end $$;
revoke all on function public.usta_receipt_totals_v1(uuid, date, date, text, text, text) from public, anon;
grant execute on function public.usta_receipt_totals_v1(uuid, date, date, text, text, text) to authenticated;
comment on function public.usta_receipt_totals_v1(uuid, date, date, text, text, text) is
  'Usta in Belege: sums of the receipts of a period, optionally grouped and filtered. Read-only; no file, text or id.';

-- The newest receipts (by their day, then upload) as lines: day, whether that is the document date, supplier, gross,
-- VAT, currency, category, kind and status. At most 20 (default 10); p_supplier as in usta_receipt_totals_v1.
create function public.usta_receipt_latest_v1(p_tenant_id uuid, p_limit integer default 10, p_supplier text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_supplier text := nullif(btrim(p_supplier), ''); begin
  perform public.usta_area_role(p_tenant_id, 'documents', 'read');
  if p_limit is null or p_limit not between 1 and 20 then
    raise exception 'Between 1 and 20 receipts' using errcode = '22023', hint = 'invalid_limit';
  end if;
  if length(v_supplier) > 200 then raise exception 'Filter too long' using errcode = '22023', hint = 'invalid_filter'; end if;
  return (select jsonb_build_object('receipts', coalesce(jsonb_agg(jsonb_build_object('day', day, 'dated', dated, 'supplier', supplier,
      'totalCents', total_cents, 'vatCents', vat_cents, 'currency', currency, 'category', category, 'documentType', document_type, 'status', status)
      order by day desc, created_at desc), '[]'::jsonb))
    from (select * from public.usta_receipt_rows(p_tenant_id) r
      where v_supplier is null or r.supplier ilike public.usta_receipt_pattern(v_supplier)
      order by r.day desc, r.created_at desc limit p_limit) x);
end $$;
revoke all on function public.usta_receipt_latest_v1(uuid, integer, text) from public, anon;
grant execute on function public.usta_receipt_latest_v1(uuid, integer, text) to authenticated;
comment on function public.usta_receipt_latest_v1(uuid, integer, text) is
  'Usta in Belege: the newest receipts as lines (day, supplier, amounts, category, kind, status). Read-only; no file, text or id.';

-- ---------------------------------------------------------------------------------------------
-- AI metering: Usta's questions in Belege as their own feature (docs/KI_VERBRAUCH.md)
-- ---------------------------------------------------------------------------------------------
-- 'agent.belege': the model calls of Usta's answers about receipts. It is an 'agent.*' feature, so it counts against the
-- restaurant's month and Usta's one daily budget like the other areas. Reading a receipt stays 'receipt'.
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege'));

-- As in 202611032601, with the feature 'agent.belege'.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege') then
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
