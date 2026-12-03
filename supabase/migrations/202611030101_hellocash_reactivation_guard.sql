-- HelloCash guard (diagnosis "Speisen wieder da", 02.11.2026, option 5): an article that is inactive in HelloCash is
-- never set active again automatically. The runner (packages/integrations/src/hellocashSync.ts, article.push) holds
-- such a push as a deviation of origin 'inactive' and writes nothing, also when the stored baseline already holds the
-- inactive state (a change HelloCash made without a new updated_at, or a state accepted earlier).
-- The only way back to active is an explicit decision of an owner or admin, recorded on the link as
-- metadata.reactivate = true:
-- * resolve_hellocash_deviation_v1 with 'push' ("Unseren Stand übertragen") on a deviation whose HelloCash state is
--   inactive (audited in 'integration.deviation_resolved', next.reactivate); the bulk resolve_hellocash_deviations_v1
--   leaves such deviations open in both directions;
-- * link_hellocash_article_v1 with 'push' ("Verknüpfen, unseren Stand übertragen") to an inactive article.
-- record_hellocash_article_sync_v1 uses the approval up: a recorded push ('synced') or a new deviation removes it, so
-- it covers exactly the state the person decided on. Everything else in the four functions is unchanged from
-- 202610201402 / 202610201801. Hidden in the shop still stays active in HelloCash (no change to the push trigger).

create or replace function public.resolve_hellocash_deviation_v1(p_tenant_id uuid, p_product_id uuid, p_resolution text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_map public.product_external_mappings%rowtype; v_remote jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_resolution is null or p_resolution not in ('push','pull') then raise exception 'Invalid resolution' using errcode = '22023'; end if;
  select * into v_map from public.product_external_mappings where tenant_id = p_tenant_id and product_id = p_product_id and provider = 'hellocash' for update;
  if v_map.id is null or v_map.sync_status <> 'deviation' or jsonb_typeof(v_map.metadata -> 'deviation' -> 'remote') <> 'object' then
    raise exception 'No deviation to resolve' using errcode = 'P0002';
  end if;
  v_remote := v_map.metadata -> 'deviation' -> 'remote';
  if p_resolution = 'pull' and coalesce(v_remote ->> 'status', 'active') <> 'active' then
    raise exception 'An inactive article cannot be taken over' using errcode = '22023';
  end if;
  if p_resolution = 'pull' then perform public.apply_hellocash_state_to_product(p_tenant_id, p_product_id, v_remote); end if;
  update public.product_external_mappings set
    sync_status = case when p_resolution = 'push' then 'pending' else 'synced' end,
    last_error = null,
    metadata = (metadata - 'deviation' - 'reactivate') || jsonb_build_object('baseline', v_remote, 'remoteUpdatedAt', metadata -> 'deviation' -> 'remoteUpdatedAt', 'checkedAt', now())
      -- "Unseren Stand übertragen" on an article that is inactive in HelloCash: the explicit decision that the push may
      -- set it active again (the runner's guard holds it otherwise). Used up by the next recorded push.
      || case when p_resolution = 'push' and coalesce(v_remote ->> 'status', 'active') <> 'active' then jsonb_build_object('reactivate', true) else '{}'::jsonb end
  where id = v_map.id;
  if p_resolution = 'push' then
    update public.integration_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), last_error_code = null, last_error = null, updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status = 'held';
    perform public.enqueue_integration_job(p_tenant_id, 'hellocash', 'article.push', 'product', p_product_id);
  else
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status in ('pending','held','failed');
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.deviation_resolved', 'hellocash',
    jsonb_build_object('product_id', p_product_id, 'external_id', v_map.external_id, 'fields', v_map.metadata -> 'deviation' -> 'fields'),
    jsonb_build_object('product_id', p_product_id, 'resolution', p_resolution)
      || case when p_resolution = 'push' and coalesce(v_remote ->> 'status', 'active') <> 'active' then jsonb_build_object('reactivate', true) else '{}'::jsonb end);
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'deviation.resolved', 'info', 'product', p_product_id, null,
    case when p_resolution = 'push' then 'Abweichung gelöst: unser Stand wird an HelloCash übertragen.' else 'Abweichung gelöst: Stand aus HelloCash übernommen.' end,
    jsonb_build_object('resolution', p_resolution, 'source', p_source), null, auth.uid());
  return jsonb_build_object('productId', p_product_id, 'syncStatus', case when p_resolution = 'push' then 'pending' else 'synced' end);
end $$;
revoke all on function public.resolve_hellocash_deviation_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.resolve_hellocash_deviation_v1(uuid, uuid, text, text) to authenticated;

create or replace function public.link_hellocash_article_v1(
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
      || case when p_direction = 'review' then jsonb_build_object('deviation', p_deviation || jsonb_build_object('origin', 'link')) else '{}'::jsonb end
      -- Linking with "unseren Stand übertragen" to an article that is inactive in HelloCash: the explicit decision that
      -- the push may set it active again.
      || case when p_direction = 'push' and coalesce(p_remote ->> 'status', 'active') <> 'active' then jsonb_build_object('reactivate', true) else '{}'::jsonb end)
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

create or replace function public.record_hellocash_article_sync_v1(
  p_tenant_id uuid, p_product_id uuid, p_external_id text, p_state text, p_baseline jsonb default null,
  p_remote_updated_at timestamptz default null, p_deviation jsonb default null, p_error text default null, p_expected jsonb default null
) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_map public.product_external_mappings%rowtype; begin
  if p_state is null or p_state not in ('synced','checked','deviation','error') then raise exception 'Invalid state' using errcode = '22023'; end if;
  select * into v_map from public.product_external_mappings
  where tenant_id = p_tenant_id and product_id = p_product_id and provider = 'hellocash' and external_id = p_external_id for update;
  if v_map.id is null then return false; end if;
  if p_expected is not null and (v_map.sync_status <> 'synced'
      or (v_map.metadata -> 'baseline') is distinct from (p_expected -> 'baseline')
      or (v_map.metadata ->> 'remoteUpdatedAt') is distinct from (p_expected ->> 'remoteUpdatedAt')
      or exists (select 1 from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = 'hellocash'
        and j.kind = 'article.push' and j.subject_id = p_product_id and j.status in ('pending','running'))) then
    return false;
  end if;
  if p_state in ('synced','checked') then
    update public.product_external_mappings set
      sync_status = case when p_state = 'synced' then 'synced' when sync_status = 'deviation' then sync_status else 'synced' end,
      last_error = null,
      last_synced_at = case when p_state = 'synced' then now() else last_synced_at end,
      metadata = (case when p_state = 'synced' then metadata - 'deviation' - 'reactivate' else metadata end)
        || jsonb_build_object('checkedAt', now())
        || case when p_baseline is not null then jsonb_build_object('baseline', p_baseline) else '{}'::jsonb end
        || case when p_remote_updated_at is not null then jsonb_build_object('remoteUpdatedAt', p_remote_updated_at) else '{}'::jsonb end
    where id = v_map.id;
  elsif p_state = 'deviation' then
    if jsonb_typeof(p_deviation) <> 'object' then raise exception 'Deviation details are required' using errcode = '22023'; end if;
    update public.product_external_mappings set sync_status = 'deviation', last_error = null,
      metadata = (metadata - 'reactivate') || jsonb_build_object('deviation', p_deviation, 'checkedAt', now())
    where id = v_map.id;
    update public.integration_jobs set status = 'held', last_error_code = 'deviation',
      last_error = 'In HelloCash geändert. Bitte im Admin entscheiden, welcher Stand gilt.', updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status = 'pending'
      and not exists (select 1 from public.integration_jobs h where h.tenant_id = p_tenant_id and h.provider = 'hellocash'
        and h.kind = 'article.push' and h.subject_id = p_product_id and h.status = 'held');
    if v_map.sync_status <> 'deviation' or (v_map.metadata -> 'deviation' ->> 'remoteUpdatedAt') is distinct from (p_deviation ->> 'remoteUpdatedAt') then
      perform public.log_integration_event(p_tenant_id, 'hellocash', 'deviation.detected', 'held', 'product', p_product_id, 'deviation',
        'In HelloCash geändert. Bitte im Admin entscheiden, welcher Stand gilt.',
        jsonb_build_object('externalId', p_external_id, 'fields', p_deviation -> 'fields'));
    end if;
  else
    update public.product_external_mappings set sync_status = 'error', last_error = left(p_error, 300),
      metadata = metadata || jsonb_build_object('checkedAt', now())
    where id = v_map.id;
  end if;
  return true;
end $$;
revoke all on function public.record_hellocash_article_sync_v1(uuid, uuid, text, text, jsonb, timestamptz, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_hellocash_article_sync_v1(uuid, uuid, text, text, jsonb, timestamptz, jsonb, text, jsonb) to service_role;

-- All deviations at once ("Alle: unseren Stand übertragen" / "Alle: Stand aus HelloCash übernehmen") leave every
-- deviation whose HelloCash article is inactive open, in both directions, and count it as skipped: reactivating an
-- article stays a decision per product (resolve_hellocash_deviation_v1 'push' on the single deviation).
create or replace function public.resolve_hellocash_deviations_v1(p_tenant_id uuid, p_resolution text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_product uuid; v_resolved integer := 0; v_skipped integer := 0; begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_resolution is null or p_resolution not in ('push','pull') then raise exception 'Invalid resolution' using errcode = '22023'; end if;
  for v_product in select product_id from public.product_external_mappings
    where tenant_id = p_tenant_id and provider = 'hellocash' and sync_status = 'deviation' order by created_at loop
    if coalesce((select metadata -> 'deviation' -> 'remote' ->> 'status' from public.product_external_mappings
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
