-- Integration outbox: the industry-neutral core every integration module (HelloCash first, later Lexware or another
-- POS) runs on (docs/INTEGRATION_OUTBOX.md). A change in the platform writes a job here and returns at once, so no
-- order, catalog save or checkout ever waits for an external system. A runner (the admin Worker's cron) claims due
-- jobs, calls the provider and reports the outcome; every attempt and every human decision is written to the sync
-- history. Nothing here knows a provider: kinds, payloads and handlers belong to the modules.
-- * integration_jobs: one row per piece of work. At most one open job (pending or held) per tenant, provider, kind
--   and subject, so a burst of edits to one product becomes one job that reads the current state when it runs.
--   status pending -> running (leased) -> succeeded | pending (retry with backoff) | held (waits for a human) |
--   failed (gave up or permanent error) | cancelled. retry_safe false marks work that must never run twice (e.g. a
--   fiscal receipt): an expired lease of such a job ends as failed 'outcome_unknown' instead of a silent retry.
-- * integration_sync_events: the append-only history (attempts, outcomes, imports, mapping decisions). German
--   message for the admin, error code, small detail object; never a token, secret or provider body.
-- * Owners and admins read both tables; nobody writes them through the API. The runner uses the service-role RPCs
--   claim_integration_jobs_v1 and finish_integration_job_v1; owners and admins retry or cancel a stopped job with
--   retry_integration_job_v1 / cancel_integration_job_v1. Modules enqueue with enqueue_integration_job().

create table public.integration_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]{1,63}$'),
  subject_type text not null check (subject_type ~ '^[a-z][a-z0-9_]{1,31}$'),
  -- The platform record the job is about (a product, later an order). No foreign key: a job may outlive its subject,
  -- e.g. the deactivation of a deleted product's external article.
  subject_id uuid,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  retry_safe boolean not null default true,
  status text not null default 'pending' check (status in ('pending','running','held','succeeded','failed','cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 50),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  leased_until timestamptz,
  last_error_code text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create unique index integration_jobs_open_subject_uidx on public.integration_jobs(tenant_id, provider, kind, subject_id)
  where status in ('pending','held');
create index integration_jobs_due_idx on public.integration_jobs(provider, next_attempt_at) where status = 'pending';
create index integration_jobs_running_idx on public.integration_jobs(provider, leased_until) where status = 'running';
create index integration_jobs_tenant_idx on public.integration_jobs(tenant_id, provider, created_at desc);
alter table public.integration_jobs enable row level security;
create policy integration_jobs_select_manager on public.integration_jobs for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
-- Explicit grants (no default privileges): owners and admins read through RLS, nobody writes through the API.
-- The runner and the modules reach the table only through the security-definer functions below.
revoke all on public.integration_jobs from public, anon, authenticated, service_role;
grant select on public.integration_jobs to authenticated;
comment on table public.integration_jobs is
  'Integration outbox: one row per job for an external system (provider). Written by enqueue_integration_job and the runner RPCs only.';

create table public.integration_sync_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null,
  job_id uuid references public.integration_jobs(id) on delete set null,
  kind text not null,
  subject_type text,
  subject_id uuid,
  outcome text not null check (outcome in ('succeeded','skipped','retry','deferred','held','failed','cancelled','info')),
  error_code text,
  message text,
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index integration_sync_events_tenant_idx on public.integration_sync_events(tenant_id, provider, created_at desc);
create index integration_sync_events_subject_idx on public.integration_sync_events(tenant_id, subject_id, created_at desc) where subject_id is not null;
create index integration_sync_events_created_idx on public.integration_sync_events(created_at);
alter table public.integration_sync_events enable row level security;
create policy integration_sync_events_select_manager on public.integration_sync_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.integration_sync_events from public, anon, authenticated, service_role;
grant select on public.integration_sync_events to authenticated;
comment on table public.integration_sync_events is
  'Sync history of the integration modules: attempts, outcomes, imports and human decisions. No secrets, no provider bodies.';

-- Codes are short identifiers; anything else (a message, a body) is reduced to 'unknown' so it cannot leak.
create function public.integration_code(p_code text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_code is null then null when p_code ~ '^[a-z0-9_.:-]{1,64}$' then p_code else 'unknown' end;
$$;
revoke all on function public.integration_code(text) from public, anon, authenticated;

-- One history row. Used by the RPCs of the core and of the modules; not callable through the API.
create function public.log_integration_event(
  p_tenant_id uuid, p_provider text, p_kind text, p_outcome text, p_subject_type text default null, p_subject_id uuid default null,
  p_error_code text default null, p_message text default null, p_detail jsonb default '{}'::jsonb, p_job_id uuid default null,
  p_actor_user_id uuid default null
) returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.integration_sync_events(tenant_id, provider, job_id, kind, subject_type, subject_id, outcome, error_code, message, detail, actor_user_id)
  values (p_tenant_id, p_provider, p_job_id, p_kind, p_subject_type, p_subject_id, p_outcome, public.integration_code(p_error_code),
    left(p_message, 500), case when jsonb_typeof(p_detail) = 'object' then p_detail else '{}'::jsonb end, p_actor_user_id);
$$;
revoke all on function public.log_integration_event(uuid, text, text, text, text, uuid, text, text, jsonb, uuid, uuid) from public, anon, authenticated, service_role;

-- Queues work for an external system and returns the job id. A second change to the same subject while a job is
-- still open folds into that job (the handler reads the current state when it runs); a job waiting after errors
-- keeps its backoff. Called by the modules' triggers and RPCs inside the platform's own transaction.
create function public.enqueue_integration_job(
  p_tenant_id uuid, p_provider text, p_kind text, p_subject_type text, p_subject_id uuid,
  p_payload jsonb default '{}'::jsonb, p_retry_safe boolean default true
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; begin
  insert into public.integration_jobs as j(tenant_id, provider, kind, subject_type, subject_id, payload, retry_safe)
  values (p_tenant_id, p_provider, p_kind, p_subject_type, p_subject_id, coalesce(p_payload, '{}'::jsonb), p_retry_safe)
  on conflict (tenant_id, provider, kind, subject_id) where status in ('pending','held')
  do update set payload = j.payload || excluded.payload, updated_at = now(),
    next_attempt_at = case when j.status = 'pending' and j.attempts = 0 then now() else j.next_attempt_at end
  returning j.id into v_id;
  return v_id;
end $$;
revoke all on function public.enqueue_integration_job(uuid, text, text, text, uuid, jsonb, boolean) from public, anon, authenticated, service_role;

-- Runner: leases up to p_limit due jobs of p_provider (all tenants, or only p_tenant_id) and returns them. Only
-- tenants that are active and whose integration with that provider is connected; a disconnected integration
-- keeps its jobs until it is connected again. A job whose subject has a job running (another runner) waits, so
-- the jobs of one subject never run at the same time. Expired leases are recovered first: a retry-safe job runs again,
-- any other job ends as failed 'outcome_unknown' so a human checks the external system before anything is repeated.
-- Also prunes finished jobs after 30 days and history after 180 days. Service role only.
create function public.claim_integration_jobs_v1(
  p_provider text, p_limit integer default 20, p_lease_seconds integer default 120, p_tenant_id uuid default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_stale record; v_jobs jsonb; begin
  if p_provider is null or p_limit is null or p_limit not between 1 and 100 or p_lease_seconds is null or p_lease_seconds not between 10 and 900 then
    raise exception 'Invalid claim' using errcode = '22023';
  end if;
  for v_stale in
    select * from public.integration_jobs
    where provider = p_provider and status = 'running' and leased_until < now() and (p_tenant_id is null or tenant_id = p_tenant_id)
    for update skip locked
  loop
    if v_stale.retry_safe and not exists (select 1 from public.integration_jobs o where o.tenant_id = v_stale.tenant_id
        and o.provider = v_stale.provider and o.kind = v_stale.kind and o.subject_id = v_stale.subject_id and o.status in ('pending','held')) then
      update public.integration_jobs set status = 'pending', lease_token = null, leased_until = null, next_attempt_at = now(),
        last_error_code = 'lease_expired', last_error = 'Der letzte Versuch wurde nicht abgeschlossen und wird wiederholt.', updated_at = now()
      where id = v_stale.id;
      perform public.log_integration_event(v_stale.tenant_id, v_stale.provider, v_stale.kind, 'retry', v_stale.subject_type, v_stale.subject_id,
        'lease_expired', 'Der letzte Versuch wurde nicht abgeschlossen und wird wiederholt.', '{}'::jsonb, v_stale.id);
    elsif v_stale.retry_safe then
      -- A newer job for the same subject carries the current state.
      update public.integration_jobs set status = 'cancelled', lease_token = null, leased_until = null, completed_at = now(),
        last_error_code = 'superseded', updated_at = now() where id = v_stale.id;
    else
      update public.integration_jobs set status = 'failed', lease_token = null, leased_until = null, completed_at = now(),
        last_error_code = 'outcome_unknown',
        last_error = 'Unklar, ob der Auftrag beim Anbieter angekommen ist. Bitte dort prüfen, bevor er wiederholt wird.', updated_at = now()
      where id = v_stale.id;
      perform public.log_integration_event(v_stale.tenant_id, v_stale.provider, v_stale.kind, 'failed', v_stale.subject_type, v_stale.subject_id,
        'outcome_unknown', 'Unklar, ob der Auftrag beim Anbieter angekommen ist. Bitte dort prüfen, bevor er wiederholt wird.', '{}'::jsonb, v_stale.id);
    end if;
  end loop;

  with picked as (
    select j.id from public.integration_jobs j
    join public.tenants t on t.id = j.tenant_id and t.is_active
    join public.tenant_integrations i on i.tenant_id = j.tenant_id and i.provider = j.provider and i.status = 'connected'
    where j.provider = p_provider and j.status = 'pending' and j.next_attempt_at <= now() and (p_tenant_id is null or j.tenant_id = p_tenant_id)
      and not exists (select 1 from public.integration_jobs r where r.tenant_id = j.tenant_id and r.provider = j.provider
        and r.subject_id = j.subject_id and r.status = 'running')
    order by j.next_attempt_at, j.created_at
    limit p_limit
    for update of j skip locked
  ), leased as (
    update public.integration_jobs j set status = 'running', attempts = j.attempts + 1, lease_token = gen_random_uuid(),
      leased_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
    from picked where j.id = picked.id
    returning j.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'provider', provider, 'kind', kind,
      'subjectType', subject_type, 'subjectId', subject_id, 'payload', payload, 'attempts', attempts, 'maxAttempts', max_attempts,
      'leaseToken', lease_token) order by next_attempt_at, created_at), '[]'::jsonb)
  into v_jobs from leased;

  delete from public.integration_jobs where provider = p_provider and status in ('succeeded','cancelled') and completed_at < now() - interval '30 days';
  delete from public.integration_sync_events where provider = p_provider and created_at < now() - interval '180 days';
  return v_jobs;
end $$;
revoke all on function public.claim_integration_jobs_v1(text, integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_integration_jobs_v1(text, integer, integer, uuid) to service_role;

-- Runner: reports the outcome of a leased job and returns its new status ('lease_lost' when the lease ran out
-- and someone else took over). Outcomes:
--   succeeded / skipped   done (skipped: nothing had to change)
--   retry                 temporary error: again after p_retry_after_seconds or the backoff (30 s, 2, 8, 32 min, ...,
--                         at most 6 h); failed once max_attempts is reached
--   deferred              the provider asked to wait (rate limit): again after p_retry_after_seconds, not counted
--   held                  waits for a human (e.g. a deviation in the external system)
--   failed / cancelled    permanent
-- A job that would reopen while a newer open job for the same subject exists is cancelled ('superseded'): the
-- newer job reads the current state anyway. A job that succeeds closes the failed repeatable jobs of the same kind
-- and subject the same way (it carried the current state); a failed job that must not run twice stays for a human.
-- Every outcome is written to the history. Service role only.
create function public.finish_integration_job_v1(
  p_job_id uuid, p_lease_token uuid, p_outcome text, p_error_code text default null, p_message text default null,
  p_retry_after_seconds integer default null, p_detail jsonb default '{}'::jsonb
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_job public.integration_jobs%rowtype; v_status text; v_wait integer; v_event text := p_outcome; begin
  if p_outcome is null or p_outcome not in ('succeeded','skipped','retry','deferred','held','failed','cancelled') then
    raise exception 'Invalid outcome' using errcode = '22023';
  end if;
  select * into v_job from public.integration_jobs where id = p_job_id for update;
  if not found or v_job.status <> 'running' or v_job.lease_token is distinct from p_lease_token then return 'lease_lost'; end if;

  v_status := case p_outcome when 'succeeded' then 'succeeded' when 'skipped' then 'succeeded' when 'held' then 'held'
    when 'failed' then 'failed' when 'cancelled' then 'cancelled' else 'pending' end;
  if p_outcome = 'retry' and v_job.attempts >= v_job.max_attempts then v_status := 'failed'; v_event := 'failed'; end if;
  v_wait := case
    when p_outcome = 'deferred' then least(greatest(coalesce(p_retry_after_seconds, 60), 1), 3600)
    when p_outcome = 'retry' and p_retry_after_seconds is not null then least(greatest(p_retry_after_seconds, 1), 21600)
    else least(21600, (30 * power(4, greatest(v_job.attempts, 1) - 1))::integer) end;
  if v_status in ('pending','held') and exists (select 1 from public.integration_jobs o where o.id <> v_job.id and o.tenant_id = v_job.tenant_id
      and o.provider = v_job.provider and o.kind = v_job.kind and o.subject_id = v_job.subject_id and o.status in ('pending','held')) then
    v_status := 'cancelled'; v_event := 'cancelled';
  end if;

  update public.integration_jobs set
    status = v_status,
    attempts = case when p_outcome = 'deferred' then greatest(attempts - 1, 0) else attempts end,
    next_attempt_at = case when v_status = 'pending' then now() + make_interval(secs => v_wait) else next_attempt_at end,
    lease_token = null, leased_until = null,
    last_error_code = case when p_outcome in ('succeeded','skipped') then null when v_event = 'cancelled' and p_outcome <> 'cancelled' then 'superseded'
      else public.integration_code(p_error_code) end,
    last_error = case when p_outcome in ('succeeded','skipped') then null else left(p_message, 500) end,
    completed_at = case when v_status in ('succeeded','failed','cancelled') then now() end,
    updated_at = now()
  where id = v_job.id;
  if v_status = 'succeeded' then
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
    where tenant_id = v_job.tenant_id and provider = v_job.provider and kind = v_job.kind and subject_id = v_job.subject_id
      and status = 'failed' and retry_safe and id <> v_job.id;
  end if;
  perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, v_event, v_job.subject_type, v_job.subject_id,
    p_error_code, p_message,
    coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('attempt', v_job.attempts) || case when v_status = 'pending' then jsonb_build_object('retryInSeconds', v_wait) else '{}'::jsonb end,
    v_job.id);
  return v_status;
end $$;
revoke all on function public.finish_integration_job_v1(uuid, uuid, text, text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.finish_integration_job_v1(uuid, uuid, text, text, text, integer, jsonb) to service_role;

-- Owners and admins start a failed job again (fresh attempts). A failed job that must not run twice
-- (retry_safe false) is refused: a human resolves it in the external system first. When a newer job for the
-- same subject is already open, the failed one is closed instead, the newer one carries the current state.
-- Same RPC for the admin UI, API and AI (member token).
create function public.retry_integration_job_v1(p_tenant_id uuid, p_job_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_job public.integration_jobs%rowtype; v_status text; begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_job from public.integration_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Job not found' using errcode = 'P0002'; end if;
  if v_job.status <> 'failed' or not v_job.retry_safe then raise exception 'Only a failed, repeatable job can be retried' using errcode = '22023'; end if;
  if exists (select 1 from public.integration_jobs o where o.tenant_id = v_job.tenant_id and o.provider = v_job.provider and o.kind = v_job.kind
      and o.subject_id = v_job.subject_id and o.status in ('pending','held')) then
    v_status := 'cancelled';
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', updated_at = now(), completed_at = now() where id = v_job.id;
  else
    v_status := 'pending';
    update public.integration_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), completed_at = null,
      last_error_code = null, last_error = null, updated_at = now() where id = v_job.id;
  end if;
  perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'info', v_job.subject_type, v_job.subject_id,
    'retry_requested', 'Erneuter Versuch angefordert.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
  return jsonb_build_object('id', v_job.id, 'status', v_status);
end $$;
revoke all on function public.retry_integration_job_v1(uuid, uuid, text) from public, anon;
grant execute on function public.retry_integration_job_v1(uuid, uuid, text) to authenticated;

-- Owners and admins close a failed or held job without running it (e.g. the external record no longer exists).
create function public.cancel_integration_job_v1(p_tenant_id uuid, p_job_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_job public.integration_jobs%rowtype; begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_job from public.integration_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Job not found' using errcode = 'P0002'; end if;
  if v_job.status not in ('failed','held','pending') then raise exception 'Only an open or failed job can be cancelled' using errcode = '22023'; end if;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'cancelled_by_user', updated_at = now(), completed_at = now() where id = v_job.id;
  perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
    'cancelled_by_user', 'Auftrag verworfen.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
  return jsonb_build_object('id', v_job.id, 'status', 'cancelled');
end $$;
revoke all on function public.cancel_integration_job_v1(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_integration_job_v1(uuid, uuid, text) to authenticated;

-- Read-only snapshot of an external catalog (articles, categories, tax rates) taken by a one-time import, so
-- a human can match it against the platform's records without asking the provider again for every screen. Only
-- the fields a match needs; replaced as a whole by the next import of the same provider. Owners and admins read.
create table public.integration_remote_items (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  item_type text not null check (item_type ~ '^[a-z][a-z0-9_]{1,31}$'),
  external_id text not null check (length(external_id) between 1 and 64),
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  imported_at timestamptz not null default now(),
  primary key (tenant_id, provider, item_type, external_id)
);
alter table public.integration_remote_items enable row level security;
create policy integration_remote_items_select_manager on public.integration_remote_items for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.integration_remote_items from public, anon, authenticated, service_role;
grant select on public.integration_remote_items to authenticated;
comment on table public.integration_remote_items is
  'Snapshot of an external catalog for matching (written by store_integration_remote_items_v1 only).';

-- Replaces the tenant's snapshot of p_provider with p_items ([{type, id, data}], at most 5000) after the caller's
-- role was checked again, and records the import in the history. Service role only (the admin Worker, which
-- read the items from the provider with the tenant's token).
create function public.store_integration_remote_items_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_items jsonb, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_counts jsonb; begin
  perform public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider is null or p_provider !~ '^[a-z][a-z0-9_]{1,31}$' or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 5000
     or exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e) <> 'object'
       or coalesce(e ->> 'type', '') !~ '^[a-z][a-z0-9_]{1,31}$' or length(coalesce(e ->> 'id', '')) not between 1 and 64
       or jsonb_typeof(coalesce(e -> 'data', '{}'::jsonb)) <> 'object') then
    raise exception 'Invalid remote items' using errcode = '22023';
  end if;
  delete from public.integration_remote_items where tenant_id = p_tenant_id and provider = p_provider;
  insert into public.integration_remote_items(tenant_id, provider, item_type, external_id, data)
  select distinct on (e ->> 'type', e ->> 'id') p_tenant_id, p_provider, e ->> 'type', e ->> 'id', coalesce(e -> 'data', '{}'::jsonb)
  from jsonb_array_elements(p_items) e;
  select coalesce(jsonb_object_agg(item_type, n), '{}'::jsonb) into v_counts
  from (select item_type, count(*) n from public.integration_remote_items where tenant_id = p_tenant_id and provider = p_provider group by item_type) c;
  perform public.log_integration_event(p_tenant_id, p_provider, 'catalog.import', 'succeeded', null, null, null,
    'Katalog eingelesen.', jsonb_build_object('counts', v_counts, 'source', p_source), null, p_actor_user_id);
  return jsonb_build_object('provider', p_provider, 'counts', v_counts, 'importedAt', now());
end $$;
revoke all on function public.store_integration_remote_items_v1(uuid, uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.store_integration_remote_items_v1(uuid, uuid, text, jsonb, text) to service_role;
