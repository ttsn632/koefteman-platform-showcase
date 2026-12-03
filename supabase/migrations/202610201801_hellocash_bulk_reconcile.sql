-- HelloCash bulk actions and the ongoing reconcile (docs/HELLOCASH.md "Alles auf einmal" and "Immer auf demselben
-- Stand"), on the integration outbox (202610201401) and the HelloCash module (202610201402).
-- * Core: integration_batches groups the jobs one human action queued (e.g. "create everything that is missing"), so
--   the admin shows progress and a result per item (created, linked, skipped, failed with the reason) from the jobs and
--   their history. integration_jobs.batch_id points to the batch; integration_batch_v1 reads it for owners and admins.
-- * Bulk create: start_hellocash_batch_v1('create') queues one 'category.create' job per category without a HelloCash
--   link and one 'article.create' job per product without one. The handlers look in HelloCash first: an article with
--   our article number or EAN is linked instead of created, an article with our name is left to a human, so a retry
--   never creates a duplicate. Categories run before products.
-- * Bulk link: start_hellocash_batch_v1('link') takes what the Worker matched after reading all HelloCash articles:
--   categories with exactly one HelloCash category of the same name are linked right away, products with exactly one
--   article of the same article number or EAN get an 'article.link' job. That job links the article as it is when it
--   holds our values ('none'); when the values differ it links it as 'review' (a deviation of origin 'link'), so a
--   human decides which state applies. Nothing is overwritten in either direction without that decision; bulk
--   decisions go through resolve_hellocash_deviations_v1.
-- * Reconcile: the cron (and "Jetzt abgleichen") reads the tenant's HelloCash catalog every 15 minutes, refreshes the
--   snapshot, marks links whose article is gone, queues a push for a linked product whose current values never
--   reached HelloCash, and records when it ran with its counts (tenant_integrations.configuration.reconcile). A failed
--   attempt is recorded too (attemptAt and a short error code), so a restaurant whose reconcile keeps failing waits its
--   15 minutes like the others; 'at' stays the last successful reconcile.
--   hellocash_sync_status_v1 gives the admin the sync status: in sync, pending, failed, deviations, unlinked, last run.
-- Every table and function has explicit GRANT/REVOKE (Supabase stops default grants on 2026-10-30).

-- ---------------------------------------------------------------------------------------------
-- Core: batches of jobs
-- ---------------------------------------------------------------------------------------------
create table public.integration_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]{1,63}$'),
  total integer not null default 0 check (total >= 0),
  detail jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  requested_by uuid references auth.users(id) on delete set null,
  source text check (source in ('admin_ui','api','ai')),
  -- clock_timestamp: two batches started in one transaction still have an order ("the latest batch").
  created_at timestamptz not null default clock_timestamp()
);
create index integration_batches_tenant_idx on public.integration_batches(tenant_id, provider, created_at desc);
alter table public.integration_batches enable row level security;
create policy integration_batches_select_manager on public.integration_batches for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.integration_batches from public, anon, authenticated, service_role;
grant select on public.integration_batches to authenticated;
comment on table public.integration_batches is
  'A human action that queued several integration jobs at once (bulk create, bulk link). Written by the module RPCs only.';

alter table public.integration_jobs add column batch_id uuid references public.integration_batches(id) on delete set null;
create index integration_jobs_batch_idx on public.integration_jobs(batch_id) where batch_id is not null;
-- The sync status, the reconcile and the bulk handlers look up the jobs of one subject.
create index integration_jobs_subject_idx on public.integration_jobs(tenant_id, provider, subject_id);
comment on column public.integration_jobs.batch_id is 'The bulk action that queued (or last took over) this job, if any.';

-- The progress and result of a batch (p_batch_id, or the provider's latest one) for owners and admins: one item per
-- job with its status, the outcome and message of its last history entry and the action the handler reported
-- (detail.action, e.g. 'created' or 'linked'). Member RPC for the admin UI, API and AI; null when there is no batch.
create function public.integration_batch_v1(p_tenant_id uuid, p_provider text, p_batch_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_batch public.integration_batches%rowtype; begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  select * into v_batch from public.integration_batches where tenant_id = p_tenant_id and provider = p_provider
    and (p_batch_id is null or id = p_batch_id) order by created_at desc limit 1;
  if v_batch.id is null then return null; end if;
  return jsonb_build_object('id', v_batch.id, 'kind', v_batch.kind, 'total', v_batch.total, 'detail', v_batch.detail, 'createdAt', v_batch.created_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('jobId', j.id, 'kind', j.kind, 'subjectType', j.subject_type, 'subjectId', j.subject_id,
        'status', j.status, 'attempts', j.attempts, 'nextAttemptAt', j.next_attempt_at, 'errorCode', j.last_error_code, 'error', j.last_error,
        'outcome', e.outcome, 'message', e.message, 'action', e.detail ->> 'action', 'updatedAt', j.updated_at) order by j.created_at, j.kind, j.id)
      from public.integration_jobs j
      left join lateral (select s.outcome, s.message, s.detail from public.integration_sync_events s where s.job_id = j.id order by s.id desc limit 1) e on true
      where j.batch_id = v_batch.id), '[]'::jsonb));
end $$;
revoke all on function public.integration_batch_v1(uuid, text, uuid) from public, anon;
grant execute on function public.integration_batch_v1(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: links of origin 'link' (bulk link with differing values)
-- ---------------------------------------------------------------------------------------------
-- Replaces the 9-argument version: p_direction 'review' links the article but holds it as a deviation (p_deviation
-- {detectedAt, remoteUpdatedAt, remote, fields, origin}) until a human decides which state applies, exactly like a
-- change made in HelloCash. Everything else is unchanged.
drop function public.link_hellocash_article_v1(uuid, uuid, uuid, text, text, jsonb, timestamptz, text, text);
create function public.link_hellocash_article_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_product_id uuid, p_external_id text, p_external_code text,
  p_remote jsonb, p_remote_updated_at timestamptz, p_direction text, p_source text default 'api', p_deviation jsonb default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.product_external_mappings%rowtype; v_row public.product_external_mappings%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_external_id is null or p_external_id !~ '^[0-9]{1,20}$' or p_direction is null or p_direction not in ('push','pull','none','review')
     or jsonb_typeof(p_remote) <> 'object' or length(coalesce(p_external_code, '')) > 64
     or (p_direction = 'review' and (jsonb_typeof(p_deviation) is distinct from 'object' or jsonb_typeof(p_deviation -> 'fields') is distinct from 'array'
       or jsonb_typeof(p_deviation -> 'remote') is distinct from 'object')) then
    raise exception 'Invalid HelloCash link' using errcode = '22023';
  end if;
  if p_direction = 'pull' and coalesce(p_remote ->> 'status', 'active') <> 'active' then
    raise exception 'An inactive article cannot be taken over' using errcode = '22023';
  end if;
  perform 1 from public.products where tenant_id = p_tenant_id and id = p_product_id for update;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  select * into v_prev from public.product_external_mappings where tenant_id = p_tenant_id and product_id = p_product_id and provider = 'hellocash' for update;
  if p_direction = 'pull' then perform public.apply_hellocash_state_to_product(p_tenant_id, p_product_id, p_remote); end if;
  insert into public.product_external_mappings as m(tenant_id, product_id, provider, external_id, external_code, sync_status, last_synced_at, last_error, metadata)
  values (p_tenant_id, p_product_id, 'hellocash', p_external_id, nullif(p_external_code, ''),
    case p_direction when 'push' then 'pending' when 'review' then 'deviation' else 'synced' end, now(), null,
    jsonb_build_object('baseline', p_remote, 'remoteUpdatedAt', p_remote_updated_at, 'checkedAt', now(), 'linkedAt', now())
      || case when p_direction = 'review' then jsonb_build_object('deviation', p_deviation || jsonb_build_object('origin', 'link')) else '{}'::jsonb end)
  on conflict (tenant_id, product_id, provider) do update set external_id = excluded.external_id, external_code = excluded.external_code,
    sync_status = excluded.sync_status, last_synced_at = excluded.last_synced_at, last_error = null, metadata = excluded.metadata
  returning * into v_row;
  -- The article belongs to this product now: a pending deactivation left by a deleted product must not hit it.
  update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.deactivate' and payload ->> 'externalId' = p_external_id
    and status in ('pending','held','failed');
  if p_direction = 'push' then
    -- A job that was waiting for a human (deviation) is released; otherwise a new one is queued.
    update public.integration_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), last_error_code = null, last_error = null, updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status = 'held';
    perform public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.push', 'product', p_product_id);
  else
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status in ('pending','held','failed');
  end if;
  -- A failed bulk create or link of this product is settled by the link.
  update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and kind in ('article.create','article.link') and subject_id = p_product_id and status = 'failed';
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.mapping_linked', 'hellocash',
    jsonb_build_object('product_id', p_product_id, 'external_id', v_prev.external_id),
    jsonb_build_object('product_id', p_product_id, 'external_id', p_external_id, 'direction', p_direction));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'mapping.linked', case when p_direction = 'review' then 'held' else 'info' end,
    'product', p_product_id, case when p_direction = 'review' then 'deviation' end,
    case p_direction when 'push' then 'Verknüpft: unser Stand wird an HelloCash übertragen.'
      when 'pull' then 'Verknüpft: Stand aus HelloCash übernommen.'
      when 'review' then 'Verknüpft: Die Werte in HelloCash weichen ab. Bitte entscheiden, welcher Stand gilt.' else 'Verknüpft.' end,
    jsonb_build_object('externalId', p_external_id, 'direction', p_direction, 'source', p_source)
      || case when p_direction = 'review' then jsonb_build_object('fields', p_deviation -> 'fields') else '{}'::jsonb end, null, p_actor_user_id);
  return jsonb_build_object('productId', v_row.product_id, 'externalId', v_row.external_id, 'syncStatus', v_row.sync_status);
end $$;
revoke all on function public.link_hellocash_article_v1(uuid, uuid, uuid, text, text, jsonb, timestamptz, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.link_hellocash_article_v1(uuid, uuid, uuid, text, text, jsonb, timestamptz, text, text, jsonb) to service_role;

-- Owners and admins resolve all deviations at once with the same rule as resolve_hellocash_deviation_v1 (each one
-- audited there): 'push' sends our state for every one, 'pull' takes HelloCash's state where the article is active
-- there and leaves the others. Member RPC for the admin UI, API and AI.
create function public.resolve_hellocash_deviations_v1(p_tenant_id uuid, p_resolution text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_product uuid; v_resolved integer := 0; v_skipped integer := 0; begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_resolution is null or p_resolution not in ('push','pull') then raise exception 'Invalid resolution' using errcode = '22023'; end if;
  for v_product in select product_id from public.product_external_mappings
    where tenant_id = p_tenant_id and provider = 'hellocash' and sync_status = 'deviation' order by created_at loop
    if p_resolution = 'pull' and coalesce((select metadata -> 'deviation' -> 'remote' ->> 'status' from public.product_external_mappings
        where tenant_id = p_tenant_id and provider = 'hellocash' and product_id = v_product), 'active') <> 'active' then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    perform public.resolve_hellocash_deviation_v1(p_tenant_id, v_product, p_resolution, p_source);
    v_resolved := v_resolved + 1;
  end loop;
  return jsonb_build_object('resolution', p_resolution, 'resolved', v_resolved, 'skipped', v_skipped);
end $$;
revoke all on function public.resolve_hellocash_deviations_v1(uuid, text, text) from public, anon;
grant execute on function public.resolve_hellocash_deviations_v1(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: bulk actions
-- ---------------------------------------------------------------------------------------------
-- Owners and admins start a bulk action (the Worker checked the role and, for 'link', read HelloCash). Returns the
-- batch with its counts. Service role only.
--   create  every category without a HelloCash link gets a 'category.create' job, every product without one an
--           'article.create' job (categories first). p_links and p_category_links are ignored.
--   link    p_category_links [{categoryId, externalId, externalName}] are linked right away where the category has
--           no link and the HelloCash category serves no other one; p_links [{productId, externalId, reason}] get an
--           'article.link' job where the product has no link and the article serves no other product. The rest is
--           counted as ignored (the state changed since the Worker read it).
-- The jobs carry the actor, so the handlers act in their name (their role is checked again at every link).
create function public.start_hellocash_batch_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_kind text, p_links jsonb default '[]'::jsonb, p_category_links jsonb default '[]'::jsonb,
  p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_batch uuid; v_job uuid; v_item record; v_payload jsonb; v_categories integer := 0; v_products integer := 0;
  v_linked_categories integer := 0; v_ignored integer := 0; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_kind is null or p_kind not in ('create','link') or jsonb_typeof(coalesce(p_links, '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_category_links, '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_links, '[]'::jsonb)) > 2000 or jsonb_array_length(coalesce(p_category_links, '[]'::jsonb)) > 500 then
    raise exception 'Invalid HelloCash bulk action' using errcode = '22023';
  end if;
  if not exists (select 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'connected') then
    raise exception 'HelloCash is not connected' using errcode = 'P0002';
  end if;
  delete from public.integration_batches where tenant_id = p_tenant_id and provider = 'hellocash' and created_at < now() - interval '90 days';
  insert into public.integration_batches(tenant_id, provider, kind, requested_by, source)
  values (p_tenant_id, 'hellocash', 'catalog.' || p_kind, p_actor_user_id, p_source) returning id into v_batch;
  v_payload := jsonb_build_object('actorUserId', p_actor_user_id, 'source', p_source);

  if p_kind = 'create' then
    for v_item in select c.id from public.categories c where c.tenant_id = p_tenant_id
        and not exists (select 1 from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.category_id = c.id and m.provider = 'hellocash')
        order by c.sort_order, c.name loop
      v_job := public.enqueue_integration_job(p_tenant_id, 'hellocash', 'category.create', 'category', v_item.id, v_payload);
      update public.integration_jobs set batch_id = v_batch where id = v_job;
      v_categories := v_categories + 1;
    end loop;
    for v_item in select p.id from public.products p where p.tenant_id = p_tenant_id
        and not exists (select 1 from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p.id and m.provider = 'hellocash')
        order by p.sort_order, p.name loop
      v_job := public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.create', 'product', v_item.id, v_payload);
      -- Due a moment after the categories, so a runner takes the categories first.
      update public.integration_jobs set batch_id = v_batch,
        next_attempt_at = case when status = 'pending' and attempts = 0 then now() + interval '1 millisecond' else next_attempt_at end
      where id = v_job;
      v_products := v_products + 1;
    end loop;
  else
    -- In the given order; the first entry for a category counts.
    for v_item in select * from (select distinct on (e ->> 'categoryId') (e ->> 'categoryId') as category_id, e ->> 'externalId' as external_id,
          left(e ->> 'externalName', 200) as external_name, n
        from jsonb_array_elements(coalesce(p_category_links, '[]'::jsonb)) with ordinality as x(e, n)
        where jsonb_typeof(e) = 'object' and coalesce(e ->> 'categoryId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          and coalesce(e ->> 'externalId', '') ~ '^[0-9]{1,20}$'
        order by e ->> 'categoryId', n) c order by n loop
      if exists (select 1 from public.categories c where c.tenant_id = p_tenant_id and c.id = v_item.category_id::uuid)
         and not exists (select 1 from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'
           and (m.category_id = v_item.category_id::uuid or m.external_id = v_item.external_id)) then
        perform public.link_hellocash_category_v1(p_actor_user_id, p_tenant_id, v_item.category_id::uuid, v_item.external_id, v_item.external_name, p_source);
        v_linked_categories := v_linked_categories + 1;
      else
        v_ignored := v_ignored + 1;
      end if;
    end loop;
    for v_item in select * from (select distinct on (e ->> 'productId') (e ->> 'productId') as product_id, e ->> 'externalId' as external_id, e ->> 'reason' as reason, n
        from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) with ordinality as x(e, n)
        where jsonb_typeof(e) = 'object' and coalesce(e ->> 'productId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          and coalesce(e ->> 'externalId', '') ~ '^[0-9]{1,20}$' and coalesce(e ->> 'reason', '') in ('sku','ean')
        order by e ->> 'productId', n) l order by n loop
      if exists (select 1 from public.products p where p.tenant_id = p_tenant_id and p.id = v_item.product_id::uuid)
         and not exists (select 1 from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'
           and (m.product_id = v_item.product_id::uuid or m.external_id = v_item.external_id)) then
        v_job := public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.link', 'product', v_item.product_id::uuid,
          v_payload || jsonb_build_object('externalId', v_item.external_id, 'reason', v_item.reason));
        update public.integration_jobs set batch_id = v_batch where id = v_job;
        v_products := v_products + 1;
      else
        v_ignored := v_ignored + 1;
      end if;
    end loop;
  end if;

  update public.integration_batches set total = v_categories + v_products,
    detail = jsonb_build_object('categories', v_categories, 'products', v_products, 'linkedCategories', v_linked_categories, 'ignored', v_ignored)
  where id = v_batch;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.bulk_started', 'hellocash', null,
    jsonb_build_object('batch_id', v_batch, 'kind', p_kind, 'categories', v_categories, 'products', v_products, 'linked_categories', v_linked_categories));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'bulk.started', 'info', null, null, null,
    case p_kind when 'create' then format('Fehlende anlegen gestartet: Kategorien %s, Produkte %s.', v_categories, v_products)
      else format('Automatisch verknüpfen gestartet: Kategorien verknüpft %s, Produkte zu verknüpfen %s.', v_linked_categories, v_products) end,
    jsonb_build_object('batchId', v_batch, 'kind', p_kind, 'source', p_source), null, p_actor_user_id);
  return jsonb_build_object('batchId', v_batch, 'kind', p_kind, 'categories', v_categories, 'products', v_products,
    'linkedCategories', v_linked_categories, 'ignored', v_ignored);
end $$;
revoke all on function public.start_hellocash_batch_v1(uuid, uuid, text, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.start_hellocash_batch_v1(uuid, uuid, text, jsonb, jsonb, text) to service_role;

-- What a 'category.create' job needs: our category and its HelloCash link. category null: deleted.
create function public.hellocash_category_job_context_v1(p_tenant_id uuid, p_category_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'category', (select jsonb_build_object('id', c.id, 'name', c.name) from public.categories c where c.tenant_id = p_tenant_id and c.id = p_category_id),
  'externalId', (select m.external_id from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.category_id = p_category_id and m.provider = 'hellocash'));
$$;
revoke all on function public.hellocash_category_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_category_job_context_v1(uuid, uuid) to service_role;

-- Unchanged for the push; adds what creating or linking an article needs: whether a 'category.create' job for the
-- product's category is still open (the article waits for it) and the HelloCash articles linked to other products.
create or replace function public.hellocash_article_job_context_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'product', (select jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id, 'sku', p.sku, 'ean', p.ean, 'unit', p.unit)
    from public.products p where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'category', (select jsonb_build_object('id', c.id, 'name', c.name) from public.products p join public.categories c on c.id = p.category_id
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'categoryExternalId', (select cm.external_id from public.products p join public.category_external_mappings cm
    on cm.tenant_id = p.tenant_id and cm.category_id = p.category_id and cm.provider = 'hellocash' where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'mapping', (select jsonb_build_object('externalId', m.external_id, 'syncStatus', m.sync_status, 'metadata', m.metadata)
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p_product_id and m.provider = 'hellocash'),
  'categoryJobOpen', exists (select 1 from public.products p join public.integration_jobs j on j.tenant_id = p.tenant_id and j.provider = 'hellocash'
    and j.kind = 'category.create' and j.subject_id = p.category_id and j.status in ('pending','running')
    where p.tenant_id = p_tenant_id and p.id = p_product_id),
  'linkedExternalIds', coalesce((select jsonb_agg(m.external_id) from public.product_external_mappings m
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.product_id <> p_product_id and m.external_id is not null), '[]'::jsonb));
$$;
revoke all on function public.hellocash_article_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_article_job_context_v1(uuid, uuid) to service_role;

-- Unchanged except that it adds the open and failed bulk jobs (create, link) per product and category, so the
-- matching screen shows "wird angelegt" or why creating failed.
create or replace function public.hellocash_catalog_state_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'sku', p.sku, 'ean', p.ean,
      'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents), 'taxRate', p.tax_rate, 'categoryId', p.category_id,
      'isAvailable', p.is_available) order by p.sort_order, p.name) from public.products p where p.tenant_id = p_tenant_id), '[]'::jsonb),
  'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'isActive', c.is_active) order by c.sort_order, c.name)
    from public.categories c where c.tenant_id = p_tenant_id), '[]'::jsonb),
  'productMappings', coalesce((select jsonb_agg(jsonb_build_object('productId', m.product_id, 'externalId', m.external_id,
      'externalCode', m.external_code, 'syncStatus', m.sync_status, 'lastSyncedAt', m.last_synced_at, 'lastError', m.last_error,
      'baseline', m.metadata -> 'baseline', 'deviation', m.metadata -> 'deviation', 'checkedAt', m.metadata ->> 'checkedAt'))
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'), '[]'::jsonb),
  'categoryMappings', coalesce((select jsonb_agg(jsonb_build_object('categoryId', m.category_id, 'externalId', m.external_id, 'externalName', m.external_name))
    from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'), '[]'::jsonb),
  'remote', coalesce((select jsonb_agg(jsonb_build_object('type', r.item_type, 'id', r.external_id, 'data', r.data) order by r.item_type, r.external_id)
    from public.integration_remote_items r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'), '[]'::jsonb),
  'importedAt', (select max(r.imported_at) from public.integration_remote_items r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'),
  'bulkJobs', coalesce((select jsonb_agg(jsonb_build_object('subjectId', j.subject_id, 'kind', j.kind, 'status', j.status, 'error', j.last_error) order by j.updated_at)
    from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = 'hellocash'
      and j.kind in ('article.create','article.link','category.create') and j.status in ('pending','running','held','failed')), '[]'::jsonb));
$$;
revoke all on function public.hellocash_catalog_state_v1(uuid) from public, anon, authenticated;
grant execute on function public.hellocash_catalog_state_v1(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: reconcile
-- ---------------------------------------------------------------------------------------------
-- Connected, active restaurants whose catalog reconcile was not attempted for p_min_age_seconds (never first), oldest
-- attempt first; a failed attempt counts, so a failing restaurant does not crowd out the others.
create function public.hellocash_reconcile_due_v1(p_limit integer default 5, p_min_age_seconds integer default 900, p_tenant_id uuid default null)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
select coalesce(jsonb_agg(d.tenant_id order by d.attempt_at nulls first), '[]'::jsonb) from (
  select i.tenant_id, (i.configuration -> 'reconcile' ->> 'attemptAt')::timestamptz as attempt_at
  from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
  where i.provider = 'hellocash' and i.status = 'connected' and i.external_account_id is not null
    and (p_tenant_id is null or i.tenant_id = p_tenant_id)
    and coalesce((i.configuration -> 'reconcile' ->> 'attemptAt')::timestamptz, '-infinity') <= now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 900), 0))
  order by (i.configuration -> 'reconcile' ->> 'attemptAt')::timestamptz nulls first
  limit least(greatest(coalesce(p_limit, 5), 1), 50)) d;
$$;
revoke all on function public.hellocash_reconcile_due_v1(integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_reconcile_due_v1(integer, integer, uuid) to service_role;

-- The tenant's links as the reconcile compares them: our product's online fields with its category's HelloCash link,
-- the stored baseline, and whether a push is open or stopped (failed, or discarded by a human after the product's
-- last change), in which case a difference is already shown and nothing is queued.
create function public.hellocash_reconcile_state_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select coalesce(jsonb_agg(jsonb_build_object(
    'productId', m.product_id, 'externalId', m.external_id, 'syncStatus', m.sync_status,
    'baseline', m.metadata -> 'baseline', 'remoteUpdatedAt', m.metadata ->> 'remoteUpdatedAt',
    'product', jsonb_build_object('id', p.id, 'name', p.name, 'grossCents', coalesce(p.selling_price_gross_cents, p.price_cents),
      'taxRate', p.tax_rate, 'categoryId', p.category_id),
    'categoryExternalId', cm.external_id,
    'pushOpen', exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
      and j.subject_id = m.product_id and j.status in ('pending','running','held')),
    'pushStopped', exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
      and j.kind = 'article.push' and j.subject_id = m.product_id
      and (j.status = 'failed' or (j.status = 'cancelled' and j.last_error_code = 'cancelled_by_user' and j.completed_at >= p.updated_at))))
  order by m.created_at), '[]'::jsonb)
from public.product_external_mappings m
join public.products p on p.id = m.product_id and p.tenant_id = m.tenant_id
left join public.category_external_mappings cm on cm.tenant_id = m.tenant_id and cm.category_id = p.category_id and cm.provider = 'hellocash'
where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.external_id is not null;
$$;
revoke all on function public.hellocash_reconcile_state_v1(uuid) from public, anon, authenticated;
grant execute on function public.hellocash_reconcile_state_v1(uuid) to service_role;

-- Records a reconcile of the tenant's catalog (the Worker read HelloCash with the tenant's token):
--   p_items    the fresh snapshot [{type, id, data}] (as store_integration_remote_items_v1), replaces the old one
--   p_missing  [{productId, externalId}] links whose article HelloCash no longer has (confirmed with a 404): the link
--              turns 'error' with the reason, while it still points to that article
--   p_drift    products whose current values never reached HelloCash: a push is queued, unless one is open or stopped
--   p_result   counts for the admin ({articles, linked, missing, drift, deviations, checked}); stored with the time
--              (at and attemptAt) in tenant_integrations.configuration.reconcile, replacing an earlier failed attempt
-- Writes one history entry only when something needs attention or was queued. Service role only.
create function public.record_hellocash_reconcile_v1(
  p_tenant_id uuid, p_items jsonb, p_missing jsonb default '[]'::jsonb, p_drift uuid[] default '{}', p_result jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_item record; v_missing integer := 0; v_queued integer := 0; v_product uuid; v_result jsonb; begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 5000
     or exists (select 1 from jsonb_array_elements(p_items) e where jsonb_typeof(e) <> 'object'
       or coalesce(e ->> 'type', '') !~ '^[a-z][a-z0-9_]{1,31}$' or length(coalesce(e ->> 'id', '')) not between 1 and 64
       or jsonb_typeof(coalesce(e -> 'data', '{}'::jsonb)) <> 'object')
     or jsonb_typeof(coalesce(p_missing, '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p_result, '{}'::jsonb)) <> 'object' then
    raise exception 'Invalid reconcile' using errcode = '22023';
  end if;
  if not exists (select 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'connected') then
    return jsonb_build_object('recorded', false);
  end if;
  delete from public.integration_remote_items where tenant_id = p_tenant_id and provider = 'hellocash';
  insert into public.integration_remote_items(tenant_id, provider, item_type, external_id, data)
  select distinct on (e ->> 'type', e ->> 'id') p_tenant_id, 'hellocash', e ->> 'type', e ->> 'id', coalesce(e -> 'data', '{}'::jsonb)
  from jsonb_array_elements(p_items) e;

  for v_item in select e ->> 'productId' as product_id, e ->> 'externalId' as external_id from jsonb_array_elements(coalesce(p_missing, '[]'::jsonb)) e
      where jsonb_typeof(e) = 'object' and coalesce(e ->> 'productId', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' loop
    update public.product_external_mappings set sync_status = 'error', last_error = 'Den verknüpften Artikel gibt es in HelloCash nicht mehr.',
      metadata = metadata || jsonb_build_object('checkedAt', now(), 'missingAt', now())
    where tenant_id = p_tenant_id and provider = 'hellocash' and product_id = v_item.product_id::uuid and external_id = v_item.external_id
      and (sync_status <> 'error' or last_error is distinct from 'Den verknüpften Artikel gibt es in HelloCash nicht mehr.');
    if found then
      v_missing := v_missing + 1;
      perform public.log_integration_event(p_tenant_id, 'hellocash', 'article.missing', 'failed', 'product', v_item.product_id::uuid, 'remote_missing',
        'Den verknüpften Artikel gibt es in HelloCash nicht mehr. Bitte neu verknüpfen, anlegen oder die Verknüpfung lösen.',
        jsonb_build_object('externalId', v_item.external_id));
    end if;
  end loop;

  foreach v_product in array coalesce(p_drift, '{}') loop
    if exists (select 1 from public.product_external_mappings m join public.products p on p.id = m.product_id
        where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.product_id = v_product and m.sync_status = 'synced'
          and not exists (select 1 from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = 'hellocash'
            and j.subject_id = v_product and (j.status in ('pending','running','held')
              or (j.kind = 'article.push' and (j.status = 'failed'
                or (j.status = 'cancelled' and j.last_error_code = 'cancelled_by_user' and j.completed_at >= p.updated_at))))))
    then
      perform public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.push', 'product', v_product);
      update public.product_external_mappings set sync_status = 'pending' where tenant_id = p_tenant_id and provider = 'hellocash' and product_id = v_product;
      v_queued := v_queued + 1;
    end if;
  end loop;

  v_result := coalesce(p_result, '{}'::jsonb) || jsonb_build_object('at', now(), 'attemptAt', now(), 'missingMarked', v_missing, 'queued', v_queued);
  update public.tenant_integrations set configuration = coalesce(configuration, '{}'::jsonb) || jsonb_build_object('reconcile', v_result), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash';
  if v_missing > 0 or v_queued > 0 or coalesce((p_result ->> 'deviations')::integer, 0) > 0 then
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'catalog.reconcile', 'info', null, null, null,
      concat_ws(' ', 'Abgleich mit HelloCash:',
        case when v_missing > 0 then format('Fehlen in HelloCash: %s.', v_missing) end,
        case when coalesce((p_result ->> 'deviations')::integer, 0) > 0 then format('Abweichungen: %s.', p_result ->> 'deviations') end,
        case when v_queued > 0 then format('Nicht übertragene Änderungen, jetzt übertragen: %s.', v_queued) end),
      jsonb_build_object('missing', v_missing, 'queued', v_queued, 'deviations', coalesce((p_result ->> 'deviations')::integer, 0)));
  end if;
  return jsonb_build_object('recorded', true, 'missingMarked', v_missing, 'queued', v_queued);
end $$;
revoke all on function public.record_hellocash_reconcile_v1(uuid, jsonb, jsonb, uuid[], jsonb) from public, anon, authenticated;
grant execute on function public.record_hellocash_reconcile_v1(uuid, jsonb, jsonb, uuid[], jsonb) to service_role;

-- Records a failed reconcile attempt: its time (attemptAt) and a short error code, no message; the last successful
-- reconcile ('at' and its counts) stays. Service role only.
create function public.record_hellocash_reconcile_attempt_v1(p_tenant_id uuid, p_error_code text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(p_error_code, '') !~ '^[a-z][a-z0-9_]{1,63}$' then
    raise exception 'Invalid error code' using errcode = '22023';
  end if;
  update public.tenant_integrations
  set configuration = coalesce(configuration, '{}'::jsonb) || jsonb_build_object('reconcile',
      coalesce(configuration -> 'reconcile', '{}'::jsonb) || jsonb_build_object('attemptAt', now(), 'error', p_error_code)),
    updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'connected';
  return found;
end $$;
revoke all on function public.record_hellocash_reconcile_attempt_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.record_hellocash_reconcile_attempt_v1(uuid, text) to service_role;

-- The sync status for the admin (integration card, HelloCash page), owners and admins only. Each linked product
-- counts once: deviation (waits for a decision) before failed (link in error or a stopped job) before pending (a
-- job open or the link waiting) before in sync. Plus what is not linked yet, the open and failed jobs and the last
-- reconcile. Member RPC for the admin UI, API and AI.
create function public.hellocash_sync_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_states jsonb; begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  select jsonb_build_object(
      'linked', count(*),
      'deviations', count(*) filter (where s = 'deviation'),
      'failed', count(*) filter (where s = 'failed'),
      'pending', count(*) filter (where s = 'pending'),
      'inSync', count(*) filter (where s = 'synced'))
  into v_states
  from (
    select case
      when m.sync_status = 'deviation' then 'deviation'
      when m.sync_status = 'error' or exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
        and j.subject_id = m.product_id and j.status = 'failed') then 'failed'
      when m.sync_status = 'pending' or exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
        and j.subject_id = m.product_id and j.status in ('pending','running','held')) then 'pending'
      else 'synced' end as s
    from public.product_external_mappings m
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.external_id is not null) states;
  return v_states || jsonb_build_object(
    'products', (select count(*) from public.products where tenant_id = p_tenant_id),
    'categories', (select count(*) from public.categories where tenant_id = p_tenant_id),
    'unlinkedProducts', (select count(*) from public.products p where p.tenant_id = p_tenant_id
      and not exists (select 1 from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p.id and m.provider = 'hellocash')),
    'unlinkedCategories', (select count(*) from public.categories c where c.tenant_id = p_tenant_id
      and not exists (select 1 from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.category_id = c.id and m.provider = 'hellocash')),
    'openJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status in ('pending','running')),
    'failedJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed'),
    'heldJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'held'),
    'lastPushAt', (select max(m.last_synced_at) from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'),
    'reconcile', (select i.configuration -> 'reconcile' from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider = 'hellocash'));
end $$;
revoke all on function public.hellocash_sync_status_v1(uuid) from public, anon;
grant execute on function public.hellocash_sync_status_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: bulk jobs that no longer apply stop counting as "Handlungsbedarf"
-- ---------------------------------------------------------------------------------------------
-- Unchanged except that a category link (by a human or by the runner) also closes a failed or open 'category.create'
-- job of that category: the category is in HelloCash now.
create or replace function public.link_hellocash_category_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_category_id uuid, p_external_id text, p_external_name text, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.category_external_mappings%rowtype; v_product uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_external_id is null or p_external_id !~ '^[0-9]{1,20}$' or length(coalesce(p_external_name, '')) > 200 then
    raise exception 'Invalid HelloCash category link' using errcode = '22023';
  end if;
  perform 1 from public.categories where tenant_id = p_tenant_id and id = p_category_id;
  if not found then raise exception 'Category not found' using errcode = 'P0002'; end if;
  select * into v_prev from public.category_external_mappings where tenant_id = p_tenant_id and category_id = p_category_id and provider = 'hellocash' for update;
  insert into public.category_external_mappings as m(tenant_id, category_id, provider, external_id, external_name)
  values (p_tenant_id, p_category_id, 'hellocash', p_external_id, p_external_name)
  on conflict (tenant_id, category_id, provider) do update set external_id = excluded.external_id, external_name = excluded.external_name;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'category.create' and subject_id = p_category_id and status in ('pending','held','failed');
  for v_product in select m.product_id from public.product_external_mappings m join public.products p on p.id = m.product_id
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and p.category_id = p_category_id loop
    perform public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.push', 'product', v_product);
  end loop;
  if v_prev.external_id is distinct from p_external_id then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.category_linked', 'hellocash',
      jsonb_build_object('category_id', p_category_id, 'external_id', v_prev.external_id), jsonb_build_object('category_id', p_category_id, 'external_id', p_external_id));
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'mapping.category', 'info', 'category', p_category_id, null,
      'Kategorie verknüpft.', jsonb_build_object('externalId', p_external_id, 'source', p_source), null, p_actor_user_id);
  end if;
  return jsonb_build_object('categoryId', p_category_id, 'externalId', p_external_id);
end $$;
revoke all on function public.link_hellocash_category_v1(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.link_hellocash_category_v1(uuid, uuid, uuid, text, text, text) to service_role;

-- Unchanged except that a failed 'category.create' job of the category is closed once the runner linked it (a
-- running one finishes on its own).
create or replace function public.record_hellocash_category_v1(p_tenant_id uuid, p_category_id uuid, p_external_id text, p_external_name text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text; begin
  if p_external_id is null or p_external_id !~ '^[0-9]{1,20}$' then raise exception 'Invalid category' using errcode = '22023'; end if;
  insert into public.category_external_mappings(tenant_id, category_id, provider, external_id, external_name)
  values (p_tenant_id, p_category_id, 'hellocash', p_external_id, left(p_external_name, 200))
  on conflict (tenant_id, category_id, provider) do nothing;
  select external_id into v_id from public.category_external_mappings where tenant_id = p_tenant_id and category_id = p_category_id and provider = 'hellocash';
  if v_id = p_external_id then
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'mapping.category', 'info', 'category', p_category_id, null,
      'Kategorie automatisch verknüpft.', jsonb_build_object('externalId', p_external_id));
  end if;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'category.create' and subject_id = p_category_id and status = 'failed';
  return v_id;
end $$;
revoke all on function public.record_hellocash_category_v1(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_hellocash_category_v1(uuid, uuid, text, text) to service_role;

-- Unchanged except that the open and failed bulk jobs (create, link) of a deleted product are closed too.
create or replace function public.queue_product_integration_removal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; begin
  if not exists (select 1 from public.tenants where id = old.tenant_id) then return old; end if;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'subject_deleted', completed_at = now(), updated_at = now()
  where tenant_id = old.tenant_id and kind in ('article.create','article.link') and subject_id = old.id and status in ('pending','held','failed');
  for m in select provider, external_id from public.product_external_mappings where tenant_id = old.tenant_id and product_id = old.id and external_id is not null loop
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
    where tenant_id = old.tenant_id and provider = m.provider and kind = 'article.push' and subject_id = old.id and status in ('pending','held','failed');
    perform public.enqueue_integration_job(old.tenant_id, m.provider, 'article.deactivate', 'product', old.id,
      jsonb_build_object('externalId', m.external_id, 'name', old.name));
  end loop;
  return old;
end $$;
revoke all on function public.queue_product_integration_removal() from public, anon, authenticated;

-- A deleted category: its open and failed 'category.create' jobs are closed (nothing is changed in HelloCash; a
-- linked HelloCash category stays as it is there).
create function public.close_category_integration_jobs() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.tenants where id = old.tenant_id) then return old; end if;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'subject_deleted', completed_at = now(), updated_at = now()
  where tenant_id = old.tenant_id and kind = 'category.create' and subject_id = old.id and status in ('pending','held','failed');
  return old;
end $$;
revoke all on function public.close_category_integration_jobs() from public, anon, authenticated;
create trigger categories_integration_jobs_close before delete on public.categories
  for each row execute function public.close_category_integration_jobs();
