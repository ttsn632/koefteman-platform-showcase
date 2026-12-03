-- Usta-Testküche: learning from operation (docs/USTA_TESTKUECHE.md "Lernen aus dem Betrieb"). Owner's word of
-- 03.11.2026: "collect failed real Usta conversations pseudonymised (without customer data) as candidates for new test
-- cases; added to the catalogue after review".
--
-- * usta_eval_candidates: one failed Usta answer (an error, model_refused, the budget at most once per business and day,
--   proposals the checks left out, rows of a table not taken over). Holds the request text and the last turns
--   only after the Worker ran them through the pseudonymisation layer and a scrub of names, phone numbers, e-mail
--   addresses, addresses and order free text (packages/agents/src/evalCandidate.ts): no customer data. The business
--   is stored only as a salted SHA-256 hash (tenant_hash); outcome, model and token counts are codes and numbers.
--   No role reads the table directly; only the RPCs below.
-- * Retention: 30 days (expires_at); every record and every console read deletes what has expired.
-- * Off switch per business: tenant_kitchen_agent_settings.eval_candidates (default on, like Usta itself
--   platform-managed): off stops the collection and deletes that business's candidates at once; switched from the
--   platform console (platform_set_usta_eval_candidates_v1).
-- * Review: platform admins at aal2 list (platform_usta_eval_candidates_v1) and mark a candidate promoted or
--   discarded (platform_review_usta_eval_candidate_v1), audited in platform_audit_events. Promotion means a reviewed
--   case file in the repository (packages/agents/evals/cases/…), never an automatic change of the catalogue.
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

alter table public.tenant_kitchen_agent_settings
  add column eval_candidates boolean not null default true;
comment on column public.tenant_kitchen_agent_settings.eval_candidates is
  'Usta-Testküche: collect failed Usta answers of this business as scrubbed eval candidates (docs/USTA_TESTKUECHE.md); off deletes them.';

-- The salt of tenant_hash, made once per database; no role reads it.
create table public.usta_eval_salt (
  id boolean primary key default true check (id),
  salt text not null default encode(sha256(convert_to(gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex')
);
alter table public.usta_eval_salt enable row level security;
revoke all on table public.usta_eval_salt from public, anon, authenticated, service_role;
insert into public.usta_eval_salt default values;

create function public.usta_eval_tenant_hash(p_tenant_id uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(s.salt || ':' || p_tenant_id::text, 'UTF8')), 'hex') from public.usta_eval_salt s
$$;
revoke all on function public.usta_eval_tenant_hash(uuid) from public, anon, authenticated, service_role;

create table public.usta_eval_candidates (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  tenant_hash text not null check (tenant_hash ~ '^[0-9a-f]{64}$'),
  area text not null check (area in ('orders','sortiment','import')),
  outcome text not null check (outcome ~ '^[a-z_]{2,40}$'),
  status text not null default 'new' check (status in ('new','promoted','discarded')),
  model text check (model is null or model ~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$'),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  cache_read_tokens integer not null default 0 check (cache_read_tokens >= 0),
  -- Scrubbed by the Worker (evalCandidate.ts); placeholders such as PERSON_A or TELEFON_1 stay, real values never.
  request_text text not null check (length(request_text) between 1 and 8000),
  history jsonb not null default '[]'::jsonb check (jsonb_typeof(history) = 'array' and jsonb_array_length(history) <= 4),
  -- Codes and counts only: dropped reasons, table coverage, proposal kinds, the kind of an attached file.
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object' and length(detail::text) <= 4000),
  reviewed_at timestamptz,
  reviewed_by text check (reviewed_by is null or length(reviewed_by) between 1 and 120)
);
create index idx_usta_eval_candidates_status on public.usta_eval_candidates(status, created_at desc);
create index idx_usta_eval_candidates_tenant on public.usta_eval_candidates(tenant_hash, created_at desc);
alter table public.usta_eval_candidates enable row level security;
revoke all on table public.usta_eval_candidates from public, anon, authenticated, service_role;
comment on table public.usta_eval_candidates is
  'Usta-Testküche: scrubbed failed Usta answers as candidates for eval cases (docs/USTA_TESTKUECHE.md); 30 days; RPCs only.';

-- Deletes what has expired: candidates older than 30 days.
create function public.usta_eval_candidates_purge() returns void
language sql security definer set search_path = public, pg_temp as $$
  delete from public.usta_eval_candidates c where c.expires_at <= now();
$$;
revoke all on function public.usta_eval_candidates_purge() from public, anon, authenticated, service_role;

-- Records one candidate for the Worker (service role). The text arrives scrubbed (evalCandidate.ts); here only lengths,
-- codes and the business's switch are checked, and the business is kept as its hash. {recorded, reason?}:
-- reason off (the switch), limit (at most 50 per business and day), duplicate (the budget once per business and day),
-- unknown_tenant.
create function public.record_usta_eval_candidate_v1(p_tenant_id uuid, p_area text, p_outcome text, p_model text,
  p_input_tokens integer, p_output_tokens integer, p_cache_write_tokens integer, p_cache_read_tokens integer,
  p_request_text text, p_history jsonb default '[]'::jsonb, p_detail jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_hash text; v_on boolean; v_id uuid; begin
  perform public.usta_eval_candidates_purge();
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    return jsonb_build_object('recorded', false, 'reason', 'unknown_tenant');
  end if;
  select k.eval_candidates and k.enabled into v_on from public.tenant_kitchen_agent_settings k where k.tenant_id = p_tenant_id;
  if not coalesce(v_on, false) then return jsonb_build_object('recorded', false, 'reason', 'off'); end if;
  v_hash := public.usta_eval_tenant_hash(p_tenant_id);
  if (select count(*) from public.usta_eval_candidates where tenant_hash = v_hash and created_at > now() - interval '1 day') >= 50 then
    return jsonb_build_object('recorded', false, 'reason', 'limit');
  end if;
  if p_outcome in ('budget_exhausted','daily_budget_exhausted') and exists (select 1 from public.usta_eval_candidates where tenant_hash = v_hash
      and outcome in ('budget_exhausted','daily_budget_exhausted') and created_at > now() - interval '1 day') then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;
  if p_history is null or jsonb_typeof(p_history) <> 'array' or exists (select 1 from jsonb_array_elements(p_history) h
      where jsonb_typeof(h) <> 'object' or (h->>'role') not in ('user','assistant') or length(coalesce(h->>'content','')) not between 1 and 600
        or (select count(*) from jsonb_object_keys(h)) <> 2) then
    raise exception 'Invalid history' using errcode = '22023', hint = 'invalid_history';
  end if;
  insert into public.usta_eval_candidates(tenant_hash, area, outcome, model, input_tokens, output_tokens, cache_write_tokens,
    cache_read_tokens, request_text, history, detail)
  values (v_hash, p_area, p_outcome, nullif(p_model, ''),
    coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0), coalesce(p_cache_read_tokens, 0),
    p_request_text, p_history, coalesce(p_detail, '{}'::jsonb))
  returning id into v_id;
  return jsonb_build_object('recorded', true, 'id', v_id);
end $$;
revoke all on function public.record_usta_eval_candidate_v1(uuid, text, text, text, integer, integer, integer, integer, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_usta_eval_candidate_v1(uuid, text, text, text, integer, integer, integer, integer, text, jsonb, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Platform console (platform admins at aal2; audited)
-- ---------------------------------------------------------------------------------------------
-- {"candidates": [{id, createdAt, expiresAt, area, outcome, status, model, tokens, requestText, history, detail}],
--  "counts": {new, promoted, discarded}, "tenants": [{id, name, usta, collecting}]}: candidates of one status (default
-- new), newest first, at most 200. The business behind a candidate is never named (only its hash is stored).
create function public.platform_usta_eval_candidates_v1(p_status text default 'new', p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v jsonb; begin
  if p_status is null or p_status not in ('new','promoted','discarded') then
    raise exception 'Invalid status' using errcode = '22023', hint = 'invalid_status';
  end if;
  perform public.usta_eval_candidates_purge();
  select jsonb_build_object(
    'candidates', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'createdAt', c.created_at, 'expiresAt', c.expires_at, 'area', c.area,
        'outcome', c.outcome, 'status', c.status, 'model', c.model, 'inputTokens', c.input_tokens, 'outputTokens', c.output_tokens,
        'cacheWriteTokens', c.cache_write_tokens, 'cacheReadTokens', c.cache_read_tokens, 'requestText', c.request_text, 'history', c.history,
        'detail', c.detail, 'reviewedAt', c.reviewed_at) order by c.created_at desc)
      from (select * from public.usta_eval_candidates where status = p_status order by created_at desc
        limit least(greatest(coalesce(p_limit, 100), 1), 200)) c), '[]'::jsonb),
    'counts', jsonb_build_object(
      'new', (select count(*) from public.usta_eval_candidates where status = 'new'),
      'promoted', (select count(*) from public.usta_eval_candidates where status = 'promoted'),
      'discarded', (select count(*) from public.usta_eval_candidates where status = 'discarded')),
    'tenants', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'usta', coalesce(k.enabled, false),
        'collecting', coalesce(k.enabled and k.eval_candidates, false)) order by lower(t.name), t.id)
      from public.tenants t left join public.tenant_kitchen_agent_settings k on k.tenant_id = t.id), '[]'::jsonb)) into v;
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.usta_eval_candidates_listed', jsonb_build_object('status', p_status, 'count', jsonb_array_length(v->'candidates')));
  return v;
end $$;
revoke all on function public.platform_usta_eval_candidates_v1(text, integer) from public, anon;
grant execute on function public.platform_usta_eval_candidates_v1(text, integer) to authenticated;

-- Marks a candidate promoted (taken into the catalogue as a reviewed case file) or discarded.
create function public.platform_review_usta_eval_candidate_v1(p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v_old text; begin
  if p_status is null or p_status not in ('new','promoted','discarded') then
    raise exception 'Invalid status' using errcode = '22023', hint = 'invalid_status';
  end if;
  select status into v_old from public.usta_eval_candidates where id = p_id for update;
  if v_old is null then raise exception 'Unknown candidate' using errcode = 'P0002', hint = 'unknown_candidate'; end if;
  update public.usta_eval_candidates set status = p_status, reviewed_at = case when p_status = 'new' then null else now() end,
    reviewed_by = case when p_status = 'new' then null else v_actor end where id = p_id;
  insert into public.platform_audit_events(actor, source, action, previous, next)
  values (v_actor, 'admin_ui', 'platform.usta_eval_candidate_reviewed', jsonb_build_object('id', p_id, 'status', v_old),
    jsonb_build_object('id', p_id, 'status', p_status));
  return jsonb_build_object('id', p_id, 'status', p_status);
end $$;
revoke all on function public.platform_review_usta_eval_candidate_v1(uuid, text) from public, anon;
grant execute on function public.platform_review_usta_eval_candidate_v1(uuid, text) to authenticated;

-- The switch of one business from the console; off deletes its candidates.
create function public.platform_set_usta_eval_candidates_v1(p_tenant_id uuid, p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_actor text := public.platform_admin_actor(); v_deleted integer := 0; begin
  if p_enabled is null then raise exception 'Invalid input' using errcode = '22023', hint = 'invalid_input'; end if;
  if not exists (select 1 from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id) then
    raise exception 'Usta is not set up for this business' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  update public.tenant_kitchen_agent_settings set eval_candidates = p_enabled, updated_at = now(), updated_by = 'platform:' || v_actor
    where tenant_id = p_tenant_id;
  if not p_enabled then
    delete from public.usta_eval_candidates where tenant_hash = public.usta_eval_tenant_hash(p_tenant_id);
    get diagnostics v_deleted = row_count;
  end if;
  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.usta_eval_candidates_set', jsonb_build_object('tenantId', p_tenant_id, 'enabled', p_enabled, 'deleted', v_deleted));
  return jsonb_build_object('tenantId', p_tenant_id, 'enabled', p_enabled, 'deleted', v_deleted);
end $$;
revoke all on function public.platform_set_usta_eval_candidates_v1(uuid, boolean) from public, anon;
grant execute on function public.platform_set_usta_eval_candidates_v1(uuid, boolean) to authenticated;
