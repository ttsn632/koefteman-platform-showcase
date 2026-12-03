-- HelloCash module, steps 1 and 2 (docs/HELLOCASH.md): connection and online articles. Runs on the integration
-- outbox (202610201401_integration_outbox.sql); receipts, parking and stock come in later steps.
-- * Connection: the restaurant pastes the API token of its HelloCash cash register into the admin. The admin Worker
--   checks it with GET /company and then calls save_hellocash_connection_v1, which keeps the token in Supabase Vault
--   only (tenant_integration_secrets, closed to every API role) and binds the HelloCash company id as the
--   integration's account (one HelloCash company per restaurant). Only the service role reads the token back
--   (hellocash_token_v1). configuration carries test_mode (on by default, shown in the admin; it decides later how
--   receipts are booked), company name, verified_at and the read scopes the token lacks; never the token.
-- * Articles: our admin is the master for online articles. A human links each online product to a HelloCash
--   article (product_external_mappings, provider 'hellocash'), either confirming a proposal from the one-time
--   import or choosing one; categories are linked the same way (category_external_mappings). Linked products push
--   name, take-away price, take-away tax rate, category and "active" to HelloCash through the outbox: a change to
--   a linked product queues an 'article.push' job (trigger, never blocking the save), deleting a linked product
--   queues 'article.deactivate'. Articles that are not linked (counter or kitchen only) are never touched.
-- * Deviations: every push and a periodic check read the article first. When HelloCash changed one of our fields
--   since our last push (updated_at moved and the values differ from the stored baseline), the mapping turns
--   'deviation', the push waits ('held') and a human decides: send our state, take HelloCash's state, or unlink.
--   Nothing is overwritten silently.
-- * Every human action runs as owner/admin (checked again here) and is audited in tenant_admin_audit_events;
--   every attempt and decision is in integration_sync_events.

-- ---------------------------------------------------------------------------------------------
-- Connection
-- ---------------------------------------------------------------------------------------------
alter table public.tenant_integration_secrets drop constraint tenant_integration_secrets_provider_check;
alter table public.tenant_integration_secrets add constraint tenant_integration_secrets_provider_check check (provider in ('paypal','hellocash'));
comment on table public.tenant_integration_secrets is
  'Vault references of tenant integration secrets (PayPal direct-mode client secret, HelloCash API token). No API role may read it.';

-- Unchanged except that HelloCash is now a supported provider.
create or replace function public.save_tenant_integration_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_external_account_id text, p_status text,
  p_configuration jsonb default null, p_last_error text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_row public.tenant_integrations%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider not in ('stripe','paypal','hellocash') then raise exception 'Unsupported provider' using errcode = '22023'; end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, p_provider) on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  update public.tenant_integrations set
    external_account_id = coalesce(p_external_account_id, external_account_id),
    status = p_status,
    connected_at = case when p_status <> 'connected' then null
                        when v_prev.status = 'connected' and v_prev.external_account_id is not distinct from coalesce(p_external_account_id, v_prev.external_account_id)
                          then coalesce(v_prev.connected_at, now())
                        else now() end,
    configuration = coalesce(p_configuration, configuration),
    last_sync_at = now(), last_error = p_last_error, updated_at = now()
  where id = v_prev.id returning * into v_row;
  if (v_row.external_account_id, v_row.status) is distinct from (v_prev.external_account_id, v_prev.status) then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source,
      case when v_row.external_account_id is distinct from v_prev.external_account_id then 'integration.account_bound' else 'integration.status_changed' end,
      p_provider,
      jsonb_build_object('external_account_id', v_prev.external_account_id, 'status', v_prev.status),
      jsonb_build_object('external_account_id', v_row.external_account_id, 'status', v_row.status));
  end if;
  return jsonb_build_object('provider', v_row.provider, 'status', v_row.status,
    'externalAccountId', v_row.external_account_id, 'connected', v_row.status = 'connected');
end $$;
revoke all on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) to service_role;

-- Stores or replaces the token after the Worker verified it with HelloCash, binds the company and marks the
-- integration connected. A token of another HelloCash company starts over: links, snapshot and open jobs of the
-- previous company are removed, because its article ids mean nothing in the new one. Service role only.
create function public.save_hellocash_connection_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_token text, p_company_id text, p_company_name text,
  p_test_mode boolean default null, p_missing_scopes text[] default '{}', p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_test boolean; v_result jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_token is null or length(p_token) not between 20 and 4096 or p_token !~ '^[A-Za-z0-9._~+/=-]+$' or p_company_id is null or p_company_id !~ '^[0-9]{1,20}$'
     or length(coalesce(p_company_name, '')) > 200
     or exists (select 1 from unnest(coalesce(p_missing_scopes, '{}')) s where s !~ '^[a-z_]{1,40}:(read|write)$') then
    raise exception 'Invalid HelloCash connection' using errcode = '22023';
  end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'hellocash') on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  if v_prev.external_account_id is not null and v_prev.external_account_id <> p_company_id then
    delete from public.product_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash';
    delete from public.category_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash';
    delete from public.integration_remote_items where tenant_id = p_tenant_id and provider = 'hellocash';
    update public.integration_jobs set status = 'cancelled', last_error_code = 'company_changed', completed_at = now(), updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and status in ('pending','held','failed');
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.company_changed', 'info', null, null, null,
      'Andere HelloCash-Firma verbunden: Verknüpfungen und offene Aufträge der bisherigen Firma wurden entfernt.',
      jsonb_build_object('previousCompanyId', v_prev.external_account_id, 'companyId', p_company_id), null, p_actor_user_id);
  end if;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, 'hellocash_api_token:' || p_tenant_id::text, 'HelloCash API token of the cash register');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, 'hellocash', v_secret);
  else
    perform vault.update_secret(v_secret, p_token);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = 'hellocash';
  end if;
  -- Test mode stays as it was; a first connection starts in test mode.
  v_test := coalesce(p_test_mode, (v_prev.configuration ->> 'test_mode')::boolean, true);
  v_result := public.save_tenant_integration_v1(p_actor_user_id, p_tenant_id, 'hellocash', p_company_id, 'connected',
    jsonb_build_object('test_mode', v_test, 'company_name', nullif(trim(coalesce(p_company_name, '')), ''), 'verified_at', now(),
      'missing_scopes', to_jsonb(coalesce(p_missing_scopes, '{}'))),
    null, p_source);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'hellocash',
    jsonb_build_object('company_id', v_prev.external_account_id, 'test_mode', v_prev.configuration -> 'test_mode'),
    jsonb_build_object('company_id', p_company_id, 'test_mode', v_test));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.saved', 'succeeded', null, null, null,
    'HelloCash verbunden.', jsonb_build_object('companyId', p_company_id, 'testMode', v_test, 'missingScopes', to_jsonb(coalesce(p_missing_scopes, '{}'))),
    null, p_actor_user_id);
  return v_result || jsonb_build_object('testMode', v_test);
end $$;
revoke all on function public.save_hellocash_connection_v1(uuid, uuid, text, text, text, boolean, text[], text) from public, anon, authenticated;
grant execute on function public.save_hellocash_connection_v1(uuid, uuid, text, text, text, boolean, text[], text) to service_role;

-- Disconnects HelloCash: deletes the token from Vault and marks the integration not connected. Links and open
-- jobs stay, so reconnecting the same company continues where it stopped. Service role only.
create function public.clear_hellocash_connection_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  delete from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'hellocash' returning vault_secret_id into v_secret;
  if v_secret is not null then delete from vault.secrets where id = v_secret; end if;
  if v_prev.id is not null then
    update public.tenant_integrations set status = 'not_connected', connected_at = null, last_error = null, last_sync_at = now(), updated_at = now(),
      configuration = configuration - 'verified_at' - 'missing_scopes'
    where id = v_prev.id;
  end if;
  if v_prev.id is not null or v_secret is not null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_cleared', 'hellocash',
      jsonb_build_object('company_id', v_prev.external_account_id, 'status', v_prev.status),
      jsonb_build_object('company_id', v_prev.external_account_id, 'status', 'not_connected'));
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.cleared', 'info', null, null, null,
      'HelloCash getrennt. Offene Aufträge warten, bis wieder verbunden wird.', '{}'::jsonb, null, p_actor_user_id);
  end if;
  return jsonb_build_object('provider', 'hellocash', 'status', 'not_connected', 'connected', false);
end $$;
revoke all on function public.clear_hellocash_connection_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.clear_hellocash_connection_v1(uuid, uuid, text) to service_role;

-- The only way to the token: for the admin Worker's calls to HelloCash. Null unless connected; with
-- p_include_rejected also for an integration whose token HelloCash rejected ('error'), so "Verbindung prüfen" can
-- test it again. Service role only.
create function public.hellocash_token_v1(p_tenant_id uuid, p_include_rejected boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object('token', s.decrypted_secret, 'companyId', i.external_account_id,
  'testMode', coalesce((i.configuration ->> 'test_mode')::boolean, true))
from public.tenant_integrations i
join public.tenants t on t.id = i.tenant_id and t.is_active
join public.tenant_integration_secrets r on r.tenant_id = i.tenant_id and r.provider = i.provider
join vault.decrypted_secrets s on s.id = r.vault_secret_id
where i.tenant_id = p_tenant_id and i.provider = 'hellocash' and i.external_account_id is not null
  and (i.status = 'connected' or (p_include_rejected and i.status = 'error'));
$$;
revoke all on function public.hellocash_token_v1(uuid, boolean) from public, anon, authenticated;
grant execute on function public.hellocash_token_v1(uuid, boolean) to service_role;

-- The runner found the token rejected (HelloCash answers 401, e.g. a new token replaced it): the integration
-- turns 'error' until an owner saves a new token, and its jobs wait. Service role only.
create function public.record_hellocash_token_rejected_v1(p_tenant_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.tenant_integrations set status = 'error', last_error = 'token_invalid', connected_at = null, updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'connected';
  if found then
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.error', 'failed', null, null, 'token_invalid',
      'HelloCash lehnt den Token ab (ersetzt oder gelöscht). Bitte einen neuen Token im Admin eintragen.');
  end if;
end $$;
revoke all on function public.record_hellocash_token_rejected_v1(uuid) from public, anon, authenticated;
grant execute on function public.record_hellocash_token_rejected_v1(uuid) to service_role;

-- Owners and admins switch the test mode (receipts are booked as test receipts while it is on). Member RPC for the
-- admin UI, API and AI; written through save_tenant_integration_v1 and audited.
create function public.set_hellocash_test_mode_v1(p_tenant_id uuid, p_test_mode boolean, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.tenant_integrations%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_test_mode is null then raise exception 'Test mode is required' using errcode = '22023'; end if;
  select * into v_row from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  if v_row.id is null or v_row.external_account_id is null then raise exception 'HelloCash is not connected' using errcode = 'P0002'; end if;
  if coalesce((v_row.configuration ->> 'test_mode')::boolean, true) is distinct from p_test_mode then
    perform public.save_tenant_integration_v1(auth.uid(), p_tenant_id, 'hellocash', null, v_row.status,
      v_row.configuration || jsonb_build_object('test_mode', p_test_mode), v_row.last_error, p_source);
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.test_mode_changed', 'hellocash',
      jsonb_build_object('test_mode', coalesce((v_row.configuration ->> 'test_mode')::boolean, true)), jsonb_build_object('test_mode', p_test_mode));
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.test_mode', 'info', null, null, null,
      case when p_test_mode then 'Testmodus eingeschaltet.' else 'Testmodus ausgeschaltet: Live-Betrieb.' end,
      jsonb_build_object('testMode', p_test_mode, 'source', p_source), null, auth.uid());
  end if;
  return jsonb_build_object('provider', 'hellocash', 'testMode', p_test_mode);
end $$;
revoke all on function public.set_hellocash_test_mode_v1(uuid, boolean, text) from public, anon;
grant execute on function public.set_hellocash_test_mode_v1(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Links between our catalog and the external one
-- ---------------------------------------------------------------------------------------------
-- Product links decide what is pushed where, and carry the sync baseline, so they are written through the audited
-- RPCs below only. Members keep reading them.
drop policy product_external_mappings_manager_insert on public.product_external_mappings;
drop policy product_external_mappings_manager_update on public.product_external_mappings;
drop policy product_external_mappings_manager_delete on public.product_external_mappings;
revoke insert, update, delete, truncate on public.product_external_mappings from authenticated;
revoke all on public.product_external_mappings from anon;
comment on column public.product_external_mappings.metadata is
  'Sync state of the link, e.g. for hellocash {baseline, remoteUpdatedAt, checkedAt, linkedAt, deviation}. No secrets.';
comment on column public.product_external_mappings.sync_status is
  'hellocash: pending (push queued), synced, deviation (changed in HelloCash, waits for a human) or error.';

create table public.category_external_mappings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  category_id uuid not null,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  external_id text not null check (length(external_id) between 1 and 64),
  external_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, category_id, provider),
  unique (tenant_id, provider, external_id),
  foreign key (tenant_id, category_id) references public.categories(tenant_id, id) on delete cascade
);
create trigger trg_category_external_mappings_updated_at before update on public.category_external_mappings
  for each row execute function public.set_updated_at();
alter table public.category_external_mappings enable row level security;
create policy category_external_mappings_select_manager on public.category_external_mappings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.category_external_mappings from public, anon, authenticated, service_role;
grant select on public.category_external_mappings to authenticated;
comment on table public.category_external_mappings is
  'Which external category (e.g. HelloCash article category) a platform category is pushed as. Written by the audited RPCs only.';

-- A linked product changed in a field an integration receives: queue a push for every provider it is linked with.
-- Runs inside the catalog save and only inserts a job; the save never waits for the external system. A change
-- applied from the external system itself (koefteman.integration_apply) queues nothing.
create function public.queue_product_integration_sync() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; begin
  if coalesce(current_setting('koefteman.integration_apply', true), '') = 'on' then return null; end if;
  for m in select provider from public.product_external_mappings where tenant_id = new.tenant_id and product_id = new.id and external_id is not null loop
    perform public.enqueue_integration_job(new.tenant_id, m.provider, 'article.push', 'product', new.id);
    update public.product_external_mappings set sync_status = 'pending'
    where tenant_id = new.tenant_id and product_id = new.id and provider = m.provider and sync_status in ('synced','error');
  end loop;
  return null;
end $$;
revoke all on function public.queue_product_integration_sync() from public, anon, authenticated;
create trigger products_integration_sync after update of name, price_cents, selling_price_gross_cents, tax_rate, category_id on public.products
  for each row when (old.name is distinct from new.name or old.price_cents is distinct from new.price_cents
    or old.selling_price_gross_cents is distinct from new.selling_price_gross_cents or old.tax_rate is distinct from new.tax_rate
    or old.category_id is distinct from new.category_id)
  execute function public.queue_product_integration_sync();

-- A linked product is deleted: queue the deactivation of its external article (the link goes with the product, so
-- the job carries the external id). Open and failed pushes for it are dropped. Nothing is queued when the whole restaurant is
-- deleted.
create function public.queue_product_integration_removal() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare m record; begin
  if not exists (select 1 from public.tenants where id = old.tenant_id) then return old; end if;
  for m in select provider, external_id from public.product_external_mappings where tenant_id = old.tenant_id and product_id = old.id and external_id is not null loop
    update public.integration_jobs set status = 'cancelled', last_error_code = 'superseded', completed_at = now(), updated_at = now()
    where tenant_id = old.tenant_id and provider = m.provider and kind = 'article.push' and subject_id = old.id and status in ('pending','held','failed');
    perform public.enqueue_integration_job(old.tenant_id, m.provider, 'article.deactivate', 'product', old.id,
      jsonb_build_object('externalId', m.external_id, 'name', old.name));
  end loop;
  return old;
end $$;
revoke all on function public.queue_product_integration_removal() from public, anon, authenticated;
create trigger products_integration_removal before delete on public.products
  for each row execute function public.queue_product_integration_removal();

-- Applies the state read from HelloCash (baseline keys name, takeAwayGrossCents, takeAwayTaxRate, categoryId) to a
-- product without queueing a push back: take-away price and rate become the online price and rate, a linked
-- HelloCash category becomes our category (an unlinked one leaves ours as it is).
create function public.apply_hellocash_state_to_product(p_tenant_id uuid, p_product_id uuid, p_state jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_gross integer; v_rate numeric; v_name text; v_category uuid; begin
  v_name := nullif(trim(coalesce(p_state ->> 'name', '')), '');
  v_gross := case when coalesce(p_state ->> 'takeAwayGrossCents', '') ~ '^[0-9]{1,9}$' then (p_state ->> 'takeAwayGrossCents')::integer end;
  v_rate := case when coalesce(p_state ->> 'takeAwayTaxRate', '') ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' and (p_state ->> 'takeAwayTaxRate')::numeric <= 100
    then (p_state ->> 'takeAwayTaxRate')::numeric end;
  select category_id into v_category from public.category_external_mappings
  where tenant_id = p_tenant_id and provider = 'hellocash' and external_id = p_state ->> 'categoryId';
  perform set_config('koefteman.integration_apply', 'on', true);
  update public.products set
    name = coalesce(v_name, name),
    tax_rate = coalesce(v_rate, tax_rate),
    price_cents = coalesce(v_gross, price_cents),
    selling_price_gross_cents = coalesce(v_gross, selling_price_gross_cents),
    selling_price_net_cents = case when v_gross is null and v_rate is null then selling_price_net_cents
      else round(coalesce(v_gross, selling_price_gross_cents, price_cents) / (1 + coalesce(v_rate, tax_rate) / 100))::integer end,
    category_id = coalesce(v_category, category_id)
  where tenant_id = p_tenant_id and id = p_product_id;
  perform set_config('koefteman.integration_apply', '', true);
end $$;
revoke all on function public.apply_hellocash_state_to_product(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- Links a product to a HelloCash article after the Worker read the article (p_remote: the baseline of our fields
-- as HelloCash holds them, p_remote_updated_at its updated_at). p_direction: 'push' sends our state to HelloCash,
-- 'pull' takes HelloCash's name, take-away price, rate and linked category into the product (only while the
-- article is active there, as for a deviation), 'none' records the link as in sync (an article just created from
-- the product). Linking an article that is already linked to another product fails (23505). Audited. Service role only.
create function public.link_hellocash_article_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_product_id uuid, p_external_id text, p_external_code text,
  p_remote jsonb, p_remote_updated_at timestamptz, p_direction text, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.product_external_mappings%rowtype; v_row public.product_external_mappings%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_external_id is null or p_external_id !~ '^[0-9]{1,20}$' or p_direction is null or p_direction not in ('push','pull','none')
     or jsonb_typeof(p_remote) <> 'object' or length(coalesce(p_external_code, '')) > 64 then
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
    case when p_direction = 'push' then 'pending' else 'synced' end, now(), null,
    jsonb_build_object('baseline', p_remote, 'remoteUpdatedAt', p_remote_updated_at, 'checkedAt', now(), 'linkedAt', now()))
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
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.mapping_linked', 'hellocash',
    jsonb_build_object('product_id', p_product_id, 'external_id', v_prev.external_id),
    jsonb_build_object('product_id', p_product_id, 'external_id', p_external_id, 'direction', p_direction));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'mapping.linked', 'info', 'product', p_product_id, null,
    case p_direction when 'push' then 'Verknüpft: unser Stand wird an HelloCash übertragen.'
      when 'pull' then 'Verknüpft: Stand aus HelloCash übernommen.' else 'Verknüpft.' end,
    jsonb_build_object('externalId', p_external_id, 'direction', p_direction, 'source', p_source), null, p_actor_user_id);
  return jsonb_build_object('productId', v_row.product_id, 'externalId', v_row.external_id, 'syncStatus', v_row.sync_status);
end $$;
revoke all on function public.link_hellocash_article_v1(uuid, uuid, uuid, text, text, jsonb, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.link_hellocash_article_v1(uuid, uuid, uuid, text, text, jsonb, timestamptz, text, text) to service_role;

-- Removes a product's link: HelloCash keeps the article as it is, nothing more is pushed. Audited. Service role only.
create function public.unlink_hellocash_article_v1(p_actor_user_id uuid, p_tenant_id uuid, p_product_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.product_external_mappings%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  delete from public.product_external_mappings where tenant_id = p_tenant_id and product_id = p_product_id and provider = 'hellocash' returning * into v_prev;
  update public.integration_jobs set status = 'cancelled', last_error_code = 'unlinked', completed_at = now(), updated_at = now()
  where tenant_id = p_tenant_id and provider = 'hellocash' and kind = 'article.push' and subject_id = p_product_id and status in ('pending','held','failed');
  if v_prev.id is not null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.mapping_unlinked', 'hellocash',
      jsonb_build_object('product_id', p_product_id, 'external_id', v_prev.external_id), jsonb_build_object('product_id', p_product_id, 'external_id', null));
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'mapping.unlinked', 'info', 'product', p_product_id, null,
      'Verknüpfung gelöst. Der HelloCash-Artikel bleibt unverändert.', jsonb_build_object('externalId', v_prev.external_id, 'source', p_source), null, p_actor_user_id);
  end if;
  return jsonb_build_object('productId', p_product_id, 'externalId', null, 'syncStatus', null);
end $$;
revoke all on function public.unlink_hellocash_article_v1(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.unlink_hellocash_article_v1(uuid, uuid, uuid, text) to service_role;

-- Links a category to a HelloCash article category, or relinks it to another one. There is no unlink: the next
-- push of a product in the category would link it again by name. The linked products of that category are pushed
-- again, so their HelloCash category follows. Audited. Service role only.
create function public.link_hellocash_category_v1(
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

-- Owners and admins resolve a deviation (a linked article changed in HelloCash): 'push' sends our state and
-- overwrites HelloCash's change, 'pull' takes HelloCash's name, take-away price, rate and linked category into the
-- product (only while the article is active there; an inactive article is either pushed back to active or
-- unlinked). Member RPC for the admin UI, API and AI; audited.
create function public.resolve_hellocash_deviation_v1(p_tenant_id uuid, p_product_id uuid, p_resolution text, p_source text default 'api')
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
    metadata = (metadata - 'deviation') || jsonb_build_object('baseline', v_remote, 'remoteUpdatedAt', metadata -> 'deviation' -> 'remoteUpdatedAt', 'checkedAt', now())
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
    jsonb_build_object('product_id', p_product_id, 'resolution', p_resolution));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'deviation.resolved', 'info', 'product', p_product_id, null,
    case when p_resolution = 'push' then 'Abweichung gelöst: unser Stand wird an HelloCash übertragen.' else 'Abweichung gelöst: Stand aus HelloCash übernommen.' end,
    jsonb_build_object('resolution', p_resolution, 'source', p_source), null, auth.uid());
  return jsonb_build_object('productId', p_product_id, 'syncStatus', case when p_resolution = 'push' then 'pending' else 'synced' end);
end $$;
revoke all on function public.resolve_hellocash_deviation_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.resolve_hellocash_deviation_v1(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Runner (admin Worker cron and "Jetzt übertragen"), service role only
-- ---------------------------------------------------------------------------------------------
-- What an article job needs: our product's online fields, its category and that category's HelloCash link, and
-- the product's link with its baseline. product null: deleted; mapping null: unlinked.
create function public.hellocash_article_job_context_v1(p_tenant_id uuid, p_product_id uuid) returns jsonb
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
    from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p_product_id and m.provider = 'hellocash'));
$$;
revoke all on function public.hellocash_article_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_article_job_context_v1(uuid, uuid) to service_role;

-- Records what the runner found for a linked article, only while the link still points to p_external_id (a link
-- changed meanwhile is left alone; returns false then). The periodic check passes p_expected, the {baseline,
-- remoteUpdatedAt} it compared against: its result is recorded only while the link is still in sync with exactly
-- that state and no push for the product is open or running, so it never overwrites or second-guesses a push.
--   synced     pushed or already equal: new baseline and updated_at, a deviation is cleared
--   checked    periodic check without relevant change: check time, updated_at and baseline refreshed
--   deviation  HelloCash changed one of our fields: p_deviation {detectedAt, remoteUpdatedAt, remote, fields}; open
--              pushes wait for a human
--   error      e.g. the article no longer exists in HelloCash (p_error)
create function public.record_hellocash_article_sync_v1(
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
      metadata = (case when p_state = 'synced' then metadata - 'deviation' else metadata end)
        || jsonb_build_object('checkedAt', now())
        || case when p_baseline is not null then jsonb_build_object('baseline', p_baseline) else '{}'::jsonb end
        || case when p_remote_updated_at is not null then jsonb_build_object('remoteUpdatedAt', p_remote_updated_at) else '{}'::jsonb end
    where id = v_map.id;
  elsif p_state = 'deviation' then
    if jsonb_typeof(p_deviation) <> 'object' then raise exception 'Deviation details are required' using errcode = '22023'; end if;
    update public.product_external_mappings set sync_status = 'deviation', last_error = null,
      metadata = metadata || jsonb_build_object('deviation', p_deviation, 'checkedAt', now())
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

-- A HelloCash category the runner linked (found by name or created) for a product whose category had no link
-- yet. Keeps a link a human set meanwhile and returns the external id that applies.
create function public.record_hellocash_category_v1(p_tenant_id uuid, p_category_id uuid, p_external_id text, p_external_name text)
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
  return v_id;
end $$;
revoke all on function public.record_hellocash_category_v1(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_hellocash_category_v1(uuid, uuid, text, text) to service_role;

-- Linked articles due for the periodic deviation check (in sync, not checked for p_min_age_seconds, no push open),
-- oldest check first, of connected active tenants.
create function public.hellocash_mappings_due_v1(p_limit integer default 20, p_min_age_seconds integer default 900, p_tenant_id uuid default null)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
select coalesce(jsonb_agg(row_to_json(d)::jsonb), '[]'::jsonb) from (
  select m.tenant_id as "tenantId", m.product_id as "productId", m.external_id as "externalId",
    m.metadata -> 'baseline' as baseline, m.metadata ->> 'remoteUpdatedAt' as "remoteUpdatedAt", p.category_id is not null as "managesCategory"
  from public.product_external_mappings m
  join public.products p on p.id = m.product_id
  join public.tenants t on t.id = m.tenant_id and t.is_active
  join public.tenant_integrations i on i.tenant_id = m.tenant_id and i.provider = 'hellocash' and i.status = 'connected'
  where m.provider = 'hellocash' and m.sync_status = 'synced' and m.external_id is not null
    and (p_tenant_id is null or m.tenant_id = p_tenant_id)
    and coalesce((m.metadata ->> 'checkedAt')::timestamptz, '-infinity') <= now() - make_interval(secs => greatest(p_min_age_seconds, 0))
    and not exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
      and j.subject_id = m.product_id and j.status in ('pending','running','held'))
  order by (m.metadata ->> 'checkedAt')::timestamptz nulls first
  limit least(greatest(coalesce(p_limit, 20), 1), 100)) d;
$$;
revoke all on function public.hellocash_mappings_due_v1(integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.hellocash_mappings_due_v1(integer, integer, uuid) to service_role;

-- Everything the matching screen needs in one call: our products (with article number and EAN) and categories,
-- the links, the last import and the tax rates in use. The Worker adds the proposals. Service role only, after
-- the Worker checked the caller's role.
create function public.hellocash_catalog_state_v1(p_tenant_id uuid) returns jsonb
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
  'importedAt', (select max(r.imported_at) from public.integration_remote_items r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'));
$$;
revoke all on function public.hellocash_catalog_state_v1(uuid) from public, anon, authenticated;
grant execute on function public.hellocash_catalog_state_v1(uuid) to service_role;

-- What needs a human in HelloCash, for the alarm on the overview ("Jetzt zu tun") and the integration card: a
-- rejected token, failed and held jobs and links in deviation. Owners and admins of the restaurant only; member
-- RPC for the admin UI, API and AI.
create function public.hellocash_attention_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  return jsonb_build_object(
    'tokenRejected', exists (select 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'error'),
    'failedJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed'),
    'heldJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'held'),
    'deviations', (select count(*) from public.product_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash' and sync_status = 'deviation'));
end $$;
revoke all on function public.hellocash_attention_v1(uuid) from public, anon;
grant execute on function public.hellocash_attention_v1(uuid) to authenticated;
