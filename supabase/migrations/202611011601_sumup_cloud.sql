-- SumUp Solo Cloud API (docs/SUMUP.md, docs/THEKE.md): per-tenant API key + affiliate key in Vault, merchant
-- code and paired reader id in tenant_integrations, and idempotent reader checkouts so a double-tapped Karte
-- never creates two SumUp payments. Solo Lite cannot use the Cloud API; manual "Karte bezahlt" stays as fallback
-- unless a reader is paired and the owner turned Cloud API on (off by default). Service role only for secrets and checkout
-- state; Theke desk roles reach them only through the admin Worker.

alter table public.tenant_integration_secrets drop constraint tenant_integration_secrets_provider_check;
alter table public.tenant_integration_secrets add constraint tenant_integration_secrets_provider_check
  check (provider in ('paypal','hellocash','meta','tiktok','sumup'));
comment on table public.tenant_integration_secrets is
  'Vault references of tenant integration secrets (PayPal direct-mode client secret, HelloCash API token, Meta and TikTok access tokens, SumUp API and affiliate keys). No API role may read it.';

alter table public.tenant_integrations drop constraint tenant_integrations_provider_check;
alter table public.tenant_integrations add constraint tenant_integrations_provider_check
  check (provider in ('stripe','paypal','hellocash','lexware_office','document_ai','meta','tiktok','google_ads','sumup'));

create or replace function public.save_tenant_integration_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_external_account_id text, p_status text,
  p_configuration jsonb default null, p_last_error text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_row public.tenant_integrations%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider not in ('stripe','paypal','hellocash','lexware_office','document_ai','sumup') then
    raise exception 'Unsupported provider' using errcode = '22023';
  end if;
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

-- Vault payload is JSON {"apiKey":"...","affiliateKey":"..."}; never returned to a browser.
create function public.save_sumup_credentials_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_merchant_code text, p_api_key text, p_affiliate_key text,
  p_affiliate_app_id text, p_enabled boolean default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_result jsonb;
  v_payload text; v_cfg jsonb; v_enabled boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_merchant_code is null or p_merchant_code !~ '^[A-Za-z0-9]{4,32}$'
     or p_api_key is null or length(p_api_key) not between 20 and 512 or p_api_key !~ '^[A-Za-z0-9._~+/=-]+$'
     or p_affiliate_key is null or length(p_affiliate_key) not between 8 and 128
       or p_affiliate_key !~ '^[0-9a-fA-F-]{8,128}$'
     or p_affiliate_app_id is null or length(p_affiliate_app_id) not between 3 and 200
       or p_affiliate_app_id !~ '^[A-Za-z0-9._-]+$' then
    raise exception 'Invalid SumUp credentials' using errcode = '22023';
  end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'sumup') on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup' for update;
  v_payload := jsonb_build_object('apiKey', p_api_key, 'affiliateKey', p_affiliate_key)::text;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'sumup' for update;
  if v_secret is null then
    v_secret := vault.create_secret(v_payload, 'sumup_credentials:' || p_tenant_id::text, 'SumUp Cloud API key and affiliate key');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, 'sumup', v_secret);
  else
    perform vault.update_secret(v_secret, v_payload);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = 'sumup';
  end if;
  v_enabled := coalesce(p_enabled, (v_prev.configuration ->> 'enabled')::boolean, false);
  v_cfg := coalesce(v_prev.configuration, '{}'::jsonb)
    || jsonb_build_object(
      'affiliate_app_id', p_affiliate_app_id,
      'enabled', v_enabled,
      'verified_at', now()
    );
  v_result := public.save_tenant_integration_v1(p_actor_user_id, p_tenant_id, 'sumup', p_merchant_code, 'connected', v_cfg, null, p_source);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'sumup',
    jsonb_build_object('merchant_code', v_prev.external_account_id, 'enabled', v_prev.configuration -> 'enabled',
      'affiliate_app_id', v_prev.configuration ->> 'affiliate_app_id'),
    jsonb_build_object('merchant_code', p_merchant_code, 'enabled', v_enabled, 'affiliate_app_id', p_affiliate_app_id));
  return v_result || jsonb_build_object(
    'merchantCode', p_merchant_code,
    'enabled', v_enabled,
    'affiliateAppId', p_affiliate_app_id,
    'readerId', v_cfg ->> 'reader_id',
    'readerName', v_cfg ->> 'reader_name',
    'readerReady', coalesce(nullif(v_cfg ->> 'reader_id', ''), null) is not null and v_enabled
  );
end $$;
revoke all on function public.save_sumup_credentials_v1(uuid, uuid, text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.save_sumup_credentials_v1(uuid, uuid, text, text, text, text, boolean, text) to service_role;

create function public.clear_sumup_credentials_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup' for update;
  delete from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'sumup' returning vault_secret_id into v_secret;
  if v_secret is not null then delete from vault.secrets where id = v_secret; end if;
  if v_prev.id is not null then
    update public.tenant_integrations set status = 'not_connected', external_account_id = null, connected_at = null,
      configuration = '{}'::jsonb, last_error = null, last_sync_at = now(), updated_at = now()
    where id = v_prev.id;
  end if;
  if v_prev.id is not null or v_secret is not null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_cleared', 'sumup',
      jsonb_build_object('merchant_code', v_prev.external_account_id, 'status', v_prev.status,
        'reader_id', v_prev.configuration ->> 'reader_id'),
      jsonb_build_object('merchant_code', null, 'status', 'not_connected'));
  end if;
  return jsonb_build_object('provider', 'sumup', 'status', 'not_connected', 'connected', false, 'readerReady', false);
end $$;
revoke all on function public.clear_sumup_credentials_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.clear_sumup_credentials_v1(uuid, uuid, text) to service_role;

-- Updates reader pairing / enabled flag without touching Vault secrets. Manager only.
create function public.save_sumup_reader_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_reader_id text, p_reader_name text default null,
  p_reader_model text default null, p_enabled boolean default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_cfg jsonb; v_enabled boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup' for update;
  if v_prev.id is null or v_prev.status <> 'connected' or v_prev.external_account_id is null then
    raise exception 'SumUp not connected' using errcode = 'P0002';
  end if;
  if p_reader_id is not null and p_reader_id !~ '^rdr_[A-Za-z0-9]{20,40}$' and p_reader_id <> '' then
    raise exception 'Invalid reader id' using errcode = '22023';
  end if;
  if p_reader_name is not null and length(p_reader_name) > 200 then
    raise exception 'Invalid reader name' using errcode = '22023';
  end if;
  if p_reader_model is not null and length(p_reader_model) > 40 then
    raise exception 'Invalid reader model' using errcode = '22023';
  end if;
  v_enabled := coalesce(p_enabled, (v_prev.configuration ->> 'enabled')::boolean, false);
  v_cfg := coalesce(v_prev.configuration, '{}'::jsonb);
  if p_reader_id is null or p_reader_id = '' then
    v_cfg := (v_cfg - 'reader_id' - 'reader_name' - 'reader_model') || jsonb_build_object('enabled', v_enabled);
  else
    v_cfg := v_cfg || jsonb_build_object(
      'reader_id', p_reader_id,
      'reader_name', nullif(trim(coalesce(p_reader_name, '')), ''),
      'reader_model', nullif(trim(coalesce(p_reader_model, '')), ''),
      'enabled', v_enabled,
      'paired_at', now()
    );
  end if;
  update public.tenant_integrations set configuration = v_cfg, last_sync_at = now(), updated_at = now(), last_error = null
  where id = v_prev.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.reader_updated', 'sumup',
    jsonb_build_object('reader_id', v_prev.configuration ->> 'reader_id', 'enabled', v_prev.configuration -> 'enabled'),
    jsonb_build_object('reader_id', v_cfg ->> 'reader_id', 'enabled', v_enabled));
  return jsonb_build_object(
    'provider', 'sumup', 'status', 'connected', 'connected', true,
    'merchantCode', v_prev.external_account_id,
    'enabled', v_enabled,
    'affiliateAppId', v_cfg ->> 'affiliate_app_id',
    'readerId', v_cfg ->> 'reader_id',
    'readerName', v_cfg ->> 'reader_name',
    'readerModel', v_cfg ->> 'reader_model',
    'readerReady', coalesce(nullif(v_cfg ->> 'reader_id', ''), null) is not null and v_enabled
  );
end $$;
revoke all on function public.save_sumup_reader_v1(uuid, uuid, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.save_sumup_reader_v1(uuid, uuid, text, text, text, boolean, text) to service_role;

create function public.sumup_credentials_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'merchantCode', i.external_account_id,
  'apiKey', (s.decrypted_secret::jsonb) ->> 'apiKey',
  'affiliateKey', (s.decrypted_secret::jsonb) ->> 'affiliateKey',
  'affiliateAppId', i.configuration ->> 'affiliate_app_id',
  'readerId', i.configuration ->> 'reader_id',
  'readerName', i.configuration ->> 'reader_name',
  'readerModel', i.configuration ->> 'reader_model',
  'enabled', coalesce((i.configuration ->> 'enabled')::boolean, false)
)
from public.tenant_integrations i
join public.tenant_integration_secrets r on r.tenant_id = i.tenant_id and r.provider = i.provider
join vault.decrypted_secrets s on s.id = r.vault_secret_id
where i.tenant_id = p_tenant_id and i.provider = 'sumup' and i.status = 'connected'
  and i.external_account_id is not null;
$$;
revoke all on function public.sumup_credentials_v1(uuid) from public, anon, authenticated;
grant execute on function public.sumup_credentials_v1(uuid) to service_role;

-- Theke: whether Cloud API checkout is ready (no secrets). Service role; Worker checks desk membership first.
create function public.sumup_theke_status_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select case when i.id is null then jsonb_build_object('connected', false, 'readerReady', false, 'enabled', false)
  else jsonb_build_object(
    'connected', i.status = 'connected' and i.external_account_id is not null,
    'enabled', coalesce((i.configuration ->> 'enabled')::boolean, false),
    'readerReady', i.status = 'connected' and i.external_account_id is not null
      and coalesce((i.configuration ->> 'enabled')::boolean, false)
      and coalesce(nullif(i.configuration ->> 'reader_id', ''), null) is not null
      and exists (
        select 1 from public.tenant_integration_secrets r
        where r.tenant_id = i.tenant_id and r.provider = 'sumup'
      ),
    'readerName', i.configuration ->> 'reader_name',
    'readerModel', i.configuration ->> 'reader_model'
  ) end
from (select 1) _
left join public.tenant_integrations i on i.tenant_id = p_tenant_id and i.provider = 'sumup';
$$;
revoke all on function public.sumup_theke_status_v1(uuid) from public, anon, authenticated;
grant execute on function public.sumup_theke_status_v1(uuid) to service_role;

-- Idempotent reader checkouts: unique per tenant + client idempotency key (double-tap / retry safe).
create table public.sumup_reader_checkouts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  idempotency_key text not null,
  amount_cents integer not null check (amount_cents > 0 and amount_cents <= 100000000),
  currency text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  reader_id text not null,
  client_transaction_id text,
  checkout_id text,
  status text not null default 'pending'
    check (status in ('pending','successful','failed','cancelled','timeout')),
  failure_reason text,
  actor_user_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create unique index sumup_reader_checkouts_client_tx_uidx
  on public.sumup_reader_checkouts (client_transaction_id)
  where client_transaction_id is not null;
alter table public.sumup_reader_checkouts enable row level security;
-- No direct table access for any Data API role; the service role reaches it only through the SECURITY DEFINER RPCs below.
revoke all on public.sumup_reader_checkouts from public, anon, authenticated, service_role;
comment on table public.sumup_reader_checkouts is
  'SumUp Solo Cloud API checkouts keyed by tenant idempotency key. Only through service-role RPCs; never holds card data.';

create function public.sumup_claim_checkout_v1(
  p_tenant_id uuid, p_actor_user_id uuid, p_idempotency_key text, p_amount_cents integer,
  p_currency text, p_reader_id text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.sumup_reader_checkouts%rowtype; begin
  if p_idempotency_key is null or p_idempotency_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 100000000
     or p_currency is null or p_currency !~ '^[A-Z]{3}$'
     or p_reader_id is null or p_reader_id !~ '^rdr_[A-Za-z0-9]{20,40}$'
     or p_actor_user_id is null then
    raise exception 'Invalid SumUp checkout claim' using errcode = '22023';
  end if;
  insert into public.sumup_reader_checkouts(tenant_id, idempotency_key, amount_cents, currency, reader_id, actor_user_id)
  values (p_tenant_id, p_idempotency_key, p_amount_cents, p_currency, p_reader_id, p_actor_user_id)
  on conflict (tenant_id, idempotency_key) do nothing
  returning * into v;
  if v.id is not null then
    return jsonb_build_object(
      'id', v.id, 'idempotencyKey', v.idempotency_key, 'amountCents', v.amount_cents, 'currency', v.currency,
      'readerId', v.reader_id, 'clientTransactionId', v.client_transaction_id, 'checkoutId', v.checkout_id,
      'status', v.status, 'failureReason', v.failure_reason, 'created', true
    );
  end if;
  select * into v from public.sumup_reader_checkouts
   where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v.amount_cents is distinct from p_amount_cents or v.currency is distinct from p_currency
     or v.reader_id is distinct from p_reader_id then
    raise exception 'SumUp checkout idempotency mismatch' using errcode = '22023', hint = 'idempotency_mismatch';
  end if;
  return jsonb_build_object(
    'id', v.id, 'idempotencyKey', v.idempotency_key, 'amountCents', v.amount_cents, 'currency', v.currency,
    'readerId', v.reader_id, 'clientTransactionId', v.client_transaction_id, 'checkoutId', v.checkout_id,
    'status', v.status, 'failureReason', v.failure_reason, 'created', false
  );
end $$;
revoke all on function public.sumup_claim_checkout_v1(uuid, uuid, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.sumup_claim_checkout_v1(uuid, uuid, text, integer, text, text) to service_role;

create function public.sumup_bind_checkout_v1(
  p_tenant_id uuid, p_idempotency_key text, p_client_transaction_id text, p_checkout_id text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.sumup_reader_checkouts%rowtype; begin
  if p_client_transaction_id is null or p_client_transaction_id !~ '^[0-9a-fA-F-]{8,64}$' then
    raise exception 'Invalid client transaction id' using errcode = '22023';
  end if;
  if p_checkout_id is not null and p_checkout_id !~ '^[0-9a-fA-F-]{8,64}$' then
    raise exception 'Invalid checkout id' using errcode = '22023';
  end if;
  select * into v from public.sumup_reader_checkouts
   where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key for update;
  if not found then raise exception 'checkout not found' using errcode = 'P0002'; end if;
  if v.client_transaction_id is not null then
    if v.client_transaction_id is distinct from p_client_transaction_id then
      raise exception 'checkout already bound' using errcode = '23505';
    end if;
  else
    update public.sumup_reader_checkouts set
      client_transaction_id = p_client_transaction_id,
      checkout_id = coalesce(p_checkout_id, checkout_id),
      updated_at = now()
    where id = v.id returning * into v;
  end if;
  return jsonb_build_object(
    'id', v.id, 'idempotencyKey', v.idempotency_key, 'clientTransactionId', v.client_transaction_id,
    'checkoutId', v.checkout_id, 'status', v.status, 'amountCents', v.amount_cents
  );
end $$;
revoke all on function public.sumup_bind_checkout_v1(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.sumup_bind_checkout_v1(uuid, text, text, text) to service_role;

create function public.sumup_checkout_by_idempotency_v1(p_tenant_id uuid, p_idempotency_key text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'id', id, 'idempotencyKey', idempotency_key, 'amountCents', amount_cents, 'currency', currency,
  'readerId', reader_id, 'clientTransactionId', client_transaction_id, 'checkoutId', checkout_id,
  'status', status, 'failureReason', failure_reason
) from public.sumup_reader_checkouts
where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
$$;
revoke all on function public.sumup_checkout_by_idempotency_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.sumup_checkout_by_idempotency_v1(uuid, text) to service_role;

create function public.sumup_checkout_by_client_tx_v1(p_client_transaction_id text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'id', id, 'tenantId', tenant_id, 'idempotencyKey', idempotency_key, 'amountCents', amount_cents,
  'currency', currency, 'readerId', reader_id, 'clientTransactionId', client_transaction_id,
  'checkoutId', checkout_id, 'status', status, 'failureReason', failure_reason
) from public.sumup_reader_checkouts where client_transaction_id = p_client_transaction_id;
$$;
revoke all on function public.sumup_checkout_by_client_tx_v1(text) from public, anon, authenticated;
grant execute on function public.sumup_checkout_by_client_tx_v1(text) to service_role;

-- Final statuses are sticky: successful never becomes failed; terminal states ignore further updates except same value.
create function public.sumup_set_checkout_status_v1(
  p_tenant_id uuid, p_idempotency_key text, p_status text, p_failure_reason text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.sumup_reader_checkouts%rowtype; begin
  if p_status is null or p_status not in ('pending','successful','failed','cancelled','timeout') then
    raise exception 'Invalid checkout status' using errcode = '22023';
  end if;
  select * into v from public.sumup_reader_checkouts
   where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key for update;
  if not found then raise exception 'checkout not found' using errcode = 'P0002'; end if;
  if v.status = 'successful' and p_status <> 'successful' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'changed', false, 'idempotencyKey', v.idempotency_key,
      'clientTransactionId', v.client_transaction_id, 'amountCents', v.amount_cents);
  end if;
  if v.status in ('failed','cancelled','timeout') and p_status = 'pending' then
    return jsonb_build_object('id', v.id, 'status', v.status, 'changed', false, 'idempotencyKey', v.idempotency_key,
      'clientTransactionId', v.client_transaction_id, 'amountCents', v.amount_cents);
  end if;
  update public.sumup_reader_checkouts set
    status = p_status,
    failure_reason = case when p_status = 'successful' then null else coalesce(left(p_failure_reason, 200), failure_reason) end,
    updated_at = now()
  where id = v.id returning * into v;
  return jsonb_build_object(
    'id', v.id, 'status', v.status, 'changed', true, 'idempotencyKey', v.idempotency_key,
    'clientTransactionId', v.client_transaction_id, 'checkoutId', v.checkout_id,
    'amountCents', v.amount_cents, 'failureReason', v.failure_reason
  );
end $$;
revoke all on function public.sumup_set_checkout_status_v1(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.sumup_set_checkout_status_v1(uuid, text, text, text) to service_role;
