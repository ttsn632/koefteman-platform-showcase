-- PayPal direct mode: a restaurant connects its own PayPal Business REST app (client ID, client secret and
-- the webhook ID of that app) instead of the partner program, and the shop charges straight into the
-- restaurant's own PayPal account. The partner flow (partner referrals, platform credentials) is unchanged.
-- * The client secret lives in Supabase Vault only. tenant_integration_secrets holds the reference and is
--   closed to every API role; the plaintext leaves the database only through paypal_direct_credentials_v1,
--   which only the service role (the ordering Worker) may call. No RPC returns it to a browser.
-- * tenant_integrations binds the account: external_account_id is the client ID of the restaurant's PayPal app
--   (unique per provider, so one PayPal app serves one restaurant), status 'connected' and configuration
--   {mode:'direct', environment, webhook_id, verified_at} carry no secret. The tenant's own app creates and
--   captures every order, so the payee is that app's owner by construction; claim, capture, webhook and
--   reconciliation bind each checkout to this account and its stored PayPal order ID, with the amount checks unchanged.
-- * Save and disconnect run through the admin Worker with the service role, after it checked the caller's
--   role; the RPCs check owner/admin again (tenant_manager_role) and write the audit trail.

create table public.tenant_integration_secrets (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  provider text not null check (provider in ('paypal')),
  vault_secret_id uuid not null unique,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, provider)
);
alter table public.tenant_integration_secrets enable row level security;
revoke all on public.tenant_integration_secrets from public, anon, authenticated;
comment on table public.tenant_integration_secrets is
  'Vault references of tenant integration secrets (PayPal direct-mode client secret). No API role may read it.';

-- Stores or replaces the direct-mode credentials and binds the app's client ID as account (connected). Service role only.
create function public.save_paypal_direct_credentials_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_client_id text, p_client_secret text,
  p_webhook_id text, p_environment text, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_result jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_client_id is null or p_client_id !~ '^[A-Za-z0-9_-]{16,128}$'
     or p_client_secret is null or length(p_client_secret) not between 16 and 512 or p_client_secret !~ '^[A-Za-z0-9_.-]+$'
     or p_webhook_id is null or p_webhook_id !~ '^[A-Za-z0-9-]{6,64}$'
     or p_environment is null or p_environment not in ('live','sandbox') then
    raise exception 'Invalid PayPal credentials' using errcode = '22023';
  end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'paypal') on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'paypal' for update;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'paypal' for update;
  if v_secret is null then
    v_secret := vault.create_secret(p_client_secret, 'paypal_client_secret:' || p_tenant_id::text, 'PayPal direct-mode client secret');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, 'paypal', v_secret);
  else
    perform vault.update_secret(v_secret, p_client_secret);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = 'paypal';
  end if;
  -- Account and status changes are audited there (integration.account_bound / status_changed).
  v_result := public.save_tenant_integration_v1(p_actor_user_id, p_tenant_id, 'paypal', p_client_id, 'connected',
    jsonb_build_object('mode', 'direct', 'environment', p_environment, 'webhook_id', p_webhook_id, 'verified_at', now()),
    null, p_source);
  -- Every save replaces the secret, so it is audited even when account and status stay the same. Never the secret.
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'paypal',
    jsonb_build_object('mode', v_prev.configuration ->> 'mode', 'environment', v_prev.configuration ->> 'environment',
      'client_id', v_prev.external_account_id, 'webhook_id', v_prev.configuration ->> 'webhook_id'),
    jsonb_build_object('mode', 'direct', 'environment', p_environment, 'client_id', p_client_id, 'webhook_id', p_webhook_id));
  return v_result;
end $$;
revoke all on function public.save_paypal_direct_credentials_v1(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.save_paypal_direct_credentials_v1(uuid, uuid, text, text, text, text, text) to service_role;

-- Disconnects PayPal: deletes the Vault secret and unbinds the account, so the shop stops offering PayPal.
create function public.clear_paypal_direct_credentials_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'paypal' for update;
  delete from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'paypal' returning vault_secret_id into v_secret;
  if v_secret is not null then delete from vault.secrets where id = v_secret; end if;
  if v_prev.id is not null then
    update public.tenant_integrations set status = 'not_connected', external_account_id = null, connected_at = null,
      configuration = '{}'::jsonb, last_error = null, last_sync_at = now(), updated_at = now()
    where id = v_prev.id;
  end if;
  if v_prev.id is not null or v_secret is not null then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_cleared', 'paypal',
      jsonb_build_object('external_account_id', v_prev.external_account_id, 'status', v_prev.status,
        'mode', v_prev.configuration ->> 'mode'),
      jsonb_build_object('external_account_id', null, 'status', 'not_connected'));
  end if;
  return jsonb_build_object('provider', 'paypal', 'status', 'not_connected', 'externalAccountId', null, 'connected', false);
end $$;
revoke all on function public.clear_paypal_direct_credentials_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.clear_paypal_direct_credentials_v1(uuid, uuid, text) to service_role;

-- The ordering Worker's only way to the secret: the tenant's direct-mode credentials, or null when the tenant
-- is not connected in direct mode (partner tenants use the platform credentials). Service role only.
create function public.paypal_direct_credentials_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object('environment', i.configuration ->> 'environment',
  'clientId', i.external_account_id, 'webhookId', i.configuration ->> 'webhook_id', 'clientSecret', s.decrypted_secret)
from public.tenant_integrations i
join public.tenant_integration_secrets r on r.tenant_id = i.tenant_id and r.provider = i.provider
join vault.decrypted_secrets s on s.id = r.vault_secret_id
where i.tenant_id = p_tenant_id and i.provider = 'paypal' and i.status = 'connected'
  and i.external_account_id is not null and i.configuration ->> 'mode' = 'direct';
$$;
revoke all on function public.paypal_direct_credentials_v1(uuid) from public, anon, authenticated;
grant execute on function public.paypal_direct_credentials_v1(uuid) to service_role;

-- Whether the tenant's direct-mode app counts for p_environment, for the shop's payment-method check: true or
-- false for a tenant connected in direct mode with a Vault secret, null otherwise (partner tenants use the
-- platform app). Reads no secret. Service role only.
create function public.paypal_direct_ready_v1(p_tenant_id uuid, p_environment text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
select (i.configuration ->> 'environment') is not distinct from p_environment
from public.tenant_integrations i
join public.tenant_integration_secrets r on r.tenant_id = i.tenant_id and r.provider = i.provider
where i.tenant_id = p_tenant_id and i.provider = 'paypal' and i.status = 'connected'
  and i.external_account_id is not null and i.configuration ->> 'mode' = 'direct';
$$;
revoke all on function public.paypal_direct_ready_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.paypal_direct_ready_v1(uuid, text) to service_role;

-- A PayPal webhook names its PayPal order; the attempt that owns it tells which tenant's app (and webhook ID)
-- must verify the event, and its id traces the event in the logs. The reference is unique, the lookup reveals
-- nothing to an API role.
create function public.paypal_reference_tenant_v1(p_reference text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select jsonb_build_object('tenantId', tenant_id, 'attemptId', id) from public.checkout_attempts
 where provider = 'paypal' and provider_reference = p_reference
$$;
revoke all on function public.paypal_reference_tenant_v1(text) from public, anon, authenticated;
grant execute on function public.paypal_reference_tenant_v1(text) to service_role;
